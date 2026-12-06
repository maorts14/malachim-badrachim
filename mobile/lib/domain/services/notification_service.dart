import 'dart:async';
import 'dart:io';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:rescue_app/domain/services/api/rest_api_service.dart';
import 'deeplink_service.dart';
import 'device_service.dart';
import 'notification_registration_retry.dart';

@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {}

const _androidChannel = AndroidNotificationChannel(
  'rescue_alerts',
  'Rescue Alerts',
  description: 'Critical rescue alert notifications',
  importance: Importance.max,
);

class NotificationService {
  NotificationService({
    required DeepLinkService deepLinkService,
    required RestApiService apiClient,
    required DeviceService deviceService,
  })  : _deepLinkService = deepLinkService,
        _apiClient = apiClient,
        _deviceService = deviceService {
    _registrationRetry = NotificationRegistrationRetry(registerCurrentToken);
  }

  final DeepLinkService _deepLinkService;
  final RestApiService _apiClient;
  final DeviceService _deviceService;
  late final NotificationRegistrationRetry _registrationRetry;

  final _localNotifications = FlutterLocalNotificationsPlugin();
  StreamSubscription<RemoteMessage>? _foregroundSub;
  StreamSubscription<RemoteMessage>? _openedSub;
  StreamSubscription<String>? _tokenRefreshSub;
  Future<void>? _initialization;
  bool _initialized = false;
  bool _disposed = false;

  Future<void> initialize() async {
    if (_initialized) return;
    final existing = _initialization;
    if (existing != null) return existing;
    final attempt = _initialize();
    _initialization = attempt;
    try {
      await attempt;
    } finally {
      _initialization = null;
    }
  }

  Future<void> _initialize() async {
    FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);
    await _initLocalNotifications();

    final messaging = FirebaseMessaging.instance;
    await messaging.requestPermission(
      alert: true,
      badge: true,
      sound: true,
    );

    if (_disposed) throw StateError('Notification service disposed.');

    _tokenRefreshSub ??=
        messaging.onTokenRefresh.listen((_) => _registrationRetry.retryNow());
    _foregroundSub ??= FirebaseMessaging.onMessage.listen(
      _handleForegroundMessage,
    );
    _openedSub ??=
        FirebaseMessaging.onMessageOpenedApp.listen(_handleRemoteMessage);
    final initialMessage = await messaging.getInitialMessage();
    if (_disposed) throw StateError('Notification service disposed.');
    if (initialMessage != null) {
      _handleRemoteMessage(initialMessage);
    }
    _initialized = true;
  }

  void setAuthenticated(bool authenticated) {
    if (authenticated) {
      _registrationRetry.start();
    } else {
      _registrationRetry.stop();
    }
  }

  void retryRegistration() => _registrationRetry.retryNow();

  Future<void> registerCurrentToken() async {
    final generation = _apiClient.sessionGeneration;
    await initialize();
    if (Platform.isIOS) {
      await _waitForApnsToken();
    }

    final token = await FirebaseMessaging.instance.getToken();
    if (token != null) {
      await _registerToken(token, generation);
      return;
    }

    throw StateError('FCM token is not available yet.');
  }

  Future<void> _waitForApnsToken() async {
    if (!Platform.isIOS) {
      return;
    }

    for (int i = 0; i < 10; i++) {
      final apnsToken = await FirebaseMessaging.instance.getAPNSToken();
      if (apnsToken != null) {
        debugPrint('APNS token available.');
        return;
      }

      await Future.delayed(const Duration(seconds: 1));
    }

    debugPrint('APNS token not available yet; continuing without throwing.');
  }

  Future<void> _initLocalNotifications() async {
    const androidSettings = AndroidInitializationSettings(
      '@mipmap/ic_launcher',
    );
    const iosSettings = DarwinInitializationSettings(
      requestAlertPermission: true,
      requestBadgePermission: true,
      requestSoundPermission: true,
    );
    await _localNotifications.initialize(
      settings: const InitializationSettings(
          android: androidSettings, iOS: iosSettings),
      onDidReceiveNotificationResponse: (details) {
        if (details.payload != null) {
          _deepLinkService.setPendingRoute(details.payload!);
        }
      },
    );

    if (Platform.isIOS) {
      await _localNotifications
          .resolvePlatformSpecificImplementation<
              IOSFlutterLocalNotificationsPlugin>()
          ?.requestPermissions(alert: true, badge: true, sound: true);
    }

    if (Platform.isAndroid) {
      await _localNotifications
          .resolvePlatformSpecificImplementation<
              AndroidFlutterLocalNotificationsPlugin>()
          ?.createNotificationChannel(_androidChannel);
    }
  }

  Future<void> _registerToken(String token, int generation) async {
    await _apiClient.registerDevice(
      pushToken: token,
      deviceId: await _deviceService.getDeviceId(),
      platform: _deviceService.getPlatform(),
      deviceModel: await _deviceService.getDeviceModel(),
      capturedSessionGeneration: generation,
    );
  }

  void _handleForegroundMessage(RemoteMessage message) {
    final notification = message.notification;
    if (notification == null) return;

    final route = _routeFromData(message.data);
    _localNotifications.show(
      id: notification.hashCode,
      title: notification.title,
      body: notification.body,
      notificationDetails: NotificationDetails(
        android: AndroidNotificationDetails(
          _androidChannel.id,
          _androidChannel.name,
          channelDescription: _androidChannel.description,
          importance: Importance.max,
          priority: Priority.high,
        ),
        iOS: const DarwinNotificationDetails(),
      ),
      payload: route,
    );
  }

  void _handleRemoteMessage(RemoteMessage message) {
    final route = _routeFromData(message.data);
    if (route != null) _deepLinkService.setPendingRoute(route);
  }

  String? _routeFromData(Map<String, dynamic> data) {
    final deepLink = data['deepLink']?.toString();
    if (deepLink != null && deepLink.isNotEmpty) return deepLink;
    return null;
  }

  Future<void> dispose() async {
    _disposed = true;
    _registrationRetry.stop();
    await _foregroundSub?.cancel();
    await _openedSub?.cancel();
    await _tokenRefreshSub?.cancel();
  }
}
