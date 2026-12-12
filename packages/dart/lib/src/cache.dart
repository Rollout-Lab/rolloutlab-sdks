/// Somewhere to keep the last flags the SDK fetched, so an app that starts offline serves
/// the values it saw last time instead of fallbacks.
///
/// The SDK stores one JSON string. In Flutter, back it with `shared_preferences`:
///
/// ```dart
/// class PrefsFlagCache implements FlagCache {
///   PrefsFlagCache(this.prefs);
///   final SharedPreferences prefs;
///   @override
///   Future<String?> read() async => prefs.getString('rolloutlab.flags');
///   @override
///   Future<void> write(String data) => prefs.setString('rolloutlab.flags', data);
/// }
/// ```
abstract interface class FlagCache {
  /// Returns what was last written, or null.
  Future<String?> read();

  /// Replaces the stored data.
  Future<void> write(String data);
}

/// A [FlagCache] that lives only as long as the process. Useful in tests.
class MemoryFlagCache implements FlagCache {
  String? data;

  @override
  Future<String?> read() async => data;

  @override
  Future<void> write(String data) async => this.data = data;
}
