from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth.models import User
from django.contrib.gis.geos import Point
from django.db import close_old_connections
from django.test import TransactionTestCase
from rest_framework.test import APIClient

from .models import Alert, AlertAssignment, AlertDispatchRequest, UserProfile


class IncidentDispatchIdempotencyTests(TransactionTestCase):
    def setUp(self):
        self.manager = User.objects.create_user(username='dispatch-key-manager')
        self.manager.userprofile.role = UserProfile.Role.MANAGER
        self.manager.userprofile.save(update_fields=['role'])
        self.volunteer = User.objects.create_user(username='dispatch-key-volunteer')
        self.volunteer2 = User.objects.create_user(username='dispatch-key-volunteer2')
        self.alert = Alert.objects.create(title='Test incident', location=Point(34, 32))
        self.client = APIClient(HTTP_HOST='localhost')
        self.client.force_authenticate(self.manager)
        self.path = f'/api/alerts/{self.alert.pk}/dispatch/'
        self.payload = {'user_ids': [self.volunteer.pk, self.volunteer2.pk]}

    @patch('alerts.views.send_alert_assignment_notification')
    def test_retry_after_decline_and_closure_is_not_a_new_dispatch(self, notify):
        key = str(uuid4())
        first = self.client.post(self.path, self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(first.status_code, 200)
        self.client.force_authenticate(self.volunteer)
        declined = self.client.post(f'/api/alerts/{self.alert.pk}/respond/', {'response': 'decline'}, format='json')
        self.assertEqual(declined.status_code, 200)
        self.client.force_authenticate(self.manager)
        retry = self.client.post(self.path, {'user_ids': list(reversed(self.payload['user_ids']))}, format='json', HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(retry.status_code, 200)
        self.assertTrue(retry.data['idempotent_replay'])
        self.assertEqual(AlertAssignment.objects.get(alert=self.alert, user=self.volunteer).status, 'DECLINED')
        self.assertEqual(notify.call_count, 1)
        different = self.client.post(self.path, {'user_ids': [self.volunteer.pk]}, format='json', HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(different.status_code, 409)
        new = self.client.post(self.path, {'user_ids': [self.volunteer.pk]}, format='json', HTTP_IDEMPOTENCY_KEY=str(uuid4()))
        self.assertEqual(new.status_code, 200)
        self.assertEqual(AlertAssignment.objects.get(alert=self.alert, user=self.volunteer).status, 'PENDING')
        self.assertEqual(notify.call_count, 2)
        self.alert.status = Alert.Status.RESOLVED
        self.alert.save(update_fields=['status'])
        after_close = self.client.post(self.path, self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(after_close.status_code, 200)
        self.assertEqual(after_close.data['status'], 'RESOLVED')
        self.assertTrue(after_close.data['idempotent_replay'])
        self.assertEqual(notify.call_count, 2)

    @patch('alerts.views.send_alert_assignment_notification')
    def test_concurrent_identical_dispatch_retries_once(self, notify):
        key = str(uuid4())
        barrier = Barrier(2)
        def dispatch():
            close_old_connections()
            try:
                c = APIClient(HTTP_HOST='localhost')
                c.force_authenticate(User.objects.get(pk=self.manager.pk))
                barrier.wait(timeout=10)
                r = c.post(self.path, self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key)
                return r.status_code, r.data.get('idempotent_replay', False)
            finally:
                close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: dispatch(), range(2)))
        self.assertEqual(sorted(results), [(200, False), (200, True)])
        self.assertEqual(AlertAssignment.objects.filter(alert=self.alert).count(), 2)
        self.assertEqual(AlertDispatchRequest.objects.count(), 1)
        self.assertEqual(notify.call_count, 1)

    @patch('alerts.views.send_alert_assignment_notification')
    def test_scope_invalid_key_conflict_and_deleted_incident(self, notify):
        key = str(uuid4())
        self.assertEqual(self.client.post(self.path, self.payload, format='json', HTTP_IDEMPOTENCY_KEY='bad').status_code, 400)
        self.assertEqual(self.client.post(self.path, self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key).status_code, 200)
        other = Alert.objects.create(title='Other', location=Point(34, 32))
        self.assertEqual(self.client.post(f'/api/alerts/{other.pk}/dispatch/', self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key).status_code, 409)
        self.client.force_authenticate(self.volunteer)
        self.assertEqual(self.client.post(self.path, self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key).status_code, 403)
        second_manager = User.objects.create_user(username='dispatch-key-other-manager')
        second_manager.userprofile.role = UserProfile.Role.MANAGER
        second_manager.userprofile.save(update_fields=['role'])
        self.client.force_authenticate(second_manager)
        self.assertEqual(self.client.post(f'/api/alerts/{other.pk}/dispatch/', self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key).status_code, 200)
        self.client.force_authenticate(self.manager)
        self.alert.delete()
        self.assertEqual(self.client.post(self.path, self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key).status_code, 410)
