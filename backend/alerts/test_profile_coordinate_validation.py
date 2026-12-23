from django.contrib.auth.models import User
from django.utils import timezone
from rest_framework.test import APITestCase

from .models import UserProfile


class ManagerProfileCoordinateTests(APITestCase):
    def setUp(self):
        self.manager = User.objects.create_user(username='coordinate-manager')
        self.manager.userprofile.role = UserProfile.Role.MANAGER
        self.manager.userprofile.save(update_fields=['role'])
        self.volunteer = User.objects.create_user(username='coordinate-volunteer')
        self.profile = self.volunteer.userprofile
        self.captured_at = timezone.now()
        UserProfile.objects.filter(pk=self.profile.pk).update(
            latitude=32, longitude=34, location_updated_at=self.captured_at,
        )
        self.path = f'/api/user/{self.profile.pk}/'
        self.client.force_authenticate(self.manager)

    def test_invalid_coordinates_do_not_change_profile(self):
        for payload in [
            {'latitude': 91}, {'latitude': -91}, {'longitude': 181},
            {'longitude': -181}, {'latitude': True}, {'longitude': False},
            {'latitude': 'NaN'}, {'longitude': 'Infinity'},
        ]:
            with self.subTest(payload=payload):
                response = self.client.patch(self.path, payload, format='json')
                self.assertEqual(response.status_code, 400)
                self.profile.refresh_from_db()
                self.assertEqual((self.profile.latitude, self.profile.longitude), (32, 34))
                self.assertEqual(self.profile.location_updated_at, self.captured_at)

    def test_manual_coordinate_change_does_not_keep_old_gps_timestamp(self):
        response = self.client.patch(self.path, {'latitude': 90, 'longitude': -180}, format='json')
        self.assertEqual(response.status_code, 200)
        self.profile.refresh_from_db()
        self.assertEqual((self.profile.latitude, self.profile.longitude), (90, -180))
        self.assertIsNone(self.profile.location_updated_at)

    def test_unchanged_coordinates_and_other_edits_preserve_gps_timestamp(self):
        response = self.client.patch(self.path, {'latitude': 32, 'display_name': 'Dana'}, format='json')
        self.assertEqual(response.status_code, 200)
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.location_updated_at, self.captured_at)

    def test_volunteer_cannot_edit_another_profile(self):
        other = User.objects.create_user(username='coordinate-other')
        self.client.force_authenticate(other)
        response = self.client.patch(self.path, {'latitude': 0}, format='json')
        self.assertEqual(response.status_code, 403)
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.latitude, 32)
