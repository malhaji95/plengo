import 'dart:typed_data';

import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show RenderParagraph;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:plengo/app/app.dart';
import 'package:plengo/app/providers.dart';
import 'package:plengo/core/api/generated/export.dart';
import 'package:plengo/core/access/access_repository.dart';
import 'package:plengo/core/auth/auth_repository.dart';
import 'package:plengo/core/auth/token_store.dart';
import 'package:plengo/core/catalog/catalog_repository.dart';
import 'package:plengo/core/catalog/teacher_repository.dart';
import 'package:plengo/core/content/flashcard_repository.dart';
import 'package:plengo/core/content/my_decks_repository.dart';
import 'package:plengo/core/content/my_decks_store.dart';
import 'package:plengo/core/content/question_repository.dart';
import 'package:plengo/core/db/app_database.dart';
import 'package:plengo/core/home/home_repository.dart';
import 'package:plengo/core/learning/learning_repository.dart';
import 'package:plengo/core/srs/srs_store.dart';
import 'package:plengo/features/access/access_providers.dart';
import 'package:plengo/features/flashcards/card_face.dart';
import 'package:plengo/features/flashcards/flashcard_providers.dart';
import 'package:plengo/features/home/home_providers.dart';
import 'package:plengo/features/loyalty/loyalty_repository.dart';
import 'package:plengo/features/my_decks/card_editor_screen.dart';
import 'package:plengo/features/offline/offline_providers.dart';
import 'package:plengo/features/my_decks/my_decks_providers.dart';
import 'package:plengo/features/reports/report_sheet.dart';
import 'package:plengo/features/questions/question_providers.dart';
import 'package:plengo/features/quizzes/quiz_providers.dart';
import 'package:plengo/features/subjects/catalog_providers.dart';
import 'package:plengo/features/teachers/teacher_providers.dart';
import 'package:plengo/shared/ui/fit_text.dart';

class MockAuthRepository extends Mock implements AuthRepository {}

class MockCatalogRepository extends Mock implements CatalogRepository {}

class MockTeacherRepository extends Mock implements TeacherRepository {}

class MockAccessRepository extends Mock implements AccessRepository {}

class MockQuestionRepository extends Mock implements QuestionRepository {}

class MockFlashcardRepository extends Mock implements FlashcardRepository {}

class MockLearningRepository extends Mock implements LearningRepository {}

class MockMyDecksRepository extends Mock implements MyDecksRepository {}

class MockReportRepository extends Mock implements ReportRepository {}

class MockHomeRepository extends Mock implements HomeRepository {}

class MockLoyaltyRepository extends Mock implements LoyaltyRepository {}

/// A loyalty summary; [enabled] false hides every loyalty entry point.
LoyaltySummary loyaltySummary({bool enabled = true, int balance = 120, int earnedToday = 30, int dailyCap = 100}) =>
    LoyaltySummary(
      enabled: enabled,
      balance: balance,
      earnedToday: earnedToday,
      dailyCap: dailyCap,
      remainingToday: dailyCap == 0 ? null : (dailyCap - earnedToday).clamp(0, dailyCap),
      day: '2026-11-18',
      rules: LoyaltySettings(enabled: enabled, pointsPerReview: 1, dailyCap: dailyCap, pointsPerCorrectQuestion: 2),
    );

const noWeek = [false, false, false, false, false, false, false];
const noToday = Today(dueCards: 0, goal: 20, done: 0, goalMet: false, streak: 0, week: noWeek);

Home testHome({
  List<ResumeItem> resume = const [],
  Today today = noToday,
  int unread = 0,
  ExamCountdown? countdown,
  List<HomeBanner> banners = const [],
  List<MyEntitlement> myAccess = const [],
  List<FreeSubject> freeSubjects = const [],
  List<Teacher> followedTeachers = const [],
  int activeMistakes = 0,
}) => Home(
  greetingName: 'سارة أحمد',
  unreadNotifications: unread,
  countdown: countdown,
  banners: banners,
  today: today,
  resume: resume,
  myAccess: myAccess,
  freeSubjects: freeSubjects,
  followedTeachers: followedTeachers,
  activeMistakes: activeMistakes,
);

const noQuestions = ContentCount(total: 0, free: 0);

ScopeProgress emptyProgress(String subjectId, {String? teacherTrackId}) => ScopeProgress(
  questionsAttempted: 0,
  questionsCorrect: 0,
  questionsTotal: 0,
  quizzesCompleted: 0,
  quizzesTotal: 0,
  flashcardsStudied: 0,
  flashcardsTotal: 0,
  completionPercent: 0,
  subjectId: subjectId,
  teacherTrackId: teacherTrackId,
  lastActivityAt: null,
  units: const [],
  lessons: const [],
);

const noAccess = ScopeAccess(
  hasAccess: false,
  reason: null,
  isPermanent: false,
  entitlementExpiresAt: null,
  promotionTitleAr: null,
  promotionEndsAt: null,
);

/// Permanent access to a subject (an entitlement): nothing on its page is locked.
const permanentAccess = ScopeAccess(
  hasAccess: true,
  reason: ScopeAccessReason.entitlement,
  isPermanent: true,
  entitlementExpiresAt: null,
  promotionTitleAr: null,
  promotionEndsAt: null,
);

const grade9 = EducationLevel(id: 'l9', code: 'grade-9', nameAr: 'الصف التاسع', sortOrder: 1, isCollege: false);
const grade12 = EducationLevel(id: 'l12', code: 'grade-12', nameAr: 'البكالوريا', sortOrder: 2, isCollege: false);
const college = EducationLevel(id: 'lc', code: 'college', nameAr: 'الجامعة', sortOrder: 3, isCollege: true);

const testMe = Me(
  id: 'u1',
  email: 'student@example.com',
  emailVerified: true,
  role: MeRole.student,
  fullName: 'سارة أحمد',
  educationLevelId: 'l12',
  universityId: null,
  facultyId: null,
  academicYearId: null,
  avatarUrl: null,
);

Subject subject(String id, String name, {String levelId = 'l12', String? description}) => Subject(
  id: id,
  educationLevelId: levelId,
  universityId: null,
  facultyId: null,
  academicYearId: null,
  code: id,
  nameAr: name,
  description: description,
  coverMediaId: null,
  coverUrl: null,
  sortOrder: 0,
  isActive: true,
);

/// A subject as the catalog list returns it.
CatalogSubject catalogSubject(
  String id,
  String name, {
  String levelId = 'l12',
  String? description,
  bool hasAccess = false,
}) => CatalogSubject(
  id: id,
  educationLevelId: levelId,
  universityId: null,
  facultyId: null,
  academicYearId: null,
  code: id,
  nameAr: name,
  description: description,
  coverMediaId: null,
  coverUrl: null,
  sortOrder: 0,
  isActive: true,
  hasAccess: hasAccess,
);

typedef PumpedApp = ({
  MockAuthRepository repo,
  MockCatalogRepository catalog,
  MockTeacherRepository teachers,
  MockAccessRepository access,
  MockQuestionRepository questions,
  MockFlashcardRepository flashcards,
  MockLearningRepository learning,
  MockMyDecksRepository myDecks,
  MockReportRepository reports,
  MockHomeRepository home,
  MockLoyaltyRepository loyalty,
  List<Uri> launched,
  AppDatabase db,
  ProviderContainer container,
});

/// Pumps the real app with mocked repositories and an in-memory database. The config call made
/// at start-up goes nowhere (no server); it is designed to fail silently.
Future<PumpedApp> pumpApp(
  WidgetTester tester, {
  Me? signedInAs,
  void Function(MockAuthRepository repo)? arrange,
  void Function(MockCatalogRepository catalog)? arrangeCatalog,
  void Function(MockTeacherRepository teachers)? arrangeTeachers,
  void Function(MockAccessRepository access)? arrangeAccess,
  void Function(MockQuestionRepository questions)? arrangeQuestions,
  void Function(MockFlashcardRepository flashcards)? arrangeFlashcards,
  void Function(MockLearningRepository learning)? arrangeLearning,
  void Function(MockMyDecksRepository myDecks)? arrangeMyDecks,
  void Function(MockHomeRepository home)? arrangeHome,
  void Function(MockLoyaltyRepository loyalty)? arrangeLoyalty,
  int Function()? clock,
  RemoteConfig? config,
  Uint8List? pickedImage,
  bool couponRedemption = true,
  bool offlinePacks = false,
  bool onboardingSeen = true,
  Map<String, String> storedValues = const {},
  List<Override> extraOverrides = const [],
}) async {
  registerFallbacks();
  final repo = MockAuthRepository();
  when(() => repo.restoreSession()).thenAnswer((_) async => signedInAs);
  arrange?.call(repo);

  final catalog = MockCatalogRepository();
  when(() => catalog.levels()).thenAnswer((_) async => const [grade9, grade12, college]);
  when(() => catalog.universities()).thenAnswer((_) async => const []);
  when(() => catalog.subjects(any())).thenAnswer((_) async => const []);
  arrangeCatalog?.call(catalog);

  final teachers = MockTeacherRepository();
  when(() => teachers.teachers()).thenAnswer((_) async => const []);
  when(() => teachers.followed()).thenAnswer((_) async => const []);
  arrangeTeachers?.call(teachers);

  final access = MockAccessRepository();
  when(() => access.myEntitlements()).thenAnswer((_) async => const []);
  arrangeAccess?.call(access);

  final questions = MockQuestionRepository();
  arrangeQuestions?.call(questions);

  final flashcards = MockFlashcardRepository();
  when(() => flashcards.push(any(), ready: any(named: 'ready'))).thenAnswer((_) async => (logs: 0, pointsEarned: 0));
  when(() => flashcards.pull(any())).thenAnswer((_) async {});
  when(
    () => flashcards.plengoDecks(
      subjectId: any(named: 'subjectId'),
      educationLevelId: any(named: 'educationLevelId'),
    ),
  ).thenAnswer((_) async => const PlengoDeckList(groups: []));
  arrangeFlashcards?.call(flashcards);

  final learning = MockLearningRepository();
  when(() => learning.resume()).thenAnswer((_) async => const []);
  when(() => learning.bookmarkKeys()).thenAnswer((_) async => const []);
  when(
    () => learning.progress(any(), teacherTrackId: any(named: 'teacherTrackId')),
  ).thenAnswer((i) async => emptyProgress(i.positionalArguments.first as String));
  arrangeLearning?.call(learning);

  final myDecks = MockMyDecksRepository();
  when(() => myDecks.push(any())).thenAnswer((_) async => const MyDecksSyncReport());
  when(() => myDecks.pull(any())).thenAnswer((_) async {});
  arrangeMyDecks?.call(myDecks);
  final reports = MockReportRepository();

  // Home defaults to the learning mock's resume list so older tests keep driving "متابعة التعلم".
  final home = MockHomeRepository();
  when(() => home.home()).thenAnswer((_) async => testHome(resume: await learning.resume()));
  arrangeHome?.call(home);

  // Loyalty is off unless a test turns it on.
  final loyalty = MockLoyaltyRepository();
  when(() => loyalty.summary()).thenAnswer((_) async => loyaltySummary(enabled: false));
  arrangeLoyalty?.call(loyalty);
  final launched = <Uri>[];

  final db = AppDatabase(NativeDatabase.memory());
  addTearDown(db.close);
  if (onboardingSeen) await db.setValue('onboarding.seen', '1');
  for (final e in storedValues.entries) {
    await db.setValue(e.key, e.value);
  }
  final container = ProviderContainer(
    // Failed providers are not retried in tests (a retry timer would outlive the test).
    retry: (_, _) => null,
    overrides: [
      appEnvironmentProvider.overrideWithValue(const AppEnvironment(platform: 'android', appVersion: '1.0.0')),
      tokenStoreProvider.overrideWithValue(MemoryTokenStore()),
      databaseProvider.overrideWithValue(db),
      authRepositoryProvider.overrideWithValue(repo),
      catalogRepositoryProvider.overrideWithValue(catalog),
      teacherRepositoryProvider.overrideWithValue(teachers),
      accessRepositoryProvider.overrideWithValue(access),
      questionRepositoryProvider.overrideWithValue(questions),
      flashcardRepositoryProvider.overrideWithValue(flashcards),
      learningRepositoryProvider.overrideWithValue(learning),
      myDecksRepositoryProvider.overrideWithValue(myDecks),
      reportRepositoryProvider.overrideWithValue(reports),
      homeRepositoryProvider.overrideWithValue(home),
      loyaltyRepositoryProvider.overrideWithValue(loyalty),
      bannerImageBuilderProvider.overrideWithValue((_, b) => Center(child: Text('banner:${b.titleAr}'))),
      externalUrlLauncherProvider.overrideWithValue((uri) async => launched.add(uri)),
      imagePickProvider.overrideWithValue(({required camera, required maxSide}) async => pickedImage),
      // Offline packs are off unless a test turns them on (they need a scripted server).
      offlinePacksAvailableProvider.overrideWithValue(offlinePacks),
      connectivityChangesProvider.overrideWithValue(const Stream.empty()),
      onWifiProvider.overrideWithValue(() async => true),
      ...extraOverrides,
      cardImageBuilderProvider.overrideWithValue((_, image) => Center(child: Text('img:${image.mediaId}'))),
      cardImagePrefetchProvider.overrideWithValue((_, _) {}),
      localImageBuilderProvider.overrideWithValue((_, bytes) => Text('local-image:${bytes.length}')),
      if (clock != null) clockProvider.overrideWithValue(clock),
      couponRedemptionProvider.overrideWithValue(couponRedemption),
      remoteConfigProvider.overrideWith((ref) async => config),
    ],
  );
  addTearDown(container.dispose);

  await tester.pumpWidget(UncontrolledProviderScope(container: container, child: const PlengoApp()));
  await tester.pumpAndSettle();
  return (
    repo: repo,
    catalog: catalog,
    teachers: teachers,
    access: access,
    questions: questions,
    flashcards: flashcards,
    learning: learning,
    myDecks: myDecks,
    reports: reports,
    home: home,
    loyalty: loyalty,
    launched: launched,
    db: db,
    container: container,
  );
}

void registerFallbacks() {
  registerFallbackValue((levelId: '', universityId: null, facultyId: null, academicYearId: null));
  registerFallbackValue((subjectId: '', teacherTrackId: null, unitId: null, lessonId: null));
  registerFallbackValue(SrsStore(AppDatabase(NativeDatabase.memory())));
  registerFallbackValue(MyDecksStore(AppDatabase(NativeDatabase.memory())));
  registerFallbackValue(ReportItemType.question);
  registerFallbackValue(ReportReason.other);
}

Finder fieldByKey(String key) => find.byKey(Key(key));

/// A label by its full text, whether it is a plain [Text] or a [FitText] that had to shrink or cut
/// trailing words.
Finder findLabel(String text) =>
    find.byWidgetPredicate((w) => (w is FitText && w.text == text) || (w is Text && w.data == text));

final _wordChar = RegExp(r'[\p{L}\p{N}\p{M}]', unicode: true);

/// The paragraphs on screen whose lines break inside a word ("Vocabula|ry"), as `text @ offset`.
/// Flutter only does that when one word is wider than its box; tight labels use FitText instead.
List<String> splitWords(WidgetTester tester) {
  final out = <String>[];
  for (final p in tester.allRenderObjects.whereType<RenderParagraph>()) {
    if (!p.hasSize || p.size.isEmpty) continue;
    final text = p.text.toPlainText(includeSemanticsLabels: false);
    // The paragraph laid out again the same way, to read its line boundaries.
    final painter = TextPainter(
      text: p.text,
      textDirection: p.textDirection,
      textAlign: p.textAlign,
      textScaler: p.textScaler,
      maxLines: p.maxLines,
      locale: p.locale,
      strutStyle: p.strutStyle,
      textWidthBasis: p.textWidthBasis,
      textHeightBehavior: p.textHeightBehavior,
    )..layout(maxWidth: p.softWrap ? p.constraints.maxWidth : double.infinity);
    var offset = 0;
    while (offset < text.length) {
      final line = painter.getLineBoundary(TextPosition(offset: offset));
      if (line.end <= offset) break;
      final end = line.end;
      if (end < text.length && _wordChar.hasMatch(text[end - 1]) && _wordChar.hasMatch(text[end])) {
        out.add('$text @ $end');
        break;
      }
      offset = end;
    }
    painter.dispose();
  }
  return out;
}

/// Expects no word on screen to be split across lines (see [splitWords]).
void expectNoSplitWords(WidgetTester tester, {String? reason}) =>
    expect(splitWords(tester), isEmpty, reason: reason ?? 'a word is split across lines');
