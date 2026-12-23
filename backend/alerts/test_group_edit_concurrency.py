from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch

from django.contrib.auth.models import User
from django.db import close_old_connections
from django.test import TransactionTestCase
from rest_framework.test import APIClient

from .models import Group, UserProfile


class GroupEditConcurrencyTests(TransactionTestCase):
    def setUp(self):
        self.manager = User.objects.create_user(username='group-edit-manager')
        self.manager.userprofile.role = UserProfile.Role.MANAGER
        self.manager.userprofile.save(update_fields=['role'])
        self.member = User.objects.create_user(username='group-edit-member')
        self.group = Group.objects.create(name='Original group')
        self.group.members.add(self.member)
        self.client = APIClient()
        self.client.force_authenticate(self.manager)
        self.expected = {'name': self.group.name, 'members': [self.member.pk]}

    @patch('alerts.views.disconnect_removed_members')
    def test_stale_snapshot_rejects_without_overwriting_or_disconnecting(self, disconnect):
        first = self.client.patch(f'/api/group/{self.group.pk}/', {
            'name': 'New name', 'members': [self.member.pk], 'expected': self.expected,
        }, format='json')
        self.assertEqual(first.status_code, 200)
        stale = self.client.patch(f'/api/group/{self.group.pk}/', {
            'name': 'Stale name', 'members': [], 'expected': self.expected,
        }, format='json')
        self.assertEqual(stale.status_code, 409)
        self.group.refresh_from_db()
        self.assertEqual(self.group.name, 'New name')
        self.assertTrue(self.group.members.filter(pk=self.member.pk).exists())
        disconnect.assert_not_called()

    def test_legacy_patch_still_works_and_invalid_snapshot_rejected(self):
        invalid = self.client.patch(f'/api/group/{self.group.pk}/', {
            'name': 'Bad', 'expected': {'name': 'Original group', 'members': ['not-an-id']},
        }, format='json')
        self.assertEqual(invalid.status_code, 400)
        response = self.client.patch(f'/api/group/{self.group.pk}/', {'name': 'Legacy update'}, format='json')
        self.assertEqual(response.status_code, 200)
        self.group.refresh_from_db()
        self.assertEqual(self.group.name, 'Legacy update')

    def test_two_simultaneous_edits_of_same_snapshot_only_one_wins(self):
        start = Barrier(2)
        def update(name):
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(User.objects.get(pk=self.manager.pk))
                start.wait(timeout=10)
                response = client.patch(f'/api/group/{self.group.pk}/', {
                    'name': name, 'members': [self.member.pk], 'expected': self.expected,
                }, format='json')
                return response.status_code
            finally:
                close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as executor:
            statuses = list(executor.map(update, ['First manager', 'Second manager']))
        self.assertEqual(sorted(statuses), [200, 409])
        self.group.refresh_from_db()
        self.assertIn(self.group.name, {'First manager', 'Second manager'})
        self.assertTrue(self.group.members.filter(pk=self.member.pk).exists())
