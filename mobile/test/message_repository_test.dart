import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:rescue_app/domain/services/api/rest_api_service.dart';
import 'package:rescue_app/models/message.dart';
import 'package:rescue_app/repositories/message_repository.dart';

void main() {
  test('a failed refresh retains the last known messages', () async {
    dotenv.testLoad(fileInput: 'API_BASE_URL=http://localhost:8004');
    var fail = false;
    final message = Message.empty();
    final repository = MessageRepository(
      apiClient: RestApiService(),
      loadMessages: () async {
        if (fail) throw StateError('offline');
        return [message];
      },
    );
    await repository.refreshMessages();
    fail = true;
    await expectLater(repository.refreshMessages(), throwsStateError);
    expect(await repository.messages$.first, [message]);
    await repository.dispose();
  });

  test('a response from a previous session cannot repopulate messages',
      () async {
    dotenv.testLoad(fileInput: 'API_BASE_URL=http://localhost:8004');
    final response = Completer<List<Message>>();
    final repository = MessageRepository(
        apiClient: RestApiService(), loadMessages: () => response.future);
    final refresh = repository.refreshMessages();
    repository.stopPolling();
    response.complete([Message.empty()]);
    await refresh;
    expect(await repository.messages$.first, isEmpty);
    await repository.dispose();
  });
}
