import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:rescue_app/repositories/location_repository.dart';

void main() {
  test('extracts the string user_id from a SimpleJWT access token', () {
    final payload = base64Url.encode(utf8.encode(jsonEncode({'user_id': '42'}))).replaceAll('=', '');
    expect(userIdFromAccessToken('header.$payload.signature'), '42');
    expect(userIdFromAccessToken('invalid'), isNull);
    expect(userIdFromAccessToken(null), isNull);
  });
}
