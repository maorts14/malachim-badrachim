from unittest.mock import patch

from django.core.cache import cache
from django.test import SimpleTestCase, override_settings

from .geocoding import _mapbox_city_label, _mapbox_search, _mapbox_suggest, retrieve_address, reverse_address, search_address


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

    @patch('alerts.geocoding._mapbox_city_label', return_value='תל אביב, Tel Aviv')
    @patch('alerts.geocoding._mapbox_searchbox_request')
    def test_mapbox_poi_suggestion_is_retrieved_before_coordinates_are_used(self, request, city_label):
        request.side_effect = [
            {'suggestions': [{'mapbox_id': 'poi.azrieli', 'name': 'Azrieli Mall', 'context': {'place': {'name': 'Tel Aviv'}}}]},
            {'features': [{'geometry': {'coordinates': [34.792, 32.074]}, 'properties': {'name': 'Azrieli Mall', 'context': {'place': {'name': 'Tel Aviv'}}}}]},
        ]

        suggestions = _mapbox_suggest('Azrieli', '71a6e17a-1680-4cbb-9b8e-418875284d5d')
        self.assertEqual(suggestions, [{'id': 'poi.azrieli', 'label': 'תל אביב, Tel Aviv', 'local_label': 'Azrieli Mall'}])
        self.assertEqual(retrieve_address('poi.azrieli', '71a6e17a-1680-4cbb-9b8e-418875284d5d'), {
            'label': 'תל אביב, Tel Aviv', 'local_label': 'Azrieli Mall', 'latitude': 32.074, 'longitude': 34.792,
        })

    @patch('alerts.geocoding._mapbox_city_label', return_value='תל אביב, Tel Aviv')
    @patch('alerts.geocoding._mapbox_searchbox_request')
    def test_panel_without_a_search_session_receives_selectable_coordinates(self, request, city_label):
        request.return_value = {'features': [
            {'geometry': {'coordinates': [34.792, 32.074]}, 'properties': {'name': 'Azrieli Mall', 'context': {'place': {'name': 'Tel Aviv'}}}},
        ]}

        self.assertEqual(_mapbox_suggest('Azrieli', None), [
            {'label': 'תל אביב, Tel Aviv', 'local_label': 'Azrieli Mall', 'latitude': 32.074, 'longitude': 34.792},
        ])

    @patch('alerts.geocoding._mapbox_city_label', return_value='טבריה, Tveria')
    @patch('alerts.geocoding._mapbox_searchbox_request')
    def test_street_suggestions_include_the_city_when_mapbox_returns_it_in_context(self, request, city_label):
        request.return_value = {'suggestions': [
            {
                'mapbox_id': 'street.haim-shapira',
                'name': 'חיים משה שפירא',
                'place_formatted': 'Tveria, Israel',
                'context': {'place': {'name': 'Tveria'}},
            },
        ]}

        self.assertEqual(_mapbox_suggest('חיים משה שפירא', '71a6e17a-1680-4cbb-9b8e-418875284d5d'), [
            {'id': 'street.haim-shapira', 'label': 'טבריה, Tveria', 'local_label': 'חיים משה שפירא'},
        ])

    @patch('alerts.geocoding._mapbox_request')
    def test_city_label_combines_the_provider_hebrew_and_english_city_names(self, request):
        request.return_value = {'features': [
            {'properties': {'context': {'place': {'translations': {'he': {'name': 'טבריה'}}}}}},
        ]}

        self.assertEqual(_mapbox_city_label({'context': {'place': {'id': 'place.tveria', 'name': 'Tveria'}}}), 'טבריה, Tveria')

    @patch('alerts.geocoding._request')
    @patch('alerts.geocoding._mapbox_request')
    def test_city_label_uses_the_hebrew_locality_fallback_when_mapbox_has_only_english(self, mapbox_request, nominatim_request):
        mapbox_request.return_value = {'features': [
            {'properties': {'context': {'place': {'translations': {'he': {'name': 'Givat Ela'}}}}}},
        ]}
        nominatim_request.return_value = [{'name': 'גבעת אלה'}]

        self.assertEqual(_mapbox_city_label({'context': {'place': {'id': 'place.givat-ela', 'name': 'Givat Ela'}}}), 'גבעת אלה, Givat Ela')

    @patch('alerts.geocoding._request')
    @patch('alerts.geocoding._mapbox_request')
    def test_city_label_enriches_an_address_when_mapbox_omits_its_city(self, mapbox_request, nominatim_request):
        nominatim_request.return_value = [{'address': {'town': 'לוד'}}]
        mapbox_request.return_value = {'features': [
            {'properties': {'context': {'place': {'name': 'Lod'}}}},
        ]}

        self.assertEqual(_mapbox_city_label({'mapbox_id': 'address.yarot-hacarmel-20', 'name': 'יערות הכרמל 20', 'context': {}}), 'לוד, Lod')
