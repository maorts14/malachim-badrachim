import 'package:rescue_app/domain/services/api/rest_api_models.dart';

class UserDetails {
  final int id;
  final int userId;
  final String username;
  final String displayName;
  final String phone;
  final String role;
  final String email;
  final double? latitude;
  final double? longitude;
  final bool? isAvailable;
  final bool isActive;
  final DateTime? locationUpdatedAt;

  UserDetails({
    required this.id,
    required this.userId,
    required this.username,
    this.displayName = '',
    this.phone = '',
    required this.role,
    required this.email,
    this.latitude,
    this.longitude,
    this.isAvailable,
    this.isActive = true,
    this.locationUpdatedAt,
  });

  factory UserDetails.fromJson(Map<String, dynamic> json) {
    return UserDetails(
      id: json['id'] as int,
      userId: json['user_id'] as int? ?? json['id'] as int,
      username: json['username'] as String,
      displayName: json['display_name'] as String? ?? '',
      phone: json['phone'] as String? ?? '',
      role: json['role'] as String,
      email: json['email'] as String,
      latitude: (json['latitude'] as num?)?.toDouble(),
      longitude: (json['longitude'] as num?)?.toDouble(),
      isAvailable: json['is_available'] as bool?,
      isActive: json['is_active'] as bool? ?? true,
      locationUpdatedAt: json['location_updated_at'] == null
          ? null
          : DateTime.parse(json['location_updated_at'] as String),
    );
  }

  UserCoordinate get coordinates {
    return UserCoordinate(
      id: userId,
      latitude: (latitude != null) ? (latitude ?? 0) : 0.0,
      longitude: (longitude != null) ? (longitude ?? 0) : 0.0,
      username: username,
      displayName: displayName,
      phone: phone,
      role: role,
      locationUpdatedAt: locationUpdatedAt,
    );
  }
}

List<UserCoordinate> activeUserCoordinates(
  Iterable<UserDetails> users, {
  DateTime? now,
}) {
  final visibleAt = (now ?? DateTime.now()).toUtc();
  return users
      .where((user) =>
          user.isActive &&
          user.isAvailable == true &&
          user.latitude != null &&
          user.longitude != null &&
          user.locationUpdatedAt != null &&
          !user.locationUpdatedAt!.toUtc().isAfter(visibleAt) &&
          visibleAt.difference(user.locationUpdatedAt!.toUtc()) <=
              const Duration(minutes: 5))
      .map((user) => user.coordinates)
      .toList(growable: false);
}
