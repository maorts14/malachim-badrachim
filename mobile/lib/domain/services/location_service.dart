import 'dart:async';

import 'package:geolocator/geolocator.dart';
import 'package:flutter/foundation.dart';

class LocationService {
  StreamSubscription<Position>? _positionSubscription;
  static Future<LocationPermission>? _permissionRequest;

  static Future<LocationPermission> requestPermission() {
    final pending = _permissionRequest;
    if (pending != null) return pending;
    // Android can cancel a permission request without completing the plugin
    // future when another system prompt interrupts it. Allow a later resume to
    // check the current permission and retry instead of blocking indefinitely.
    final request = Geolocator.requestPermission().timeout(
      const Duration(seconds: 10),
      onTimeout: () => LocationPermission.denied,
    );
    _permissionRequest = request;
    return request.whenComplete(() {
      if (identical(_permissionRequest, request)) _permissionRequest = null;
    });
  }

  Future<Position?> startTracking(
      {void Function()? onPermissionGranted,
      void Function(Position position)? onLastKnownPosition}) async {
    final serviceEnabled = await Geolocator.isLocationServiceEnabled();
    if (!serviceEnabled) {
      return null;
    }

    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await requestPermission();
    }
    if (permission == LocationPermission.denied ||
        permission == LocationPermission.deniedForever) {
      return null;
    }

    onPermissionGranted?.call();
    // A cold GPS start can take several seconds. Share a cached device fix
    // straight away when Android has one, then replace it with the fresh fix
    // returned below.
    try {
      final lastKnown = await Geolocator.getLastKnownPosition();
      if (lastKnown != null) onLastKnownPosition?.call(lastKnown);
    } catch (_) {
      // A fresh fix is still requested below when no cached fix is available.
    }
    try {
      return await currentPosition().timeout(const Duration(seconds: 20));
    } on TimeoutException {
      return null;
    }
  }

  Stream<Position> watchPosition() {
    return Geolocator.getPositionStream(
      locationSettings: !kIsWeb &&
              defaultTargetPlatform == TargetPlatform.android
          ? AndroidSettings(
              accuracy: LocationAccuracy.high,
              distanceFilter: 50,
              foregroundNotificationConfig: const ForegroundNotificationConfig(
                notificationTitle: 'שיתוף מיקום פעיל',
                notificationText: 'המיקום משותף עם המוקד בזמן שהזמינות פעילה',
                notificationChannelName: 'שיתוף מיקום',
                setOngoing: true,
              ),
            )
          : const LocationSettings(
              accuracy: LocationAccuracy.high, distanceFilter: 50),
    );
  }

  Future<Position> currentPosition() => Geolocator.getCurrentPosition(
        locationSettings:
            const LocationSettings(accuracy: LocationAccuracy.high),
      );

  Future<void> stopTracking() async {
    await _positionSubscription?.cancel();
  }
}
