import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

/// How a label fits its box: the font size, the text to draw (with a word-level «…» when it had to be
/// cut) and whether even that could not avoid breaking a word.
typedef TextFit = ({double fontSize, String text, bool fits});

final _space = RegExp(r'\s+');

/// The largest font size from [style]'s down to [minFontSize] at which [text] wraps only at spaces
/// (every word fits [maxWidth] on its own) in at most [maxLines] lines and, when given, at most
/// [maxHeight] high. When nothing fits at [minFontSize], the trailing words give way to «…» (word
/// level). With [shrinkFirst] the font shrinks before the text takes another line. `fits` is false only when even that fails (one word wider than the box at the minimum,
/// or the text taller than [maxHeight] at the minimum).
TextFit fitText(
  String text, {
  required TextStyle style,
  required double maxWidth,
  int? maxLines,
  double? maxHeight,
  double minFontSize = 10,
  TextScaler textScaler = TextScaler.noScaling,
  TextDirection textDirection = TextDirection.rtl,
  TextAlign textAlign = TextAlign.center,
  bool shrinkFirst = false,
}) {
  final base = style.fontSize ?? 14;
  final min = minFontSize > base ? base : minFontSize;
  final words = text.trim().split(_space).where((w) => w.isNotEmpty).toList();
  if (words.isEmpty || !maxWidth.isFinite) return (fontSize: base, text: text, fits: true);
  // A hair of slack so a word measured alone never wraps when laid out with the others.
  final width = maxWidth - 0.5;

  TextPainter painter(String t, double size, {int? lines}) => TextPainter(
    text: TextSpan(
      text: t,
      style: style.copyWith(fontSize: size),
    ),
    textDirection: textDirection,
    textAlign: textAlign,
    textScaler: textScaler,
    maxLines: lines,
  );

  bool wordsFit(List<String> ws, double size) {
    for (final w in ws) {
      final p = painter(w, size)..layout();
      final wide = p.width > width;
      p.dispose();
      if (wide) return false;
    }
    return true;
  }

  bool fits(String t, List<String> ws, double size, {int? lines = -1}) {
    final most = lines == -1 ? maxLines : lines;
    if (!wordsFit(ws, size)) return false;
    final p = painter(t, size)..layout(maxWidth: width);
    final ok = (most == null || p.computeLineMetrics().length <= most) && (maxHeight == null || p.height <= maxHeight);
    p.dispose();
    return ok;
  }

  final sizes = <double>[for (var s = base; s > min; s -= 1) s, min];
  // With [shrinkFirst], fewer lines win over a larger font: one line at any size, then two…
  for (final lines in shrinkFirst && maxLines != null ? [for (var l = 1; l <= maxLines; l++) l] : [maxLines]) {
    for (final size in sizes) {
      if (fits(text, words, size, lines: lines)) return (fontSize: size, text: text, fits: true);
    }
  }
  // Last resort: drop whole words from the end.
  for (var k = words.length - 1; k >= 1; k--) {
    final kept = words.take(k).toList();
    final cut = '${kept.join(' ')}…';
    if (fits(cut, [...kept.take(k - 1), '${kept.last}…'], min)) return (fontSize: min, text: cut, fits: true);
  }
  return (fontSize: min, text: text, fits: false);
}

/// A label that never splits a word across lines: it wraps only at spaces, in at most [maxLines]
/// lines, shrinking its font (down to [minFontSize]) until the longest word fits on one line, and
/// only then cuts trailing words with «…». Screen readers get the whole [text]. It reports intrinsic
/// sizes, so it works inside [IntrinsicHeight] and the like.
class FitText extends StatelessWidget {
  const FitText(
    this.text, {
    super.key,
    this.style,
    this.maxLines = 1,
    this.minFontSize = 10,
    this.textAlign,
    this.textDirection,
    this.semanticsLabel,
    this.shrinkFirst = false,
  });

  final String text;
  final TextStyle? style;
  final int maxLines;

  /// Shrink the font to stay on fewer lines before wrapping (segments: «عدة دروس» on one line).
  final bool shrinkFirst;
  final double minFontSize;
  final TextAlign? textAlign;
  final TextDirection? textDirection;
  final String? semanticsLabel;

  @override
  Widget build(BuildContext context) {
    final defaults = DefaultTextStyle.of(context);
    final merged = defaults.style.merge(style);
    final align = textAlign ?? defaults.textAlign ?? TextAlign.start;
    final m = _Measure(
      text: text,
      style: merged,
      maxLines: maxLines,
      minFontSize: minFontSize,
      scaler: MediaQuery.textScalerOf(context),
      direction: textDirection ?? Directionality.of(context),
      align: align,
      shrinkFirst: shrinkFirst,
    );
    return _FitLayoutBuilder(
      measure: m,
      builder: (context, box) {
        final fit = m.fit(box.maxWidth);
        return Text(
          fit.text,
          style: merged.copyWith(fontSize: fit.fontSize),
          maxLines: maxLines,
          softWrap: fit.fits,
          overflow: TextOverflow.ellipsis,
          textAlign: align,
          textDirection: textDirection,
          semanticsLabel: semanticsLabel ?? (fit.text == text ? null : text),
        );
      },
    );
  }
}

class _Measure {
  _Measure({
    required this.text,
    required this.style,
    required this.maxLines,
    required this.minFontSize,
    required this.scaler,
    required this.direction,
    required this.align,
    required this.shrinkFirst,
  });

  final String text;
  final TextStyle style;
  final int maxLines;
  final double minFontSize;
  final TextScaler scaler;
  final TextDirection direction;
  final TextAlign align;
  final bool shrinkFirst;

  final _fits = <double, TextFit>{};

  TextFit fit(double width) => _fits[width] ??= fitText(
    text,
    style: style,
    maxWidth: width,
    maxLines: maxLines,
    minFontSize: minFontSize,
    textScaler: scaler,
    textDirection: direction,
    textAlign: align,
    shrinkFirst: shrinkFirst,
  );

  TextPainter _painter(String t, double size) => TextPainter(
    text: TextSpan(
      text: t,
      style: style.copyWith(fontSize: size),
    ),
    textDirection: direction,
    textAlign: align,
    textScaler: scaler,
    maxLines: maxLines,
    ellipsis: '…',
  );

  /// The laid-out size at [width] (unbounded: on one line at the full size).
  Size size(double width) {
    final f = fit(width);
    final p = _painter(f.text, f.fontSize)..layout(maxWidth: width);
    final out = Size(p.width.ceilToDouble(), p.height.ceilToDouble());
    p.dispose();
    return out;
  }

  /// The widest word at the smallest size: narrower than this, a word has to break.
  double get minWidth {
    final min = minFontSize < (style.fontSize ?? 14) ? minFontSize : (style.fontSize ?? 14);
    var widest = 0.0;
    for (final w in text.trim().split(_space)) {
      final p = _painter(w, min)..layout();
      if (p.width > widest) widest = p.width;
      p.dispose();
    }
    return widest.ceilToDouble() + 1;
  }

  bool sameAs(_Measure o) =>
      o.text == text &&
      o.style == style &&
      o.maxLines == maxLines &&
      o.minFontSize == minFontSize &&
      o.scaler == scaler &&
      o.direction == direction &&
      o.align == align &&
      o.shrinkFirst == shrinkFirst;
}

class _FitLayoutBuilder extends ConstrainedLayoutBuilder<BoxConstraints> {
  const _FitLayoutBuilder({required this.measure, required super.builder});

  final _Measure measure;

  @override
  RenderAbstractLayoutBuilderMixin<BoxConstraints, RenderBox> createRenderObject(BuildContext context) =>
      _RenderFitLayout(measure);

  @override
  void updateRenderObject(BuildContext context, _RenderFitLayout renderObject) => renderObject.measure = measure;
}

/// [LayoutBuilder]'s render object, with intrinsic and dry sizes measured from the text.
class _RenderFitLayout extends RenderBox
    with
        RenderObjectWithChildMixin<RenderBox>,
        RenderObjectWithLayoutCallbackMixin,
        RenderAbstractLayoutBuilderMixin<BoxConstraints, RenderBox> {
  _RenderFitLayout(this._measure);

  _Measure _measure;
  set measure(_Measure m) {
    if (m.sameAs(_measure)) return;
    _measure = m;
    markNeedsLayout();
  }

  @override
  double computeMinIntrinsicWidth(double height) => _measure.minWidth;

  @override
  double computeMaxIntrinsicWidth(double height) => _measure.size(double.infinity).width + 1;

  @override
  double computeMinIntrinsicHeight(double width) => _measure.size(width).height;

  @override
  double computeMaxIntrinsicHeight(double width) => _measure.size(width).height;

  @override
  Size computeDryLayout(BoxConstraints constraints) => constraints.constrain(_measure.size(constraints.maxWidth));

  @override
  double? computeDryBaseline(BoxConstraints constraints, TextBaseline baseline) => null;

  @override
  void performLayout() {
    runLayoutCallback();
    if (child != null) {
      child!.layout(constraints, parentUsesSize: true);
      size = constraints.constrain(child!.size);
    } else {
      size = constraints.biggest;
    }
  }

  @override
  double? computeDistanceToActualBaseline(TextBaseline baseline) =>
      child?.getDistanceToActualBaseline(baseline) ?? super.computeDistanceToActualBaseline(baseline);

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) =>
      child?.hitTest(result, position: position) ?? false;

  @override
  void paint(PaintingContext context, Offset offset) {
    if (child != null) context.paintChild(child!, offset);
  }
}
