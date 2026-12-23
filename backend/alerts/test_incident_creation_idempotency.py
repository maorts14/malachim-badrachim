from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

from django.contrib.auth.models import User
from django.db import close_old_connections
from django.test import TransactionTestCase
from rest_framework.test import APIClient

from .models import Alert, AlertCreationRequest, UserProfile


class IncidentCreationIdempotencyTests(TransactionTestCase):
    def setUp(self):
        self.manager = User.objects.create_user(username='creation-key-manager')
        self.manager.userprofile.role = UserProfile.Role.MANAGER
        self.manager.userprofile.save(update_fields=['role'])
        self.client = APIClient(HTTP_HOST='localhost')
        self.client.force_authenticate(self.manager)
        self.payload = {'title': 'Local incident', 'description': 'test', 'latitude': 32.1, 'longitude': 34.8, 'priority': 'HIGH'}

    def test_lost_response_retry_conflict_scope_and_distinct_requests(self):
        key = str(uuid4())
        first = self.client.post('/api/alerts/', self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key)
        retry = self.client.post('/api/alerts/', self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual((first.status_code, retry.status_code), (201, 200))
        self.assertEqual(first.data['id'], retry.data['id'])
        changed = self.client.post('/api/alerts/', {**self.payload, 'title': 'Changed'}, format='json', HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(changed.status_code, 409)
        other = self.client.post('/api/alerts/', self.payload, format='json', HTTP_IDEMPOTENCY_KEY=str(uuid4()))
        self.assertEqual(other.status_code, 201)
        self.assertNotEqual(other.data['id'], first.data['id'])
        self.assertEqual(Alert.objects.count(), 2)
        volunteer = User.objects.create_user(username='creation-key-volunteer')
        self.client.force_authenticate(volunteer)
        self.assertEqual(self.client.post('/api/alerts/', self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key).status_code, 403)
        second_manager = User.objects.create_user(username='creation-key-other-manager')
        second_manager.userprofile.role = UserProfile.Role.MANAGER
        second_manager.userprofile.save(update_fields=['role'])
        self.client.force_authenticate(second_manager)
        self.assertEqual(self.client.post('/api/alerts/', self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key).status_code, 201)

    def test_bad_key_and_deleted_created_incident(self):
        self.assertEqual(self.client.post('/api/alerts/', self.payload, format='json', HTTP_IDEMPOTENCY_KEY='bad').status_code, 400)
        key = str(uuid4())
        first = self.client.post('/api/alerts/', self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key)
        Alert.objects.get(pk=first.data['id']).delete()
        self.assertEqual(self.client.post('/api/alerts/', self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key).status_code, 410)
        self.assertEqual(Alert.objects.count(), 0)

    def test_concurrent_retries_create_one_incident(self):
        key = str(uuid4())
        barrier = Barrier(2)
        def create():
            close_old_connections()
            try:
                c = APIClient(HTTP_HOST='localhost')
                c.force_authenticate(User.objects.get(pk=self.manager.pk))
                barrier.wait(timeout=10)
                r = c.post('/api/alerts/', self.payload, format='json', HTTP_IDEMPOTENCY_KEY=key)
                return r.status_code, r.data['id']
            finally:
                close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: create(), range(2)))
        self.assertEqual(sorted(code for code, _ in results), [200, 201])
        self.assertEqual(len({incident for _, incident in results}), 1)
        self.assertEqual(AlertCreationRequest.objects.count(), 1)
        self.assertEqual(Alert.objects.count(), 1)
