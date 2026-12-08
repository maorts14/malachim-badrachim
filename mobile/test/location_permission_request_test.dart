import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:rescue_app/domain/services/location_service.dart';

class PendingPermission extends GeolocatorPlatform {
  int calls = 0;
  Completer<LocationPermission> result = Completer<LocationPermission>();

  @override
  Future<LocationPermission> requestPermission() {
    calls++;
    return result.future;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('concurrent location permission requests share one native prompt',
      () async {
    final previous = GeolocatorPlatform.instance;
    final platform = PendingPermission();
    GeolocatorPlatform.instance = platform;
    addTearDown(() => GeolocatorPlatform.instance = previous);

    final sharing = LocationService.requestPermission();
    final map = LocationService.requestPermission();
    expect(platform.calls, 1);
    platform.result.complete(LocationPermission.denied);
    expect(await sharing, LocationPermission.denied);
    expect(await map, LocationPermission.denied);

    platform.result = Completer<LocationPermission>();
    final retry = LocationService.requestPermission();
    expect(platform.calls, 2);
    platform.result.complete(LocationPermission.whileInUse);
    expect(await retry, LocationPermission.whileInUse);
  });

  testWidgets('an interrupted native prompt does not block later attempts',
      (tester) async {
    final previous = GeolocatorPlatform.instance;
    final platform = PendingPermission();
    GeolocatorPlatform.instance = platform;
    addTearDown(() => GeolocatorPlatform.instance = previous);

    final interrupted = LocationService.requestPermission();
    await tester.pump(const Duration(seconds: 11));
    expect(await interrupted, LocationPermission.denied);

    platform.result = Completer<LocationPermission>();
    final retry = LocationService.requestPermission();
    expect(platform.calls, 2);
    platform.result.complete(LocationPermission.whileInUse);
    expect(await retry, LocationPermission.whileInUse);
  });
}
