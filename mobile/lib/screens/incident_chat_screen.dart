import 'dart:async';

import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';
import '../domain/routing/deep_link_guard.dart';
import '../domain/services/api/rest_api_service.dart';
import '../models/message.dart';

typedef IncidentMessagesLoader = Future<List<Message>> Function(int eventId);
typedef IncidentMessageSender = Future<void> Function(
    int eventId, String text, String clientMessageId);

class IncidentChatScreen extends StatefulWidget {
  const IncidentChatScreen(
      {super.key,
      required this.eventId,
      required this.eventTitle,
      this.loadMessages,
      this.sendMessage});
  final int eventId;
  final String eventTitle;
  final IncidentMessagesLoader? loadMessages;
  final IncidentMessageSender? sendMessage;

  @override
  State<IncidentChatScreen> createState() => _IncidentChatScreenState();
}

class _IncidentChatScreenState extends State<IncidentChatScreen> {
  final _text = TextEditingController();
  List<Message>? _messages;
  bool _loading = false;
  bool _refreshPending = false;
  bool _sending = false;
  String? _loadError;
  String? _sendError;
  String? _attemptId;
  Timer? _timer;
  bool _allowExit = false;
  bool _confirmingExit = false;
  int? _currentUserId;
  late final Future<bool> Function() _deepLinkGuard = _leaveForDeepLink;

  @override
  void initState() {
    super.initState();
    DeepLinkGuard.confirmLeave = _deepLinkGuard;
    _text.addListener(_draftChanged);
    unawaited(_refresh());
    unawaited(_loadCurrentUser());
    _timer = Timer.periodic(
        const Duration(seconds: 5), (_) => unawaited(_refresh()));
  }

  @override
  void dispose() {
    _timer?.cancel();
    if (identical(DeepLinkGuard.confirmLeave, _deepLinkGuard)) {
      DeepLinkGuard.confirmLeave = null;
    }
    _text.removeListener(_draftChanged);
    _text.dispose();
    super.dispose();
  }

  void _draftChanged() {
    setState(() {});
  }

  Future<void> _loadCurrentUser() async {
    try {
      final profile = await RestApiService().getCurrentUserProfile();
      if (mounted) setState(() => _currentUserId = profile['user_id'] as int?);
    } catch (_) {
      // Messages remain readable if the profile lookup is temporarily unavailable.
    }
  }

  Future<void> _confirmExit() async {
    if (!await _confirmNavigation() || !mounted) return;
    setState(() => _allowExit = true);
    await WidgetsBinding.instance.endOfFrame;
    if (mounted) Navigator.of(context).pop();
  }

  Future<bool> _leaveForDeepLink() async {
    if (!await _confirmNavigation() || !mounted) return false;
    setState(() => _allowExit = true);
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted) return false;
    Navigator.of(context).pop();
    return true;
  }

  Future<bool> _confirmNavigation() async {
    if (_text.text.trim().isEmpty && !_sending) return true;
    if (_confirmingExit) return false;
    _confirmingExit = true;
    final leave = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('לצאת מהשיחה?'),
        content: Text(_sending
            ? 'ההודעה עדיין נשלחת וייתכן שתתקבל גם אם תצאו. טיוטה שלא נשלחה תימחק.'
            : 'ההודעה שכתבתם עדיין לא נשלחה ותימחק אם תצאו.'),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('להישאר')),
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, true),
              child: const Text('לצאת')),
        ],
      ),
    );
    _confirmingExit = false;
    return leave == true && mounted;
  }

  Future<void> _refresh() async {
    if (_loading) {
      _refreshPending = true;
      return;
    }
    _loading = true;
    try {
      final messages = widget.loadMessages != null
          ? await widget.loadMessages!(widget.eventId)
          : (await RestApiService().listMessages(alertId: widget.eventId))
              .map((item) => Message.fromJson(item as Map<String, dynamic>))
              .toList();
      if (mounted) {
        setState(() {
          _messages = messages.reversed.toList();
          _loadError = null;
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() => _loadError = 'לא ניתן לטעון הודעות. נסו שוב.');
      }
    } finally {
      _loading = false;
      if (_refreshPending && mounted) {
        _refreshPending = false;
        unawaited(_refresh());
      }
    }
  }

  Future<void> _send() async {
    final draft = _text.text;
    final text = draft.trim();
    if (text.isEmpty || _sending) return;
    final attemptId = _attemptId ??= const Uuid().v4();
    setState(() {
      _sending = true;
      _sendError = null;
    });
    try {
      if (widget.sendMessage != null) {
        await widget.sendMessage!(widget.eventId, text, attemptId);
      } else {
        await RestApiService().createMessage(
            title: 'Responder update',
            text: text,
            alertId: widget.eventId,
            clientMessageId: attemptId);
      }
      if (mounted) {
        if (_text.text == draft && _attemptId == attemptId) {
          _text.clear();
          _attemptId = null;
        }
        await _refresh();
      }
    } catch (_) {
      if (mounted) setState(() => _sendError = 'שליחת ההודעה נכשלה. נסו שוב.');
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
        canPop: _allowExit || (_text.text.trim().isEmpty && !_sending),
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) unawaited(_confirmExit());
        },
        child: Directionality(
          textDirection: TextDirection.rtl,
          child: Scaffold(
            appBar: AppBar(
                title: Text('שיח האירוע: ${widget.eventTitle}'),
                actions: [
                  IconButton(
                      onPressed: _refresh,
                      icon: const Icon(Icons.refresh),
                      tooltip: 'רענון')
                ]),
            body: Column(children: [
              if (_loadError != null)
                TextButton(onPressed: _refresh, child: Text(_loadError!)),
              if (_sendError != null) Text(_sendError!),
              Expanded(
                  child: _messages == null && _loadError == null
                      ? const Center(child: CircularProgressIndicator())
                      : _messages?.isEmpty != false
                          ? const Center(
                              child: Text('אין הודעות לאירוע עדיין.'))
                          : ListView.builder(
                              itemCount: _messages!.length,
                              itemBuilder: (context, index) {
                                final message = _messages![index];
                                final own = message.sender.id == _currentUserId;
                                final colors = Theme.of(context).colorScheme;
                                return Align(
                                  alignment: own
                                      ? AlignmentDirectional.centerEnd
                                      : AlignmentDirectional.centerStart,
                                  child: Container(
                                    constraints:
                                        const BoxConstraints(maxWidth: 320),
                                    margin: const EdgeInsets.symmetric(
                                        horizontal: 12, vertical: 4),
                                    padding: const EdgeInsets.symmetric(
                                        horizontal: 12, vertical: 9),
                                    decoration: BoxDecoration(
                                      color: own
                                          ? colors.primaryContainer
                                          : colors.surfaceContainerHighest,
                                      borderRadius: BorderRadius.circular(14),
                                    ),
                                    child: Column(
                                      crossAxisAlignment: own
                                          ? CrossAxisAlignment.end
                                          : CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                            own
                                                ? 'את/ה'
                                                : message.sender.username,
                                            style: Theme.of(context)
                                                .textTheme
                                                .labelMedium),
                                        const SizedBox(height: 3),
                                        Text(message.text),
                                      ],
                                    ),
                                  ),
                                );
                              })),
              SafeArea(
                  child: Row(children: [
                Expanded(
                    child: TextField(
                        controller: _text,
                        onChanged: (_) => _attemptId = null,
                        decoration:
                            const InputDecoration(labelText: 'הודעה לצוות'))),
                IconButton(
                    onPressed: _sending ? null : _send,
                    icon: const Icon(Icons.send),
                    tooltip: 'שליחת הודעה'),
              ])),
            ]),
          ),
        ),
      );
}
