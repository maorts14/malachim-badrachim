from unittest.mock import patch

from django.contrib.auth.models import User
from rest_framework.test import APITestCase

from .models import Group, UserProfile


class GroupManagementPermissionsTests(APITestCase):
    def setUp(self):
        self.dispatcher = User.objects.create_user(username='group-dispatcher')
        self.dispatcher.userprofile.role = UserProfile.Role.EMERGENCY_DISPATCHER
        self.dispatcher.userprofile.save(update_fields=['role'])
        self.volunteer = User.objects.create_user(username='group-volunteer')

    @patch('alerts.views.retire_voice_room')
    @patch('alerts.views.disconnect_removed_members')
    def test_dispatcher_manages_group_and_revokes_voice_access(self, disconnect, retire):
        self.client.force_authenticate(self.dispatcher)
        created = self.client.post('/api/group/', {'name': 'Temporary', 'members': []}, format='json')
        self.assertEqual(created.status_code, 201)
        group_id = created.data['id']
        url = f'/api/group/{group_id}/'
        added = self.client.patch(url, {'members': [self.volunteer.pk], 'expected': {'name': 'Temporary', 'members': []}}, format='json')
        self.assertEqual(added.status_code, 200)
        with self.captureOnCommitCallbacks(execute=True):
            removed = self.client.patch(url, {'members': [], 'expected': {'name': 'Temporary', 'members': [self.volunteer.pk]}}, format='json')
        self.assertEqual(removed.status_code, 200)
        disconnect.assert_called_once()
        self.assertEqual(self.client.post(url + 'add_user/', {'user_id': self.volunteer.pk}, format='json').status_code, 200)
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.client.delete(url + 'remove_user/', {'user_id': self.volunteer.pk}, format='json').status_code, 200)
        self.assertEqual(self.client.delete(url).status_code, 204)
        retire.assert_called_once()
        self.assertFalse(Group.objects.filter(pk=group_id).exists())

    def test_volunteer_cannot_manage_group(self):
        group = Group.objects.create(name='Protected')
        group.members.add(self.volunteer)
        self.client.force_authenticate(self.volunteer)
        url = f'/api/group/{group.pk}/'
        self.assertEqual(self.client.post('/api/group/', {'name': 'No', 'members': []}, format='json').status_code, 403)
        self.assertEqual(self.client.patch(url, {'members': []}, format='json').status_code, 403)
        self.assertEqual(self.client.post(url + 'add_user/', {'user_id': self.volunteer.pk}, format='json').status_code, 403)
        self.assertEqual(self.client.delete(url + 'remove_user/', {'user_id': self.volunteer.pk}, format='json').status_code, 403)
        self.assertEqual(self.client.delete(url).status_code, 403)
        self.assertTrue(Group.objects.filter(pk=group.pk, members=self.volunteer).exists())
