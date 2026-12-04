import '../api/api_client.dart';
import '../api/api_exception.dart';
import '../api/generated/export.dart';
import '../srs/scheduler.dart';
import '../srs/srs_key.dart';
import '../srs/srs_store.dart';

/// What one push sent: how many logs went up, and the loyalty points the server granted for them
/// (0 when loyalty is off or today's cap is reached).
typedef SrsPushResult = ({int logs, int pointsEarned});

/// Which decks to list: a subject's general content, or one track, optionally one unit/lesson.
typedef DeckQuery = ({String subjectId, String? teacherTrackId, String? unitId, String? lessonId});

/// Official decks and cards, and SRS sync with the server (spec §13).
class FlashcardRepository {
  FlashcardRepository(this.client);

  final ApiClient client;

  Future<List<StudentDeck>> decks(DeckQuery q) => guardApi(
    () async => (await client.api.flashcards.listDecks(
      subjectId: q.subjectId,
      teacherTrackId: q.teacherTrackId,
      unitId: q.unitId,
      lessonId: q.lessonId,
    )).data,
  );

  /// The Plengo decks as products, grouped by subject (v3 §6); the student's level by default.
  Future<PlengoDeckList> plengoDecks({String? subjectId, String? educationLevelId}) => guardApi(
    () async =>
        (await client.api.flashcards.listPlengoDecks(subjectId: subjectId, educationLevelId: educationLevelId)).data,
  );

  Future<StudentDeck> deck(String id) => guardApi(() async => (await client.api.flashcards.getDeck(id: id)).data);

  Future<DeckCards> deckCards(String id) =>
      guardApi(() async => (await client.api.flashcards.getDeckCards(id: id)).data);

  Future<DueCards> due({String? subjectId}) =>
      guardApi(() async => (await client.api.srs.listDueCards(subjectId: subjectId)).data);

  /// The scheduler's state from the API model, field by field (generated enums are objects, not
  /// strings, in the model's `toJson`).
  static CardState cardStateOf(SrsCardState s) => CardState(
    state: cardStateNameFromJson(s.state.toJson()),
    step: s.step,
    dueAt: s.dueAt.millisecondsSinceEpoch,
    intervalDays: s.intervalDays,
    ease: s.ease.toDouble(),
    reps: s.reps,
    lapses: s.lapses,
    lastReviewedAt: s.lastReviewedAt?.millisecondsSinceEpoch,
  );

  /// Local SRS key of a server state: official id, or `u:<id>` for the student's cards.
  static String keyOf(SrsCardState s) => s.flashcardId ?? SrsKey.userCard(s.userCardId!);

  static Map<String, CardState> _states(Iterable<SrsCardState> items) => {
    for (final s in items) keyOf(s): cardStateOf(s),
  };

  static ({String? flashcardId, String? userCardId}) _ids(String key) =>
      SrsKey.isUserCard(key) ? (flashcardId: null, userCardId: SrsKey.idOf(key)) : (flashcardId: key, userCardId: null);

  /// Pull states changed on other devices since the stored cursor.
  Future<void> pull(SrsStore store) => guardApi(() async {
    const limit = 500;
    while (true) {
      final page = (await client.api.srs.listSrsStates(since: await store.cursor(), limit: limit)).data;
      await store.mergeServer(_states(page.items));
      if (page.nextCursor != null) await store.setCursor(page.nextCursor!);
      if (page.items.length < limit) return;
    }
  });

  /// Push pending logs with the current states of their cards; adopt what the server now holds.
  /// [ready] decides whether a card's logs can go now: a student card the server does not know
  /// yet waits for the decks sync; one that no longer exists anywhere is dropped (returns null).
  Future<SrsPushResult> push(SrsStore store, {Future<bool?> Function(String key)? ready}) => guardApi(() async {
    final pending = await store.pendingLogs();
    final logs = <LocalReviewLog>[];
    final dropped = <String>[];
    final verdicts = <String, bool?>{};
    for (final l in pending) {
      final ok = ready == null ? true : verdicts[l.flashcardId] ??= await ready(l.flashcardId);
      if (ok == null) {
        dropped.add(l.id);
      } else if (ok) {
        logs.add(l);
      }
    }
    if (dropped.isNotEmpty) await store.markSynced(dropped);
    if (logs.isEmpty) return (logs: 0, pointsEarned: 0);
    final ids = {for (final l in logs) l.flashcardId};
    final states = await store.statesFor(ids);
    final result = (await client.api.srs.syncSrs(
      body: SrsSyncRequest(
        logs: [
          for (final l in logs)
            ReviewLog(
              id: l.id,
              flashcardId: _ids(l.flashcardId).flashcardId,
              userCardId: _ids(l.flashcardId).userCardId,
              rating: ReviewLogRating.values.byName(l.rating.name),
              stateBefore: SrsState.fromJson(l.before.toJson()),
              stateAfter: SrsState.fromJson(l.after.toJson()),
              reviewedAt: DateTime.fromMillisecondsSinceEpoch(l.reviewedAt, isUtc: true),
              durationMs: l.durationMs,
              undone: l.undone ? true : null,
            ),
        ],
        states: [
          for (final MapEntry(key: id, value: s) in states.entries)
            if (s.lastReviewedAt != null)
              SrsSyncState.fromJson({
                ...s.toJson(),
                if (_ids(id).flashcardId != null) 'flashcardId': _ids(id).flashcardId,
                if (_ids(id).userCardId != null) 'userCardId': _ids(id).userCardId,
              }),
        ],
      ),
    )).data;
    await store.markSynced(logs.map((l) => l.id));
    await store.mergeServer(_states(result.states));
    return (logs: logs.length, pointsEarned: result.pointsEarned);
  });
}
