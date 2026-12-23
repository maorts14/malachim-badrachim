from unittest.mock import patch

from django.contrib.auth.models import User
from rest_framework.test import APITestCase

from .models import Group, UserProfile


class GroupMembershipInputTests(APITestCase):
    def setUp(self):
        self.manager = User.objects.create_user(username='membership-input-manager')
        self.manager.userprofile.role = UserProfile.Role.MANAGER
        self.manager.userprofile.save(update_fields=['role'])
        self.member = User.objects.create_user(username='membership-input-member')
        self.group = Group.objects.create(name='Membership input test')
        self.group.members.add(self.member)
        self.client.force_authenticate(self.manager)

    @patch('alerts.views.disconnect_removed_members')
    def test_invalid_ids_do_not_change_membership(self, disconnect):
        for action, method in (('add_user', self.client.post), ('remove_user', self.client.delete)):
            for payload in ({}, {'user_id': None}, {'user_id': 'abc'}, {'user_id': {'id': 1}},
                            {'user_id': True}, {'user_id': 2**64}):
                with self.subTest(action=action, payload=payload):
                    response = method(f'/api/group/{self.group.pk}/{action}/', payload, format='json')
                    self.assertEqual(response.status_code, 400)
                    self.assertIn('user_id', response.data)
                    self.assertEqual(list(self.group.members.values_list('pk', flat=True)), [self.member.pk])
        disconnect.assert_not_called()

    @patch('alerts.views.disconnect_removed_members')
    def test_valid_ids_preserve_membership_and_revocation_behavior(self, disconnect):
        other = User.objects.create_user(username='membership-input-other')
        added = self.client.post(f'/api/group/{self.group.pk}/add_user/', {'user_id': other.pk}, format='json')
        self.assertEqual(added.status_code, 200)
        self.assertTrue(self.group.members.filter(pk=other.pk).exists())
        with self.captureOnCommitCallbacks(execute=True):
            removed = self.client.delete(
                f'/api/group/{self.group.pk}/remove_user/', {'user_id': other.pk}, format='json',
            )
        self.assertEqual(removed.status_code, 200)
        self.assertFalse(self.group.members.filter(pk=other.pk).exists())
        disconnect.assert_called_once_with(self.group.pk, self.group.voice_room_name, {other.pk})

    def test_nonexistent_user_and_unauthorized_member(self):
        for action, method in (('add_user', self.client.post), ('remove_user', self.client.delete)):
            with self.subTest(action=action):
                response = method(f'/api/group/{self.group.pk}/{action}/', {'user_id': 2147483647}, format='json')
                self.assertEqual(response.status_code, 404)
        self.client.force_authenticate(self.member)
        response = self.client.post(f'/api/group/{self.group.pk}/add_user/', {'user_id': self.member.pk}, format='json')
        self.assertEqual(response.status_code, 403)
