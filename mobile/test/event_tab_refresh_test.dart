import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:rescue_app/models/alert_message.dart';
import 'package:rescue_app/screens/event_tab_screen.dart';

AlertMessage incident(String title) => AlertMessage(
      id: 1,
      title: title,
      description: '',
      latitude: 32,
      longitude: 34,
      status: 'DISPATCHED',
      myAssignmentStatus: 'PENDING',
      priority: 'MEDIUM',
      location: '',
      createdAt: DateTime(2026),
      updatedAt: DateTime(2026),
    );

void main() {
  testWidgets('refreshes an empty list and warns if the next refresh fails',
      (tester) async {
    var attempts = 0;
    await tester.pumpWidget(
        MaterialApp(home: Scaffold(body: EventTabScreen(loadAlerts: () async {
      attempts++;
      if (attempts == 1) return [];
      if (attempts == 2) return [incident('New incident')];
      throw Exception('offline');
    }))));
    await tester.pump();
    expect(find.text('אין אירועים להצגה כרגע'), findsOneWidget);
    await tester.pump(const Duration(minutes: 1));
    await tester.pump();
    expect(find.text('New incident'), findsOneWidget);
    await tester.pump(const Duration(minutes: 1));
    await tester.pump();
    expect(find.text('New incident'), findsOneWidget);
    expect(find.text('רשימת האירועים אינה מעודכנת. נסו שוב.'), findsOneWidget);
  });

  testWidgets('refreshes on resume after an in-flight request completes',
      (tester) async {
    final first = Completer<List<AlertMessage>>();
    var attempts = 0;
    await tester.pumpWidget(
        MaterialApp(home: Scaffold(body: EventTabScreen(loadAlerts: () {
      attempts++;
      return attempts == 1 ? first.future : Future.value([incident('Resumed')]);
    }))));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    first.complete([]);
    await tester.pump();
    await tester.pump();
    expect(attempts, 2);
    expect(find.text('Resumed'), findsOneWidget);
  });

  testWidgets('shows another volunteer handling the event and its distance',
      (tester) async {
    final event = AlertMessage(
      id: 2,
      title: 'Another volunteer is handling this',
      description: '',
      latitude: 32,
      longitude: 34.01,
      status: 'ACCEPTED',
      myAssignmentStatus: 'PENDING',
      assignments: const [AlertAssignment(userId: 9, status: 'ACCEPTED')],
      priority: 'MEDIUM',
      location: 'Test location',
      createdAt: DateTime(2026),
      updatedAt: DateTime(2026),
    );
    await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: EventTabScreen(
      loadAlerts: () async => [event],
      loadCurrentPosition: () async => Position(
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
      ),
    ))));
    await tester.pump();
    expect(find.text('מתנדב/ת אחר/ת מטפל/ת'), findsOneWidget);
    expect(find.textContaining('מרחק ממך:'), findsOneWidget);
  });
}
