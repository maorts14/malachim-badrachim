import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:rescue_app/domain/services/location_service.dart';
import 'package:rescue_app/domain/services/api/rest_api_models.dart';
import 'package:rescue_app/repositories/location_repository.dart';
import 'package:shared_preferences/shared_preferences.dart';

class DelayedLocationService extends LocationService {
  final started = Completer<void>();
  final firstResult = Completer<Position?>();
  int calls = 0;
  Position? nextPosition;
  Position? lastKnownPosition;

  @override
  Future<Position?> startTracking(
      {void Function()? onPermissionGranted,
      void Function(Position position)? onLastKnownPosition}) {
    calls++;
    onPermissionGranted?.call();
    final lastKnown = lastKnownPosition;
    if (lastKnown != null) onLastKnownPosition?.call(lastKnown);
    if (calls == 1) {
      started.complete();
      return firstResult.future;
    }
    return Future.value(nextPosition);
  }

  @override
  Stream<Position> watchPosition() => const Stream.empty();

  @override
  Future<void> stopTracking() async {}
}

class StreamingLocationService extends LocationService {
  final positions = StreamController<Position>.broadcast();
  int starts = 0;
  final position = Position(
    latitude: 32,
    longitude: 34,
    timestamp: DateTime.utc(2026),
    accuracy: 1,
    altitude: 0,
    altitudeAccuracy: 0,
    heading: 0,
    headingAccuracy: 0,
    speed: 0,
    speedAccuracy: 0,
  );
  @override
  Future<Position?> startTracking(
      {void Function()? onPermissionGranted,
      void Function(Position position)? onLastKnownPosition}) async {
    starts++;
    onPermissionGranted?.call();
    return position;
  }

  @override
  Stream<Position> watchPosition() => positions.stream;
  @override
  Future<void> stopTracking() async {}
}

class SlowCancelLocationService extends LocationService {
  final cancelStarted = Completer<void>();
  final releaseCancel = Completer<void>();
  int starts = 0;

  @override
  Future<Position?> startTracking(
      {void Function()? onPermissionGranted,
      void Function(Position position)? onLastKnownPosition}) async {
    starts++;
    onPermissionGranted?.call();
    return null;
  }

  @override
  Stream<Position> watchPosition() =>
      StreamController<Position>(onCancel: () async {
        if (!cancelStarted.isCompleted) cancelStarted.complete();
        await releaseCancel.future;
      }).stream;

  @override
  Future<void> stopTracking() async {}
}

class InterruptedPermissionLocationService extends LocationService {
  final firstAttempt = Completer<Position?>();
  int starts = 0;

  @override
  Future<Position?> startTracking(
      {void Function()? onPermissionGranted,
      void Function(Position position)? onLastKnownPosition}) {
    starts++;
    if (starts == 1) return firstAttempt.future;
    onPermissionGranted?.call();
    return Future.value(null);
  }

  @override
  Stream<Position> watchPosition() => const Stream.empty();

  @override
  Future<void> stopTracking() async {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() {
    dotenv.testLoad(fileInput: 'API_BASE_URL=http://localhost:8004');
    SharedPreferences.setMockInitialValues({});
  });

  test('resume retries if the pending permission request was interrupted',
      () async {
    final service = InterruptedPermissionLocationService();
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
    );
    final initial = repository.startTracking();
    await Future<void>.delayed(Duration.zero);
    final resumed = repository.startTracking();
    service.firstAttempt.complete(null);
    await Future.wait([initial, resumed]);
    expect(service.starts, 2);
    await repository.stopTracking();
  });

  test('a failed availability read retries when connectivity returns',
      () async {
    final connectivity = StreamController<List<ConnectivityResult>>.broadcast();
    final service = StreamingLocationService();
    final started = Completer<void>();
    var reads = 0;
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => '1',
      connectivityChanges: connectivity.stream,
      loadProfile: () async {
        if (++reads == 1) throw StateError('offline');
        return {'is_available': true, 'availability_revision': 0};
      },
      sendLocation: (_, __) async {
        if (!started.isCompleted) started.complete();
      },
    );
    await repository.refreshAvailability();
    expect(reads, 1);
    connectivity.add([ConnectivityResult.wifi]);
    await started.future.timeout(const Duration(seconds: 2));
    expect(reads, 2);
    await repository.stopTracking();
    await connectivity.close();
    await service.positions.close();
  });

  test('an older profile response cannot start tracking after a newer revision',
      () async {
    final profile = Completer<Map<String, dynamic>>();
    final service = StreamingLocationService();
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
      loadProfile: () => profile.future,
    );
    final refresh = repository.refreshAvailability();
    await Future<void>.delayed(Duration.zero);
    repository.observeAvailabilityProfile(
        {'user_id': 1, 'availability_revision': 3, 'is_available': false});
    profile.complete(
        {'user_id': 1, 'availability_revision': 2, 'is_available': true});
    await refresh;
    expect(service.starts, 0);
    await repository.stopTracking();
    await service.positions.close();
  });

  test(
      'offline unavailability survives restart and cannot affect another account',
      () async {
    var user = '1';
    var online = false;
    final updates = <String>[];
    final service = StreamingLocationService();
    LocationRepository createRepository() => LocationRepository.testing(
          locationService: service,
          currentUserId: () => user,
          connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
          loadProfile: () async =>
              {'is_available': user == '1', 'availability_revision': 0},
          updateAvailability: (owner, available, revision) async {
            updates.add('$owner:$available:$revision');
            if (!online) throw StateError('offline');
            return {
              'is_available': available,
              'availability_revision': revision + 1
            };
          },
          sendLocation: (_, __) async {},
        );
    final first = createRepository();
    first.observeAvailabilityProfile({'availability_revision': 5});
    await first.setSharingEnabled(true);
    expect(await first.requestUnavailable(), isFalse);
    expect(first.hasPendingUnavailable, isTrue);
    expect(await first.canEnableSharing(), isFalse);
    await first.setSharingEnabled(true);
    await first.stopTracking(); // logout / app termination

    user = '2';
    final restarted = createRepository();
    await restarted.refreshAvailability();
    expect(restarted.hasPendingUnavailable, isFalse);
    expect(updates, ['1:false:5']); // account 1's request is never sent for 2
    await restarted.stopTracking();

    user = '1';
    await restarted.refreshAvailability();
    expect(restarted.hasPendingUnavailable, isTrue);
    expect(await restarted.canEnableSharing(), isFalse);
    online = true;
    expect(await restarted.retryPendingUnavailable(), isTrue);
    expect(restarted.hasPendingUnavailable, isFalse);
    expect(await restarted.canEnableSharing(), isTrue);
    expect(updates, ['1:false:5', '1:false:5', '1:false:5']);
    await restarted.stopTracking();
    await service.positions.close();
  });

  test('pending unavailable retries while network remains connected', () async {
    var attempts = 0;
    final synced = Completer<void>();
    final service = StreamingLocationService();
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
      recoveryInterval: const Duration(milliseconds: 20),
      updateAvailability: (_, available, revision) async {
        if (++attempts == 1) throw StateError('server unavailable');
        synced.complete();
        return {
          'is_available': available,
          'availability_revision': revision + 1
        };
      },
    );
    repository.observeAvailabilityProfile({'availability_revision': 0});
    expect(await repository.requestUnavailable(), isFalse);
    await synced.future.timeout(const Duration(seconds: 2));
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(repository.hasPendingUnavailable, isFalse);
    expect(attempts, 2);
    await repository.stopTracking();
    await service.positions.close();
  });

  test('a newer available state requires explicit confirmation before retry',
      () async {
    final service = StreamingLocationService();
    final sentRevisions = <int>[];
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
      recoveryInterval: const Duration(milliseconds: 20),
      loadProfile: () async =>
          {'user_id': 1, 'is_available': true, 'availability_revision': 6},
      updateAvailability: (owner, available, revision) async {
        sentRevisions.add(revision);
        if (revision == 5) {
          throw const AvailabilityConflictException(
              {'user_id': 1, 'is_available': true, 'availability_revision': 6});
        }
        return {
          'user_id': 1,
          'is_available': available,
          'availability_revision': 7
        };
      },
    );
    repository
        .observeAvailabilityProfile({'user_id': 1, 'availability_revision': 5});
    expect(await repository.requestUnavailable(), isFalse);
    expect(repository.hasUnavailableConflict, isTrue);
    expect(await repository.canEnableSharing(), isFalse);
    await Future<void>.delayed(const Duration(milliseconds: 70));
    expect(sentRevisions, [5]); // never silently rebase or repeat on conflict
    expect(await repository.confirmPendingUnavailable(), isTrue);
    expect(sentRevisions, [5, 6]);
    expect(repository.hasPendingUnavailable, isFalse);
    await repository.stopTracking();
    await service.positions.close();
  });

  test(
      'a lost off response is acknowledged when the server is already unavailable',
      () async {
    final service = StreamingLocationService();
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
      updateAvailability: (_, __, ___) async =>
          throw const AvailabilityConflictException(
        {'user_id': 1, 'is_available': false, 'availability_revision': 6},
      ),
    );
    repository
        .observeAvailabilityProfile({'user_id': 1, 'availability_revision': 5});
    expect(await repository.requestUnavailable(), isTrue);
    expect(repository.hasPendingUnavailable, isFalse);
    expect(repository.hasUnavailableConflict, isFalse);
    await repository.stopTracking();
    await service.positions.close();
  });

  test(
      'legacy pending-off flag requires confirmation before using a new revision',
      () async {
    SharedPreferences.setMockInitialValues({'pending_unavailable_v1_1': true});
    final service = StreamingLocationService();
    final sent = <int>[];
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
      loadProfile: () async =>
          {'user_id': 1, 'is_available': true, 'availability_revision': 3},
      updateAvailability: (_, available, revision) async {
        sent.add(revision);
        return {
          'user_id': 1,
          'is_available': available,
          'availability_revision': 4
        };
      },
    );
    await repository.refreshAvailability();
    expect(repository.hasUnavailableConflict, isTrue);
    expect(sent, isEmpty);
    expect(await repository.confirmPendingUnavailable(), isTrue);
    expect(sent, [3]);
    await repository.stopTracking();
    await service.positions.close();
  });

  test('new tracking waits for old subscription cancellation', () async {
    final service = SlowCancelLocationService();
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
    );
    await repository.startTracking();
    final stopped = repository.stopTracking();
    await service.cancelStarted.future;
    final restarted = repository.startTracking();
    await Future<void>.delayed(Duration.zero);
    expect(service.starts, 1);
    service.releaseCancel.complete();
    await stopped;
    await restarted;
    expect(service.starts, 2);
    await repository.stopTracking();
  });

  test('availability controls tracking and ignores a stale profile response',
      () async {
    final service = DelayedLocationService();
    final profile = Completer<Map<String, dynamic>>();
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
      loadProfile: () => profile.future,
    );
    final refresh = repository.refreshAvailability();
    await repository.setSharingEnabled(false);
    profile.complete({'is_available': true});
    await refresh;
    expect(service.calls, 0);
    final start = repository.setSharingEnabled(true);
    await service.started.future;
    expect(service.calls, 1);
    await repository.setSharingEnabled(false);
    service.firstResult.complete(null);
    await start;
  });

  test('going unavailable stops forwarding location fixes', () async {
    SharedPreferences.setMockInitialValues({});
    final service = StreamingLocationService();
    final sent = <Position>[];
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
      sendLocation: (position, _) async => sent.add(position),
    );
    await repository.setSharingEnabled(true);
    expect(sent.length, 1);
    await repository.setSharingEnabled(false);
    service.positions.add(service.position);
    await Future<void>.delayed(Duration.zero);
    expect(sent.length, 1);
    await service.positions.close();
  });

  test('uploads the cached fix before a fresh startup fix is ready', () async {
    SharedPreferences.setMockInitialValues({});
    Position position(double latitude) => Position(
          latitude: latitude,
          longitude: 34,
          timestamp: DateTime.utc(2026),
          accuracy: 1,
          altitude: 0,
          altitudeAccuracy: 0,
          heading: 0,
          headingAccuracy: 0,
          speed: 0,
          speedAccuracy: 0,
        );
    final service = DelayedLocationService()..lastKnownPosition = position(31);
    final sent = <double>[];
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
      sendLocation: (fix, _) async => sent.add(fix.latitude),
    );

    final start = repository.startTracking();
    await service.started.future;
    await Future<void>.delayed(Duration.zero);
    expect(sent, [31]);

    service.firstResult.complete(position(32));
    await start;
    expect(sent, [31, 32]);
    await repository.stopTracking();
  });

  test('new account starts after an older account startup finishes', () async {
    var user = '1';
    final service = DelayedLocationService();
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => user,
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
    );
    final first = repository.startTracking();
    await service.started.future;
    repository.stopTracking();
    user = '2';
    final second = repository.startTracking();
    service.firstResult.complete(null);
    await Future.wait([first, second]);
    expect(service.calls, 2);
    repository.stopTracking();
  });

  test('a start queued before stop does not restart tracking afterward',
      () async {
    final service = DelayedLocationService();
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
    );
    final first = repository.startTracking();
    await service.started.future;
    final queued = repository.startTracking();
    repository.stopTracking();
    service.firstResult.complete(null);
    await Future.wait([first, queued]);
    expect(service.calls, 1);
  });

  test('a delayed old-account fix is not uploaded for the new account',
      () async {
    SharedPreferences.setMockInitialValues({});
    Position position(double latitude) => Position(
          latitude: latitude,
          longitude: 34,
          timestamp: DateTime.utc(2026),
          accuracy: 1,
          altitude: 0,
          altitudeAccuracy: 0,
          heading: 0,
          headingAccuracy: 0,
          speed: 0,
          speedAccuracy: 0,
        );
    var user = '1';
    final service = DelayedLocationService()..nextPosition = position(33);
    final submitted = <String>[];
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => user,
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
      sendLocation: (fix, owner) async =>
          submitted.add('$owner:${fix.latitude}'),
    );
    final first = repository.startTracking();
    await service.started.future;
    repository.stopTracking();
    user = '2';
    final second = repository.startTracking();
    service.firstResult.complete(position(32));
    await Future.wait([first, second]);
    expect(submitted, ['2:33.0']);
    repository.stopTracking();
  });

  test('a failed old-account upload cannot queue a fix for the new account',
      () async {
    SharedPreferences.setMockInitialValues({});
    Position position(double latitude) => Position(
          latitude: latitude,
          longitude: 34,
          timestamp: DateTime.utc(2026),
          accuracy: 1,
          altitude: 0,
          altitudeAccuracy: 0,
          heading: 0,
          headingAccuracy: 0,
          speed: 0,
          speedAccuracy: 0,
        );
    var user = '1';
    final service = DelayedLocationService()..nextPosition = position(33);
    final oldUploadStarted = Completer<void>();
    final oldUpload = Completer<void>();
    final submitted = <String>[];
    final repository = LocationRepository.testing(
      locationService: service,
      currentUserId: () => user,
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
      checkConnectivity: () async => [ConnectivityResult.none],
      sendLocation: (fix, owner) async {
        if (owner == '1') {
          oldUploadStarted.complete();
          await oldUpload.future;
        }
        submitted.add('$owner:${fix.latitude}');
      },
    );
    final first = repository.startTracking();
    await service.started.future;
    service.firstResult.complete(position(32));
    await oldUploadStarted.future;
    repository.stopTracking();
    user = '2';
    final second = repository.startTracking();
    oldUpload.completeError(StateError('offline'));
    await Future.wait([first, second]);
    final preferences = await SharedPreferences.getInstance();
    expect(preferences.getString('pending_location_update_v1'), isNull);
    expect(submitted, ['2:33.0']);
    repository.stopTracking();
  });
}
