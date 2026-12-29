from datetime import timedelta
from collections.abc import Mapping
import math
import hashlib
import json
import uuid

from django.contrib.auth import login as django_login, logout as django_logout
from django.contrib.auth.models import User
from django.contrib.auth.tokens import default_token_generator
from django.contrib.sessions.models import Session
from django.core.mail import send_mail
from django.contrib.gis.geos import Point
from django.contrib.gis.measure import D
from django.db.models import Exists, ExpressionWrapper, F, FloatField, OuterRef, Prefetch, Q, Value
from django.db.models.functions import ASin, Cos, Power, Radians, Sin, Sqrt
from django.db import IntegrityError, transaction
from django.utils import timezone
from django.utils.encoding import force_bytes, force_str
from django.utils.http import urlsafe_base64_decode, urlsafe_base64_encode
from django.conf import settings
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import ensure_csrf_cookie
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema, OpenApiResponse
from rest_framework import viewsets, status, serializers
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import RefreshToken
from livekit import api as livekit_api

from .models import (
    Alert,
    AlertCreationRequest,
    AlertDispatchRequest,
    AlertAssignment,
    DeviceRegistration,
    MobileSession,
    UserProfile,
    Group,
    Message,
    Notification,
)
from .notifications import send_alert_assignment_notification, send_alert_closed_notification, send_event_chat_message_notification
from .mobile_sessions import issue_mobile_refresh, _session_id
from .voice_rooms import disconnect_removed_members, prepare_voice_room, retire_account_voice_rooms, retire_voice_room
from .permissions import IsDispatcher, IsManager, is_dispatcher
from .realtime import publish_message_created
from .geocoding import GeocodingError, retrieve_address, reverse_address, search_address
from .serializers import (
    AlertSerializer, DeviceRegistrationSerializer, DispatchCandidateSerializer,
    UserProfileSerializer, GroupSerializer, GroupEditPreconditionSerializer, GroupMemberRequestSerializer, MessageSerializer, MessageFilterSerializer,
    NotificationSerializer,
    RegisterSerializer, SessionLoginSerializer, UserInfoSerializer,
)

class RegisterView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        serializer = RegisterSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        refresh = issue_mobile_refresh(user)
        return Response({'access': str(refresh.access_token), 'refresh': str(refresh), 'user': UserInfoSerializer(user).data}, status=status.HTTP_201_CREATED)


class WhoAmIView(APIView):
    @extend_schema(
        tags=['TEST'],
        summary='Verify your token works (start here)',
        responses={
            200: OpenApiResponse(description='Token accepted — returns your identity'),
            401: OpenApiResponse(description='Missing, expired, or invalid token'),
        },
        description=(
            '**Use this before testing anything else.**\n\n'
            'Send a JWT as `Authorization: Bearer <access>` or sign in through the web session. '
            'If you get a 200 back, you are authenticated and ready to test all other endpoints.'
        ),
    )
    def get(self, request):
        return Response({
            'authenticated': True,
            'user': UserInfoSerializer(request.user).data,
        })


@method_decorator(ensure_csrf_cookie, name='dispatch')
class SessionView(APIView):
    permission_classes = [AllowAny]

    def get(self, request):
        return Response({'authenticated': request.user.is_authenticated, 'user': UserInfoSerializer(request.user).data if request.user.is_authenticated else None})


@method_decorator(ensure_csrf_cookie, name='dispatch')
class SessionLoginView(APIView):
    permission_classes = [AllowAny]

    @transaction.atomic
    def post(self, request):
        serializer = SessionLoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = User.objects.select_for_update().filter(pk=serializer.validated_data['user'].pk).first()
        if user is None or not user.is_active or not user.is_staff or not is_dispatcher(user):
            raise ValidationError({'detail': 'This account cannot access the dispatcher panel.'})
        django_login(request, user)
        # Persist before releasing the account lock so deactivation can revoke
        # this session even if login and deactivation overlap.
        request.session.save()
        return Response({'authenticated': True, 'user': UserInfoSerializer(user).data})


class SessionLogoutView(APIView):
    def post(self, request):
        django_logout(request)
        return Response(status=status.HTTP_204_NO_CONTENT)


class JWTLogoutView(APIView):
    @transaction.atomic
    def post(self, request):
        session_id = _session_id(request.auth) if request.auth else None
        if session_id:
            MobileSession.objects.select_for_update().filter(
                pk=session_id, user=request.user, revoked_at__isnull=True,
            ).update(revoked_at=timezone.now())
            DeviceRegistration.objects.filter(mobile_session_id=session_id, user_uid=str(request.user.pk)).delete()
        refresh_token = request.data.get('refresh')
        if refresh_token:
            try:
                refresh = RefreshToken(refresh_token)
                if _session_id(refresh) == session_id and str(refresh.get('user_id')) == str(request.user.pk):
                    refresh.blacklist()
            except TokenError:
                pass
        return Response(status=status.HTTP_205_RESET_CONTENT)


class DeferredSessionLogoutView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    @transaction.atomic
    def post(self, request):
        from .mobile_sessions import decode_refresh_for_revocation

        payload = decode_refresh_for_revocation(request.data.get('refresh'))
        if payload:
            session_id = _session_id(payload)
            if session_id:
                session = MobileSession.objects.select_for_update().filter(
                    pk=session_id, user_id=payload.get('user_id'),
                ).first()
                if session:
                    if session.revoked_at is None:
                        session.revoked_at = timezone.now()
                        session.save(update_fields=['revoked_at'])
                    DeviceRegistration.objects.filter(mobile_session=session).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class PasswordResetRequestView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        if not settings.PASSWORD_RESET_URL:
            return Response({'detail': 'Password reset is not configured.'}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        email = request.data.get('email', '')
        user = User.objects.filter(email__iexact=email).first()
        if user is not None:
            uid = urlsafe_base64_encode(force_bytes(user.pk))
            token = default_token_generator.make_token(user)
            reset_url = settings.PASSWORD_RESET_URL.format(uid=uid, token=token)
            send_mail(
                'Reset your Rescue Alert System password',
                f'Use this link to reset your password: {reset_url}',
                settings.DEFAULT_FROM_EMAIL,
                [user.email],
                fail_silently=False,
            )
        return Response(status=status.HTTP_204_NO_CONTENT)


class PasswordResetConfirmView(APIView):
    permission_classes = [AllowAny]

    def post(self, request, uid, token):
        try:
            user = User.objects.get(pk=force_str(urlsafe_base64_decode(uid)))
        except (User.DoesNotExist, ValueError, TypeError, OverflowError):
            return Response({'detail': 'Invalid password reset link.'}, status=status.HTTP_400_BAD_REQUEST)
        if not default_token_generator.check_token(user, token):
            return Response({'detail': 'Invalid password reset link.'}, status=status.HTTP_400_BAD_REQUEST)
        password = request.data.get('password', '')
        if len(password) < 8:
            return Response({'password': ['Ensure this field has at least 8 characters.']}, status=status.HTTP_400_BAD_REQUEST)
        user.set_password(password)
        user.save(update_fields=['password'])
        return Response(status=status.HTTP_204_NO_CONTENT)


class RegisterDeviceView(APIView):
    permission_classes = [IsAuthenticated]
    @extend_schema(
        request=DeviceRegistrationSerializer,
        responses={
            204: OpenApiResponse(description='Device registered'),
            401: OpenApiResponse(description='Missing or invalid token'),
        },
    )
    def post(self, request):
        serializer = DeviceRegistrationSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        with transaction.atomic():
            session_id = _session_id(request.auth) if request.auth else None
            if session_id and not MobileSession.objects.select_for_update().filter(
                pk=session_id, user=request.user, revoked_at__isnull=True,
            ).exists():
                raise PermissionDenied('This session is no longer active.')
            DeviceRegistration.objects.filter(push_token=data['push_token']).exclude(
                user_uid=str(request.user.pk), device_id=data['device_id'],
            ).delete()
            DeviceRegistration.objects.update_or_create(
                user_uid=str(request.user.pk), device_id=data['device_id'],
                defaults={
                    'push_token': data['push_token'],
                    'platform': data['platform'],
                    'device_model': data.get('device_model', ''),
                    'mobile_session_id': session_id,
                },
            )
        return Response(status=204)

    def delete(self, request):
        device_id = request.data.get('device_id')
        if not isinstance(device_id, str) or not device_id:
            raise ValidationError({'device_id': 'A device ID is required.'})
        DeviceRegistration.objects.filter(user_uid=str(request.user.pk), device_id=device_id).delete()
        return Response(status=204)


class UserProfileViewSet(viewsets.ModelViewSet):
    queryset = UserProfile.objects.all()
    serializer_class = UserProfileSerializer
    permission_classes = [IsAuthenticated]
    http_method_names = ['get', 'post', 'put', 'patch', 'head', 'options']

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.action in {'update', 'partial_update'}:
            queryset = queryset.select_for_update(of=('self',))
        return queryset

    @transaction.atomic
    def update(self, request, *args, **kwargs):
        profile_id = kwargs.get(self.lookup_field or 'pk')
        target_user_id = get_object_or_404(UserProfile.objects.only('user_id'), pk=profile_id).user_id
        User.objects.select_for_update().get(pk=target_user_id)
        return super().update(request, *args, **kwargs)

    def _retire_dispatcher_rooms(self, profile):
        groups = (Group.objects.exclude(members=profile.user_id)
                  .order_by('pk').select_for_update(of=('self',)))
        for group in groups:
            retire_voice_room(group)
            group.voice_room_revision += 1
            group.save(update_fields=['voice_room_revision'])

    def perform_update(self, serializer):
        profile = serializer.instance
        if 'is_available' in serializer.validated_data:
            raise ValidationError({'is_available': 'Availability must be changed through the account profile endpoint.'})
        privileged_roles = {UserProfile.Role.MANAGER, UserProfile.Role.EMERGENCY_DISPATCHER}
        new_role = serializer.validated_data.get('role', profile.role)
        role_changed = new_role != profile.role
        if role_changed and (profile.user_id == self.request.user.pk or profile.user.is_superuser):
            raise ValidationError({'role': 'This account role cannot be changed here.'})
        if profile.role in privileged_roles and new_role not in privileged_roles:
            self._retire_dispatcher_rooms(profile)
        serializer.save()
        if role_changed:
            User.objects.filter(pk=profile.user_id).update(is_staff=new_role in privileged_roles)

    def get_permissions(self):
        if self.action in {'create', 'account_status', 'create_account'}:
            return [IsManager()]
        if self.action in {'update', 'partial_update'}:
            return [IsManager()]
        if self.action == 'map':
            return [IsDispatcher()]
        return [IsAuthenticated()]

    @action(detail=False, methods=['get'], url_path='map')
    def map(self, request):
        """Return only accounts whose map location is usable right now."""
        fresh_after = timezone.now() - timedelta(minutes=5)
        profiles = UserProfile.objects.select_related('user').filter(
            user__is_active=True,
            latitude__isnull=False,
            longitude__isnull=False,
            location_updated_at__gte=fresh_after,
        ).order_by('user_id')
        return Response(self.get_serializer(profiles, many=True).data)

    @action(detail=False, methods=['post'], url_path='accounts')
    def create_account(self, request):
        class AccountInput(serializers.Serializer):
            email = serializers.EmailField(max_length=User._meta.get_field('username').max_length)
            password = serializers.CharField(write_only=True, min_length=8, trim_whitespace=False)
            display_name = serializers.CharField(max_length=150, allow_blank=False)
            role = serializers.ChoiceField(choices=UserProfile.Role.choices)

        incoming = AccountInput(data=request.data)
        incoming.is_valid(raise_exception=True)
        data = incoming.validated_data
        email = data['email'].strip().lower()
        if len(email) > User._meta.get_field('username').max_length:
            raise ValidationError({'email': 'The email is too long for an account username.'})
        try:
            with transaction.atomic():
                if User.objects.filter(Q(username__iexact=email) | Q(email__iexact=email)).exists():
                    raise ValidationError({'email': 'An account with this email already exists.'})
                account = User.objects.create_user(
                    username=email, email=email, password=data['password'],
                    is_staff=data['role'] in {UserProfile.Role.MANAGER, UserProfile.Role.EMERGENCY_DISPATCHER},
                )
                profile = account.userprofile
                profile.display_name = data['display_name']
                profile.role = data['role']
                profile.save(update_fields=['display_name', 'role'])
        except IntegrityError:
            raise ValidationError({'email': 'An account with this email already exists.'}) from None
        return Response(self.get_serializer(profile).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='account-status')
    @transaction.atomic
    def account_status(self, request, pk=None):
        active = request.data.get('is_active')
        if type(active) is not bool:
            raise ValidationError({'is_active': 'Provide true or false.'})
        user_id = get_object_or_404(UserProfile.objects.only('user_id'), pk=pk).user_id
        account = User.objects.select_for_update().get(pk=user_id)
        profile = UserProfile.objects.select_for_update().get(pk=pk)
        if account.pk == request.user.pk or account.is_superuser:
            raise ValidationError({'is_active': 'This account cannot be changed here.'})
        if account.is_active and not active:
            retire_account_voice_rooms([account.pk], [profile])
            MobileSession.objects.filter(user=account, revoked_at__isnull=True).update(revoked_at=timezone.now())
            DeviceRegistration.objects.filter(user_uid=str(account.pk)).delete()
            keys = [session.pk for session in Session.objects.filter(expire_date__gt=timezone.now()).iterator()
                    if session.get_decoded().get('_auth_user_id') == str(account.pk)]
            Session.objects.filter(pk__in=keys).delete()
        if account.is_active != active:
            User.objects.filter(pk=account.pk).update(is_active=active)
            account.is_active = active
        profile.user = account
        return Response(self.get_serializer(profile).data)

    @action(detail=False, methods=['post'])
    def location(self, request):
        if not isinstance(request.data, Mapping):
            raise ValidationError({'detail': 'Provide a JSON object.'})
        profile = request.user.userprofile
        captured_user_id = request.data.get('captured_user_id')
        if captured_user_id is not None and captured_user_id != str(request.user.pk):
            raise PermissionDenied('The location belongs to a different account.')
        latitude = request.data.get('latitude')
        longitude = request.data.get('longitude')
        if isinstance(latitude, bool) or isinstance(longitude, bool):
            return Response({'error': 'valid latitude and longitude required'}, status=400)
        try:
            latitude = float(latitude)
            longitude = float(longitude)
        except (TypeError, ValueError):
            return Response({"error": "valid latitude and longitude required"}, status=400)
        if -90 <= latitude <= 90 and -180 <= longitude <= 180:
            raw_captured_at = request.data.get('captured_at')
            captured_at = serializers.DateTimeField().run_validation(raw_captured_at) if raw_captured_at is not None else None
            if captured_at and captured_at > timezone.now() + timedelta(minutes=5):
                raise ValidationError({'captured_at': 'Location capture time is in the future.'})
            eligible = UserProfile.objects.filter(pk=profile.pk)
            if captured_at is None:
                eligible = eligible.filter(location_updated_at__isnull=True)
            else:
                eligible = eligible.filter(Q(location_updated_at__isnull=True) | Q(location_updated_at__lte=captured_at))
            eligible.update(latitude=latitude, longitude=longitude, location_updated_at=captured_at)
            profile.refresh_from_db()
            return Response(self.get_serializer(profile).data)
        return Response({"error": "latitude or longitude out of range"}, status=400)

    @action(detail=False, methods=['get'])
    def all(self, request):
        profiles = UserProfile.objects.filter(latitude__isnull=False, longitude__isnull=False)
        return Response(self.get_serializer(profiles, many=True).data)

    @action(detail=False, methods=['get'])
    def profile(self, request):
        return Response(self.get_serializer(request.user.userprofile).data)

    @action(detail=False, methods=['put'])
    def update_profile(self, request):
        if not isinstance(request.data, Mapping):
            raise ValidationError({'detail': 'Provide a JSON object.'})
        captured_user_id = request.data.get('captured_user_id')
        if captured_user_id is not None and captured_user_id != str(request.user.pk):
            raise PermissionDenied('The profile update belongs to a different account.')
        mutable_fields = {
            key: value
            for key, value in request.data.items()
            if key in {'display_name', 'phone', 'is_available'}
        }
        profile = request.user.userprofile
        serializer = self.get_serializer(
            profile,
            data=mutable_fields,
            partial=True,
        )
        serializer.is_valid(raise_exception=True)
        if 'is_available' not in serializer.validated_data:
            serializer.save()
            return Response(serializer.data)
        expected = request.data.get('availability_revision')
        if type(expected) is not int or not 0 <= expected < 9223372036854775807:
            raise ValidationError({'availability_revision': 'Provide the current availability revision.'})
        updated = UserProfile.objects.filter(pk=profile.pk, availability_revision=expected).update(
            **serializer.validated_data,
            availability_revision=F('availability_revision') + 1,
        )
        profile.refresh_from_db()
        if not updated:
            return Response({'detail': 'Availability changed since this request was prepared.',
                             'profile': self.get_serializer(profile).data}, status=status.HTTP_409_CONFLICT)
        return Response(self.get_serializer(profile).data)


class GroupViewSet(viewsets.ModelViewSet):
    queryset = Group.objects.all()
    serializer_class = GroupSerializer
    permission_classes = [IsAuthenticated]

    def get_permissions(self):
        if self.action in {'create', 'update', 'partial_update', 'destroy', 'add_user', 'remove_user'}:
            return [IsDispatcher()]
        return [IsAuthenticated()]

    def get_queryset(self):
        queryset = Group.objects.all()
        if self.action in {'update', 'partial_update', 'destroy', 'add_user', 'remove_user', 'ptt_token'}:
            queryset = queryset.select_for_update(of=('self',))
        if is_dispatcher(self.request.user):
            return queryset
        return queryset.filter(members=self.request.user)

    @extend_schema(description=(
        'Optionally include expected: {name, members} from the last group read. '
        'If the group differs, the update returns 409 without changing membership. '
        'Legacy updates without expected remain supported.'
    ))
    @transaction.atomic
    def update(self, request, *args, **kwargs):
        if not isinstance(request.data, Mapping) or 'expected' not in request.data:
            return super().update(request, *args, **kwargs)
        precondition = GroupEditPreconditionSerializer(data=request.data['expected'])
        precondition.is_valid(raise_exception=True)
        group = self.get_object()
        previous = set(group.members.values_list('pk', flat=True))
        expected = precondition.validated_data
        if group.name != expected['name'] or previous != set(expected['members']):
            return Response({'detail': 'הקבוצה השתנתה. רעננו את הנתונים לפני השמירה.'}, status=status.HTTP_409_CONFLICT)
        serializer = self.get_serializer(group, data=request.data, partial=kwargs.pop('partial', False))
        serializer.is_valid(raise_exception=True)
        group._previous_members_for_update = previous
        self.perform_update(serializer)
        return Response(serializer.data)

    def perform_update(self, serializer):
        group = serializer.instance
        if 'members' in serializer.validated_data:
            previous = getattr(group, '_previous_members_for_update', None)
            if previous is None:
                previous = set(group.members.values_list('pk', flat=True))
            updated = {user.pk for user in serializer.validated_data['members']}
            removed = previous - updated
            if removed:
                group_id, room_name = group.pk, group.voice_room_name
                transaction.on_commit(lambda: disconnect_removed_members(group_id, room_name, removed))
        serializer.save()

    @transaction.atomic
    def destroy(self, request, *args, **kwargs):
        return super().destroy(request, *args, **kwargs)

    def perform_destroy(self, instance):
        retire_voice_room(instance)
        instance.delete()

    @extend_schema(
        request=None,
        responses={
            200: OpenApiResponse(
                description='A short-lived LiveKit token scoped to this group room and the authenticated participant.',
            ),
            404: OpenApiResponse(description='The group is unavailable to the authenticated user.'),
            503: OpenApiResponse(description='Realtime PTT is not configured on this deployment.'),
        },
        description=(
            'Joins the live PTT room for this group. The returned token is restricted to microphone publishing '
            'and subscribing in this one room. It does not grant access to recordings or other group rooms.'
        ),
    )
    @action(detail=True, methods=['post'], url_path='ptt-token', url_name='ptt-token')
    @transaction.atomic
    def ptt_token(self, request, pk=None):
        account = User.objects.select_for_update().filter(pk=request.user.pk).first()
        if account is None or not account.is_active:
            raise PermissionDenied('This account is inactive.')
        profile = UserProfile.objects.select_for_update().filter(user_id=request.user.pk).first()
        if profile is not None:
            request.user.userprofile = profile
        else:
            request.user._state.fields_cache.pop('userprofile', None)
        group = self.get_object()
        if not is_dispatcher(request.user) and not group.members.filter(id=request.user.id).exists():
            raise PermissionDenied('You are not a member of this group.')
        if not all((settings.LIVEKIT_URL, settings.LIVEKIT_API_KEY, settings.LIVEKIT_API_SECRET)):
            return Response(
                {'detail': 'Realtime PTT is not configured.'},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        room_name = group.voice_room_name
        prepare_voice_room(group)
        token = (
            livekit_api.AccessToken(settings.LIVEKIT_API_KEY, settings.LIVEKIT_API_SECRET)
            .with_identity(f'user-{request.user.id}')
            .with_name(request.user.get_full_name() or request.user.username)
            .with_ttl(timedelta(minutes=15))
            .with_grants(livekit_api.VideoGrants(
                room_join=True,
                room=room_name,
                can_publish=True,
                can_subscribe=True,
                can_publish_data=False,
                can_publish_sources=['microphone'],
            ))
            .to_jwt()
        )
        return Response({'url': settings.LIVEKIT_URL, 'room': room_name, 'token': token})

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def add_user(self, request, pk=None):
        group = self.get_object()
        data = GroupMemberRequestSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        try:
            group.members.add(User.objects.get(id=data.validated_data['user_id']))
            return Response({"message": "User added to group"})
        except User.DoesNotExist:
            return Response({"error": "User not found"}, status=404)

    @action(detail=True, methods=['delete'])
    @transaction.atomic
    def remove_user(self, request, pk=None):
        group = self.get_object()
        data = GroupMemberRequestSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        try:
            user = User.objects.get(id=data.validated_data['user_id'])
            if group.members.filter(pk=user.pk).exists():
                group.members.remove(user)
                group_id, room_name, user_id = group.pk, group.voice_room_name, user.pk
                transaction.on_commit(lambda: disconnect_removed_members(group_id, room_name, {user_id}))
            return Response({"message": "User removed from group"})
        except User.DoesNotExist:
            return Response({"error": "User not found"}, status=404)


class MessageViewSet(viewsets.ModelViewSet):
    serializer_class = MessageSerializer
    permission_classes = [IsAuthenticated]
    http_method_names = ['get', 'post', 'head', 'options']

    def get_queryset(self):
        filters = MessageFilterSerializer(data={
            key: self.request.query_params[key]
            for key in ('alert', 'group') if self.request.query_params.get(key)
        })
        filters.is_valid(raise_exception=True)
        queryset = Message.objects.select_related('sender', 'alert', 'group').order_by('-timestamp', '-id')
        if is_dispatcher(self.request.user):
            visible = queryset
        else:
            visible = queryset.filter(
                Q(sender=self.request.user, group__isnull=True, alert__isnull=True)
                | Q(group__members=self.request.user)
                | Q(alert__assignments__user=self.request.user, alert__assignments__status__in=[
                    AlertAssignment.Status.PENDING, AlertAssignment.Status.ACCEPTED, AlertAssignment.Status.ARRIVED,
                ]),
            ).distinct()
        alert_id = filters.validated_data.get('alert')
        group_id = filters.validated_data.get('group')
        if alert_id:
            visible = visible.filter(alert_id=alert_id)
        if group_id:
            visible = visible.filter(group_id=group_id)
        return visible

    def perform_create(self, serializer):
        alert = serializer.validated_data.get('alert')
        group = serializer.validated_data.get('group')
        if alert and group:
            raise ValidationError({'detail': 'A message must belong to either an incident or a group, not both.'})
        if not is_dispatcher(self.request.user):
            if alert and not AlertAssignment.objects.filter(
                alert=alert,
                user=self.request.user,
                status__in=[
                    AlertAssignment.Status.PENDING,
                    AlertAssignment.Status.ACCEPTED,
                    AlertAssignment.Status.ARRIVED,
                ],
            ).exists():
                raise PermissionDenied('You are not assigned to this alert.')
            if group and not group.members.filter(id=self.request.user.id).exists():
                raise PermissionDenied('You are not a member of this group.')
        client_message_id = serializer.validated_data.get('client_message_id')
        if client_message_id is None:
            message = serializer.save(sender=self.request.user)
            created = True
        else:
            values = {
                'alert': alert,
                'group': group,
                'title': serializer.validated_data['title'],
                'text': serializer.validated_data.get('text', ''),
                'latitude': serializer.validated_data.get('latitude'),
                'longitude': serializer.validated_data.get('longitude'),
            }
            message, created = Message.objects.get_or_create(
                sender=self.request.user, client_message_id=client_message_id, defaults=values,
            )
            if not created and any(getattr(message, field) != value for field, value in values.items()):
                raise ValidationError({'client_message_id': 'This message ID was already used with different content.'})
            serializer.instance = message
        if created:
            transaction.on_commit(lambda: publish_message_created(message.id))
            if message.alert_id is not None:
                transaction.on_commit(
                    lambda: send_event_chat_message_notification(message=message),
                    robust=True,
                )

    @action(detail=False, methods=['get'])
    def list_messages(self, request):
        messages = self.filter_queryset(self.get_queryset()).order_by('-timestamp')
        return Response(self.get_serializer(messages, many=True).data)


class NotificationViewSet(viewsets.ModelViewSet):
    serializer_class = NotificationSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        return Notification.objects.filter(user=self.request.user)

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)


class AlertViewSet(viewsets.ModelViewSet):
    serializer_class = AlertSerializer
    permission_classes = [IsAuthenticated]

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        raw_key = request.headers.get('Idempotency-Key')
        if raw_key is None:
            return super().create(request, *args, **kwargs)
        try:
            key = uuid.UUID(raw_key)
        except (TypeError, ValueError, AttributeError):
            raise ValidationError({'detail': 'Idempotency-Key must be a UUID.'})

        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        payload = json.dumps(serializer.validated_data, sort_keys=True, separators=(',', ':'))
        payload_hash = hashlib.sha256(payload.encode('utf-8')).hexdigest()
        User.objects.select_for_update().get(pk=request.user.pk)
        existing = AlertCreationRequest.objects.select_related('alert').filter(user=request.user, key=key).first()
        if existing:
            if existing.payload_hash != payload_hash:
                return Response({'detail': 'This request key was already used for different incident details.'}, status=status.HTTP_409_CONFLICT)
            if existing.alert is None:
                return Response({'detail': 'The incident created by this request no longer exists.'}, status=status.HTTP_410_GONE)
            return Response(self.get_serializer(existing.alert).data, status=status.HTTP_200_OK)

        self.perform_create(serializer)
        AlertCreationRequest.objects.create(user=request.user, key=key, payload_hash=payload_hash, alert=serializer.instance)
        return Response(serializer.data, status=status.HTTP_201_CREATED, headers=self.get_success_headers(serializer.data))

    def _queryset_with_assignments(self):
        return Alert.objects.prefetch_related(
            Prefetch(
                'assignments',
                queryset=AlertAssignment.objects.select_related('user'),
                to_attr='_prefetched_assignments',
            ),
        )

    def get_queryset(self):
        queryset = self._queryset_with_assignments()
        # These actions are already guarded by IsDispatcher. Resolving their
        # target from the full set avoids applying volunteer assignment filters
        # while DRF is still authenticating the request.
        if getattr(self, 'action', None) in {
            'update', 'partial_update', 'destroy', 'dispatch_alert', 'remind_pending',
        }:
            if self.action in {'update', 'partial_update', 'dispatch_alert', 'remind_pending'}:
                queryset = queryset.select_for_update()
            return queryset
        if is_dispatcher(self.request.user):
            return queryset
        return queryset.filter(
            assignments__user=self.request.user,
            assignments__status__in=[
                AlertAssignment.Status.PENDING,
                AlertAssignment.Status.ACCEPTED,
                AlertAssignment.Status.ARRIVED,
            ],
        ).distinct()

    def get_permissions(self):
        if self.action in {
            'create', 'update', 'partial_update', 'destroy', 'dispatch_alert', 'remind_pending', 'map', 'geocode',
        }:
            return [IsDispatcher()]
        return [IsAuthenticated()]

    @action(detail=False, methods=['get'], url_path='geocode')
    def geocode(self, request):
        class GeocodeQuery(serializers.Serializer):
            query = serializers.CharField(required=False, allow_blank=False, max_length=300)
            session_token = serializers.UUIDField(required=False)
            mapbox_id = serializers.CharField(required=False, allow_blank=False, max_length=500)
            latitude = serializers.FloatField(required=False, min_value=-90, max_value=90)
            longitude = serializers.FloatField(required=False, min_value=-180, max_value=180)

            def validate(self, attrs):
                has_query = 'query' in attrs
                has_retrieve = 'mapbox_id' in attrs
                has_coordinates = 'latitude' in attrs or 'longitude' in attrs
                if sum((has_query, has_retrieve, has_coordinates)) != 1 or has_coordinates and {'latitude', 'longitude'} - attrs.keys():
                    raise serializers.ValidationError('Provide an address query, a selected address, or both latitude and longitude.')
                if has_retrieve and 'session_token' not in attrs:
                    raise serializers.ValidationError({'session_token': 'An autocomplete session is required.'})
                return attrs

        query = GeocodeQuery(data=request.query_params)
        query.is_valid(raise_exception=True)
        try:
            if 'query' in query.validated_data:
                return Response({'results': search_address(query.validated_data['query'], str(query.validated_data['session_token']) if 'session_token' in query.validated_data else None)})
            if 'mapbox_id' in query.validated_data:
                return Response({'result': retrieve_address(query.validated_data['mapbox_id'], str(query.validated_data['session_token']))})
            result = reverse_address(query.validated_data['latitude'], query.validated_data['longitude'])
            return Response({'result': result})
        except GeocodingError as error:
            return Response({'detail': str(error)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)

    @action(detail=False, methods=['get'], url_path='map')
    def map(self, request):
        """Return incidents for the dispatcher map; the client chooses visible statuses."""
        alerts = self.get_queryset().order_by('-updated_at', '-pk')
        return Response(self.get_serializer(alerts, many=True).data)

    @action(detail=True, methods=['get'], url_path='dispatch-candidates')
    def dispatch_candidates(self, request, pk=None):
        class CandidateQuery(serializers.Serializer):
            search = serializers.CharField(required=False, allow_blank=True, max_length=150, default='')
            available_only = serializers.BooleanField(required=False, default=False)
            radius_km = serializers.FloatField(required=False, min_value=0, max_value=40075)
            location_max_age_seconds = serializers.IntegerField(required=False, min_value=0, max_value=604800)
            page = serializers.IntegerField(required=False, min_value=1, default=1)
            page_size = serializers.IntegerField(required=False, min_value=1, max_value=100, default=25)

        if not is_dispatcher(request.user):
            raise PermissionDenied('Only dispatchers can view dispatch candidates.')
        query = CandidateQuery(data=request.query_params)
        query.is_valid(raise_exception=True)
        params = query.validated_data
        alert = self.get_object()

        latitude_delta = Radians(F('latitude') - Value(alert.latitude))
        longitude_delta = Radians(F('longitude') - Value(alert.longitude))
        haversine = (
            Power(Sin(latitude_delta / Value(2.0)), Value(2.0))
            + Cos(Radians(Value(alert.latitude))) * Cos(Radians(F('latitude')))
            * Power(Sin(longitude_delta / Value(2.0)), Value(2.0))
        )
        distance_km = ExpressionWrapper(
            Value(12742.0) * ASin(Sqrt(haversine)), output_field=FloatField(),
        )
        candidates = UserProfile.objects.select_related('user').filter(
            role=UserProfile.Role.USER,
            user__is_active=True,
            latitude__isnull=False,
            longitude__isnull=False,
        ).annotate(distance_km=distance_km)
        search = params['search']
        if search:
            candidates = candidates.filter(
                Q(display_name__icontains=search)
                | Q(user__username__icontains=search)
                | Q(user__email__icontains=search)
            )
        if params['available_only']:
            candidates = candidates.filter(is_available=True)
        if 'radius_km' in params:
            candidates = candidates.filter(distance_km__lte=params['radius_km'])
        if 'location_max_age_seconds' in params:
            candidates = candidates.filter(
                location_updated_at__gte=timezone.now() - timedelta(seconds=params['location_max_age_seconds'])
            )
        candidates = candidates.order_by('distance_km', 'user_id')

        count = candidates.count()
        page = params['page']
        page_size = params['page_size']
        offset = (page - 1) * page_size
        return Response({
            'count': count,
            'page': page,
            'page_size': page_size,
            'results': DispatchCandidateSerializer(candidates[offset:offset + page_size], many=True).data,
        })

    @transaction.atomic
    def update(self, request, *args, **kwargs):
        return super().update(request, *args, **kwargs)

    def perform_update(self, serializer):
        previous_status = serializer.instance.status
        alert = serializer.save()
        if alert.status != previous_status and alert.status in {Alert.Status.RESOLVED, Alert.Status.CANCELLED}:
            transaction.on_commit(
                lambda: send_alert_closed_notification(alert_id=alert.pk, status=alert.status),
                robust=True,
            )

    @staticmethod
    def _sync_alert_status(alert):
        assignment_statuses = set(alert.assignments.values_list('status', flat=True))
        if AlertAssignment.Status.ARRIVED in assignment_statuses:
            next_status = Alert.Status.IN_PROGRESS
        elif AlertAssignment.Status.ACCEPTED in assignment_statuses:
            next_status = Alert.Status.ACCEPTED
        elif assignment_statuses and assignment_statuses == {AlertAssignment.Status.DECLINED}:
            next_status = Alert.Status.OPEN
        elif assignment_statuses:
            next_status = Alert.Status.DISPATCHED
        else:
            next_status = Alert.Status.OPEN

        if alert.status != next_status:
            alert.status = next_status
            alert.save(update_fields=['status', 'updated_at'])

    @extend_schema(
        request={
            'application/json': {
                'type': 'object',
                'required': ['user_ids'],
                'properties': {
                    'user_ids': {'type': 'array', 'items': {'type': 'integer'}, 'minItems': 1},
                },
            },
        },
        responses=AlertSerializer,
        description='Dispatch an alert to one or more volunteers. Re-dispatching resets a declined assignment to pending.',
    )
    @action(detail=True, methods=['post'], url_path='dispatch', url_name='dispatch')
    @transaction.atomic
    def dispatch_alert(self, request, pk=None):
        if not isinstance(request.data, Mapping):
            raise ValidationError({'detail': 'Provide a JSON object.'})
        user_ids = request.data.get('user_ids')
        if not isinstance(user_ids, list) or not user_ids:
            raise ValidationError({'user_ids': 'Provide a non-empty list of volunteer user IDs.'})
        if any(type(user_id) is not int or not 1 <= user_id <= 9223372036854775807 for user_id in user_ids):
            raise ValidationError({'user_ids': 'Every user ID must be a positive integer.'})
        normalized_ids = set(user_ids)

        raw_key = request.headers.get('Idempotency-Key')
        key = None
        payload_hash = None
        if raw_key is not None:
            try:
                key = uuid.UUID(raw_key)
            except (TypeError, ValueError, AttributeError):
                raise ValidationError({'detail': 'Idempotency-Key must be a UUID.'})
            payload = json.dumps({'alert_id': str(pk), 'user_ids': sorted(normalized_ids)}, separators=(',', ':'))
            payload_hash = hashlib.sha256(payload.encode('utf-8')).hexdigest()
            User.objects.select_for_update().get(pk=request.user.pk)
            existing = AlertDispatchRequest.objects.select_related('alert').filter(user=request.user, key=key).first()
            if existing:
                if existing.payload_hash != payload_hash:
                    return Response({'detail': 'This request key was already used for a different dispatch.'}, status=status.HTTP_409_CONFLICT)
                if existing.alert is None:
                    return Response({'detail': 'The incident for this request no longer exists.'}, status=status.HTTP_410_GONE)
                data = self.get_serializer(existing.alert).data
                data['idempotent_replay'] = True
                return Response(data)

        alert = self.get_object()
        if alert.status in {Alert.Status.RESOLVED, Alert.Status.CANCELLED}:
            raise ValidationError({'status': 'Resolved or cancelled alerts cannot be dispatched.'})

        volunteers = list(
            User.objects.filter(
                id__in=normalized_ids,
                userprofile__role=UserProfile.Role.USER,
                is_active=True,
            ),
        )
        found_ids = {volunteer.id for volunteer in volunteers}
        if found_ids != normalized_ids:
            raise ValidationError({'user_ids': 'Every assignee must be an existing volunteer.'})

        notify_ids = []
        for volunteer in volunteers:
            assignment, created = AlertAssignment.objects.get_or_create(
                alert=alert,
                user=volunteer,
                defaults={'dispatched_by': request.user},
            )
            if not created and assignment.status == AlertAssignment.Status.DECLINED:
                assignment.status = AlertAssignment.Status.PENDING
                assignment.dispatched_by = request.user
                assignment.responded_at = None
                assignment.save(update_fields=['status', 'dispatched_by', 'responded_at', 'updated_at'])
                notify_ids.append(volunteer.pk)
            elif created:
                notify_ids.append(volunteer.pk)

        self._sync_alert_status(alert)
        if key is not None:
            AlertDispatchRequest.objects.create(user=request.user, key=key, payload_hash=payload_hash, alert=alert)
        transaction.on_commit(
            lambda: send_alert_assignment_notification(alert=alert, user_ids=notify_ids),
            robust=True,
        )
        alert.refresh_from_db()
        if hasattr(alert, '_prefetched_assignments'):
            del alert._prefetched_assignments
        return Response(self.get_serializer(alert).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='remind-pending')
    @transaction.atomic
    def remind_pending(self, request, pk=None):
        alert = self.get_object()
        if alert.status in {Alert.Status.RESOLVED, Alert.Status.CANCELLED}:
            raise ValidationError({'status': 'Resolved or cancelled alerts cannot be notified.'})
        user_ids = list(alert.assignments.filter(status=AlertAssignment.Status.PENDING).values_list('user_id', flat=True))
        if not user_ids:
            raise ValidationError({'detail': 'There are no pending assignments to notify.'})
        transaction.on_commit(
            lambda: send_alert_assignment_notification(alert=alert, user_ids=user_ids),
            robust=True,
        )
        return Response({'pending_count': len(user_ids)})

    @extend_schema(
        request={
            'application/json': {
                'type': 'object',
                'required': ['response'],
                'properties': {
                    'response': {'type': 'string', 'enum': ['accept', 'decline', 'arrive']},
                },
            },
        },
        responses=AlertSerializer,
        description='Volunteer response for their own assignment. `arrive` requires a previous acceptance.',
    )
    @action(detail=True, methods=['post'])
    @transaction.atomic
    def respond(self, request, pk=None):
        alert = get_object_or_404(Alert.objects.select_for_update(), pk=pk)
        if not isinstance(request.data, Mapping):
            raise ValidationError({'detail': 'Provide a JSON object.'})
        response_value = request.data.get('response')
        assignment = AlertAssignment.objects.filter(alert=alert, user=request.user).first()
        if assignment is None:
            raise PermissionDenied('You are not assigned to this alert.')
        if alert.status in {Alert.Status.RESOLVED, Alert.Status.CANCELLED}:
            raise ValidationError({'status': 'Resolved or cancelled alerts cannot be updated.'})

        if not isinstance(response_value, str):
            raise ValidationError({'response': 'Use accept, decline, or arrive.'})
        target_status = {
            'accept': AlertAssignment.Status.ACCEPTED,
            'decline': AlertAssignment.Status.DECLINED,
            'arrive': AlertAssignment.Status.ARRIVED,
        }.get(response_value)
        if target_status is None:
            raise ValidationError({'response': 'Use accept, decline, or arrive.'})
        allowed = {
            AlertAssignment.Status.PENDING: {AlertAssignment.Status.ACCEPTED, AlertAssignment.Status.DECLINED},
            AlertAssignment.Status.ACCEPTED: {AlertAssignment.Status.ACCEPTED, AlertAssignment.Status.DECLINED, AlertAssignment.Status.ARRIVED},
            AlertAssignment.Status.ARRIVED: {AlertAssignment.Status.ARRIVED},
            AlertAssignment.Status.DECLINED: {AlertAssignment.Status.DECLINED},
        }
        if target_status not in allowed[assignment.status]:
            raise ValidationError({'response': 'This response is not valid for the current assignment status.'})

        assignment.status = target_status
        assignment.responded_at = timezone.now()
        assignment.save(update_fields=['status', 'responded_at', 'updated_at'])
        self._sync_alert_status(alert)
        alert.refresh_from_db()
        return Response(self.get_serializer(alert).data)

    @action(detail=False, methods=['get'])
    def nearby(self, request):
        lat = request.query_params.get('lat')
        lon = request.query_params.get('lon')
        radius = request.query_params.get('radius')

        if not all([lat, lon, radius]):
            return Response(
                {"error": "lat, lon, and radius query parameters are required"},
                status=400
            )

        try:
            lat = float(lat)
            lon = float(lon)
            radius = int(radius)
        except ValueError:
            return Response(
                {"error": "lat and lon must be floats, radius must be an integer"},
                status=400
            )

        if not math.isfinite(lat) or not math.isfinite(lon) or not (-90 <= lat <= 90) or not (-180 <= lon <= 180):
            return Response({'error': 'Latitude or longitude out of range.'}, status=400)
        if not 0 <= radius <= 40075017:
            return Response({'error': 'Radius must be between 0 and 40075017 meters.'}, status=400)

        user_location = Point(lon, lat, srid=4326)
        alerts = self._queryset_with_assignments().filter(
            status__in=[Alert.Status.OPEN, Alert.Status.DISPATCHED, Alert.Status.ACCEPTED, Alert.Status.IN_PROGRESS],
            location__distance_lte=(user_location, D(m=radius)),
        )
        if not is_dispatcher(request.user):
            declined = AlertAssignment.objects.filter(
                alert_id=OuterRef('pk'), user=request.user,
                status=AlertAssignment.Status.DECLINED,
            )
            alerts = alerts.filter(
                Q(status=Alert.Status.OPEN)
                | Q(assignments__user=request.user),
            ).filter(~Exists(declined)).distinct()

        return Response(self.get_serializer(alerts, many=True).data)
