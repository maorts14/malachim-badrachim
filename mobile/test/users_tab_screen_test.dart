import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rescue_app/models/user_details.dart';
import 'package:rescue_app/screens/users_tab_screen.dart';

void main() {
  testWidgets(
      'keeps contacts with a warning after a failed refresh and retries',
      (tester) async {
    var offline = false;
    final contact = UserDetails.fromJson({
      'id': 2,
      'username': 'volunteer@example.test',
      'display_name': 'Dana Cohen',
      'email': 'volunteer@example.test',
      'role': 'user',
    });
    await tester.pumpWidget(MaterialApp(
      home: UsersTabScreen(
        loadContacts: () async {
          if (offline) throw Exception('offline');
          return [contact];
        },
        loadCurrentUser: () async => {'username': 'other@example.test'},
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Dana Cohen'), findsOneWidget);

    offline = true;
    await tester.drag(find.byType(ListView), const Offset(0, 400));
    await tester.pumpAndSettle();
    expect(find.text('Dana Cohen'), findsOneWidget);
    expect(
        find.text('לא ניתן לעדכן אנשי קשר. המידע המוצג עשוי להיות לא מעודכן.'),
        findsOneWidget);

    offline = false;
    await tester.tap(find.text('ניסיון חוזר'));
    await tester.pumpAndSettle();
    expect(find.text('Dana Cohen'), findsOneWidget);
    expect(
        find.text('לא ניתן לעדכן אנשי קשר. המידע המוצג עשוי להיות לא מעודכן.'),
        findsNothing);
  });

  testWidgets('initial failure does not imply an empty contacts list',
      (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: UsersTabScreen(
        loadContacts: () async => throw Exception('offline'),
        loadCurrentUser: () async => {'username': 'other@example.test'},
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.text('לא ניתן לטעון אנשי קשר כרגע.'), findsOneWidget);
    expect(find.text('0 אנשי קשר'), findsNothing);
    expect(find.text('לא נמצאו אנשי קשר'), findsNothing);
  });

  testWidgets('disabled account is never shown as available', (tester) async {
    final contact = UserDetails.fromJson({
      'id': 3,
      'username': 'inactive@example.test',
      'display_name': 'Disabled person',
      'email': 'inactive@example.test',
      'role': 'user',
      'is_active': false,
      'is_available': true,
      'latitude': 32.0,
      'longitude': 34.0,
    });
    await tester.pumpWidget(MaterialApp(
      home: UsersTabScreen(
        loadContacts: () async => [contact],
        loadCurrentUser: () async => {'username': 'other@example.test'},
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Disabled person'), findsOneWidget);
    expect(find.text('חשבון מושבת'), findsOneWidget);
    expect(find.text('זמין'), findsNothing);
  });

  test('map coordinates exclude disabled or unlocated accounts', () {
    UserDetails user(int id, {required bool active, double? latitude}) =>
        UserDetails.fromJson({
          'id': id,
          'username': 'user$id',
          'email': '',
          'role': 'user',
          'is_active': active,
          'is_available': true,
          'latitude': latitude,
          'longitude': 34.0,
          'location_updated_at': DateTime.now().toUtc().toIso8601String(),
        });
    final users = [
      user(1, active: true, latitude: 32),
      user(2, active: false, latitude: 32),
      user(3, active: true),
    ];
    expect(activeUserCoordinates(users).map((user) => user.id), [1]);
  });

  testWidgets('shows and searches a saved display name and translated role',
      (tester) async {
    final contact = UserDetails.fromJson({
      'id': 2,
      'username': 'volunteer@example.test',
      'display_name': 'Dana Cohen',
      'email': 'volunteer@example.test',
      'role': 'user',
    });
    await tester.pumpWidget(MaterialApp(
      home: UsersTabScreen(
        loadContacts: () async => [contact],
        loadCurrentUser: () async => {'username': 'other@example.test'},
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Dana Cohen'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'cohen');
    await tester.pump();
    expect(find.text('Dana Cohen'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'מתנדב');
    await tester.pump();
    expect(find.text('Dana Cohen'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'not found');
    await tester.pump();
    expect(find.text('לא נמצאו אנשי קשר'), findsOneWidget);
  });
}
