enum RegistrationFailure {
  duplicateEmail,
  invalidEmail,
  invalidPassword,
  network,
  unavailable,
  invalidInput
}

class AvailabilityConflictException implements Exception {
  const AvailabilityConflictException(this.profile);
  final Map<String, dynamic> profile;
}

class RegistrationException implements Exception {
  const RegistrationException(this.failure);
  final RegistrationFailure failure;
}

class InvalidResetLinkException implements Exception {
  const InvalidResetLinkException();
}

class InvalidSessionException implements Exception {
  const InvalidSessionException();
}

class SessionUnavailableException implements Exception {
  const SessionUnavailableException();
}

class SessionChangedException implements Exception {
  const SessionChangedException();
}

class JwtTokens {
  const JwtTokens({required this.access, required this.refresh});

  final String access;
  final String refresh;

  factory JwtTokens.fromJson(Map<String, dynamic> json) {
    return JwtTokens(
      access: json['access'] as String,
      refresh: json['refresh'] as String,
    );
  }

  Map<String, dynamic> toJson() {
    return <String, dynamic>{
      'access': access,
      'refresh': refresh,
    };
  }
}

class UserCoordinate {
  const UserCoordinate({
    required this.id,
    required this.latitude,
    required this.longitude,
    this.username,
    this.displayName,
    this.phone,
    this.role,
    this.locationUpdatedAt,
  });

  final int id;
  final double latitude;
  final double longitude;
  final String? username;
  final String? displayName;
  final String? phone;
  final String? role;
  final DateTime? locationUpdatedAt;

  factory UserCoordinate.fromJson(Map<String, dynamic> json) {
    return UserCoordinate(
      id: (json['id'] as num).toInt(),
      latitude: (json['latitude'] as num).toDouble(),
      longitude: (json['longitude'] as num).toDouble(),
      username: json['username'] as String?,
      displayName: json['display_name'] as String?,
      phone: json['phone'] as String?,
      role: json['role'] as String?,
      locationUpdatedAt: json['location_updated_at'] == null
          ? null
          : DateTime.parse(json['location_updated_at'] as String),
    );
  }
}
