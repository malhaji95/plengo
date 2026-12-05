import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  auditLogs,
  bookmarks,
  cardStates,
  flashcardDecks,
  flashcards,
  lessons,
  mediaFiles,
  units,
  users,
} from '@plengo/db';
import type { ReorganizeResult } from '@plengo/contracts';
import { parseCsv, readXlsxSheets, toCsv, toXlsxBook } from '../src/lib/tabular.js';
import {
  body,
  createTestApp,
  enrolledAdminSession,
  levelId,
  tokensFor,
  type TestContext,
} from './helpers.js';

/*
 * «تصدير وإعادة تنظيم البطاقات»: export a scope to a workbook, edit it, import it back; and the deck
 * page's «نقل إلى مجموعة أخرى».
 */

let t: TestContext;
let admin: Record<string, string>;
beforeAll(async () => {
  t = await createTestApp();
  admin = (await enrolledAdminSession(t)).headers;
});
afterAll(async () => {
  await t.close();
});

type Json = Record<string, unknown>;
type Row = Record<string, string>;
const slug = (p: string) => `${p}-${randomUUID().slice(0, 8)}`;

async function adminCall<T = Json>(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const res = await t.app.inject({
    method,
    url: `/api/v1/admin${url}`,
    headers: admin,
    ...(payload ? { payload } : {}),
  });
  return { status: res.statusCode, ...body<T>(res) };
}

async function image() {
  const id = randomUUID();
  const variants = { full: { key: `test/fc/${id}/full.webp`, width: 1080, height: 720, size: 10 } };
  await t.storage.put('private', variants.full.key, Buffer.from('img'), 'image/webp');
  await t.c.db.insert(mediaFiles).values({
    id,
    bucket: 'private',
    storageKey: `test/fc/${id}/original`,
    kind: 'flashcard',
    mimeType: 'image/png',
    originalSize: 100,
    variants,
    status: 'ready',
  });
  return id;
}

async function deck(payload: Json, cards: number, publish = true) {
  const d = (await adminCall<{ id: string }>('POST', '/decks', payload)).data;
  const ids: string[] = [];
  for (let i = 0; i < cards; i++)
    ids.push(
      (
        await adminCall<{ id: string }>('POST', `/decks/${d.id}/cards`, {
          frontMediaId: await image(),
          backMediaId: i % 2 ? null : await image(),
        })
      ).data.id,
    );
  if (publish) await adminCall('POST', `/decks/${d.id}/status`, { status: 'published' });
  return { id: d.id, cards: ids };
}

/** English: Unit 1 (Vocabulary: A×4 published, Grammar: B×2 draft), Unit 2 (Pronunciation: no decks). */
async function world() {
  const subject = (
    await adminCall<{ id: string; code: string }>('POST', '/subjects', {
      educationLevelId: await levelId(t, 'grade-12'),
      code: slug('english'),
      nameAr: 'اللغة الإنجليزية',
    })
  ).data;
  const unit = async (code: string, titleAr: string) =>
    (await adminCall<{ id: string }>('POST', '/units', { subjectId: subject.id, code, titleAr })).data.id;
  const lesson = async (unitId: string, code: string, titleAr: string) =>
    (await adminCall<{ id: string }>('POST', '/lessons', { subjectId: subject.id, unitId, code, titleAr }))
      .data.id;
  const u1 = await unit('unit-1', 'Unit 1');
  const u2 = await unit('unit-2', 'Unit 2');
  const vocab = await lesson(u1, 'vocabulary', 'Vocabulary');
  const grammar = await lesson(u1, 'grammar', 'Grammar');
  const pron = await lesson(u2, 'pronunciation', 'Pronunciation');
  const a = await deck({ subjectId: subject.id, lessonId: vocab, titleAr: 'الكلمات والمعاني' }, 4);
  const b = await deck({ subjectId: subject.id, lessonId: grammar, titleAr: 'شرح القواعد' }, 2, false);
  return { subjectId: subject.id, subjectCode: subject.code, u1, u2, vocab, grammar, pron, a, b };
}
type World = Awaited<ReturnType<typeof world>>;

async function exportFile(query: Json, format: 'xlsx' | 'csv' = 'xlsx') {
  const qs = new URLSearchParams({ ...(query as Record<string, string>), format }).toString();
  const res = await t.app.inject({
    method: 'GET',
    url: `/api/v1/admin/flashcards/reorganize/export?${qs}`,
    headers: admin,
  });
  return res;
}

const objects = (rows: string[][]): Row[] => {
  const [head = [], ...rest] = rows;
  return rest
    .filter((r) => r.some((c) => c))
    .map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
};

async function exported(w: World, extra: Json = {}) {
  const res = await exportFile({ subjectId: w.subjectId, ...extra });
  expect(res.statusCode).toBe(200);
  const sheets = readXlsxSheets(res.rawPayload);
  return {
    names: sheets.map((s) => s.name),
    cards: objects(sheets[0]!.rows),
    structure: objects(sheets[1]!.rows),
    help: sheets[2]!.rows,
    filename: res.headers['content-disposition'],
  };
}

const CARD_HEAD = [
  'card_id',
  'unit_code',
  'unit_title',
  'lesson_code',
  'lesson_title',
  'deck_id',
  'deck_title',
  'order',
  'front_preview',
  'back_preview',
  'action',
];
const STRUCTURE_HEAD = ['type', 'code', 'title', 'parent_unit_code', 'order', 'hidden'];
const table = (head: string[], rows: Row[]) => ({
  header: head,
  rows: rows.map((r) => head.map((h) => r[h] ?? '')),
});

function book(cards: Row[], structure?: Row[]) {
  return toXlsxBook([
    { name: 'البطاقات', table: table(CARD_HEAD, cards) },
    ...(structure ? [{ name: 'الهيكل', table: table(STRUCTURE_HEAD, structure) }] : []),
  ]).toString('base64');
}

async function reorganize(
  w: World,
  file: string,
  opts: { dryRun?: boolean; emptyDecks?: string; publish?: boolean; format?: string; scope?: Json } = {},
) {
  return adminCall<ReorganizeResult>('POST', '/flashcards/reorganize', {
    subjectId: w.subjectId,
    ...opts.scope,
    format: opts.format ?? 'xlsx',
    fileName: 'reorg.xlsx',
    contentBase64: file,
    dryRun: opts.dryRun ?? true,
    ...(opts.emptyDecks ? { emptyDecks: opts.emptyDecks } : {}),
    ...(opts.publish ? { publish: true } : {}),
  });
}

const deckRow = async (id: string) =>
  (await t.c.db.select().from(flashcardDecks).where(eq(flashcardDecks.id, id)))[0]!;
const cardRows = async (ids: string[]) => {
  const rows = await t.c.db.select().from(flashcards).where(inArray(flashcards.id, ids));
  return new Map(rows.map((r) => [r.id, r]));
};
const deckCards = async (deckId: string) =>
  (await t.c.db.select().from(flashcards).where(eq(flashcards.deckId, deckId)))
    .filter((c) => !c.deletedAt)
    .sort((x, y) => x.sortOrder - y.sortOrder)
    .map((c) => c.id);

describe('export', () => {
  it('writes «البطاقات», «الهيكل» and «تعليمات» for the scope', async () => {
    const w = await world();
    const f = await exported(w);
    expect(f.names).toEqual(['البطاقات', 'الهيكل', 'تعليمات']);
    expect(f.filename).toContain(`flashcards-${w.subjectCode}.xlsx`);
    expect(f.cards).toHaveLength(6);
    expect(f.cards.map((r) => r.card_id)).toEqual([...w.a.cards, ...w.b.cards]);
    expect(f.cards[0]).toMatchObject({
      unit_code: 'unit-1',
      unit_title: 'Unit 1',
      lesson_code: 'vocabulary',
      lesson_title: 'Vocabulary',
      deck_id: w.a.id,
      deck_title: 'الكلمات والمعاني',
      order: '1',
      action: '',
    });
    expect(f.cards.map((r) => r.order)).toEqual(['1', '2', '3', '4', '1', '2']);
    // Signed links to the full image, valid three days (memory storage in tests).
    expect(f.cards[0]!.front_preview).toMatch(/^memory:\/\/private\/test\/fc\/.+\/full\.webp\?exp=/);
    expect(f.cards[0]!.back_preview).toMatch(/full\.webp/);
    const exp = Number(/exp=(\d+)/.exec(f.cards[0]!.front_preview!)![1]);
    expect(Math.round((exp - Date.now()) / 3_600_000)).toBe(72);
    expect(f.cards[1]!.back_preview).toBe('');
    expect(f.structure).toEqual([
      { type: 'unit', code: 'unit-1', title: 'Unit 1', parent_unit_code: '', order: '1', hidden: 'no' },
      {
        type: 'lesson',
        code: 'vocabulary',
        title: 'Vocabulary',
        parent_unit_code: 'unit-1',
        order: '1',
        hidden: 'no',
      },
      {
        type: 'lesson',
        code: 'grammar',
        title: 'Grammar',
        parent_unit_code: 'unit-1',
        order: '2',
        hidden: 'no',
      },
      { type: 'unit', code: 'unit-2', title: 'Unit 2', parent_unit_code: '', order: '2', hidden: 'no' },
      {
        type: 'lesson',
        code: 'pronunciation',
        title: 'Pronunciation',
        parent_unit_code: 'unit-2',
        order: '1',
        hidden: 'no',
      },
    ]);
    expect(f.help.flat().join(' ')).toContain('مثال: تقسيم مجموعة');

    // An empty deck gets a row without card_id; CSV carries the cards only.
    const empty = await deck({ subjectId: w.subjectId, unitId: w.u2, titleAr: 'فارغة' }, 0, false);
    const again = await exported(w);
    expect(again.cards.find((r) => r.deck_id === empty.id)).toMatchObject({
      card_id: '',
      unit_code: 'unit-2',
    });
    const csv = await exportFile({ subjectId: w.subjectId }, 'csv');
    expect(objects(parseCsv(csv.rawPayload))).toHaveLength(7);

    // One unit only.
    const one = await exported(w, { unitId: w.u2 });
    expect(one.cards.map((r) => r.deck_id)).toEqual([empty.id]);
    expect(one.structure.map((r) => r.code)).toEqual(['unit-2', 'pronunciation']);
  });
});

describe('re-organisation import', () => {
  it('changes nothing when the export comes back unedited', async () => {
    const w = await world();
    const f = await exported(w);
    const file = book(f.cards, f.structure);
    const dry = await reorganize(w, file);
    expect(dry.status, JSON.stringify(dry.error)).toBe(200);
    expect(dry.data).toMatchObject({
      structure: [],
      decks: [],
      moves: [],
      deletedCards: [],
      emptyDecks: [],
      errors: [],
    });
    expect(dry.data.unchangedCards).toBe(6);
    const before = await deckRow(w.a.id);
    const run = await reorganize(w, file, { dryRun: false });
    expect(run.data.applied).toBe(true);
    expect((await deckRow(w.a.id)).contentVersion).toBe(before.contentVersion);
    const cards = await cardRows(w.a.cards);
    expect([...cards.values()].every((c) => c.contentVersion === 1)).toBe(true);
    // CSV round trip too.
    const csv = await exportFile({ subjectId: w.subjectId }, 'csv');
    const fromCsv = await reorganize(w, csv.rawPayload.toString('base64'), { format: 'csv' });
    expect(fromCsv.data.decks).toEqual([]);
  });

  it('renames a lesson (structure) and a unit (card rows), and hides a lesson', async () => {
    const w = await world();
    const f = await exported(w);
    const structure = f.structure.map((r) =>
      r.code === 'vocabulary'
        ? { ...r, title: 'Words' }
        : r.code === 'pronunciation'
          ? { ...r, hidden: 'yes' }
          : r,
    );
    const cards = f.cards.map((r) => (r.unit_code === 'unit-1' ? { ...r, unit_title: 'الوحدة الأولى' } : r));
    const dry = await reorganize(w, book(cards, structure));
    expect(dry.data.errors).toEqual([]);
    expect(dry.data.structure).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'unit',
          code: 'unit-1',
          changes: ['rename'],
          previousTitleAr: 'Unit 1',
        }),
        expect.objectContaining({
          type: 'lesson',
          code: 'vocabulary',
          titleAr: 'Words',
          changes: ['rename'],
        }),
        expect.objectContaining({ type: 'lesson', code: 'pronunciation', changes: ['hide'] }),
      ]),
    );
    expect(dry.data.decks).toEqual([]);
    const run = await reorganize(w, book(cards, structure), { dryRun: false });
    expect(run.data.applied).toBe(true);
    const [u1] = await t.c.db.select().from(units).where(eq(units.id, w.u1));
    const [vocab] = await t.c.db.select().from(lessons).where(eq(lessons.id, w.vocab));
    const [pron] = await t.c.db.select().from(lessons).where(eq(lessons.id, w.pron));
    expect(u1!.titleAr).toBe('الوحدة الأولى');
    expect(vocab!.titleAr).toBe('Words');
    expect(pron!.isHidden).toBe(true);
    const logs = await t.c.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, 'structure.lesson.updated'), eq(auditLogs.resourceId, w.vocab)));
    expect(logs[0]!.metadata).toMatchObject({ from: 'Vocabulary', to: 'Words', import: 'reorg.xlsx' });
  });

  it('creates a unit, a lesson and a deck, and moves cards there keeping ids, reviews and stars', async () => {
    const w = await world();
    const { email } = await tokensFor(t);
    const [student] = await t.c.db.select({ id: users.id }).from(users).where(eq(users.email, email));
    const moved = w.a.cards.slice(2);
    await t.c.db.insert(cardStates).values({
      userId: student!.id,
      flashcardId: moved[0]!,
      state: 'review',
      dueAt: new Date(),
      ease: 2.5,
      reps: 3,
    });
    await t.c.db.insert(bookmarks).values({ userId: student!.id, itemType: 'flashcard', itemId: moved[1]! });

    const f = await exported(w);
    const structure = [
      ...f.structure,
      { type: 'unit', code: 'unit-3', title: 'Unit 3' },
      { type: 'lesson', code: 'reading', title: 'Reading', parent_unit_code: 'unit-3' },
    ];
    const cards = f.cards.map((r) =>
      moved.includes(r.card_id!)
        ? {
            ...r,
            unit_code: 'unit-3',
            unit_title: '',
            lesson_code: 'reading',
            lesson_title: '',
            deck_id: '',
            deck_title: 'نصوص',
          }
        : r,
    );
    const dry = await reorganize(w, book(cards, structure));
    expect(dry.data.errors).toEqual([]);
    expect(dry.data.structure.map((s) => [s.code, s.changes])).toEqual([
      ['unit-3', ['create']],
      ['reading', ['create']],
    ]);
    expect(dry.data.moves).toEqual([
      { fromDeckId: w.a.id, fromTitleAr: 'الكلمات والمعاني', toRef: 'new:1', toTitleAr: 'نصوص', count: 2 },
    ]);
    const created = dry.data.decks.find((d) => d.ref === 'new:1')!;
    expect(created).toMatchObject({ status: 'published', cardCount: 2, changes: ['create', 'cards_in'] });
    expect(created.place).toMatchObject({
      unitCode: 'unit-3',
      lessonCode: 'reading',
      lessonTitleAr: 'Reading',
    });

    const before = await deckRow(w.a.id);
    const run = await reorganize(w, book(cards, structure), { dryRun: false });
    expect(run.data.applied, JSON.stringify(run.data.errors)).toBe(true);
    const newDeck = await deckRow(run.data.createdDeckIds[0]!);
    expect(newDeck).toMatchObject({ titleAr: 'نصوص', status: 'published' });
    const [reading] = await t.c.db.select().from(lessons).where(eq(lessons.id, newDeck.lessonId!));
    expect(reading!.code).toBe('reading');
    expect(newDeck.unitId).toBe(reading!.unitId);
    expect(await deckCards(newDeck.id)).toEqual(moved);
    expect(await deckCards(w.a.id)).toEqual(w.a.cards.slice(0, 2));
    const after = await cardRows(moved);
    expect([...after.values()].every((c) => c.contentVersion === 2)).toBe(true);
    expect((await deckRow(w.a.id)).contentVersion).toBe(before.contentVersion + 1);
    const [state] = await t.c.db.select().from(cardStates).where(eq(cardStates.flashcardId, moved[0]!));
    expect(state).toMatchObject({ reps: 3, state: 'review' });
    const stars = await t.c.db.select().from(bookmarks).where(eq(bookmarks.itemId, moved[1]!));
    expect(stars).toHaveLength(1);
    const logs = await t.c.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, 'card.moved'), eq(auditLogs.resourceId, newDeck.id)));
    expect(logs[0]!.metadata).toMatchObject({ fromDeckId: w.a.id, cardIds: moved });
  });

  it('splits a deck, reorders cards, deletes with action=delete and publishes on request', async () => {
    const w = await world();
    const f = await exported(w);
    const [c1, c2, c3, c4] = w.a.cards;
    const cards = f.cards.map((r) => {
      if (r.card_id === c3 || r.card_id === c4)
        return { ...r, deck_id: '', deck_title: 'الكلمات والمعاني 2' };
      if (r.card_id === c1) return { ...r, order: '2' };
      if (r.card_id === c2) return { ...r, order: '1' };
      if (r.card_id === w.b.cards[0]) return { ...r, action: 'delete' };
      return r;
    });
    const dry = await reorganize(w, book(cards));
    expect(dry.data.errors).toEqual([]);
    expect(dry.data.deletedCards).toEqual([
      expect.objectContaining({ cardId: w.b.cards[0], deckTitleAr: 'شرح القواعد' }),
    ]);
    const a = dry.data.decks.find((d) => d.deckId === w.a.id)!;
    expect(a.changes).toEqual(['reorder', 'cards_out']);
    expect(a).toMatchObject({ cardCount: 2, previousCardCount: 4 });
    const run = await reorganize(w, book(cards), { dryRun: false, publish: true });
    expect(run.data.applied).toBe(true);
    expect(await deckCards(w.a.id)).toEqual([c2, c1]);
    expect(await deckCards(run.data.createdDeckIds[0]!)).toEqual([c3, c4]);
    expect(await deckCards(w.b.id)).toEqual([w.b.cards[1]]);
    const deleted = (await cardRows([w.b.cards[0]!])).get(w.b.cards[0]!)!;
    expect(deleted.deletedAt).not.toBeNull();
    // «نشر»: B (changed) is published now.
    expect((await deckRow(w.b.id)).status).toBe('published');
  });

  it('keeps, hides or deletes decks the file empties', async () => {
    for (const option of ['keep', 'hide', 'delete'] as const) {
      const w = await world();
      const f = await exported(w);
      const cards = f.cards.map((r) =>
        r.deck_id === w.b.id
          ? { ...r, deck_id: w.a.id, deck_title: 'الكلمات والمعاني', lesson_code: 'vocabulary' }
          : r,
      );
      const run = await reorganize(w, book(cards), { dryRun: false, emptyDecks: option });
      expect(run.data.emptyDecks).toEqual([{ deckId: w.b.id, titleAr: 'شرح القواعد', action: option }]);
      expect(await deckCards(w.a.id)).toEqual([...w.a.cards, ...w.b.cards]);
      const b = await deckRow(w.b.id);
      if (option === 'keep') expect(b).toMatchObject({ deletedAt: null, status: 'draft' });
      if (option === 'hide') expect(b.status).toBe('archived');
      if (option === 'delete') expect(b.deletedAt).not.toBeNull();
    }
  });

  it('reports row errors in Arabic and changes nothing', async () => {
    const w = await world();
    const other = await world();
    const f = await exported(w);
    const cards: Row[] = [
      ...f.cards.map((r, i) =>
        i === 0
          ? { ...r, deck_title: 'عنوان آخر' }
          : i === 1
            ? { ...r, deck_title: 'عنوان ثالث' }
            : i === 4
              ? { ...r, deck_title: '' }
              : r,
      ),
      { card_id: randomUUID(), deck_title: 'x' },
      { card_id: other.a.cards[0]!, deck_title: 'x' },
      { card_id: w.a.cards[2]!, deck_id: w.a.id, deck_title: 'الكلمات والمعاني' },
      { card_id: '', lesson_code: 'new-lesson', deck_title: 'y' },
    ];
    const structure = [
      ...f.structure,
      { type: 'lesson', code: 'speaking', title: 'Speaking', parent_unit_code: 'unit-9' },
    ];
    const res = await reorganize(w, book(cards, structure), { dryRun: false });
    expect(res.status).toBe(200);
    expect(res.data.applied).toBe(false);
    const lines = res.data.errors.map((e) => `${e.sheet}:${e.rowNumber}:${e.field}:${e.message}`);
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^structure:7:parent_unit_code:الوحدة unit-9 غير موجودة/),
        expect.stringMatching(/^cards:3:deck_title:عنوان مختلف للرمز نفسه/),
        'cards:6:deck_title:عنوان المجموعة مطلوب',
        'cards:8:card_id:بطاقة غير موجودة (ربما حُذفت)',
        expect.stringMatching(/^cards:9:card_id:البطاقة من نطاق آخر/),
        'cards:10:card_id:البطاقة مكررة في الملف (الصف 4)',
        expect.stringMatching(/^cards:11:lesson_code:الدرس new-lesson غير موجود/),
      ]),
    );
    expect((await deckRow(w.a.id)).titleAr).toBe('الكلمات والمعاني');

    // Missing columns are refused outright.
    const bad = await reorganize(
      w,
      toXlsxBook([{ name: 'x', table: { header: ['card_id'], rows: [['a']] } }]).toString('base64'),
    );
    expect(bad.status).toBe(400);
  });

  it('protects the scope: track files and one-unit files', async () => {
    const w = await world();
    const teacher = (
      await adminCall<{ id: string }>('POST', '/teachers', { nameAr: 'أ. سارة', slug: slug('t') })
    ).data;
    const track = (
      await adminCall<{ id: string }>('POST', '/teacher-tracks', {
        teacherId: teacher.id,
        subjectId: w.subjectId,
        titleAr: 'مسار',
        slug: slug('tr'),
      })
    ).data;
    const trackDeck = await deck(
      { subjectId: w.subjectId, teacherTrackId: track.id, unitId: w.u1, titleAr: 'مسار' },
      1,
    );
    const tf = await exported(w, { teacherTrackId: track.id });
    expect(tf.cards.map((r) => r.card_id)).toEqual(trackDeck.cards);
    // The general file imported as the track's: its cards belong to another scope.
    const general = await exported(w);
    const res = await reorganize(w, book(general.cards), { scope: { teacherTrackId: track.id } });
    expect(res.data.errors[0]!.message).toMatch(/من نطاق آخر/);
    // A one-unit file cannot reach another unit.
    const one = await exported(w, { unitId: w.u1 });
    const cards = one.cards.map((r, i) =>
      i === 0 ? { ...r, unit_code: 'unit-2', lesson_code: 'pronunciation' } : r,
    );
    const res2 = await reorganize(w, book(cards), { scope: { unitId: w.u1 } });
    expect(res2.data.errors[0]).toMatchObject({ rowNumber: 2, field: 'unit_code' });
  });

  it('moves a lesson to another unit with its decks, and rolls back when a write fails', async () => {
    const w = await world();
    const f = await exported(w);
    const structure = f.structure.map((r) =>
      r.code === 'grammar' ? { ...r, parent_unit_code: 'unit-2', order: '' } : r,
    );
    // Card rows still say unit-1 for grammar: accepted, the lesson's move wins.
    const dry = await reorganize(w, book(f.cards, structure));
    expect(dry.data.errors).toEqual([]);
    expect(dry.data.structure).toEqual([
      expect.objectContaining({
        code: 'grammar',
        changes: ['move'],
        previousParentCode: 'unit-1',
        parentCode: 'unit-2',
      }),
    ]);

    const spy = vi.spyOn(t.c.audit, 'record').mockImplementation(async (entry) => {
      if (entry.action === 'deck.updated') throw new Error('boom');
    });
    const failed = await reorganize(w, book(f.cards, structure), { dryRun: false });
    spy.mockRestore();
    expect(failed.status).toBe(500);
    const [grammar] = await t.c.db.select().from(lessons).where(eq(lessons.id, w.grammar));
    expect(grammar!.unitId).toBe(w.u1);

    const run = await reorganize(w, book(f.cards, structure), { dryRun: false });
    expect(run.data.applied).toBe(true);
    const b = await deckRow(w.b.id);
    expect(b.unitId).toBe(w.u2);
    expect(b.lessonId).toBe(w.grammar);
    expect(b.contentVersion).toBeGreaterThan(1);
  });

  it('hidden lessons and their decks disappear for students', async () => {
    const w = await world();
    await adminCall('POST', `/decks/${w.b.id}/status`, { status: 'published' });
    const f = await exported(w);
    const structure = f.structure.map((r) => (r.code === 'grammar' ? { ...r, hidden: 'yes' } : r));
    await reorganize(w, book(f.cards, structure), { dryRun: false });
    const { accessToken } = await tokensFor(t);
    const headers = { authorization: `Bearer ${accessToken}`, 'x-app-platform': 'android' };
    const outline = body<{ units: { code: string; lessons: { code: string }[] }[] }>(
      await t.app.inject({ method: 'GET', url: `/api/v1/subjects/${w.subjectId}`, headers }),
    ).data;
    expect(outline.units[0]!.lessons.map((l) => l.code)).toEqual(['vocabulary']);
    const decks = body<{ id: string }[]>(
      await t.app.inject({ method: 'GET', url: `/api/v1/decks?subjectId=${w.subjectId}`, headers }),
    ).data;
    expect(decks.map((d) => d.id)).toEqual([w.a.id]);
    const one = await t.app.inject({ method: 'GET', url: `/api/v1/decks/${w.b.id}`, headers });
    expect(one.statusCode).toBe(404);
    const lessonsAdmin = await adminCall<{ code: string; isHidden: boolean }[]>(
      'GET',
      `/lessons?subjectId=${w.subjectId}`,
    );
    expect(lessonsAdmin.data.find((l) => l.code === 'grammar')!.isHidden).toBe(true);
  });

  it('refuses files over 5000 rows', async () => {
    const w = await world();
    const rows = Array.from({ length: 5001 }, () => ['', 'x']);
    const csv = toCsv({ header: ['card_id', 'deck_title', 'deck_id'], rows }).toString('base64');
    const res = await reorganize(w, csv, { format: 'csv' });
    expect(res.status).toBe(400);
  });
});

describe('«نقل إلى مجموعة أخرى»', () => {
  it('appends cards to another deck of the same subject, keeping ids', async () => {
    const w = await world();
    const before = { a: await deckRow(w.a.id), b: await deckRow(w.b.id) };
    const ids = [w.a.cards[3]!, w.a.cards[1]!];
    const res = await adminCall<{ moved: number; sourceDeckIds: string[] }>('POST', '/cards/move', {
      cardIds: ids,
      targetDeckId: w.b.id,
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(res.data).toMatchObject({ moved: 2, sourceDeckIds: [w.a.id] });
    expect(await deckCards(w.b.id)).toEqual([...w.b.cards, ...ids]);
    expect(await deckCards(w.a.id)).toEqual([w.a.cards[0], w.a.cards[2]]);
    expect((await deckRow(w.a.id)).contentVersion).toBe(before.a.contentVersion + 1);
    expect((await deckRow(w.b.id)).contentVersion).toBe(before.b.contentVersion + 1);
    expect((await cardRows(ids)).get(ids[0]!)!.contentVersion).toBe(2);

    const other = await world();
    const cross = await adminCall('POST', '/cards/move', {
      cardIds: [other.a.cards[0]],
      targetDeckId: w.b.id,
    });
    expect(cross.status).toBe(400);
    const missing = await adminCall('POST', '/cards/move', {
      cardIds: [w.a.cards[0]],
      targetDeckId: randomUUID(),
    });
    expect(missing.status).toBe(404);
  });
});
