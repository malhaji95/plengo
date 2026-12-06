import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../features/access/access_providers.dart';
import '../features/access/my_access_screen.dart';
import '../features/access/redeem_screen.dart';
import '../features/account/account_screen.dart';
import '../features/account/placement_screen.dart';
import '../features/account/sessions_screen.dart';
import '../features/auth/forgot_password_screen.dart';
import '../features/auth/login_screen.dart';
import '../features/auth/register_screen.dart';
import '../features/auth/reset_password_screen.dart';
import '../features/auth/verify_email_screen.dart';
import '../features/flashcards/browse_screen.dart';
import '../features/flashcards/deck_screen.dart';
import '../features/flashcards/decks_screen.dart';
import '../features/flashcards/review_tab.dart';
import '../features/flashcards/study_screen.dart';
import '../features/bookmarks/saved_tab.dart';
import '../features/debug/widget_catalog_screen.dart';
import '../features/diagrams/diagrams_screen.dart';
import '../features/home/home_tab.dart';
import '../features/home/notification_screens.dart';
import '../features/home/streak_screen.dart';
import '../features/learning/mistakes_screen.dart';
import '../features/legal/legal_screen.dart';
import '../features/learning/stats_screen.dart';
import '../features/loyalty/loyalty_screen.dart';
import '../features/make_cards/create_group_screen.dart';
import '../features/make_cards/group_screens.dart';
import '../features/make_cards/make_cards_screen.dart';
import '../features/my_subjects/my_subjects_screen.dart';
import '../features/plengo_cards/plengo_cards_screen.dart';
import '../features/practice/practice_screen.dart';
import '../features/onboarding/goal_step_screen.dart';
import '../features/my_decks/card_editor_screen.dart';
import '../features/my_decks/my_deck_screen.dart';
import '../features/my_decks/my_decks_screen.dart';
import '../features/quizzes/attempt_route.dart';
import '../features/quizzes/quizzes_screen.dart';
import '../features/quizzes/random_practice_screen.dart';
import '../features/quizzes/results_screen.dart';
import '../features/questions/questions_screen.dart';
import '../features/subjects/lesson_screen.dart';
import '../features/shell/home_shell.dart';
import '../features/splash/splash_screen.dart';
import '../features/subjects/subject_screen.dart';
import '../features/subjects/subjects_screen.dart';
import '../features/teachers/teacher_screen.dart';
import '../features/teachers/teachers_screen.dart';
import '../features/teachers/track_screen.dart';
import '../features/update/force_update_screen.dart';
import 'providers.dart';
import '../features/offline/offline_storage_screen.dart';

abstract final class Routes {
  static const splash = '/splash';
  static const update = '/update';
  static const login = '/login';
  static const register = '/register';
  static const verifyEmail = '/verify-email';
  static const forgotPassword = '/forgot-password';
  static const resetPassword = '/reset-password';
  static const home = '/home';
  static const notifications = '/notifications';
  static const notificationSettings = '/account/notifications';
  static const subjects = '/subjects';
  static const review = '/review';
  static const saved = '/saved';
  static const account = '/account';
  static const sessions = '/account/sessions';
  static const placement = '/account/placement';
  static const following = '/account/following';
  static const myAccess = '/account/access';
  static const offlineStorage = '/account/offline';
  static const teachers = '/teachers';
  static const tracks = '/tracks';
  static const redeem = '/redeem';
  static const decks = '/decks';
  static const dueStudy = '/review/study';
  static const mistakes = '/review/mistakes';
  static const stats = '/review/stats';
  static const myDecks = '/review/my-decks';

  /// Full-screen study and browse of the student's decks: `/my-decks/<id>/study|browse`.
  static const myDeckStudy = '/my-decks';
  static const quizzes = '/quizzes';
  static const attempts = '/attempts';
  static const randomPractice = '/practice/random';

  /// v3 places (V3_PLAN §1). Branches of the tab shell; see `ShellBranch` for their indices.
  static const practice = '/practice';

  /// Practice setup for one subject: `/practice/<subjectId>`.
  static const practiceSetup = '/practice';

  /// رسمات العلوم; `?subjectId=` preselects the subject.
  static const practiceDiagrams = '/practice/diagrams';

  /// نقاطي: loyalty balance, rewards and history (V3_PLAN §10).
  static const loyalty = '/loyalty';
  static const mySubjects = '/my-subjects';

  /// `?subjectId=` narrows the Plengo decks to one subject.
  static const plengoCards = '/plengo-cards';
  static const makeCards = '/make-cards';

  /// The creation flow: `?subjectId=&template=`.
  static const makeCardsNew = '/make-cards/new';

  /// The student's own groups; `?subjectId=` narrows them to one subject.
  static const makeCardsGroups = '/make-cards/groups';

  /// Redesign v2 screens (placeholders until they are built; nothing links to them yet).
  static const onboardingGoal = '/onboarding/goal';
  static const streak = '/streak';

  /// Debug builds only: the redesign component catalogue.
  static const debugCatalog = '/debug/catalog';

  static const public = {login, register, verifyEmail, forgotPassword, resetPassword};

  /// Readable signed in or out (store listings link to them).
  static const privacy = '/privacy';
  static const terms = '/terms';
  static const legal = {privacy, terms};
}

/// Bridges Riverpod auth/update state to GoRouter's refresh mechanism.
class _RouterRefresh extends ChangeNotifier {
  _RouterRefresh(Ref ref) {
    // Only a change of signed-in status matters for redirects; profile edits must not reset the stack.
    ref.listen(
      authControllerProvider.select((s) => (s.isLoading, s.hasError, s.value != null)),
      (_, _) => notifyListeners(),
    );
    ref.listen(updateRequiredProvider, (_, _) => notifyListeners());
  }
}

/// `couponRedemption` is the compile-time flag (see [couponRedemptionProvider]). When false the redeem route is not
/// registered at all (spec §8.7, §37.5).
GoRouter buildRouter(Ref ref, {required bool couponRedemption}) {
  // Web: pushed screens (e.g. register) show their own URL too (spec §24 deep links).
  GoRouter.optionURLReflectsImperativeAPIs = true;
  return GoRouter(
    initialLocation: Routes.splash,
    refreshListenable: _RouterRefresh(ref),
    redirect: (context, state) {
      final location = state.matchedLocation;
      // The bare site root, e.g. the installed web app's start URL `/?source=pwa`, is the splash.
      if (state.uri.path == '/') return Routes.splash;
      if (ref.read(updateRequiredProvider)) return location == Routes.update ? null : Routes.update;
      if (Routes.legal.contains(location)) return null;

      final auth = ref.read(authControllerProvider);
      if (auth.isLoading || auth.hasError) {
        // Remember a deep link (e.g. /subjects/<id> after a web reload) while the session restores.
        if (location == Routes.splash) return null;
        return Uri(path: Routes.splash, queryParameters: {'from': state.uri.toString()}).toString();
      }

      final signedIn = auth.value != null;
      if (!signedIn) return Routes.public.contains(location) ? null : Routes.login;
      if (location == Routes.splash) {
        final from = state.uri.queryParameters['from'];
        final safe = from != null && from.startsWith('/') && !from.startsWith('//');
        return safe && !Routes.public.contains(Uri.parse(from).path) && Uri.parse(from).path != Routes.splash
            ? from
            : Routes.home;
      }
      if (Routes.public.contains(location) || location == Routes.update) return Routes.home;
      return null;
    },
    routes: [
      GoRoute(path: Routes.splash, builder: (_, _) => const SplashScreen()),
      GoRoute(path: Routes.update, builder: (_, _) => const ForceUpdateScreen()),
      GoRoute(
        path: Routes.login,
        builder: (_, state) => LoginScreen(initialEmail: state.uri.queryParameters['email']),
      ),
      GoRoute(path: Routes.register, builder: (_, _) => const RegisterScreen()),
      GoRoute(
        path: Routes.privacy,
        builder: (_, _) => const LegalScreen(document: LegalDocument.privacy),
      ),
      GoRoute(
        path: Routes.terms,
        builder: (_, _) => const LegalScreen(document: LegalDocument.terms),
      ),
      GoRoute(
        path: Routes.verifyEmail,
        builder: (_, state) => VerifyEmailScreen(email: state.uri.queryParameters['email'] ?? ''),
      ),
      GoRoute(path: Routes.forgotPassword, builder: (_, _) => const ForgotPasswordScreen()),
      GoRoute(
        path: Routes.resetPassword,
        builder: (_, state) => ResetPasswordScreen(email: state.uri.queryParameters['email'] ?? ''),
      ),
      // Before the shell, so `/practice/random` is not read as the practice setup of a subject «random».
      GoRoute(
        path: Routes.randomPractice,
        builder: (_, state) => RandomPracticeScreen(
          subjectId: state.uri.queryParameters['subjectId'] ?? '',
          teacherTrackId: state.uri.queryParameters['teacherTrackId'],
        ),
      ),
      // Branch order is `ShellBranch`: the five bottom-bar places, then المراجعة, المحفوظات and the two
      // card places that only the drawer lists.
      StatefulShellRoute.indexedStack(
        builder: (_, _, shell) => HomeShell(shell: shell),
        branches: [
          StatefulShellBranch(
            routes: [GoRoute(path: Routes.home, builder: (_, _) => const HomeTab())],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: Routes.subjects,
                builder: (_, _) => const SubjectsScreen(),
                routes: [
                  GoRoute(
                    path: ':id',
                    builder: (_, state) => SubjectScreen(subjectId: state.pathParameters['id']!),
                    routes: [
                      GoRoute(
                        path: 'decks',
                        builder: (_, state) => SubjectDecksRoute(subjectId: state.pathParameters['id']!),
                      ),
                      GoRoute(
                        path: 'lessons/:lessonId',
                        builder: (_, state) => LessonScreen(
                          subjectId: state.pathParameters['id']!,
                          lessonId: state.pathParameters['lessonId']!,
                        ),
                      ),
                      GoRoute(
                        path: 'quizzes',
                        builder: (_, state) => SubjectQuizzesRoute(
                          subjectId: state.pathParameters['id']!,
                          lessonId: state.uri.queryParameters['lessonId'],
                        ),
                      ),
                      GoRoute(
                        path: 'questions',
                        builder: (_, state) => SubjectQuestionsRoute(
                          subjectId: state.pathParameters['id']!,
                          unitId: state.uri.queryParameters['unitId'],
                          lessonId: state.uri.queryParameters['lessonId'],
                          categoryIds: state.uri.queryParameters['categoryIds'],
                        ),
                      ),
                    ],
                  ),
                ],
              ),
              GoRoute(
                path: Routes.teachers,
                builder: (_, _) => const TeachersScreen(),
                routes: [
                  GoRoute(
                    path: ':id',
                    builder: (_, state) => TeacherScreen(teacherId: state.pathParameters['id']!),
                  ),
                ],
              ),
              GoRoute(
                path: '${Routes.tracks}/:id',
                builder: (_, state) => TrackScreen(trackId: state.pathParameters['id']!),
                routes: [
                  GoRoute(
                    path: 'questions',
                    builder: (_, state) => TrackQuestionsRoute(trackId: state.pathParameters['id']!),
                  ),
                  GoRoute(
                    path: 'decks',
                    builder: (_, state) => TrackDecksRoute(trackId: state.pathParameters['id']!),
                  ),
                  GoRoute(
                    path: 'quizzes',
                    builder: (_, state) => TrackQuizzesRoute(trackId: state.pathParameters['id']!),
                  ),
                ],
              ),
              GoRoute(
                path: '${Routes.quizzes}/:id',
                builder: (_, state) => QuizScreen(quizId: state.pathParameters['id']!),
              ),
              GoRoute(
                path: '${Routes.decks}/:id',
                builder: (_, state) => DeckScreen(deckId: state.pathParameters['id']!),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: Routes.practice,
                builder: (_, _) => const PracticeHomeScreen(),
                routes: [
                  // Before `:subjectId`.
                  GoRoute(
                    path: 'diagrams',
                    builder: (_, state) => DiagramsScreen(
                      subjectId: state.uri.queryParameters['subjectId'],
                      teacherTrackId: state.uri.queryParameters['teacherTrackId'],
                    ),
                  ),
                  GoRoute(
                    path: ':subjectId',
                    builder: (_, state) => PracticeSetupScreen(subjectId: state.pathParameters['subjectId']!),
                  ),
                ],
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: Routes.mySubjects, builder: (_, _) => const MySubjectsScreen())],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: Routes.account,
                builder: (_, _) => const AccountScreen(),
                routes: [
                  GoRoute(path: 'sessions', builder: (_, _) => const SessionsScreen()),
                  GoRoute(path: 'placement', builder: (_, _) => const PlacementScreen()),
                  GoRoute(path: 'following', builder: (_, _) => const FollowedTeachersScreen()),
                  GoRoute(path: 'access', builder: (_, _) => const MyAccessScreen()),
                  GoRoute(path: 'offline', builder: (_, _) => const OfflineStorageScreen()),
                  GoRoute(path: 'notifications', builder: (_, _) => const NotificationSettingsScreen()),
                ],
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: Routes.review,
                builder: (_, _) => const ReviewTab(),
                routes: [
                  GoRoute(path: 'mistakes', builder: (_, _) => const MistakesScreen()),
                  GoRoute(
                    path: 'my-decks',
                    builder: (_, _) => const MyDecksScreen(),
                    routes: [
                      GoRoute(
                        path: ':id',
                        builder: (_, state) => MyDeckScreen(deckId: state.pathParameters['id']!),
                        routes: [
                          GoRoute(
                            path: 'cards/new',
                            builder: (_, state) => CardEditorScreen(deckId: state.pathParameters['id']!),
                          ),
                          GoRoute(
                            path: 'cards/:cardId',
                            builder: (_, state) => CardEditorScreen(
                              deckId: state.pathParameters['id']!,
                              cardId: state.pathParameters['cardId'],
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                  GoRoute(
                    path: 'stats',
                    builder: (_, _) => const StatsScreen(),
                    routes: [
                      GoRoute(
                        path: 'subjects/:id',
                        builder: (_, state) => SubjectStatsScreen(subjectId: state.pathParameters['id']!),
                      ),
                    ],
                  ),
                ],
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: Routes.saved,
                builder: (_, state) => SavedTab(
                  filter: state.uri.queryParameters['filter'],
                  subjectId: state.uri.queryParameters['subjectId'],
                ),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: Routes.plengoCards,
                builder: (_, state) => PlengoCardsScreen(subjectId: state.uri.queryParameters['subjectId']),
                routes: [
                  GoRoute(
                    path: 'decks/:id',
                    builder: (_, state) => DeckScreen(deckId: state.pathParameters['id']!),
                  ),
                ],
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: Routes.makeCards,
                builder: (_, state) => MakeCardsScreen(subjectId: state.uri.queryParameters['subjectId']),
                routes: [
                  GoRoute(
                    path: 'new',
                    builder: (_, state) => CreateGroupScreen(
                      subjectId: state.uri.queryParameters['subjectId'],
                      templateKey: state.uri.queryParameters['template'],
                    ),
                  ),
                  GoRoute(
                    path: 'groups',
                    builder: (_, state) => MyGroupsScreen(subjectId: state.uri.queryParameters['subjectId']),
                    routes: [
                      GoRoute(
                        path: ':id',
                        builder: (_, state) => GroupScreen(deckId: state.pathParameters['id']!),
                        routes: [
                          GoRoute(
                            path: 'edit',
                            builder: (_, state) => EditGroupScreen(deckId: state.pathParameters['id']!),
                          ),
                          GoRoute(
                            path: 'add',
                            builder: (_, state) => CreateGroupScreen(deckId: state.pathParameters['id']!),
                          ),
                          GoRoute(
                            path: 'settings',
                            builder: (_, state) => GroupSettingsScreen(deckId: state.pathParameters['id']!),
                          ),
                          GoRoute(
                            path: 'cards',
                            builder: (_, state) => GroupCardsScreen(deckId: state.pathParameters['id']!),
                            routes: [
                              GoRoute(
                                path: ':cardId',
                                builder: (_, state) => CardEditorScreen(
                                  deckId: state.pathParameters['id']!,
                                  cardId: state.pathParameters['cardId'],
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ],
                  ),
                ],
              ),
            ],
          ),
        ],
      ),
      GoRoute(path: Routes.notifications, builder: (_, _) => const NotificationsScreen()),
      // Full-screen study modes (outside the tab shell).
      GoRoute(
        path: '${Routes.decks}/:id/browse',
        builder: (_, state) => BrowseScreen(deckId: state.pathParameters['id']!),
      ),
      GoRoute(
        path: '${Routes.decks}/:id/study',
        builder: (_, state) => StudyScreen(
          source: (deckId: state.pathParameters['id']!, myDeckId: null, subjectId: null),
          title: 'مراجعة',
        ),
      ),
      GoRoute(
        path: '${Routes.myDeckStudy}/:id/study',
        builder: (_, state) => StudyScreen(
          source: (deckId: null, myDeckId: state.pathParameters['id']!, subjectId: null),
          title: 'مراجعة',
        ),
      ),
      GoRoute(
        path: '${Routes.myDeckStudy}/:id/browse',
        builder: (_, state) => MyBrowseScreen(deckId: state.pathParameters['id']!),
      ),
      GoRoute(
        path: Routes.dueStudy,
        builder: (_, state) => StudyScreen(
          source: (deckId: null, myDeckId: null, subjectId: state.uri.queryParameters['subjectId']),
          title: 'كل البطاقات المستحقة',
        ),
      ),
      // Attempts are full-screen: practice, exam or results (spec §15).
      GoRoute(
        path: '${Routes.attempts}/:id',
        builder: (_, state) => AttemptRoute(attemptId: state.pathParameters['id']!),
      ),
      GoRoute(
        path: '${Routes.attempts}/:id/results',
        builder: (_, state) => ResultsScreen(attemptId: state.pathParameters['id']!),
      ),
      if (couponRedemption) GoRoute(path: Routes.redeem, builder: (_, _) => const RedeemScreen()),
      GoRoute(path: Routes.onboardingGoal, builder: (_, _) => const GoalStepScreen()),
      GoRoute(path: Routes.streak, builder: (_, _) => const StreakScreen()),
      GoRoute(path: Routes.loyalty, builder: (_, _) => const LoyaltyScreen()),
      if (kDebugMode) GoRoute(path: Routes.debugCatalog, builder: (_, _) => const WidgetCatalogScreen()),
    ],
  );
}

final routerProvider = Provider<GoRouter>((ref) {
  final router = buildRouter(ref, couponRedemption: ref.read(couponRedemptionProvider));
  ref.onDispose(router.dispose);
  return router;
});
