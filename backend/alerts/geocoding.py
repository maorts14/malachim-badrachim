"""Small, explicitly user-triggered address lookup client.

The public Nominatim endpoint is suitable here only because calls are made by
dispatchers pressing a button, never through autocomplete or background jobs.
The endpoint is configurable so a production deployment can switch providers
without a client release.
"""

from __future__ import annotations

import hashlib
import json
import math
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from django.conf import settings
from django.core.cache import cache


class GeocodingError(Exception):
    pass


def _request(path: str, params: dict[str, str]) -> object:
    base_url = settings.GEOCODER_URL.rstrip('/')
    if not base_url:
        raise GeocodingError('Address lookup is not configured.')
    url = f'{base_url}/{path}?{urlencode(params)}'
    request = Request(url, headers={'User-Agent': settings.GEOCODER_USER_AGENT, 'Accept-Language': 'he'})
    try:
        with urlopen(request, timeout=5) as response:
            return json.load(response)
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as error:
        raise GeocodingError('Address lookup is temporarily unavailable.') from error


def _cache_key(prefix: str, value: str) -> str:
    return f'geocode:{prefix}:{hashlib.sha256(value.encode()).hexdigest()}'


def search_address(query: str, session_token: str | None = None) -> list[dict[str, object]]:
    if settings.GEOCODER_PROVIDER == 'mapbox':
        return _mapbox_suggest(query, session_token)
    key = _cache_key('search', query)
    cached = cache.get(key)
    if cached is not None:
        return cached
    raw_results = _request('search', {'format': 'jsonv2', 'q': query, 'limit': '5', 'addressdetails': '1'})
    results = [
        {'label': item['display_name'], 'latitude': float(item['lat']), 'longitude': float(item['lon'])}
        for item in raw_results
    ]
    cache.set(key, results, timeout=60 * 60 * 24)
    return results


def _mapbox_request(path: str, params: dict[str, str]) -> dict[str, object]:
    if not settings.GEOCODER_MAPBOX_ACCESS_TOKEN:
        raise GeocodingError('Address autocomplete is not configured.')
    url = f'https://api.mapbox.com/search/geocode/v6/{path}?{urlencode({**params, "access_token": settings.GEOCODER_MAPBOX_ACCESS_TOKEN})}'
    request = Request(url)
    try:
        with urlopen(request, timeout=5) as response:
            return json.load(response)
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as error:
        raise GeocodingError('Address lookup is temporarily unavailable.') from error


def _mapbox_search(query: str) -> list[dict[str, object]]:
    response = _mapbox_request('forward', {
        'q': query, 'autocomplete': 'true', 'limit': '5', 'country': 'il',
        'language': 'he', 'types': 'address,street,place,locality,neighborhood',
    })
    return [
        {
            'label': feature['properties'].get('full_address') or feature['properties']['name'],
            'latitude': feature['geometry']['coordinates'][1],
            'longitude': feature['geometry']['coordinates'][0],
        }
        for feature in response['features']
    ]


def _mapbox_searchbox_request(path: str, params: dict[str, str]) -> dict[str, object]:
    if not settings.GEOCODER_MAPBOX_ACCESS_TOKEN:
        raise GeocodingError('Address autocomplete is not configured.')
    url = f'https://api.mapbox.com/search/searchbox/v1/{path}?{urlencode({**params, "access_token": settings.GEOCODER_MAPBOX_ACCESS_TOKEN})}'
    request = Request(url)
    try:
        with urlopen(request, timeout=5) as response:
            return json.load(response)
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as error:
        raise GeocodingError('Address lookup is temporarily unavailable.') from error


def _mapbox_suggest(query: str, session_token: str | None) -> list[dict[str, object]]:
    if session_token is None:
        return _mapbox_forward(query)
    response = _mapbox_searchbox_request('suggest', {
        'q': query, 'session_token': session_token, 'limit': '5', 'country': 'il',
    })
    return [
        {
            'id': suggestion['mapbox_id'],
            'label': suggestion.get('full_address') or suggestion['name'],
            'local_label': suggestion.get('name_local', {}).get('he'),
        }
        for suggestion in response['suggestions']
    ]


def _mapbox_forward(query: str) -> list[dict[str, object]]:
    """Compatibility path for a dispatcher panel already open during deploy."""
    response = _mapbox_searchbox_request('forward', {
        'q': query, 'limit': '5', 'country': 'il',
    })
    return [
        {
            'label': feature['properties'].get('full_address') or feature['properties']['name'],
            'local_label': feature['properties'].get('name_local', {}).get('he'),
            'latitude': feature['geometry']['coordinates'][1],
            'longitude': feature['geometry']['coordinates'][0],
        }
        for feature in response['features']
    ]


def retrieve_address(mapbox_id: str, session_token: str) -> dict[str, object]:
    response = _mapbox_searchbox_request(f'retrieve/{mapbox_id}', {'session_token': session_token})
    feature = response['features'][0]
    properties = feature['properties']
    return {
        'label': properties.get('full_address') or properties['name'],
        'local_label': properties.get('name_local', {}).get('he'),
        'latitude': feature['geometry']['coordinates'][1],
        'longitude': feature['geometry']['coordinates'][0],
    }


def _distance_metres(first_latitude: float, first_longitude: float, second_latitude: float, second_longitude: float) -> float:
    latitude_delta = math.radians(second_latitude - first_latitude)
    longitude_delta = math.radians(second_longitude - first_longitude)
    a = math.sin(latitude_delta / 2) ** 2 + math.cos(math.radians(first_latitude)) * math.cos(math.radians(second_latitude)) * math.sin(longitude_delta / 2) ** 2
    return 6_371_000 * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def reverse_address(latitude: float, longitude: float) -> dict[str, object] | None:
    if settings.GEOCODER_PROVIDER == 'mapbox':
        return _mapbox_reverse(latitude, longitude)
    key = _cache_key('reverse', f'{latitude:.6f},{longitude:.6f}')
    cached = cache.get(key)
    if cached is not None:
        return cached
    raw_result = _request('reverse', {
        'format': 'jsonv2', 'lat': str(latitude), 'lon': str(longitude),
        'zoom': '18', 'addressdetails': '1', 'layer': 'address',
    })
    if 'display_name' not in raw_result:
        cache.set(key, None, timeout=60 * 60 * 24)
        return None
    result_latitude = float(raw_result['lat'])
    result_longitude = float(raw_result['lon'])
    distance_metres = _distance_metres(latitude, longitude, result_latitude, result_longitude)
    if distance_metres > settings.GEOCODER_REVERSE_MAX_DISTANCE_METRES:
        cache.set(key, None, timeout=60 * 60 * 24)
        return None
    result = {'label': raw_result['display_name'], 'distance_metres': round(distance_metres)}
    cache.set(key, result, timeout=60 * 60 * 24)
    return result


def _mapbox_reverse(latitude: float, longitude: float) -> dict[str, object] | None:
    response = _mapbox_request('reverse', {
        'longitude': str(longitude), 'latitude': str(latitude), 'language': 'he', 'types': 'address,street',
    })
    features = response['features']
    if not features:
        return None
    feature = features[0]
    result_latitude = feature['geometry']['coordinates'][1]
    result_longitude = feature['geometry']['coordinates'][0]
    distance_metres = _distance_metres(latitude, longitude, result_latitude, result_longitude)
    if distance_metres > settings.GEOCODER_REVERSE_MAX_DISTANCE_METRES:
        return None
    properties = feature['properties']
    return {
        'label': properties.get('full_address') or properties['name'],
        'distance_metres': round(distance_metres),
    }
