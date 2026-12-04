import 'dart:math' as math;
import 'dart:typed_data';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/generated/export.dart';
import '../../core/content/study_card.dart';
import '../../shared/ui/ui.dart';
import '../make_cards/card_templates.dart';

typedef CardImageBuilder = Widget Function(BuildContext context, CardImage image);

/// Card images are cached by `{media id}:{version}:{variant}`, so a new signed URL for the same image
/// does not download it again (spec §12.5).
final cardImageBuilderProvider = Provider<CardImageBuilder>(
  (ref) =>
      (context, image) => CachedNetworkImage(
        imageUrl: image.fullUrl,
        cacheKey: '${image.cacheKey}:full',
        fit: BoxFit.contain,
        placeholder: (_, _) => const Center(child: CircularProgressIndicator()),
        errorWidget: (_, _, _) => const Center(child: Icon(Icons.broken_image_outlined, size: 48)),
      ),
);

/// Draws an image picked on this device that has not been uploaded yet.
final localImageBuilderProvider = Provider<Widget Function(BuildContext, Uint8List)>(
  (ref) =>
      (context, bytes) => Image.memory(bytes, fit: BoxFit.contain),
);

/// Warms the image cache for the next cards (spec §22.9: prefetch the next 3).
final cardImagePrefetchProvider = Provider<void Function(BuildContext, Iterable<CardImage>)>(
  (ref) => (context, images) {
    for (final image in images) {
      precacheImage(CachedNetworkImageProvider(image.fullUrl, cacheKey: '${image.cacheKey}:full'), context);
    }
  },
);

/// Whether [face] shows an image (the zoom button of Browse).
bool faceHasImage(CardFaceView face) => face.image != null || face.localImage != null;

/// A flashcard that flips between its two faces (V-FcBrowse / V-Flashcards): a 3D turn around the
/// vertical axis (≈500 ms, ease-out), or a crossfade when the system asks for reduced motion. Official
/// cards are images shown as they are (DECISIONS #14: no extra frame or logo); the student's own cards
/// can have text, an image or both on each face (spec §13.9).
///
/// With [maxHeight] (browse, study, the due session, saved cards): an image card whose full-width
/// height is more than [maxHeight] is shown at the full width and scrolls vertically inside the card
/// (visible scrollbar, a bottom fade and, once per session, an «اسحب للأسفل» hint), so dense cards
/// stay readable instead of shrinking. Only a card that would lose at most [narrowTolerance] of its
/// width is narrowed to fit instead (no scrolling for a few pixels). Text cards scroll the same way
/// once they are taller than [maxHeight]. A tap still flips; horizontal swipes still reach the
/// screen (the inner scroll only claims vertical drags). With [zoomable], two fingers zoom the card
/// (double-tap resets).
class FlashcardView extends ConsumerWidget {
  const FlashcardView({
    super.key,
    required this.card,
    required this.flipped,
    required this.onTap,
    this.maxHeight,
    this.zoomable = true,
  });

  final StudyCard card;
  final bool flipped;
  final VoidCallback onTap;
  final double? maxHeight;
  final bool zoomable;

  /// A card that fits [maxHeight] when narrowed by at most this share of its width is narrowed.
  static const narrowTolerance = 0.1;

  static double? _aspect(CardFaceView f) {
    final text = f.text?.trim();
    if (text != null && text.isNotEmpty) return null;
    final w = f.image?.width, h = f.image?.height;
    if (w != null && h != null && w > 0 && h > 0) return w / h;
    return null;
  }

  bool get _flipped => flipped && !card.singleFace;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final aspect = _aspect(_flipped ? card.back : card.front);
    final h = maxHeight;
    if (h == null) return _build(context, narrowTo: null, scrollHeight: null);
    if (aspect == null) return _build(context, narrowTo: null, scrollHeight: h);
    return LayoutBuilder(
      builder: (context, box) {
        final width = box.maxWidth.isFinite ? box.maxWidth : h * aspect;
        if (width / aspect <= h) return _build(context, narrowTo: null, scrollHeight: null);
        final fitted = h * aspect;
        if (fitted >= width * (1 - narrowTolerance)) {
          return _build(context, narrowTo: fitted, scrollHeight: null);
        }
        return _build(context, narrowTo: null, scrollHeight: h);
      },
    );
  }

  /// [narrowTo]: the card's width so that it fits. [scrollHeight]: the most the card may take; a
  /// taller face scrolls inside it.
  Widget _build(BuildContext context, {required double? narrowTo, required double? scrollHeight}) {
    final flipped = _flipped;
    Widget face(bool back) => _FaceSurface(
      key: ValueKey('${card.key}:$back'),
      face: back ? card.back : card.front,
      scrollHeight: scrollHeight,
      templateKey: card.templateKey,
    );
    final Widget body;
    if (card.singleFace) {
      body = face(false);
    } else if (PlengoMotion.reduced(context)) {
      body = AnimatedSwitcher(duration: const Duration(milliseconds: 200), child: face(flipped));
    } else {
      body = TweenAnimationBuilder<double>(
        key: ValueKey(card.key),
        tween: Tween(end: flipped ? 1 : 0),
        duration: PlengoMotion.flip,
        curve: Curves.easeOut,
        builder: (context, t, _) {
          final back = t >= 0.5;
          return Transform(
            alignment: Alignment.center,
            transform: Matrix4.identity()
              ..setEntry(3, 2, 0.0012)
              ..rotateY(back ? (t - 1) * math.pi : t * math.pi),
            child: face(back),
          );
        },
      );
    }
    final sized = narrowTo != null
        ? ConstrainedBox(
            constraints: BoxConstraints(maxWidth: narrowTo),
            child: body,
          )
        : body;
    return Semantics(
      button: true,
      label: card.singleFace
          ? 'بطاقة بوجه واحد'
          : flipped
          ? 'الوجه الخلفي للبطاقة'
          : 'الوجه الأمامي للبطاقة',
      onTapHint: card.singleFace ? null : 'اقلب البطاقة',
      child: GestureDetector(
        onTap: onTap,
        child: zoomable ? _PinchZoom(key: ValueKey('zoom:${card.key}'), child: sized) : sized,
      ),
    );
  }
}

/// Two-finger zoom on a card. One-finger drags are left alone until the card is zoomed (so a tap
/// flips, a swipe changes cards and a long card scrolls); once zoomed, one finger pans and a double
/// tap resets.
class _PinchZoom extends StatefulWidget {
  const _PinchZoom({super.key, required this.child});

  final Widget child;

  @override
  State<_PinchZoom> createState() => _PinchZoomState();
}

class _PinchZoomState extends State<_PinchZoom> {
  final _controller = TransformationController();
  bool _zoomed = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _settle() {
    final zoomed = _controller.value.getMaxScaleOnAxis() > 1.01;
    if (!zoomed) _controller.value = Matrix4.identity();
    if (zoomed != _zoomed) setState(() => _zoomed = zoomed);
  }

  void _reset() {
    _controller.value = Matrix4.identity();
    setState(() => _zoomed = false);
  }

  @override
  Widget build(BuildContext context) {
    final viewer = InteractiveViewer(
      key: const Key('flashcard.zoom'),
      transformationController: _controller,
      maxScale: 4,
      panEnabled: _zoomed,
      clipBehavior: Clip.none,
      onInteractionEnd: (_) => _settle(),
      child: widget.child,
    );
    if (!_zoomed) return viewer;
    return GestureDetector(onDoubleTap: _reset, child: viewer);
  }
}

/// The card surface: radius 26, card colour, a soft drop shadow (a line border in dark mode).
class _FaceSurface extends StatelessWidget {
  const _FaceSurface({super.key, required this.face, this.scrollHeight, this.templateKey});

  final CardFaceView face;

  /// The student's card frame, drawn around the face.
  final String? templateKey;

  /// At most this high; a taller face scrolls vertically inside the card.
  final double? scrollHeight;

  @override
  Widget build(BuildContext context) {
    final s = context.surface;
    final r = BorderRadius.circular(PlengoRadius.flashcard);
    final Widget content = templateKey != null
        ? TemplateFrame(
            templateKey: templateKey!,
            child: CardFace(face: face, framed: true),
          )
        : CardFace(face: face);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: s.card,
        borderRadius: r,
        border: s.isDark ? Border.all(color: s.line) : null,
        boxShadow: s.isDark
            ? null
            : const [
                BoxShadow(color: Color(0x14000000), offset: Offset(0, 8)),
                BoxShadow(color: Color(0x1A3C2D0A), offset: Offset(0, 10), blurRadius: 24),
              ],
      ),
      child: ClipRRect(
        borderRadius: r,
        child: scrollHeight == null ? content : ScrollingFace(maxHeight: scrollHeight!, child: content),
      ),
    );
  }
}

/// A face that may be taller than the card: at most [maxHeight] high, scrolling vertically with a
/// visible scrollbar. While there is more below, a soft fade sits at the bottom; until the student
/// scrolls a long card once in this session it also says «اسحب للأسفل».
class ScrollingFace extends StatefulWidget {
  const ScrollingFace({super.key, required this.maxHeight, required this.child});

  final double maxHeight;
  final Widget child;

  /// A long card was scrolled in this session: the hint stays away.
  static bool hintSeen = false;

  @override
  State<ScrollingFace> createState() => _ScrollingFaceState();
}

class _ScrollingFaceState extends State<ScrollingFace> {
  final _scroll = ScrollController();
  bool _scrollable = false;
  bool _atEnd = true;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_update);
    WidgetsBinding.instance.addPostFrameCallback((_) => _update());
  }

  @override
  void didUpdateWidget(ScrollingFace old) {
    super.didUpdateWidget(old);
    WidgetsBinding.instance.addPostFrameCallback((_) => _update());
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _update() {
    if (!mounted || !_scroll.hasClients) return;
    final p = _scroll.position;
    if (!p.hasContentDimensions) return;
    final scrollable = p.maxScrollExtent > 0.5;
    final atEnd = p.pixels >= p.maxScrollExtent - 0.5;
    if (scrollable && p.pixels > 8 && !ScrollingFace.hintSeen) {
      ScrollingFace.hintSeen = true;
      setState(() {});
    }
    if (scrollable != _scrollable || atEnd != _atEnd) {
      setState(() {
        _scrollable = scrollable;
        _atEnd = atEnd;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = context.surface;
    return ConstrainedBox(
      key: const Key('flashcard.scroll'),
      constraints: BoxConstraints(maxHeight: widget.maxHeight),
      child: Stack(
        children: [
          Scrollbar(
            controller: _scroll,
            thumbVisibility: _scrollable,
            child: SingleChildScrollView(controller: _scroll, child: widget.child),
          ),
          if (_scrollable && !_atEnd)
            Positioned(
              left: 0,
              right: 0,
              bottom: 0,
              child: IgnorePointer(
                child: Container(
                  key: const Key('flashcard.scrollFade'),
                  height: 64,
                  alignment: Alignment.bottomCenter,
                  padding: const EdgeInsets.only(bottom: 10),
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [s.card.withValues(alpha: 0), s.card.withValues(alpha: 0.9)],
                    ),
                  ),
                  child: ScrollingFace.hintSeen
                      ? null
                      : DecoratedBox(
                          key: const Key('flashcard.scrollHint'),
                          decoration: BoxDecoration(
                            color: s.ink.withValues(alpha: 0.75),
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(Icons.keyboard_arrow_down_rounded, size: 18, color: s.card),
                                const SizedBox(width: 4),
                                Flexible(
                                  child: Text(
                                    'اسحب للأسفل',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: PlengoType.chip.copyWith(color: s.card),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// Opens [face] full screen with pinch-to-zoom (the zoom button of image cards).
Future<void> showCardZoom(BuildContext context, CardFaceView face) => Navigator.of(context).push(
  MaterialPageRoute<void>(
    fullscreenDialog: true,
    builder: (context) => Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        automaticallyImplyLeading: false,
        leading: IconButton(
          tooltip: 'إغلاق',
          icon: const Icon(Icons.close_rounded),
          onPressed: () => Navigator.pop(context),
        ),
      ),
      body: InteractiveViewer(
        maxScale: 5,
        child: Center(
          child: Semantics(
            label: 'البطاقة مكبّرة',
            hint: 'باعد بإصبعين للتكبير',
            child: CardFace(face: face),
          ),
        ),
      ),
    ),
  ),
);

/// One face: an image-only face keeps the image's aspect ratio; text is centred below any image.
class CardFace extends ConsumerWidget {
  const CardFace({super.key, required this.face, this.framed = false});

  final CardFaceView face;

  /// Inside a [TemplateFrame], which already keeps the margin.
  final bool framed;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final build = ref.watch(cardImageBuilderProvider);
    final image = face.localImage != null
        ? ref.watch(localImageBuilderProvider)(context, face.localImage!)
        : face.image != null
        ? build(context, face.image!)
        : null;
    final text = face.text?.trim();
    if (text == null || text.isEmpty) {
      if (image == null) return const AspectRatio(aspectRatio: 3 / 2, child: SizedBox());
      return AspectRatio(aspectRatio: (face.image?.width ?? 3) / (face.image?.height ?? 2), child: image);
    }
    return ConstrainedBox(
      constraints: BoxConstraints(minHeight: framed ? 180 : 220),
      child: Padding(
        padding: EdgeInsets.all(framed ? 4 : 20),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            if (image != null) ...[
              ConstrainedBox(constraints: const BoxConstraints(maxHeight: 280), child: image),
              const SizedBox(height: 16),
            ],
            Text(
              text,
              textAlign: TextAlign.center,
              style: PlengoType.question.copyWith(color: context.surface.ink),
            ),
          ],
        ),
      ),
    );
  }
}
