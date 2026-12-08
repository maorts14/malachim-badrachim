from unittest.mock import patch

from django.core.cache import cache
from django.test import SimpleTestCase, override_settings

from .geocoding import _mapbox_search, _mapbox_suggest, retrieve_address, reverse_address, search_address


@override_settings(GEOCODER_PROVIDER='nominatim', GEOCODER_REVERSE_MAX_DISTANCE_METRES=200)
class GeocodingTests(SimpleTestCase):
    def setUp(self):
        cache.clear()

    @patch('alerts.geocoding._request')
    def test_search_returns_a_dispatcher_selectable_location(self, request):
        request.return_value = [
            {'display_name': 'Dizengoff Center, Tel Aviv', 'lat': '32.074', 'lon': '34.775'},
        ]

        self.assertEqual(search_address('דיזנגוף'), [
            {'label': 'Dizengoff Center, Tel Aviv', 'latitude': 32.074, 'longitude': 34.775},
        ])

    @patch('alerts.geocoding._request')
    def test_reverse_address_is_saved_only_when_the_result_is_within_200_metres(self, request):
        request.return_value = {'display_name': 'Nearby street', 'lat': '32.0854', 'lon': '34.7818'}
        nearby = reverse_address(32.0853, 34.7818)
        self.assertEqual(nearby['label'], 'Nearby street')
        self.assertLessEqual(nearby['distance_metres'], 200)

        cache.clear()
        request.return_value = {'display_name': 'Different street', 'lat': '32.0883', 'lon': '34.7818'}
        self.assertIsNone(reverse_address(32.0853, 34.7818))

    @patch('alerts.geocoding._mapbox_request')
    def test_mapbox_autocomplete_uses_the_feature_coordinates(self, request):
        request.return_value = {'features': [
            {'geometry': {'coordinates': [34.775, 32.074]}, 'properties': {'full_address': 'דיזנגוף 50, תל אביב'}},
        ]}

        self.assertEqual(_mapbox_search('דיזנגוף'), [
            {'label': 'דיזנגוף 50, תל אביב', 'latitude': 32.074, 'longitude': 34.775},
        ])

    @patch('alerts.geocoding._mapbox_searchbox_request')
    def test_mapbox_poi_suggestion_is_retrieved_before_coordinates_are_used(self, request):
        request.side_effect = [
            {'suggestions': [{'mapbox_id': 'poi.azrieli', 'name': 'Azrieli Mall'}]},
            {'features': [{'geometry': {'coordinates': [34.792, 32.074]}, 'properties': {'name': 'Azrieli Mall'}}]},
        ]

        suggestions = _mapbox_suggest('Azrieli', '71a6e17a-1680-4cbb-9b8e-418875284d5d')
        self.assertEqual(suggestions, [{'id': 'poi.azrieli', 'label': 'Azrieli Mall', 'local_label': None}])
        self.assertEqual(retrieve_address('poi.azrieli', '71a6e17a-1680-4cbb-9b8e-418875284d5d'), {
            'label': 'Azrieli Mall', 'local_label': None, 'latitude': 32.074, 'longitude': 34.792,
        })

    @patch('alerts.geocoding._mapbox_searchbox_request')
    def test_panel_without_a_search_session_receives_selectable_coordinates(self, request):
        request.return_value = {'features': [
            {'geometry': {'coordinates': [34.792, 32.074]}, 'properties': {'name': 'Azrieli Mall'}},
        ]}

        self.assertEqual(_mapbox_suggest('Azrieli', None), [
            {'label': 'Azrieli Mall', 'local_label': None, 'latitude': 32.074, 'longitude': 34.792},
        ])
