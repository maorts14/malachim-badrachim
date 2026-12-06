import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rescue_app/screens/sign_up_screen.dart';
import 'package:rescue_app/domain/services/api/rest_api_models.dart';

void main() {
  for (final (failure, message) in [
    (
      RegistrationFailure.duplicateEmail,
      'כבר קיים חשבון עם כתובת האימייל הזאת. אפשר לנסות להתחבר.'
    ),
    (
      RegistrationFailure.network,
      'לא ניתן להתחבר לשרת. יש לבדוק את החיבור ולנסות שוב.'
    ),
    (
      RegistrationFailure.invalidEmail,
      'כתובת האימייל אינה תקינה. יש לבדוק ולנסות שוב.'
    ),
    (
      RegistrationFailure.unavailable,
      'לא ניתן להירשם כרגע. יש לנסות שוב מאוחר יותר.'
    ),
  ]) {
    testWidgets('registration shows actionable $failure error', (tester) async {
      await tester.pumpWidget(MaterialApp(
        home: SignUpScreen(
            signUp: (_, __) async => throw RegistrationException(failure)),
      ));
      await tester.enterText(
          find.byType(TextFormField).at(0), 'qa@example.test');
      await tester.enterText(find.byType(TextFormField).at(1), 'password123');
      await tester.enterText(find.byType(TextFormField).at(2), 'password123');
      await tester.ensureVisible(find.byType(FilledButton));
      await tester.tap(find.byType(FilledButton));
      await tester.pumpAndSettle();
      expect(find.text(message), findsOneWidget);
      expect(tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
          isNotNull);
    });
  }

  testWidgets('registration rejects passwords shorter than server minimum',
      (tester) async {
    await tester.pumpWidget(const MaterialApp(home: SignUpScreen()));
    await tester.enterText(find.byType(TextFormField).at(0), 'qa@example.test');
    await tester.enterText(find.byType(TextFormField).at(1), '1234567');
    await tester.enterText(find.byType(TextFormField).at(2), '1234567');
    await tester.ensureVisible(find.byType(FilledButton));
    await tester.tap(find.byType(FilledButton));
    await tester.pumpAndSettle();
    expect(find.text('לפחות 8 תווים'), findsOneWidget);
  });
}
