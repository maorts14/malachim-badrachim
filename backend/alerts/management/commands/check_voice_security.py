"""Verify the LiveKit setting required for retiring voice rooms."""

import asyncio
from datetime import timedelta
from urllib.parse import urlsplit, urlunsplit
from uuid import uuid4

import aiohttp
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from livekit import api
from livekit.api.twirp_client import TwirpError


def _http_url(url):
    parsed = urlsplit(url)
    schemes = {'ws': 'http', 'wss': 'https', 'http': 'http', 'https': 'https'}
    if parsed.scheme not in schemes or not parsed.netloc or parsed.query or parsed.fragment:
        raise CommandError('LiveKit URL must be an HTTP(S) or WS(S) URL without a query or fragment.')
    return urlunsplit((schemes[parsed.scheme], parsed.netloc, parsed.path.rstrip('/'), '', ''))


async def _check(api_url, signal_url, api_key, api_secret):
    room = f'voice-security-check-{uuid4().hex}'
    unknown_room = f'voice-security-check-{uuid4().hex}'
    timeout = aiohttp.ClientTimeout(total=5)
    client = api.LiveKitAPI(api_url, api_key, api_secret, timeout=timeout, failover=False)
    created = False
    checked_unknown = False
    try:
        await client.room.create_room(api.CreateRoomRequest(name=room, empty_timeout=30))
        created = True
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async def validate(name):
                token = (api.AccessToken(api_key, api_secret)
                         .with_identity('voice-security-check')
                         .with_ttl(timedelta(minutes=1))
                         .with_grants(api.VideoGrants(room_join=True, room=name))
                         .to_jwt())
                async with session.get(f'{signal_url}/rtc/validate', headers={'Authorization': f'Bearer {token}'}, allow_redirects=False) as response:
                    return response.status, await response.text()

            status, _ = await validate(room)
            if status != 200:
                raise CommandError('The signal endpoint did not accept a valid token for the test room; check connectivity and credentials.')
            checked_unknown = True
            status, body = await validate(unknown_room)
            if status != 404 or 'requested room does not exist' not in body:
                raise CommandError('The signal endpoint did not reject an unknown room as expected. Disable room.auto_create and check the signal endpoint.')
    finally:
        try:
            try:
                if checked_unknown:
                    try:
                        await client.room.delete_room(api.DeleteRoomRequest(room=unknown_room))
                    except TwirpError as error:
                        if error.code != 'not_found':
                            raise
            finally:
                if created:
                    await client.room.delete_room(api.DeleteRoomRequest(room=room))
        finally:
            await client.aclose()


class Command(BaseCommand):
    help = 'Check that LiveKit accepts an explicitly created room and rejects an unknown room.'

    def add_arguments(self, parser):
        parser.add_argument('--api-url', help='Override the backend-reachable LiveKit API URL.')
        parser.add_argument('--signal-url', help='Also test the client-facing LiveKit signal URL, if reachable from here.')

    def handle(self, *args, **options):
        if not all((settings.LIVEKIT_INTERNAL_URL, settings.LIVEKIT_API_KEY, settings.LIVEKIT_API_SECRET)):
            raise CommandError('LiveKit internal URL and API credentials must be configured.')
        api_url = _http_url(options['api_url'] or settings.LIVEKIT_INTERNAL_URL)
        signal_url = _http_url(options['signal_url'] or api_url)
        try:
            asyncio.run(_check(api_url, signal_url, settings.LIVEKIT_API_KEY, settings.LIVEKIT_API_SECRET))
        except CommandError:
            raise
        except Exception as error:
            raise CommandError(f'LiveKit check failed ({type(error).__name__}); check connectivity and credentials.') from error
        self.stdout.write(self.style.SUCCESS('LiveKit accepted the test room and rejected an unknown room.'))
