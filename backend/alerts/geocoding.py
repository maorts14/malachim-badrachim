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
from concurrent.futures import ThreadPoolExecutor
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
            'label': _mapbox_address_label(feature['properties']),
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


def _mapbox_address_label(properties: dict[str, object]) -> str:
    """Return the complete address for saved and reverse-geocoded locations."""
    context = properties.get('context', {})
    city = context.get('place', {}).get('name') or context.get('locality', {}).get('name')
    label = properties.get('full_address') or properties.get('place_formatted') or properties['name']
    if city and city not in label:
        return f'{label}, {city}'
    return label


def _mapbox_local_label(properties: dict[str, object]) -> str:
    """Use Mapbox's local name when present, otherwise retain the result name."""
    return properties.get('name_local', {}).get('he') or properties['name']


def _mapbox_city_label(properties: dict[str, object]) -> str:
    """Return a Hebrew and English city label without repeating the selected address."""
    context = properties['context']
    city = context.get('place') or context.get('locality')
    city_identifier = (city.get('id') or city['mapbox_id']) if city else properties['mapbox_id']
    key = _cache_key('mapbox-city', city_identifier)
    cached = cache.get(key)
    if cached is not None:
        return cached

    if city is None:
        try:
            fallback_results = _request('search', {
                'format': 'jsonv2', 'q': f'{properties["name"]}, Israel', 'limit': '5', 'addressdetails': '1',
            })
            fallback_address = fallback_results[0]['address']
            hebrew_city = fallback_address.get('city') or fallback_address.get('town') or fallback_address.get('village')
            english_response = _mapbox_request('forward', {
                'q': hebrew_city, 'autocomplete': 'true', 'limit': '1', 'country': 'il',
                'language': 'en', 'types': 'place,locality',
            })
            english_city = english_response['features'][0]['properties']['context']['place']['name']
            label = f'{hebrew_city}, {english_city}'
        except (GeocodingError, IndexError, KeyError):
            label = ''
        cache.set(key, label, timeout=60 * 60 * 24)
        return label

    try:
        response = _mapbox_request('forward', {
            'q': city['name'], 'autocomplete': 'true', 'limit': '1', 'country': 'il',
            'language': 'he,en', 'types': 'place,locality',
        })
        localized_city = response['features'][0]['properties']['context']['place']['translations']['he']['name']
    except (GeocodingError, IndexError, KeyError):
        localized_city = None

    if localized_city == city['name']:
        try:
            fallback_results = _request('search', {
                'format': 'jsonv2', 'q': f'{city["name"]}, Israel', 'limit': '1', 'addressdetails': '1',
            })
            localized_city = fallback_results[0]['name']
        except (GeocodingError, IndexError, KeyError):
            pass

    label = f'{localized_city}, {city["name"]}' if localized_city else city['name']
    cache.set(key, label, timeout=60 * 60 * 24)
    return label


def _mapbox_suggest(query: str, session_token: str | None) -> list[dict[str, object]]:
    if session_token is None:
        return _mapbox_forward(query)
    response = _mapbox_searchbox_request('suggest', {
        'q': query, 'session_token': session_token, 'limit': '5', 'country': 'il',
    })
    suggestions = response['suggestions']
    if not suggestions:
        return []
    with ThreadPoolExecutor(max_workers=len(suggestions)) as executor:
        city_labels = list(executor.map(_mapbox_city_label, suggestions))
    return [
        {
            'id': suggestion['mapbox_id'],
            'label': city_label,
            'local_label': _mapbox_local_label(suggestion),
        }
        for suggestion, city_label in zip(suggestions, city_labels)
        if city_label
    ]


def _mapbox_forward(query: str) -> list[dict[str, object]]:
    """Compatibility path for a dispatcher panel already open during deploy."""
    response = _mapbox_searchbox_request('forward', {
        'q': query, 'limit': '5', 'country': 'il',
    })
    results = []
    for feature in response['features']:
        city_label = _mapbox_city_label(feature['properties'])
        if city_label:
            results.append({
                'label': city_label,
                'local_label': _mapbox_local_label(feature['properties']),
                'latitude': feature['geometry']['coordinates'][1],
                'longitude': feature['geometry']['coordinates'][0],
            })
    return results


def retrieve_address(mapbox_id: str, session_token: str) -> dict[str, object]:
    response = _mapbox_searchbox_request(f'retrieve/{mapbox_id}', {'session_token': session_token})
    feature = response['features'][0]
    properties = feature['properties']
    return {
        'label': _mapbox_city_label(properties),
        'local_label': _mapbox_local_label(properties),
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
        'label': _mapbox_address_label(properties),
        'distance_metres': round(distance_metres),
    }
