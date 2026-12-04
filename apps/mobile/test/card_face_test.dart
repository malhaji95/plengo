import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plengo/app/theme.dart';
import 'package:plengo/core/api/generated/export.dart';
import 'package:plengo/core/content/study_card.dart';
import 'package:plengo/features/flashcards/card_face.dart';

/// Long cards scroll inside the card at full width (browse, study, the due session), while a tap
/// still flips, a horizontal swipe still changes cards and two fingers zoom.
void main() {
  setUp(() => ScrollingFace.hintSeen = false);

  void useSize(WidgetTester tester, Size size, {double textScale = 1, bool dark = false}) {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = textScale;
    tester.platformDispatcher.platformBrightnessTestValue = dark ? Brightness.dark : Brightness.light;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearAllTestValues);
  }

  CardFaceView imageFace(String id, int w, int h) => CardFaceView(
    image: CardImage(mediaId: id, cacheKey: '$id:1', fullUrl: 'https://x/$id', thumbUrl: '', width: w, height: h),
  );

  /// The official card the owner makes: 1080 × 1527, or taller for dense text.
  StudyCard official(String key, {int height = 1527, bool singleFace = false}) => StudyCard(
    key: key,
    front: imageFace('$key-f', 1080, height),
    back: singleFace ? const CardFaceView() : const CardFaceView(text: 'الوجه الخلفي'),
  );

  /// A browse-like screen: the card in the middle, a horizontal swipe moves to the next card.
  Future<ValueNotifier<int>> pumpDeck(
    WidgetTester tester,
    List<StudyCard> cards, {
    required double maxHeight,
    bool dark = false,
  }) async {
    final index = ValueNotifier(0);
    var flipped = false;
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          cardImageBuilderProvider.overrideWithValue(
            (_, image) => Container(
              color: const Color(0xFF0074B4),
              alignment: Alignment.topCenter,
              child: Text('أعلى ${image.mediaId}'),
            ),
          ),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          darkTheme: AppTheme.dark(),
          home: Directionality(
            textDirection: TextDirection.rtl,
            child: Scaffold(
              body: ValueListenableBuilder<int>(
                valueListenable: index,
                builder: (context, i, _) => StatefulBuilder(
                  builder: (context, setState) => GestureDetector(
                    behavior: HitTestBehavior.translucent,
                    onHorizontalDragEnd: (e) {
                      if ((e.primaryVelocity ?? 0).abs() < 200) return;
                      flipped = false;
                      index.value = (i + 1) % cards.length;
                    },
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 20),
                      child: Center(
                        child: FlashcardView(
                          card: cards[i],
                          flipped: flipped,
                          onTap: () => setState(() => flipped = !flipped),
                          maxHeight: maxHeight,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pump();
    return index;
  }

  ScrollPosition position(WidgetTester tester) => tester
      .state<ScrollableState>(
        find.descendant(of: find.byKey(const Key('flashcard.scroll')), matching: find.byType(Scrollable)),
      )
      .position;

  testWidgets('a standard card taller than the room keeps the full width and scrolls', (tester) async {
    useSize(tester, const Size(360, 800));
    await pumpDeck(tester, [official('a')], maxHeight: 400);
    expect(tester.getSize(find.byType(FlashcardView)).width, 320);
    expect(tester.getSize(find.byKey(const Key('flashcard.scroll'))).height, 400);
    expect(position(tester).maxScrollExtent, greaterThan(0));
    expect(find.byKey(const Key('flashcard.scrollFade')), findsOneWidget);
    expect(find.text('اسحب للأسفل'), findsOneWidget);
    final scrollbar = tester.widget<Scrollbar>(
      find.descendant(of: find.byKey(const Key('flashcard.scroll')), matching: find.byType(Scrollbar)),
    );
    expect(scrollbar.thumbVisibility, isTrue);

    final top = tester.getTopLeft(find.text('أعلى a-f')).dy;
    await tester.drag(find.byKey(const Key('flashcard.scroll')), const Offset(0, -300));
    await tester.pumpAndSettle();
    expect(tester.getTopLeft(find.text('أعلى a-f')).dy, lessThan(top));
    // Scrolled to the end: no fade, and the hint does not come back for later long cards.
    expect(position(tester).pixels, position(tester).maxScrollExtent);
    expect(find.byKey(const Key('flashcard.scrollFade')), findsNothing);
    expect(ScrollingFace.hintSeen, isTrue);
  });

  testWidgets('a card that fits at full width does not scroll', (tester) async {
    useSize(tester, const Size(360, 800));
    await pumpDeck(tester, [official('a')], maxHeight: 600);
    expect(find.byKey(const Key('flashcard.scroll')), findsNothing);
    expect(tester.getSize(find.byType(FlashcardView)).width, 320);
    expect(tester.getSize(find.byType(FlashcardView)).height, closeTo(320 * 1527 / 1080, 0.5));
  });

  testWidgets('a card only a little too tall is narrowed instead of scrolling', (tester) async {
    useSize(tester, const Size(360, 800));
    // Full width: 452 high; at 430 it needs to be 5% narrower.
    await pumpDeck(tester, [official('a')], maxHeight: 430);
    expect(find.byKey(const Key('flashcard.scroll')), findsNothing);
    expect(tester.getSize(find.byType(FlashcardView)).height, lessThanOrEqualTo(430));
  });

  testWidgets('a tap on a scrolling card still flips it', (tester) async {
    useSize(tester, const Size(360, 800));
    await pumpDeck(tester, [official('a', height: 3000)], maxHeight: 500);
    await tester.drag(find.byKey(const Key('flashcard.scroll')), const Offset(0, -200));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('flashcard.scroll')));
    await tester.pumpAndSettle();
    expect(find.text('الوجه الخلفي'), findsOneWidget);
  });

  testWidgets('a horizontal swipe on a scrolling card still changes cards', (tester) async {
    useSize(tester, const Size(360, 800));
    final index = await pumpDeck(tester, [official('a', height: 3000), official('b')], maxHeight: 500);
    final before = position(tester).pixels;
    await tester.fling(find.byKey(const Key('flashcard.scroll')), const Offset(250, 0), 1200);
    await tester.pumpAndSettle();
    expect(index.value, 1);
    expect(find.text('أعلى b-f'), findsOneWidget);
    expect(before, 0);
  });

  testWidgets('a single-face long card scrolls too', (tester) async {
    useSize(tester, const Size(360, 800));
    await pumpDeck(tester, [official('a', height: 2600, singleFace: true)], maxHeight: 500);
    expect(position(tester).maxScrollExtent, greaterThan(0));
    await tester.tap(find.byKey(const Key('flashcard.scroll')));
    await tester.pumpAndSettle();
    expect(find.text('الوجه الخلفي'), findsNothing);
  });

  testWidgets("the student's own text card scrolls once its text is taller than the room", (tester) async {
    useSize(tester, const Size(360, 800));
    final long = List.generate(40, (i) => 'سطر طويل رقم ${i + 1} في البطاقة').join('\n');
    await pumpDeck(tester, [
      StudyCard(
        key: 'own',
        front: CardFaceView(text: long),
        back: const CardFaceView(text: 'خلف'),
      ),
      const StudyCard(
        key: 'short',
        front: CardFaceView(text: 'قصير'),
        back: CardFaceView(text: 'خلف'),
      ),
    ], maxHeight: 400);
    expect(tester.getSize(find.byKey(const Key('flashcard.scroll'))).height, 400);
    expect(position(tester).maxScrollExtent, greaterThan(0));
    expect(tester.takeException(), isNull);
  });

  testWidgets('a short text card does not scroll', (tester) async {
    useSize(tester, const Size(360, 800));
    await pumpDeck(tester, [
      const StudyCard(
        key: 'short',
        front: CardFaceView(text: 'قصير'),
        back: CardFaceView(text: 'خلف'),
      ),
    ], maxHeight: 400);
    expect(position(tester).maxScrollExtent, 0);
    expect(find.byKey(const Key('flashcard.scrollFade')), findsNothing);
  });

  testWidgets('two fingers zoom the card and a double tap resets it', (tester) async {
    useSize(tester, const Size(360, 800));
    await pumpDeck(tester, [official('a')], maxHeight: 600);
    final center = tester.getCenter(find.byType(FlashcardView));
    final a = await tester.startGesture(center - const Offset(20, 0));
    final b = await tester.startGesture(center + const Offset(20, 0), pointer: 2);
    for (var i = 0; i < 10; i++) {
      await a.moveBy(const Offset(-8, 0));
      await b.moveBy(const Offset(8, 0));
      await tester.pump();
    }
    await a.up();
    await b.up();
    await tester.pumpAndSettle();
    final viewer = tester.widget<InteractiveViewer>(find.byKey(const Key('flashcard.zoom')));
    expect(viewer.transformationController!.value.getMaxScaleOnAxis(), greaterThan(1.5));
    expect(viewer.panEnabled, isTrue);

    await tester.tap(find.byType(FlashcardView));
    await tester.pump(const Duration(milliseconds: 50));
    await tester.tap(find.byType(FlashcardView));
    await tester.pumpAndSettle();
    final reset = tester.widget<InteractiveViewer>(find.byKey(const Key('flashcard.zoom')));
    expect(reset.transformationController!.value.getMaxScaleOnAxis(), 1);
    expect(reset.panEnabled, isFalse);
  });

  for (final dark in [false, true]) {
    testWidgets('no overflow at 360 × 800 with large text (${dark ? 'dark' : 'light'})', (tester) async {
      useSize(tester, const Size(360, 800), textScale: 1.3, dark: dark);
      final long = List.generate(30, (i) => 'نص كثيف ${i + 1}').join('\n');
      await pumpDeck(tester, [
        official('a', height: 4000),
        StudyCard(
          key: 'own',
          front: CardFaceView(text: long),
          back: const CardFaceView(text: 'خلف'),
          templateKey: 'grid',
        ),
      ], maxHeight: 560);
      expect(tester.takeException(), isNull);
      expect(find.text('اسحب للأسفل'), findsOneWidget);
      await tester.fling(find.byType(FlashcardView), const Offset(250, 0), 1200);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(position(tester).maxScrollExtent, greaterThan(0));
    });
  }
}
