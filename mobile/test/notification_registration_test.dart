import 'dart:async';
import 'dart:io';

import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rescue_app/domain/services/api/rest_api_service.dart';
import 'package:rescue_app/domain/services/notification_registration_retry.dart';

void main() {
  late HttpServer server;
  var status = 503;

  setUpAll(() async {
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    dotenv.testLoad(
        fileInput: 'API_BASE_URL=http://${server.address.host}:${server.port}');
    unawaited(server.forEach((request) async {
      await request.drain<void>();
      request.response.statusCode = status;
      await request.response.close();
    }));
  });

  setUp(() async {
    FlutterSecureStorage.setMockInitialValues(<String, String>{});
    await RestApiService()
        .setAuthToken(access: 'qa-access', refresh: 'qa-refresh');
  });

  tearDown(() => RestApiService().clearTokens());
  tearDownAll(() => server.close(force: true));

  test('device registration reports a server failure to its caller', () async {
    status = 503;
    await expectLater(
      RestApiService().registerDevice(
          pushToken: 'qa-token',
          deviceId: 'qa-device',
          platform: 'android',
          deviceModel: ''),
      throwsA(isA<Exception>()),
    );
  });

  test('successful device registration completes', () async {
    status = 204;
    await RestApiService().registerDevice(
        pushToken: 'qa-token',
        deviceId: 'qa-device',
        platform: 'android',
        deviceModel: '');
  });

  test(
      'registration captured before an account switch cannot use the new session',
      () async {
    status = 204;
    final api = RestApiService();
    final oldGeneration = api.sessionGeneration;
    await api.setAuthToken(access: 'other-access', refresh: 'other-refresh');
    await expectLater(
      api.registerDevice(
          pushToken: 'qa-token',
          deviceId: 'qa-device',
          platform: 'android',
          deviceModel: '',
          capturedSessionGeneration: oldGeneration),
      throwsStateError,
    );
  });

  test('a failed registration retries on the same network', () async {
    var attempts = 0;
    final success = Completer<void>();
    final retry = NotificationRegistrationRetry(() async {
      attempts++;
      if (attempts == 1) throw StateError('server unavailable');
      success.complete();
    }, retryInterval: const Duration(milliseconds: 20));
    retry.start();
    await success.future.timeout(const Duration(seconds: 2));
    retry.stop();
    expect(attempts, 2);
  });

  test('a 503 registration is retried and succeeds when the service recovers', () async {
    status = 503;
    var attempts = 0;
    final success = Completer<void>();
    final retry = NotificationRegistrationRetry(() async {
      attempts++;
      try {
        await RestApiService().registerDevice(pushToken: 'qa-token',
            deviceId: 'qa-device', platform: 'android', deviceModel: '');
        success.complete();
      } catch (_) {
        status = 204;
        rethrow;
      }
    }, retryInterval: const Duration(milliseconds: 20));
    retry.start();
    await success.future.timeout(const Duration(seconds: 2));
    retry.stop();
    expect(attempts, 2);
  });

  test('connectivity recovery retries immediately', () async {
    var attempts = 0;
    final success = Completer<void>();
    final retry = NotificationRegistrationRetry(() async {
      attempts++;
      if (attempts == 1) throw StateError('offline');
      success.complete();
    }, retryInterval: const Duration(hours: 1));
    retry.start();
    await Future<void>.delayed(Duration.zero);
    retry.retryNow();
    await success.future.timeout(const Duration(seconds: 2));
    retry.stop();
    expect(attempts, 2);
  });

  test('logout cancels retry and a new session waits for an old attempt',
      () async {
    final oldAttempt = Completer<void>();
    final newAttempt = Completer<void>();
    var attempts = 0;
    final retry = NotificationRegistrationRetry(() {
      attempts++;
      return attempts == 1 ? oldAttempt.future : newAttempt.future;
    }, retryInterval: const Duration(milliseconds: 20));
    retry.start();
    retry.stop();
    await Future<void>.delayed(const Duration(milliseconds: 40));
    expect(attempts, 1);
    retry.start();
    expect(attempts, 1);
    oldAttempt.completeError(StateError('old login failed'));
    await Future<void>.delayed(Duration.zero);
    expect(attempts, 2);
    newAttempt.complete();
    await Future<void>.delayed(Duration.zero);
    retry.stop();
    await Future<void>.delayed(const Duration(milliseconds: 40));
    expect(attempts, 2);
  });
}
