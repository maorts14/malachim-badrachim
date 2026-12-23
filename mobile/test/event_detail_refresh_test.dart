import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:rescue_app/models/alert_message.dart';
import 'package:rescue_app/domain/services/api/rest_api_service.dart';
import 'package:rescue_app/screens/event_detail_screen.dart';

AlertMessage incident(String status, {String assignment = 'ACCEPTED'}) =>
    AlertMessage(
      id: 13,
      title: 'Test incident',
      description: '',
      latitude: 32,
      longitude: 34,
      status: status,
      myAssignmentStatus: assignment,
      priority: 'MEDIUM',
      location: '',
      createdAt: DateTime(2026),
      updatedAt: DateTime(2026),
    );

void main() {
  testWidgets('landscape with large text can scroll incident details into view',
      (tester) async {
    tester.view.physicalSize = const Size(952, 426);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context)
            .copyWith(textScaler: const TextScaler.linear(2)),
        child: child!,
      ),
      home: EventDetailScreen(
          event: incident('DISPATCHED', assignment: 'PENDING')),
    ));
    await tester.drag(find.byType(ListView).first, const Offset(0, -250));
    await tester.pumpAndSettle();
    final location = tester.getRect(find.text('מיקום'));
    final list = tester.getRect(find.byType(ListView).first);
    expect(location.top, greaterThanOrEqualTo(list.top));
    expect(location.bottom, lessThanOrEqualTo(list.bottom));
    expect(tester.takeException(), isNull);
  });

  testWidgets(
      'decline treats subsequent 404 as expected and detects reassignment',
      (tester) async {
    var reassigned = false;
    await tester.pumpWidget(MaterialApp(
        home: EventDetailScreen(
      event: incident('DISPATCHED', assignment: 'PENDING'),
      respondToEvent: (_, response) async {
        expect(response, 'decline');
        return incident('OPEN', assignment: 'DECLINED');
      },
      loadEvent: (_) async {
        if (!reassigned) throw const AlertNotFoundException();
        return incident('DISPATCHED', assignment: 'PENDING');
      },
    )));
    await tester.tap(find.text('לא יכול/ה'));
    await tester.pump();
    await tester.pump();
    expect(find.text('סירבת לאירוע'), findsOneWidget);
    expect(find.text('לא ניתן לעדכן את מצב האירוע. נסו שוב.'), findsNothing);
    reassigned = true;
    await tester.pump(const Duration(seconds: 10));
    await tester.pump();
    expect(find.text('אני מגיע/ה'), findsOneWidget);
  });

  testWidgets('shows coordinates and identifies a missing street address',
      (tester) async {
    final event = AlertMessage.fromJson({
      'id': 24,
      'title': 'Incident with coordinates',
      'description': '',
      'latitude': 31.79,
      'longitude': 35.22,
      'status': 'DISPATCHED',
      'priority': 'HIGH',
    });
    await tester.pumpWidget(MaterialApp(
        home: EventDetailScreen(
      event: event,
      loadCurrentPosition: () async => Position(
        latitude: 31.79,
        longitude: 35.23,
        timestamp: DateTime.utc(2026),
        accuracy: 1,
        altitude: 0,
        altitudeAccuracy: 0,
        heading: 0,
        headingAccuracy: 0,
        speed: 0,
        speedAccuracy: 0,
      ),
    )));
    await tester.pump();
    expect(find.text('כתובת לא צוינה'), findsOneWidget);
    expect(find.text('31.79000, 35.22000'), findsOneWidget);
    expect(find.textContaining('מרחק ממך:'), findsOneWidget);
    expect(find.text('מיקום לא צוין'), findsNothing);
  });

  testWidgets('refreshes an open detail screen after the incident closes',
      (tester) async {
    await tester.pumpWidget(MaterialApp(
        home: EventDetailScreen(
            event: incident('ACCEPTED'),
            loadEvent: (_) async => incident('RESOLVED'))));
    expect(find.text('דיווח הגעה'), findsOneWidget);
    await tester.pump(const Duration(seconds: 10));
    await tester.pump();
    expect(find.text('דיווח הגעה'), findsNothing);
    expect(find.text('טופל'), findsWidgets);
  });

  testWidgets('warns and disables response after refresh failure until retry',
      (tester) async {
    var online = false;
    await tester.pumpWidget(MaterialApp(
        home: EventDetailScreen(
            event: incident('ACCEPTED'),
            loadEvent: (_) async {
              if (!online) throw Exception('offline');
              return incident('CANCELLED');
            })));
    await tester.pump(const Duration(seconds: 10));
    await tester.pump();
    expect(find.text('לא ניתן לעדכן את מצב האירוע. נסו שוב.'), findsOneWidget);
    expect(find.text('דיווח הגעה'), findsNothing);
    online = true;
    await tester.tap(find.text('לא ניתן לעדכן את מצב האירוע. נסו שוב.'));
    await tester.pump();
    expect(find.text('לא ניתן לעדכן את מצב האירוע. נסו שוב.'), findsNothing);
    expect(find.text('בוטל'), findsWidgets);
  });
}
