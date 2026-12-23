import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rescue_app/domain/routing/deep_link_guard.dart';
import 'package:rescue_app/models/message.dart';
import 'package:rescue_app/models/message_sender.dart';
import 'package:rescue_app/screens/incident_chat_screen.dart';

void main() {
  testWidgets('shows incident messages and sends an update for that incident',
      (tester) async {
    int? sentEvent;
    String? sentText;
    final messages = [
      Message(
          id: 1,
          sender: const MessageSender(
              id: 2, username: 'Dispatcher', email: '', role: 'manager'),
          title: 'Update',
          text: 'Proceed safely',
          timestamp: DateTime(2026))
    ];
    await tester.pumpWidget(MaterialApp(
        home: IncidentChatScreen(
            eventId: 42,
            eventTitle: 'Incident',
            loadMessages: (_) async => messages,
            sendMessage: (id, text, _) async {
              sentEvent = id;
              sentText = text;
            })));
    await tester.pumpAndSettle();
    expect(find.text('Proceed safely'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'On my way');
    await tester.tap(find.byTooltip('שליחת הודעה'));
    await tester.pumpAndSettle();
    expect(sentEvent, 42);
    expect(sentText, 'On my way');
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text,
        isEmpty);
  });

  testWidgets('preserves a new draft and refreshes after an overlapping load',
      (tester) async {
    final firstLoad = Completer<List<Message>>();
    final send = Completer<void>();
    var loads = 0;
    await tester.pumpWidget(MaterialApp(
        home: IncidentChatScreen(
            eventId: 42,
            eventTitle: 'Incident',
            loadMessages: (_) {
              loads++;
              return loads == 1 ? firstLoad.future : Future.value([]);
            },
            sendMessage: (_, __, ___) => send.future)));
    await tester.enterText(find.byType(TextField), 'First message');
    await tester.tap(find.byTooltip('שליחת הודעה'));
    await tester.pump();
    await tester.enterText(find.byType(TextField), 'Next message');
    send.complete();
    await tester.pump();
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text,
        'Next message');
    firstLoad.complete([]);
    await tester.pumpAndSettle();
    expect(loads, 2);
  });

  testWidgets('finishing a send after leaving the screen does not fail',
      (tester) async {
    final send = Completer<void>();
    await tester.pumpWidget(MaterialApp(
        home: IncidentChatScreen(
            eventId: 42,
            eventTitle: 'Incident',
            loadMessages: (_) async => [],
            sendMessage: (_, __, ___) => send.future)));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Message');
    await tester.tap(find.byTooltip('שליחת הודעה'));
    await tester.pump();
    await tester.pumpWidget(const MaterialApp(home: SizedBox()));
    send.complete();
    await tester.pump();
    expect(tester.takeException(), isNull);
  });

  testWidgets('keeps a send failure and draft visible across refreshes',
      (tester) async {
    var failSend = true;
    final attemptIds = <String>[];
    await tester.pumpWidget(MaterialApp(
        home: IncidentChatScreen(
            eventId: 42,
            eventTitle: 'Incident',
            loadMessages: (_) async => [],
            sendMessage: (_, __, id) async {
              attemptIds.add(id);
              if (failSend) throw Exception('offline');
            })));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Unsent message');
    await tester.tap(find.byTooltip('שליחת הודעה'));
    await tester.pump();
    await tester.pump(const Duration(seconds: 5));
    await tester.pump();
    expect(find.text('שליחת ההודעה נכשלה. נסו שוב.'), findsOneWidget);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text,
        'Unsent message');
    failSend = false;
    await tester.tap(find.byTooltip('שליחת הודעה'));
    await tester.pumpAndSettle();
    expect(find.text('שליחת ההודעה נכשלה. נסו שוב.'), findsNothing);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text,
        isEmpty);
    expect(attemptIds, hasLength(2));
    expect(attemptIds[0], attemptIds[1]);
  });

  testWidgets('editing a failed draft creates a new message ID',
      (tester) async {
    final attemptIds = <String>[];
    await tester.pumpWidget(MaterialApp(
        home: IncidentChatScreen(
            eventId: 42,
            eventTitle: 'Incident',
            loadMessages: (_) async => [],
            sendMessage: (_, __, id) async {
              attemptIds.add(id);
              throw Exception('offline');
            })));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Original');
    await tester.tap(find.byTooltip('שליחת הודעה'));
    await tester.pump();
    await tester.enterText(find.byType(TextField), 'Changed');
    await tester.tap(find.byTooltip('שליחת הודעה'));
    await tester.pump();
    expect(attemptIds, hasLength(2));
    expect(attemptIds[0], isNot(attemptIds[1]));
  });

  testWidgets('back warns before discarding a failed draft', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Builder(
          builder: (context) => Scaffold(
                body: TextButton(
                  onPressed: () =>
                      Navigator.of(context).push(MaterialPageRoute<void>(
                    builder: (_) => IncidentChatScreen(
                      eventId: 42,
                      eventTitle: 'Incident',
                      loadMessages: (_) async => [],
                      sendMessage: (_, __, ___) async =>
                          throw Exception('offline'),
                    ),
                  )),
                  child: const Text('Open chat'),
                ),
              )),
    ));
    await tester.tap(find.text('Open chat'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Unsent message');
    await tester.tap(find.byTooltip('שליחת הודעה'));
    await tester.pumpAndSettle();
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('ההודעה שכתבתם עדיין לא נשלחה ותימחק אם תצאו.'),
        findsOneWidget);
    await tester.tap(find.text('להישאר'));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text,
        'Unsent message');
    await tester.pageBack();
    await tester.pumpAndSettle();
    await tester.tap(find.text('לצאת'));
    await tester.pumpAndSettle();
    expect(find.text('Open chat'), findsOneWidget);
  });

  testWidgets('incoming link asks before discarding an unsent draft',
      (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Builder(
          builder: (context) => Scaffold(
                body: TextButton(
                  onPressed: () =>
                      Navigator.of(context).push(MaterialPageRoute<void>(
                    builder: (_) => IncidentChatScreen(
                      eventId: 42,
                      eventTitle: 'Incident',
                      loadMessages: (_) async => [],
                    ),
                  )),
                  child: const Text('Open chat'),
                ),
              )),
    ));
    await tester.tap(find.text('Open chat'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Unsent message');
    final first = DeepLinkGuard.confirmLeave!();
    await tester.pumpAndSettle();
    await tester.tap(find.text('להישאר'));
    await tester.pumpAndSettle();
    expect(await first, false);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text,
        'Unsent message');
    final second = DeepLinkGuard.confirmLeave!();
    await tester.pumpAndSettle();
    await tester.tap(find.text('לצאת'));
    await tester.pumpAndSettle();
    expect(await second, true);
    await tester.pumpAndSettle();
    expect(find.text('Open chat'), findsOneWidget);
    expect(DeepLinkGuard.confirmLeave, isNull);
  });

  testWidgets('incoming link warns when a send is in flight', (tester) async {
    final send = Completer<void>();
    await tester.pumpWidget(MaterialApp(
        home: IncidentChatScreen(
            eventId: 42,
            eventTitle: 'Incident',
            loadMessages: (_) async => [],
            sendMessage: (_, __, ___) => send.future)));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Sending');
    await tester.tap(find.byTooltip('שליחת הודעה'));
    await tester.pump();
    final confirmation = DeepLinkGuard.confirmLeave!();
    await tester.pumpAndSettle();
    expect(find.textContaining('ייתכן שתתקבל גם אם תצאו'), findsOneWidget);
    await tester.tap(find.text('להישאר'));
    await tester.pumpAndSettle();
    expect(await confirmation, false);
    send.complete();
    await tester.pumpAndSettle();
  });

  testWidgets('back warns that a pending send may still arrive',
      (tester) async {
    final send = Completer<void>();
    await tester.pumpWidget(MaterialApp(
      home: Builder(
          builder: (context) => Scaffold(
                body: TextButton(
                  onPressed: () =>
                      Navigator.of(context).push(MaterialPageRoute<void>(
                    builder: (_) => IncidentChatScreen(
                      eventId: 42,
                      eventTitle: 'Incident',
                      loadMessages: (_) async => [],
                      sendMessage: (_, __, ___) => send.future,
                    ),
                  )),
                  child: const Text('Open chat'),
                ),
              )),
    ));
    await tester.tap(find.text('Open chat'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Sending');
    await tester.tap(find.byTooltip('שליחת הודעה'));
    await tester.pump();
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.textContaining('ייתכן שתתקבל גם אם תצאו'), findsOneWidget);
    await tester.tap(find.text('לצאת'));
    await tester.pumpAndSettle();
    send.complete();
    await tester.pump();
    expect(tester.takeException(), isNull);
    expect(find.text('Open chat'), findsOneWidget);
  });
}
