import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rescue_app/domain/services/api/rest_api_models.dart';
import 'package:rescue_app/screens/reset_password_screen.dart';

void main() {
  testWidgets('distinguishes an invalid link from a temporary failure',
      (tester) async {
    var invalid = true;
    await tester.pumpWidget(MaterialApp(
        home: ResetPasswordScreen(
            uid: 'test',
            token: 'test',
            resetPassword: (_, __, ___) async {
              if (invalid) throw const InvalidResetLinkException();
              throw StateError('offline');
            })));
    await tester.enterText(find.byType(TextFormField).at(0), 'password123');
    await tester.enterText(find.byType(TextFormField).at(1), 'password123');
    await tester.tap(find.text('עדכון סיסמה'));
    await tester.pumpAndSettle();
    expect(find.text('קישור האיפוס אינו תקין או שפג תוקפו.'), findsOneWidget);
    invalid = false;
    await tester.tap(find.text('עדכון סיסמה'));
    await tester.pumpAndSettle();
    expect(find.text('קישור האיפוס אינו תקין או שפג תוקפו.'), findsNothing);
    expect(find.text('לא ניתן לעדכן את הסיסמה כרגע. בדקו את החיבור ונסו שוב.'),
        findsOneWidget);
    expect(
        tester
            .widget<TextFormField>(find.byType(TextFormField).at(0))
            .controller!
            .text,
        'password123');
  });
}
