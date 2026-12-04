import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:drift/drift.dart' show Value;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plengo/core/api/api_client.dart';
import 'package:plengo/core/api/api_exception.dart';
import 'package:plengo/core/api/generated/export.dart';
import 'package:plengo/core/auth/token_store.dart';
import 'package:plengo/core/catalog/catalog_repository.dart';
import 'package:plengo/core/content/question_repository.dart';
import 'package:plengo/core/db/app_database.dart';
import 'package:plengo/core/offline/local_learning.dart';
import 'package:plengo/core/offline/offline_content.dart';
import 'package:plengo/core/offline/offline_repositories.dart';
import 'package:plengo/core/offline/pack_downloader.dart';
import 'package:plengo/core/offline/pack_files.dart';
import 'package:plengo/core/offline/pack_store.dart';
import 'package:plengo/features/diagrams/diagram_repository.dart';
import 'package:plengo/features/reports/report_sheet.dart';

import 'api_client_test.dart' show ok;
import 'helpers.dart' as h;

const subject = '11111111-1111-4111-8111-111111111111';
const unit = '22222222-2222-4222-8222-222222222222';
const deckKey = 'subject:$subject:-:deck.d1';
const questionsKey = 'subject:$subject:$unit:questions';
final t0 = DateTime.utc(2026, 9, 28, 9).millisecondsSinceEpoch;

/// A scripted server for pack downloads (spec §22.10). Items and versions can change between calls.
class PackServer implements HttpClientAdapter {
  final calls = <RequestOptions>[];
  final items = <String, Map<String, Object?>>{}; // id -> item json (with version)
  final packs = <String, List<String>>{};
  var premium = false;
  var normalizationVersion = 1;
  Map<String, Object?> Function(RequestOptions o)? leases;
  Map<String, Object?> Function(RequestOptions o)? sync;
  Map<String, Object?>? outline;
  bool offline = false;
  final reports = <Map<String, Object?>>[];
  Duration imageDelay = Duration.zero;
  var imagesInFlight = 0;
  var maxImagesInFlight = 0;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? body, Future<void>? cancel) async {
    calls.add(o);
    if (offline) throw DioException.connectionError(requestOptions: o, reason: 'offline');
    Object? json;
    final path = o.uri.path;
    if (o.uri.host == 'cdn.test') {
      imagesInFlight++;
      if (imagesInFlight > maxImagesInFlight) maxImagesInFlight = imagesInFlight;
      await Future<void>.delayed(imageDelay);
      imagesInFlight--;
      return ResponseBody.fromBytes(utf8.encode('image:${o.uri.pathSegments.last}'), 200);
    }
    if (path.endsWith('/manifest')) {
      final key = Uri.decodeComponent(path.split('/packs/')[1].replaceAll('/manifest', ''));
      final ids = packs[key]!;
      json = ok({
        'packKey': key,
        'version': ids.map((id) => '$id@${items[id]!['version']}').join(','),
        'premium': premium,
        'normalizationVersion': normalizationVersion,
        'items': [
          for (final id in ids) {'type': items[id]!['type'], 'id': id, 'version': items[id]!['version']},
        ],
      });
    } else if (path.endsWith('/items')) {
      final key = Uri.decodeComponent(path.split('/packs/')[1].replaceAll('/items', ''));
      final wanted = (o.queryParameters['ids'] as String?)?.split(',').toSet();
      json = ok({
        'items': [
          for (final id in packs[key]!)
            if (wanted == null || wanted.contains(id)) items[id],
        ],
        'nextCursor': null,
        'urlsExpireAt': '2026-09-28T10:00:00Z',
      });
    } else if (path.endsWith('/licenses/refresh')) {
      json = leases!(o);
    } else if (path == '/api/v1/subjects/$subject' && outline != null) {
      json = ok(outline!);
    } else if (path.endsWith('/offline/sync')) {
      json = sync!(o);
    } else if (path == '/api/v1/reports') {
      reports.add(jsonDecode(jsonEncode(o.data)) as Map<String, Object?>);
      json = ok({
        'id': 'r${reports.length}',
        'itemType': 'question',
        'itemId': 'q1',
        'reason': 'typo',
        'note': null,
        'status': 'open',
        'createdAt': '',
        'resolvedAt': null,
      });
    } else {
      json = {
        'success': false,
        'data': null,
        'error': {'code': 'NOT_FOUND', 'message': 'x'},
      };
    }
    return ResponseBody.fromString(
      jsonEncode(json),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

Map<String, Object?> image(String id, {int version = 1}) => {
  'mediaId': id,
  'version': version,
  'url': 'https://cdn.test/$id-$version',
  'width': 10,
  'height': 10,
  'sizeBytes': 1000,
};

Map<String, Object?> deckItem({bool free = false, List<String> cards = const ['c1', 'c2'], int version = 1}) => {
  'type': 'deck',
  'id': 'd1',
  'version': version,
  'question': null,
  'card': null,
  'quiz': null,
  'deck': {
    'id': 'd1',
    'subjectId': subject,
    'teacherTrackId': null,
    'unitId': unit,
    'lessonId': null,
    'titleAr': 'رموز العناصر',
    'description': null,
    'isFree': free,
    'sortOrder': 0,
    'cardIds': cards,
  },
};

Map<String, Object?> cardItem(String id, {int version = 1}) => {
  'type': 'card',
  'id': id,
  'version': version,
  'question': null,
  'deck': null,
  'quiz': null,
  'card': {'id': id, 'deckId': 'd1', 'sortOrder': 0, 'front': image('$id-f', version: version), 'back': image('$id-b')},
};

Map<String, Object?> questionItem(
  String id, {
  String type = 'mcq',
  bool free = true,
  List<String> accepted = const [],
  int version = 1,
  String? lessonId,
  String? categoryId,
}) => {
  'type': 'question',
  'id': id,
  'version': version,
  'deck': null,
  'card': null,
  'quiz': null,
  'question': {
    'id': id,
    'type': type,
    'subjectId': subject,
    'teacherTrackId': null,
    'unitId': unit,
    'lessonId': lessonId,
    'categoryId': categoryId,
    'sortOrder': 0,
    'difficulty': null,
    'isFree': free,
    'questionText': 'سؤال $id',
    'explanation': 'شرح',
    'options': type == 'written'
        ? <Object?>[]
        : [
            {'id': '$id-ok', 'text': 'صحيح', 'isCorrect': true},
            {'id': '$id-no', 'text': 'خطأ', 'isCorrect': false},
          ],
    'acceptedAnswers': [
      for (final a in accepted) {'original': a, 'normalized': a, 'normalizationVersion': 1},
    ],
  },
};

/// A question category item (v3 §3): global when [subjectId] is null.
Map<String, Object?> categoryItem(
  String id,
  String name, {
  String? parentId,
  String? subjectId,
  int sortOrder = 0,
  int version = 1,
}) => {
  'type': 'category',
  'id': id,
  'version': version,
  'question': null,
  'deck': null,
  'card': null,
  'quiz': null,
  'category': {
    'id': id,
    'subjectId': subjectId,
    'parentId': parentId,
    'code': id,
    'nameAr': name,
    'sortOrder': sortOrder,
  },
};

/// A diagram item (v3 §9): label 1 «النواة», label 2 «الميتوكوندريا» / «المتقدرة» (its key folded ة → ه
/// as the server sends it), label 3 «إنزيم».
Map<String, Object?> diagramItem(String id, {bool free = true, String? lessonId, int version = 1, int sortOrder = 0}) =>
    {
      'type': 'diagram',
      'id': id,
      'version': version,
      'question': null,
      'deck': null,
      'card': null,
      'quiz': null,
      'category': null,
      'diagram': {
        'id': id,
        'subjectId': subject,
        'teacherTrackId': null,
        'unitId': unit,
        'lessonId': lessonId,
        'titleAr': 'رسمة $id',
        'isFree': free,
        'sortOrder': sortOrder,
        'image': image('$id-img', version: version),
        'labels': [
          {
            'id': '$id-l2',
            'number': 2,
            'x': null,
            'y': null,
            'acceptedAnswers': [
              {'original': 'الميتوكوندريا', 'normalized': 'الميتوكوندريا', 'normalizationVersion': 1},
              {'original': 'المتقدرة', 'normalized': 'المتقدره', 'normalizationVersion': 1},
            ],
          },
          {
            'id': '$id-l1',
            'number': 1,
            'x': 0.25,
            'y': 0.5,
            'acceptedAnswers': [
              {'original': 'النواة', 'normalized': 'النواه', 'normalizationVersion': 1},
            ],
          },
          {
            'id': '$id-l3',
            'number': 3,
            'x': null,
            'y': null,
            'acceptedAnswers': [
              {'original': 'إنزيم', 'normalized': 'انزيم', 'normalizationVersion': 1},
            ],
          },
        ],
      },
    };

OfflinePack packOf(String key, {String kind = 'deck', bool premium = false, String? deckId = 'd1'}) => OfflinePack(
  packKey: key,
  kind: OfflinePackKind.values.firstWhere((k) => k.json == kind),
  unitId: kind == 'deck' ? null : unit,
  deckId: kind == 'deck' ? deckId : null,
  titleAr: 'حزمة',
  itemCount: 3,
  sizeBytes: 3000,
  version: 'v',
  premium: premium,
);

const scope = OfflineScope(scopeType: OfflineScopeScopeType.subject, subjectId: subject, teacherTrackId: null);

void main() {
  late AppDatabase db;
  late PackStore store;
  late MemoryPackFiles files;
  late PackServer server;
  late ApiClient client;
  late int now;
  late bool wifi;

  setUp(() {
    db = AppDatabase(NativeDatabase.memory());
    store = PackStore(db);
    files = MemoryPackFiles();
    server = PackServer();
    client = ApiClient(
      baseUrl: 'http://api.test',
      tokens: MemoryTokenStore(),
      platform: 'android',
      appVersion: '1.0.0',
      useCookies: false,
      adapter: server,
    );
    now = t0;
    wifi = true;
  });
  tearDown(() => db.close());

  PackDownloader downloader() =>
      PackDownloader(client: client, store: store, files: files, onWifi: () async => wifi, clock: () => now);
  LeaseManager leases() => LeaseManager(client: client, store: store, files: files, clock: () => now);
  OfflineContent content() => OfflineContent(store: store, leases: leases(), files: files);

  void serveDeck({bool free = true}) {
    server.items
      ..['d1'] = deckItem(free: free)
      ..['c1'] = cardItem('c1')
      ..['c2'] = cardItem('c2');
    server.packs[deckKey] = ['d1', 'c1', 'c2'];
    server.premium = !free;
  }

  Future<void> download(String key, {String kind = 'deck', bool premium = false, bool mobileData = false}) async {
    final d = downloader();
    await d.enqueue(
      packOf(key, kind: kind, premium: premium),
      scope: scope,
      scopeTitle: 'الكيمياء',
    );
    await d.download(key, allowMobileData: mobileData);
  }

  group('downloads (§22.2, §22.3)', () {
    test('a downloaded deck works without the network: cards and encrypted images come from the device', () async {
      serveDeck();
      await download(deckKey);
      expect((await store.pack(deckKey))!.status, 'ready');
      expect(files.files, hasLength(4)); // front and back of two cards
      server.offline = true;
      final c = content();
      expect((await c.cards('d1'))!.map((x) => x.id), ['c1', 'c2']);
      expect(utf8.decode((await c.image('c1-f'))!), 'image:c1-f-1');
      final repo = OfflineFlashcardRepository(client, c);
      final study = await repo.localStudyCards('d1');
      expect(study!.first.front.localImage, isNotNull);
      // Deck metadata and cards fall back to the device offline.
      expect((await repo.deck('d1')).titleAr, 'رموز العناصر');
      expect((await repo.deckCards('d1')).cards, hasLength(2));
    });

    test('an update downloads only changed items and removes deleted ones', () async {
      serveDeck();
      await download(deckKey);
      server.calls.clear();
      server.items['c1'] = cardItem('c1', version: 2);
      server.items['d1'] = deckItem(free: true, cards: ['c1'], version: 2);
      server.packs[deckKey] = ['d1', 'c1'];
      await downloader().download(deckKey);
      final itemCalls = server.calls.where((o) => o.uri.path.endsWith('/items')).toList();
      expect(itemCalls.single.queryParameters['ids'], 'd1,c1');
      expect(server.calls.where((o) => o.uri.host == 'cdn.test').map((o) => o.uri.path), ['/c1-f-2']);
      expect((await store.itemsOf(deckKey)).keys, unorderedEquals(['d1', 'c1']));
      expect(files.files.keys.any((k) => k.contains('c2')), isFalse);
    });

    test('waits for Wi-Fi unless mobile data is allowed', () async {
      serveDeck();
      wifi = false;
      await expectLater(download(deckKey), throwsA(isA<DownloadStopped>()));
      expect((await store.pack(deckKey))!.status, 'waiting_wifi');
      expect(server.calls, isEmpty);
      await downloader().download(deckKey, allowMobileData: true);
      expect((await store.pack(deckKey))!.status, 'ready');
      await store.setWifiOnly(false);
      wifi = false;
      await downloader().download(deckKey); // setting off: no Wi-Fi needed
    });

    test('an interrupted download resumes with only the missing items', () async {
      for (var i = 0; i < 120; i++) {
        server.items['q$i'] = questionItem('q$i');
      }
      server.packs[questionsKey] = [for (var i = 0; i < 120; i++) 'q$i'];
      await downloader().enqueue(
        packOf(questionsKey, kind: 'questions'),
        scope: scope,
        scopeTitle: 'الكيمياء',
      );
      // Paused after the first chunk of 50.
      late final PackDownloader first;
      first = PackDownloader(
        client: client,
        store: store,
        files: files,
        onWifi: () async => true,
        clock: () => now,
        onProgress: (key) => first.pause(key),
      );
      await expectLater(first.download(questionsKey), throwsA(isA<DownloadStopped>()));
      expect((await store.pack(questionsKey))!.status, 'paused');
      expect((await store.itemsOf(questionsKey)).length, 50);
      server.calls.clear();
      await downloader().download(questionsKey);
      expect((await store.itemsOf(questionsKey)).length, 120);
      // Nothing already stored was fetched again.
      final fetched = server.calls
          .where((o) => o.uri.path.endsWith('/items'))
          .expand((o) => (o.queryParameters['ids'] as String).split(','))
          .toList();
      expect(fetched.toSet().length, fetched.length);
    });

    test('a large deck fetches several images at once and reports progress after each one', () async {
      final cards = [for (var i = 0; i < 20; i++) 'c$i'];
      server.items['d1'] = deckItem(cards: cards);
      for (final c in cards) {
        server.items[c] = cardItem(c);
      }
      server.packs[deckKey] = ['d1', ...cards];
      server.imageDelay = const Duration(milliseconds: 5);
      final progress = <int>[];
      late final PackDownloader d;
      d = PackDownloader(
        client: client,
        store: store,
        files: files,
        onWifi: () async => true,
        clock: () => now,
        onProgress: (key) async => progress.add((await store.pack(key))!.downloadedBytes),
      );
      await d.enqueue(packOf(deckKey), scope: scope, scopeTitle: 'الكيمياء');
      await d.download(deckKey);
      expect((await store.pack(deckKey))!.status, 'ready');
      expect(files.files, hasLength(40));
      expect(server.maxImagesInFlight, inInclusiveRange(2, 16));
      // One update per image (40) plus the final one, never going backwards.
      expect(progress.length, greaterThanOrEqualTo(40));
      await pumpEventQueue();
      expect([...progress]..sort(), progress);
    });

    test('cancelling removes the pack and its files', () async {
      serveDeck();
      await download(deckKey);
      await downloader().cancel(deckKey);
      expect(await store.pack(deckKey), isNull);
      expect(files.files, isEmpty);
    });
  });

  group('leases (§22.4)', () {
    Future<void> premiumDeck() async {
      serveDeck(free: false);
      await download(deckKey, premium: true);
    }

    Map<String, Object?> leaseReply(String status, {int? expires}) => ok({
      'serverTime': DateTime.fromMillisecondsSinceEpoch(now, isUtc: true).toIso8601String(),
      'leases': [
        {
          'scopeType': 'subject',
          'subjectId': subject,
          'teacherTrackId': null,
          'status': status,
          'expiresAt': expires == null
              ? null
              : DateTime.fromMillisecondsSinceEpoch(expires, isUtc: true).toIso8601String(),
        },
      ],
    });

    test('premium pack content needs a valid lease; free content never does', () async {
      await premiumDeck();
      server.items['q1'] = questionItem('q1');
      server.packs[questionsKey] = ['q1'];
      await download(questionsKey, kind: 'questions');
      final c = content();
      expect(await c.cards('d1'), isNull); // no lease yet
      expect(await c.question('q1'), isNotNull); // free

      server.leases = (_) => leaseReply('active', expires: now + 30 * 86400000);
      expect(await leases().refresh(), isEmpty);
      expect(await c.cards('d1'), hasLength(2));

      // 30 days offline: expired, hidden.
      now += 31 * 86400000;
      expect(await c.cards('d1'), isNull);
      expect(await c.question('q1'), isNotNull);
    });

    test('a device clock set backwards counts as expired', () async {
      await premiumDeck();
      server.leases = (_) => leaseReply('active', expires: now + 30 * 86400000);
      await leases().refresh();
      expect(await content().cards('d1'), hasLength(2));
      now -= 2 * 86400000;
      expect(await content().cards('d1'), isNull);
    });

    test('refreshes at most daily, and a revoked entitlement deletes the premium pack data', () async {
      await premiumDeck();
      var calls = 0;
      server.leases = (_) {
        calls++;
        return leaseReply('active', expires: now + 30 * 86400000);
      };
      await leases().refresh();
      await leases().refresh();
      expect(calls, 1);
      now += 86400000;
      server.leases = (_) => leaseReply('none');
      expect(await leases().refresh(), ['subject:$subject']);
      expect(await store.pack(deckKey), isNull);
      expect(files.files, isEmpty);
      expect(await store.lease('subject:$subject'), isNull);
    });
  });

  group('local grading and sync (§22.6)', () {
    late LocalAttemptStore local;
    setUp(() => local = LocalAttemptStore(db));

    Future<OfflineLearningRepository> withQuiz({int normalizationVersion = 1}) async {
      server.normalizationVersion = normalizationVersion;
      server.items
        ..['q1'] = questionItem('q1')
        ..['q2'] = questionItem('q2', type: 'written', accepted: ['دمشق'])
        ..['z1'] = {
          'type': 'quiz',
          'id': 'z1',
          'version': 1,
          'question': null,
          'deck': null,
          'card': null,
          'quiz': {
            'id': 'z1',
            'subjectId': subject,
            'teacherTrackId': null,
            'unitId': unit,
            'lessonId': null,
            'titleAr': 'اختبار الوحدة',
            'description': null,
            'allowedModes': 'both',
            'timeLimitSeconds': null,
            'passingScore': 50,
            'shuffleQuestions': false,
            'shuffleOptions': false,
            'isFree': true,
            'questionIds': ['q1', 'q2'],
          },
        };
      server.packs[questionsKey] = ['q1', 'q2'];
      server.packs['subject:$subject:$unit:quizzes'] = ['z1'];
      await download(questionsKey, kind: 'questions');
      await download('subject:$subject:$unit:quizzes', kind: 'quizzes');
      return OfflineLearningRepository(client, content: content(), local: local, clock: () => now);
    }

    StartAttemptRequest start(String id, {StartAttemptRequestSource source = StartAttemptRequestSource.curated}) =>
        StartAttemptRequest(
          clientAttemptId: id,
          source: source,
          mode: StartAttemptRequestMode.practice,
          quizId: source == StartAttemptRequestSource.curated ? 'z1' : null,
          filters: source == StartAttemptRequestSource.random ? const AttemptFilters(subjectId: subject) : null,
        );

    test('a downloaded quiz runs on the device, grades instantly and syncs once', () async {
      final repo = await withQuiz();
      server.offline = true;
      final a = await repo.start(start('aaaaaaaa-0000-4000-8000-000000000001'));
      expect(a.attempt.id, startsWith(localAttemptPrefix));
      expect(a.questions.first.options.every((o) => o.isCorrect == null), isTrue); // not revealed yet

      final wrong = await repo.check(a.attempt.id, 'q1', const CheckAttemptAnswerRequest(selectedOptionId: 'q1-no'));
      expect(wrong.isCorrect, isFalse);
      expect(wrong.correctOptionId, 'q1-ok');
      // Alef, diacritics and spaces normalize like the server's grader.
      final written = await repo.check(
        a.attempt.id,
        'q2',
        const CheckAttemptAnswerRequest(writtenAnswer: '  دِمَشْق '),
      );
      expect(written.isCorrect, isTrue);
      expect(await local.mistakeIds(), ['q1']); // the local mistakes mirror

      final done = await repo.submit(a.attempt.id, const SubmitAttemptRequest(answers: []));
      expect(done.attempt.correctCount, 1);
      expect(done.attempt.passed, isTrue);
      expect((await repo.attempt(a.attempt.id)).attempt.status, AttemptStatus.submitted);
      // Offline history shows it.
      expect((await repo.attempts(quizId: 'z1')).items.single.id, a.attempt.id);

      server.offline = false;
      Map<String, Object?>? sent;
      server.sync = (o) {
        sent = jsonDecode(jsonEncode(o.data)) as Map<String, Object?>;
        return ok({
          'results': [
            {
              'clientAttemptId': 'aaaaaaaa-0000-4000-8000-000000000001',
              'status': 'accepted',
              'reason': null,
              'attemptId': 'server-1',
              'correctCount': 1,
              'totalCount': 2,
              'mismatches': 0,
            },
          ],
        });
      };
      final sync = OfflineAttemptSync(client: client, local: local);
      expect(await sync.push(), 1);
      final payload = (sent!['attempts']! as List).single as Map;
      expect(payload['quizId'], 'z1');
      expect(payload['answers'], [
        {'questionId': 'q1', 'selectedOptionId': 'q1-no', 'flagged': false, 'localIsCorrect': false},
        {'questionId': 'q2', 'writtenAnswer': '  دِمَشْق ', 'flagged': false, 'localIsCorrect': true},
      ]);
      expect(await local.mistakeIds(), isEmpty); // the server's mistake bank takes over
      expect(await sync.push(), 0); // nothing left: the same attempt is never sent twice
    });

    test('random practice is built from pack questions when the server is unreachable', () async {
      final repo = await withQuiz();
      server.offline = true;
      final a = await repo.start(
        start('aaaaaaaa-0000-4000-8000-000000000002', source: StartAttemptRequestSource.random),
      );
      expect(a.attempt.source, AttemptSummarySource.random);
      expect(a.questions.map((q) => q.questionId), unorderedEquals(['q1', 'q2']));
    });

    test('a pack from another normalizer version sends written questions to the server', () async {
      final repo = await withQuiz(normalizationVersion: 2);
      server.offline = true;
      await expectLater(
        repo.start(start('aaaaaaaa-0000-4000-8000-000000000003')),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'NETWORK_ERROR')),
      );
      final questions = OfflineQuestionRepository(client, content());
      // The multiple-choice question still grades on the device.
      expect((await questions.check('q1', selectedOptionId: 'q1-ok')).isCorrect, isTrue);
    });
  });

  group('category filters offline (v3 §3, §5)', () {
    const l1 = 'aaaaaaaa-1111-4111-8111-000000000001';
    const l2 = 'aaaaaaaa-1111-4111-8111-000000000002';
    const otherSubject = '99999999-9999-4999-8999-999999999999';

    /// علل (global) with a child of this subject, قارن (global), and a category of another subject.
    Future<void> serveCategorised() async {
      server.items
        ..['explain'] = categoryItem('explain', 'علل', sortOrder: 1)
        ..['compare'] = categoryItem('compare', 'قارن', sortOrder: 2)
        ..['explain-chem'] = categoryItem('explain-chem', 'علل كيميائياً', parentId: 'explain', subjectId: subject)
        ..['foreign'] = categoryItem('foreign', 'فئة أخرى', subjectId: otherSubject)
        ..['q1'] = questionItem('q1', lessonId: l1, categoryId: 'explain-chem')
        ..['q2'] = questionItem('q2', lessonId: l2, categoryId: 'explain')
        ..['q3'] = questionItem('q3', lessonId: l1, type: 'written', accepted: ['دمشق'])
        ..['q4'] = questionItem('q4', lessonId: l2, type: 'true_false', categoryId: 'compare');
      server.packs[questionsKey] = ['q1', 'q2', 'q3', 'q4', 'explain', 'compare', 'explain-chem', 'foreign'];
      await download(questionsKey, kind: 'questions');
      server.offline = true;
    }

    QuestionQuery query({String? lessonId}) =>
        (subjectId: subject, teacherTrackId: null, unitId: null, lessonId: lessonId);

    test('the downloaded tree keeps parents before children, and only this subject’s own', () async {
      await serveCategorised();
      final tree = await content().categories(subject);
      expect(tree.map((c) => c.id), ['explain', 'explain-chem', 'compare']);
      expect(expandCategoryIds({'explain'}, tree), {'explain', 'explain-chem'});
      expect(expandCategoryIds({'compare'}, tree), {'compare'});
    });

    test('categories and their counts for the subject and for one lesson come from the device', () async {
      await serveCategorised();
      final repo = OfflineQuestionRepository(client, content());
      final all = await repo.categories(query());
      expect(
        [for (final c in all.items) (c.id, c.parentId, c.questionCount, c.accessibleCount)],
        [('explain', null, 1, 1), ('explain-chem', 'explain', 1, 1), ('compare', null, 1, 1)],
      );
      expect(all.uncategorized.questionCount, 1);
      // The lesson page groups by category with the parent counting its child.
      final lesson = await repo.categories(query(lessonId: l1));
      expect({for (final c in lesson.items) c.id: c.questionCount}, {'explain': 0, 'explain-chem': 1, 'compare': 0});
      expect(lesson.uncategorized.accessibleCount, 1);
      // Nothing of a subject downloaded: the network error stands.
      await expectLater(
        repo.categories((subjectId: otherSubject, teacherTrackId: null, unitId: null, lessonId: null)),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'NETWORK_ERROR')),
      );
    });

    test('a parent category lists its children’s questions offline', () async {
      await serveCategorised();
      final repo = OfflineQuestionRepository(client, content());
      final page = await repo.page(query(), categoryIds: 'explain');
      expect(page.items.map((q) => q.id), unorderedEquals(['q1', 'q2']));
      final child = await repo.page(query(), categoryIds: 'explain-chem,compare');
      expect(child.items.map((q) => q.id), unorderedEquals(['q1', 'q4']));
    });

    test('the practice setup filters (lessons, categories, types, count, all) apply to local questions', () async {
      await serveCategorised();
      final repo = OfflineLearningRepository(
        client,
        content: content(),
        local: LocalAttemptStore(db),
        clock: () => now,
      );
      var n = 0;
      Future<List<String>> draw(AttemptFilters f) async {
        final a = await repo.start(
          StartAttemptRequest(
            clientAttemptId: 'bbbbbbbb-0000-4000-8000-00000000000${n++}',
            source: StartAttemptRequestSource.random,
            mode: StartAttemptRequestMode.practice,
            filters: f,
          ),
        );
        return [for (final q in a.questions) q.questionId];
      }

      expect(
        await draw(const AttemptFilters(subjectId: subject, categoryIds: ['explain'], allQuestions: true)),
        unorderedEquals(['q1', 'q2']),
      );
      expect(
        await draw(const AttemptFilters(subjectId: subject, lessonIds: [l1], allQuestions: true)),
        unorderedEquals(['q1', 'q3']),
      );
      expect(
        await draw(
          const AttemptFilters(
            subjectId: subject,
            lessonIds: [l1, l2],
            types: [AttemptFiltersTypes.mcq, AttemptFiltersTypes.trueFalse],
            allQuestions: true,
          ),
        ),
        unorderedEquals(['q1', 'q2', 'q4']),
      );
      expect(await draw(const AttemptFilters(subjectId: subject, count: 2)), hasLength(2));
      expect(await draw(const AttemptFilters(subjectId: subject, allQuestions: true)), hasLength(4));
      // Nothing matches: the student is told to connect.
      await expectLater(
        draw(const AttemptFilters(subjectId: subject, categoryIds: ['compare'], lessonIds: [l1])),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'NETWORK_ERROR')),
      );
    });
  });

  group('diagrams offline (v3 §9)', () {
    const diagramsKey = 'subject:$subject:$unit:diagrams';
    const l1 = 'aaaaaaaa-1111-4111-8111-000000000001';
    const l2 = 'aaaaaaaa-1111-4111-8111-000000000002';
    late LocalDiagramCheckStore checks;
    var ids = 0;
    setUp(() {
      checks = LocalDiagramCheckStore(db);
      ids = 0;
    });
    OfflineDiagramRepository repo({int seed = 1}) => OfflineDiagramRepository(
      client,
      content: content(),
      checks: checks,
      clock: () => now,
      random: Random(seed),
      newId: () => 'cccccccc-0000-4000-8000-00000000000${ids++}',
    );

    DiagramScope scopeOf({String? unitId, String? lessonIds}) =>
        (subjectId: subject, teacherTrackId: null, unitId: unitId, lessonIds: lessonIds);

    Future<void> serveDiagrams({int normalizationVersion = 1}) async {
      server.normalizationVersion = normalizationVersion;
      server.items
        ..['g1'] = diagramItem('g1', lessonId: l1)
        ..['g2'] = diagramItem('g2', lessonId: l2, sortOrder: 1);
      server.packs[diagramsKey] = ['g1', 'g2'];
      server.imageDelay = const Duration(milliseconds: 5);
      await download(diagramsKey, kind: 'diagrams');
    }

    test('a diagrams pack brings each image through the image pool; gone diagrams take theirs along', () async {
      await serveDiagrams();
      expect(server.calls.where((c) => c.uri.host == 'cdn.test').map((c) => c.uri.pathSegments.last), [
        'g1-img-1',
        'g2-img-1',
      ]);
      expect(server.maxImagesInFlight, 2); // fetched together, like card images
      server.offline = true;
      expect(utf8.decode((await content().image('g1-img'))!), 'image:g1-img-1');
      expect((await content().diagrams(subjectId: subject)).map((d) => d.diagram.id), ['g1', 'g2']);

      server.offline = false;
      server.packs[diagramsKey] = ['g2'];
      await download(diagramsKey, kind: 'diagrams');
      expect(await content().image('g1-img'), isNull);
      expect((await content().diagrams(subjectId: subject)).map((d) => d.diagram.id), ['g2']);
    });

    test('offline: counts and a session drawn at random from the downloaded diagrams', () async {
      await serveDiagrams();
      server.offline = true;
      final r = repo();
      final all = await r.list(scopeOf(unitId: unit));
      expect((all.accessibleCount, all.lockedCount, all.totalCount), (2, 0, 2));
      expect(all.items.map((d) => (d.id, d.labelCount, d.locked)), [('g1', 3, false), ('g2', 3, false)]);
      expect((await r.list(scopeOf(lessonIds: l2))).items.map((d) => d.id), ['g2']);

      final one = await r.start(const DiagramPracticeRequest(subjectId: subject, lessonIds: [l1, l2], count: 1));
      expect(one.diagrams, hasLength(1));
      expect(one.availableCount, 2);
      // Different draws pick different diagrams: the order is random.
      final picks = {
        for (var seed = 0; seed < 12; seed++)
          (await repo(
            seed: seed,
          ).start(const DiagramPracticeRequest(subjectId: subject, unitId: unit, count: 2))).diagrams.first.id,
      };
      expect(picks, {'g1', 'g2'});

      final d = one.diagrams.single;
      // The image is on the device (no URL); labels in number order with their positions.
      expect(isLocalDiagramImage(d.image), isTrue);
      expect(d.image.mediaId, '${d.id}-img');
      expect(d.labels.map((l) => (l.number, l.x, l.y)), [(1, 0.25, 0.5), (2, null, null), (3, null, null)]);

      // Nothing downloaded for this choice: the network error stands.
      await expectLater(
        r.start(const DiagramPracticeRequest(subjectId: subject, lessonIds: ['other'], count: 1)),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'NETWORK_ERROR')),
      );
    });

    test('a local check normalises like the server (tashkeel, alef, ة → ه), queues it and syncs it once', () async {
      await serveDiagrams();
      server.offline = true;
      final result = await repo().check('g1', {1: ' النُّواة ', 2: 'المتقدره', 3: ''});
      expect((result.diagramId, result.correctCount, result.totalCount), ('g1', 2, 3));
      expect(
        [for (final l in result.labels) (l.number, l.answer, l.isCorrect)],
        [
          (1, 'النُّواة', true),
          (2, 'المتقدره', true),
          (3, null, false), // blank is wrong
        ],
      );
      expect(result.labels[1].acceptedAnswers, ['الميتوكوندريا', 'المتقدرة']);
      final alef = await repo().check('g2', {3: 'أنزيم', 2: 'الميتوكندريا'});
      expect([for (final l in alef.labels) l.isCorrect], [false, false, true]);
      expect(await checks.pending(), hasLength(2));

      server.offline = false;
      final sent = <Map<String, Object?>>[];
      server.sync = (o) {
        final body = jsonDecode(jsonEncode(o.data)) as Map<String, Object?>;
        sent.add(body);
        return ok({
          'results': <Object?>[],
          'diagramChecks': [
            for (final c in (body['diagramChecks']! as List).cast<Map<String, Object?>>())
              {
                'clientCheckId': c['clientCheckId'],
                'status': 'accepted',
                'reason': null,
                'correctCount': 1,
                'totalCount': 3,
              },
          ],
        });
      };
      final sync = OfflineAttemptSync(client: client, local: LocalAttemptStore(db), diagramChecks: checks);
      await sync.push();
      expect(sent, hasLength(1));
      expect(sent.single['attempts'], isEmpty);
      expect(sent.single['diagramChecks'], [
        {
          'clientCheckId': 'cccccccc-0000-4000-8000-000000000000',
          'diagramId': 'g1',
          'answers': [
            {'number': 1, 'answer': 'النُّواة'},
            {'number': 2, 'answer': 'المتقدره'},
          ],
          'checkedAt': DateTime.fromMillisecondsSinceEpoch(now, isUtc: true).toIso8601String(),
        },
        {
          'clientCheckId': 'cccccccc-0000-4000-8000-000000000001',
          'diagramId': 'g2',
          'answers': [
            {'number': 3, 'answer': 'أنزيم'},
            {'number': 2, 'answer': 'الميتوكندريا'},
          ],
          'checkedAt': DateTime.fromMillisecondsSinceEpoch(now, isUtc: true).toIso8601String(),
        },
      ]);
      expect(await checks.pending(), isEmpty);
      await sync.push();
      expect(sent, hasLength(1)); // nothing is sent twice
    });

    test('the subject outline is remembered, so the diagrams setup can list units and lessons offline', () async {
      final outline = SubjectOutline(
        subject: h.subject(subject, 'علم الأحياء'),
        units: [
          const UnitWithLessons(
            id: unit,
            subjectId: subject,
            code: 'u1',
            titleAr: 'الخلية',
            sortOrder: 0,
            lessons: [Lesson(id: l1, subjectId: subject, unitId: unit, code: 'l1', titleAr: 'النواة', sortOrder: 0)],
          ),
        ],
        lessons: const [],
        tracks: const [],
        access: h.permanentAccess,
        questionCount: h.noQuestions,
        deckCount: h.noQuestions,
        quizCount: h.noQuestions,
      );
      server.outline = jsonDecode(jsonEncode(outline)) as Map<String, Object?>;
      final catalog = CatalogRepository(client, db: db);
      expect((await catalog.outline(subject)).units.single.titleAr, 'الخلية');
      server.offline = true;
      final cached = await catalog.outline(subject);
      expect(cached.units.single.lessons.single.id, l1);
      // Nothing remembered (or no local database): the network error stands.
      await expectLater(
        CatalogRepository(client).outline(subject),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'NETWORK_ERROR')),
      );
      await db.wipe(); // logout clears it
      await expectLater(
        catalog.outline(subject),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'NETWORK_ERROR')),
      );
    });

    test('the diagram key matches the server’s: the normaliser, then ة → ه', () {
      expect(diagramAnswerKey('النُّواة'), 'النواه');
      expect(diagramAnswerKey('إنزيم'), 'انزيم');
      expect(diagramAnswerKey('  المادة   الوراثية '), 'الماده الوراثيه');
      expect(diagramAnswerKey('مستوى'), 'مستوي');
    });

    test('premium diagrams need a lease; another normalizer version or no download checks online', () async {
      server.items['g3'] = diagramItem('g3', free: false, lessonId: l1);
      server.packs[diagramsKey] = ['g3'];
      await download(diagramsKey, kind: 'diagrams', premium: true);
      server.offline = true;
      await expectLater(
        repo().list(scopeOf(unitId: unit)),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'NETWORK_ERROR')),
      );
      await store.putLease('subject:$subject', now + 60000, now);
      expect((await repo().list(scopeOf(unitId: unit))).accessibleCount, 1);

      server.offline = false;
      await serveDiagrams(normalizationVersion: 2);
      server.offline = true;
      await expectLater(
        repo().check('g1', {1: 'النواة'}),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'NETWORK_ERROR')),
      );
      await expectLater(
        repo().check('unknown', {1: 'النواة'}),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'NETWORK_ERROR')),
      );
      expect(await checks.pending(), isEmpty);
    });
  });

  test('content reports written offline are queued and sent later (§22.7)', () async {
    final repo = ReportRepository(client.api, db);
    server.offline = true;
    expect(await repo.create(ReportItemType.question, 'q1', ReportReason.typo, 'خطأ'), isNull);
    expect(await repo.create(ReportItemType.question, 'q2', ReportReason.unclear, null), isNull);
    expect(await repo.flush(), 0); // still offline: kept
    server.offline = false;
    expect(await repo.flush(), 2);
    expect(server.reports.map((r) => r['itemId']), ['q1', 'q2']);
    expect(await repo.flush(), 0); // sent once
    // Online, a report goes straight to the server.
    expect((await repo.create(ReportItemType.question, 'q3', ReportReason.other, null))!.id, 'r3');
  });

  test('logout wipes pack tables (files are deleted by the controller)', () async {
    serveDeck();
    await download(deckKey);
    await db.wipe();
    expect(await store.packs(), isEmpty);
    expect(await store.itemsOf(deckKey), isEmpty);
    await files.deleteAll();
    expect(files.files, isEmpty);
    // Settings survive logout.
    await store.setWifiOnly(false);
    await db.wipe();
    expect(await store.wifiOnly(), isFalse);
    await db
        .into(db.offlineLeaseRows)
        .insert(OfflineLeaseRowsCompanion.insert(scopeKey: 'x', expiresAt: 1, refreshedAt: 1));
    await db.wipe();
    expect(await store.leases(), isEmpty);
    expect(const Value(1).value, 1);
  });
}
