from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier, Event
from unittest.mock import patch

from django.contrib.auth.models import User
from django.db import close_old_connections, connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from .models import UserProfile
from .serializers import UserProfileSerializer


class AvailabilityRevisionMigrationTests(TransactionTestCase):
    def test_existing_profile_gets_zero_revision_without_losing_availability(self):
        old_target = [('alerts', '0009_alter_deviceregistration_mobile_session')]
        new_target = [('alerts', '0010_userprofile_availability_revision')]
        try:
            executor = MigrationExecutor(connection)
            executor.migrate(old_target)
            old_apps = executor.loader.project_state(old_target).apps
            user = old_apps.get_model('auth', 'User').objects.create(username='migration-existing-availability')
            old_profile = old_apps.get_model('alerts', 'UserProfile').objects.create(user_id=user.pk, is_available=True)
            executor = MigrationExecutor(connection)
            executor.migrate(new_target)
            upgraded_apps = executor.loader.project_state(new_target).apps
            upgraded = upgraded_apps.get_model('alerts', 'UserProfile').objects.get(pk=old_profile.pk)
            self.assertTrue(upgraded.is_available)
            self.assertEqual(upgraded.availability_revision, 0)
        finally:
            executor = MigrationExecutor(connection)
            executor.migrate(executor.loader.graph.leaf_nodes())


class ProfileUpdateIdentityTests(APITestCase):
    def setUp(self):
        self.first = User.objects.create_user(username='profile-identity-first')
        self.second = User.objects.create_user(username='profile-identity-second')
        self.second.userprofile.is_available = True
        self.second.userprofile.save(update_fields=['is_available'])
        self.client.force_authenticate(self.second)

    def test_stale_account_identity_cannot_change_current_profile(self):
        response = self.client.put('/api/user/update_profile/', {
            'captured_user_id': str(self.first.pk),
            'is_available': False,
            'display_name': 'Wrong account',
        }, format='json')
        self.assertEqual(response.status_code, 403)
        self.second.userprofile.refresh_from_db()
        self.assertTrue(self.second.userprofile.is_available)
        self.assertEqual(self.second.userprofile.display_name, '')

    def test_matching_account_identity_allows_update(self):
        response = self.client.put('/api/user/update_profile/', {
            'captured_user_id': str(self.second.pk), 'is_available': False, 'availability_revision': 0,
        }, format='json')
        self.assertEqual(response.status_code, 200)
        self.second.userprofile.refresh_from_db()
        self.assertFalse(self.second.userprofile.is_available)

    def test_existing_clients_can_omit_account_identity(self):
        response = self.client.put('/api/user/update_profile/', {'is_available': False, 'availability_revision': 0}, format='json')
        self.assertEqual(response.status_code, 200)
        self.second.userprofile.refresh_from_db()
        self.assertFalse(self.second.userprofile.is_available)

    def test_unversioned_or_invalid_revision_cannot_change_availability(self):
        for body in [
            {'is_available': False},
            *({'is_available': False, 'availability_revision': bad} for bad in [None, True, '0', -1, 9223372036854775807]),
        ]:
            response = self.client.put('/api/user/update_profile/', body, format='json')
            self.assertEqual(response.status_code, 400)
        self.second.userprofile.refresh_from_db()
        self.assertTrue(self.second.userprofile.is_available)
        self.assertEqual(self.second.userprofile.availability_revision, 0)

    def test_unrelated_profile_edit_needs_no_revision(self):
        response = self.client.put('/api/user/update_profile/', {'display_name': 'Updated'}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['availability_revision'], 0)

    def test_manager_cannot_bypass_revision_through_general_profile_update(self):
        manager = User.objects.create_user(username='availability-manager')
        manager.userprofile.role = UserProfile.Role.MANAGER
        manager.userprofile.save(update_fields=['role'])
        self.client.force_authenticate(manager)
        for method in [self.client.patch, self.client.put]:
            for body in [{'is_available': False}, {'is_available': False, 'availability_revision': 0}]:
                response = method(f'/api/user/{self.second.userprofile.pk}/', body, format='json')
                self.assertEqual(response.status_code, 400)
        self.second.userprofile.refresh_from_db()
        self.assertTrue(self.second.userprofile.is_available)
        self.assertEqual(self.second.userprofile.availability_revision, 0)

    def test_success_increments_revision_and_stale_write_does_not_mutate_any_fields(self):
        first = self.client.put('/api/user/update_profile/', {'is_available': False, 'availability_revision': 0}, format='json')
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.data['availability_revision'], 1)
        stale = self.client.put('/api/user/update_profile/', {
            'is_available': True, 'availability_revision': 0, 'display_name': 'Stale write',
        }, format='json')
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.data['profile']['availability_revision'], 1)
        self.assertFalse(stale.data['profile']['is_available'])
        self.second.userprofile.refresh_from_db()
        self.assertFalse(self.second.userprofile.is_available)
        self.assertEqual(self.second.userprofile.display_name, '')


class ProfileLocationConcurrencyTests(TransactionTestCase):
    def test_new_user_still_gets_one_profile(self):
        account = User.objects.create_user(username='profile-signal-created')
        self.assertEqual(UserProfile.objects.filter(user=account).count(), 1)
        self.assertEqual(account.userprofile.role, UserProfile.Role.USER)
        self.assertEqual(account.userprofile.availability_revision, 0)

    def test_user_save_does_not_restore_a_stale_cached_profile(self):
        account = User.objects.create_user(username='profile-signal-stale')
        cached = account.userprofile
        self.assertIsNone(cached.latitude)
        captured = timezone.now()
        UserProfile.objects.filter(pk=cached.pk).update(latitude=32, longitude=34, location_updated_at=captured)
        account.first_name = 'Changed'
        account.save(update_fields=['first_name'])
        cached.refresh_from_db()
        self.assertEqual((cached.latitude, cached.longitude, cached.location_updated_at), (32, 34, captured))

    def test_availability_update_does_not_overwrite_a_newer_location(self):
        account = User.objects.create_user(username='profile-location-race')
        older = timezone.now() - timedelta(minutes=2)
        UserProfile.objects.filter(user=account).update(latitude=1, longitude=1, location_updated_at=older)
        profile_read, resume = Event(), Event()
        original_is_valid = UserProfileSerializer.is_valid

        def pause_before_save(serializer, *args, **kwargs):
            valid = original_is_valid(serializer, *args, **kwargs)
            profile_read.set()
            if not resume.wait(10):
                raise RuntimeError('Timed out waiting to save profile')
            return valid

        def update_availability():
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(User.objects.get(pk=account.pk))
                return client.put('/api/user/update_profile/', {
                    'captured_user_id': str(account.pk), 'is_available': False, 'availability_revision': 0,
                }, format='json').status_code
            finally:
                close_old_connections()

        client = APIClient()
        client.force_authenticate(account)
        with patch.object(UserProfileSerializer, 'is_valid', autospec=True, side_effect=pause_before_save):
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(update_availability)
                try:
                    self.assertTrue(profile_read.wait(5))
                    captured = timezone.now()
                    response = client.post('/api/user/location/', {
                        'captured_user_id': str(account.pk), 'latitude': 32, 'longitude': 34,
                        'captured_at': captured.isoformat(),
                    }, format='json')
                    self.assertEqual(response.status_code, 200)
                finally:
                    resume.set()
                self.assertEqual(pending.result(timeout=10), 200)
        profile = UserProfile.objects.get(user=account)
        self.assertFalse(profile.is_available)
        self.assertEqual((profile.latitude, profile.longitude, profile.location_updated_at), (32, 34, captured))

    def test_delayed_unavailable_request_cannot_override_later_reenable(self):
        account = User.objects.create_user(username='availability-request-order')
        UserProfile.objects.filter(user=account).update(is_available=True)
        first_started, resume = Event(), Event()
        original_is_valid = UserProfileSerializer.is_valid

        def pause_first_update(serializer, *args, **kwargs):
            valid = original_is_valid(serializer, *args, **kwargs)
            if serializer.validated_data.get('is_available') is False and not first_started.is_set():
                first_started.set()
                if not resume.wait(10):
                    raise RuntimeError('Timed out waiting to finish first request')
            return valid

        def first_unavailable():
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(User.objects.get(pk=account.pk))
                response = client.put('/api/user/update_profile/', {
                    'captured_user_id': str(account.pk), 'is_available': False, 'availability_revision': 0,
                }, format='json')
                return response.status_code, response.data
            finally:
                close_old_connections()

        client = APIClient()
        client.force_authenticate(account)
        with patch.object(UserProfileSerializer, 'is_valid', autospec=True, side_effect=pause_first_update):
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(first_unavailable)
                try:
                    self.assertTrue(first_started.wait(5))
                    self.assertEqual(client.put('/api/user/update_profile/', {
                        'captured_user_id': str(account.pk), 'is_available': False, 'availability_revision': 0,
                    }, format='json').status_code, 200)
                    self.assertEqual(client.put('/api/user/update_profile/', {
                        'captured_user_id': str(account.pk), 'is_available': True, 'availability_revision': 1,
                    }, format='json').status_code, 200)
                finally:
                    resume.set()
                status_code, data = pending.result(timeout=10)
                self.assertEqual(status_code, 409)
                self.assertTrue(data['profile']['is_available'])
                self.assertEqual(data['profile']['availability_revision'], 2)
        self.assertTrue(UserProfile.objects.get(user=account).is_available)

    def test_late_enable_does_not_override_newer_unavailable_intent(self):
        account = User.objects.create_user(username='availability-late-enable')
        enabled_started, resume = Event(), Event()
        original_is_valid = UserProfileSerializer.is_valid

        def pause_enable(serializer, *args, **kwargs):
            valid = original_is_valid(serializer, *args, **kwargs)
            if serializer.validated_data.get('is_available') is True:
                enabled_started.set()
                if not resume.wait(10):
                    raise RuntimeError('Timed out waiting to finish enable')
            return valid

        def first_enable():
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(User.objects.get(pk=account.pk))
                return client.put('/api/user/update_profile/', {
                    'is_available': True, 'availability_revision': 0,
                }, format='json').status_code
            finally:
                close_old_connections()

        client = APIClient()
        client.force_authenticate(account)
        with patch.object(UserProfileSerializer, 'is_valid', autospec=True, side_effect=pause_enable):
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(first_enable)
                try:
                    self.assertTrue(enabled_started.wait(5))
                    response = client.put('/api/user/update_profile/', {
                        'is_available': False, 'availability_revision': 0,
                    }, format='json')
                    self.assertEqual(response.status_code, 200)
                finally:
                    resume.set()
                self.assertEqual(pending.result(timeout=10), 409)
        profile = UserProfile.objects.get(user=account)
        self.assertFalse(profile.is_available)
        self.assertEqual(profile.availability_revision, 1)

    def test_only_one_of_two_simultaneous_same_revision_writes_succeeds(self):
        account = User.objects.create_user(username='availability-simultaneous')
        both_validated = Barrier(2)
        original_is_valid = UserProfileSerializer.is_valid

        def wait_for_other(serializer, *args, **kwargs):
            valid = original_is_valid(serializer, *args, **kwargs)
            both_validated.wait(timeout=10)
            return valid

        def update(value):
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(User.objects.get(pk=account.pk))
                return client.put('/api/user/update_profile/', {
                    'is_available': value, 'availability_revision': 0,
                }, format='json').status_code
            finally:
                close_old_connections()

        with patch.object(UserProfileSerializer, 'is_valid', autospec=True, side_effect=wait_for_other):
            with ThreadPoolExecutor(max_workers=2) as pool:
                responses = list(pool.map(update, [False, True]))
        self.assertEqual(sorted(responses), [200, 409])
        self.assertEqual(UserProfile.objects.get(user=account).availability_revision, 1)
