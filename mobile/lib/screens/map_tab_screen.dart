import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:geolocator/geolocator.dart' as geo;
import 'package:mapbox_maps_flutter/mapbox_maps_flutter.dart';
import 'package:rescue_app/constants/app_env.dart';
import 'package:rescue_app/constants/asset_paths.dart';
import 'package:rescue_app/domain/services/api/rest_api_models.dart';
import 'package:rescue_app/domain/services/api/rest_api_service.dart';
import 'package:rescue_app/domain/services/location_service.dart';
import 'package:rescue_app/domain/routing/app_route_paths.dart';
import 'package:rescue_app/models/alert_message.dart';
import 'package:rescue_app/models/user_details.dart';
import 'package:shared_preferences/shared_preferences.dart';

class MapTabScreen extends StatefulWidget {
  const MapTabScreen({super.key, this.loadAlerts, this.loadUsers});

  final Future<List<AlertMessage>> Function()? loadAlerts;
  final Future<List<UserDetails>> Function()? loadUsers;

  @override
  State<MapTabScreen> createState() => _MapTabScreenState();
}

class _MapTabScreenState extends State<MapTabScreen>
    with WidgetsBindingObserver {
  static const String _cameraLatKey = 'map_camera_lat';
  static const String _cameraLonKey = 'map_camera_lon';
  static const String _cameraZoomKey = 'map_camera_zoom';
  static const double _defaultLat = 32.0853;
  static const double _defaultLon = 34.7818;
  static const double _defaultZoom = 10.5;
  static const int _unansweredEventColor = 0xFFD43A2F;
  static const int _myGoingEventColor = 0xFFF4C542;
  static const int _arrivedEventColor = 0xFF128A5E;
  static const int _otherResponderEventColor = 0xFF84CC16;

  final String _mapboxToken = AppEnv.mapboxAccessToken;

  MapboxMap? _mapboxMap;
  CircleAnnotationManager? _userMarkerManager;
  PointAnnotationManager? _incidentManager;
  Cancelable? _incidentTapListener;
  Cancelable? _userTapListener;
  final Map<String, int> _incidentIds = <String, int>{};
  final Map<String, int> _userIds = <String, int>{};
  List<AlertMessage> _incidents = const [];
  List<UserCoordinate> _userCoordinates = const [];
  Timer? _userRefreshTimer;
  Timer? _incidentRefreshTimer;
  bool _loadingUsers = false;
  bool _usersLoadError = false;
  bool _incidentsLoadError = false;
  bool _loadingIncidents = false;
  bool _incidentRefreshPending = false;
  bool _openingIncident = false;
  bool _foreground = true;
  bool _isRequestingPermission = false;
  bool _hasLocationPermission = false;
  int? _currentUserId;
  final Map<int, Uint8List> _eventMarkerBytes = <int, Uint8List>{};
  String? _permissionMessage;
  String _currentStyleUri = MapboxStyles.STANDARD;
  double _lastLatitude = _defaultLat;
  double _lastLongitude = _defaultLon;
  double _lastZoom = _defaultZoom;

  static const Map<String, String> _mapStyles = {
    'Standard': MapboxStyles.STANDARD,
    'Streets': MapboxStyles.MAPBOX_STREETS,
    'Satellite': MapboxStyles.SATELLITE,
    'Satellite Streets': MapboxStyles.SATELLITE_STREETS,
    'Outdoors': MapboxStyles.OUTDOORS,
    'Dark': MapboxStyles.DARK,
    'Light': MapboxStyles.LIGHT,
  };

  bool get _hasToken => _mapboxToken.trim().isNotEmpty;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _foreground = WidgetsBinding.instance.lifecycleState == null ||
        WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;
    if (_hasToken) {
      MapboxOptions.setAccessToken(_mapboxToken);
    }
    _restoreLastCamera();
    _initializeLocationFlow();
    _loadCurrentUser();
    _loadUserMarkers();
    _userRefreshTimer = Timer.periodic(const Duration(seconds: 15), (_) {
      if (_foreground) {
        _loadUserMarkers();
      }
    });
    _incidentRefreshTimer = Timer.periodic(const Duration(minutes: 1), (_) {
      if (_foreground) unawaited(_loadIncidents());
    });
    _loadIncidents();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground) {
      unawaited(_loadUserMarkers());
      unawaited(_loadIncidents());
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _userRefreshTimer?.cancel();
    _incidentRefreshTimer?.cancel();
    _incidentTapListener?.cancel();
    _userTapListener?.cancel();
    super.dispose();
  }

  Future<void> _initializeLocationFlow() async {
    final bool granted = await _requestLocationPermission();
    if (!granted) {
      return;
    }
  }

  Future<bool> _requestLocationPermission() async {
    if (_isRequestingPermission) {
      return _hasLocationPermission;
    }

    _isRequestingPermission = true;
    setState(() {
      _permissionMessage = null;
    });

    final bool serviceEnabled = await geo.Geolocator.isLocationServiceEnabled();
    if (!mounted) return false;
    if (!serviceEnabled) {
      setState(() {
        _hasLocationPermission = false;
        _permissionMessage =
            'שירותי המיקום כבויים. יש להפעיל אותם כדי להשתמש במפה.';
      });
      _isRequestingPermission = false;
      return false;
    }

    geo.LocationPermission permission = await geo.Geolocator.checkPermission();
    if (!mounted) return false;

    if (permission == geo.LocationPermission.denied) {
      permission = await LocationService.requestPermission();
      if (!mounted) return false;
    }

    final bool granted = permission == geo.LocationPermission.always ||
        permission == geo.LocationPermission.whileInUse;

    setState(() {
      _hasLocationPermission = granted;
      if (!granted) {
        _permissionMessage = permission == geo.LocationPermission.deniedForever
            ? 'הגישה למיקום נחסמה. אפשרו אותה בהגדרות המכשיר.'
            : 'לא אושרה גישה למיקום.';
      }
    });

    _isRequestingPermission = false;
    return granted;
  }

  void _onMapCreated(MapboxMap mapboxMap) async {
    _mapboxMap = mapboxMap;
    _applySavedCamera();
    _applyHebrewLabels();
    await _initUserMarkers();
    if (mounted) await _initIncidentMarkers();
  }

  Future<void> _initIncidentMarkers() async {
    if (_incidentManager != null) return;
    await _loadEventMarkerImages();
    final manager =
        await _mapboxMap!.annotations.createPointAnnotationManager();
    if (!mounted) return;
    _incidentManager = manager;
    _incidentTapListener = manager.tapEvents(onTap: (annotation) async {
      final eventId = _incidentIds[annotation.id];
      if (eventId != null) await _openIncident(eventId);
    });
    await _renderIncidents();
  }

  Future<void> _loadIncidents() async {
    if (_loadingIncidents) {
      _incidentRefreshPending = true;
      return;
    }
    _incidentRefreshPending = false;
    _loadingIncidents = true;
    try {
      final alerts =
          await (widget.loadAlerts?.call() ?? RestApiService().getAllAlerts())
              .timeout(const Duration(seconds: 25));
      if (!mounted) return;
      setState(() {
        _incidents = alerts
            .where((alert) => const {
                  'OPEN',
                  'DISPATCHED',
                  'ACCEPTED',
                  'IN_PROGRESS',
                }.contains(alert.status))
            .toList();
        _incidentsLoadError = false;
      });
      await _renderIncidents();
    } catch (_) {
      if (mounted) {
        setState(() => _incidentsLoadError = true);
      }
    } finally {
      _loadingIncidents = false;
      if (_incidentRefreshPending && mounted && _foreground) {
        _incidentRefreshPending = false;
        unawaited(_loadIncidents());
      }
    }
  }

  Future<void> _renderIncidents() async {
    final manager = _incidentManager;
    if (manager == null || _eventMarkerBytes.isEmpty) {
      return;
    }
    await manager.deleteAll();
    final incidents = List<AlertMessage>.of(_incidents);
    _incidentIds.clear();
    final annotations = await manager.createMulti(incidents
        .map((alert) => PointAnnotationOptions(
              geometry:
                  Point(coordinates: Position(alert.longitude, alert.latitude)),
              image: _eventMarkerBytes[_eventMarkerColor(alert)]!,
              iconSize: 1.62,
              customData: {'event_id': alert.id},
            ))
        .toList());
    for (var index = 0; index < annotations.length; index++) {
      final annotation = annotations[index];
      if (annotation == null) continue;
      _incidentIds[annotation.id] = incidents[index].id;
    }
  }

  int _eventMarkerColor(AlertMessage alert) {
    if (alert.myAssignmentStatus == 'ARRIVED') return _arrivedEventColor;
    if (alert.myAssignmentStatus == 'ACCEPTED') return _myGoingEventColor;
    if (alert.status == 'ACCEPTED' || alert.status == 'IN_PROGRESS') {
      return _otherResponderEventColor;
    }
    return _unansweredEventColor;
  }

  Future<void> _loadEventMarkerImages() async {
    final asset = await rootBundle.load(AssetPaths.alertIcon);
    final source = asset.buffer.asUint8List();
    final codec = await ui.instantiateImageCodec(source);
    final frame = await codec.getNextFrame();
    _eventMarkerBytes[_unansweredEventColor] = source;
    for (final color in <int>[
      _myGoingEventColor,
      _arrivedEventColor,
      _otherResponderEventColor,
    ]) {
      _eventMarkerBytes[color] = await _tintEventMarker(frame.image, color);
    }
  }

  Future<Uint8List> _tintEventMarker(ui.Image image, int color) async {
    final data = await image.toByteData(format: ui.ImageByteFormat.rawRgba);
    final pixels = data!.buffer.asUint8List();
    for (var offset = 0; offset < pixels.length; offset += 4) {
      final red = pixels[offset];
      final green = pixels[offset + 1];
      final blue = pixels[offset + 2];
      if (red > green * 1.25 && red > blue * 1.25) {
        pixels[offset] = (color >> 16) & 0xFF;
        pixels[offset + 1] = (color >> 8) & 0xFF;
        pixels[offset + 2] = color & 0xFF;
      }
    }
    final completer = Completer<ui.Image>();
    ui.decodeImageFromPixels(
      pixels,
      image.width,
      image.height,
      ui.PixelFormat.rgba8888,
      completer.complete,
    );
    final tinted = await completer.future;
    final png = await tinted.toByteData(format: ui.ImageByteFormat.png);
    return png!.buffer.asUint8List();
  }

  Future<void> _applyHebrewLabels() async {
    final MapboxMap? map = _mapboxMap;
    if (map == null) {
      return;
    }

    // Standard style supports import config language override.
    // try {
    //   await map.style.setStyleImportConfigProperty('basemap', 'language', 'he');
    // } catch (_) {
    //   // Ignore for styles that do not expose the basemap language config.
    // }
  }

  Future<void> _restoreLastCamera() async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    final double lat = prefs.getDouble(_cameraLatKey) ?? _defaultLat;
    final double lon = prefs.getDouble(_cameraLonKey) ?? _defaultLon;
    final double zoom = prefs.getDouble(_cameraZoomKey) ?? _defaultZoom;

    if (!mounted) {
      return;
    }

    setState(() {
      _lastLatitude = lat;
      _lastLongitude = lon;
      _lastZoom = zoom;
    });

    await _applySavedCamera();
  }

  Future<void> _applySavedCamera() async {
    await _mapboxMap?.setCamera(
      CameraOptions(
        center: Point(
          coordinates: Position(_lastLongitude, _lastLatitude),
        ),
        zoom: _lastZoom,
      ),
    );
  }

  Future<void> _persistCameraState({
    required double latitude,
    required double longitude,
    required double zoom,
  }) async {
    _lastLatitude = latitude;
    _lastLongitude = longitude;
    _lastZoom = zoom;

    final SharedPreferences prefs = await SharedPreferences.getInstance();
    await prefs.setDouble(_cameraLatKey, latitude);
    await prefs.setDouble(_cameraLonKey, longitude);
    await prefs.setDouble(_cameraZoomKey, zoom);
  }

  Future<void> _initUserMarkers() async {
    final MapboxMap? map = _mapboxMap;
    if (map == null) {
      return;
    }

    _userMarkerManager = await map.annotations.createCircleAnnotationManager();
    _userTapListener = _userMarkerManager!.tapEvents(onTap: (annotation) {
      final userId = _userIds[annotation.id];
      if (userId != null) _showUserMarker(userId);
    });
    await _renderUserMarkers(_userCoordinates);
  }

  Future<void> _loadCurrentUser() async {
    try {
      final profile = await RestApiService().getCurrentUserProfile();
      if (!mounted) return;
      setState(() => _currentUserId = profile['user_id'] as int);
      await _renderUserMarkers(_userCoordinates);
    } catch (_) {
      // The user markers still render; only the self marker cannot be tinted.
    }
  }

  Future<void> _loadUserMarkers() async {
    if (_loadingUsers) return;
    _loadingUsers = true;
    try {
      final users =
          await (widget.loadUsers?.call() ?? RestApiService().getAllUsers())
              .timeout(const Duration(seconds: 25));
      final coordinates = activeUserCoordinates(users);
      if (!mounted) return;
      setState(() {
        _userCoordinates = coordinates;
        _usersLoadError = false;
      });
      await _renderUserMarkers(coordinates);
    } catch (_) {
      // An old marker could belong to an account disabled since the last load.
      if (mounted) {
        setState(() {
          _userCoordinates = const [];
          _usersLoadError = true;
        });
        try {
          await _renderUserMarkers(const []);
        } catch (_) {
          // The map itself may already have been disposed.
        }
      }
    } finally {
      _loadingUsers = false;
    }
  }

  Future<void> _renderUserMarkers(List<UserCoordinate> users) async {
    final CircleAnnotationManager? manager = _userMarkerManager;
    if (manager == null) {
      return;
    }

    await manager.deleteAll();
    _userIds.clear();
    final options = users
        .map(
          (UserCoordinate u) => CircleAnnotationOptions(
            geometry: Point(
              coordinates: Position(u.longitude, u.latitude),
            ),
            circleRadius: 10,
            circleColor: u.id == _currentUserId ? 0xFF2563EB : 0xFF7C3AED,
            circleStrokeColor: 0xFFFFFFFF,
            circleStrokeWidth: 2,
          ),
        )
        .toList();
    final annotations = await manager.createMulti(options);
    for (var index = 0; index < annotations.length; index++) {
      final annotation = annotations[index];
      if (annotation == null) continue;
      _userIds[annotation.id] = users[index].id;
    }
  }

  void _showUserMarker(int userId) {
    final user =
        _userCoordinates.where((entry) => entry.id == userId).firstOrNull;
    if (user == null || !mounted) return;
    final name = user.displayName?.isNotEmpty == true
        ? user.displayName!
        : user.username ?? 'מתנדב';
    final self = _userCoordinates
        .where((entry) => entry.id == _currentUserId)
        .firstOrNull;
    final distanceMeters = self == null
        ? null
        : geo.Geolocator.distanceBetween(
            self.latitude,
            self.longitude,
            user.latitude,
            user.longitude,
          );
    final distance = distanceMeters == null
        ? 'המרחק אינו זמין'
        : distanceMeters < 1000
            ? 'מרחק ממך: ${distanceMeters.round()} מ׳'
            : 'מרחק ממך: ${(distanceMeters / 1000).toStringAsFixed(1)} ק״מ';
    showModalBottomSheet<void>(
      context: context,
      builder: (context) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(name,
                  style: const TextStyle(
                      fontSize: 20, fontWeight: FontWeight.w700)),
              const SizedBox(height: 10),
              Text(
                  'טלפון: ${user.phone?.isNotEmpty == true ? user.phone : 'לא הוזן'}'),
              Text(
                  'מיקום: ${user.latitude.toStringAsFixed(5)}, ${user.longitude.toStringAsFixed(5)}'),
              Text(distance),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _selectMapStyle(BuildContext context) async {
    final String? selected = await showModalBottomSheet<String>(
      context: context,
      builder: (BuildContext ctx) {
        return SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 12),
                child: Text(
                  'סגנון מפה',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
                ),
              ),
              const Divider(height: 1),
              ..._mapStyles.entries.map(
                (MapEntry<String, String> entry) => ListTile(
                  leading: _currentStyleUri == entry.value
                      ? const Icon(Icons.check_circle, color: Colors.blue)
                      : const Icon(Icons.radio_button_unchecked),
                  title: Text(entry.key),
                  onTap: () => Navigator.of(ctx).pop(entry.value),
                ),
              ),
            ],
          ),
        );
      },
    );

    if (selected == null || selected == _currentStyleUri) {
      return;
    }

    setState(() {
      _currentStyleUri = selected;
    });
    await _mapboxMap?.style.setStyleURI(selected);
    await _applyHebrewLabels();
  }

  Future<void> _zoomIn() async {
    final MapboxMap? map = _mapboxMap;
    if (map == null) {
      return;
    }
    final CameraState camera = await map.getCameraState();
    final double zoom = (camera.zoom + 1).clamp(0.0, 22.0);
    await map.flyTo(
      CameraOptions(zoom: zoom),
      MapAnimationOptions(duration: 300),
    );
    await _persistCameraState(
      latitude: _lastLatitude,
      longitude: _lastLongitude,
      zoom: zoom,
    );
  }

  Future<void> _zoomOut() async {
    final MapboxMap? map = _mapboxMap;
    if (map == null) {
      return;
    }
    final CameraState camera = await map.getCameraState();
    final double zoom = (camera.zoom - 1).clamp(0.0, 22.0);
    await map.flyTo(
      CameraOptions(zoom: zoom),
      MapAnimationOptions(duration: 300),
    );
    await _persistCameraState(
      latitude: _lastLatitude,
      longitude: _lastLongitude,
      zoom: zoom,
    );
  }

  Future<void> _onLocationChanged(geo.Position position) async {
    const double zoom = 14;
    _mapboxMap?.setCamera(
      CameraOptions(
        center: Point(
          coordinates: Position(position.longitude, position.latitude),
        ),
        zoom: zoom,
      ),
    );
    await _persistCameraState(
      latitude: position.latitude,
      longitude: position.longitude,
      zoom: zoom,
    );
  }

  Future<void> _openIncident(int eventId) async {
    if (!mounted || _openingIncident) return;
    _openingIncident = true;
    try {
      await context.push(AppRoutePaths.eventDetails(eventId));
      if (mounted) await _loadIncidents();
    } finally {
      _openingIncident = false;
    }
  }

  Future<void> _retryPermissions() async {
    final bool granted = await _requestLocationPermission();
    if (!granted) return;
  }

  @override
  Widget build(BuildContext context) {
    if (!_hasToken) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(24),
          child: Text(
            'Mapbox token missing. Run with --dart-define=MAPBOX_ACCESS_TOKEN=your_token',
            textAlign: TextAlign.center,
          ),
        ),
      );
    }

    if (!_hasLocationPermission) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                _permissionMessage ??
                    'נדרשת הרשאת מיקום כדי להציג את מיקומך במפה.',
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: _isRequestingPermission ? null : _retryPermissions,
                child: const Text('אישור גישה למיקום'),
              ),
            ],
          ),
        ),
      );
    }

    return Stack(
      children: [
        MapWidget(
          key: const ValueKey('mapWidget'),
          onMapCreated: _onMapCreated,
          styleUri: _currentStyleUri,
        ),
        if (_usersLoadError || _incidentsLoadError)
          Positioned(
            right: 12,
            top: 12,
            child: Material(
              color: Colors.white,
              child: Padding(
                padding: const EdgeInsets.all(8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    if (_usersLoadError)
                      const Text('מיקומי המתנדבים אינם זמינים'),
                    if (_incidentsLoadError)
                      const Text('מיקומי האירועים אינם מעודכנים. נסו לרענן.'),
                  ],
                ),
              ),
            ),
          ),
        Positioned(
          left: 12,
          bottom: 62,
          child: FloatingActionButton.small(
            heroTag: 'map_layers',
            onPressed: () => _selectMapStyle(context),
            child: const Icon(Icons.layers),
          ),
        ),
        Positioned(
          right: 12,
          bottom: 12,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              FloatingActionButton.small(
                heroTag: 'zoom_in',
                onPressed: _zoomIn,
                child: const Icon(Icons.add),
              ),
              const SizedBox(height: 8),
              FloatingActionButton.small(
                heroTag: 'zoom_out',
                onPressed: _zoomOut,
                child: const Icon(Icons.remove),
              ),
              const SizedBox(height: 8),
              FloatingActionButton.small(
                heroTag: 'my_location',
                onPressed: _hasLocationPermission
                    ? () async {
                        final geo.Position current =
                            await geo.Geolocator.getCurrentPosition(
                          locationSettings: const geo.LocationSettings(
                            accuracy: geo.LocationAccuracy.high,
                          ),
                        );
                        _onLocationChanged(current);
                      }
                    : null,
                child: const Icon(Icons.my_location),
              ),
            ],
          ),
        ),
      ],
    );
  }
}
