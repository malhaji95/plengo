import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { flashcardDecks, flashcards, lessons, mediaFiles, units, type Db, type Tx } from '@plengo/db';

type Conn = Db | Tx;

export type UnitRow = typeof units.$inferSelect;
export type LessonRow = typeof lessons.$inferSelect;
export type ScopeDeck = typeof flashcardDecks.$inferSelect;
export type ScopeCard = { id: string; deckId: string; sortOrder: number; contentVersion: number };

const front = alias(mediaFiles, 'front_media');
const back = alias(mediaFiles, 'back_media');

/** Reads and writes of the flashcard export / re-organisation, all on one connection (a transaction). */
export function createReorganizeRepository(db: Db) {
  const deckScope = (subjectId: string, trackId: string | null) =>
    and(
      eq(flashcardDecks.subjectId, subjectId),
      trackId ? eq(flashcardDecks.teacherTrackId, trackId) : isNull(flashcardDecks.teacherTrackId),
      isNull(flashcardDecks.deletedAt),
    );

  return {
    db,

    units: (subjectId: string, conn: Conn = db) =>
      conn
        .select()
        .from(units)
        .where(and(eq(units.subjectId, subjectId), isNull(units.deletedAt)))
        .orderBy(asc(units.sortOrder), asc(units.titleAr), asc(units.id)),

    lessons: (subjectId: string, conn: Conn = db) =>
      conn
        .select()
        .from(lessons)
        .where(and(eq(lessons.subjectId, subjectId), isNull(lessons.deletedAt)))
        .orderBy(asc(lessons.sortOrder), asc(lessons.titleAr), asc(lessons.id)),

    /**
     * Live decks of a scope (every status) in reading order; with `lock`, the rows stay locked until
     * the transaction ends.
     */
    async decks(subjectId: string, trackId: string | null, conn: Conn = db, lock = false) {
      const q = conn
        .select({ d: flashcardDecks })
        .from(flashcardDecks)
        .leftJoin(units, eq(units.id, flashcardDecks.unitId))
        .leftJoin(lessons, eq(lessons.id, flashcardDecks.lessonId))
        .where(deckScope(subjectId, trackId))
        .orderBy(
          sql`case when ${flashcardDecks.unitId} is not null then 0 when ${flashcardDecks.lessonId} is not null then 1 else 2 end`,
          asc(units.sortOrder),
          asc(units.id),
          sql`case when ${flashcardDecks.lessonId} is null then 0 else 1 end`,
          asc(lessons.sortOrder),
          asc(lessons.id),
          asc(flashcardDecks.sortOrder),
          asc(flashcardDecks.id),
        );
      return (await (lock ? q.for('update', { of: flashcardDecks }) : q)).map((r) => r.d);
    },

    /** Live cards of these decks (drafts and hidden cards included), in deck order. */
    async cards(deckIds: string[], conn: Conn = db): Promise<ScopeCard[]> {
      if (!deckIds.length) return [];
      return conn
        .select({
          id: flashcards.id,
          deckId: flashcards.deckId,
          sortOrder: flashcards.sortOrder,
          contentVersion: flashcards.contentVersion,
        })
        .from(flashcards)
        .where(and(inArray(flashcards.deckId, deckIds), isNull(flashcards.deletedAt)))
        .orderBy(asc(flashcards.sortOrder), asc(flashcards.id));
    },

    /** The same cards with their images, for the export's preview links. */
    async cardImages(deckIds: string[]) {
      if (!deckIds.length) return [];
      return db
        .select({ id: flashcards.id, front, back })
        .from(flashcards)
        .innerJoin(front, eq(front.id, flashcards.frontMediaId))
        .leftJoin(back, eq(back.id, flashcards.backMediaId))
        .where(and(inArray(flashcards.deckId, deckIds), isNull(flashcards.deletedAt)));
    },

    /** Of these ids, the live cards with their deck's scope (to tell "unknown" from "other scope"). */
    async cardScopes(ids: string[], conn: Conn = db) {
      if (!ids.length) return [];
      return conn
        .select({
          id: flashcards.id,
          deckId: flashcards.deckId,
          subjectId: flashcardDecks.subjectId,
          teacherTrackId: flashcardDecks.teacherTrackId,
          unitId: flashcardDecks.unitId,
          deckDeleted: flashcardDecks.deletedAt,
        })
        .from(flashcards)
        .innerJoin(flashcardDecks, eq(flashcardDecks.id, flashcards.deckId))
        .where(and(inArray(flashcards.id, ids), isNull(flashcards.deletedAt)));
    },

    /** Live decks by id, locked until the transaction ends. */
    lockDecks: (tx: Tx, ids: string[]) =>
      ids.length
        ? tx
            .select()
            .from(flashcardDecks)
            .where(and(inArray(flashcardDecks.id, ids), isNull(flashcardDecks.deletedAt)))
            .for('update')
        : Promise.resolve([]),

    async insertUnit(conn: Conn, values: typeof units.$inferInsert) {
      const [row] = await conn.insert(units).values(values).returning();
      return row!;
    },
    async updateUnit(conn: Conn, id: string, values: Partial<typeof units.$inferInsert>) {
      await conn.update(units).set(values).where(eq(units.id, id));
    },
    async insertLesson(conn: Conn, values: typeof lessons.$inferInsert) {
      const [row] = await conn.insert(lessons).values(values).returning();
      return row!;
    },
    async updateLesson(conn: Conn, id: string, values: Partial<typeof lessons.$inferInsert>) {
      await conn.update(lessons).set(values).where(eq(lessons.id, id));
    },
    async insertDeck(conn: Conn, values: typeof flashcardDecks.$inferInsert) {
      const [row] = await conn.insert(flashcardDecks).values(values).returning();
      return row!;
    },
    async updateDeck(conn: Conn, id: string, values: Partial<typeof flashcardDecks.$inferInsert>) {
      await conn.update(flashcardDecks).set(values).where(eq(flashcardDecks.id, id));
    },
    async updateCard(conn: Conn, id: string, values: Partial<typeof flashcards.$inferInsert>) {
      await conn.update(flashcards).set(values).where(eq(flashcards.id, id));
    },
    async nextDeckSortOrder(conn: Conn, subjectId: string, trackId: string | null) {
      const [row] = await conn
        .select({ max: sql<number | null>`max(${flashcardDecks.sortOrder})` })
        .from(flashcardDecks)
        .where(deckScope(subjectId, trackId));
      return (row?.max ?? -1) + 1;
    },
  };
}

export type ReorganizeRepository = ReturnType<typeof createReorganizeRepository>;
