from django.conf import settings
import math

from django.contrib.auth import authenticate
from django.contrib.auth.models import User
from django.contrib.gis.geos import Point
from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from .models import (
    Alert,
    AlertAssignment,
    DeviceRegistration,
    UserProfile,
    Group,
    Message,
    Notification,
)
from .permissions import is_dispatcher


class DeviceRegistrationSerializer(serializers.Serializer):
    push_token = serializers.CharField()
    device_id = serializers.CharField(max_length=256)
    platform = serializers.ChoiceField(choices=DeviceRegistration.Platform.values)
    device_model = serializers.CharField(max_length=128, required=False, allow_blank=True, default='')


class GroupEditPreconditionSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=100)
    members = serializers.ListField(child=serializers.IntegerField(min_value=1, max_value=9223372036854775807))


class GroupMemberRequestSerializer(serializers.Serializer):
    user_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class MessageFilterSerializer(serializers.Serializer):
    alert = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    group = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)


class UserInfoSerializer(serializers.ModelSerializer):
    name = serializers.CharField(source='get_full_name', read_only=True)
    role = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ['id', 'username', 'email', 'name', 'role', 'is_staff']

    def get_role(self, user):
        profile = getattr(user, 'userprofile', None)
        return profile.role if profile else None


class RegisterSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=User._meta.get_field('username').max_length)
    password = serializers.CharField(write_only=True, min_length=8)
    full_name = serializers.CharField(max_length=301, required=False, allow_blank=True, default='')
    invite_code = serializers.CharField(required=False, allow_blank=True, default='', write_only=True)

    def validate_email(self, value):
        email = value.strip().lower()
        if len(email) > User._meta.get_field('username').max_length:
            raise serializers.ValidationError('The email is too long for an account username.')
        if User.objects.filter(username__iexact=email).exists() or User.objects.filter(email__iexact=email).exists():
            raise serializers.ValidationError('An account with this email already exists.')
        return email

    def validate_invite_code(self, value):
        if settings.REGISTRATION_INVITE_CODE and value != settings.REGISTRATION_INVITE_CODE:
            raise serializers.ValidationError('Invalid invite code.')
        return value

    def validate_full_name(self, value):
        parts = value.split()
        if parts and (len(parts[0]) > 150 or len(' '.join(parts[1:])) > 150):
            raise serializers.ValidationError('The first and last names must each be at most 150 characters.')
        return value

    def create(self, validated_data):
        full_name = validated_data.pop('full_name')
        validated_data.pop('invite_code')
        parts = full_name.split()
        return User.objects.create_user(
            username=validated_data['email'], email=validated_data['email'], password=validated_data['password'],
            first_name=parts[0] if parts else '', last_name=' '.join(parts[1:]),
        )


class SessionLoginSerializer(serializers.Serializer):
    username = serializers.CharField(help_text='Email address or username')
    password = serializers.CharField(write_only=True)

    def validate(self, attrs):
        identifier = attrs['username'].strip()
        user = User.objects.filter(username__iexact=identifier).first() or User.objects.filter(email__iexact=identifier).first()
        if user is None:
            raise serializers.ValidationError('Invalid credentials.')
        authenticated = authenticate(username=user.username, password=attrs['password'])
        if authenticated is None or not authenticated.is_active:
            raise serializers.ValidationError('Invalid credentials.')
        if not authenticated.is_staff or not is_dispatcher(authenticated):
            raise serializers.ValidationError('This account cannot access the dispatcher panel.')
        attrs['user'] = authenticated
        return attrs


class CoordinateField(serializers.FloatField):
    def to_internal_value(self, data):
        if isinstance(data, bool):
            self.fail('invalid')
        value = super().to_internal_value(data)
        if not math.isfinite(value):
            self.fail('invalid')
        return value


class UserProfileSerializer(serializers.ModelSerializer):
    # `id` identifies the profile row.  Dispatch endpoints intentionally accept
    # Django account IDs, so clients need this explicit field rather than
    # assuming those two primary keys happen to match.
    user_id = serializers.IntegerField(source='user.id', read_only=True)
    username = serializers.CharField(source='user.username', read_only=True)
    email = serializers.EmailField(source='user.email', read_only=True)
    is_active = serializers.BooleanField(source='user.is_active', read_only=True)
    latitude = CoordinateField(min_value=-90, max_value=90, allow_null=True, required=False)
    longitude = CoordinateField(min_value=-180, max_value=180, allow_null=True, required=False)

    class Meta:
        model = UserProfile
        fields = [
            'id',
            'user_id',
            'username',
            'email',
            'is_active',
            'display_name',
            'phone',
            'role',
            'latitude',
            'longitude',
            'location_updated_at',
            'is_available',
            'availability_revision',
        ]
        read_only_fields = ['id', 'location_updated_at', 'availability_revision']

    def update(self, instance, validated_data):
        # A GPS fix can be saved after this profile was read. Updating only
        # the requested fields avoids writing the older coordinates back.
        if any(
            field in validated_data and validated_data[field] != getattr(instance, field)
            for field in ('latitude', 'longitude')
        ):
            # Manager edits have no capture time, so the previous GPS fix's
            # timestamp must not make manually changed coordinates look fresh.
            validated_data['location_updated_at'] = None
        for field, value in validated_data.items():
            setattr(instance, field, value)
        if validated_data:
            instance.save(update_fields=validated_data.keys())
        return instance


class DispatchCandidateSerializer(UserProfileSerializer):
    distance_km = serializers.FloatField(read_only=True)

    class Meta(UserProfileSerializer.Meta):
        fields = [*UserProfileSerializer.Meta.fields, 'distance_km']


class GroupSerializer(serializers.ModelSerializer):
    members = serializers.PrimaryKeyRelatedField(many=True, queryset=User.objects.all())

    class Meta:
        model = Group
        fields = ['id', 'name', 'members']


class MessageSerializer(serializers.ModelSerializer):
    sender = serializers.SerializerMethodField()
    client_message_id = serializers.UUIDField(required=False, write_only=True)
    alert = serializers.PrimaryKeyRelatedField(
        queryset=Alert.objects.all(), required=False, allow_null=True,
    )
    group = serializers.PrimaryKeyRelatedField(
        queryset=Group.objects.all(), required=False, allow_null=True,
    )

    class Meta:
        model = Message
        fields = [
            'id',
            'sender',
            'client_message_id',
            'alert',
            'group',
            'title',
            'text',
            'latitude',
            'longitude',
            'timestamp',
        ]
        read_only_fields = ['id', 'timestamp', 'sender']

    @extend_schema_field({
        'type': 'object',
        'properties': {
            'id': {'type': 'integer'},
            'username': {'type': 'string'},
            'email': {'type': 'string', 'format': 'email'},
            'role': {'type': 'string', 'nullable': True},
        },
    })
    def get_sender(self, obj):
        profile = getattr(obj.sender, "userprofile", None)
        return {
            "id": obj.sender.id,
            "username": obj.sender.username,
            "email": obj.sender.email,
            "role": profile.role if profile else None,
        }

class NotificationSerializer(serializers.ModelSerializer):
    class Meta:
        model = Notification
        fields = ['id', 'user', 'token']
        read_only_fields = ['id', 'user']


class CoordinateField(serializers.FloatField):
    def to_internal_value(self, data):
        if isinstance(data, bool):
            self.fail('invalid')
        return super().to_internal_value(data)


class AlertSerializer(serializers.ModelSerializer):
    latitude = CoordinateField()
    longitude = CoordinateField()
    assignments = serializers.SerializerMethodField(read_only=True)
    my_assignment_status = serializers.SerializerMethodField(read_only=True)

    class Meta:
        model = Alert
        fields = [
            "id",
            "title",
            "description",
            "address",
            "latitude",
            "longitude",
            "status",
            "priority",
            "created_at",
            "updated_at",
            "assignments",
            "my_assignment_status",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    @extend_schema_field({
        'type': 'array',
        'items': {
            'type': 'object',
            'properties': {
                'user_id': {'type': 'integer'},
                'username': {'type': 'string'},
                'status': {'type': 'string'},
                'dispatched_at': {'type': 'string', 'format': 'date-time'},
                'responded_at': {'type': 'string', 'format': 'date-time', 'nullable': True},
            },
        },
    })
    def get_assignments(self, obj):
        assignments = getattr(obj, '_prefetched_assignments', None)
        if assignments is None:
            assignments = list(obj.assignments.select_related('user').all())
            obj._prefetched_assignments = assignments
        return [
            {
                'user_id': assignment.user_id,
                'username': assignment.user.username,
                'status': assignment.status,
                'dispatched_at': assignment.dispatched_at,
                'responded_at': assignment.responded_at,
            }
            for assignment in assignments
        ]

    @extend_schema_field(serializers.ChoiceField(choices=AlertAssignment.Status.choices, allow_null=True))
    def get_my_assignment_status(self, obj):
        request = self.context.get('request')
        if request is None or not request.user.is_authenticated:
            return None
        assignments = getattr(obj, '_prefetched_assignments', None)
        if assignments is None:
            assignments = obj.assignments.all()
        return next((assignment.status for assignment in assignments if assignment.user_id == request.user.pk), None)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["latitude"] = instance.latitude
        data["longitude"] = instance.longitude
        return data

    def validate_latitude(self, value):
        if not (-90 <= value <= 90):
            raise serializers.ValidationError("Latitude must be between -90 and 90.")
        return value

    def validate_longitude(self, value):
        if not (-180 <= value <= 180):
            raise serializers.ValidationError("Longitude must be between -180 and 180.")
        return value

    def validate(self, attrs):
        status = attrs.get('status')
        if status is None:
            return attrs
        if self.instance is None:
            if status != Alert.Status.OPEN:
                raise serializers.ValidationError({'status': 'A new incident must be open.'})
            return attrs
        if status == self.instance.status:
            return attrs
        if self.instance.status in {Alert.Status.RESOLVED, Alert.Status.CANCELLED}:
            raise serializers.ValidationError({'status': 'A closed incident cannot be reopened or changed to another final status.'})
        if status not in {Alert.Status.RESOLVED, Alert.Status.CANCELLED}:
            raise serializers.ValidationError({'status': 'Active incident status is determined by assignments and responses.'})
        return attrs

    def create(self, validated_data):
        latitude = validated_data.pop("latitude")
        longitude = validated_data.pop("longitude")
        validated_data["location"] = Point(longitude, latitude, srid=4326)
        return super().create(validated_data)

    def update(self, instance, validated_data):
        latitude = validated_data.pop("latitude", None)
        longitude = validated_data.pop("longitude", None)

        if latitude is not None and longitude is not None:
            instance.location = Point(longitude, latitude, srid=4326)
        elif latitude is not None or longitude is not None:
            raise serializers.ValidationError(
                "Both latitude and longitude must be provided together."
            )

        return super().update(instance, validated_data)
