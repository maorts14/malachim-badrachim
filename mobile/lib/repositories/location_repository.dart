import 'dart:async';
import 'dart:convert';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:geolocator/geolocator.dart';
import 'package:flutter/foundation.dart';
import 'package:rescue_app/domain/services/api/rest_api_service.dart';
import 'package:rescue_app/domain/services/api/rest_api_models.dart';
import 'package:rescue_app/domain/services/location_service.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../models/user_location.dart';

String? userIdFromAccessToken(String? token) {
  if (token == null) return null;
  try {
    final payload = jsonDecode(utf8
            .decode(base64Url.decode(base64Url.normalize(token.split('.')[1]))))
        as Map<String, dynamic>;
    return payload['user_id'] as String;
  } catch (_) {
    return null;
  }
}

class LocationRepository {
  LocationRepository._internal()
      : _apiClient = RestApiService(),
        _locationService = LocationService(),
        _userIdOverride = null,
        _connectivityOverride = null,
        _sendOverride = null,
        _loadProfileOverride = null,
        _updateAvailabilityOverride = null,
        _checkConnectivityOverride = null,
        _recoveryInterval = const Duration(seconds: 30);

  LocationRepository.testing({
    required LocationService locationService,
    required String? Function() currentUserId,
    required Stream<List<ConnectivityResult>> connectivityChanges,
    Future<void> Function(Position position, String userId)? sendLocation,
    Future<Map<String, dynamic>> Function()? loadProfile,
    Future<Map<String, dynamic>> Function(
            String userId, bool available, int revision)?
        updateAvailability,
    Duration recoveryInterval = const Duration(seconds: 30),
    Future<List<ConnectivityResult>> Function()? checkConnectivity,
  })  : _apiClient = RestApiService(),
        _locationService = locationService,
        _userIdOverride = currentUserId,
        _connectivityOverride = connectivityChanges,
        _sendOverride = sendLocation,
        _loadProfileOverride = loadProfile,
        _updateAvailabilityOverride = updateAvailability,
        _checkConnectivityOverride = checkConnectivity,
        _recoveryInterval = recoveryInterval;

  static final LocationRepository _instance = LocationRepository._internal();

  factory LocationRepository() => _instance;

  final RestApiService _apiClient;
  final LocationService _locationService;
  final String? Function()? _userIdOverride;
  final Stream<List<ConnectivityResult>>? _connectivityOverride;
  final Future<void> Function(Position, String)? _sendOverride;
  final Future<Map<String, dynamic>> Function()? _loadProfileOverride;
  final Future<Map<String, dynamic>> Function(String, bool, int)?
      _updateAvailabilityOverride;
  final Future<List<ConnectivityResult>> Function()? _checkConnectivityOverride;
  final Duration _recoveryInterval;

  StreamSubscription<Position>? _positionSubscription;
  StreamSubscription<List<ConnectivityResult>>? _connectivitySubscription;
  String? _connectivityUserId;
  Timer? _recoveryTimer;
  bool _needsAvailabilityRefresh = false;
  Future<bool>? _unavailableSync;
  String? _unavailableSyncUserId;
  Future<void>? _pendingSave;
  String? _pendingSaveUserId;
  Future<void>? _stopping;
  final ValueNotifier<String?> pendingUnavailableUserId = ValueNotifier(null);
  final ValueNotifier<String?> unavailableConflictUserId = ValueNotifier(null);
  final Map<String, int> _knownAvailabilityRevisions = {};
  final Map<String, Map<String, dynamic>> _knownAvailabilityProfiles = {};
  final Map<String, int?> _pendingUnavailableRevisions = {};
  Timer? _heartbeat;
  int _availabilityRevision = 0;
  Future<void> _locationWork = Future.value();
  String? _trackingUserId;
  bool _starting = false;
  Completer<void>? _startComplete;
  int _trackingGeneration = 0;
  static const _pendingLocationKey = 'pending_location_update_v1';
  static const _pendingUnavailablePrefix = 'pending_unavailable_v1_';

  String? get _currentUserId => _userIdOverride != null
      ? _userIdOverride()
      : userIdFromAccessToken(_apiClient.accessToken);

  Future<void> _enqueue(Future<void> Function() work) {
    final next = _locationWork.then((_) => work());
    _locationWork = next.catchError((Object _) {});
    return next;
  }

  Future<void> refreshAvailability() async {
    final revision = ++_availabilityRevision;
    final userId = _currentUserId;
    if (userId == null) return;
    _ensureConnectivityListener(userId);
    try {
      final preferences = await SharedPreferences.getInstance();
      if (revision != _availabilityRevision || userId != _currentUserId) return;
      final stored = preferences.get('$_pendingUnavailablePrefix$userId');
      if (pendingUnavailableUserId.value == userId || stored != null) {
        if (!_pendingUnavailableRevisions.containsKey(userId)) {
          final value = stored is String ? jsonDecode(stored) : null;
          _pendingUnavailableRevisions[userId] =
              value is Map ? value['revision'] as int? : null;
        }
        pendingUnavailableUserId.value = userId;
        if (_pendingUnavailableRevisions[userId] == null) {
          unavailableConflictUserId.value = userId;
        }
        stopTracking(stopMonitoring: false);
        if (unavailableConflictUserId.value != userId) {
          await retryPendingUnavailable();
        }
        return;
      }
      if (pendingUnavailableUserId.value != null) {
        pendingUnavailableUserId.value = null;
      }
      final profile = await (_loadProfileOverride?.call() ??
          _apiClient.getCurrentUserProfile());
      if (revision != _availabilityRevision || userId != _currentUserId) return;
      if (!observeAvailabilityProfile(profile)) return;
      _needsAvailabilityRefresh = false;
      await setSharingEnabled(profile['is_available'] == true);
    } catch (_) {
      if (userId == _currentUserId) _needsAvailabilityRefresh = true;
    }
  }

  void _ensureConnectivityListener(String userId) {
    if (_connectivitySubscription != null && _connectivityUserId == userId) {
      return;
    }
    unawaited(_connectivitySubscription?.cancel());
    _recoveryTimer?.cancel();
    _connectivityUserId = userId;
    _connectivitySubscription =
        (_connectivityOverride ?? Connectivity().onConnectivityChanged)
            .listen((results) {
      if (_currentUserId != userId ||
          !results.any((result) => result != ConnectivityResult.none)) {
        return;
      }
      if ((pendingUnavailableUserId.value == userId &&
              unavailableConflictUserId.value != userId) ||
          _needsAvailabilityRefresh) {
        unawaited(refreshAvailability());
      } else if (_trackingUserId == userId) {
        unawaited(_enqueue(() => _flushPendingLocation(userId)));
      }
    });
    _recoveryTimer = Timer.periodic(_recoveryInterval, (_) {
      if (_currentUserId == userId &&
          ((pendingUnavailableUserId.value == userId &&
                  unavailableConflictUserId.value != userId) ||
              _needsAvailabilityRefresh)) {
        unawaited(refreshAvailability());
      }
    });
  }

  bool get hasPendingUnavailable =>
      pendingUnavailableUserId.value == _currentUserId &&
      _currentUserId != null;

  bool get hasUnavailableConflict =>
      unavailableConflictUserId.value == _currentUserId &&
      _currentUserId != null;

  bool observeAvailabilityProfile(Map<String, dynamic> profile) {
    final userId = _currentUserId;
    final owner = profile['user_id'];
    final revision = profile['availability_revision'];
    if (userId == null ||
        (owner != null && owner.toString() != userId) ||
        revision is! int) {
      return false;
    }
    final previous = _knownAvailabilityRevisions[userId];
    if (previous == null || revision >= previous) {
      _knownAvailabilityRevisions[userId] = revision;
      _knownAvailabilityProfiles[userId] = profile;
      return true;
    }
    return false;
  }

  Future<bool> requestUnavailable() async {
    final userId = _currentUserId;
    if (userId == null) throw StateError('No signed-in account');
    _pendingUnavailableRevisions[userId] = _knownAvailabilityRevisions[userId];
    pendingUnavailableUserId.value = userId;
    if (_pendingUnavailableRevisions[userId] == null) {
      unavailableConflictUserId.value = userId;
    }
    final stopped = stopTracking(stopMonitoring: false);
    _ensureConnectivityListener(userId);
    final saved = _persistPendingUnavailable(
        userId, _pendingUnavailableRevisions[userId]);
    _pendingSave = saved;
    _pendingSaveUserId = userId;
    await stopped;
    await saved;
    if (_currentUserId != userId) return false;
    if (hasUnavailableConflict) return false;
    return retryPendingUnavailable();
  }

  Future<void> _persistPendingUnavailable(String userId, int? revision) async {
    final preferences = await SharedPreferences.getInstance();
    await preferences.setString('$_pendingUnavailablePrefix$userId',
        jsonEncode({'revision': revision}));
  }

  Future<bool> canEnableSharing() async {
    final userId = _currentUserId;
    if (userId == null) return false;
    final preferences = await SharedPreferences.getInstance();
    if (_currentUserId != userId) return false;
    if (pendingUnavailableUserId.value == userId ||
        preferences.get('$_pendingUnavailablePrefix$userId') != null) {
      pendingUnavailableUserId.value = userId;
      return false;
    }
    return true;
  }

  Future<Map<String, dynamic>> updateAvailability(bool available) async {
    final userId = _currentUserId;
    if (userId == null) throw StateError('No signed-in account');
    final revision = _knownAvailabilityRevisions[userId];
    if (revision == null) throw StateError('Availability revision is unknown');
    final profile =
        await (_updateAvailabilityOverride?.call(userId, available, revision) ??
            _apiClient.updateCurrentUserProfile({
              'is_available': available,
              'captured_user_id': userId,
              'availability_revision': revision
            }));
    if (_currentUserId != userId) throw const SessionChangedException();
    if (!observeAvailabilityProfile(profile)) {
      throw AvailabilityConflictException(
          _knownAvailabilityProfiles[userId] ?? profile);
    }
    return profile;
  }

  Future<bool> retryPendingUnavailable() {
    final current = _unavailableSync;
    final userId = _currentUserId;
    if (userId == null || pendingUnavailableUserId.value != userId) {
      return Future.value(false);
    }
    if (unavailableConflictUserId.value == userId) return Future.value(false);
    if (current != null && _unavailableSyncUserId == userId) return current;
    final future = _syncUnavailable(userId);
    _unavailableSync = future;
    _unavailableSyncUserId = userId;
    future.whenComplete(() {
      if (identical(_unavailableSync, future)) {
        _unavailableSync = null;
        _unavailableSyncUserId = null;
      }
    });
    return future;
  }

  Future<bool> _syncUnavailable(String userId) async {
    try {
      if (_pendingSaveUserId == userId) await _pendingSave;
      if (_currentUserId != userId) return false;
      final revision = _pendingUnavailableRevisions[userId];
      if (revision == null) {
        unavailableConflictUserId.value = userId;
        return false;
      }
      final profile =
          await (_updateAvailabilityOverride?.call(userId, false, revision) ??
              _apiClient.updateCurrentUserProfile({
                'is_available': false,
                'captured_user_id': userId,
                'availability_revision': revision
              }));
      if (profile['is_available'] != false) return false;
      if (_currentUserId != userId) return false;
      if (!observeAvailabilityProfile(profile)) {
        unavailableConflictUserId.value = userId;
        return false;
      }
      await _clearPendingUnavailable(userId);
      return true;
    } on AvailabilityConflictException catch (error) {
      if (_currentUserId != userId) return false;
      if (!observeAvailabilityProfile(error.profile)) {
        unavailableConflictUserId.value = userId;
        return false;
      }
      if (error.profile['is_available'] == false) {
        await _clearPendingUnavailable(userId);
        return true;
      }
      unavailableConflictUserId.value = userId;
      return false;
    } catch (_) {
      return false;
    }
  }

  Future<void> _clearPendingUnavailable(String userId) async {
    final preferences = await SharedPreferences.getInstance();
    await preferences.remove('$_pendingUnavailablePrefix$userId');
    _pendingUnavailableRevisions.remove(userId);
    if (_currentUserId == userId && pendingUnavailableUserId.value == userId) {
      unavailableConflictUserId.value = null;
      pendingUnavailableUserId.value = null;
    }
  }

  Future<bool> confirmPendingUnavailable() async {
    final userId = _currentUserId;
    if (userId == null || !hasPendingUnavailable) return false;
    await _unavailableSync;
    if (_currentUserId != userId) return false;
    try {
      final profile = await (_loadProfileOverride?.call() ??
          _apiClient.getCurrentUserProfile());
      if (_currentUserId != userId ||
          (profile['user_id'] != null &&
              profile['user_id'].toString() != userId)) {
        return false;
      }
      if (!observeAvailabilityProfile(profile)) return false;
      if (profile['is_available'] == false) {
        await _clearPendingUnavailable(userId);
        return true;
      }
      final revision = profile['availability_revision'];
      if (revision is! int) return false;
      _pendingUnavailableRevisions[userId] = revision;
      final saved = _persistPendingUnavailable(userId, revision);
      _pendingSave = saved;
      _pendingSaveUserId = userId;
      await saved;
      if (_currentUserId != userId) return false;
      unavailableConflictUserId.value = null;
      return await retryPendingUnavailable();
    } catch (_) {
      return false;
    }
  }

  Future<void> setSharingEnabled(bool enabled) async {
    _availabilityRevision++;
    if (enabled) {
      if (hasPendingUnavailable) return;
      await startTracking();
    } else {
      await stopTracking(stopMonitoring: false);
    }
  }

  Future<void> startTracking() async {
    final stopping = _stopping;
    if (stopping != null) {
      final requestedGeneration = _trackingGeneration;
      await stopping;
      if (requestedGeneration != _trackingGeneration) return;
    }
    if (_starting) {
      final requestedGeneration = _trackingGeneration;
      await _startComplete!.future;
      if (requestedGeneration == _trackingGeneration &&
          _currentUserId != null &&
          (_trackingUserId != _currentUserId ||
              _positionSubscription == null)) {
        await startTracking();
      }
      return;
    }
    final userId = _currentUserId;
    if (userId == null ||
        (_positionSubscription != null && _trackingUserId == userId)) {
      return;
    }
    _starting = true;
    _startComplete = Completer<void>();
    final generation = ++_trackingGeneration;
    _trackingUserId = userId;
    try {
      await _positionSubscription?.cancel();
      if (generation != _trackingGeneration) return;
      _positionSubscription = null;
      if (generation != _trackingGeneration || _currentUserId != userId) return;
      _ensureConnectivityListener(userId);
      final initialPosition =
          await _locationService.startTracking(onPermissionGranted: () {
        if (generation != _trackingGeneration || _currentUserId != userId) {
          return;
        }
        _positionSubscription = _locationService.watchPosition().listen(
          (position) =>
              unawaited(_enqueue(() => _sendOrQueue(position, userId))),
          onError: (_) {
            if (generation == _trackingGeneration) {
              _positionSubscription = null;
              _heartbeat?.cancel();
              _heartbeat = null;
            }
          },
          cancelOnError: true,
        );
        _heartbeat?.cancel();
        _heartbeat = Timer.periodic(const Duration(minutes: 2), (_) async {
          try {
            final position = await _locationService.currentPosition();
            if (generation == _trackingGeneration) {
              await _enqueue(() => _sendOrQueue(position, userId));
            }
          } catch (_) {
            // The next movement or heartbeat retries when location is available.
          }
        });
      }, onLastKnownPosition: (position) {
        if (generation != _trackingGeneration ||
            _trackingUserId != userId ||
            _currentUserId != userId) {
          return;
        }
        unawaited(_enqueue(() => _sendOrQueue(position, userId)));
      });
      if (generation != _trackingGeneration ||
          _trackingUserId != userId ||
          _currentUserId != userId) {
        return;
      }
      await _enqueue(() => _flushPendingLocation(userId));
      if (initialPosition != null) {
        await _enqueue(() => _sendOrQueue(initialPosition, userId));
      }
    } finally {
      _starting = false;
      _startComplete!.complete();
      _startComplete = null;
    }
  }

  Future<void> stopTracking({bool stopMonitoring = true}) {
    _availabilityRevision++;
    _trackingGeneration++;
    _heartbeat?.cancel();
    _heartbeat = null;
    _trackingUserId = null;
    final positions = _positionSubscription;
    _positionSubscription = null;
    final connectivity = stopMonitoring ? _connectivitySubscription : null;
    if (stopMonitoring) {
      _connectivitySubscription = null;
      _connectivityUserId = null;
      _needsAvailabilityRefresh = false;
      _recoveryTimer?.cancel();
      _recoveryTimer = null;
    }
    final previous = _stopping;
    final done = () async {
      await previous;
      await positions?.cancel();
      await connectivity?.cancel();
      await _locationService.stopTracking();
    }();
    _stopping = done;
    done.whenComplete(() {
      if (identical(_stopping, done)) _stopping = null;
    });
    return done;
  }

  Future<List<UserLocation>> getAllUserLocations() =>
      _apiClient.getAllUsersLocation();

  Future<void> _sendOrQueue(Position position, String userId) async {
    if (_trackingUserId != userId || _currentUserId != userId) return;
    try {
      if (_sendOverride != null) {
        await _sendOverride(position, userId);
      } else {
        await _apiClient.updateCurrentUserLocation(
          latitude: position.latitude,
          longitude: position.longitude,
          capturedAt: position.timestamp,
          capturedUserId: userId,
        );
      }
      await _clearPendingLocation(userId, position.timestamp);
    } catch (_) {
      if (_trackingUserId != userId || _currentUserId != userId) return;
      await _savePendingLocation(position, userId);
      final connectivity = await (_checkConnectivityOverride?.call() ??
          Connectivity().checkConnectivity());
      if (connectivity.any((result) => result != ConnectivityResult.none)) {
        await _flushPendingLocation(userId);
      }
    }
  }

  Future<void> _flushPendingLocation(String userId) async {
    if (_trackingUserId != userId || _currentUserId != userId) return;
    final preferences = await SharedPreferences.getInstance();
    if (_trackingUserId != userId || _currentUserId != userId) return;
    final saved = preferences.getString(_pendingLocationKey);
    if (saved == null) return;
    try {
      final location = jsonDecode(saved) as Map<String, dynamic>;
      if (location['user_id'] != userId) {
        await preferences.remove(_pendingLocationKey);
        return;
      }
      await _apiClient.updateCurrentUserLocation(
        latitude: (location['latitude'] as num).toDouble(),
        longitude: (location['longitude'] as num).toDouble(),
        capturedAt: DateTime.parse(location['captured_at'] as String),
        capturedUserId: userId,
      );
      if (_trackingUserId == userId && _currentUserId == userId) {
        await preferences.remove(_pendingLocationKey);
      }
    } catch (_) {
      // Keep the single latest update for the next authenticated retry.
    }
  }

  Future<void> _savePendingLocation(Position position, String userId) async {
    final preferences = await SharedPreferences.getInstance();
    if (_trackingUserId != userId || _currentUserId != userId) return;
    final saved = preferences.getString(_pendingLocationKey);
    if (saved != null) {
      final previous = jsonDecode(saved) as Map<String, dynamic>;
      if (previous['user_id'] == userId &&
          DateTime.parse(previous['captured_at'] as String)
              .isAfter(position.timestamp)) {
        return;
      }
    }
    await preferences.setString(
      _pendingLocationKey,
      jsonEncode({
        'latitude': position.latitude,
        'longitude': position.longitude,
        'captured_at': position.timestamp.toIso8601String(),
        'user_id': userId,
      }),
    );
  }

  Future<void> _clearPendingLocation(String userId, DateTime sentAt) async {
    final preferences = await SharedPreferences.getInstance();
    if (_trackingUserId != userId || _currentUserId != userId) return;
    final saved = preferences.getString(_pendingLocationKey);
    if (saved == null) return;
    final previous = jsonDecode(saved) as Map<String, dynamic>;
    if (previous['user_id'] == userId &&
        DateTime.parse(previous['captured_at'] as String).isAfter(sentAt)) {
      return;
    }
    await preferences.remove(_pendingLocationKey);
  }
}
