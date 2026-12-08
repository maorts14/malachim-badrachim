import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:rescue_app/screens/map_tab_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

class DisabledLocation extends GeolocatorPlatform {
  @override
  Future<bool> isLocationServiceEnabled() async => false;
}

class DelayedLocation extends GeolocatorPlatform {
  final Completer<bool> serviceEnabled = Completer<bool>();

  @override
  Future<bool> isLocationServiceEnabled() => serviceEnabled.future;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets(
      'refreshes incident data while open and when returning from background',
      (tester) async {
    dotenv.testLoad(fileInput: 'API_BASE_URL=http://localhost:8004');
    SharedPreferences.setMockInitialValues({});
    final previous = GeolocatorPlatform.instance;
    GeolocatorPlatform.instance = DisabledLocation();
    addTearDown(() => GeolocatorPlatform.instance = previous);
    var alertsLoads = 0;
    var userLoads = 0;
    await tester.pumpWidget(MaterialApp(
        home: MapTabScreen(
      loadAlerts: () async {
        alertsLoads++;
        return [];
      },
      loadUsers: () async {
        userLoads++;
        return [];
      },
    )));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump();
    expect(alertsLoads, greaterThanOrEqualTo(1));
    final beforePoll = alertsLoads;
    await tester.pump(const Duration(minutes: 1));
    await tester.pump();
    expect(userLoads, greaterThanOrEqualTo(2));
    expect(alertsLoads, greaterThan(beforePoll));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    final before = alertsLoads;
    final usersBefore = userLoads;
    await tester.pump(const Duration(seconds: 30));
    expect(alertsLoads, before);
    expect(userLoads, usersBefore);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump();
    expect(alertsLoads, greaterThan(before));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('leaving map while location permission is loading is safe',
      (tester) async {
    dotenv.testLoad(fileInput: 'API_BASE_URL=http://localhost:8004');
    SharedPreferences.setMockInitialValues({});
    final previous = GeolocatorPlatform.instance;
    final location = DelayedLocation();
    GeolocatorPlatform.instance = location;
    addTearDown(() => GeolocatorPlatform.instance = previous);

    await tester.pumpWidget(MaterialApp(
        home: MapTabScreen(
      loadAlerts: () async => [],
      loadUsers: () async => [],
    )));
    await tester.pumpWidget(const SizedBox());
    location.serviceEnabled.complete(false);
    await tester.pump();
    expect(tester.takeException(), isNull);
  });
}
