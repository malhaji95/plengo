import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/platform/browser_host.dart';
import '../../shared/ui/ui.dart';

/// Which "install the app" offer the student web shows (docs/web.md, installable web app).
enum InstallHint {
  none,

  /// iPhone/iPad Safari: explain Share → «إضافة إلى الشاشة الرئيسية» (Safari has no install API).
  iosAddToHomeScreen,

  /// Android Chrome: offer the browser's own install dialog (`beforeinstallprompt`).
  androidInstall,
}

/// `localStorage` key set once the student closed the offer or answered the install dialog.
const installHintDismissedKey = 'plengo.installHint.dismissed';

final _iosDevice = RegExp(r'iPhone|iPad|iPod');

/// iOS browsers that are not Safari, and in-app browsers that cannot add to the home screen.
final _notSafari = RegExp(r'CriOS|FxiOS|EdgiOS|OPiOS|OPT/|GSA/|YaBrowser|FBAN|FBAV|Instagram|Line/|Snapchat|Twitter');

bool isIosSafari(BrowserFacts b) {
  final ua = b.userAgent;
  // iPadOS 13+ presents itself as a Mac; only the touch screen gives it away.
  final ios = _iosDevice.hasMatch(ua) || (ua.contains('Macintosh') && b.maxTouchPoints > 1);
  return ios && ua.contains('Safari/') && !_notSafari.hasMatch(ua);
}

bool isAndroid(BrowserFacts b) => b.userAgent.contains('Android');

/// Pure decision: nothing on native builds ([browser] null), once dismissed, or when already running
/// as the installed app; the Safari instructions on iOS; the install dialog on Android once Chrome
/// has offered one.
InstallHint decideInstallHint({
  required BrowserFacts? browser,
  required bool dismissed,
  required bool installPromptAvailable,
}) {
  if (browser == null || dismissed) return InstallHint.none;
  if (browser.navigatorStandalone || browser.displayModeStandalone) return InstallHint.none;
  if (isIosSafari(browser)) return InstallHint.iosAddToHomeScreen;
  if (installPromptAvailable && isAndroid(browser)) return InstallHint.androidInstall;
  return InstallHint.none;
}

/// A small dismissible card above the bottom bar (web only) that offers to install the app.
class InstallHintBanner extends ConsumerStatefulWidget {
  const InstallHintBanner({super.key});

  @override
  ConsumerState<InstallHintBanner> createState() => _InstallHintBannerState();
}

class _InstallHintBannerState extends ConsumerState<InstallHintBanner> {
  bool _dismissed = false;

  void _dismiss(BrowserHost host) {
    host.writeLocal(installHintDismissedKey, '1');
    setState(() => _dismissed = true);
  }

  Future<void> _install(BrowserHost host) async {
    await host.promptInstall();
    if (mounted) _dismiss(host);
  }

  @override
  Widget build(BuildContext context) {
    final host = ref.watch(browserHostProvider);
    if (host == null || _dismissed) return const SizedBox.shrink();
    return ValueListenableBuilder<bool>(
      valueListenable: host.installPromptAvailable,
      builder: (context, installable, _) {
        final hint = decideInstallHint(
          browser: host.facts,
          dismissed: host.readLocal(installHintDismissedKey) == '1',
          installPromptAvailable: installable,
        );
        if (hint == InstallHint.none) return const SizedBox.shrink();
        return _HintCard(
          hint: hint,
          onClose: () => _dismiss(host),
          onInstall: () => unawaited(_install(host)),
        );
      },
    );
  }
}

class _HintCard extends StatelessWidget {
  const _HintCard({required this.hint, required this.onClose, required this.onInstall});

  final InstallHint hint;
  final VoidCallback onClose;
  final VoidCallback onInstall;

  @override
  Widget build(BuildContext context) {
    final s = context.surface;
    final text = TextStyle(fontFamily: PlengoType.family, fontSize: 14, height: 1.5, color: s.ink);
    final ios = hint == InstallHint.iosAddToHomeScreen;
    return Padding(
      key: const Key('installHint'),
      padding: const EdgeInsets.fromLTRB(PlengoSpace.m, PlengoSpace.s, PlengoSpace.m, PlengoSpace.s),
      child: Material(
        color: s.card,
        elevation: 3,
        shadowColor: const Color(0x333C2D0A),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(PlengoRadius.card),
          side: BorderSide(color: s.line),
        ),
        child: Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(PlengoSpace.l, PlengoSpace.m, PlengoSpace.xs, PlengoSpace.m),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(color: PlengoColors.yellow.base, borderRadius: BorderRadius.circular(12)),
                child: const Icon(Icons.add_to_home_screen, color: PlengoColors.ink, size: 22),
              ),
              const SizedBox(width: PlengoSpace.m),
              Expanded(
                child: ios
                    ? Text.rich(
                        TextSpan(
                          style: text,
                          children: [
                            const TextSpan(text: 'ثبّت بلينغو على شاشتك الرئيسية: اضغط زر المشاركة '),
                            WidgetSpan(
                              alignment: PlaceholderAlignment.middle,
                              child: Icon(
                                Icons.ios_share,
                                key: const Key('installHint.shareIcon'),
                                size: 18,
                                color: s.action,
                                semanticLabel: 'زر المشاركة',
                              ),
                            ),
                            const TextSpan(text: ' ثم "إضافة إلى الشاشة الرئيسية"'),
                          ],
                        ),
                      )
                    : Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text('ثبّت بلينغو على هاتفك ليفتح كتطبيق.', style: text),
                          const SizedBox(height: PlengoSpace.s),
                          PlengoButton(
                            key: const Key('installHint.install'),
                            label: 'تثبيت التطبيق',
                            icon: Icons.download_rounded,
                            size: PlengoButtonSize.small,
                            onPressed: onInstall,
                          ),
                        ],
                      ),
              ),
              IconButton(
                key: const Key('installHint.close'),
                tooltip: 'إغلاق',
                icon: Icon(Icons.close, color: s.mute),
                onPressed: onClose,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
