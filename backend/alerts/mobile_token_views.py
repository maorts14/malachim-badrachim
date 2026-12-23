from datetime import datetime, timezone as datetime_timezone

from django.db import transaction
from rest_framework_simplejwt.exceptions import InvalidToken
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer, TokenRefreshSerializer
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView

from .mobile_sessions import _session_id, issue_mobile_refresh
from .models import MobileSession


class MobileTokenObtainPairSerializer(TokenObtainPairSerializer):
    @classmethod
    def get_token(cls, user):
        return issue_mobile_refresh(user)


class MobileTokenRefreshSerializer(TokenRefreshSerializer):
    @transaction.atomic
    def validate(self, attrs):
        refresh = self.token_class(attrs['refresh'])
        session_id = _session_id(refresh)
        session = MobileSession.objects.select_for_update().filter(
            pk=session_id, user_id=refresh.get('user_id'), revoked_at__isnull=True,
        ).first() if session_id else None
        if session is None:
            raise InvalidToken('This session is no longer active.')
        data = super().validate(attrs)
        if 'refresh' in data:
            rotated = self.token_class(data['refresh'])
            session.expires_at = datetime.fromtimestamp(rotated['exp'], tz=datetime_timezone.utc)
            session.save(update_fields=['expires_at'])
        return data


class MobileTokenObtainPairView(TokenObtainPairView):
    serializer_class = MobileTokenObtainPairSerializer


class MobileTokenRefreshView(TokenRefreshView):
    serializer_class = MobileTokenRefreshSerializer
