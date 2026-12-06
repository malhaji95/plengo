import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plengo/app/theme.dart';
import 'package:plengo/core/api/api_base_url.dart';
import 'package:plengo/core/platform/browser_host.dart';
import 'package:plengo/core/platform/browser_safe_area.dart';
import 'package:plengo/features/install_hint/install_hint.dart';

const iphoneSafari =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) '
    'Version/18.1 Mobile/15E148 Safari/604.1';
const iphoneChrome =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) '
    'CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1';
const iphoneInstagram =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) '
    'Mobile/15E148 Instagram 357.0.0.25.101';
const ipadSafari =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) '
    'Version/18.1 Safari/605.1.15';
const androidChrome =
    'Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) '
    'Chrome/131.0.0.0 Mobile Safari/537.36';
const desktopChrome =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

class FakeBrowserHost implements BrowserHost {
  FakeBrowserHost(this.facts, {bool installable = false, Map<String, String>? storage})
    : installPromptAvailable = ValueNotifier(installable),
      storage = storage ?? {};

  @override
  BrowserFacts facts;
  final Map<String, String> storage;
  int prompts = 0;

  @override
  final ValueNotifier<bool> installPromptAvailable;

  @override
  final ValueNotifier<EdgeInsets> safeAreaInsets = ValueNotifier(EdgeInsets.zero);

  @override
  String? readLocal(String key) => storage[key];

  @override
  void writeLocal(String key, String value) => storage[key] = value;

  @override
  Future<bool> promptInstall() async {
    prompts++;
    installPromptAvailable.value = false;
    return true;
  }
}

void main() {
  group('decideInstallHint', () {
    InstallHint decide(
      String ua, {
      int touch = 5,
      bool standalone = false,
      bool displayMode = false,
      bool dismissed = false,
      bool installable = false,
    }) => decideInstallHint(
      browser: BrowserFacts(
        userAgent: ua,
        maxTouchPoints: touch,
        navigatorStandalone: standalone,
        displayModeStandalone: displayMode,
      ),
      dismissed: dismissed,
      installPromptAvailable: installable,
    );

    test('never on native builds', () {
      expect(decideInstallHint(browser: null, dismissed: false, installPromptAvailable: true), InstallHint.none);
    });

    test('iPhone and iPad Safari get the Share → Add to Home Screen instructions', () {
      expect(decide(iphoneSafari), InstallHint.iosAddToHomeScreen);
      expect(decide(ipadSafari), InstallHint.iosAddToHomeScreen);
      // A real Mac (no touch screen) is not an iPad.
      expect(decide(ipadSafari, touch: 0), InstallHint.none);
    });

    test('nothing once installed, dismissed, or in browsers that cannot add to the home screen', () {
      expect(decide(iphoneSafari, standalone: true), InstallHint.none);
      expect(decide(iphoneSafari, displayMode: true), InstallHint.none);
      expect(decide(iphoneSafari, dismissed: true), InstallHint.none);
      expect(decide(iphoneChrome), InstallHint.none);
      expect(decide(iphoneInstagram), InstallHint.none);
    });

    test('Android Chrome offers the install dialog only once Chrome made one available', () {
      expect(decide(androidChrome), InstallHint.none);
      expect(decide(androidChrome, installable: true), InstallHint.androidInstall);
      expect(decide(androidChrome, installable: true, displayMode: true), InstallHint.none);
      expect(decide(androidChrome, installable: true, dismissed: true), InstallHint.none);
      expect(decide(desktopChrome, touch: 0, installable: true), InstallHint.none);
    });
  });

  group('InstallHintBanner', () {
    Future<void> pump(WidgetTester tester, BrowserHost? host) async {
      await tester.pumpWidget(
        ProviderScope(
          overrides: [browserHostProvider.overrideWithValue(host)],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: const Directionality(
              textDirection: TextDirection.rtl,
              child: Scaffold(body: Align(alignment: Alignment.bottomCenter, child: InstallHintBanner())),
            ),
          ),
        ),
      );
    }

    testWidgets('is absent on native builds', (tester) async {
      await pump(tester, null);
      expect(find.byKey(const Key('installHint')), findsNothing);
    });

    testWidgets('shows the iOS instructions with the share icon and remembers the dismissal', (tester) async {
      final host = FakeBrowserHost(const BrowserFacts(userAgent: iphoneSafari, maxTouchPoints: 5));
      await pump(tester, host);
      expect(find.byKey(const Key('installHint')), findsOneWidget);
      expect(find.byKey(const Key('installHint.shareIcon')), findsOneWidget);
      expect(find.textContaining('ثبّت بلينغو على شاشتك الرئيسية', findRichText: true), findsOneWidget);
      expect(find.textContaining('إضافة إلى الشاشة الرئيسية', findRichText: true), findsOneWidget);
      expect(find.byKey(const Key('installHint.install')), findsNothing);

      await tester.tap(find.byKey(const Key('installHint.close')));
      await tester.pump();
      expect(find.byKey(const Key('installHint')), findsNothing);
      expect(host.storage[installHintDismissedKey], '1');

      // A later visit with the same storage shows nothing.
      await pump(tester, FakeBrowserHost(host.facts, storage: host.storage));
      expect(find.byKey(const Key('installHint')), findsNothing);
    });

    testWidgets('is hidden in the installed (standalone) app', (tester) async {
      await pump(
        tester,
        FakeBrowserHost(const BrowserFacts(userAgent: iphoneSafari, maxTouchPoints: 5, navigatorStandalone: true)),
      );
      expect(find.byKey(const Key('installHint')), findsNothing);
    });

    testWidgets('on Android appears when Chrome offers installation and opens its dialog', (tester) async {
      final host = FakeBrowserHost(const BrowserFacts(userAgent: androidChrome, maxTouchPoints: 5));
      await pump(tester, host);
      expect(find.byKey(const Key('installHint')), findsNothing);

      host.installPromptAvailable.value = true;
      await tester.pump();
      expect(find.text('تثبيت التطبيق'), findsOneWidget);

      await tester.tap(find.byKey(const Key('installHint.install')));
      await tester.pumpAndSettle();
      expect(host.prompts, 1);
      expect(host.storage[installHintDismissedKey], '1');
      expect(find.byKey(const Key('installHint')), findsNothing);
    });
  });

  group('browser safe area', () {
    test('insets become view padding; the keyboard takes the bottom part of padding', () {
      const mq = MediaQueryData(viewInsets: EdgeInsets.only(bottom: 300));
      final out = withBrowserInsets(mq, const EdgeInsets.only(top: 0, bottom: 34));
      expect(out.viewPadding.bottom, 34);
      expect(out.padding.bottom, 0);
      final noKeyboard = withBrowserInsets(const MediaQueryData(), const EdgeInsets.fromLTRB(47, 0, 47, 21));
      expect(noKeyboard.padding, const EdgeInsets.fromLTRB(47, 0, 47, 21));
    });

    testWidgets('SafeArea keeps content above the home indicator in the installed web app', (tester) async {
      final host = FakeBrowserHost(const BrowserFacts(userAgent: iphoneSafari));
      host.safeAreaInsets.value = const EdgeInsets.only(bottom: 34);
      late EdgeInsets seen;
      await tester.pumpWidget(
        MaterialApp(
          home: BrowserSafeArea(
            host: host,
            child: Builder(
              builder: (context) {
                seen = MediaQuery.paddingOf(context);
                return const SizedBox();
              },
            ),
          ),
        ),
      );
      expect(seen.bottom, 34);
      host.safeAreaInsets.value = EdgeInsets.zero;
      await tester.pump();
      expect(seen.bottom, 0);
    });
  });

  test('an empty API_BASE_URL on web means the page origin (same-origin /api proxy)', () {
    final page = Uri.parse('https://plengo-web.vercel.app/home?x=1');
    expect(resolveApiBaseUrl('', isWeb: true, page: page), 'https://plengo-web.vercel.app');
    expect(resolveApiBaseUrl('/', isWeb: true, page: page), 'https://plengo-web.vercel.app');
    expect(resolveApiBaseUrl('https://api.example.com', isWeb: true, page: page), 'https://api.example.com');
    expect(resolveApiBaseUrl('http://10.0.2.2:4000', isWeb: false, page: page), 'http://10.0.2.2:4000');
  });
}
