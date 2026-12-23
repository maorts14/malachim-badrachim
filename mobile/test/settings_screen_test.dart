import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:rescue_app/domain/services/location_service.dart';
import 'package:rescue_app/domain/services/api/rest_api_models.dart';
import 'package:rescue_app/repositories/location_repository.dart';
import 'package:rescue_app/screens/settings_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  void expectStatusColors(WidgetTester tester, String label, Color background,
      Color text, Color dot) {
    final chipText = find.text(label, skipOffstage: false);
    expect(chipText, findsOneWidget);
    expect(tester.widget<Text>(chipText).style?.color, text);
    final chip = find.ancestor(
      of: chipText,
      matching: find.byWidgetPredicate((widget) =>
          widget is Container &&
          widget.decoration is BoxDecoration &&
          (widget.decoration as BoxDecoration).color == background),
    );
    expect(chip, findsOneWidget);
    expect(
        find.descendant(
          of: chip,
          matching: find.byWidgetPredicate((widget) =>
              widget is Container &&
              widget.decoration is BoxDecoration &&
              (widget.decoration as BoxDecoration).shape == BoxShape.circle &&
              (widget.decoration as BoxDecoration).color == dot),
        ),
        findsOneWidget);
  }

  setUp(() {
    dotenv.testLoad(fileInput: 'API_BASE_URL=http://localhost:8004');
    SharedPreferences.setMockInitialValues({});
  });

  testWidgets(
      'offline unavailability displays unsynced warning until retry succeeds',
      (tester) async {
    var online = false;
    final repository = LocationRepository.testing(
      locationService: LocationService(),
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
      updateAvailability: (_, available, revision) async {
        if (!online) throw StateError('offline');
        return {
          'is_available': available,
          'availability_revision': revision + 1
        };
      },
    );
    await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: SettingsScreen(
      locationRepository: repository,
      loadProfile: () async => {
        'display_name': 'QA',
        'phone': '',
        'is_available': true,
        'availability_revision': 0
      },
      notificationPermission: () async => true,
      locationPermission: () async => true,
    ))));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byType(SwitchListTile));
    await tester.tap(find.byType(SwitchListTile));
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
        isFalse);
    expect(find.text('שיתוף המיקום הופסק במכשיר'), findsOneWidget);
    expect(find.text('העדכון למוקד ממתין'), findsOneWidget);
    expect(find.text('ממתין לעדכון', skipOffstage: false), findsOneWidget);
    expect(find.text('המוקד רואה אותך כלא זמין/ה'), findsNothing);
    expect(find.textContaining('ייתכן שבמוקד עדיין רואים אותך כזמין/ה'),
        findsOneWidget);
    expect(tester.widget<SwitchListTile>(find.byType(SwitchListTile)).onChanged,
        isNull);
    await tester.ensureVisible(find.text('ממתין לעדכון', skipOffstage: false));
    await tester.pumpAndSettle();
    expectStatusColors(tester, 'ממתין לעדכון', const Color(0xFFFFF3D6),
        const Color(0xFF805600), const Color(0xFF9A6700));
    online = true;
    await tester.ensureVisible(find.text('נסו שוב'));
    await tester.tap(find.text('נסו שוב'));
    await tester.pumpAndSettle();
    expect(find.text('שיתוף המיקום הופסק במכשיר'), findsNothing);
    await tester.drag(find.byType(ListView), const Offset(0, 500));
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
        isFalse);
    expect(tester.widget<SwitchListTile>(find.byType(SwitchListTile)).onChanged,
        isNotNull);
    await tester.runAsync(() => repository.stopTracking());
  });

  for (final state in <(bool?, String, Color, Color, Color)>[
    (
      true,
      'זמין',
      const Color(0xFFE6F4EE),
      const Color(0xFF0E6F4C),
      const Color(0xFF128A5E)
    ),
    (
      false,
      'לא זמין',
      const Color(0xFFF1F3F5),
      const Color(0xFF49586B),
      const Color(0xFF64748B)
    ),
    (
      null,
      'לא הוגדר',
      const Color(0xFFEAF1F8),
      const Color(0xFF426987),
      const Color(0xFF5A7E9A)
    ),
  ]) {
    testWidgets('availability chip distinguishes ${state.$2}', (tester) async {
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: SettingsScreen(
            loadProfile: () async => {
              'display_name': 'QA volunteer',
              'phone': '',
              'is_available': state.$1,
            },
            notificationPermission: () async => true,
            locationPermission: () async => true,
          ),
        ),
      ));
      await tester.pumpAndSettle();
      expectStatusColors(tester, state.$2, state.$3, state.$4, state.$5);
    });
  }

  testWidgets('conflicting server availability requires explicit confirmation',
      (tester) async {
    var revision = 0;
    final sent = <int>[];
    final repository = LocationRepository.testing(
      locationService: LocationService(),
      currentUserId: () => '1',
      connectivityChanges: const Stream<List<ConnectivityResult>>.empty(),
      loadProfile: () async => {
        'user_id': 1,
        'is_available': true,
        'availability_revision': revision
      },
      updateAvailability: (_, available, expected) async {
        sent.add(expected);
        if (expected == 0) {
          revision = 2;
          throw const AvailabilityConflictException(
              {'user_id': 1, 'is_available': true, 'availability_revision': 2});
        }
        return {
          'user_id': 1,
          'is_available': available,
          'availability_revision': 3
        };
      },
    );
    await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: SettingsScreen(
      locationRepository: repository,
      loadProfile: () async => {
        'user_id': 1,
        'display_name': 'QA',
        'phone': '',
        'is_available': true,
        'availability_revision': 0
      },
      notificationPermission: () async => true,
      locationPermission: () async => true,
    ))));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byType(SwitchListTile));
    await tester.tap(find.byType(SwitchListTile));
    await tester.pumpAndSettle();
    expect(
        find.textContaining('יש לאשר מחדש את כיבוי הזמינות'), findsOneWidget);
    expect(sent, [0]);
    await tester.ensureVisible(find.text('אישור כיבוי'));
    await tester.tap(find.text('אישור כיבוי'));
    await tester.pumpAndSettle();
    expect(sent, [0, 2]);
    expect(find.text('שיתוף המיקום הופסק במכשיר'), findsNothing);
    await tester.runAsync(() => repository.stopTracking());
  });
  Future<void> showAvailableSettings(WidgetTester tester,
      {required Future<bool> Function() locationPermission}) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: SettingsScreen(
          loadProfile: () async => {
            'display_name': 'QA volunteer',
            'phone': '',
            'is_available': true,
          },
          notificationPermission: () async => true,
          locationPermission: locationPermission,
        ),
      ),
    ));
    await tester.pump();
  }

  testWidgets('available with disabled location shows a clear warning',
      (tester) async {
    await showAvailableSettings(tester, locationPermission: () async => false);
    await tester.pumpAndSettle();
    expect(find.text('המוקד רואה אותך כזמין/ה'), findsOneWidget);
    expect(find.text('המיקום אינו משותף'), findsOneWidget);
    expect(
        find.text('המיקום משותף עם המוקד גם כשהאפליקציה ברקע'), findsNothing);
  });

  testWidgets('location checking and failure do not claim sharing is active',
      (tester) async {
    final check = Completer<bool>();
    await showAvailableSettings(tester, locationPermission: () => check.future);
    expect(find.text('בודקים את הרשאות המיקום…'), findsOneWidget);
    expect(find.text('אין אישור שהמיקום משותף. בדקו את הגדרות המכשיר.'),
        findsOneWidget);
    check.completeError(StateError('permission status unavailable'));
    await tester.pumpAndSettle();
    expect(find.text('לא ניתן לבדוק את הרשאות המיקום'), findsOneWidget);
    expect(
        find.text('המיקום משותף עם המוקד גם כשהאפליקציה ברקע'), findsNothing);
  });

  testWidgets('permission alone does not claim a successful location upload',
      (tester) async {
    await showAvailableSettings(tester, locationPermission: () async => true);
    await tester.pumpAndSettle();
    expect(find.text('המוקד רואה אותך כזמין/ה'), findsOneWidget);
    expect(find.text('המיקום אינו משותף'), findsNothing);
    expect(
        find.text('המיקום משותף עם המוקד גם כשהאפליקציה ברקע'), findsNothing);
  });

  testWidgets(
      'failed initial profile load prevents editing until retry succeeds',
      (tester) async {
    var attempts = 0;
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: SettingsScreen(loadProfile: () async {
          attempts++;
          if (attempts == 1) throw StateError('offline');
          return {
            'display_name': 'QA volunteer',
            'phone': '123',
            'is_available': true
          };
        }),
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.text('לא ניתן לטעון את ההגדרות. נסו שוב.'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
    expect(find.byType(SwitchListTile), findsNothing);
    await tester.tap(find.text('לא ניתן לטעון את ההגדרות. נסו שוב.'));
    await tester.pumpAndSettle();
    expect(find.text('QA volunteer'), findsWidgets);
    expect(tester.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
        isTrue);
  });

  testWidgets('warns about disabled notifications even when profile is offline',
      (tester) async {
    var opened = false;
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: SettingsScreen(
          loadProfile: () async => throw StateError('offline'),
          notificationPermission: () async => false,
          openDeviceSettings: () async {
            opened = true;
            return true;
          },
        ),
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.text('התראות כבויות במכשיר'), findsOneWidget);
    await tester.tap(find.text('התראות כבויות במכשיר'));
    await tester.pump();
    expect(opened, isTrue);
  });
}
