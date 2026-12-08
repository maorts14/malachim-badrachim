"""Authenticated realtime delivery for messages created through the REST API."""

from importlib import import_module

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.conf import settings
from django.contrib.auth import get_user
from django.contrib.auth.models import User
from django.http import HttpRequest
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import AccessToken

from .models import AlertAssignment, Message
from .mobile_sessions import mobile_session_is_valid
from .permissions import is_dispatcher
from .serializers import MessageSerializer


@database_sync_to_async
def _visible_message_payload(user_id, message_id, session_key=None, jwt_token=None):
    """Apply the same visibility policy as ``MessageViewSet.get_queryset``."""
    try:
        if jwt_token:
            token = AccessToken(jwt_token)
            if str(token['user_id']) != str(user_id):
                return False, None
            user = User.objects.select_related('userprofile').get(pk=user_id, is_active=True)
            if not mobile_session_is_valid(token, user_id):
                return False, None
        elif session_key:
            request = HttpRequest()
            request.session = import_module(settings.SESSION_ENGINE).SessionStore(session_key=session_key)
            user = get_user(request)
            if not user.is_authenticated or user.pk != user_id:
                return False, None
        else:
            return False, None
    except (User.DoesNotExist, TokenError, KeyError):
        return False, None

    if not user.is_active:
        return False, None

    try:
        message = Message.objects.select_related('sender', 'alert', 'group').get(pk=message_id)
    except Message.DoesNotExist:
        return True, None

    if not is_dispatcher(user):
        allowed = message.sender_id == user.id and message.group_id is None and message.alert_id is None
        if message.group_id:
            allowed = allowed or message.group.members.filter(pk=user.id).exists()
        if message.alert_id:
            allowed = allowed or AlertAssignment.objects.filter(
                alert_id=message.alert_id,
                user_id=user.id,
                status__in=[AlertAssignment.Status.PENDING, AlertAssignment.Status.ACCEPTED, AlertAssignment.Status.ARRIVED],
            ).exists()
        if not allowed:
            return True, None
    return True, MessageSerializer(message).data


class MessageConsumer(AsyncJsonWebsocketConsumer):
    """One authenticated connection receives only messages it can already read."""

    async def connect(self):
        user = self.scope['user']
        if not user.is_authenticated:
            await self.close(code=4401)
            return
        self.user_id = user.id
        self.jwt_token = self.scope.get('jwt_access_token')
        self.session_key = None if self.jwt_token else self.scope['session'].session_key
        await self.channel_layer.group_add('messages', self.channel_name)
        await self.accept()

    async def disconnect(self, close_code):
        if hasattr(self, 'user_id'):
            await self.channel_layer.group_discard('messages', self.channel_name)

    async def message_created(self, event):
        authenticated, payload = await _visible_message_payload(self.user_id, event['message_id'], self.session_key, self.jwt_token)
        if not authenticated:
            await self.close(code=4401)
        elif payload is not None:
            await self.send_json({'type': 'message.created', 'message': payload})
