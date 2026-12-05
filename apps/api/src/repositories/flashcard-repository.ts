import { and, asc, count, eq, getTableColumns, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  auditLogs,
  flashcardDecks,
  flashcards,
  lessons,
  mediaFiles,
  profiles,
  subjects,
  teacherTracks,
  units,
  type Db,
  type Tx,
} from '@plengo/db';
import type { Scope } from './access-repository.js';

export type DeckRow = typeof flashcardDecks.$inferSelect;
export type CardRow = typeof flashcards.$inferSelect;
export type MediaRow = typeof mediaFiles.$inferSelect;
/** `back` is null for a single-face card (v3 §6). */
export type CardWithMedia = CardRow & { front: MediaRow; back: MediaRow | null };

type Conn = Db | Tx;

const liveDeck = isNull(flashcardDecks.deletedAt);
const liveCard = isNull(flashcards.deletedAt);
const front = alias(mediaFiles, 'front_media');
const back = alias(mediaFiles, 'back_media');

export function deckScopeWhere(scope: Scope): SQL {
  return scope.scopeType === 'subject'
    ? and(eq(flashcardDecks.subjectId, scope.subjectId), isNull(flashcardDecks.teacherTrackId))!
    : eq(flashcardDecks.teacherTrackId, scope.teacherTrackId);
}

export interface DeckFilter {
  subjectId?: string | undefined;
  subjectIds?: string[] | undefined;
  teacherTrackId?: string | undefined;
  generalOnly?: boolean | undefined;
  unitId?: string | undefined;
  lessonId?: string | undefined;
  status?: DeckRow['status'] | undefined;
  /** Students: leave out decks placed in a hidden unit or lesson. */
  visibleOnly?: boolean | undefined;
}

/** The deck is not placed in a hidden unit or lesson (explicit names: single-table selects drop qualifiers). */
export const visibleDeckPlacement = sql`not exists (select 1 from units hu where hu.id = "flashcard_decks"."unit_id" and hu.is_hidden) and not exists (select 1 from lessons hl where hl.id = "flashcard_decks"."lesson_id" and hl.is_hidden)`;

/** Published cards per deck. Written with explicit aliases: single-table selects drop qualifiers. */
const cardCount = sql<number>`(select count(*)::int from flashcards fc where fc.deck_id = "flashcard_decks"."id" and fc.deleted_at is null and fc.status = 'published')`;

export function createFlashcardRepository(db: Db) {
  const cardQuery = (conn: Conn) =>
    conn
      .select({ card: flashcards, front, back })
      .from(flashcards)
      .innerJoin(front, eq(front.id, flashcards.frontMediaId))
      .leftJoin(back, eq(back.id, flashcards.backMediaId));

  const toCard = (r: { card: CardRow; front: MediaRow; back: MediaRow | null }): CardWithMedia => ({
    ...r.card,
    front: r.front,
    back: r.back,
  });

  return {
    async getDeck(id: string, conn: Conn = db) {
      const [row] = await conn
        .select({ ...getTableColumns(flashcardDecks), cardCount })
        .from(flashcardDecks)
        .where(and(eq(flashcardDecks.id, id), liveDeck));
      return row ?? null;
    },

    async getDeckForUpdate(tx: Tx, id: string) {
      const [row] = await tx
        .select()
        .from(flashcardDecks)
        .where(and(eq(flashcardDecks.id, id), liveDeck))
        .for('update');
      return row ?? null;
    },

    /** Decks in reading order (the order free rules use, §8.4), with their published card counts. */
    listDecks: (f: DeckFilter) =>
      db
        .select({ ...getTableColumns(flashcardDecks), cardCount })
        .from(flashcardDecks)
        .leftJoin(units, eq(units.id, flashcardDecks.unitId))
        .leftJoin(lessons, eq(lessons.id, flashcardDecks.lessonId))
        .where(
          and(
            liveDeck,
            f.subjectId ? eq(flashcardDecks.subjectId, f.subjectId) : undefined,
            f.subjectIds ? inArray(flashcardDecks.subjectId, f.subjectIds) : undefined,
            f.teacherTrackId ? eq(flashcardDecks.teacherTrackId, f.teacherTrackId) : undefined,
            f.generalOnly ? isNull(flashcardDecks.teacherTrackId) : undefined,
            f.unitId ? eq(flashcardDecks.unitId, f.unitId) : undefined,
            f.lessonId ? eq(flashcardDecks.lessonId, f.lessonId) : undefined,
            f.status ? eq(flashcardDecks.status, f.status) : undefined,
            f.visibleOnly ? visibleDeckPlacement : undefined,
          ),
        )
        .orderBy(
          asc(flashcardDecks.subjectId),
          sql`case when ${flashcardDecks.unitId} is not null then 0 when ${flashcardDecks.lessonId} is not null then 1 else 2 end`,
          asc(units.sortOrder),
          asc(units.id),
          sql`case when ${flashcardDecks.lessonId} is null then 0 else 1 end`,
          asc(lessons.sortOrder),
          asc(lessons.id),
          asc(flashcardDecks.sortOrder),
          asc(flashcardDecks.id),
        ),

    async scopeCounts(scope: Scope) {
      const [row] = await db
        .select({ total: count(), free: sql<number>`count(*) filter (where ${flashcardDecks.isFree})::int` })
        .from(flashcardDecks)
        .where(and(liveDeck, eq(flashcardDecks.status, 'published'), deckScopeWhere(scope)));
      return { total: row!.total, free: row!.free };
    },

    publishedInScope: (scope: Scope) =>
      db
        .select({
          id: flashcardDecks.id,
          unitId: flashcardDecks.unitId,
          lessonId: flashcardDecks.lessonId,
          sortOrder: flashcardDecks.sortOrder,
          isFree: flashcardDecks.isFree,
          freeSource: flashcardDecks.freeSource,
        })
        .from(flashcardDecks)
        .where(and(liveDeck, eq(flashcardDecks.status, 'published'), deckScopeWhere(scope))),

    async applyRule(scope: Scope, freeIds: Set<string>) {
      const ids = [...freeIds];
      await db
        .update(flashcardDecks)
        .set({ isFree: ids.length ? inArray(flashcardDecks.id, ids) : sql`false` })
        .where(
          and(
            liveDeck,
            eq(flashcardDecks.status, 'published'),
            eq(flashcardDecks.freeSource, 'rule'),
            deckScopeWhere(scope),
          ),
        );
    },

    async nextDeckSortOrder(conn: Conn, scope: Scope) {
      const [row] = await conn
        .select({ max: sql<number | null>`max(${flashcardDecks.sortOrder})` })
        .from(flashcardDecks)
        .where(and(liveDeck, deckScopeWhere(scope)));
      return (row?.max ?? -1) + 1;
    },

    async insertDeck(conn: Conn, values: typeof flashcardDecks.$inferInsert) {
      const [row] = await conn.insert(flashcardDecks).values(values).returning();
      return row!;
    },

    async updateDeck(conn: Conn, id: string, values: Partial<typeof flashcardDecks.$inferInsert>) {
      const [row] = await conn
        .update(flashcardDecks)
        .set(values)
        .where(eq(flashcardDecks.id, id))
        .returning();
      return row!;
    },

    deckSiblings: (d: DeckRow) =>
      db
        .select({ id: flashcardDecks.id })
        .from(flashcardDecks)
        .where(
          and(
            liveDeck,
            eq(flashcardDecks.subjectId, d.subjectId),
            d.teacherTrackId
              ? eq(flashcardDecks.teacherTrackId, d.teacherTrackId)
              : isNull(flashcardDecks.teacherTrackId),
            d.unitId ? eq(flashcardDecks.unitId, d.unitId) : isNull(flashcardDecks.unitId),
            d.lessonId ? eq(flashcardDecks.lessonId, d.lessonId) : isNull(flashcardDecks.lessonId),
          ),
        ),

    /** A live deck with exactly this placement and title (the flashcard import extends it). */
    async findDeck(p: {
      subjectId: string;
      teacherTrackId: string | null;
      unitId: string | null;
      lessonId: string | null;
      titleAr: string;
    }) {
      const [row] = await db
        .select({ id: flashcardDecks.id })
        .from(flashcardDecks)
        .where(
          and(
            liveDeck,
            eq(flashcardDecks.subjectId, p.subjectId),
            p.teacherTrackId
              ? eq(flashcardDecks.teacherTrackId, p.teacherTrackId)
              : isNull(flashcardDecks.teacherTrackId),
            p.unitId ? eq(flashcardDecks.unitId, p.unitId) : isNull(flashcardDecks.unitId),
            p.lessonId ? eq(flashcardDecks.lessonId, p.lessonId) : isNull(flashcardDecks.lessonId),
            eq(flashcardDecks.titleAr, p.titleAr),
          ),
        )
        .orderBy(asc(flashcardDecks.sortOrder), asc(flashcardDecks.id))
        .limit(1);
      return row?.id ?? null;
    },

    /**
     * Sheet rows already imported into these decks: row key → card, from the `card.imported` audit
     * records, keeping only cards that still exist (a deleted card can be imported again).
     */
    async importedRows(deckIds: string[]): Promise<Map<string, Set<string>>> {
      const out = new Map<string, Set<string>>();
      if (!deckIds.length) return out;
      const logs = await db
        .select({ deckId: auditLogs.resourceId, metadata: auditLogs.metadata })
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.action, 'card.imported'),
            eq(auditLogs.resourceType, 'flashcard_deck'),
            inArray(auditLogs.resourceId, deckIds),
          ),
        );
      const pairs = logs.flatMap((l) =>
        Object.entries((l.metadata.rows ?? {}) as Record<string, string>).map(([key, cardId]) => ({
          deckId: l.deckId!,
          key,
          cardId,
        })),
      );
      const cardIds = [...new Set(pairs.map((p) => p.cardId))];
      const live = new Set<string>();
      for (let i = 0; i < cardIds.length; i += 1000) {
        const chunk = cardIds.slice(i, i + 1000);
        for (const r of await db
          .select({ id: flashcards.id })
          .from(flashcards)
          .where(and(inArray(flashcards.id, chunk), liveCard)))
          live.add(r.id);
      }
      for (const p of pairs) {
        if (!live.has(p.cardId)) continue;
        const keys = out.get(p.deckId) ?? new Set<string>();
        keys.add(p.key);
        out.set(p.deckId, keys);
      }
      return out;
    },

    // ---- cards ----

    async listCards(deckId: string, opts: { publishedOnly: boolean }): Promise<CardWithMedia[]> {
      const rows = await cardQuery(db)
        .where(
          and(
            eq(flashcards.deckId, deckId),
            liveCard,
            opts.publishedOnly ? eq(flashcards.status, 'published') : undefined,
          ),
        )
        .orderBy(asc(flashcards.sortOrder), asc(flashcards.id));
      return rows.map(toCard);
    },

    async cardsByIds(ids: string[]): Promise<CardWithMedia[]> {
      if (!ids.length) return [];
      return (await cardQuery(db).where(inArray(flashcards.id, ids))).map(toCard);
    },

    async getCard(id: string, conn: Conn = db): Promise<CardWithMedia | null> {
      const [row] = await cardQuery(conn).where(and(eq(flashcards.id, id), liveCard));
      return row ? toCard(row) : null;
    },

    async nextCardSortOrder(conn: Conn, deckId: string) {
      const [row] = await conn
        .select({ max: sql<number | null>`max(${flashcards.sortOrder})` })
        .from(flashcards)
        .where(and(eq(flashcards.deckId, deckId), liveCard));
      return (row?.max ?? -1) + 1;
    },

    async insertCard(conn: Conn, values: typeof flashcards.$inferInsert) {
      const [row] = await conn.insert(flashcards).values(values).returning();
      return row!;
    },

    async updateCard(conn: Conn, id: string, values: Partial<typeof flashcards.$inferInsert>) {
      const [row] = await conn.update(flashcards).set(values).where(eq(flashcards.id, id)).returning();
      return row!;
    },

    liveCardIds: async (deckId: string) =>
      (
        await db
          .select({ id: flashcards.id })
          .from(flashcards)
          .where(and(eq(flashcards.deckId, deckId), liveCard))
      ).map((r) => r.id),

    /** Of the given ids, those that exist (deleted cards included). */
    async existingCardIds(ids: string[]) {
      if (!ids.length) return [];
      return (await db.select({ id: flashcards.id }).from(flashcards).where(inArray(flashcards.id, ids))).map(
        (r) => r.id,
      );
    },

    /** The deck a card belongs to (deleted ones included). */
    async deckOfCard(conn: Conn, cardId: string) {
      const [row] = await conn
        .select({ d: flashcardDecks })
        .from(flashcards)
        .innerJoin(flashcardDecks, eq(flashcardDecks.id, flashcards.deckId))
        .where(eq(flashcards.id, cardId));
      return row?.d ?? null;
    },

    /** Live published cards of live published decks in one subject scope, with their deck. */
    publishedCardsInScope: (subjectId: string, teacherTrackId: string | null) =>
      db
        .select({ id: flashcards.id, deck: flashcardDecks })
        .from(flashcards)
        .innerJoin(flashcardDecks, eq(flashcardDecks.id, flashcards.deckId))
        .where(
          and(
            eq(flashcardDecks.subjectId, subjectId),
            teacherTrackId
              ? eq(flashcardDecks.teacherTrackId, teacherTrackId)
              : isNull(flashcardDecks.teacherTrackId),
            isNull(flashcardDecks.deletedAt),
            eq(flashcardDecks.status, 'published'),
            isNull(flashcards.deletedAt),
            eq(flashcards.status, 'published'),
          ),
        ),

    /** Titles of live decks. */
    async deckTitles(ids: string[]) {
      if (!ids.length) return [];
      return db
        .select({ id: flashcardDecks.id, t: flashcardDecks.titleAr })
        .from(flashcardDecks)
        .where(and(inArray(flashcardDecks.id, ids), isNull(flashcardDecks.deletedAt)));
    },

    /** The student's education level (null before onboarding). */
    async studentLevel(userId: string) {
      const [row] = await db
        .select({ levelId: profiles.educationLevelId })
        .from(profiles)
        .where(eq(profiles.userId, userId));
      return row?.levelId ?? null;
    },

    async getMedia(id: string) {
      const [row] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, id)).limit(1);
      return row ?? null;
    },

    names: async (subjectIds: string[], trackIds: string[]) => {
      const [s, t] = await Promise.all([
        subjectIds.length
          ? db
              .select({ id: subjects.id, nameAr: subjects.nameAr })
              .from(subjects)
              .where(inArray(subjects.id, subjectIds))
          : [],
        trackIds.length
          ? db
              .select({ id: teacherTracks.id, titleAr: teacherTracks.titleAr })
              .from(teacherTracks)
              .where(inArray(teacherTracks.id, trackIds))
          : [],
      ]);
      return {
        subjects: new Map(s.map((r) => [r.id, r.nameAr])),
        tracks: new Map(t.map((r) => [r.id, r.titleAr])),
      };
    },
  };
}

export type FlashcardRepository = ReturnType<typeof createFlashcardRepository>;
