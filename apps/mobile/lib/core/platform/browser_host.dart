import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'browser.dart';

/// What the web build knows about the browser page it runs in (spec §24). Native builds have none.
@immutable
class BrowserFacts {
  const BrowserFacts({
    required this.userAgent,
    this.maxTouchPoints = 0,
    this.navigatorStandalone = false,
    this.displayModeStandalone = false,
  });

  final String userAgent;

  /// iPadOS reports a desktop Mac user agent; touch points tell the two apart.
  final int maxTouchPoints;

  /// Safari's `navigator.standalone`: true when opened from the home screen.
  final bool navigatorStandalone;

  /// `display-mode: standalone` (or fullscreen/minimal-ui): the installed web app is running.
  final bool displayModeStandalone;
}

/// Browser services the web build uses for its installed-app (PWA) behaviour.
abstract class BrowserHost {
  BrowserFacts get facts;

  /// `localStorage`, tolerating browsers that block it.
  String? readLocal(String key);
  void writeLocal(String key, String value);

  /// True while Chromium's `beforeinstallprompt` event is held and can be shown.
  ValueListenable<bool> get installPromptAvailable;

  /// Shows the browser's install dialog; true when the student accepted.
  Future<bool> promptInstall();

  /// CSS `env(safe-area-inset-*)`: the notch and home indicator of an installed iPhone web app.
  /// Flutter web reports no system padding, so the app applies these itself.
  ValueListenable<EdgeInsets> get safeAreaInsets;
}

/// Null on Android and iOS builds.
final browserHostProvider = Provider<BrowserHost?>((ref) => createBrowserHost());
