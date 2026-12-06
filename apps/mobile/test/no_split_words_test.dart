import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plengo/app/providers.dart';
import 'package:plengo/app/theme.dart';
import 'package:plengo/core/api/generated/export.dart';
import 'package:plengo/features/home/next_lesson_carousel.dart';
import 'package:plengo/features/make_cards/card_templates.dart';
import 'package:plengo/features/make_cards/make_cards_widgets.dart';
import 'package:plengo/features/my_subjects/my_subjects_providers.dart' show NextLessonItem;
import 'package:plengo/features/subjects/learning_path.dart';
import 'package:plengo/shared/ui/ui.dart';

import 'helpers.dart';

/// No word may be split across lines (owner's report: «Vocabula|ry», «مفهوم المستقب|لات»): tight
/// labels wrap only at spaces, shrink to fit the longest word and cut whole words with «…» last.
void main() {
  const longArabic = 'مفهوم المستقبلات الحسية وآليات عملها في جسم الإنسان';
  const longEnglish = 'Vocabulary';
  const longEnglishSentence = 'Advanced Vocabulary and Comprehension Strategies';
  const longWord = 'الاستقلاليةوالمسؤوليةالمجتمعية';

  Lesson lesson(String id, String title) =>
      Lesson(id: id, subjectId: 's', unitId: 'u', code: id, titleAr: title, sortOrder: 0);

  Future<void> pump(WidgetTester tester, Widget child, {double scale = 1, double width = 360}) async {
    tester.view.physicalSize = Size(width, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      ProviderScope(
        child: MaterialApp(
          theme: AppTheme.light(),
          builder: (context, app) => MediaQuery(
            data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(scale), disableAnimations: true),
            child: Directionality(textDirection: TextDirection.rtl, child: app!),
          ),
          home: Scaffold(body: SingleChildScrollView(child: child)),
        ),
      ),
    );
    await tester.pump();
  }

  group('fitText', () {
    const style = TextStyle(fontSize: 20);

    test('keeps the size when every word fits', () {
      final f = fitText('ab cd', style: style, maxWidth: 200, maxLines: 1);
      expect(f, (fontSize: 20.0, text: 'ab cd', fits: true));
    });

    test('shrinks so the longest word fits on one line instead of breaking it', () {
      // The test font draws every glyph as a square of the font size: 10 glyphs need 10 × size.
      final f = fitText(longEnglish, style: style, maxWidth: 150, maxLines: 2, minFontSize: 10);
      expect(f.fits, isTrue);
      expect(f.text, longEnglish);
      expect(f.fontSize * longEnglish.length, lessThanOrEqualTo(150));
      expect(f.fontSize, 14);
    });

    test('wraps at spaces within the line budget, then cuts whole words with «…»', () {
      final two = fitText('aaa bbb ccc', style: style, maxWidth: 90, maxLines: 3, minFontSize: 20);
      expect(two, (fontSize: 20.0, text: 'aaa bbb ccc', fits: true));
      final cut = fitText('aaa bbb ccc', style: style, maxWidth: 90, maxLines: 2, minFontSize: 20);
      expect(cut, (fontSize: 20.0, text: 'aaa bbb…', fits: true));
    });

    test('shrinkFirst stays on one line at a smaller size before wrapping', () {
      final f = fitText('عدة دروس', style: style, maxWidth: 100, maxLines: 2, minFontSize: 10, shrinkFirst: true);
      expect(f, (fontSize: 12.0, text: 'عدة دروس', fits: true));
      final wrapped = fitText('عدة دروس', style: style, maxWidth: 100, maxLines: 2, minFontSize: 10);
      expect(wrapped.fontSize, 20);
    });

    test('a single word wider than the box at the minimum is reported', () {
      final f = fitText(longWord, style: style, maxWidth: 60, maxLines: 2, minFontSize: 10);
      expect(f.fits, isFalse);
    });
  });

  group('FitText', () {
    testWidgets('renders the fitted text, reads the whole text, never breaks a word', (tester) async {
      await pump(
        tester,
        const SizedBox(
          width: 120,
          child: FitText('aaa bbb ccc ddd eee', maxLines: 2, minFontSize: 20, style: TextStyle(fontSize: 20)),
        ),
      );
      expect(find.text('aaa bbb…'), findsOneWidget);
      expect(find.bySemanticsLabel('aaa bbb ccc ddd eee'), findsOneWidget);
      expectNoSplitWords(tester);
    });

    testWidgets('works inside IntrinsicHeight (segmented controls, stat rows)', (tester) async {
      await pump(
        tester,
        IntrinsicHeight(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Expanded(child: FitText(longArabic, maxLines: 2)),
              Expanded(child: Container(color: Colors.red)),
            ],
          ),
        ),
      );
      expect(tester.takeException(), isNull);
      expectNoSplitWords(tester);
    });
  });

  for (final (i, scale) in AppearanceSettings.fontScales.indexed) {
    group('font step $i (×$scale) at 360 dp', () {
      testWidgets('«راجع الدرس التالي:» tiles: whole words, ≤ 2 lines for the lesson, 1 for the subject', (
        tester,
      ) async {
        final items = <NextLessonItem>[
          (subjectId: 'en', subjectName: 'اللغة الإنكليزية', lesson: lesson('l1', longEnglish), percent: 10),
          (subjectId: 'bio', subjectName: 'العلوم الطبيعية والحياتية', lesson: lesson('l2', longArabic), percent: 0),
          (subjectId: 'en2', subjectName: 'English', lesson: lesson('l3', longEnglishSentence), percent: 40),
          (subjectId: 'x', subjectName: 'الكيمياء', lesson: lesson('l4', longWord), percent: 40),
        ];
        await pump(tester, NextLessonCarouselView(items: items), scale: scale);
        expect(tester.takeException(), isNull);
        expectNoSplitWords(tester);
        final titles = find.byKey(const Key('home.nextLessons.title'));
        expect(titles, findsWidgets);
        for (final e in titles.evaluate()) {
          final w = e.widget as FitText;
          expect(w.maxLines, 2);
          final shown = tester.widget<Text>(find.descendant(of: find.byWidget(w), matching: find.byType(Text)));
          // Either the whole name or whole words then «…».
          final text = shown.data!;
          expect(text == w.text || (text.endsWith('…') && w.text.startsWith(text.replaceAll('…', ''))), isTrue);
        }
      });

      testWidgets('learning-path station labels keep whole words', (tester) async {
        await pump(
          tester,
          LessonPath(
            subjectId: 's',
            unitTitle: 'الوحدة',
            lessons: [lesson('l1', longArabic), lesson('l2', longEnglishSentence), lesson('l3', longEnglish)],
            states: const {'l1': PathNodeState.done, 'l2': PathNodeState.current, 'l3': PathNodeState.upcoming},
            progress: const {},
          ),
          scale: scale,
        );
        expect(tester.takeException(), isNull);
        expectNoSplitWords(tester);
      });

      testWidgets('shared components: segments, chips, buttons, pills, nav labels', (tester) async {
        var selected = 1;
        await pump(
          tester,
          Padding(
            padding: const EdgeInsets.all(20),
            child: Column(
              children: [
                SegmentedControl<int>(
                  key: const Key('segments'),
                  segments: const [
                    PlengoOption(0, 'وحدة كاملة', icon: Icons.menu_book_outlined),
                    PlengoOption(1, 'عدة دروس', icon: Icons.layers_outlined),
                    PlengoOption(2, 'درس واحد', icon: Icons.description_outlined),
                  ],
                  selected: selected,
                  onChanged: (v) => selected = v,
                ),
                const SizedBox(height: 12),
                const Row(
                  children: [
                    Flexible(child: PlengoChip(label: longArabic)),
                    Flexible(child: PlengoChip(label: longEnglish)),
                  ],
                ),
                Row(
                  children: [
                    Expanded(
                      child: PlengoButton(label: 'السابق', icon: Icons.arrow_back, onPressed: () {}),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: PlengoButton(label: 'الاستقلالية والمسؤولية', onPressed: () {}),
                    ),
                  ],
                ),
                PillSelector<int>(
                  options: const [PlengoOption(0, longArabic), PlengoOption(1, longEnglish)],
                  selected: 0,
                  onSelected: (_) {},
                ),
                SizedBox(
                  width: 320,
                  child: PlengoNavBar(
                    destinations: const [
                      PlengoNavDestination(icon: Icons.home_outlined, selectedIcon: Icons.home, label: 'الرئيسية'),
                      PlengoNavDestination(icon: Icons.book_outlined, selectedIcon: Icons.book, label: 'المواد'),
                      PlengoNavDestination(icon: Icons.quiz_outlined, selectedIcon: Icons.quiz, label: 'تدرّب'),
                      PlengoNavDestination(icon: Icons.style_outlined, selectedIcon: Icons.style, label: 'المراجعة'),
                      PlengoNavDestination(icon: Icons.person_outline, selectedIcon: Icons.person, label: 'حسابي'),
                    ],
                    selectedIndex: 0,
                    onSelected: (_) {},
                  ),
                ),
              ],
            ),
          ),
          scale: scale,
        );
        expect(tester.takeException(), isNull);
        expectNoSplitWords(tester);
        // «عدة دروس» stays on one line (it shrinks first), as the owner asked.
        final segment = tester.renderObject<RenderBox>(find.text('عدة دروس'));
        final oneLine = tester.renderObject<RenderBox>(find.text('درس واحد')).size.height;
        expect(segment.size.height, oneLine);
      });

      testWidgets('make-cards subject tiles and template names', (tester) async {
        await pump(
          tester,
          Column(
            children: [
              SubjectCarousel(
                subjects: [
                  catalogSubject('a', longArabic),
                  catalogSubject('b', 'English Vocabulary'),
                  catalogSubject('c', longWord),
                ],
                selected: 'a',
                onSelected: (_) {},
              ),
              TemplatePicker(templates: CardTemplates.drawn, selected: 'grid', onSelected: (_) {}),
            ],
          ),
          scale: scale,
        );
        expect(tester.takeException(), isNull);
        // A single word longer than the tile even at the minimum size is cut with «…» on one line,
        // never broken over two.
        expectNoSplitWords(tester);
      });
    });
  }
}
