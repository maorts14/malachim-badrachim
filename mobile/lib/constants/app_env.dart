import 'package:flutter_dotenv/flutter_dotenv.dart';

/// Central access point for all environment variables.
///
/// Local interactive runs load `.env.local` through flutter_dotenv. Packaged
/// builds use compile-time values supplied by `tool/build-android.ps1`.
class AppEnv {
  const AppEnv._();

  static const String _definedEnvironment =
      String.fromEnvironment('ENV', defaultValue: '');
  static const String _definedApiBaseUrl =
      String.fromEnvironment('API_BASE_URL', defaultValue: '');
  static const String _definedMapboxAccessToken =
      String.fromEnvironment('MAPBOX_ACCESS_TOKEN', defaultValue: '');

  static bool get hasBuildConfiguration =>
      _definedEnvironment.isNotEmpty &&
      _definedApiBaseUrl.isNotEmpty &&
      _definedMapboxAccessToken.isNotEmpty;

  static String get mapboxAccessToken =>
      _definedMapboxAccessToken.isNotEmpty
          ? _definedMapboxAccessToken
          : dotenv.env['MAPBOX_ACCESS_TOKEN'] ?? '';

  static String get env => _definedEnvironment.isNotEmpty
      ? _definedEnvironment
      : dotenv.env['ENV'] ?? 'local';

  /// Origin of the backend, without the `/api` prefix.
  ///
  /// Every request path in RestApiService already starts with `/api/`, and Dio
  /// joins baseUrl and path by plain concatenation. An `API_BASE_URL` ending in
  /// `/api` therefore produced `https://host/api/api/...`, which the backend
  /// answers with 404 -- so any trailing `/api` is trimmed here rather than in
  /// the .env files, which are gitignored and differ per machine.
  static String get apiBaseUrl {
    var base = (_definedApiBaseUrl.isNotEmpty
            ? _definedApiBaseUrl
            : dotenv.env['API_BASE_URL'] ?? _defaultApiBaseUrl)
        .trim();
    base = base.replaceFirst(RegExp(r'/+$'), '');
    base = base.replaceFirst(RegExp(r'/api$'), '');
    return base.replaceFirst(RegExp(r'/+$'), '');
  }

  static const String _defaultApiBaseUrl =
      'https://rescue-alert-system-malachim-badrachim.navonsimon.com';

  static bool get isProduction => env == 'production';
}
