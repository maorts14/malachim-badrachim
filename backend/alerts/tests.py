import re
import asyncio
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from datetime import timedelta
from threading import Barrier, Event
from types import SimpleNamespace
from unittest.mock import patch

import jwt

from django.contrib.auth.models import User
from django.contrib.gis.geos import Point
from django.contrib.sessions.backends.db import SessionStore
from django.core import mail
from django.core.management import call_command
from django.db import close_old_connections, transaction
from django.test import TransactionTestCase
from django.test import override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase, APIClient
from rest_framework_simplejwt.tokens import RefreshToken
from asgiref.sync import async_to_sync, sync_to_async
from channels.testing import WebsocketCommunicator

from .models import Alert, AlertAssignment, DeviceRegistration, Group, Message, MobileSession, Notification, UserProfile
from .realtime import publish_message_created
from .mobile_sessions import issue_mobile_refresh


class InfrastructureHealthTests(APITestCase):
    def test_health_check_requires_a_reachable_database(self):
        response = self.client.get('/api/health/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.json(), {'status': 'ok'})


class AuthApiTests(APITestCase):
    def test_profile_deletion_is_not_an_account_management_action(self):
        manager = User.objects.create_user(username='delete-guard-manager')
        manager.userprofile.role = UserProfile.Role.MANAGER
        manager.userprofile.save(update_fields=['role'])
        superuser = User.objects.create_superuser(username='delete-guard-superuser', password='strongpass123')
        volunteer = User.objects.create_user(username='delete-guard-volunteer')
        self.client.force_authenticate(manager)
        for target in (manager, superuser, volunteer):
            with self.subTest(target=target.username):
                result = self.client.delete(f'/api/user/{target.userprofile.pk}/')
                self.assertEqual(result.status_code, 405)
                self.assertTrue(User.objects.filter(pk=target.pk).exists())
                self.assertTrue(UserProfile.objects.filter(user=target).exists())

    def test_location_rejects_boolean_coordinates_without_overwriting_location(self):
        volunteer = User.objects.create_user(username='location-boolean')
        self.client.force_authenticate(volunteer)
        self.assertEqual(self.client.post('/api/user/location/', [], format='json').status_code, 400)
        for latitude, longitude in ((True, 34), (32, False)):
            with self.subTest(latitude=latitude, longitude=longitude):
                result = self.client.post('/api/user/location/', {
                    'latitude': latitude, 'longitude': longitude,
                }, format='json')
                self.assertEqual(result.status_code, 400)
                volunteer.userprofile.refresh_from_db()
                self.assertIsNone(volunteer.userprofile.latitude)
                self.assertIsNone(volunteer.userprofile.longitude)
        result = self.client.post('/api/user/location/', {'latitude': 0, 'longitude': 0}, format='json')
        self.assertEqual(result.status_code, 200)

    def test_email_username_length_boundaries_for_both_account_creation_flows(self):
        manager = User.objects.create_user(username='length-admin')
        manager.userprofile.role = UserProfile.Role.MANAGER
        manager.userprofile.save(update_fields=['role'])
        address = lambda local, domain_length: local * 64 + '@' + 'b' * 63 + '.' + 'c' * domain_length + '.com'
        self.assertEqual(len(address('a', 17)), 150)
        self.assertEqual(len(address('a', 18)), 151)

        self.client.force_authenticate(manager)
        manager_data = {'email': address('a', 17), 'password': 'strongpass123', 'display_name': 'Name', 'role': 'user'}
        self.assertEqual(self.client.post('/api/user/accounts/', manager_data, format='json').status_code, 201)
        manager_data['email'] = address('a', 18)
        rejected = self.client.post('/api/user/accounts/', manager_data, format='json')
        self.assertEqual(rejected.status_code, 400)
        self.assertIn('email', rejected.data)
        # Some Unicode characters expand when lowercased after field validation.
        manager_data['email'] = 'a' * 64 + '@' + 'b' * 63 + '.' + 'İ' * 17 + '.com'
        rejected = self.client.post('/api/user/accounts/', manager_data, format='json')
        self.assertEqual(rejected.status_code, 400)
        self.assertIn('email', rejected.data)

        self.client.force_authenticate(user=None)
        registration = {'email': address('d', 17), 'password': 'strongpass123', 'full_name': 'Name'}
        self.assertEqual(self.client.post('/api/auth/register/', registration, format='json').status_code, 201)
        registration['email'] = address('d', 18)
        rejected = self.client.post('/api/auth/register/', registration, format='json')
        self.assertEqual(rejected.status_code, 400)
        self.assertIn('email', rejected.data)
        registration['email'] = 'd' * 64 + '@' + 'b' * 63 + '.' + 'İ' * 17 + '.com'
        rejected = self.client.post('/api/auth/register/', registration, format='json')
        self.assertEqual(rejected.status_code, 400)
        self.assertIn('email', rejected.data)

    def test_registration_rejects_names_that_do_not_fit_user_fields(self):
        for name in ['a' * 151, 'First ' + 'b' * 151]:
            response = self.client.post('/api/auth/register/', {
                'email': 'long-name@example.test', 'password': 'strongpass123', 'full_name': name,
            }, format='json')
            self.assertEqual(response.status_code, 400)
            self.assertIn('full_name', response.data)

    def test_manager_creates_dispatcher_and_rejects_duplicate(self):
        manager = User.objects.create_user(username='create-admin')
        manager.userprofile.role = UserProfile.Role.MANAGER
        manager.userprofile.save(update_fields=['role'])
        self.client.force_authenticate(manager)
        body = {'email': 'NEW@example.test', 'password': 'strongpass123', 'display_name': 'New dispatcher', 'role': 'emergency_dispatcher'}
        response = self.client.post('/api/user/accounts/', body, format='json')
        self.assertEqual(response.status_code, 201)
        self.assertNotIn('password', response.data)
        account = User.objects.get(username='new@example.test')
        self.assertTrue(account.is_staff)
        self.assertTrue(account.check_password('strongpass123'))
        self.assertEqual(account.userprofile.role, UserProfile.Role.EMERGENCY_DISPATCHER)
        self.assertEqual(self.client.post('/api/user/accounts/', body, format='json').status_code, 400)
        self.client.force_authenticate(account)
        self.assertEqual(self.client.post('/api/user/accounts/', body, format='json').status_code, 403)

    def test_manager_changes_role_and_dispatcher_login_access(self):
        manager = User.objects.create_user(username='role-admin')
        manager.userprofile.role = UserProfile.Role.MANAGER
        manager.userprofile.save(update_fields=['role'])
        target = User.objects.create_user(username='role-target', password='strongpass123')
        self.client.force_authenticate(manager)
        response = self.client.patch(f'/api/user/{target.userprofile.pk}/', {'role': 'emergency_dispatcher'}, format='json')
        self.assertEqual(response.status_code, 200)
        target.refresh_from_db()
        self.assertTrue(target.is_staff)
        self.client.force_authenticate(user=None)
        self.assertEqual(self.client.post('/api/auth/session/login/', {'username': target.username, 'password': 'strongpass123'}, format='json').status_code, 200)

    @patch('alerts.views.retire_account_voice_rooms')
    def test_manager_deactivation_revokes_sessions_and_reactivation_does_not_restore_them(self, retire):
        from django.test import Client

        manager = User.objects.create_user(username='activation-admin')
        manager.userprofile.role = UserProfile.Role.MANAGER
        manager.userprofile.save(update_fields=['role'])
        target = User.objects.create_user(username='activation-target')
        web_client = Client()
        web_client.force_login(target)
        access = str(issue_mobile_refresh(target).access_token)
        self.client.force_authenticate(manager)
        endpoint = f'/api/user/{target.userprofile.pk}/account-status/'
        self.assertEqual(self.client.post(endpoint, {'is_active': False}, format='json').status_code, 200)
        self.assertEqual(self.client.post(endpoint, {'is_active': True}, format='json').status_code, 200)
        self.assertFalse(web_client.get('/api/auth/session/').json()['authenticated'])
        self.client.force_authenticate(user=None)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {access}')
        self.assertEqual(self.client.get('/api/auth/whoami/').status_code, 401)
        retire.assert_called_once()

    def test_nonmanager_and_self_cannot_manage_account(self):
        manager = User.objects.create_user(username='self-manager')
        manager.userprofile.role = UserProfile.Role.MANAGER
        manager.userprofile.save(update_fields=['role'])
        volunteer = User.objects.create_user(username='non-manager')
        self.client.force_authenticate(volunteer)
        self.assertEqual(self.client.post(f'/api/user/{manager.userprofile.pk}/account-status/', {'is_active': False}, format='json').status_code, 403)
        self.client.force_authenticate(manager)
        self.assertEqual(self.client.post(f'/api/user/{manager.userprofile.pk}/account-status/', {'is_active': False}, format='json').status_code, 400)
        self.assertEqual(self.client.patch(f'/api/user/{manager.userprofile.pk}/', {'role': 'user'}, format='json').status_code, 400)

    @override_settings(CORS_ALLOWED_ORIGINS=['http://localhost:5173'])
    def test_allowed_dashboard_origin_can_use_session_credentials(self):
        response = self.client.get('/api/auth/session/', HTTP_ORIGIN='http://localhost:5173')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['access-control-allow-origin'], 'http://localhost:5173')
        self.assertEqual(response['access-control-allow-credentials'], 'true')
        untrusted = self.client.get('/api/auth/session/', HTTP_ORIGIN='http://untrusted.example')
        self.assertNotIn('access-control-allow-origin', untrusted)

    def test_push_token_transfers_between_accounts_and_unregister_is_scoped(self):
        first = User.objects.create_user(username='first-device-user')
        second = User.objects.create_user(username='second-device-user')
        payload = {'push_token': 'shared-fcm-token', 'device_id': 'install-id', 'platform': 'android'}
        self.client.force_authenticate(first)
        self.assertEqual(self.client.post('/api/notifications/token', payload, format='json').status_code, 204)
        self.client.force_authenticate(second)
        self.assertEqual(self.client.post('/api/notifications/token', payload, format='json').status_code, 204)
        self.assertFalse(DeviceRegistration.objects.filter(user_uid=str(first.pk)).exists())
        self.assertTrue(DeviceRegistration.objects.filter(user_uid=str(second.pk), push_token='shared-fcm-token').exists())
        self.client.force_authenticate(first)
        self.assertEqual(self.client.delete('/api/notifications/token', {'device_id': 'install-id'}, format='json').status_code, 204)
        self.assertTrue(DeviceRegistration.objects.filter(user_uid=str(second.pk)).exists())
        self.client.force_authenticate(second)
        self.assertEqual(self.client.delete('/api/notifications/token', {'device_id': 'install-id'}, format='json').status_code, 204)
        self.assertFalse(DeviceRegistration.objects.filter(user_uid=str(second.pk)).exists())

    def test_notification_tokens_are_private_to_their_owner(self):
        owner = User.objects.create_user(username='token-owner')
        other = User.objects.create_user(username='token-other')
        own_token = Notification.objects.create(user=owner, token='own-token')
        other_token = Notification.objects.create(user=other, token='other-token')
        self.client.force_authenticate(owner)
        self.assertEqual([item['id'] for item in self.client.get('/api/notification/').data], [own_token.pk])
        self.assertEqual(self.client.get(f'/api/notification/{other_token.pk}/').status_code, 404)
        self.assertEqual(self.client.patch(f'/api/notification/{other_token.pk}/', {'token': 'changed'}, format='json').status_code, 404)
        self.assertEqual(self.client.delete(f'/api/notification/{other_token.pk}/').status_code, 404)
        other_token.refresh_from_db()
        self.assertEqual(other_token.token, 'other-token')

    def test_volunteer_can_set_availability_without_changing_role(self):
        user = User.objects.create_user(username='available-user')
        self.client.force_authenticate(user=user)
        self.assertIsNone(self.client.get('/api/user/profile/').data['is_available'])
        response = self.client.put('/api/user/update_profile/', {'is_available': True, 'availability_revision': 0, 'role': 'manager'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['is_available'])
        user.userprofile.refresh_from_db()
        self.assertEqual(user.userprofile.role, UserProfile.Role.USER)
        self.assertEqual(self.client.put('/api/user/update_profile/', {'is_available': 'invalid', 'availability_revision': 1}, format='json').status_code, 400)

    def test_location_accepts_zero_records_timestamp_and_rejects_invalid_coordinates(self):
        user = User.objects.create_user(username='location-user')
        self.client.force_authenticate(user=user)
        captured = timezone.now()
        response = self.client.post('/api/user/location/', {'latitude': 0, 'longitude': 0, 'captured_at': captured.isoformat()}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIsNotNone(response.data['location_updated_at'])
        for coordinates in ({'latitude': 91, 'longitude': 0}, {'latitude': 'bad', 'longitude': 0}):
            self.assertEqual(self.client.post('/api/user/location/', coordinates, format='json').status_code, 400)
        user.userprofile.refresh_from_db()
        self.assertEqual((user.userprofile.latitude, user.userprofile.longitude), (0, 0))

    def test_stale_or_legacy_location_does_not_replace_newer_fix(self):
        user = User.objects.create_user(username='location-order')
        self.client.force_authenticate(user=user)
        captured = timezone.now() - timedelta(hours=1)
        newer = {'latitude': 32, 'longitude': 34, 'captured_at': captured.isoformat()}
        self.assertEqual(self.client.post('/api/user/location/', newer, format='json').status_code, 200)
        older = {'latitude': 31, 'longitude': 35, 'captured_at': (captured - timedelta(hours=1)).isoformat()}
        self.assertEqual(self.client.post('/api/user/location/', older, format='json').status_code, 200)
        self.assertEqual(self.client.post('/api/user/location/', {'latitude': 30, 'longitude': 30}, format='json').status_code, 200)
        self.assertEqual(self.client.put('/api/user/update_profile/', {'latitude': 29, 'longitude': 29}, format='json').status_code, 200)
        user.userprofile.refresh_from_db()
        self.assertEqual((user.userprofile.latitude, user.userprofile.longitude, user.userprofile.location_updated_at), (32, 34, captured))
        future = {'latitude': 31, 'longitude': 35, 'captured_at': (timezone.now() + timedelta(days=1)).isoformat()}
        self.assertEqual(self.client.post('/api/user/location/', future, format='json').status_code, 400)

    def test_location_captured_by_another_account_is_rejected(self):
        first = User.objects.create_user(username='fix-owner')
        second = User.objects.create_user(username='different-session')
        self.client.force_authenticate(second)
        payload = {'latitude': 32, 'longitude': 34, 'captured_at': timezone.now().isoformat(), 'captured_user_id': str(first.pk)}
        self.assertEqual(self.client.post('/api/user/location/', payload, format='json').status_code, 403)
        second.userprofile.refresh_from_db()
        self.assertIsNone(second.userprofile.latitude)
        payload['captured_user_id'] = str(second.pk)
        self.assertEqual(self.client.post('/api/user/location/', payload, format='json').status_code, 200)

    def register(self, email='new@example.com', password='strongpass123'):
        return self.client.post(
            '/api/auth/register/',
            {'email': email, 'password': password, 'full_name': 'New Responder'},
            format='json',
        )

    def test_register_jwt_and_whoami(self):
        registered = self.register()
        self.assertEqual(registered.status_code, status.HTTP_201_CREATED)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {registered.data['access']}")
        whoami = self.client.get('/api/auth/whoami/')
        self.assertEqual(whoami.status_code, status.HTTP_200_OK)
        self.assertEqual(whoami.data['user']['email'], 'new@example.com')

    def test_logout_revokes_all_access_tokens_in_one_session_only(self):
        User.objects.create_user(username='mobile-session', password='strongpass123')
        first = self.client.post('/api/token/', {'username': 'mobile-session', 'password': 'strongpass123'}, format='json').data
        second = self.client.post('/api/token/', {'username': 'mobile-session', 'password': 'strongpass123'}, format='json').data
        refreshed = self.client.post('/api/token/refresh/', {'refresh': first['refresh']}, format='json')
        self.assertEqual(refreshed.status_code, 200)
        current = refreshed.data
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {current['access']}")
        self.assertEqual(self.client.post('/api/auth/logout/', {'refresh': current['refresh']}, format='json').status_code, 205)
        for access in [first['access'], current['access']]:
            self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {access}')
            self.assertEqual(self.client.get('/api/auth/whoami/').status_code, 401)
        self.client.credentials()
        self.assertEqual(self.client.post('/api/token/refresh/', {'refresh': current['refresh']}, format='json').status_code, 401)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {second['access']}")
        self.assertEqual(self.client.get('/api/auth/whoami/').status_code, 200)

    def test_deferred_logout_revokes_rotated_session_without_touching_new_registration(self):
        User.objects.create_user(username='deferred-logout', password='strongpass123')
        first = self.client.post('/api/token/', {'username': 'deferred-logout', 'password': 'strongpass123'}, format='json').data
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {first['access']}")
        device = {'push_token': 'device-token', 'device_id': 'installation', 'platform': 'android'}
        self.assertEqual(self.client.post('/api/notifications/token', device, format='json').status_code, 204)
        self.client.credentials()
        rotated = self.client.post('/api/token/refresh/', {'refresh': first['refresh']}, format='json').data
        second = self.client.post('/api/token/', {'username': 'deferred-logout', 'password': 'strongpass123'}, format='json').data
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {second['access']}")
        self.assertEqual(self.client.post('/api/notifications/token', device, format='json').status_code, 204)
        self.client.credentials()
        self.assertEqual(self.client.post('/api/auth/revoke-session/', {'refresh': first['refresh']}, format='json').status_code, 204)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {rotated['access']}")
        self.assertEqual(self.client.get('/api/auth/whoami/').status_code, 401)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {second['access']}")
        self.assertEqual(self.client.get('/api/auth/whoami/').status_code, 200)
        self.assertTrue(DeviceRegistration.objects.filter(push_token='device-token').exists())

    def test_deferred_logout_rejects_access_tokens_and_invalid_signatures(self):
        User.objects.create_user(username='deferred-invalid', password='strongpass123')
        tokens = self.client.post('/api/token/', {'username': 'deferred-invalid', 'password': 'strongpass123'}, format='json').data
        for invalid in [tokens['access'], 'not-a-token']:
            self.assertEqual(self.client.post('/api/auth/revoke-session/', {'refresh': invalid}, format='json').status_code, 204)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
        self.assertEqual(self.client.get('/api/auth/whoami/').status_code, 200)

    def test_deferred_logout_removes_only_its_registered_device(self):
        User.objects.create_user(username='deferred-device', password='strongpass123')
        tokens = self.client.post('/api/token/', {'username': 'deferred-device', 'password': 'strongpass123'}, format='json').data
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
        self.assertEqual(self.client.post('/api/notifications/token', {'push_token': 'deferred-token', 'device_id': 'device', 'platform': 'android'}, format='json').status_code, 204)
        self.client.credentials()
        self.assertEqual(self.client.post('/api/auth/revoke-session/', {'refresh': tokens['refresh']}, format='json').status_code, 204)
        self.assertFalse(DeviceRegistration.objects.filter(push_token='deferred-token').exists())

    def test_deferred_logout_accepts_expired_signed_refresh_only_for_revocation(self):
        user = User.objects.create_user(username='deferred-expired')
        refresh = issue_mobile_refresh(user)
        access = str(refresh.access_token)
        refresh.set_exp(lifetime=timedelta(seconds=-5))
        self.assertEqual(self.client.post('/api/auth/revoke-session/', {'refresh': str(refresh)}, format='json').status_code, 204)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {access}')
        self.assertEqual(self.client.get('/api/auth/whoami/').status_code, 401)

    def test_legacy_tokens_without_session_require_sign_in(self):
        user = User.objects.create_user(username='legacy-mobile')
        legacy = RefreshToken.for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {legacy.access_token}')
        self.assertEqual(self.client.get('/api/auth/whoami/').status_code, 401)
        self.client.credentials()
        self.assertEqual(self.client.post('/api/token/refresh/', {'refresh': str(legacy)}, format='json').status_code, 401)

    def test_expired_session_cleanup_keeps_unexpired_sessions(self):
        user = User.objects.create_user(username='session-cleanup')
        expired = MobileSession.objects.create(user=user, expires_at=timezone.now() - timedelta(days=1))
        active = MobileSession.objects.create(user=user, expires_at=timezone.now() + timedelta(days=1))
        DeviceRegistration.objects.create(user_uid=str(user.pk), device_id='expired', push_token='expired-token', mobile_session=expired)
        DeviceRegistration.objects.create(user_uid=str(user.pk), device_id='active', push_token='active-token', mobile_session=active)
        call_command('prune_mobile_sessions', verbosity=0)
        self.assertFalse(MobileSession.objects.filter(pk=expired.pk).exists())
        self.assertTrue(MobileSession.objects.filter(pk=active.pk).exists())
        self.assertFalse(DeviceRegistration.objects.filter(push_token='expired-token').exists())
        self.assertTrue(DeviceRegistration.objects.filter(push_token='active-token').exists())

    def test_session_login_establishes_dispatcher_session(self):
        User.objects.create_user(
            username='dispatcher', email='dispatcher@example.com', password='strongpass123', is_staff=True,
        )
        dispatcher = User.objects.get(username='dispatcher')
        dispatcher.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        dispatcher.userprofile.save(update_fields=['role'])
        anonymous = self.client.get('/api/auth/session/')
        self.assertFalse(anonymous.data['authenticated'])
        logged_in = self.client.post(
            '/api/auth/session/login/',
            {'username': 'dispatcher@example.com', 'password': 'strongpass123'}, format='json',
        )
        self.assertEqual(logged_in.status_code, status.HTTP_200_OK)
        self.assertTrue(logged_in.data['authenticated'])
        self.assertEqual(self.client.get('/api/auth/session/').data['user']['username'], 'dispatcher')
        self.assertEqual(self.client.post('/api/auth/session/logout/').status_code, status.HTTP_204_NO_CONTENT)

    def test_session_login_rejects_non_dispatcher(self):
        User.objects.create_user(username='volunteer', password='strongpass123')
        response = self.client.post('/api/auth/session/login/', {'username': 'volunteer', 'password': 'strongpass123'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_session_login_rejects_staff_without_dispatcher_role(self):
        User.objects.create_user(username='staff-volunteer', password='strongpass123', is_staff=True)
        response = self.client.post('/api/auth/session/login/', {'username': 'staff-volunteer', 'password': 'strongpass123'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    @override_settings(
        PASSWORD_RESET_URL='rescuealert://reset-password/{uid}/{token}',
        EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend',
    )
    def test_password_reset_request_does_not_expose_account_existence(self):
        User.objects.create_user(username='reset@example.com', email='reset@example.com', password='strongpass123')
        existing = self.client.post('/api/auth/password-reset/', {'email': 'reset@example.com'}, format='json')
        unknown = self.client.post('/api/auth/password-reset/', {'email': 'unknown@example.com'}, format='json')
        self.assertEqual(existing.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(unknown.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(len(mail.outbox), 1)
        self.assertIn('rescuealert://reset-password/', mail.outbox[0].body)
        match = re.search(r'reset-password/([^/]+)/([^\s]+)', mail.outbox[0].body)
        self.assertIsNotNone(match)
        confirmed = self.client.post(
            f'/api/auth/password-reset/{match.group(1)}/{match.group(2)}/',
            {'password': 'newstrongpass123'},
            format='json',
        )
        self.assertEqual(confirmed.status_code, status.HTTP_204_NO_CONTENT)
        self.assertTrue(User.objects.get(username='reset@example.com').check_password('newstrongpass123'))
        reused = self.client.post(
            f'/api/auth/password-reset/{match.group(1)}/{match.group(2)}/',
            {'password': 'anotherstrongpass123'}, format='json',
        )
        self.assertEqual(reused.status_code, status.HTTP_400_BAD_REQUEST)

    @override_settings(PASSWORD_RESET_URL='')
    def test_unconfigured_password_reset_fails_for_all_accounts(self):
        User.objects.create_user(username='known', email='known@example.com')
        for email in ['known@example.com', 'unknown@example.com']:
            self.assertEqual(self.client.post('/api/auth/password-reset/', {'email': email}, format='json').status_code, 503)


class AlertDispatchContractTests(APITestCase):
    def test_incident_coordinates_reject_boolean_values(self):
        self.client.force_authenticate(self.manager)
        for latitude, longitude in ((True, 34), (32, False)):
            with self.subTest(latitude=latitude, longitude=longitude):
                response = self.client.post('/api/alerts/', {
                    'title': 'Invalid coordinate', 'latitude': latitude, 'longitude': longitude,
                }, format='json')
                self.assertEqual(response.status_code, 400)
                self.assertFalse(Alert.objects.filter(title='Invalid coordinate').exists())
                response = self.client.patch(f'/api/alerts/{self.alert.pk}/', {
                    'latitude': latitude, 'longitude': longitude,
                }, format='json')
                self.assertEqual(response.status_code, 400)

        response = self.client.post('/api/alerts/', {
            'title': 'Origin', 'latitude': 0, 'longitude': 0,
        }, format='json')
        self.assertEqual(response.status_code, 201)

    def test_dispatch_and_respond_reject_non_object_payloads(self):
        assignment = AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager)
        for user, action in ((self.manager, 'dispatch'), (self.volunteer, 'respond')):
            self.client.force_authenticate(user)
            for body in ([], ['bad'], 'bad', 42):
                with self.subTest(action=action, body=body):
                    result = self.client.post(f'/api/alerts/{self.alert.pk}/{action}/', body, format='json')
                    self.assertEqual(result.status_code, 400)
        assignment.refresh_from_db()
        self.assertEqual(assignment.status, AlertAssignment.Status.PENDING)

    def test_respond_rejects_invalid_types_without_changing_assignment(self):
        assignment = AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager)
        self.client.force_authenticate(self.volunteer)
        for value in ([], {}, None, False, 1, 'unexpected'):
            with self.subTest(value=value):
                result = self.client.post(f'/api/alerts/{self.alert.pk}/respond/', {'response': value}, format='json')
                self.assertEqual(result.status_code, 400)
                self.assertIn('response', result.data)
                assignment.refresh_from_db()
                self.assertEqual(assignment.status, AlertAssignment.Status.PENDING)

    def setUp(self):
        self.manager = User.objects.create_user(username='manager')
        self.manager.userprofile.role = UserProfile.Role.MANAGER
        self.manager.userprofile.save(update_fields=['role'])
        self.volunteer = User.objects.create_user(username='volunteer')
        self.alert = Alert.objects.create(
            title='Roadside collision',
            description='One lightly injured person',
            location=Point(34.8, 32.1, srid=4326),
            priority=Alert.Priority.HIGH,
        )

    def test_incident_coordinates_are_required_valid_and_updated_together(self):
        self.client.force_authenticate(user=self.manager)
        endpoint = '/api/alerts/'
        for payload in (
            {'title': 'Missing location'},
            {'title': 'Missing longitude', 'latitude': 32},
            {'title': 'Invalid latitude', 'latitude': 91, 'longitude': 34},
            {'title': 'Invalid longitude', 'latitude': 32, 'longitude': 181},
        ):
            with self.subTest(payload=payload):
                self.assertEqual(self.client.post(endpoint, payload, format='json').status_code, 400)
        created = self.client.post(endpoint, {'title': 'Zero coordinates', 'latitude': 0, 'longitude': 0}, format='json')
        self.assertEqual(created.status_code, 201)
        self.assertEqual((created.data['latitude'], created.data['longitude']), (0, 0))
        partial = self.client.patch(f'/api/alerts/{self.alert.pk}/', {'latitude': 33}, format='json')
        self.assertEqual(partial.status_code, 400)
        self.alert.refresh_from_db()
        self.assertEqual((self.alert.latitude, self.alert.longitude), (32.1, 34.8))
        changed = self.client.patch(f'/api/alerts/{self.alert.pk}/', {'latitude': 33, 'longitude': 35}, format='json')
        self.assertEqual(changed.status_code, 200)
        self.alert.refresh_from_db()
        self.assertEqual((self.alert.latitude, self.alert.longitude), (33, 35))

    def test_nearby_rejects_invalid_coordinates_and_radius(self):
        self.client.force_authenticate(user=self.volunteer)
        for params in (
            {'lat': 'nan', 'lon': '34', 'radius': '100'},
            {'lat': '91', 'lon': '34', 'radius': '100'},
            {'lat': '32', 'lon': '181', 'radius': '100'},
            {'lat': '32', 'lon': '34', 'radius': '-1'},
            {'lat': '32', 'lon': '34', 'radius': '40075018'},
        ):
            with self.subTest(params=params):
                self.assertEqual(self.client.get('/api/alerts/nearby/', params).status_code, 400)
        self.assertEqual(self.client.get('/api/alerts/nearby/', {'lat': '0', 'lon': '0', 'radius': '0'}).status_code, 200)

    def test_direct_incident_status_updates_cannot_bypass_assignment_states(self):
        self.client.force_authenticate(self.manager)
        for status_value in ('DISPATCHED', 'ACCEPTED', 'IN_PROGRESS', 'RESOLVED', 'CANCELLED'):
            response = self.client.post('/api/alerts/', {
                'title': 'Invalid initial state', 'latitude': 32, 'longitude': 34, 'status': status_value,
            }, format='json')
            self.assertEqual(response.status_code, 400)
        for status_value in ('DISPATCHED', 'ACCEPTED', 'IN_PROGRESS'):
            response = self.client.patch(f'/api/alerts/{self.alert.pk}/', {'status': status_value}, format='json')
            self.assertEqual(response.status_code, 400)
        self.alert.refresh_from_db()
        self.assertEqual(self.alert.status, Alert.Status.OPEN)

    @patch('alerts.views.send_alert_closed_notification')
    def test_closed_incident_status_cannot_be_reopened_or_changed(self, notify):
        self.client.force_authenticate(self.manager)
        with self.captureOnCommitCallbacks(execute=True):
            closed = self.client.patch(f'/api/alerts/{self.alert.pk}/', {'status': 'CANCELLED'}, format='json')
        self.assertEqual(closed.status_code, 200)
        for status_value in ('OPEN', 'DISPATCHED', 'ACCEPTED', 'IN_PROGRESS', 'RESOLVED'):
            response = self.client.patch(f'/api/alerts/{self.alert.pk}/', {'status': status_value}, format='json')
            self.assertEqual(response.status_code, 400)
        self.alert.refresh_from_db()
        self.assertEqual(self.alert.status, Alert.Status.CANCELLED)
        notify.assert_called_once()

    def test_nearby_distance_and_current_discovery_visibility(self):
        near_open = Alert.objects.create(title='Nearby open', location=Point(34.8, 32.101, srid=4326))
        far_open = Alert.objects.create(title='Far open', location=Point(34.8, 33, srid=4326))
        assigned = Alert.objects.create(title='Assigned', location=Point(34.8, 32.102, srid=4326), status=Alert.Status.DISPATCHED)
        unassigned = Alert.objects.create(title='Not assigned', location=Point(34.8, 32.103, srid=4326), status=Alert.Status.DISPATCHED)
        declined = Alert.objects.create(title='Declined', location=Point(34.8, 32.104, srid=4326), status=Alert.Status.DISPATCHED)
        declined_open = Alert.objects.create(title='Declined open', location=Point(34.8, 32.105, srid=4326))
        AlertAssignment.objects.create(alert=assigned, user=self.volunteer, dispatched_by=self.manager)
        AlertAssignment.objects.create(alert=declined, user=self.volunteer, dispatched_by=self.manager, status=AlertAssignment.Status.DECLINED)
        AlertAssignment.objects.create(alert=declined_open, user=self.volunteer, dispatched_by=self.manager, status=AlertAssignment.Status.DECLINED)
        self.client.force_authenticate(self.volunteer)
        response = self.client.get('/api/alerts/nearby/', {'lat': '32.1', 'lon': '34.8', 'radius': '1000'})
        self.assertEqual(response.status_code, 200)
        ids = {item['id'] for item in response.data}
        self.assertIn(near_open.pk, ids)
        self.assertIn(assigned.pk, ids)
        self.assertNotIn(far_open.pk, ids)
        self.assertNotIn(unassigned.pk, ids)
        self.assertNotIn(declined.pk, ids)
        self.assertNotIn(declined_open.pk, ids)

    @patch('alerts.views.send_alert_assignment_notification')
    def test_redispatch_only_notifies_new_or_declined_volunteers(self, notify):
        other = User.objects.create_user(username='other-volunteer')
        existing = AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager, status=AlertAssignment.Status.ACCEPTED)
        self.client.force_authenticate(self.manager)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(f'/api/alerts/{self.alert.id}/dispatch/', {'user_ids': [self.volunteer.pk, other.pk]}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(notify.call_args.kwargs['user_ids'], [other.pk])
        self.assertEqual(len(response.data['assignments']), 2)
        existing.refresh_from_db()
        self.assertEqual(existing.status, AlertAssignment.Status.ACCEPTED)

    def test_dispatch_rejects_non_integer_or_out_of_range_account_ids(self):
        self.client.force_authenticate(self.manager)
        for invalid_id in (True, float(self.volunteer.pk) + 0.9, str(self.volunteer.pk), 0, -1, 2**80):
            with self.subTest(user_id=invalid_id):
                response = self.client.post(f'/api/alerts/{self.alert.pk}/dispatch/', {'user_ids': [invalid_id]}, format='json')
                self.assertEqual(response.status_code, 400)
                self.assertFalse(AlertAssignment.objects.filter(alert=self.alert).exists())

    @patch('alerts.views.send_alert_assignment_notification')
    def test_remind_pending_only_notifies_pending_assignees(self, notify):
        accepted = User.objects.create_user(username='already-accepted')
        pending = AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager)
        AlertAssignment.objects.create(alert=self.alert, user=accepted, dispatched_by=self.manager, status=AlertAssignment.Status.ACCEPTED)
        url = f'/api/alerts/{self.alert.pk}/remind-pending/'
        self.client.force_authenticate(self.volunteer)
        self.assertEqual(self.client.post(url, {}, format='json').status_code, 403)
        self.client.force_authenticate(self.manager)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(url, {}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['pending_count'], 1)
        self.assertEqual(notify.call_args.kwargs['user_ids'], [self.volunteer.pk])
        pending.refresh_from_db()
        self.assertEqual(pending.status, AlertAssignment.Status.PENDING)
        pending.status = AlertAssignment.Status.DECLINED
        pending.save(update_fields=['status'])
        self.assertEqual(self.client.post(url, {}, format='json').status_code, 400)
        self.alert.status = Alert.Status.RESOLVED
        self.alert.save(update_fields=['status'])
        self.assertEqual(self.client.post(url, {}, format='json').status_code, 400)

    def test_assignment_state_is_personal_and_closed_events_cannot_be_reopened(self):
        other = User.objects.create_user(username='other-volunteer')
        AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager, status=AlertAssignment.Status.ACCEPTED)
        AlertAssignment.objects.create(alert=self.alert, user=other, dispatched_by=self.manager)
        self.alert.status = Alert.Status.ACCEPTED
        self.alert.save()
        self.client.force_authenticate(other)
        self.assertEqual(self.client.get(f'/api/alerts/{self.alert.id}/').data['my_assignment_status'], 'PENDING')
        self.assertEqual(self.client.post(f'/api/alerts/{self.alert.id}/respond/', {'response': 'arrive'}, format='json').status_code, 400)
        accepted = self.client.post(f'/api/alerts/{self.alert.id}/respond/', {'response': 'accept'}, format='json')
        self.assertEqual(accepted.data['my_assignment_status'], 'ACCEPTED')
        self.alert.status = Alert.Status.RESOLVED
        self.alert.save()
        self.assertEqual(self.client.post(f'/api/alerts/{self.alert.id}/respond/', {'response': 'arrive'}, format='json').status_code, 400)
        self.alert.refresh_from_db()
        self.assertEqual(self.alert.status, Alert.Status.RESOLVED)
        self.assertEqual(self.client.post('/api/alerts/999999/respond/', {'response': 'accept'}, format='json').status_code, 404)

    def test_another_volunteer_declining_does_not_hide_my_incident(self):
        other = User.objects.create_user(username='declining-volunteer')
        AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager, status=AlertAssignment.Status.ACCEPTED)
        AlertAssignment.objects.create(alert=self.alert, user=other, dispatched_by=self.manager, status=AlertAssignment.Status.DECLINED)
        self.client.force_authenticate(self.volunteer)
        self.assertEqual(self.client.get(f'/api/alerts/{self.alert.pk}/').status_code, 200)
        self.assertIn(self.alert.pk, [item['id'] for item in self.client.get('/api/alerts/').data])
        self.client.force_authenticate(other)
        self.assertEqual(self.client.get(f'/api/alerts/{self.alert.pk}/').status_code, 404)

    @patch('alerts.notifications.firebase_admin.get_app')
    @patch('alerts.notifications.messaging.send_each_for_multicast')
    def test_dispatch_targets_registered_device_with_event_link(self, send, _get_app):
        send.return_value = SimpleNamespace(success_count=1, failure_count=0)
        DeviceRegistration.objects.create(
            user_uid=str(self.volunteer.pk), device_id='test-device',
            push_token='test-token', platform='android',
        )
        self.client.force_authenticate(user=self.manager)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(
                f'/api/alerts/{self.alert.id}/dispatch/',
                {'user_ids': [self.volunteer.id]}, format='json',
            )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        message = send.call_args.args[0]
        self.assertEqual(message.tokens, ['test-token'])
        self.assertEqual(message.data['deepLink'], f'rescue://events/{self.alert.id}')
        self.assertNotIn(self.alert.title, message.notification.title)
        self.assertNotIn(self.alert.description, message.notification.body)

    @patch('alerts.notifications.messaging.send_each_for_multicast')
    @patch('alerts.notifications.firebase_admin.initialize_app')
    @patch('alerts.notifications.credentials.Certificate')
    @patch('alerts.notifications.firebase_admin.get_app', side_effect=ValueError)
    def test_notification_initializes_firebase_when_needed(self, _get_app, certificate, initialize, send):
        from .notifications import send_alert_assignment_notification

        send.return_value = SimpleNamespace(success_count=1, failure_count=0)
        AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager)
        DeviceRegistration.objects.create(
            user_uid=str(self.volunteer.pk), device_id='test-device',
            push_token='test-token', platform='android',
        )
        send_alert_assignment_notification(alert=self.alert, user_ids=[self.volunteer.pk])
        initialize.assert_called_once()
        send.assert_called_once()

    @patch('alerts.notifications.firebase_admin.get_app')
    @patch('alerts.notifications.messaging.send_each_for_multicast')
    def test_notification_batches_and_continues_after_failed_batch(self, send, _get_app):
        from .notifications import send_alert_assignment_notification

        AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager)
        DeviceRegistration.objects.bulk_create([
            DeviceRegistration(user_uid=str(self.volunteer.pk), device_id=f'device-{index}',
                               push_token=f'token-{index}', platform='android')
            for index in range(501)
        ])
        send.side_effect = [RuntimeError('FCM unavailable'), SimpleNamespace(success_count=1, failure_count=0)]
        with self.assertLogs('alerts.notifications', level='ERROR'):
            delivered = send_alert_assignment_notification(alert=self.alert, user_ids=[self.volunteer.pk])
        self.assertEqual(delivered, 1)
        self.assertEqual([len(call.args[0].tokens) for call in send.call_args_list], [500, 1])

    @patch('alerts.notifications.messaging.send_each_for_multicast')
    def test_notification_skips_closed_incidents_and_non_pending_assignments(self, send):
        from .notifications import send_alert_assignment_notification

        assignment = AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager)
        DeviceRegistration.objects.create(user_uid=str(self.volunteer.pk), device_id='device', push_token='token', platform='android')
        assignment.status = AlertAssignment.Status.ACCEPTED
        assignment.save(update_fields=['status'])
        self.assertEqual(send_alert_assignment_notification(alert=self.alert, user_ids=[self.volunteer.pk]), 0)
        assignment.status = AlertAssignment.Status.PENDING
        assignment.save(update_fields=['status'])
        self.alert.status = Alert.Status.RESOLVED
        self.alert.save(update_fields=['status'])
        self.assertEqual(send_alert_assignment_notification(alert=self.alert, user_ids=[self.volunteer.pk]), 0)
        send.assert_not_called()

    @patch('alerts.notifications.firebase_admin.get_app')
    @patch('alerts.notifications.messaging.send_each_for_multicast')
    def test_cancellation_notifies_active_assignees_once_and_not_declined(self, send, _get_app):
        declined = User.objects.create_user(username='declined-close-notification')
        AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager,
                                       status=AlertAssignment.Status.ACCEPTED)
        AlertAssignment.objects.create(alert=self.alert, user=declined, dispatched_by=self.manager,
                                       status=AlertAssignment.Status.DECLINED)
        DeviceRegistration.objects.create(user_uid=str(self.volunteer.pk), device_id='active-device', push_token='active-token')
        DeviceRegistration.objects.create(user_uid=str(declined.pk), device_id='declined-device', push_token='declined-token')
        send.return_value = SimpleNamespace(success_count=1, failure_count=0)
        self.client.force_authenticate(self.manager)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.patch(f'/api/alerts/{self.alert.pk}/', {'status': 'CANCELLED'}, format='json')
        self.assertEqual(response.status_code, 200)
        message = send.call_args.args[0]
        self.assertEqual(message.tokens, ['active-token'])
        self.assertEqual(message.data['type'], 'alert_closed')
        self.assertEqual(message.data['deepLink'], f'rescue://events/{self.alert.pk}')
        self.assertNotIn(self.alert.title, message.notification.body)
        with self.captureOnCommitCallbacks(execute=True):
            self.client.patch(f'/api/alerts/{self.alert.pk}/', {'status': 'CANCELLED'}, format='json')
        send.assert_called_once()

    @patch('alerts.notifications.messaging.send_each_for_multicast')
    def test_closure_notification_skips_if_incident_status_has_changed(self, send):
        from .notifications import send_alert_closed_notification

        AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager)
        DeviceRegistration.objects.create(user_uid=str(self.volunteer.pk), device_id='device', push_token='token')
        self.assertEqual(send_alert_closed_notification(alert_id=self.alert.pk, status=Alert.Status.CANCELLED), 0)
        send.assert_not_called()

    @patch('alerts.views.send_alert_closed_notification')
    def test_resolution_schedules_notification_after_commit(self, notify):
        self.client.force_authenticate(self.manager)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.patch(f'/api/alerts/{self.alert.pk}/', {'status': 'RESOLVED'}, format='json')
            notify.assert_not_called()
        self.assertEqual(response.status_code, 200)
        notify.assert_called_once_with(alert_id=self.alert.pk, status=Alert.Status.RESOLVED)

    def test_manager_can_dispatch_and_volunteer_can_accept(self):
        self.client.force_authenticate(user=self.manager)
        dispatch_response = self.client.post(
            f'/api/alerts/{self.alert.id}/dispatch/',
            {'user_ids': [self.volunteer.id]},
            format='json',
        )

        self.assertEqual(dispatch_response.status_code, status.HTTP_200_OK)
        self.alert.refresh_from_db()
        self.assertEqual(self.alert.status, Alert.Status.DISPATCHED)
        self.assertEqual(
            AlertAssignment.objects.get(alert=self.alert, user=self.volunteer).status,
            AlertAssignment.Status.PENDING,
        )

        self.client.force_authenticate(user=self.volunteer)
        response = self.client.post(
            f'/api/alerts/{self.alert.id}/respond/',
            {'response': 'accept'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.alert.refresh_from_db()
        self.assertEqual(self.alert.status, Alert.Status.ACCEPTED)
        self.assertEqual(response.data['assignments'][0]['status'], 'ACCEPTED')

    def test_volunteer_cannot_create_or_dispatch_alerts(self):
        self.client.force_authenticate(user=self.volunteer)
        create_response = self.client.post(
            '/api/alerts/',
            {
                'title': 'Unauthorised incident',
                'description': '',
                'latitude': 32.1,
                'longitude': 34.8,
                'priority': 'HIGH',
            },
            format='json',
        )
        dispatch_response = self.client.post(
            f'/api/alerts/{self.alert.id}/dispatch/',
            {'user_ids': [self.volunteer.id]},
            format='json',
        )

        self.assertEqual(create_response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(dispatch_response.status_code, status.HTTP_403_FORBIDDEN)

    def test_volunteer_can_update_contact_fields_but_not_role(self):
        self.client.force_authenticate(user=self.volunteer)
        response = self.client.put(
            '/api/user/update_profile/',
            {
                'display_name': 'Dana Volunteer',
                'phone': '+972501234567',
                'role': UserProfile.Role.MANAGER,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        profile = UserProfile.objects.get(user=self.volunteer)
        self.assertEqual(profile.display_name, 'Dana Volunteer')
        self.assertEqual(profile.phone, '+972501234567')
        self.assertEqual(profile.role, UserProfile.Role.USER)

    def test_volunteer_only_reads_and_posts_to_assigned_alert_context(self):
        other_alert = Alert.objects.create(
            title='Private incident',
            location=Point(34.81, 32.11, srid=4326),
        )
        AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager)
        Message.objects.create(sender=self.manager, alert=self.alert, title='Assigned', text='Proceed')
        Message.objects.create(sender=self.manager, alert=other_alert, title='Private', text='Do not expose')
        self.client.force_authenticate(user=self.volunteer)

        visible = self.client.get('/api/message/', {'alert': self.alert.id})
        forbidden = self.client.post(
            '/api/message/',
            {'alert': other_alert.id, 'title': 'Unauthorised', 'text': 'Nope'},
            format='json',
        )
        allowed = self.client.post(
            '/api/message/',
            {'alert': self.alert.id, 'title': 'On route', 'text': 'ETA five minutes'},
            format='json',
        )

        self.assertEqual(visible.status_code, status.HTTP_200_OK)
        self.assertEqual(len(visible.data), 1)
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(allowed.status_code, status.HTTP_201_CREATED)

    def test_messages_are_append_only_and_declined_assignment_loses_access(self):
        assignment = AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager)
        message = Message.objects.create(sender=self.manager, alert=self.alert, title='Instructions', text='Proceed')
        group = Group.objects.create(name='Test group')
        group.members.add(self.volunteer)
        self.client.force_authenticate(self.volunteer)
        self.assertEqual(self.client.patch(f'/api/message/{message.pk}/', {'text': 'Altered'}, format='json').status_code, 405)
        self.assertEqual(self.client.delete(f'/api/message/{message.pk}/').status_code, 405)
        self.assertEqual(self.client.post('/api/message/', {'title': 'Invalid', 'text': 'Both', 'alert': self.alert.pk, 'group': group.pk}, format='json').status_code, 400)
        assignment.status = AlertAssignment.Status.DECLINED
        assignment.save()
        self.assertEqual(len(self.client.get('/api/message/', {'alert': self.alert.pk}).data), 0)
        message.refresh_from_db()
        self.assertEqual(message.text, 'Proceed')

    def test_message_retry_is_idempotent_and_rejects_changed_content(self):
        AlertAssignment.objects.create(alert=self.alert, user=self.volunteer, dispatched_by=self.manager)
        self.client.force_authenticate(self.volunteer)
        payload = {'alert': self.alert.pk, 'title': 'Update', 'text': 'On my way',
                   'client_message_id': 'e24b47ac-d891-4a59-a3e1-31ece5f91c58'}
        first = self.client.post('/api/message/', payload, format='json')
        retry = self.client.post('/api/message/', payload, format='json')
        conflict = self.client.post('/api/message/', {**payload, 'text': 'Different'}, format='json')
        self.assertEqual(first.status_code, 201)
        self.assertEqual(retry.status_code, 201)
        self.assertEqual(first.data['id'], retry.data['id'])
        self.assertEqual(conflict.status_code, 400)
        self.assertEqual(Message.objects.filter(sender=self.volunteer).count(), 1)

    def test_volunteer_only_sees_groups_they_belong_to(self):
        visible_group = Group.objects.create(name='Visible group')
        visible_group.members.add(self.volunteer)
        Group.objects.create(name='Private group')
        self.client.force_authenticate(self.volunteer)

        response = self.client.get('/api/group/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual([group['name'] for group in response.data], ['Visible group'])
        self.assertEqual(
            response.data[0],
            {
                'id': visible_group.id,
                'name': 'Visible group',
                'members': [self.volunteer.id],
            },
        )

    def test_volunteer_can_post_only_to_a_group_they_belong_to(self):
        member_group = Group.objects.create(name='PTT responders')
        member_group.members.add(self.volunteer)
        private_group = Group.objects.create(name='Private radio')
        self.client.force_authenticate(self.volunteer)

        allowed = self.client.post(
            '/api/message/',
            {'group': member_group.id, 'title': 'Voice transmission', 'text': ''},
            format='json',
        )
        forbidden = self.client.post(
            '/api/message/',
            {'group': private_group.id, 'title': 'Unauthorised transmission', 'text': ''},
            format='json',
        )

        self.assertEqual(allowed.status_code, status.HTTP_201_CREATED)
        self.assertEqual(allowed.data['group'], member_group.id)
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)

    def test_profile_list_exposes_the_account_id_used_by_dispatch(self):
        self.client.force_authenticate(self.manager)

        response = self.client.get('/api/user/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        volunteer_profile = next(
            profile for profile in response.data
            if profile['username'] == self.volunteer.username
        )
        self.assertEqual(volunteer_profile['id'], self.volunteer.userprofile.id)
        self.assertEqual(volunteer_profile['user_id'], self.volunteer.id)


class CrossClientPersistenceTests(APITestCase):
    """Two independent clients prove operational data survives a client reload."""

    def setUp(self):
        self.dispatcher = User.objects.create_user(
            username='e2e-dispatcher', email='e2e-dispatcher@example.com', is_staff=True,
        )
        self.dispatcher.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        self.dispatcher.userprofile.save(update_fields=['role'])
        self.manager = User.objects.create_user(
            username='e2e-manager', email='e2e-manager@example.com', is_staff=True,
        )
        self.manager.userprofile.role = UserProfile.Role.MANAGER
        self.manager.userprofile.save(update_fields=['role'])
        self.volunteer = User.objects.create_user(
            username='e2e-volunteer', email='e2e-volunteer@example.com',
        )
        self.dispatcher_client = APIClient()
        self.dispatcher_client.force_authenticate(self.dispatcher)
        self.manager_client = APIClient()
        self.manager_client.force_authenticate(self.manager)
        self.volunteer_client = APIClient()
        self.volunteer_client.force_authenticate(self.volunteer)

    def test_incident_dispatch_and_message_are_visible_to_a_reloaded_volunteer_client(self):
        created = self.dispatcher_client.post(
            '/api/alerts/',
            {
                'title': 'E2E roadside incident',
                'description': 'Created by the dispatcher client',
                'latitude': 32.0853,
                'longitude': 34.7818,
                'priority': 'HIGH',
            },
            format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED)
        alert_id = created.data['id']

        dispatched = self.dispatcher_client.post(
            f'/api/alerts/{alert_id}/dispatch/',
            {'user_ids': [self.volunteer.id]},
            format='json',
        )
        self.assertEqual(dispatched.status_code, status.HTTP_200_OK)

        # A new client models a page/app reload rather than reusing local state.
        reloaded_volunteer = APIClient()
        reloaded_volunteer.force_authenticate(self.volunteer)
        visible_alerts = reloaded_volunteer.get('/api/alerts/')
        self.assertEqual(visible_alerts.status_code, status.HTTP_200_OK)
        visible_alert = next(item for item in visible_alerts.data if item['id'] == alert_id)
        self.assertEqual(visible_alert['assignments'][0]['user_id'], self.volunteer.id)

        sent = self.dispatcher_client.post(
            '/api/message/',
            {'alert': alert_id, 'title': 'Dispatch update', 'text': 'Proceed to the incident.'},
            format='json',
        )
        self.assertEqual(sent.status_code, status.HTTP_201_CREATED)

        reloaded_messages = reloaded_volunteer.get('/api/message/', {'alert': alert_id})
        self.assertEqual(reloaded_messages.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [(message['title'], message['text']) for message in reloaded_messages.data],
            [('Dispatch update', 'Proceed to the incident.')],
        )

    @patch('alerts.views.disconnect_removed_members')
    def test_group_membership_change_is_visible_after_client_reload(self, disconnect):
        created = self.manager_client.post(
            '/api/group/',
            {'name': 'E2E operational group', 'members': []},
            format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED)
        group_id = created.data['id']

        before_membership = self.volunteer_client.get('/api/group/')
        self.assertEqual(before_membership.status_code, status.HTTP_200_OK)
        self.assertNotIn(group_id, [group['id'] for group in before_membership.data])

        changed = self.manager_client.patch(
            f'/api/group/{group_id}/',
            {'members': [self.volunteer.id]},
            format='json',
        )
        self.assertEqual(changed.status_code, status.HTTP_200_OK)

        reloaded_volunteer = APIClient()
        reloaded_volunteer.force_authenticate(self.volunteer)
        after_add = reloaded_volunteer.get('/api/group/')
        self.assertEqual(after_add.status_code, status.HTTP_200_OK)
        self.assertEqual(
            next(group for group in after_add.data if group['id'] == group_id)['members'],
            [self.volunteer.id],
        )

        with self.captureOnCommitCallbacks(execute=True):
            removed = self.manager_client.patch(
                f'/api/group/{group_id}/',
                {'members': []},
                format='json',
            )
        self.assertEqual(removed.status_code, status.HTTP_200_OK)

        reloaded_after_removal = APIClient()
        reloaded_after_removal.force_authenticate(self.volunteer)
        after_removal = reloaded_after_removal.get('/api/group/')
        self.assertEqual(after_removal.status_code, status.HTTP_200_OK)
        self.assertNotIn(group_id, [group['id'] for group in after_removal.data])
        disconnect.assert_called_once_with(group_id, f'group-{group_id}', {self.volunteer.pk})


@override_settings(
    LIVEKIT_URL='ws://livekit.test:7880',
    LIVEKIT_API_KEY='test-key',
    LIVEKIT_API_SECRET='test-secret',
)
class PttRoomTokenTests(APITestCase):
    def setUp(self):
        self.manager = User.objects.create_user(username='ptt-manager')
        self.manager.userprofile.role = UserProfile.Role.MANAGER
        self.manager.userprofile.save(update_fields=['role'])
        self.member = User.objects.create_user(username='ptt-member')
        self.outsider = User.objects.create_user(username='ptt-outsider')
        self.group = Group.objects.create(name='PTT responders')
        self.group.members.add(self.member)

    @patch('alerts.views.prepare_voice_room')
    def test_member_receives_a_room_scoped_livekit_token(self, prepare):
        self.client.force_authenticate(self.member)

        response = self.client.post(f'/api/group/{self.group.id}/ptt-token/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        prepare.assert_called_once()
        self.assertEqual(response.data['url'], 'ws://livekit.test:7880')
        self.assertEqual(response.data['room'], f'group-{self.group.id}')
        self.assertIsInstance(response.data['token'], str)
        self.assertTrue(response.data['token'])
        claims = jwt.decode(response.data['token'], options={'verify_signature': False})
        self.assertEqual(claims['sub'], f'user-{self.member.id}')
        self.assertEqual(claims['video']['room'], f'group-{self.group.id}')
        self.assertTrue(claims['video']['roomJoin'])
        self.assertEqual(claims['video']['canPublishSources'], ['microphone'])

    def test_non_member_cannot_get_a_room_token(self):
        self.client.force_authenticate(self.outsider)

        response = self.client.post(f'/api/group/{self.group.id}/ptt-token/')

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    @patch('alerts.views.disconnect_removed_members')
    @patch('alerts.views.prepare_voice_room')
    def test_removal_keeps_room_and_remaining_member_uses_same_room(self, prepare, disconnect):
        self.group.members.add(self.outsider)
        self.client.force_authenticate(self.member)
        before = self.client.post(f'/api/group/{self.group.pk}/ptt-token/').data['room']
        self.client.force_authenticate(self.manager)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.patch(f'/api/group/{self.group.pk}/', {'members': [self.member.pk]}, format='json')
        self.assertEqual(response.status_code, 200)
        disconnect.assert_called_once_with(self.group.pk, before, {self.outsider.pk})
        self.group.refresh_from_db()
        self.assertEqual(self.group.voice_room_revision, 0)
        self.client.force_authenticate(self.member)
        after = self.client.post(f'/api/group/{self.group.pk}/ptt-token/').data['room']
        self.assertEqual(before, after)
        self.client.force_authenticate(self.outsider)
        self.assertEqual(self.client.post(f'/api/group/{self.group.pk}/ptt-token/').status_code, 404)

    @patch('alerts.views.prepare_voice_room')
    def test_no_token_is_issued_if_voice_room_cannot_be_created(self, prepare):
        from .voice_rooms import VoiceRoomCreationUnavailable

        prepare.side_effect = VoiceRoomCreationUnavailable()
        self.client.force_authenticate(self.member)
        response = self.client.post(f'/api/group/{self.group.pk}/ptt-token/')
        self.assertEqual(response.status_code, 503)
        self.assertNotIn('token', response.data)

    @patch('alerts.views.retire_voice_room')
    @patch('alerts.views.prepare_voice_room')
    def test_dispatcher_demotion_retires_rooms_outside_membership(self, prepare, retire):
        self.outsider.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        self.outsider.userprofile.save(update_fields=['role'])
        member_group = Group.objects.create(name='Dispatcher membership')
        member_group.members.add(self.outsider)
        self.client.force_authenticate(self.outsider)
        self.assertEqual(self.client.post(f'/api/group/{self.group.pk}/ptt-token/').status_code, 200)
        self.client.force_authenticate(self.manager)
        response = self.client.patch(f'/api/user/{self.outsider.userprofile.pk}/', {'role': 'user'}, format='json')
        self.assertEqual(response.status_code, 200)
        self.group.refresh_from_db()
        member_group.refresh_from_db()
        self.assertEqual(self.group.voice_room_revision, 1)
        self.assertEqual(member_group.voice_room_revision, 0)
        retire.assert_called_once()
        self.client.force_authenticate(self.outsider)
        self.assertEqual(self.client.post(f'/api/group/{self.group.pk}/ptt-token/').status_code, 404)
        self.assertEqual(self.client.post(f'/api/group/{member_group.pk}/ptt-token/').status_code, 200)

    @patch('alerts.views.retire_voice_room')
    def test_dispatcher_demotion_fails_when_room_cannot_close(self, retire):
        from .voice_rooms import VoiceRoomUnavailable

        self.outsider.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        self.outsider.userprofile.save(update_fields=['role'])
        retire.side_effect = VoiceRoomUnavailable()
        self.client.force_authenticate(self.manager)
        response = self.client.patch(f'/api/user/{self.outsider.userprofile.pk}/', {'role': 'user'}, format='json')
        self.assertEqual(response.status_code, 503)
        self.outsider.userprofile.refresh_from_db()
        self.assertEqual(self.outsider.userprofile.role, UserProfile.Role.EMERGENCY_DISPATCHER)

    @patch('alerts.views.retire_voice_room')
    def test_deleting_dispatcher_profile_is_disallowed(self, retire):
        self.outsider.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        self.outsider.userprofile.save(update_fields=['role'])
        self.client.force_authenticate(self.manager)
        response = self.client.delete(f'/api/user/{self.outsider.userprofile.pk}/')
        self.assertEqual(response.status_code, 405)
        self.assertTrue(UserProfile.objects.filter(user=self.outsider).exists())
        self.group.refresh_from_db()
        self.assertEqual(self.group.voice_room_revision, 0)
        retire.assert_not_called()

    @patch('alerts.views.prepare_voice_room')
    def test_token_uses_current_role_even_if_authenticated_user_has_cached_profile(self, prepare):
        self.outsider.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        self.outsider.userprofile.save(update_fields=['role'])
        UserProfile.objects.filter(user=self.outsider).update(role=UserProfile.Role.USER)
        self.client.force_authenticate(self.outsider)
        response = self.client.post(f'/api/group/{self.group.pk}/ptt-token/')
        self.assertEqual(response.status_code, 404)
        prepare.assert_not_called()

    @patch('alerts.voice_rooms._disconnect_participants')
    @override_settings(LIVEKIT_INTERNAL_URL='http://livekit.test:7880')
    def test_membership_saves_when_voice_server_is_unavailable(self, disconnect):
        disconnect.side_effect = RuntimeError('offline')
        self.client.force_authenticate(self.manager)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.patch(f'/api/group/{self.group.pk}/', {'members': []}, format='json')
        self.assertEqual(response.status_code, 200)
        self.group.refresh_from_db()
        self.assertEqual(self.group.voice_room_revision, 0)
        self.assertFalse(self.group.members.filter(pk=self.member.pk).exists())

    @patch('alerts.voice_rooms._disconnect_participants')
    @override_settings(LIVEKIT_INTERNAL_URL='http://livekit.test:7880')
    def test_disconnect_skips_readded_member_and_dispatcher(self, disconnect):
        from .voice_rooms import disconnect_removed_members

        self.outsider.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        self.outsider.userprofile.save(update_fields=['role'])
        disconnect_removed_members(self.group.pk, self.group.voice_room_name, {self.member.pk, self.outsider.pk})
        disconnect.assert_not_called()

    @patch('alerts.views.retire_voice_room')
    def test_adding_or_renaming_does_not_close_voice_room(self, retire):
        self.client.force_authenticate(self.manager)
        response = self.client.patch(f'/api/group/{self.group.pk}/', {
            'name': 'Renamed voice group', 'members': [self.member.pk, self.outsider.pk],
        }, format='json')
        self.assertEqual(response.status_code, 200)
        self.group.refresh_from_db()
        self.assertEqual(self.group.voice_room_revision, 0)
        retire.assert_not_called()

    @patch('alerts.views.disconnect_removed_members')
    def test_remove_user_action_disconnects_only_for_existing_membership(self, disconnect):
        self.client.force_authenticate(self.manager)
        endpoint = f'/api/group/{self.group.pk}/remove_user/'
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.client.delete(endpoint, {'user_id': self.member.pk}, format='json').status_code, 200)
            self.assertEqual(self.client.delete(endpoint, {'user_id': self.member.pk}, format='json').status_code, 200)
        self.group.refresh_from_db()
        self.assertEqual(self.group.voice_room_revision, 0)
        disconnect.assert_called_once_with(self.group.pk, self.group.voice_room_name, {self.member.pk})

    @override_settings(LIVEKIT_URL='', LIVEKIT_API_KEY='', LIVEKIT_API_SECRET='')
    def test_returns_service_unavailable_when_realtime_is_not_configured(self):
        self.client.force_authenticate(self.manager)

        response = self.client.post(f'/api/group/{self.group.id}/ptt-token/')

        self.assertEqual(response.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)


class PttRoleConcurrencyTests(TransactionTestCase):
    @patch('alerts.views.prepare_voice_room')
    def test_token_waits_for_role_change_and_uses_committed_role(self, prepare):
        dispatcher = User.objects.create_user(username='ptt-role-race')
        dispatcher.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        dispatcher.userprofile.save(update_fields=['role'])
        group = Group.objects.create(name='PTT role race')
        started = Event()

        def request_token():
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(User.objects.get(pk=dispatcher.pk))
                started.set()
                return client.post(f'/api/group/{group.pk}/ptt-token/').status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=1) as pool:
            with transaction.atomic():
                profile = UserProfile.objects.select_for_update().get(user=dispatcher)
                future = pool.submit(request_token)
                self.assertTrue(started.wait(5))
                with self.assertRaises(FutureTimeout):
                    future.result(timeout=0.5)
                profile.role = UserProfile.Role.USER
                profile.save(update_fields=['role'])
            self.assertEqual(future.result(timeout=10), 404)
        prepare.assert_not_called()

    @patch('alerts.views.prepare_voice_room')
    def test_token_waits_for_account_deactivation(self, prepare):
        volunteer = User.objects.create_user(username='ptt-active-race')
        group = Group.objects.create(name='PTT account race')
        group.members.add(volunteer)
        started = Event()

        def request_token():
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(User.objects.get(pk=volunteer.pk))
                started.set()
                return client.post(f'/api/group/{group.pk}/ptt-token/').status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=1) as pool:
            with transaction.atomic():
                account = User.objects.select_for_update().get(pk=volunteer.pk)
                future = pool.submit(request_token)
                self.assertTrue(started.wait(5))
                with self.assertRaises(FutureTimeout):
                    future.result(timeout=0.5)
                account.is_active = False
                account.save(update_fields=['is_active'])
            self.assertEqual(future.result(timeout=10), 403)
        prepare.assert_not_called()


class AccountLoginConcurrencyTests(TransactionTestCase):
    def setUp(self):
        self.client = APIClient()
        self.manager = User.objects.create_user(username='login-race-manager')
        self.manager.userprofile.role = UserProfile.Role.MANAGER
        self.manager.userprofile.save(update_fields=['role'])
        self.target = User.objects.create_user(username='login-race-target', password='strongpass123', is_staff=True)
        self.target.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        self.target.userprofile.save(update_fields=['role'])
        self.endpoint = f'/api/user/{self.target.userprofile.pk}/account-status/'

    @patch('alerts.views.retire_account_voice_rooms')
    def test_deactivation_during_web_login_does_not_leave_a_reusable_session(self, _retire):
        from .serializers import SessionLoginSerializer
        original_is_valid = SessionLoginSerializer.is_valid
        authenticated, resume = Event(), Event()

        def pause_after_authentication(serializer, *args, **kwargs):
            result = original_is_valid(serializer, *args, **kwargs)
            authenticated.set()
            if not resume.wait(10):
                raise RuntimeError('Timed out waiting to continue login')
            return result

        def login():
            close_old_connections()
            try:
                client = APIClient()
                result = client.post('/api/auth/session/login/', {
                    'username': self.target.username, 'password': 'strongpass123',
                }, format='json')
                return client, result.status_code
            finally:
                close_old_connections()

        self.client.force_authenticate(self.manager)
        with patch.object(SessionLoginSerializer, 'is_valid', autospec=True, side_effect=pause_after_authentication):
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(login)
                try:
                    self.assertTrue(authenticated.wait(5))
                    self.assertEqual(self.client.post(self.endpoint, {'is_active': False}, format='json').status_code, 200)
                finally:
                    resume.set()
                browser, status_code = pending.result(timeout=10)
        self.assertEqual(status_code, 400)
        self.assertEqual(self.client.post(self.endpoint, {'is_active': True}, format='json').status_code, 200)
        self.assertFalse(browser.get('/api/auth/session/').data['authenticated'])

    @patch('alerts.views.retire_account_voice_rooms')
    def test_deactivation_between_login_commit_and_session_middleware_does_not_restore_session(self, _retire):
        from django.contrib.sessions.middleware import SessionMiddleware
        original_process_response = SessionMiddleware.process_response
        view_committed, resume = Event(), Event()

        def pause_after_view(middleware, request, response):
            if request.path == '/api/auth/session/login/':
                view_committed.set()
                if not resume.wait(10):
                    raise RuntimeError('Timed out waiting to finish login response')
            return original_process_response(middleware, request, response)

        def login():
            close_old_connections()
            try:
                client = APIClient()
                client.raise_request_exception = False
                response = client.post('/api/auth/session/login/', {
                    'username': self.target.username, 'password': 'strongpass123',
                }, format='json')
                return client, response.status_code
            finally:
                close_old_connections()

        self.client.force_authenticate(self.manager)
        with patch.object(SessionMiddleware, 'process_response', autospec=True, side_effect=pause_after_view):
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(login)
                try:
                    self.assertTrue(view_committed.wait(5))
                    self.assertEqual(self.client.post(self.endpoint, {'is_active': False}, format='json').status_code, 200)
                finally:
                    resume.set()
                browser, status_code = pending.result(timeout=10)
        self.assertEqual(status_code, 400)  # Django raises SessionInterrupted on the deleted session.
        self.assertEqual(self.client.post(self.endpoint, {'is_active': True}, format='json').status_code, 200)
        self.assertFalse(browser.get('/api/auth/session/').data['authenticated'])

    @patch('alerts.views.retire_account_voice_rooms')
    def test_deactivation_during_mobile_login_cannot_mint_a_reusable_session(self, _retire):
        from .mobile_sessions import issue_mobile_refresh as original_issue
        authenticated, resume = Event(), Event()

        def pause_after_authentication(user):
            authenticated.set()
            if not resume.wait(10):
                raise RuntimeError('Timed out waiting to continue login')
            return original_issue(user)

        def login():
            close_old_connections()
            try:
                client = APIClient()
                return client.post('/api/token/', {
                    'username': self.target.username, 'password': 'strongpass123',
                }, format='json').status_code
            finally:
                close_old_connections()

        self.client.force_authenticate(self.manager)
        with patch('alerts.mobile_token_views.issue_mobile_refresh', side_effect=pause_after_authentication):
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(login)
                try:
                    self.assertTrue(authenticated.wait(5))
                    self.assertEqual(self.client.post(self.endpoint, {'is_active': False}, format='json').status_code, 200)
                finally:
                    resume.set()
                status_code = pending.result(timeout=10)
        self.assertEqual(status_code, 401)
        self.assertFalse(MobileSession.objects.filter(user=self.target).exists())
        self.assertEqual(self.client.post(self.endpoint, {'is_active': True}, format='json').status_code, 200)

    @patch('alerts.views.retire_account_voice_rooms')
    def test_deactivation_waits_for_mobile_login_and_revokes_new_session(self, _retire):
        from rest_framework_simplejwt.tokens import RefreshToken
        original_for_user = RefreshToken.for_user
        account_locked, resume, deactivation_started = Event(), Event(), Event()

        def pause_with_account_lock(user):
            account_locked.set()
            if not resume.wait(10):
                raise RuntimeError('Timed out waiting to finish token issuance')
            return original_for_user(user)

        def login():
            close_old_connections()
            try:
                client = APIClient()
                response = client.post('/api/token/', {
                    'username': self.target.username, 'password': 'strongpass123',
                }, format='json')
                return response.status_code, response.data.get('access')
            finally:
                close_old_connections()

        def deactivate():
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(User.objects.get(pk=self.manager.pk))
                deactivation_started.set()
                return client.post(self.endpoint, {'is_active': False}, format='json').status_code
            finally:
                close_old_connections()

        with patch.object(RefreshToken, 'for_user', side_effect=pause_with_account_lock):
            with ThreadPoolExecutor(max_workers=2) as pool:
                pending_login = pool.submit(login)
                try:
                    self.assertTrue(account_locked.wait(5))
                    pending_deactivation = pool.submit(deactivate)
                    self.assertTrue(deactivation_started.wait(5))
                    with self.assertRaises(FutureTimeout):
                        pending_deactivation.result(timeout=0.5)
                finally:
                    resume.set()
                status_code, access = pending_login.result(timeout=10)
                self.assertEqual(status_code, 200)
                self.assertEqual(pending_deactivation.result(timeout=10), 200)
        self.client.force_authenticate(self.manager)
        self.assertEqual(self.client.post(self.endpoint, {'is_active': True}, format='json').status_code, 200)
        self.client.force_authenticate(user=None)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {access}')
        self.assertEqual(self.client.get('/api/auth/whoami/').status_code, 401)


class MobileSessionConcurrencyTests(TransactionTestCase):
    def test_refresh_waits_for_revocation_and_is_rejected(self):
        user = User.objects.create_user(username='mobile-refresh-race')
        refresh = issue_mobile_refresh(user)
        started = Event()

        def request_refresh():
            close_old_connections()
            try:
                client = APIClient()
                started.set()
                return client.post('/api/token/refresh/', {'refresh': str(refresh)}, format='json').status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=1) as pool:
            with transaction.atomic():
                session = MobileSession.objects.select_for_update().get(pk=refresh['sid'])
                future = pool.submit(request_refresh)
                self.assertTrue(started.wait(5))
                with self.assertRaises(FutureTimeout):
                    future.result(timeout=0.5)
                session.revoked_at = timezone.now()
                session.save(update_fields=['revoked_at'])
            self.assertEqual(future.result(timeout=10), 401)


class VoiceSafeAccountAdminTests(APITestCase):
    def setUp(self):
        self.admin_user = User.objects.create_superuser('voice-admin', 'voice-admin@example.test', 'test-password')
        self.volunteer = User.objects.create_user('voice-admin-volunteer')
        self.group = Group.objects.create(name='Admin voice group')
        self.group.members.add(self.volunteer)
        self.client.force_login(self.admin_user)

    def deactivate(self):
        return self.client.post(f'/admin/auth/user/{self.volunteer.pk}/change/', {
            'username': self.volunteer.username,
            'first_name': '', 'last_name': '', 'email': '',
            'date_joined_0': self.volunteer.date_joined.strftime('%Y-%m-%d'),
            'date_joined_1': self.volunteer.date_joined.strftime('%H:%M:%S'),
            '_save': 'Save',
        })

    @patch('alerts.voice_rooms.retire_voice_room')
    def test_admin_deactivation_retires_member_room(self, retire):
        response = self.deactivate()
        self.assertEqual(response.status_code, 302, response.context['adminform'].form.errors if response.status_code == 200 else '')
        self.volunteer.refresh_from_db()
        self.group.refresh_from_db()
        self.assertFalse(self.volunteer.is_active)
        self.assertEqual(self.group.voice_room_revision, 1)
        retire.assert_called_once()

    @patch('alerts.voice_rooms.retire_voice_room')
    def test_admin_deactivation_retires_dispatcher_nonmember_rooms(self, retire):
        self.volunteer.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        self.volunteer.userprofile.save(update_fields=['role'])
        other_group = Group.objects.create(name='Dispatcher-only room')
        response = self.deactivate()
        self.assertEqual(response.status_code, 302)
        other_group.refresh_from_db()
        self.assertEqual(other_group.voice_room_revision, 1)
        self.assertEqual(retire.call_count, 2)

    @patch('alerts.voice_rooms.retire_voice_room')
    def test_admin_deactivation_is_rolled_back_if_voice_room_cannot_close(self, retire):
        from .voice_rooms import VoiceRoomUnavailable

        retire.side_effect = VoiceRoomUnavailable()
        response = self.deactivate()
        self.assertEqual(response.status_code, 302)
        self.volunteer.refresh_from_db()
        self.assertTrue(self.volunteer.is_active)
        self.assertContains(self.client.get(response.url), 'The requested change was not saved')

    @patch('alerts.voice_rooms.retire_voice_room')
    def test_admin_delete_retires_member_room(self, retire):
        response = self.client.post(f'/admin/auth/user/{self.volunteer.pk}/delete/', {'post': 'yes'})
        self.assertEqual(response.status_code, 302)
        self.assertFalse(User.objects.filter(pk=self.volunteer.pk).exists())
        self.group.refresh_from_db()
        self.assertEqual(self.group.voice_room_revision, 1)
        retire.assert_called_once()

    @patch('alerts.voice_rooms.retire_voice_room')
    def test_admin_bulk_delete_retires_shared_room_once(self, retire):
        second = User.objects.create_user('voice-admin-volunteer-2')
        self.group.members.add(second)
        response = self.client.post('/admin/auth/user/', {
            'action': 'delete_selected', 'post': 'yes',
            '_selected_action': [str(self.volunteer.pk), str(second.pk)],
        })
        self.assertEqual(response.status_code, 302)
        self.assertFalse(User.objects.filter(pk__in=[self.volunteer.pk, second.pk]).exists())
        self.group.refresh_from_db()
        self.assertEqual(self.group.voice_room_revision, 1)
        retire.assert_called_once()

    @patch('alerts.views.prepare_voice_room')
    def test_inactive_account_does_not_receive_voice_token(self, prepare):
        self.volunteer.is_active = False
        self.volunteer.save(update_fields=['is_active'])
        self.client.force_authenticate(self.volunteer)
        response = self.client.post(f'/api/group/{self.group.pk}/ptt-token/')
        self.assertEqual(response.status_code, 403)
        prepare.assert_not_called()


class SharedApiContractTests(APITestCase):
    """Protect the payload examples consumed by the two supported clients."""

    def setUp(self):
        self.dispatcher = User.objects.create_user(username='contract-dispatcher')
        self.dispatcher.userprofile.role = UserProfile.Role.MANAGER
        self.dispatcher.userprofile.save(update_fields=['role'])
        self.member = User.objects.create_user(username='contract-member')
        self.client.force_authenticate(self.dispatcher)

    def test_alert_group_and_message_responses_match_the_shared_contract_shape(self):
        alert_response = self.client.post(
            '/api/alerts/',
            {
                'title': 'Contract incident',
                'description': 'Example',
                'latitude': 32.0853,
                'longitude': 34.7818,
                'priority': 'HIGH',
            },
            format='json',
        )
        self.assertEqual(alert_response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(set(alert_response.data), {
            'id', 'title', 'description', 'address', 'latitude', 'longitude', 'status', 'priority',
            'created_at', 'updated_at', 'assignments', 'my_assignment_status',
        })
        self.assertIn(alert_response.data['status'], {'OPEN', 'DISPATCHED', 'ACCEPTED', 'IN_PROGRESS', 'RESOLVED', 'CANCELLED'})

        group_response = self.client.post(
            '/api/group/',
            {'name': 'Contract group', 'members': [self.member.id]},
            format='json',
        )
        self.assertEqual(group_response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(set(group_response.data), {'id', 'name', 'members'})
        self.assertEqual(group_response.data['members'], [self.member.id])

        message_response = self.client.post(
            '/api/message/',
            {
                'alert': alert_response.data['id'],
                'title': 'Contract message',
                'text': 'Proceed',
            },
            format='json',
        )
        self.assertEqual(message_response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(set(message_response.data), {
            'id', 'sender', 'alert', 'group', 'title', 'text', 'latitude', 'longitude', 'timestamp',
        })
        self.assertIsNone(message_response.data['group'])
        self.assertIsNone(message_response.data['latitude'])
        self.assertIsNone(message_response.data['longitude'])

    def test_authentication_and_device_registration_failures_remain_machine_readable(self):
        anonymous = APIClient()
        unauthorized = anonymous.get('/api/alerts/')
        self.assertEqual(unauthorized.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertIn('detail', unauthorized.data)

        invalid_device = self.client.post('/api/notifications/token', {}, format='json')
        self.assertEqual(invalid_device.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertTrue(invalid_device.data)


class IncidentConcurrencyTests(TransactionTestCase):
    def test_simultaneous_terminal_actions_cannot_overwrite_first_close(self):
        manager = User.objects.create_user(username='terminal-race-manager')
        manager.userprofile.role = UserProfile.Role.MANAGER
        manager.userprofile.save(update_fields=['role'])
        alert = Alert.objects.create(title='Terminal race', location=Point(34.8, 32.1, srid=4326))
        started = Event()

        def resolve():
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(manager)
                started.set()
                return client.patch(f'/api/alerts/{alert.pk}/', {'status': 'RESOLVED'}, format='json').status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=1) as pool:
            with transaction.atomic():
                locked = Alert.objects.select_for_update().get(pk=alert.pk)
                future = pool.submit(resolve)
                self.assertTrue(started.wait(5))
                with self.assertRaises(FutureTimeout):
                    future.result(timeout=0.5)
                locked.status = Alert.Status.CANCELLED
                locked.save(update_fields=['status'])
            self.assertEqual(future.result(timeout=10), 400)
        alert.refresh_from_db()
        self.assertEqual(alert.status, Alert.Status.CANCELLED)

    @patch('alerts.views.send_alert_closed_notification')
    def test_rolled_back_cancellation_does_not_notify(self, notify):
        manager = User.objects.create_user(username='rollback-manager')
        manager.userprofile.role = UserProfile.Role.MANAGER
        manager.userprofile.save(update_fields=['role'])
        alert = Alert.objects.create(title='Rollback incident', location=Point(34.8, 32.1, srid=4326))
        client = APIClient()
        client.force_authenticate(manager)
        with transaction.atomic():
            response = client.patch(f'/api/alerts/{alert.pk}/', {'status': 'CANCELLED'}, format='json')
            self.assertEqual(response.status_code, 200)
            notify.assert_not_called()
            transaction.set_rollback(True)
        alert.refresh_from_db()
        self.assertEqual(alert.status, Alert.Status.OPEN)
        notify.assert_not_called()

    @patch('alerts.views.send_alert_assignment_notification', side_effect=RuntimeError('notification failure'))
    def test_dispatch_reports_saved_assignment_when_notification_callback_crashes(self, notify):
        manager = User.objects.create_user(username='callback-manager')
        manager.userprofile.role = UserProfile.Role.MANAGER
        manager.userprofile.save(update_fields=['role'])
        volunteer = User.objects.create_user(username='callback-volunteer')
        alert = Alert.objects.create(title='Callback incident', location=Point(34.8, 32.1, srid=4326))
        client = APIClient()
        client.force_authenticate(manager)
        with self.assertLogs('django.db.backends.base', level='ERROR'):
            response = client.post(f'/api/alerts/{alert.pk}/dispatch/', {'user_ids': [volunteer.pk]}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(AlertAssignment.objects.filter(alert=alert, user=volunteer).exists())
        notify.assert_called_once()

    def test_response_waits_for_close_and_cannot_reopen_incident(self):
        volunteer = User.objects.create_user(username='concurrent-volunteer')
        alert = Alert.objects.create(title='Concurrent incident', location=Point(34.8, 32.1, srid=4326), status=Alert.Status.DISPATCHED)
        AlertAssignment.objects.create(alert=alert, user=volunteer)
        started = Event()

        def respond():
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(volunteer)
                started.set()
                return client.post(f'/api/alerts/{alert.pk}/respond/', {'response': 'accept'}, format='json').status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=1) as pool:
            with transaction.atomic():
                locked = Alert.objects.select_for_update().get(pk=alert.pk)
                future = pool.submit(respond)
                self.assertTrue(started.wait(5))
                with self.assertRaises(FutureTimeout):
                    future.result(timeout=0.5)
                locked.status = Alert.Status.RESOLVED
                locked.save(update_fields=['status'])
            self.assertEqual(future.result(timeout=10), 400)
        alert.refresh_from_db()
        self.assertEqual(alert.status, Alert.Status.RESOLVED)
        self.assertEqual(AlertAssignment.objects.get(alert=alert, user=volunteer).status, AlertAssignment.Status.PENDING)

    @patch('alerts.views.send_alert_assignment_notification')
    def test_dispatch_waits_for_close_and_does_not_assign(self, notify):
        manager = User.objects.create_user(username='concurrent-dispatcher')
        manager.userprofile.role = UserProfile.Role.MANAGER
        manager.userprofile.save(update_fields=['role'])
        volunteer = User.objects.create_user(username='late-assignee')
        alert = Alert.objects.create(title='Concurrent dispatch', location=Point(34.8, 32.1, srid=4326))
        started = Event()

        def dispatch():
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(manager)
                started.set()
                return client.post(f'/api/alerts/{alert.pk}/dispatch/', {'user_ids': [volunteer.pk]}, format='json').status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=1) as pool:
            with transaction.atomic():
                locked = Alert.objects.select_for_update().get(pk=alert.pk)
                future = pool.submit(dispatch)
                self.assertTrue(started.wait(5))
                with self.assertRaises(FutureTimeout):
                    future.result(timeout=0.5)
                locked.status = Alert.Status.RESOLVED
                locked.save(update_fields=['status'])
            self.assertEqual(future.result(timeout=10), 400)
        alert.refresh_from_db()
        self.assertEqual(alert.status, Alert.Status.RESOLVED)
        self.assertFalse(AlertAssignment.objects.filter(alert=alert, user=volunteer).exists())
        notify.assert_not_called()


class RealtimeMessageContractTests(TransactionTestCase):
    def setUp(self):
        self.dispatcher = User.objects.create_user(username='socket-dispatcher')
        self.dispatcher.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        self.dispatcher.userprofile.save(update_fields=['role'])
        self.volunteer = User.objects.create_user(username='socket-volunteer')
        self.alert = Alert.objects.create(
            title='Socket incident',
            location=Point(34.8, 32.1, srid=4326),
        )
        AlertAssignment.objects.create(
            alert=self.alert,
            user=self.volunteer,
            dispatched_by=self.dispatcher,
        )
        session = SessionStore()
        session['_auth_user_id'] = str(self.volunteer.id)
        session['_auth_user_backend'] = 'django.contrib.auth.backends.ModelBackend'
        session['_auth_user_hash'] = self.volunteer.get_session_auth_hash()
        session.save()
        self.session_key = session.session_key

    @patch('alerts.views.publish_message_created')
    def test_concurrent_message_retries_create_and_publish_once(self, publish):
        barrier = Barrier(2)
        payload = {'alert': self.alert.pk, 'title': 'Update', 'text': 'On my way',
                   'client_message_id': 'e24b47ac-d891-4a59-a3e1-31ece5f91c58'}

        def send():
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(user=self.volunteer)
                barrier.wait(timeout=5)
                response = client.post('/api/message/', payload, format='json')
                return response.status_code, response.data['id']
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(send) for _ in range(2)]
            results = [future.result(timeout=15) for future in futures]
        self.assertEqual([result[0] for result in results], [201, 201])
        self.assertEqual(results[0][1], results[1][1])
        self.assertEqual(Message.objects.filter(sender=self.volunteer).count(), 1)
        publish.assert_called_once_with(results[0][1])

    def test_assigned_volunteer_receives_an_alert_message(self):
        message = Message.objects.create(
            sender=self.dispatcher,
            alert=self.alert,
            title='Proceed',
            text='Approach from the north.',
        )

        async def receive_and_disconnect():
            from config.asgi import application

            communicator = WebsocketCommunicator(
                application,
                '/ws/messages/',
                headers=[(b'cookie', f'sessionid={self.session_key}'.encode())],
            )
            connected, protocol = await communicator.connect()
            self.assertTrue(connected)
            self.assertIsNone(protocol)
            await sync_to_async(publish_message_created)(message.id)
            payload = await communicator.receive_json_from(timeout=1)
            await communicator.disconnect()
            return payload

        payload = async_to_sync(receive_and_disconnect)()
        self.assertEqual(payload['type'], 'message.created')
        self.assertEqual(payload['message']['id'], message.id)
        self.assertEqual(payload['message']['alert'], self.alert.id)

    def test_open_connection_stops_receiving_after_account_deactivation(self):
        message = Message.objects.create(sender=self.dispatcher, alert=self.alert, title='Private update')

        async def check_open_socket():
            from config.asgi import application

            communicator = WebsocketCommunicator(
                application, '/ws/messages/',
                headers=[(b'cookie', f'sessionid={self.session_key}'.encode())],
            )
            connected, _ = await communicator.connect()
            self.assertTrue(connected)
            await sync_to_async(User.objects.filter(pk=self.volunteer.pk).update)(is_active=False)
            await sync_to_async(publish_message_created)(message.pk)
            closed = await communicator.receive_output(timeout=1)
            await communicator.disconnect()
            return closed

        self.assertEqual(async_to_sync(check_open_socket)()['code'], 4401)

    def test_open_connection_stops_receiving_after_session_logout(self):
        message = Message.objects.create(sender=self.dispatcher, alert=self.alert, title='Session update')

        async def check_open_socket():
            from config.asgi import application

            communicator = WebsocketCommunicator(
                application, '/ws/messages/',
                headers=[(b'cookie', f'sessionid={self.session_key}'.encode())],
            )
            connected, _ = await communicator.connect()
            self.assertTrue(connected)
            await sync_to_async(publish_message_created)(message.pk)
            first = await communicator.receive_json_from(timeout=1)
            await sync_to_async(SessionStore(session_key=self.session_key).delete)()
            await sync_to_async(publish_message_created)(message.pk)
            closed = await communicator.receive_output(timeout=1)
            await communicator.disconnect()
            return first, closed

        first, closed = async_to_sync(check_open_socket)()
        self.assertEqual(first['message']['id'], message.pk)
        self.assertEqual(closed['code'], 4401)

    def test_open_connection_stops_receiving_after_jwt_expiry(self):
        message = Message.objects.create(sender=self.dispatcher, alert=self.alert, title='JWT update')
        token = issue_mobile_refresh(self.volunteer).access_token
        token.set_exp(lifetime=timedelta(seconds=2))

        async def check_open_socket():
            from config.asgi import application

            communicator = WebsocketCommunicator(application, f'/ws/messages/?token={token}')
            connected, _ = await communicator.connect()
            self.assertTrue(connected)
            await sync_to_async(publish_message_created)(message.pk)
            first = await communicator.receive_json_from(timeout=1)
            await asyncio.sleep(2.1)
            await sync_to_async(publish_message_created)(message.pk)
            closed = await communicator.receive_output(timeout=1)
            await communicator.disconnect()
            return first, closed

        first, closed = async_to_sync(check_open_socket)()
        self.assertEqual(first['message']['id'], message.pk)
        self.assertEqual(closed['code'], 4401)

    def test_open_jwt_connection_stops_receiving_after_logout(self):
        message = Message.objects.create(sender=self.dispatcher, alert=self.alert, title='Logout update')
        refresh = issue_mobile_refresh(self.volunteer)
        access = str(refresh.access_token)

        def logout():
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION=f'Bearer {access}')
            return client.post('/api/auth/logout/', {'refresh': str(refresh)}, format='json').status_code

        async def check_open_socket():
            from config.asgi import application

            communicator = WebsocketCommunicator(application, f'/ws/messages/?token={access}')
            connected, _ = await communicator.connect()
            self.assertTrue(connected)
            await sync_to_async(publish_message_created)(message.pk)
            first = await communicator.receive_json_from(timeout=1)
            self.assertEqual(await sync_to_async(logout)(), 205)
            await sync_to_async(publish_message_created)(message.pk)
            closed = await communicator.receive_output(timeout=1)
            await communicator.disconnect()
            return first, closed

        first, closed = async_to_sync(check_open_socket)()
        self.assertEqual(first['message']['id'], message.pk)
        self.assertEqual(closed['code'], 4401)

    def test_open_connection_stops_receiving_after_group_removal(self):
        group = Group.objects.create(name='Socket membership')
        group.members.add(self.volunteer)
        message = Message.objects.create(sender=self.dispatcher, group=group, title='Group update')

        async def check_open_socket():
            from config.asgi import application

            communicator = WebsocketCommunicator(
                application, '/ws/messages/',
                headers=[(b'cookie', f'sessionid={self.session_key}'.encode())],
            )
            connected, _ = await communicator.connect()
            self.assertTrue(connected)
            await sync_to_async(publish_message_created)(message.pk)
            first = await communicator.receive_json_from(timeout=1)
            await sync_to_async(group.members.remove)(self.volunteer)
            await sync_to_async(publish_message_created)(message.pk)
            received_nothing = await communicator.receive_nothing(timeout=0.3)
            await communicator.disconnect()
            return first, received_nothing

        first, received_nothing = async_to_sync(check_open_socket)()
        self.assertEqual(first['message']['id'], message.pk)
        self.assertTrue(received_nothing)

    def test_declined_volunteer_does_not_receive_other_users_incident_messages(self):
        from .consumers import _visible_message_payload

        assignment = AlertAssignment.objects.get(alert=self.alert, user=self.volunteer)
        assignment.status = AlertAssignment.Status.DECLINED
        assignment.save()
        message = Message.objects.create(sender=self.dispatcher, alert=self.alert, title='Update', text='Private')
        self.assertEqual(async_to_sync(_visible_message_payload)(self.volunteer.pk, message.pk, session_key=self.session_key), (True, None))

    def test_volunteer_does_not_receive_an_unassigned_alert_message(self):
        private_alert = Alert.objects.create(
            title='Private socket incident',
            location=Point(34.81, 32.11, srid=4326),
        )
        message = Message.objects.create(
            sender=self.dispatcher,
            alert=private_alert,
            title='Private',
            text='Do not expose.',
        )

        async def assert_nothing_and_disconnect():
            from config.asgi import application

            communicator = WebsocketCommunicator(
                application,
                '/ws/messages/',
                headers=[(b'cookie', f'sessionid={self.session_key}'.encode())],
            )
            connected, _ = await communicator.connect()
            self.assertTrue(connected)
            await sync_to_async(publish_message_created)(message.id)
            received = await communicator.receive_nothing(timeout=0.2)
            await communicator.disconnect()
            return received

        self.assertTrue(async_to_sync(assert_nothing_and_disconnect)())

    def test_assigned_volunteer_can_connect_with_a_jwt(self):
        token = str(issue_mobile_refresh(self.volunteer).access_token)

        async def connect_and_disconnect():
            from config.asgi import application

            communicator = WebsocketCommunicator(
                application,
                f'/ws/messages/?token={token}',
            )
            connected, _ = await communicator.connect()
            await communicator.disconnect()
            return connected

        self.assertTrue(async_to_sync(connect_and_disconnect)())


class DispatcherMapApiTests(APITestCase):
    def test_map_routes_include_all_incidents_and_exclude_stale_or_disabled_users(self):
        dispatcher = User.objects.create_user(username='map-dispatcher', is_staff=True)
        dispatcher.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        dispatcher.userprofile.save(update_fields=['role'])
        fresh = User.objects.create_user(username='map-fresh')
        stale = User.objects.create_user(username='map-stale')
        disabled = User.objects.create_user(username='map-disabled', is_active=False)
        now = timezone.now()
        UserProfile.objects.filter(user=fresh).update(latitude=32.1, longitude=34.8, location_updated_at=now - timedelta(minutes=4))
        UserProfile.objects.filter(user=stale).update(latitude=32.2, longitude=34.9, location_updated_at=now - timedelta(minutes=6))
        UserProfile.objects.filter(user=disabled).update(latitude=32.3, longitude=35.0, location_updated_at=now)
        active_alert = Alert.objects.create(title='Map active', location=Point(34.8, 32.1, srid=4326))
        resolved_alert = Alert.objects.create(title='Map resolved', location=Point(34.9, 32.2, srid=4326), status=Alert.Status.RESOLVED)
        cancelled_alert = Alert.objects.create(title='Map cancelled', location=Point(35.0, 32.3, srid=4326), status=Alert.Status.CANCELLED)

        self.client.force_authenticate(dispatcher)
        users = self.client.get('/api/user/map/')
        alerts = self.client.get('/api/alerts/map/')

        self.assertEqual(users.status_code, status.HTTP_200_OK)
        self.assertEqual([row['user_id'] for row in users.data], [fresh.pk])
        self.assertEqual(alerts.status_code, status.HTTP_200_OK)
        visible_alerts = {row['id'] for row in alerts.data}
        self.assertEqual(visible_alerts, {active_alert.pk, resolved_alert.pk, cancelled_alert.pk})
