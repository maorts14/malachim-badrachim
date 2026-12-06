import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rescue_app/screens/home_screen.dart';

void main() {
  for (final scale in [1.0, 1.5, 2.0]) {
    testWidgets(
        'navigation labels fit above the system inset at ${scale}x text',
        (tester) async {
      await tester.binding.setSurfaceSize(const Size(360, 640));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      var selected = -1;
      await tester.pumpWidget(MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(
            textScaler: TextScaler.linear(scale),
            padding: const EdgeInsets.only(bottom: 24),
            viewPadding: const EdgeInsets.only(bottom: 24),
          ),
          child:
              Directionality(textDirection: TextDirection.rtl, child: child!),
        ),
        home: Scaffold(
          bottomNavigationBar: HomeBottomNavigation(
            selectedIndex: 0,
            onSelected: (index) => selected = index,
          ),
        ),
      ));
      await tester.pumpAndSettle();
      for (final label in ['אירועים', 'מפה', 'קשר', 'אנשי קשר', 'הגדרות']) {
        final finder = find.text(label);
        expect(finder, findsOneWidget);
        final box = tester.getRect(finder);
        expect(box.left, greaterThanOrEqualTo(0));
        expect(box.right, lessThanOrEqualTo(360));
        expect(box.bottom, lessThanOrEqualTo(616));
        final tapTarget = tester.getRect(find
            .ancestor(
              of: finder,
              matching: find.byType(InkWell),
            )
            .first);
        expect(tapTarget.width, greaterThanOrEqualTo(48));
        expect(tapTarget.height, greaterThanOrEqualTo(48));
        expect(tapTarget.contains(box.topLeft), isTrue);
        expect(tapTarget.contains(box.bottomRight - const Offset(0.01, 0.01)),
            isTrue);
        final paragraph = tester.renderObject<RenderParagraph>(finder);
        expect(paragraph.didExceedMaxLines, isFalse);
      }
      await tester.tap(find.text('אנשי קשר'));
      expect(selected, 3);
      expect(tester.takeException(), isNull);
    });
  }
}
