import 'dart:math' as math;

import 'package:flutter/widgets.dart';

import 'browser_host.dart';

/// Adds the browser's safe-area insets to [MediaQuery] padding (web only). Flutter web always
/// reports zero padding, so without this an installed iPhone web app (`viewport-fit=cover`) would
/// draw the bottom bar under the home indicator. Every `SafeArea` in the app then works as on iOS.
class BrowserSafeArea extends StatelessWidget {
  const BrowserSafeArea({super.key, required this.host, required this.child});

  final BrowserHost? host;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final host = this.host;
    if (host == null) return child;
    return ValueListenableBuilder<EdgeInsets>(
      valueListenable: host.safeAreaInsets,
      child: child,
      builder: (context, insets, child) {
        if (insets == EdgeInsets.zero) return child!;
        final mq = MediaQuery.of(context);
        return MediaQuery(data: withBrowserInsets(mq, insets), child: child!);
      },
    );
  }
}

/// [insets] become view padding; padding gives up the part the on-screen keyboard covers, as on
/// native platforms.
MediaQueryData withBrowserInsets(MediaQueryData mq, EdgeInsets insets) {
  EdgeInsets maxOf(EdgeInsets a, EdgeInsets b) => EdgeInsets.fromLTRB(
    math.max(a.left, b.left),
    math.max(a.top, b.top),
    math.max(a.right, b.right),
    math.max(a.bottom, b.bottom),
  );
  final viewPadding = maxOf(mq.viewPadding, insets);
  final keyboard = mq.viewInsets;
  final padding = EdgeInsets.fromLTRB(
    math.max(0, viewPadding.left - keyboard.left),
    math.max(0, viewPadding.top - keyboard.top),
    math.max(0, viewPadding.right - keyboard.right),
    math.max(0, viewPadding.bottom - keyboard.bottom),
  );
  return mq.copyWith(viewPadding: viewPadding, padding: padding);
}
