import logging

import aiohttp
from asgiref.sync import async_to_sync
from django.conf import settings
from django.contrib.auth.models import User
from livekit import api
from livekit.api.twirp_client import TwirpError
from rest_framework.exceptions import APIException

from .models import Group, UserProfile

logger = logging.getLogger(__name__)


class VoiceRoomUnavailable(APIException):
    status_code = 503
    default_detail = 'Cannot close the current voice room. The requested change was not saved; retry when voice service is available.'


class VoiceRoomCreationUnavailable(APIException):
    status_code = 503
    default_detail = 'Cannot prepare the voice room. Retry when voice service is available.'


async def _create_room(room_name):
    client = api.LiveKitAPI(
        settings.LIVEKIT_INTERNAL_URL,
        settings.LIVEKIT_API_KEY,
        settings.LIVEKIT_API_SECRET,
        timeout=aiohttp.ClientTimeout(total=5),
        failover=False,
    )
    try:
        await client.room.create_room(api.CreateRoomRequest(name=room_name))
    finally:
        await client.aclose()


def prepare_voice_room(group):
    if not all((settings.LIVEKIT_INTERNAL_URL, settings.LIVEKIT_API_KEY, settings.LIVEKIT_API_SECRET)):
        raise VoiceRoomCreationUnavailable()
    try:
        async_to_sync(_create_room)(group.voice_room_name)
    except Exception:
        logger.exception('Unable to prepare voice room for group %s', group.pk)
        raise VoiceRoomCreationUnavailable() from None


async def _delete_room(room_name):
    client = api.LiveKitAPI(
        settings.LIVEKIT_INTERNAL_URL,
        settings.LIVEKIT_API_KEY,
        settings.LIVEKIT_API_SECRET,
        timeout=aiohttp.ClientTimeout(total=5),
        failover=False,
    )
    try:
        await client.room.delete_room(api.DeleteRoomRequest(room=room_name))
    except TwirpError as error:
        if error.code != 'not_found':
            raise
    finally:
        await client.aclose()


def retire_voice_room(group):
    if not all((settings.LIVEKIT_INTERNAL_URL, settings.LIVEKIT_API_KEY, settings.LIVEKIT_API_SECRET)):
        raise VoiceRoomUnavailable()
    try:
        async_to_sync(_delete_room)(group.voice_room_name)
    except Exception:
        logger.exception('Unable to retire voice room for group %s', group.pk)
        raise VoiceRoomUnavailable() from None


async def _disconnect_participants(room_name, user_ids):
    client = api.LiveKitAPI(
        settings.LIVEKIT_INTERNAL_URL, settings.LIVEKIT_API_KEY,
        settings.LIVEKIT_API_SECRET, timeout=aiohttp.ClientTimeout(total=5),
        failover=False,
    )
    try:
        for user_id in user_ids:
            try:
                await client.room.remove_participant(api.RoomParticipantIdentity(
                    room=room_name, identity=f'user-{user_id}',
                ))
            except TwirpError as error:
                if error.code != 'not_found':
                    logger.warning('Unable to disconnect participant %s from voice room', user_id)
            except Exception:
                logger.exception('Unable to disconnect participant %s from voice room', user_id)
    finally:
        await client.aclose()


def disconnect_removed_members(group_id, room_name, user_ids):
    """Best effort after membership commits; cached LiveKit tokens may rejoin."""
    if not all((settings.LIVEKIT_INTERNAL_URL, settings.LIVEKIT_API_KEY, settings.LIVEKIT_API_SECRET)):
        return
    try:
        group = Group.objects.filter(pk=group_id).first()
        if group is None or group.voice_room_name != room_name:
            return
        privileged = [UserProfile.Role.MANAGER, UserProfile.Role.EMERGENCY_DISPATCHER]
        still_removed = list(User.objects.filter(pk__in=user_ids)
                             .exclude(user_groups=group)
                             .exclude(userprofile__role__in=privileged)
                             .values_list('pk', flat=True))
        if not still_removed:
            return
        async_to_sync(_disconnect_participants)(room_name, still_removed)
    except Exception:
        logger.exception('Unable to disconnect removed members from voice group %s', group_id)


def retire_account_voice_rooms(user_ids, profiles):
    """Retire rooms for locked accounts before deactivation or deletion."""
    privileged = {UserProfile.Role.MANAGER, UserProfile.Role.EMERGENCY_DISPATCHER}
    groups = Group.objects.all()
    if not any(profile.role in privileged for profile in profiles):
        memberships = Group.members.through.objects.filter(user_id__in=user_ids).values('group_id')
        groups = groups.filter(pk__in=memberships)
    for group in groups.order_by('pk').select_for_update(of=('self',)):
        retire_voice_room(group)
        group.voice_room_revision += 1
        group.save(update_fields=['voice_room_revision'])
