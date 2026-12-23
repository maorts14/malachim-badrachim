import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:livekit_client/livekit_client.dart';
import 'package:rescue_app/domain/services/api/rest_api_service.dart';
import 'package:rescue_app/domain/services/permission_service.dart';

class PttRoomCredentials {
  const PttRoomCredentials({required this.url, required this.token});

  final String url;
  final String token;
}

abstract interface class PttCredentialsProvider {
  Future<PttRoomCredentials> getCredentials(int groupId);
}

abstract interface class PttMicrophonePermission {
  Future<bool> requestMicrophone();
}

abstract interface class PttRoomClient {
  bool get isConnected;
  List<String> get activeSpeakerNames;
  void addListener(VoidCallback listener);
  void removeListener(VoidCallback listener);
  Future<void> connect(PttRoomCredentials credentials);
  Future<void> setMicrophoneEnabled(bool enabled);
  Future<void> disconnect();
  Future<void> dispose();
}

abstract interface class PttRoomClientFactory {
  PttRoomClient create();
}

class PttSession extends ChangeNotifier {
  PttSession({
    required PttCredentialsProvider credentialsProvider,
    required PttMicrophonePermission microphonePermission,
    required PttRoomClientFactory roomFactory,
  })  : _credentialsProvider = credentialsProvider,
        _microphonePermission = microphonePermission,
        _roomFactory = roomFactory;

  factory PttSession.live() => PttSession(
        credentialsProvider: _RestCredentialsProvider(),
        microphonePermission: _PermissionAdapter(),
        roomFactory: _LiveKitRoomFactory(),
      );

  final PttCredentialsProvider _credentialsProvider;
  final PttMicrophonePermission _microphonePermission;
  final PttRoomClientFactory _roomFactory;
  PttRoomClient? _room;
  bool _transmitting = false;
  bool _startingTransmission = false;
  bool _stoppingTransmission = false;
  int _transmissionGeneration = 0;
  int _roomGeneration = 0;
  bool _disposed = false;

  bool get connected => _room?.isConnected ?? false;
  bool get transmitting => _transmitting;
  List<String> get activeSpeakerNames => _room?.activeSpeakerNames ?? const [];

  Future<void> join(int groupId) async {
    if (connected || _disposed) return;
    final generation = ++_roomGeneration;
    await _closeRoom();
    if (_disposed || generation != _roomGeneration) return;
    final room = _roomFactory.create();
    var adopted = false;
    room.addListener(_onRoomChanged);
    try {
      final credentials = await _credentialsProvider.getCredentials(groupId);
      if (_disposed || generation != _roomGeneration) return;
      await room.connect(credentials);
      if (_disposed || generation != _roomGeneration) return;
      await room.setMicrophoneEnabled(false);
      if (_disposed || generation != _roomGeneration) return;
      _room = room;
      adopted = true;
      if (!_disposed) notifyListeners();
    } finally {
      if (!adopted) {
        room.removeListener(_onRoomChanged);
        try {
          await room.disconnect();
        } finally {
          await room.dispose();
        }
      }
    }
  }

  Future<bool> startTransmission() async {
    final room = _room;
    if (room == null ||
        !room.isConnected ||
        _startingTransmission ||
        _stoppingTransmission) {
      return false;
    }
    _startingTransmission = true;
    final generation = ++_transmissionGeneration;
    try {
      if (!await _microphonePermission.requestMicrophone()) return false;
      if (generation != _transmissionGeneration ||
          _room != room ||
          !room.isConnected) {
        return false;
      }
      try {
        await room.setMicrophoneEnabled(true);
      } catch (_) {
        if (_room == room) await leave();
        rethrow;
      }
      if (generation != _transmissionGeneration ||
          _room != room ||
          !room.isConnected) {
        if (_room == room) {
          await _muteOrDisconnect(room);
        }
        return false;
      }
      _transmitting = true;
      if (!_disposed) notifyListeners();
      return true;
    } finally {
      _startingTransmission = false;
    }
  }

  Future<void> stopTransmission() async {
    _transmissionGeneration++;
    if (!_transmitting || _stoppingTransmission) return;
    _stoppingTransmission = true;
    try {
      final room = _room;
      if (room != null) await _muteOrDisconnect(room);
    } finally {
      _transmitting = false;
      _stoppingTransmission = false;
      if (!_disposed) notifyListeners();
    }
  }

  Future<void> _muteOrDisconnect(PttRoomClient room) async {
    try {
      await room.setMicrophoneEnabled(false);
    } catch (_) {
      if (_room == room) await leave();
      rethrow;
    }
  }

  Future<void> leave() async {
    _roomGeneration++;
    await _closeRoom();
  }

  Future<void> _closeRoom() async {
    _transmissionGeneration++;
    final room = _room;
    _room = null;
    _transmitting = false;
    if (room != null) {
      room.removeListener(_onRoomChanged);
      try {
        await room.disconnect();
      } finally {
        await room.dispose();
      }
    }
    if (!_disposed) notifyListeners();
  }

  void _onRoomChanged() {
    if (!connected) {
      _transmissionGeneration++;
      if (_transmitting && !_stoppingTransmission) {
        // The SDK can restore a published track after reconnecting. Mute it
        // now even if the gesture's release event is lost during the outage.
        unawaited(stopTransmission().catchError((Object _) {}));
      }
      _transmitting = false;
    }
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _roomGeneration++;
    _transmissionGeneration++;
    final room = _room;
    _room = null;
    if (room != null) {
      room.removeListener(_onRoomChanged);
      room.disconnect();
      room.dispose();
    }
    super.dispose();
  }
}

class _RestCredentialsProvider implements PttCredentialsProvider {
  final _api = RestApiService();

  @override
  Future<PttRoomCredentials> getCredentials(int groupId) async {
    final credentials = await _api.getPttRoomCredentials(groupId);
    return PttRoomCredentials(
      url: credentials['url'] as String,
      token: credentials['token'] as String,
    );
  }
}

class _PermissionAdapter implements PttMicrophonePermission {
  final _permissions = PermissionService();

  @override
  Future<bool> requestMicrophone() => _permissions.requestMicrophone();
}

class _LiveKitRoomFactory implements PttRoomClientFactory {
  @override
  PttRoomClient create() => _LiveKitRoomClient(Room());
}

class _LiveKitRoomClient implements PttRoomClient {
  _LiveKitRoomClient(this._room);

  final Room _room;

  @override
  bool get isConnected => _room.connectionState == ConnectionState.connected;

  @override
  List<String> get activeSpeakerNames => _room.activeSpeakers
      .where((participant) =>
          participant.identity != _room.localParticipant?.identity)
      .map((participant) => participant.name)
      .toList(growable: false);

  @override
  void addListener(VoidCallback listener) => _room.addListener(listener);

  @override
  void removeListener(VoidCallback listener) => _room.removeListener(listener);

  @override
  Future<void> connect(PttRoomCredentials credentials) =>
      _room.connect(credentials.url, credentials.token);

  @override
  Future<void> setMicrophoneEnabled(bool enabled) async =>
      _room.localParticipant?.setMicrophoneEnabled(enabled);

  @override
  Future<void> disconnect() => _room.disconnect();

  @override
  Future<void> dispose() => _room.dispose();
}
