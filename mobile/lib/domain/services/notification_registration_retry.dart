import 'dart:async';

/// Retries push registration while a signed-in session is active.
class NotificationRegistrationRetry {
  NotificationRegistrationRetry(this._register,
      {Duration retryInterval = const Duration(seconds: 30)})
      : _retryInterval = retryInterval;

  final Future<void> Function() _register;
  final Duration _retryInterval;
  Timer? _timer;
  bool _active = false;
  bool _running = false;
  bool _pending = false;
  int _generation = 0;

  void start() {
    if (_active) return;
    _active = true;
    _generation++;
    retryNow();
  }

  void stop() {
    _active = false;
    _generation++;
    _pending = false;
    _timer?.cancel();
    _timer = null;
  }

  void retryNow() {
    if (!_active) return;
    _timer?.cancel();
    _timer = null;
    if (_running) {
      _pending = true;
      return;
    }
    unawaited(_attempt());
  }

  Future<void> _attempt() async {
    _running = true;
    final generation = _generation;
    var failed = false;
    try {
      await _register();
    } catch (_) {
      failed = true;
    } finally {
      _running = false;
      if (_active) {
        if (_pending || generation != _generation) {
          _pending = false;
          retryNow();
        } else if (failed) {
          _timer = Timer(_retryInterval, retryNow);
        }
      }
    }
  }
}
