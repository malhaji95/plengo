import 'dart:async';
import 'dart:js_interop';
import 'dart:js_interop_unsafe';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:web/web.dart' as web;

import 'browser_host.dart';

BrowserHost? createBrowserHost() => _WebBrowserHost();

/// `web/boot.js` keeps Chromium's `beforeinstallprompt` event in `window.plengoInstallPrompt`
/// (it can fire before Flutter starts) and announces it with a `plengo-installable` event.
class _WebBrowserHost implements BrowserHost {
  _WebBrowserHost() {
    _installable.value = _deferredPrompt != null;
    web.window.addEventListener(
      'plengo-installable',
      ((web.Event _) {
        _installable.value = _deferredPrompt != null;
      }).toJS,
    );
    web.window.addEventListener(
      'appinstalled',
      ((web.Event _) {
        _forgetPrompt();
      }).toJS,
    );
    _coverViewport();
    _updateInsets();
    final update = ((web.Event _) {
      _updateInsets();
    }).toJS;
    web.window.addEventListener('resize', update);
    web.window.addEventListener('orientationchange', update);
    // Safari applies the viewport change asynchronously.
    Timer(const Duration(milliseconds: 300), _updateInsets);
  }

  void _updateInsets() => _insets.value = _readInsets();

  /// Flutter swaps in its own viewport tag without `viewport-fit=cover`; without it Safari reports
  /// no safe-area insets and the installed app's bottom bar sits under the home indicator.
  void _coverViewport() {
    final meta = web.document.querySelector('meta[name="viewport"]');
    if (meta == null) return;
    final content = meta.getAttribute('content') ?? '';
    if (!content.contains('viewport-fit')) meta.setAttribute('content', '$content, viewport-fit=cover');
  }

  final _installable = ValueNotifier<bool>(false);
  final _insets = ValueNotifier<EdgeInsets>(EdgeInsets.zero);
  web.HTMLDivElement? _probe;

  @override
  BrowserFacts get facts {
    final navigator = web.window.navigator;
    bool media(String query) => web.window.matchMedia(query).matches;
    return BrowserFacts(
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints,
      navigatorStandalone: navigator.getProperty<JSAny?>('standalone'.toJS).dartify() == true,
      displayModeStandalone:
          media('(display-mode: standalone)') ||
          media('(display-mode: fullscreen)') ||
          media('(display-mode: minimal-ui)'),
    );
  }

  @override
  String? readLocal(String key) {
    try {
      return web.window.localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  @override
  void writeLocal(String key, String value) {
    try {
      web.window.localStorage.setItem(key, value);
    } catch (_) {
      // Storage blocked (some private modes): the hint may show again next visit.
    }
  }

  @override
  ValueListenable<bool> get installPromptAvailable => _installable;

  JSObject? get _deferredPrompt {
    final prompt = web.window.getProperty<JSAny?>('plengoInstallPrompt'.toJS);
    return prompt.isUndefinedOrNull ? null : prompt as JSObject;
  }

  void _forgetPrompt() {
    web.window.setProperty('plengoInstallPrompt'.toJS, null);
    _installable.value = false;
  }

  @override
  Future<bool> promptInstall() async {
    final prompt = _deferredPrompt;
    if (prompt == null) return false;
    try {
      prompt.callMethod<JSAny?>('prompt'.toJS);
      final choice = await prompt.getProperty<JSPromise<JSObject>>('userChoice'.toJS).toDart;
      return choice.getProperty<JSAny?>('outcome'.toJS).dartify() == 'accepted';
    } catch (_) {
      return false;
    } finally {
      // A deferred prompt can be shown only once.
      _forgetPrompt();
    }
  }

  @override
  ValueListenable<EdgeInsets> get safeAreaInsets => _insets;

  EdgeInsets _readInsets() {
    final body = web.document.body;
    if (body == null) return EdgeInsets.zero;
    final probe = _probe ??= () {
      final el = web.document.createElement('div') as web.HTMLDivElement;
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText =
          'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;'
          'padding:env(safe-area-inset-top) env(safe-area-inset-right) '
          'env(safe-area-inset-bottom) env(safe-area-inset-left)';
      body.appendChild(el);
      return el;
    }();
    final style = web.window.getComputedStyle(probe);
    double px(String side) => double.tryParse(style.getPropertyValue('padding-$side').replaceAll('px', '')) ?? 0;
    return EdgeInsets.fromLTRB(px('left'), px('top'), px('right'), px('bottom'));
  }
}
