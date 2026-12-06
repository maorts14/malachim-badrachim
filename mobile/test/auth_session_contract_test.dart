import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rescue_app/domain/services/api/rest_api_service.dart';
import 'package:rescue_app/domain/services/api/rest_api_models.dart';
import 'package:rescue_app/domain/services/auth_service.dart';
import 'package:rescue_app/managers/storage_manager.dart';

void main() {
  late HttpServer server;
  late List<_Request> requests;
  late FutureOr<_Response> Function(_Request request) respond;

  setUpAll(() async {
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    dotenv.testLoad(
      fileInput: 'API_BASE_URL=http://${server.address.host}:${server.port}',
    );
    unawaited(_serve(server, () => requests, () => respond));
  });

  setUp(() {
    requests = <_Request>[];
    FlutterSecureStorage.setMockInitialValues(<String, String>{});
    AuthService().session.value = false;
  });

  tearDown(() async {
    await RestApiService().flushPendingSessionRevocations();
    await RestApiService().clearTokens();
    AuthService().session.value = false;
  });

  tearDownAll(() => server.close(force: true));

  test('restores a persisted session before an Events request is made',
      () async {
    FlutterSecureStorage.setMockInitialValues(<String, String>{
      StorageManager.jwtRefreshToken: 'valid-refresh',
    });

    respond = (request) {
      if (request.path == '/api/token/refresh/') {
        return _Response.ok(<String, String>{
          'access': 'restored-access',
          'refresh': 'valid-refresh',
        });
      }
      if (request.path == '/api/alerts/') return _Response.ok(<Object>[]);
      return _Response.notFound();
    };

    expect(
      await StorageManager.instance.getJwtRefreshToken(),
      'valid-refresh',
    );
    await AuthService().restoreSession();
    expect(
        RestApiService.baseUrl, 'http://${server.address.host}:${server.port}');
    expect(
      requests.map((request) => request.path),
      <String>['/api/token/refresh/'],
    );
    expect(AuthService().isAuthenticated, isTrue);

    await RestApiService().getAllAlerts();

    expect(
      requests.map((request) => request.path),
      <String>['/api/token/refresh/', '/api/alerts/'],
    );
    expect(requests.last.authorization, 'Bearer restored-access');
  });

  test('refreshes an expired access token once and retries Events', () async {
    respond = (request) {
      if (request.path == '/api/alerts/' &&
          request.authorization == 'Bearer expired-access') {
        return _Response.unauthorized();
      }
      if (request.path == '/api/token/refresh/') {
        return _Response.ok(<String, String>{
          'access': 'renewed-access',
          'refresh': 'valid-refresh',
        });
      }
      if (request.path == '/api/alerts/' &&
          request.authorization == 'Bearer renewed-access') {
        return _Response.ok(<Object>[]);
      }
      return _Response.notFound();
    };

    await RestApiService().setAuthToken(
      access: 'expired-access',
      refresh: 'valid-refresh',
    );
    await RestApiService().getAllAlerts();

    expect(
      requests.map((request) => '${request.method} ${request.path}'),
      <String>[
        'GET /api/alerts/',
        'POST /api/token/refresh/',
        'GET /api/alerts/',
      ],
    );
  });

  test('simultaneous expired requests share one refresh', () async {
    final bothRequests = Completer<void>();
    var expiredRequests = 0;
    var refreshCalls = 0;
    respond = (request) async {
      if (request.path == '/api/alerts/' &&
          request.authorization == 'Bearer expired-access') {
        expiredRequests++;
        if (expiredRequests == 2) bothRequests.complete();
        return _Response.unauthorized();
      }
      if (request.path == '/api/token/refresh/') {
        refreshCalls++;
        await bothRequests.future;
        return _Response.ok(
            {'access': 'renewed-access', 'refresh': 'rotated-refresh'});
      }
      if (request.path == '/api/alerts/' &&
          request.authorization == 'Bearer renewed-access') {
        return _Response.ok(<Object>[]);
      }
      return _Response.notFound();
    };
    await RestApiService()
        .setAuthToken(access: 'expired-access', refresh: 'valid-refresh');
    await Future.wait(
        [RestApiService().getAllAlerts(), RestApiService().getAllAlerts()]);
    expect(refreshCalls, 1);
    expect(
        await StorageManager.instance.getJwtRefreshToken(), 'rotated-refresh');
  });

  test('a late unauthorized response uses the already refreshed token',
      () async {
    final firstRetried = Completer<void>();
    var expiredRequests = 0;
    var refreshCalls = 0;
    respond = (request) async {
      if (request.path == '/api/alerts/' &&
          request.authorization == 'Bearer expired-access') {
        expiredRequests++;
        if (expiredRequests == 2) await firstRetried.future;
        return _Response.unauthorized();
      }
      if (request.path == '/api/token/refresh/') {
        refreshCalls++;
        return _Response.ok(
            {'access': 'renewed-access', 'refresh': 'rotated-refresh'});
      }
      if (request.path == '/api/alerts/' &&
          request.authorization == 'Bearer renewed-access') {
        if (!firstRetried.isCompleted) firstRetried.complete();
        return _Response.ok(<Object>[]);
      }
      return _Response.notFound();
    };
    await RestApiService()
        .setAuthToken(access: 'expired-access', refresh: 'valid-refresh');
    await Future.wait(
        [RestApiService().getAllAlerts(), RestApiService().getAllAlerts()]);
    expect(refreshCalls, 1);
    expect(expiredRequests, 2);
  });

  test('late refresh cannot restore credentials after logout', () async {
    final refreshStarted = Completer<void>();
    final finishRefresh = Completer<void>();
    respond = (request) async {
      if (request.path == '/api/token/refresh/') {
        refreshStarted.complete();
        await finishRefresh.future;
        return _Response.ok(
            {'access': 'late-access', 'refresh': 'late-refresh'});
      }
      if (request.path == '/api/auth/revoke-session/') {
        return const _Response(204, {});
      }
      return _Response.notFound();
    };
    await RestApiService()
        .setAuthToken(access: 'old-access', refresh: 'old-refresh');
    final refresh = RestApiService().refreshAccessToken();
    final expectation =
        expectLater(refresh, throwsA(isA<SessionChangedException>()));
    await refreshStarted.future;
    await RestApiService().logout();
    finishRefresh.complete();
    await expectation;
    expect(RestApiService().accessToken, isNull);
    expect(await StorageManager.instance.getJwtRefreshToken(), isNull);
  });

  test('late refresh cannot overwrite a different signed-in account', () async {
    final refreshStarted = Completer<void>();
    final finishRefresh = Completer<void>();
    respond = (_) async {
      refreshStarted.complete();
      await finishRefresh.future;
      return _Response.ok({'access': 'old-renewed', 'refresh': 'old-rotated'});
    };
    await RestApiService()
        .setAuthToken(access: 'old-access', refresh: 'old-refresh');
    final refresh = RestApiService().refreshAccessToken();
    final expectation =
        expectLater(refresh, throwsA(isA<SessionChangedException>()));
    await refreshStarted.future;
    await RestApiService()
        .setAuthToken(access: 'new-access', refresh: 'new-refresh');
    finishRefresh.complete();
    await expectation;
    expect(RestApiService().accessToken, 'new-access');
    expect(await StorageManager.instance.getJwtRefreshToken(), 'new-refresh');
  });

  test('an old request is not replayed under a new account', () async {
    final requestStarted = Completer<void>();
    final finishRequest = Completer<void>();
    respond = (request) async {
      if (request.path == '/api/alerts/') {
        requestStarted.complete();
        await finishRequest.future;
        return _Response.unauthorized();
      }
      return _Response.notFound();
    };
    await RestApiService()
        .setAuthToken(access: 'old-access', refresh: 'old-refresh');
    final pending = RestApiService().getAllAlerts();
    final expectation = expectLater(pending, throwsA(isA<StateError>()));
    await requestStarted.future;
    await RestApiService()
        .setAuthToken(access: 'new-access', refresh: 'new-refresh');
    finishRequest.complete();
    await expectation;
    expect(
        requests.where((request) => request.path == '/api/alerts/').length, 1);
    expect(requests.where((request) => request.path == '/api/token/refresh/'),
        isEmpty);
    expect(await StorageManager.instance.getJwtRefreshToken(), 'new-refresh');
  });

  test('a failed old restoration does not clear a newer login', () async {
    final refreshStarted = Completer<void>();
    final finishRefresh = Completer<void>();
    respond = (_) async {
      refreshStarted.complete();
      await finishRefresh.future;
      return _Response.unauthorized();
    };
    await RestApiService()
        .setAuthToken(access: 'old-access', refresh: 'old-refresh');
    final restoration = AuthService().restoreSession();
    await refreshStarted.future;
    await RestApiService()
        .setAuthToken(access: 'new-access', refresh: 'new-refresh');
    AuthService().session.value = true;
    finishRefresh.complete();
    await restoration;
    expect(AuthService().isAuthenticated, isTrue);
    expect(await StorageManager.instance.getJwtRefreshToken(), 'new-refresh');
  });

  test(
      'invalid saved credentials leave the user signed out and never load Events',
      () async {
    FlutterSecureStorage.setMockInitialValues(<String, String>{
      StorageManager.jwtRefreshToken: 'invalid-refresh',
    });

    respond = (request) {
      if (request.path == '/api/token/refresh/') {
        return _Response.unauthorized();
      }
      return _Response.notFound();
    };

    await AuthService().restoreSession();

    expect(AuthService().isAuthenticated, isFalse);
    expect(requests.map((request) => request.path),
        <String>['/api/token/refresh/']);
  });

  test('temporary refresh failure preserves credentials for a later retry',
      () async {
    await RestApiService().setAuthToken(
      access: 'saved-access',
      refresh: 'valid-refresh',
    );
    respond = (_) => const _Response(503, {'detail': 'Unavailable'});
    await expectLater(AuthService().restoreSession(),
        throwsA(isA<SessionUnavailableException>()));
    expect(await StorageManager.instance.getJwtRefreshToken(), 'valid-refresh');
    expect(await StorageManager.instance.getJwtAccessToken(), 'saved-access');

    respond = (_) => _Response.ok({
          'access': 'restored-access',
          'refresh': 'valid-refresh',
        });
    await AuthService().restoreSession();
    expect(AuthService().isAuthenticated, isTrue);
    expect(RestApiService().accessToken, 'restored-access');
  });

  test('transient refresh failure does not sign out an active session',
      () async {
    await RestApiService().setAuthToken(
      access: 'expired-access',
      refresh: 'valid-refresh',
    );
    AuthService().session.value = true;
    respond = (request) => request.path == '/api/token/refresh/'
        ? const _Response(503, {'detail': 'Unavailable'})
        : _Response.unauthorized();
    await expectLater(
        RestApiService().getAllAlerts(), throwsA(isA<StateError>()));
    expect(AuthService().isAuthenticated, isTrue);
    expect(await StorageManager.instance.getJwtRefreshToken(), 'valid-refresh');
  });

  test('logout clears local credentials when the server is unavailable',
      () async {
    await RestApiService().setAuthToken(
      access: 'saved-access',
      refresh: 'valid-refresh',
    );
    respond = (_) => const _Response(503, {'detail': 'Unavailable'});
    await RestApiService().logout();
    await RestApiService().flushPendingSessionRevocations();
    expect(await StorageManager.instance.getJwtRefreshToken(), isNull);
    expect(await StorageManager.instance.getJwtAccessToken(), isNull);
    expect(RestApiService().accessToken, isNull);
    expect(await StorageManager.instance.getPendingSessionRevocations(),
        ['valid-refresh']);
  });

  test('queued logout retries without using a later account credential',
      () async {
    var reachable = false;
    respond =
        (_) => reachable ? const _Response(204, {}) : const _Response(503, {});
    await RestApiService()
        .setAuthToken(access: 'old-access', refresh: 'old-refresh');
    await RestApiService().logout();
    await RestApiService().flushPendingSessionRevocations();
    expect(await StorageManager.instance.getPendingSessionRevocations(),
        ['old-refresh']);
    await RestApiService()
        .setAuthToken(access: 'new-access', refresh: 'new-refresh');
    reachable = true;
    await RestApiService().flushPendingSessionRevocations();
    expect(
        await StorageManager.instance.getPendingSessionRevocations(), isEmpty);
    expect(await StorageManager.instance.getJwtRefreshToken(), 'new-refresh');
    final last = requests.last;
    expect(last.path, '/api/auth/revoke-session/');
    expect(last.authorization, isNull);
    expect(jsonDecode(last.body)['refresh'], 'old-refresh');
  });

  test('public account routes do not require a JWT before the request',
      () async {
    respond = (request) {
      if (request.path == '/api/auth/register/') {
        return _Response.ok(<String, String>{
          'access': 'new-access',
          'refresh': 'new-refresh',
        });
      }
      if (request.path == '/api/auth/password-reset/' ||
          request.path == '/api/auth/password-reset/uid/token/') {
        return const _Response(204, <String, String>{});
      }
      return _Response.notFound();
    };

    await RestApiService().register(
      email: 'new@example.com',
      password: 'password123',
    );
    await RestApiService().clearTokens();
    await RestApiService().requestPasswordReset(email: 'new@example.com');
    await RestApiService().confirmPasswordReset(
      uid: 'uid',
      token: 'token',
      password: 'password456',
    );

    expect(
      requests.map((request) => '${request.method} ${request.path}'),
      <String>[
        'POST /api/auth/register/',
        'POST /api/auth/password-reset/',
        'POST /api/auth/password-reset/uid/token/',
      ],
    );
    expect(requests.every((request) => request.authorization == null), isTrue);
  });

  test('location upload includes the captured account identifier', () async {
    respond = (_) => _Response.ok(<String, Object>{});
    await RestApiService().setAccessAuthToken(access: 'test-access');
    await RestApiService().updateCurrentUserLocation(
      latitude: 32,
      longitude: 34,
      capturedAt: DateTime.utc(2026),
      capturedUserId: '42',
    );
    expect(requests.single.path, '/api/user/location/');
    expect(jsonDecode(requests.single.body)['captured_user_id'], '42');
  });

  test('registration classifies server validation and service errors',
      () async {
    respond = (_) => const _Response(400, {
          'email': ['An account with this email already exists.']
        });
    Future<void> signup() async => RestApiService()
        .register(email: 'duplicate@example.test', password: 'password123');
    await expectLater(
        signup(),
        throwsA(isA<RegistrationException>().having((error) => error.failure,
            'failure', RegistrationFailure.duplicateEmail)));
    expect(RestApiService().accessToken, isNull);
    respond = (_) => const _Response(400, {
          'email': ['Enter a valid email address.']
        });
    await expectLater(
        signup(),
        throwsA(isA<RegistrationException>().having((error) => error.failure,
            'failure', RegistrationFailure.invalidEmail)));
    respond = (_) => const _Response(400, {
          'password': ['Ensure this field has at least 8 characters.']
        });
    await expectLater(
        signup(),
        throwsA(isA<RegistrationException>().having((error) => error.failure,
            'failure', RegistrationFailure.invalidPassword)));
    respond = (_) => const _Response(503, {'detail': 'Service unavailable'});
    await expectLater(
        signup(),
        throwsA(isA<RegistrationException>().having((error) => error.failure,
            'failure', RegistrationFailure.unavailable)));
  });

  test('distinguishes an invalid reset link from a server failure', () async {
    respond =
        (_) => const _Response(400, {'detail': 'Invalid password reset link.'});
    await expectLater(
      RestApiService().confirmPasswordReset(
          uid: 'uid', token: 'token', password: 'password123'),
      throwsA(isA<InvalidResetLinkException>()),
    );
    respond = (_) => const _Response(503, {'detail': 'Service unavailable'});
    await expectLater(
      RestApiService().confirmPasswordReset(
          uid: 'uid', token: 'token', password: 'password123'),
      throwsA(isA<StateError>()),
    );
  });

  test('availability conflict exposes server profile from a real HTTP 409',
      () async {
    await RestApiService()
        .setAuthToken(access: 'test-access', refresh: 'test-refresh');
    respond = (_) => const _Response(409, {
          'detail': 'Availability changed',
          'profile': {
            'user_id': 1,
            'is_available': true,
            'availability_revision': 4
          },
        });
    await expectLater(
      RestApiService().updateCurrentUserProfile({
        'is_available': false,
        'captured_user_id': '1',
        'availability_revision': 2,
      }),
      throwsA(isA<AvailabilityConflictException>()
          .having(
              (error) => error.profile['availability_revision'], 'revision', 4)
          .having(
              (error) => error.profile['is_available'], 'availability', true)),
    );
    final body = jsonDecode(requests.single.body) as Map<String, dynamic>;
    expect(body['captured_user_id'], '1');
    expect(body['availability_revision'], 2);
  });

  test('registration reports a connection failure when the server is offline',
      () async {
    await server.close(force: true);
    await expectLater(
      RestApiService()
          .register(email: 'offline@example.test', password: 'password123'),
      throwsA(isA<RegistrationException>().having(
          (error) => error.failure, 'failure', RegistrationFailure.network)),
    );
    expect(RestApiService().accessToken, isNull);
  });
}

Future<void> _serve(
  HttpServer server,
  List<_Request> Function() requests,
  FutureOr<_Response> Function(_Request request) Function() respond,
) async {
  await for (final request in server) {
    unawaited(_handle(request, requests, respond));
  }
}

Future<void> _handle(
  HttpRequest request,
  List<_Request> Function() requests,
  FutureOr<_Response> Function(_Request request) Function() respond,
) async {
  final body = await utf8.decoder.bind(request).join();
  final captured = _Request(
    method: request.method,
    path: request.uri.path,
    authorization: request.headers.value(HttpHeaders.authorizationHeader),
    body: body,
  );
  requests().add(captured);
  final response = await respond()(captured);
  request.response.statusCode = response.statusCode;
  request.response.headers.contentType = ContentType.json;
  request.response.write(jsonEncode(response.body));
  await request.response.close();
}

class _Request {
  const _Request({
    required this.method,
    required this.path,
    required this.authorization,
    required this.body,
  });

  final String method;
  final String path;
  final String? authorization;
  final String body;
}

class _Response {
  const _Response(this.statusCode, this.body);

  factory _Response.ok(Object body) => _Response(200, body);
  factory _Response.unauthorized() =>
      const _Response(401, <String, String>{'detail': 'Unauthorized'});
  factory _Response.notFound() =>
      const _Response(404, <String, String>{'detail': 'Not found'});

  final int statusCode;
  final Object body;
}
