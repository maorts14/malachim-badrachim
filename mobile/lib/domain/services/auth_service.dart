import 'package:flutter/foundation.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:rescue_app/domain/services/api/rest_api_service.dart';
import 'package:rescue_app/domain/services/api/rest_api_models.dart';
import 'package:rescue_app/domain/services/device_service.dart';
import 'package:rescue_app/managers/storage_manager.dart';

class AuthService {
  AuthService._() {
    _apiClient.onSessionExpired = () => session.value = false;
  }

  static final AuthService _instance = AuthService._();
  factory AuthService() => _instance;

  final RestApiService _apiClient = RestApiService();
  final ValueNotifier<bool> session = ValueNotifier<bool>(false);

  bool get isAuthenticated => session.value;

  Future<void> restoreSession() async {
    final refresh = await StorageManager.instance.getJwtRefreshToken();
    if (refresh == null || refresh.isEmpty) return;
    try {
      await _apiClient.refreshAccessToken(refreshToken: refresh);
      session.value = true;
    } on InvalidSessionException {
      await _apiClient.clearTokens();
      session.value = false;
    } on SessionChangedException {
      // A newer login or logout owns the current session.
    }
  }

  Future<void> signIn({required String email, required String password}) async {
    await _apiClient.obtainToken(username: email, password: password);
    session.value = true;
  }

  Future<void> signUp({
    required String email,
    required String password,
    String fullName = '',
  }) async {
    await _apiClient.register(
        email: email, password: password, fullName: fullName);
    session.value = true;
  }

  Future<void> signOut() async {
    try {
      try {
        await _apiClient.unregisterDevice(await DeviceService().getDeviceId());
      } catch (_) {
        // Sign-out must remain possible without network access.
      }
      try {
        await FirebaseMessaging.instance.deleteToken();
      } catch (_) {
        // Token deletion may fail offline; registration transfers it on next sign-in.
      }
      await _apiClient.logout();
    } finally {
      session.value = false;
    }
  }
}
