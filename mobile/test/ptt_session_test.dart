import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rescue_app/domain/services/ptt_session.dart';
import 'package:rescue_app/screens/ptt_tab_screen.dart';

void main() {
  group('PttSession', () {
    late _FakeCredentials credentials;
    late _FakePermission permission;
    late _FakeRoom room;
    late PttSession session;

    setUp(() {
      credentials = _FakeCredentials();
      permission = _FakePermission();
      room = _FakeRoom();
      session = PttSession(
        credentialsProvider: credentials,
        microphonePermission: permission,
        roomFactory: _FakeRoomFactory(room),
      );
    });

    test('joins with backend credentials and starts muted', () async {
      await session.join(7);

      expect(credentials.requestedGroupId, 7);
      expect(room.connectedUrl, 'ws://livekit.test:7880');
      expect(room.connectedToken, 'ptt-token');
      expect(room.microphoneStates, [false]);
      expect(session.connected, isTrue);
    });

    test('only enables the microphone while permission is granted', () async {
      await session.join(7);
      permission.granted = false;

      expect(await session.startTransmission(), isFalse);
      expect(room.microphoneStates, [false]);
      expect(session.transmitting, isFalse);

      permission.granted = true;
      expect(await session.startTransmission(), isTrue);
      expect(room.microphoneStates, [false, true]);
      expect(session.transmitting, isTrue);

      await session.stopTransmission();
      expect(room.microphoneStates, [false, true, false]);
      expect(session.transmitting, isFalse);
    });

    test('cannot transmit before joining and releases the room on leave',
        () async {
      expect(await session.startTransmission(), isFalse);
      await session.join(7);
      await session.leave();

      expect(room.disconnected, isTrue);
      expect(room.disposed, isTrue);
      expect(session.connected, isFalse);
    });

    test('clears transmitting when the room disconnects unexpectedly',
        () async {
      await session.join(7);
      await session.startTransmission();
      room.dropConnection();
      expect(session.connected, isFalse);
      expect(session.transmitting, isFalse);
      await Future<void>.delayed(Duration.zero);
      expect(room.microphoneStates, [false, true, false]);
    });

    test('mutes a microphone activation completing after connection loss',
        () async {
      await session.join(7);
      room.enablePending = Completer<void>();
      final start = session.startTransmission();
      await Future<void>.delayed(Duration.zero);
      room.dropConnection();
      room.enablePending!.complete();
      expect(await start, isFalse);
      expect(room.microphoneStates, [false, true, false]);
      expect(session.transmitting, isFalse);
    });

    test('closes the room if muting after connection loss fails', () async {
      await session.join(7);
      await session.startTransmission();
      room.failMute = true;
      room.dropConnection();
      await Future<void>.delayed(Duration.zero);
      expect(room.disconnected, isTrue);
      expect(room.disposed, isTrue);
      expect(session.transmitting, isFalse);
    });

    test('release before permission resolves never enables the microphone',
        () async {
      await session.join(7);
      permission.pending = Completer<bool>();
      final start = session.startTransmission();
      await session.stopTransmission();
      permission.pending!.complete(true);
      expect(await start, isFalse);
      expect(room.microphoneStates, [false]);
      expect(session.transmitting, isFalse);
    });

    test(
        'release during microphone activation mutes it when activation completes',
        () async {
      await session.join(7);
      room.enablePending = Completer<void>();
      final start = session.startTransmission();
      await Future<void>.delayed(Duration.zero);
      expect(room.microphoneStates, [false, true]);
      await session.stopTransmission();
      room.enablePending!.complete();
      expect(await start, isFalse);
      expect(room.microphoneStates, [false, true, false]);
      expect(session.transmitting, isFalse);
    });

    test('disconnects the room if muting fails', () async {
      await session.join(7);
      await session.startTransmission();
      room.failMute = true;
      await expectLater(session.stopTransmission(), throwsStateError);
      expect(room.disconnected, isTrue);
      expect(room.disposed, isTrue);
      expect(session.connected, isFalse);
      expect(session.transmitting, isFalse);
    });

    test('disconnects if activation fails after it was requested', () async {
      await session.join(7);
      room.failEnable = true;
      await expectLater(session.startTransmission(), throwsStateError);
      expect(room.disconnected, isTrue);
      expect(room.disposed, isTrue);
      expect(session.connected, isFalse);
    });

    test('leaving while connection is pending closes the late room', () async {
      room.connectPending = Completer<void>();
      final joining = session.join(7);
      await room.connectStarted.future;
      await session.leave();
      room.connectPending!.complete();
      await joining;
      expect(room.disconnected, isTrue);
      expect(room.disposed, isTrue);
      expect(session.connected, isFalse);
    });

    test('disposing while connection is pending closes the late room',
        () async {
      room.connectPending = Completer<void>();
      final joining = session.join(7);
      await room.connectStarted.future;
      session.dispose();
      room.connectPending!.complete();
      await joining;
      expect(room.disconnected, isTrue);
      expect(room.disposed, isTrue);
      expect(session.connected, isFalse);
    });
    testWidgets('backgrounding the PTT screen stops transmission',
        (tester) async {
      await session.join(7);
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: PttTabScreen(
                session: session,
                loadGroups: () async => [
                      {'id': 7, 'name': 'QA', 'members': <int>[]}
                    ])),
      ));
      await tester.pumpAndSettle();
      expect(await session.startTransmission(), isTrue);
      await tester.pump();
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      await tester.pump();
      expect(room.microphoneStates, [false, true, false]);
      expect(session.transmitting, isFalse);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpWidget(const SizedBox());
      session.dispose();
    });

    testWidgets('removing the selected group disconnects its room on refresh',
        (tester) async {
      var groupId = 7;
      await session.join(7);
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: PttTabScreen(
                session: session,
                loadGroups: () async => [
                      {
                        'id': groupId,
                        'name': 'Group $groupId',
                        'members': <int>[]
                      }
                    ])),
      ));
      await tester.pumpAndSettle();
      await session.startTransmission();
      groupId = 8;
      final refresh = tester
          .state<RefreshIndicatorState>(find.byType(RefreshIndicator))
          .show();
      await tester.pumpAndSettle();
      await refresh;
      expect(room.disconnected, isTrue);
      expect(room.disposed, isTrue);
      expect(session.connected, isFalse);
      expect(session.transmitting, isFalse);
      expect(find.text('Group 8'), findsWidgets);
      await tester.pumpWidget(const SizedBox());
      session.dispose();
    });

    testWidgets('unexpected room disconnect refreshes membership',
        (tester) async {
      var groupId = 7;
      await session.join(7);
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: PttTabScreen(
            session: session,
            loadGroups: () async => [
              {'id': groupId, 'name': 'Group $groupId', 'members': <int>[]}
            ],
          ),
        ),
      ));
      await tester.pumpAndSettle();
      groupId = 8;
      room.dropConnection();
      await tester.pumpAndSettle();
      expect(find.text('Group 8'), findsWidgets);
      expect(find.text('Group 7'), findsNothing);
      await tester.pumpWidget(const SizedBox());
      session.dispose();
    });

    testWidgets('connected PTT periodically detects group removal',
        (tester) async {
      var groupId = 7;
      await session.join(7);
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: PttTabScreen(
                session: session,
                loadGroups: () async => [
                      {
                        'id': groupId,
                        'name': 'Group $groupId',
                        'members': <int>[]
                      }
                    ])),
      ));
      await tester.pumpAndSettle();
      groupId = 8;
      await tester.pump(const Duration(seconds: 30));
      await tester.pumpAndSettle();
      expect(room.disconnected, isTrue);
      expect(session.connected, isFalse);
      expect(find.text('Group 8'), findsWidgets);
      await tester.pumpWidget(const SizedBox());
      session.dispose();
    });

    testWidgets('a successful retry clears an earlier microphone warning',
        (tester) async {
      tester.view.physicalSize = const Size(900, 1500);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await session.join(7);
      permission.granted = false;
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: PttTabScreen(
                session: session,
                loadGroups: () async => [
                      {'id': 7, 'name': 'QA', 'members': <int>[]}
                    ])),
      ));
      await tester.pumpAndSettle();
      final button = find.bySemanticsLabel('לחצן דיבור, לחץ והחזק לשידור');
      await tester.ensureVisible(button);
      final denied = await tester.startGesture(tester.getCenter(button));
      await tester.pump(const Duration(milliseconds: 700));
      await tester.pump();
      expect(find.text('נדרשת הרשאת מיקרופון כדי לשדר.'), findsOneWidget);
      await denied.up();
      await tester.pumpAndSettle();
      permission.granted = true;
      final retry = await tester.startGesture(tester.getCenter(button));
      await tester.pump(const Duration(milliseconds: 700));
      await tester.pump();
      expect(find.text('נדרשת הרשאת מיקרופון כדי לשדר.'), findsNothing);
      expect(session.transmitting, isTrue);
      await retry.up();
      await tester.pumpAndSettle();
      expect(session.transmitting, isFalse);
      await tester.pumpWidget(const SizedBox());
      session.dispose();
    });
  });
}

class _FakeCredentials implements PttCredentialsProvider {
  int? requestedGroupId;

  @override
  Future<PttRoomCredentials> getCredentials(int groupId) async {
    requestedGroupId = groupId;
    return const PttRoomCredentials(
      url: 'ws://livekit.test:7880',
      token: 'ptt-token',
    );
  }
}

class _FakePermission implements PttMicrophonePermission {
  bool granted = true;
  Completer<bool>? pending;

  @override
  Future<bool> requestMicrophone() => pending?.future ?? Future.value(granted);
}

class _FakeRoomFactory implements PttRoomClientFactory {
  _FakeRoomFactory(this.room);
  final _FakeRoom room;

  @override
  PttRoomClient create() => room;
}

class _FakeRoom implements PttRoomClient {
  bool _connected = false;
  String? connectedUrl;
  String? connectedToken;
  bool disconnected = false;
  bool disposed = false;
  final List<bool> microphoneStates = [];
  Completer<void>? enablePending;
  Completer<void>? connectPending;
  final connectStarted = Completer<void>();
  bool failMute = false;
  bool failEnable = false;
  void Function()? _listener;

  void dropConnection() {
    _connected = false;
    _listener?.call();
  }

  @override
  List<String> get activeSpeakerNames => const [];

  @override
  bool get isConnected => _connected;

  @override
  void addListener(void Function() listener) => _listener = listener;

  @override
  Future<void> connect(PttRoomCredentials credentials) async {
    connectedUrl = credentials.url;
    connectedToken = credentials.token;
    if (!connectStarted.isCompleted) connectStarted.complete();
    if (connectPending != null) await connectPending!.future;
    _connected = true;
  }

  @override
  Future<void> disconnect() async {
    disconnected = true;
    _connected = false;
  }

  @override
  Future<void> dispose() async => disposed = true;

  @override
  void removeListener(void Function() listener) => _listener = null;

  @override
  Future<void> setMicrophoneEnabled(bool enabled) async {
    microphoneStates.add(enabled);
    if ((enabled && failEnable) || (!enabled && failMute)) {
      throw StateError('microphone failure');
    }
    if (enabled && enablePending != null) await enablePending!.future;
  }
}
