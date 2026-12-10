import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:plengo/app/providers.dart';
import 'package:plengo/app/router.dart';
import 'package:plengo/core/api/api_exception.dart';

import 'helpers.dart';

String location(PumpedApp app) => app.container.read(routerProvider).state.uri.path;

/// Opening the app without a connection (spec §22, owner request: the web app offline like the APK):
/// the last signed-in profile lets the student in to study downloaded content; the server decides
/// again once the connection returns.
void main() {
  const offline = ApiException('NETWORK_ERROR', ApiException.networkMessage);
  final cachedMe = {AuthController.meCacheKey: jsonEncode(testMe.toJson())};

  testWidgets('offline start with a remembered profile opens the app signed in', (tester) async {
    final app = await pumpApp(
      tester,
      storedValues: cachedMe,
      arrange: (repo) => when(() => repo.restoreSession()).thenThrow(offline),
      arrangeHome: (h) => when(() => h.home()).thenThrow(offline),
    );
    expect(location(app), Routes.home);
    expect(find.text('أنت غير متصل بالإنترنت'), findsOneWidget);
    expect(app.container.read(authControllerProvider.notifier).offlineSession, isTrue);
  });

  testWidgets('offline start without a remembered profile keeps the retry on the splash', (tester) async {
    final app = await pumpApp(tester, arrange: (repo) => when(() => repo.restoreSession()).thenThrow(offline));
    expect(location(app), Routes.splash);
    expect(find.text('إعادة المحاولة'), findsOneWidget);
  });

  testWidgets('a server that refuses the session at start signs out, whatever is remembered', (tester) async {
    final app = await pumpApp(
      tester,
      storedValues: cachedMe,
      arrange: (repo) => when(() => repo.restoreSession()).thenAnswer((_) async => null),
    );
    expect(location(app), Routes.login);
    expect(await app.db.getValue(AuthController.meCacheKey), isNull);
  });

  testWidgets('back online: a refused session signs out, a valid one is confirmed', (tester) async {
    final app = await pumpApp(
      tester,
      storedValues: cachedMe,
      arrange: (repo) => when(() => repo.restoreSession()).thenThrow(offline),
      arrangeHome: (h) => when(() => h.home()).thenThrow(offline),
    );
    final auth = app.container.read(authControllerProvider.notifier);

    // Still offline: nothing changes.
    await auth.revalidate();
    expect(location(app), Routes.home);
    expect(auth.offlineSession, isTrue);

    // The server answers and refuses the session.
    when(() => app.repo.restoreSession()).thenAnswer((_) async => null);
    await auth.revalidate();
    await tester.pumpAndSettle();
    expect(location(app), Routes.login);
    expect(await app.db.getValue(AuthController.meCacheKey), isNull);
  });

  testWidgets('signing in remembers the profile for the next offline start', (tester) async {
    final app = await pumpApp(
      tester,
      signedInAs: testMe,
      arrange: (repo) => when(() => repo.logout()).thenAnswer((_) async {}),
    );
    expect(await app.db.getValue(AuthController.meCacheKey), jsonEncode(testMe.toJson()));
    await app.container.read(authControllerProvider.notifier).logout();
    expect(await app.db.getValue(AuthController.meCacheKey), isNull);
  });

  test('API errors are not retried automatically (an offline screen must not stay a skeleton)', () {
    expect(appRetry(0, offline), isNull);
    expect(appRetry(0, const ApiException('SERVER_ERROR', 'x', statusCode: 503)), isNull);
    expect(appRetry(0, Exception('other')), isNotNull);
  });
}
