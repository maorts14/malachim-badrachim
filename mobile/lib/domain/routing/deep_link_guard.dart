/// Allows an active screen to confirm before an incoming link replaces it.
class DeepLinkGuard {
  DeepLinkGuard._();

  static Future<bool> Function()? confirmLeave;
}
