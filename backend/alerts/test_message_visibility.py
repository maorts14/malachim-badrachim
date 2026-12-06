from asgiref.sync import async_to_sync, sync_to_async
from channels.testing import WebsocketCommunicator
from django.contrib.auth.models import User
from django.contrib.gis.geos import Point
from django.contrib.sessions.backends.db import SessionStore
from django.test import TransactionTestCase
from rest_framework.test import APITestCase

from .models import Alert, AlertAssignment, Group, Message
from .realtime import publish_message_created


class MessageContextVisibilityTests(APITestCase):
    def test_list_filters_validate_ids_and_preserve_context_visibility(self):
        volunteer = User.objects.create_user('filter-volunteer')
        other = User.objects.create_user('filter-other')
        visible_group = Group.objects.create(name='Visible filter group')
        visible_group.members.add(volunteer)
        hidden_group = Group.objects.create(name='Hidden filter group')
        visible_alert = Alert.objects.create(title='Visible filter alert', location=Point(34, 32, srid=4326))
        hidden_alert = Alert.objects.create(title='Hidden filter alert', location=Point(34, 32, srid=4326))
        AlertAssignment.objects.create(alert=visible_alert, user=volunteer)
        group_message = Message.objects.create(sender=other, group=visible_group, title='Visible group')
        Message.objects.create(sender=other, group=hidden_group, title='Hidden group')
        alert_message = Message.objects.create(sender=other, alert=visible_alert, title='Visible incident')
        Message.objects.create(sender=other, alert=hidden_alert, title='Hidden incident')
        self.client.force_authenticate(volunteer)

        for endpoint in ('/api/message/', '/api/message/list_messages/'):
            for field in ('group', 'alert'):
                for value in ('abc', '{}', str(2**64)):
                    with self.subTest(endpoint=endpoint, field=field, value=value):
                        response = self.client.get(endpoint, {field: value})
                        self.assertEqual(response.status_code, 400)
                        self.assertIn(field, response.data)
            for field, context, expected in (
                ('group', visible_group, {group_message.pk}),
                ('group', hidden_group, set()),
                ('alert', visible_alert, {alert_message.pk}),
                ('alert', hidden_alert, set()),
            ):
                with self.subTest(endpoint=endpoint, field=field, context=context.pk):
                    response = self.client.get(endpoint, {field: context.pk})
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual({item['id'] for item in response.data}, expected)
            response = self.client.get(endpoint, {'alert': ''})
            self.assertEqual(response.status_code, 200)
            self.assertEqual({item['id'] for item in response.data}, {group_message.pk, alert_message.pk})

    def test_group_removal_revokes_own_and_other_messages_and_readdition_restores_them(self):
        volunteer = User.objects.create_user('visibility-volunteer')
        other = User.objects.create_user('visibility-other')
        group = Group.objects.create(name='Message visibility group')
        group.members.add(volunteer, other)
        own = Message.objects.create(sender=volunteer, group=group, title='My group message')
        peer = Message.objects.create(sender=other, group=group, title='Peer group message')
        personal = Message.objects.create(sender=volunteer, title='Personal message')
        self.client.force_authenticate(volunteer)

        def visible_group_ids():
            return {item['id'] for item in self.client.get('/api/message/', {'group': group.pk}).data}

        self.assertEqual(visible_group_ids(), {own.pk, peer.pk})
        group.members.remove(volunteer)
        self.assertEqual(visible_group_ids(), set())
        self.assertEqual(self.client.get(f'/api/message/{own.pk}/').status_code, 404)
        self.assertEqual(self.client.post('/api/message/', {'title': 'No longer a member', 'group': group.pk}, format='json').status_code, 403)
        self.assertEqual(self.client.get(f'/api/message/{personal.pk}/').status_code, 200)
        self.assertTrue(Message.objects.filter(pk=own.pk).exists())
        group.members.add(volunteer)
        self.assertEqual(visible_group_ids(), {own.pk, peer.pk})

    def test_declining_incident_revokes_own_message_until_redispatched(self):
        volunteer = User.objects.create_user('visibility-incident')
        alert = Alert.objects.create(title='Message visibility incident', location=Point(34, 32, srid=4326))
        assignment = AlertAssignment.objects.create(alert=alert, user=volunteer)
        own = Message.objects.create(sender=volunteer, alert=alert, title='My incident message')
        self.client.force_authenticate(volunteer)
        self.assertEqual(self.client.get(f'/api/message/{own.pk}/').status_code, 200)
        assignment.status = AlertAssignment.Status.DECLINED
        assignment.save(update_fields=['status'])
        self.assertEqual(self.client.get(f'/api/message/{own.pk}/').status_code, 404)
        assignment.status = AlertAssignment.Status.PENDING
        assignment.save(update_fields=['status'])
        self.assertEqual(self.client.get(f'/api/message/{own.pk}/').status_code, 200)


class MessageReconnectVisibilityTests(TransactionTestCase):
    def test_removed_sender_cannot_receive_group_message_after_reconnect(self):
        from config.asgi import application

        volunteer = User.objects.create_user('visibility-socket')
        group = Group.objects.create(name='Reconnect visibility group')
        group.members.add(volunteer)
        message = Message.objects.create(sender=volunteer, group=group, title='My group message')
        session = SessionStore()
        session['_auth_user_id'] = str(volunteer.pk)
        session['_auth_user_backend'] = 'django.contrib.auth.backends.ModelBackend'
        session['_auth_user_hash'] = volunteer.get_session_auth_hash()
        session.save()

        async def receive_after_membership_change():
            async def connect():
                connection = WebsocketCommunicator(application, '/ws/messages/', headers=[(b'cookie', f'sessionid={session.session_key}'.encode())])
                connected, _ = await connection.connect()
                self.assertTrue(connected)
                return connection

            before = await connect()
            await sync_to_async(publish_message_created)(message.pk)
            self.assertEqual((await before.receive_json_from(timeout=2))['message']['id'], message.pk)
            await before.disconnect()
            await sync_to_async(group.members.remove)(volunteer)
            removed = await connect()
            await sync_to_async(publish_message_created)(message.pk)
            self.assertTrue(await removed.receive_nothing(timeout=0.5))
            await removed.disconnect()
            await sync_to_async(group.members.add)(volunteer)
            restored = await connect()
            await sync_to_async(publish_message_created)(message.pk)
            self.assertEqual((await restored.receive_json_from(timeout=2))['message']['id'], message.pk)
            await restored.disconnect()

        async_to_sync(receive_after_membership_change)()
