"""Revocable session families for mobile JWTs."""

from datetime import datetime, timezone as datetime_timezone
from uuid import UUID
import jwt

from django.contrib.auth import get_user_model
from django.db import transaction
from rest_framework.exceptions import AuthenticationFailed
from rest_framework_simplejwt.authentication import JWTAuthentication
from rest_framework_simplejwt.tokens import RefreshToken

from .models import MobileSession


def _session_id(token):
    try:
        return UUID(str(token['sid']))
    except (KeyError, ValueError, TypeError, AttributeError):
        return None


def mobile_session_is_valid(token, user_id):
    session_id = _session_id(token)
    return session_id is not None and MobileSession.objects.filter(
        pk=session_id, user_id=user_id, revoked_at__isnull=True,
    ).exists()


def decode_refresh_for_revocation(raw_token):
    """Verify a refresh signature, including rotated or expired refreshes, only for revocation."""
    if not isinstance(raw_token, str) or not 0 < len(raw_token) <= 4096:
        return None
    from rest_framework_simplejwt.state import token_backend

    try:
        payload = jwt.decode(
            raw_token,
            token_backend.get_verifying_key(raw_token),
            algorithms=[token_backend.algorithm],
            audience=token_backend.audience,
            issuer=token_backend.issuer,
            leeway=token_backend.get_leeway(),
            options={'verify_exp': False, 'verify_aud': token_backend.audience is not None},
        )
    except jwt.PyJWTError:
        return None
    if payload.get('token_type') != 'refresh' or not payload.get('user_id'):
        return None
    return payload


@transaction.atomic
def issue_mobile_refresh(user):
    # Deactivation locks the same account before revoking its sessions. A
    # login authenticated just before deactivation must not mint a new session
    # after revocation has completed.
    account = get_user_model().objects.select_for_update().filter(pk=user.pk).first()
    if account is None or not account.is_active:
        raise AuthenticationFailed('This account is no longer active.', code='user_inactive')
    token = RefreshToken.for_user(account)
    session = MobileSession.objects.create(
        user=account,
        expires_at=datetime.fromtimestamp(token['exp'], tz=datetime_timezone.utc),
    )
    token['sid'] = str(session.pk)
    return token


class MobileJWTAuthentication(JWTAuthentication):
    def get_user(self, validated_token):
        user = super().get_user(validated_token)
        if not mobile_session_is_valid(validated_token, user.pk):
            raise AuthenticationFailed('This session is no longer active.', code='session_revoked')
        return user
