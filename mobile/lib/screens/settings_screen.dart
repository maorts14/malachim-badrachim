import 'dart:async';

import 'package:flutter/material.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:geolocator/geolocator.dart';
import 'package:rescue_app/domain/services/api/rest_api_service.dart';
import 'package:rescue_app/domain/services/api/rest_api_models.dart';
import 'package:rescue_app/repositories/location_repository.dart';

class SettingsScreen extends StatefulWidget {
  const SettingsScreen(
      {super.key,
      this.loadProfile,
      this.notificationPermission,
      this.locationPermission,
      this.openDeviceSettings,
      this.locationRepository});

  final Future<Map<String, dynamic>> Function()? loadProfile;
  final Future<bool> Function()? notificationPermission;
  final Future<bool> Function()? locationPermission;
  final Future<bool> Function()? openDeviceSettings;
  final LocationRepository? locationRepository;

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen>
    with WidgetsBindingObserver {
  final _nameController = TextEditingController();
  final _phoneController = TextEditingController();
  bool _loading = true;
  bool _loaded = false;
  bool _saving = false;
  bool _editingDetails = false;
  bool? _available;
  bool _savingAvailability = false;
  bool? _notificationAllowed;
  bool? _locationAllowed;
  bool _checkingLocation = true;
  int _locationCheckRevision = 0;
  int _availabilityRevision = 0;
  late final LocationRepository _locationRepository;
  bool _wasPendingUnavailable = false;

  void _pendingUnavailableChanged() {
    if (mounted) {
      setState(() {
        _availabilityRevision++;
        final pending = _locationRepository.hasPendingUnavailable;
        if (_wasPendingUnavailable && !pending) _available = false;
        _wasPendingUnavailable = pending;
      });
    }
  }

  @override
  void initState() {
    super.initState();
    _locationRepository = widget.locationRepository ?? LocationRepository();
    _wasPendingUnavailable = _locationRepository.hasPendingUnavailable;
    _locationRepository.pendingUnavailableUserId
        .addListener(_pendingUnavailableChanged);
    _locationRepository.unavailableConflictUserId
        .addListener(_pendingUnavailableChanged);
    WidgetsBinding.instance.addObserver(this);
    _checkNotificationPermission();
    _checkLocationPermission();
    _loadProfile();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _locationRepository.pendingUnavailableUserId
        .removeListener(_pendingUnavailableChanged);
    _locationRepository.unavailableConflictUserId
        .removeListener(_pendingUnavailableChanged);
    _nameController.dispose();
    _phoneController.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _checkNotificationPermission();
      _checkLocationPermission();
    }
  }

  Future<void> _checkLocationPermission() async {
    final revision = ++_locationCheckRevision;
    if (mounted) setState(() => _checkingLocation = true);
    try {
      final allowed =
          await (widget.locationPermission?.call() ?? _deviceLocationAllowed());
      if (mounted && revision == _locationCheckRevision) {
        setState(() {
          _locationAllowed = allowed;
          _checkingLocation = false;
        });
      }
    } catch (_) {
      if (mounted && revision == _locationCheckRevision) {
        setState(() {
          _locationAllowed = null;
          _checkingLocation = false;
        });
      }
    }
  }

  Future<bool> _deviceLocationAllowed() async {
    final enabled = await Geolocator.isLocationServiceEnabled();
    final permission = await Geolocator.checkPermission();
    return enabled &&
        (permission == LocationPermission.always ||
            permission == LocationPermission.whileInUse);
  }

  Future<void> _checkNotificationPermission() async {
    try {
      final allowed = await (widget.notificationPermission?.call() ??
          _deviceNotificationsAllowed());
      if (mounted) setState(() => _notificationAllowed = allowed);
    } catch (_) {
      if (mounted) setState(() => _notificationAllowed = null);
    }
  }

  Future<bool> _deviceNotificationsAllowed() async {
    final status = await Permission.notification.status;
    return status.isGranted || status.isProvisional;
  }

  Future<void> _openNotificationSettings() async {
    final opened =
        await (widget.openDeviceSettings?.call() ?? openAppSettings());
    if (!opened && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('לא ניתן לפתוח את הגדרות המכשיר.')));
    }
  }

  Future<void> _loadProfile() async {
    setState(() => _loading = true);
    final availabilityRevision = _availabilityRevision;
    try {
      final profile = await (widget.loadProfile?.call() ??
          RestApiService().getCurrentUserProfile());
      if (!mounted) return;
      final currentProfile =
          _locationRepository.observeAvailabilityProfile(profile);
      setState(() {
        _nameController.text = profile['display_name'] as String? ?? '';
        _phoneController.text = profile['phone'] as String? ?? '';
        if (availabilityRevision == _availabilityRevision &&
            (currentProfile || profile['availability_revision'] == null)) {
          _available = profile['is_available'] as bool?;
        }
        _loaded = true;
      });
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
              content: Text('לא ניתן לטעון את ההגדרות כרגע. נסו שוב.')),
        );
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _setAvailability(bool value) async {
    _availabilityRevision++;
    setState(() => _savingAvailability = true);
    try {
      if (!value) {
        setState(() => _available = false);
        await _locationRepository.requestUnavailable();
        await _checkLocationPermission();
        return;
      }
      if (!await _locationRepository.canEnableSharing()) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
            content: Text('יש לעדכן קודם את המוקד שהזמינות כובתה.'),
          ));
        }
        return;
      }
      if (value) {
        unawaited(_locationRepository.setSharingEnabled(true).then((_) {
          if (mounted) _checkLocationPermission();
        }).catchError((Object _) {
          if (mounted) {
            ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
              content: Text(
                  'לא ניתן להתחיל לשתף מיקום. בדקו את הרשאות המיקום ונסו שוב.'),
            ));
          }
        }));
      }
      final profile = await _locationRepository.updateAvailability(value);
      if (profile['is_available'] != value) {
        throw StateError('Availability was not saved');
      }
      if (mounted) setState(() => _available = value);
    } on AvailabilityConflictException catch (error) {
      if (value) await _locationRepository.setSharingEnabled(false);
      _locationRepository.observeAvailabilityProfile(error.profile);
      if (mounted) {
        setState(() => _available = error.profile['is_available'] as bool?);
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
          content: Text('הזמינות השתנתה במכשיר אחר. בדקו את המצב ונסו שוב.'),
        ));
      }
    } catch (_) {
      if (value) await _locationRepository.setSharingEnabled(false);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('לא ניתן לעדכן זמינות כרגע. נסו שוב.')),
        );
      }
    } finally {
      if (mounted) setState(() => _savingAvailability = false);
    }
  }

  Future<void> _save() async {
    setState(() => _saving = true);
    try {
      await RestApiService().updateCurrentUserProfile({
        'display_name': _nameController.text.trim(),
        'phone': _phoneController.text.trim(),
      });
      if (!mounted) return;
      setState(() => _editingDetails = false);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('הפרטים נשמרו.')),
      );
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
              content: Text('לא ניתן לשמור את הפרטים כרגע. נסו שוב.')),
        );
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  String get _displayName {
    final name = _nameController.text.trim();
    // Firebase UIDs are implementation identifiers, not responder-facing names.
    return name.isEmpty ? 'מתנדב/ת' : name;
  }

  String get _initials {
    final words = _displayName
        .split(RegExp(r'\s+'))
        .where((word) => word.isNotEmpty)
        .take(2);
    final initials = words.map((word) => word.characters.first).join();
    return initials.isEmpty ? 'מ' : initials;
  }

  @override
  Widget build(BuildContext context) {
    final pendingUnavailable = _locationRepository.hasPendingUnavailable;
    final unavailableConflict = _locationRepository.hasUnavailableConflict;
    final effectiveAvailability = pendingUnavailable ? false : _available;
    return Directionality(
      textDirection: TextDirection.rtl,
      child: RefreshIndicator(
        onRefresh: _loadProfile,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 104),
          children: [
            if (_notificationAllowed == false)
              ListTile(
                leading: const Icon(Icons.notifications_off_outlined),
                title: const Text('התראות כבויות במכשיר'),
                subtitle: const Text(
                    'ייתכן שלא תקבלו התראות על אירועים. פתחו את הגדרות המכשיר כדי להפעיל אותן.'),
                onTap: _openNotificationSettings,
              ),
            if (_loading)
              const Padding(
                  padding: EdgeInsets.all(48),
                  child: Center(child: CircularProgressIndicator()))
            else if (!_loaded)
              Center(
                child: TextButton(
                  onPressed: _loadProfile,
                  child: const Text('לא ניתן לטעון את ההגדרות. נסו שוב.'),
                ),
              )
            else ...[
              _ProfileCard(
                  name: _displayName,
                  phone: _phoneController.text.trim(),
                  initials: _initials,
                  available: effectiveAvailability,
                  pendingUnavailable: pendingUnavailable),
              const SizedBox(height: 24),
              const _SectionTitle('פרטים אישיים'),
              const SizedBox(height: 10),
              _SettingsSurface(
                child: Column(
                  children: [
                    _SettingsRow(
                      icon: Icons.person_outline,
                      title: 'פרטים אישיים',
                      subtitle: _editingDetails
                          ? 'עריכת שם וטלפון'
                          : 'עדכון שם ופרטי התקשרות',
                      trailing: Icon(
                          _editingDetails
                              ? Icons.expand_less
                              : Icons.chevron_left,
                          color: const Color(0xFF8A94A6)),
                      onTap: () =>
                          setState(() => _editingDetails = !_editingDetails),
                    ),
                    AnimatedCrossFade(
                      duration: const Duration(milliseconds: 180),
                      crossFadeState: _editingDetails
                          ? CrossFadeState.showSecond
                          : CrossFadeState.showFirst,
                      firstChild: const SizedBox.shrink(),
                      secondChild: Padding(
                        padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                        child: Column(
                          children: [
                            TextField(
                              controller: _nameController,
                              textAlign: TextAlign.right,
                              onChanged: (_) => setState(() {}),
                              decoration: _inputDecoration(
                                  'שם מלא', Icons.person_outline),
                            ),
                            const SizedBox(height: 12),
                            TextField(
                              controller: _phoneController,
                              textAlign: TextAlign.right,
                              keyboardType: TextInputType.phone,
                              decoration: _inputDecoration(
                                  'טלפון', Icons.phone_outlined),
                            ),
                            const SizedBox(height: 16),
                            SizedBox(
                              width: double.infinity,
                              child: FilledButton(
                                onPressed: _saving ? null : _save,
                                style: FilledButton.styleFrom(
                                    backgroundColor: const Color(0xFF128A5E),
                                    padding: const EdgeInsets.symmetric(
                                        vertical: 13)),
                                child: Text(_saving ? 'שומר…' : 'שמירת פרטים'),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 24),
              const _SectionTitle('זמינות לאירועים'),
              _SettingsSurface(
                child: SwitchListTile(
                  title: const Text('זמין/ה לשיבוץ'),
                  subtitle: Text(pendingUnavailable
                      ? 'העדכון למוקד ממתין'
                      : effectiveAvailability == null
                          ? 'טרם הוגדרה זמינות'
                          : effectiveAvailability
                              ? 'המוקד רואה אותך כזמין/ה'
                              : 'המוקד רואה אותך כלא זמין/ה'),
                  value: effectiveAvailability ?? false,
                  onChanged: _savingAvailability || pendingUnavailable
                      ? null
                      : _setAvailability,
                ),
              ),
              if (pendingUnavailable)
                ListTile(
                  leading: const Icon(Icons.sync_problem),
                  title: const Text('שיתוף המיקום הופסק במכשיר'),
                  subtitle: Text(unavailableConflict
                      ? 'הזמינות השתנתה במוקד או שלא ניתן לאמת אותה. יש לאשר מחדש את כיבוי הזמינות.'
                      : 'עדכון הזמינות למוקד ממתין לחיבור. ייתכן שבמוקד עדיין רואים אותך כזמין/ה.'),
                  trailing: TextButton(
                    onPressed: _savingAvailability
                        ? null
                        : () async {
                            setState(() => _savingAvailability = true);
                            final synced = unavailableConflict
                                ? await _locationRepository
                                    .confirmPendingUnavailable()
                                : await _locationRepository
                                    .retryPendingUnavailable();
                            if (!mounted) return;
                            setState(() => _savingAvailability = false);
                            if (!synced) {
                              ScaffoldMessenger.of(this.context).showSnackBar(
                                  const SnackBar(
                                      content: Text(
                                          'עדכון הזמינות עדיין ממתין לחיבור.')));
                            }
                          },
                    child:
                        Text(unavailableConflict ? 'אישור כיבוי' : 'נסו שוב'),
                  ),
                ),
              if (effectiveAvailability == true &&
                  !_checkingLocation &&
                  _locationAllowed == false)
                ListTile(
                  leading: const Icon(Icons.location_disabled),
                  title: const Text('המיקום אינו משותף'),
                  subtitle: const Text(
                      'יש להפעיל שירותי מיקום ולאשר הרשאת מיקום בהגדרות המכשיר.'),
                  onTap: _openNotificationSettings,
                ),
              if (effectiveAvailability == true &&
                  (_checkingLocation || _locationAllowed == null))
                ListTile(
                  leading: const Icon(Icons.location_searching),
                  title: Text(_checkingLocation
                      ? 'בודקים את הרשאות המיקום…'
                      : 'לא ניתן לבדוק את הרשאות המיקום'),
                  subtitle: const Text(
                      'אין אישור שהמיקום משותף. בדקו את הגדרות המכשיר.'),
                  onTap: _checkingLocation ? null : _openNotificationSettings,
                ),
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 8),
                child: Text(
                    'כשהזמינות פעילה והרשאות המיקום מאפשרות זאת, האפליקציה מנסה לשתף מיקום גם ברקע ותופיע התראה. כיבוי הזמינות מפסיק את השיתוף.'),
              ),
              const SizedBox(height: 24),
              const _SectionTitle('התראות'),
              const SizedBox(height: 10),
              const _SettingsSurface(
                child: Column(
                  children: [
                    _SettingsRow(
                        icon: Icons.notifications_none,
                        title: 'התראות דחיפה',
                        subtitle: 'מנוהלות לפי הרשאות המכשיר',
                        trailing:
                            Icon(Icons.info_outline, color: Color(0xFF8A94A6))),
                    Divider(height: 1, color: Color(0xFFE7E8E2)),
                    _SettingsRow(
                        icon: Icons.volume_up_outlined,
                        title: 'צליל התראה',
                        subtitle: 'צליל המכשיר מוגדר בהגדרות המערכת',
                        trailing: Icon(Icons.open_in_new,
                            color: Color(0xFF8A94A6), size: 19)),
                  ],
                ),
              ),
              const SizedBox(height: 24),
              const _SectionTitle('מידע'),
              const SizedBox(height: 10),
              const _SettingsSurface(
                child: Column(
                  children: [
                    _SettingsRow(
                        icon: Icons.location_on_outlined,
                        title: 'שיתוף מיקום',
                        subtitle: 'תלוי בזמינות ובהרשאות המיקום',
                        trailing:
                            Icon(Icons.info_outline, color: Color(0xFF8A94A6))),
                    Divider(height: 1, color: Color(0xFFE7E8E2)),
                    _SettingsRow(
                        icon: Icons.privacy_tip_outlined,
                        title: 'פרטיות והרשאות',
                        subtitle: 'מיקום והתראות ניתנים לשליטה במכשיר',
                        trailing:
                            Icon(Icons.chevron_left, color: Color(0xFF8A94A6))),
                  ],
                ),
              ),
              const SizedBox(height: 28),
              const Center(
                  child: Text('מלאכים בדרכים · גרסה 4.2.0',
                      style:
                          TextStyle(color: Color(0xFF8A94A6), fontSize: 12))),
            ],
          ],
        ),
      ),
    );
  }

  InputDecoration _inputDecoration(String label, IconData icon) =>
      InputDecoration(
        labelText: label,
        prefixIcon: Icon(icon, color: const Color(0xFF5A677D)),
        filled: true,
        fillColor: const Color(0xFFF6F7F4),
        border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: const BorderSide(color: Color(0xFFE7E8E2))),
        enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: const BorderSide(color: Color(0xFFE7E8E2))),
      );
}

class _ProfileCard extends StatelessWidget {
  const _ProfileCard(
      {required this.name,
      required this.phone,
      required this.initials,
      required this.available,
      required this.pendingUnavailable});
  final String name;
  final String phone;
  final String initials;
  final bool? available;
  final bool pendingUnavailable;

  @override
  Widget build(BuildContext context) => _SettingsSurface(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            children: [
              CircleAvatar(
                  radius: 28,
                  backgroundColor: const Color(0xFFE6F4EE),
                  child: Text(initials,
                      style: const TextStyle(
                          color: Color(0xFF0E6F4C),
                          fontWeight: FontWeight.bold,
                          fontSize: 18))),
              const SizedBox(width: 16),
              Expanded(
                  child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                    Text(name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                            color: Color(0xFF16233A),
                            fontSize: 17,
                            fontWeight: FontWeight.bold)),
                    const SizedBox(height: 2),
                    Text(phone.isEmpty ? 'השלם/י פרטי התקשרות' : phone,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                            color: Color(0xFF5A677D), fontSize: 13))
                  ])),
              _StatusChip(
                  pendingUnavailable
                      ? 'ממתין לעדכון'
                      : available == null
                          ? 'לא הוגדר'
                          : available!
                              ? 'זמין'
                              : 'לא זמין',
                  pending: pendingUnavailable,
                  available: available),
            ],
          ),
        ),
      );
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
      padding: const EdgeInsets.only(right: 4),
      child: Text(text,
          style: const TextStyle(
              color: Color(0xFF16233A),
              fontWeight: FontWeight.bold,
              fontSize: 15)));
}

class _SettingsSurface extends StatelessWidget {
  const _SettingsSurface({required this.child});
  final Widget child;
  @override
  Widget build(BuildContext context) => Material(
      color: Colors.white,
      borderRadius: BorderRadius.circular(16),
      elevation: 4,
      shadowColor: const Color(0x3316233A),
      child: ClipRRect(borderRadius: BorderRadius.circular(16), child: child));
}

class _SettingsRow extends StatelessWidget {
  const _SettingsRow(
      {required this.icon,
      required this.title,
      required this.subtitle,
      required this.trailing,
      this.onTap});
  final IconData icon;
  final String title;
  final String subtitle;
  final Widget trailing;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) => InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(children: [
            Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(
                    color: const Color(0xFFE6F4EE),
                    borderRadius: BorderRadius.circular(10)),
                child: Icon(icon, color: const Color(0xFF128A5E))),
            const SizedBox(width: 12),
            Expanded(
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                  Text(title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                          color: Color(0xFF16233A),
                          fontWeight: FontWeight.w600,
                          fontSize: 15)),
                  const SizedBox(height: 2),
                  Text(subtitle,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                          color: Color(0xFF5A677D), fontSize: 12))
                ])),
            const SizedBox(width: 8),
            trailing,
          ]),
        ),
      );
}

class _StatusChip extends StatelessWidget {
  const _StatusChip(this.text,
      {required this.pending, required this.available});
  final String text;
  final bool pending;
  final bool? available;
  @override
  Widget build(BuildContext context) {
    final Color background;
    final Color foreground;
    final Color dot;
    if (pending) {
      background = const Color(0xFFFFF3D6);
      foreground = const Color(0xFF805600);
      dot = const Color(0xFF9A6700);
    } else if (available == true) {
      background = const Color(0xFFE6F4EE);
      foreground = const Color(0xFF0E6F4C);
      dot = const Color(0xFF128A5E);
    } else if (available == false) {
      background = const Color(0xFFF1F3F5);
      foreground = const Color(0xFF49586B);
      dot = const Color(0xFF64748B);
    } else {
      background = const Color(0xFFEAF1F8);
      foreground = const Color(0xFF426987);
      dot = const Color(0xFF5A7E9A);
    }
    return Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
        decoration: BoxDecoration(
            color: background, borderRadius: BorderRadius.circular(20)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Container(
              width: 7,
              height: 7,
              decoration: BoxDecoration(shape: BoxShape.circle, color: dot)),
          const SizedBox(width: 5),
          Text(text,
              style: TextStyle(
                  color: foreground, fontSize: 12, fontWeight: FontWeight.bold))
        ]));
  }
}
