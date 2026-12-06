import 'dart:math';
import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/providers.dart';
import '../../core/api/api_client.dart';
import '../../core/api/api_exception.dart';
import '../../core/api/generated/export.dart';
import '../../core/catalog/catalog_repository.dart' show SubjectQuery;
import '../../core/offline/local_learning.dart';
import '../../core/offline/offline_content.dart';
import '../../shared/util/uuid.dart';
import '../flashcards/flashcard_providers.dart' show clockProvider;
import '../offline/offline_providers.dart';
import '../subjects/catalog_providers.dart';

/// Where diagrams are drawn from: the subject (or a teacher track), one unit, or some lessons.
/// [lessonIds] is comma-joined so the record compares by value (it keys a provider family).
typedef DiagramScope = ({String subjectId, String? teacherTrackId, String? unitId, String? lessonIds});

/// رسمات العلوم (V3_PLAN §9): list a scope, draw a practice set, check one diagram, from the server.
/// [OfflineDiagramRepository] adds downloaded packs behind it.
class DiagramRepository {
  DiagramRepository(this.client);

  final ApiClient client;

  Future<StudentDiagramList> list(DiagramScope scope) => guardApi(
    () async => (await client.api.diagrams.listDiagrams(
      subjectId: scope.subjectId,
      teacherTrackId: scope.teacherTrackId,
      unitId: scope.unitId,
      lessonIds: scope.lessonIds,
    )).data,
  );

  Future<DiagramPractice> start(DiagramPracticeRequest request) =>
      guardApi(() async => (await client.api.diagrams.startDiagramPractice(body: request)).data);

  /// Sends the typed names (blank ones are left out and count as wrong).
  Future<DiagramCheckResult> check(String diagramId, Map<int, String> answers) => guardApi(
    () async => (await client.api.diagrams.checkDiagram(
      id: diagramId,
      body: CheckDiagramRequest(
        answers: [
          for (final MapEntry(key: number, value: answer) in answers.entries)
            if (answer.trim().isNotEmpty) Answers(number: number, answer: answer.trim()),
        ],
      ),
    )).data,
  );
}

/// The diagrams API with downloaded packs behind it (v3 §9, spec §22): online, everything goes to the
/// server as before. When the server cannot be reached, the counts come from the diagrams on the
/// device, a session draws at random from them, and a check is graded here with the server's
/// comparison (the Arabic normaliser, then ة → ه) and queued; the server re-grades it on the next
/// sync, which counts it toward the daily goal. Locked diagrams are never in packs.
class OfflineDiagramRepository extends DiagramRepository {
  OfflineDiagramRepository(
    super.client, {
    required this.content,
    required this.checks,
    required this.clock,
    Random? random,
    String Function()? newId,
  }) : _random = random ?? Random(),
       _newId = newId ?? uuidV4;

  final OfflineContent content;
  final LocalDiagramCheckStore checks;
  final int Function() clock;
  final Random _random;
  final String Function() _newId;

  static bool _offline(Object e) => e is ApiException && e.code == 'NETWORK_ERROR';

  Future<List<PackDiagram>> _local(DiagramScope scope) => content.diagrams(
    subjectId: scope.subjectId,
    teacherTrackId: scope.teacherTrackId,
    unitId: scope.unitId,
    lessonIds: scope.lessonIds?.split(',').where((id) => id.isNotEmpty).toSet(),
  );

  @override
  Future<StudentDiagramList> list(DiagramScope scope) async {
    try {
      return await super.list(scope);
    } catch (e) {
      if (!_offline(e)) rethrow;
      final local = await _local(scope);
      if (local.isEmpty) rethrow;
      return StudentDiagramList(
        items: [
          for (final pd in local)
            StudentDiagram(
              id: pd.diagram.id,
              subjectId: pd.diagram.subjectId,
              teacherTrackId: pd.diagram.teacherTrackId,
              unitId: pd.diagram.unitId,
              lessonId: pd.diagram.lessonId,
              titleAr: pd.diagram.titleAr,
              labelCount: pd.diagram.labels.length,
              isFree: pd.diagram.isFree,
              locked: false,
              sortOrder: pd.diagram.sortOrder,
            ),
        ],
        totalCount: local.length,
        accessibleCount: local.length,
        lockedCount: 0,
      );
    }
  }

  @override
  Future<DiagramPractice> start(DiagramPracticeRequest request) async {
    try {
      return await super.start(request);
    } catch (e) {
      if (!_offline(e)) rethrow;
      final local = await _local((
        subjectId: request.subjectId,
        teacherTrackId: request.teacherTrackId,
        unitId: request.unitId,
        lessonIds: request.lessonIds?.join(','),
      ));
      if (local.isEmpty) rethrow;
      final picked = ([...local]..shuffle(_random)).take(request.count).toList();
      return DiagramPractice(
        diagrams: [for (final pd in picked) practiceDiagramOf(pd)],
        availableCount: local.length,
        lockedCount: 0,
        urlsExpireAt: '',
      );
    }
  }

  @override
  Future<DiagramCheckResult> check(String diagramId, Map<int, String> answers) async {
    try {
      return await super.check(diagramId, answers);
    } catch (e) {
      if (!_offline(e)) rethrow;
      final held = await content.diagram(diagramId);
      if (held == null || !held.canGradeLocally) rethrow;
      final result = gradeDiagramLocally(held.diagram, answers);
      await checks.add(id: _newId(), diagramId: diagramId, answers: answers, checkedAt: clock());
      return result;
    }
  }
}

/// A downloaded diagram as a practice diagram. Its image has no URL: [DiagramImageView] draws it from
/// the device ([offlineDiagramImageProvider]).
PracticeDiagram practiceDiagramOf(PackDiagram pd) {
  final d = pd.diagram;
  return PracticeDiagram(
    id: d.id,
    subjectId: d.subjectId,
    unitId: d.unitId,
    lessonId: d.lessonId,
    titleAr: d.titleAr,
    image: CardImage(
      mediaId: d.image.mediaId,
      cacheKey: '${d.image.mediaId}:${d.image.version}',
      fullUrl: '',
      thumbUrl: '',
      width: d.image.width,
      height: d.image.height,
    ),
    labels: [
      for (final l in [...d.labels]..sort((a, b) => a.number.compareTo(b.number)))
        PracticeDiagramLabel(id: l.id, number: l.number, x: l.x, y: l.y),
    ],
    contentVersion: pd.version,
  );
}

/// Whether a practice diagram came from a downloaded pack (its image is on the device).
bool isLocalDiagramImage(CardImage image) => image.fullUrl.isEmpty;

/// The decrypted image of a downloaded diagram.
final offlineDiagramImageProvider = FutureProvider.autoDispose.family<Uint8List?, String>(
  (ref, mediaId) => ref.watch(offlineContentProvider).image(mediaId),
);

final diagramRepositoryProvider = Provider<DiagramRepository>(
  (ref) => OfflineDiagramRepository(
    ref.watch(apiClientProvider),
    content: ref.watch(offlineContentProvider),
    checks: ref.watch(localDiagramCheckStoreProvider),
    clock: ref.watch(clockProvider),
  ),
);

/// The diagrams of a scope with the accessible and locked counts.
final diagramListProvider = FutureProvider.autoDispose.family<StudentDiagramList, DiagramScope>(
  (ref, scope) => ref.watch(diagramRepositoryProvider).list(scope),
);

/// Whether [s] is the science subject (its code or name says so).
bool isScienceSubject(CatalogSubject s) {
  return s.code.toLowerCase().contains('sci') || s.nameAr.contains('علوم');
}

/// رسمات العلوم without `?subjectId=`: the level's first subject that has diagrams (their totals are
/// listed in parallel), preferring the science subject; null when none has any. Kept for the session.
final diagramSubjectProvider = FutureProvider.autoDispose
    .family<String?, ({SubjectQuery query, String? teacherTrackId})>((ref, key) async {
      final subjects = await ref.watch(subjectsProvider(key.query).future);
      final repo = ref.watch(diagramRepositoryProvider);
      Object? failure;
      final totals = await Future.wait([
        for (final s in subjects)
          repo
              .list((subjectId: s.id, teacherTrackId: key.teacherTrackId, unitId: null, lessonIds: null))
              .then(
                (l) => l.totalCount,
                onError: (Object e) {
                  failure ??= e;
                  return -1;
                },
              ),
      ]);
      // Every list failed (offline): show the error rather than «no diagrams».
      if (subjects.isNotEmpty && totals.every((t) => t < 0)) throw failure!;
      final withDiagrams = [
        for (final (i, s) in subjects.indexed)
          if (totals[i] > 0) s,
      ];
      ref.keepAlive();
      return (withDiagrams.where(isScienceSubject).firstOrNull ?? withDiagrams.firstOrNull)?.id;
    });

/// The request body for a scope and a count.
DiagramPracticeRequest diagramPracticeRequest(DiagramScope scope, int count) => DiagramPracticeRequest(
  subjectId: scope.subjectId,
  teacherTrackId: scope.teacherTrackId,
  unitId: scope.unitId,
  lessonIds: scope.lessonIds?.split(','),
  count: count,
);
