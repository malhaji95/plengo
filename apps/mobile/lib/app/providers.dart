import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api/api_base_url.dart';
import '../core/api/api_client.dart';
import '../core/api/api_exception.dart';
import '../core/api/generated/export.dart';
import '../core/auth/auth_repository.dart';
import '../core/auth/token_store.dart';
import '../core/config/version.dart';
import '../core/db/app_database.dart';
import '../core/db/open_database.dart';
import '../core/home/home_repository.dart';
import '../core/home/push_messaging.dart';
import '../core/offline/pack_files.dart';
import 'flags.dart';

/// Values fixed for the lifetime of the process, provided by `main`.
class AppEnvironment {
  const AppEnvironment({required this.platform, required this.appVersion});

  /// 'android' | 'ios' | 'web'
  final String platform;
  final String appVersion;

  bool get isWeb => platform == 'web';
}

final appEnvironmentProvider = Provider<AppEnvironment>((ref) => throw UnimplementedError('override in main'));
final tokenStoreProvider = Provider<TokenStore>((ref) => throw UnimplementedError('override in main'));
final databaseProvider = Provider<AppDatabase>((ref) => throw UnimplementedError('override in main'));

/// Whether local storage is only in memory this session (a browser without persistent storage).
final ephemeralStorageProvider = Provider<ValueListenable<bool>>((ref) => ephemeralDatabase);

/// The app's root ScaffoldMessenger: short notices from background work (e.g. «+N نقطة» after a
/// review sync) show on whatever screen is open.
final scaffoldMessengerKeyProvider = Provider<GlobalKey<ScaffoldMessengerState>>(
  (ref) => GlobalKey<ScaffoldMessengerState>(),
);

/// Encrypted pack image files (spec §22.5); `main` provides the real store on Android and iOS.
final packFilesProvider = Provider<PackFileStore>((ref) => MemoryPackFiles());

final apiClientProvider = Provider<ApiClient>((ref) {
  final env = ref.watch(appEnvironmentProvider);
  return ApiClient(
    baseUrl: resolveApiBaseUrl(AppFlags.apiBaseUrl, isWeb: env.isWeb, page: Uri.base),
    tokens: ref.watch(tokenStoreProvider),
    platform: env.platform,
    appVersion: env.appVersion,
    useCookies: env.isWeb,
    onSessionExpired: () => ref.read(authControllerProvider.notifier).sessionExpired(),
    onUpdateRequired: () => ref.read(updateRequiredProvider.notifier).require(),
  );
});

final authRepositoryProvider = Provider<AuthRepository>((ref) {
  return AuthRepository(client: ref.watch(apiClientProvider), platform: ref.watch(appEnvironmentProvider).platform);
});

final homeRepositoryProvider = Provider<HomeRepository>((ref) => HomeRepository(ref.watch(apiClientProvider)));

/// Where push tokens come from; `main` swaps in FCM when the build carries Firebase config.
final pushMessagingProvider = Provider<PushMessaging>((ref) => const NoPushMessaging());

final pushRegistrationProvider = Provider<PushRegistration>((ref) {
  final env = ref.watch(appEnvironmentProvider);
  return PushRegistration(
    ref.watch(pushMessagingProvider),
    ref.watch(homeRepositoryProvider),
    platform: env.platform,
    appVersion: env.appVersion,
  );
});

/// Set when the API answers APP_UPDATE_REQUIRED or the config says this build is too old.
class UpdateRequiredNotifier extends Notifier<bool> {
  @override
  bool build() => false;

  void require() => state = true;
}

final updateRequiredProvider = NotifierProvider<UpdateRequiredNotifier, bool>(UpdateRequiredNotifier.new);

/// Remote config (spec §10.2), or null when it cannot be fetched (offline start must not block).
final remoteConfigProvider = FutureProvider<RemoteConfig?>((ref) async {
  try {
    return (await ref.watch(apiClientProvider).api.config.getConfig()).data;
  } catch (_) {
    return null;
  }
});

/// Riverpod retries a failed provider by itself and shows it as loading meanwhile, so an offline
/// screen kept its skeleton forever instead of its offline state. API errors are not retried
/// automatically: screens offer «إعادة المحاولة», and a returning connection refreshes what matters.
/// Other errors keep Riverpod's default.
Duration? appRetry(int retryCount, Object error) =>
    error is ApiException ? null : ProviderContainer.defaultRetry(retryCount, error);

/// Signed-in student, or null when signed out. Loading while the session is restored.
///
/// Offline start (spec §22): the last profile is kept on the device ([meCacheKey], wiped on logout).
/// When the server cannot be reached at start, the student continues signed in with it and studies
/// downloaded content; [revalidate] checks the session again once the connection returns, and an
/// expired session then signs out as usual.
class AuthController extends AsyncNotifier<Me?> {
  static const meCacheKey = 'auth.me';

  /// The session came from the device's copy and was not confirmed by the server yet.
  bool get offlineSession => _offlineSession;
  bool _offlineSession = false;

  @override
  Future<Me?> build() async {
    await _checkMinimumVersion();
    try {
      final me = await ref.read(authRepositoryProvider).restoreSession();
      _offlineSession = false;
      await _remember(me);
      return me;
    } on ApiException catch (e) {
      if (!_unreachable(e)) rethrow;
      final cached = await _cachedMe();
      if (cached == null) rethrow;
      _offlineSession = true;
      return cached;
    }
  }

  /// No answer from the server (no connection, timeout, or the server is down), as opposed to a refusal.
  static bool _unreachable(ApiException e) =>
      e.code == 'NETWORK_ERROR' || (e.code == 'SERVER_ERROR' && (e.statusCode == null || e.statusCode! >= 500));

  Future<Me?> _cachedMe() async {
    try {
      final raw = await ref.read(databaseProvider).getValue(meCacheKey);
      return raw == null ? null : Me.fromJson(jsonDecode(raw) as Map<String, Object?>);
    } catch (_) {
      return null;
    }
  }

  Future<void> _remember(Me? me) async {
    try {
      final db = ref.read(databaseProvider);
      if (me == null) {
        await (db.delete(db.keyValues)..where((t) => t.key.equals(meCacheKey))).go();
      } else {
        await db.setValue(meCacheKey, jsonEncode(me.toJson()));
      }
    } catch (_) {
      // The copy only helps an offline start; never fail sign-in over it.
    }
  }

  /// After an offline start: asks the server again (when the connection returns). A refused session
  /// signs out; still unreachable keeps the device's copy.
  Future<void> revalidate() async {
    if (!_offlineSession || state.value == null) return;
    try {
      final me = await ref.read(authRepositoryProvider).restoreSession();
      _offlineSession = false;
      await _remember(me);
      state = AsyncData(me);
    } on ApiException catch (_) {
      // Still offline (or the server is down): stay on the device's copy.
    }
  }

  Future<void> _checkMinimumVersion() async {
    final env = ref.read(appEnvironmentProvider);
    final config = await ref.read(remoteConfigProvider.future);
    if (config == null) return; // The server enforces the minimum version anyway.
    final min = switch (env.platform) {
      'ios' => config.minSupportedVersion.ios,
      'web' => config.minSupportedVersion.web,
      _ => config.minSupportedVersion.android,
    };
    if (compareVersions(env.appVersion, min) < 0) ref.read(updateRequiredProvider.notifier).require();
  }

  Future<void> login(String email, String password) async {
    final me = await ref
        .read(authRepositoryProvider)
        .login(email: email, password: password, appVersion: ref.read(appEnvironmentProvider).appVersion);
    _offlineSession = false;
    await _remember(me);
    state = AsyncData(me);
  }

  Future<void> logout() async {
    // Revoke this device's push token while the session can still authenticate the call.
    await ref.read(pushRegistrationProvider).stop();
    await ref.read(authRepositoryProvider).logout();
    await ref.read(databaseProvider).wipe();
    // Pack files go too (§22.5): their key is derived from this device's database key.
    await ref.read(packFilesProvider).deleteAll();
    state = const AsyncData(null);
  }

  /// Deletes the account (spec §33); this device is wiped as on logout. The push token disappears with
  /// the account on the server.
  Future<void> deleteAccount(String password) async {
    await ref.read(authRepositoryProvider).deleteAccount(password);
    await ref.read(pushRegistrationProvider).forget();
    await ref.read(databaseProvider).wipe();
    await ref.read(packFilesProvider).deleteAll();
    state = const AsyncData(null);
  }

  /// Replace the signed-in profile after it changed on the server (e.g. a new placement).
  void setMe(Me me) {
    state = AsyncData(me);
    unawaited(_remember(me));
  }

  void sessionExpired() {
    // The server refused the session: an offline start must not bring it back.
    unawaited(_remember(null));
    _offlineSession = false;
    if (state.value != null) state = const AsyncData(null);
  }

  Future<void> retry() async {
    state = const AsyncLoading();
    state = await AsyncValue.guard(build);
  }
}

final authControllerProvider = AsyncNotifierProvider<AuthController, Me?>(AuthController.new);

/// Appearance settings (spec §25): dark mode and three font-size steps, stored locally.
class AppearanceSettings {
  const AppearanceSettings({this.themeMode = ThemeMode.system, this.fontStep = 1});

  final ThemeMode themeMode;

  /// 0 = small, 1 = normal, 2 = large
  final int fontStep;

  /// Small / normal / large (docs/redesign DECISIONS #16).
  static const fontScales = [0.88, 1.0, 1.16];
  double get textScale => fontScales[fontStep];

  AppearanceSettings copyWith({ThemeMode? themeMode, int? fontStep}) =>
      AppearanceSettings(themeMode: themeMode ?? this.themeMode, fontStep: fontStep ?? this.fontStep);
}

class AppearanceController extends Notifier<AppearanceSettings> {
  static const _themeKey = 'settings.theme_mode';
  static const _fontKey = 'settings.font_step';

  @override
  AppearanceSettings build() {
    unawaited(_load());
    return const AppearanceSettings();
  }

  Future<void> _load() async {
    final db = ref.read(databaseProvider);
    final theme = await db.getValue(_themeKey);
    final font = int.tryParse(await db.getValue(_fontKey) ?? '');
    state = AppearanceSettings(
      themeMode: ThemeMode.values.firstWhere((m) => m.name == theme, orElse: () => ThemeMode.system),
      fontStep: font != null && font >= 0 && font <= 2 ? font : 1,
    );
  }

  Future<void> setThemeMode(ThemeMode mode) async {
    state = state.copyWith(themeMode: mode);
    await ref.read(databaseProvider).setValue(_themeKey, mode.name);
  }

  Future<void> setFontStep(int step) async {
    state = state.copyWith(fontStep: step.clamp(0, 2));
    await ref.read(databaseProvider).setValue(_fontKey, '${state.fontStep}');
  }
}

final appearanceProvider = NotifierProvider<AppearanceController, AppearanceSettings>(AppearanceController.new);
