import {
  codeSchema,
  IMPORT_MAX_BYTES,
  REORGANIZE_CARD_COLUMNS,
  REORGANIZE_MAX_ROWS,
  REORGANIZE_PREVIEW_TTL_SECONDS,
  REORGANIZE_SHEETS,
  REORGANIZE_STRUCTURE_COLUMNS,
  type ReorganizeDeckChange,
  type ReorganizeError,
  type ReorganizePlace,
  type ReorganizeResult,
  type ReorganizeStructureChange,
} from '@plengo/contracts';
import type { Db, Tx } from '@plengo/db';
import { z } from 'zod';
import { AppError } from '../lib/app-error.js';
import { parseCsv, readXlsxSheets, toCsv, toXlsxBook, type Table } from '../lib/tabular.js';
import type {
  LessonRow,
  ReorganizeRepository,
  ScopeCard,
  ScopeDeck,
  UnitRow,
} from '../repositories/reorganize-repository.js';
import type { StructureRepository } from '../repositories/structure-repository.js';
import type { TeacherRepository } from '../repositories/teacher-repository.js';
import type { ObjectStorage } from '../storage/storage.js';
import { scopeOf } from './access-service.js';
import type { AuditService } from './audit-service.js';
import { invalid, validateContentScope } from './content-placement.js';
import type { FlashcardService } from './flashcard-service.js';
import type { FreeRuleService } from './free-rule-service.js';
import { CONTENT_TYPES, type ImportService } from './import-service.js';
import type { AdminActor } from './structure-service.js';

type Conn = Db | Tx;
type Status = ScopeDeck['status'];
type EmptyDecks = 'keep' | 'hide' | 'delete';
type Sheet = ReorganizeError['sheet'];
type Raw = ReturnType<ImportService['rowsOf']>;

interface ScopeInput {
  subjectId: string;
  teacherTrackId?: string | undefined;
  unitId?: string | undefined;
}

/** Everything the export and the import read about one scope. */
interface Loaded {
  subjectId: string;
  subjectCode: string;
  trackId: string | null;
  trackSlug: string | null;
  scopeUnit: UnitRow | null;
  units: UnitRow[];
  lessons: LessonRow[];
  decks: ScopeDeck[];
  cards: ScopeCard[];
}

/** Sort key: listed position, tier, secondary order, sheet row (see `orderGroup`). */
type Key = [number, number, number, number];

const ORDER_MAX = 100_000;
const TRUE_WORDS = new Set(['yes', 'نعم', 'true', '1', 'مخفي', 'مخفية']);
const FALSE_WORDS = new Set(['no', 'لا', 'false', '0', 'ظاهر', 'ظاهرة']);
const UUID = z.uuid();

const compareKeys = (a: Key, b: Key) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3];

/**
 * Orders one group of siblings (units, the lessons of one unit, the cards of one deck). Items that
 * stay in the group keep their place unless the sheet gives them another `order`; items that are new
 * with an explicit `order` are inserted at that position; items moving in from another group (and new
 * ones without `order`) go to the end, among themselves by `order` and sheet row.
 */
export function orderGroup<T>(
  items: {
    item: T;
    /** 1-based position in the group before the import, or null for items new to the group. */
    position: number | null;
    order: number | null;
    row: number;
    /** A new item may be placed by `order`; an item moving in from another group is appended. */
    placeable: boolean;
  }[],
): T[] {
  const keyed = items.map((i): { item: T; key: Key } => ({
    item: i.item,
    key:
      i.position !== null
        ? i.order !== null
          ? [i.order, 0, 0, i.row]
          : [i.position, 1, 0, i.position]
        : i.placeable && i.order !== null
          ? [i.order, 0, 0, i.row]
          : [Infinity, 2, i.order ?? Infinity, i.row],
  }));
  return keyed.sort((a, b) => compareKeys(a.key, b.key)).map((k) => k.item);
}

function sameSequence(a: string[], b: string[]) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * «تصدير وإعادة تنظيم البطاقات»: export one scope's cards and structure to a workbook, and import
 * the edited workbook back as a structural change (renames, new units/lessons/decks, cards moved
 * between decks, reorders, deletions). Cards keep their ids. The import's dry run lists every change;
 * the real run re-plans under row locks and applies everything in one transaction.
 */
export function createFlashcardReorganizeService(deps: {
  db: Db;
  repo: ReorganizeRepository;
  structureRepo: StructureRepository;
  teacherRepo: TeacherRepository;
  imports: ImportService;
  flashcards: FlashcardService;
  freeRules: FreeRuleService;
  audit: AuditService;
  storage: ObjectStorage;
  now?: (() => Date) | undefined;
}) {
  const { db, repo, structureRepo, teacherRepo, imports, flashcards, freeRules, audit, storage } = deps;
  const now = deps.now ?? (() => new Date());

  async function load(input: ScopeInput, conn: Conn = db, lock = false): Promise<Loaded> {
    const trackId = input.teacherTrackId ?? null;
    await validateContentScope({ structureRepo, teacherRepo }, input.subjectId, trackId);
    const subject = (await structureRepo.getSubject(input.subjectId, { studentVisible: false }))!;
    const track = trackId ? await teacherRepo.getTrack(trackId, { visibleOnly: false }) : null;
    const [unitRows, lessonRows, allDecks] = await Promise.all([
      repo.units(input.subjectId, conn),
      repo.lessons(input.subjectId, conn),
      repo.decks(input.subjectId, trackId, conn, lock),
    ]);
    const scopeUnit = input.unitId ? (unitRows.find((u) => u.id === input.unitId) ?? null) : null;
    if (input.unitId && !scopeUnit) invalid('unitId');
    const decks = scopeUnit ? allDecks.filter((d) => d.unitId === scopeUnit.id) : allDecks;
    return {
      subjectId: input.subjectId,
      subjectCode: subject.code,
      trackId,
      trackSlug: track ? track.slug : null,
      scopeUnit,
      units: unitRows,
      lessons: lessonRows,
      decks,
      cards: await repo.cards(
        decks.map((d) => d.id),
        conn,
      ),
    };
  }

  // ---- export ----

  async function exportFile(input: ScopeInput & { format: 'csv' | 'xlsx' }) {
    const s = await load(input);
    const unitById = new Map(s.units.map((u) => [u.id, u]));
    const lessonById = new Map(s.lessons.map((l) => [l.id, l]));
    const images = new Map((await repo.cardImages(s.decks.map((d) => d.id))).map((r) => [r.id, r]));
    const sign = async (
      m: { bucket: 'public' | 'private'; variants: Record<string, { key: string }> } | null,
    ) => {
      const key = m ? (m.variants.full ?? m.variants.thumb)?.key : undefined;
      return m && key ? storage.getSignedGetUrl(m.bucket, key, REORGANIZE_PREVIEW_TTL_SECONDS) : '';
    };
    const byDeck = new Map<string, ScopeCard[]>();
    for (const c of s.cards) byDeck.set(c.deckId, [...(byDeck.get(c.deckId) ?? []), c]);

    const rows: string[][] = [];
    for (const d of s.decks) {
      const unit = d.unitId ? unitById.get(d.unitId) : undefined;
      const lesson = d.lessonId ? lessonById.get(d.lessonId) : undefined;
      const place = {
        unit_code: unit?.code ?? '',
        unit_title: unit?.titleAr ?? '',
        lesson_code: lesson?.code ?? '',
        lesson_title: lesson?.titleAr ?? '',
        deck_id: d.id,
        deck_title: d.titleAr,
      };
      const cards = byDeck.get(d.id) ?? [];
      if (!cards.length)
        rows.push(REORGANIZE_CARD_COLUMNS.map((c) => (place as Record<string, string>)[c] ?? ''));
      for (const [i, c] of cards.entries()) {
        const img = images.get(c.id);
        const values: Record<string, string> = {
          ...place,
          card_id: c.id,
          order: String(i + 1),
          front_preview: await sign(img?.front ?? null),
          back_preview: await sign(img?.back ?? null),
        };
        rows.push(REORGANIZE_CARD_COLUMNS.map((col) => values[col] ?? ''));
      }
    }
    const cardsTable: Table = { header: [...REORGANIZE_CARD_COLUMNS], rows };

    const structureRows: string[][] = [];
    const yesNo = (b: boolean) => (b ? 'yes' : 'no');
    const lessonRow = (l: LessonRow, i: number, parent: string) => [
      'lesson',
      l.code,
      l.titleAr,
      parent,
      String(i + 1),
      yesNo(l.isHidden),
    ];
    const shownUnits = s.scopeUnit ? [s.scopeUnit] : s.units;
    for (const u of shownUnits) {
      structureRows.push(['unit', u.code, u.titleAr, '', String(s.units.indexOf(u) + 1), yesNo(u.isHidden)]);
      s.lessons
        .filter((l) => l.unitId === u.id)
        .forEach((l, i) => structureRows.push(lessonRow(l, i, u.code)));
    }
    if (!s.scopeUnit)
      s.lessons.filter((l) => !l.unitId).forEach((l, i) => structureRows.push(lessonRow(l, i, '')));
    const structureTable: Table = { header: [...REORGANIZE_STRUCTURE_COLUMNS], rows: structureRows };

    const name = [
      'flashcards',
      s.subjectCode,
      ...(s.trackSlug ? [s.trackSlug] : []),
      ...(s.scopeUnit ? [s.scopeUnit.code] : []),
    ].join('-');
    const previewColumns = ['front_preview', 'back_preview'].map((c) =>
      (REORGANIZE_CARD_COLUMNS as readonly string[]).indexOf(c),
    );
    return {
      body:
        input.format === 'csv'
          ? toCsv(cardsTable)
          : toXlsxBook([
              { name: REORGANIZE_SHEETS.cards, table: cardsTable, linkColumns: previewColumns },
              { name: REORGANIZE_SHEETS.structure, table: structureTable },
              { name: REORGANIZE_SHEETS.help, table: REORGANIZE_INSTRUCTIONS },
            ]),
      contentType: CONTENT_TYPES[input.format],
      filename: `${name}.${input.format}`,
    };
  }

  // ---- import: reading ----

  function readFile(input: { format: 'csv' | 'xlsx'; contentBase64: string }) {
    const bytes = Buffer.from(input.contentBase64, 'base64');
    if (!bytes.length || bytes.length > IMPORT_MAX_BYTES)
      throw new AppError('VALIDATION_ERROR', { details: { field: 'contentBase64', reason: 'size' } });
    try {
      if (input.format === 'csv') return { cards: imports.rowsOf(parseCsv(bytes)), structure: null };
      const sheets = readXlsxSheets(bytes);
      const cards = sheets.find((x) => x.name === REORGANIZE_SHEETS.cards) ?? sheets[0]!;
      const structure = sheets.find((x) => x.name === REORGANIZE_SHEETS.structure);
      return {
        cards: imports.rowsOf(cards.rows),
        structure: structure ? imports.rowsOf(structure.rows) : null,
      };
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: { field: 'contentBase64', reason: 'unreadable' } });
    }
  }

  // ---- import: planning ----

  function plan(
    s: Loaded,
    raw: { cards: Raw; structure: Raw | null },
    emptyDecks: EmptyDecks,
    outside: Map<string, 'other' | 'unknown'>,
  ) {
    const errors: ReorganizeError[] = [];
    const fail = (sheet: Sheet, rowNumber: number, field: string | null, message: string) =>
      errors.push({ sheet, rowNumber, field, message });

    const unitByCode = new Map(s.units.map((u) => [u.code, u]));
    const unitById = new Map(s.units.map((u) => [u.id, u]));
    const lessonByCode = new Map(s.lessons.map((l) => [l.code, l]));
    const deckById = new Map(s.decks.map((d) => [d.id, d]));
    const cardById = new Map(s.cards.map((c) => [c.id, c]));
    const scopeCode = s.scopeUnit?.code ?? null;

    const readCode = (sheet: Sheet, row: number, field: string, value: string) => {
      if (!value) return null;
      const parsed = codeSchema.safeParse(value);
      if (!parsed.success) {
        fail(sheet, row, field, 'رمز غير صالح: حروف لاتينية صغيرة وأرقام و - أو _ فقط');
        return undefined;
      }
      return parsed.data;
    };
    const readOrder = (sheet: Sheet, row: number, value: string) => {
      if (!value) return null;
      const n = Number(value);
      if (!/^\d{1,6}$/.test(value) || n < 1 || n > ORDER_MAX) {
        fail(sheet, row, 'order', 'الترتيب يجب أن يكون عدداً صحيحاً موجباً');
        return null;
      }
      return n;
    };
    const readTitle = (sheet: Sheet, row: number, field: string, value: string) => {
      if (value.length > 200) {
        fail(sheet, row, field, 'العنوان أطول من 200 حرف');
        return '';
      }
      return value;
    };

    type TitleVote = { title: string; sheet: Sheet; row: number; field: string };
    const unitTitles = new Map<string, TitleVote[]>();
    const lessonTitles = new Map<string, TitleVote[]>();
    const vote = (map: Map<string, TitleVote[]>, code: string, v: TitleVote) => {
      if (v.title) map.set(code, [...(map.get(code) ?? []), v]);
    };
    /** One title per code: titles equal to the current one are unedited; two different edits conflict. */
    const resolveTitle = (current: string | null, votes: TitleVote[]) => {
      const edited = votes.filter((v) => v.title !== current);
      const first = edited[0];
      for (const v of edited)
        if (first && v.title !== first.title)
          fail(v.sheet, v.row, v.field, `عنوان مختلف للرمز نفسه («${first.title}» في الصف ${first.row})`);
      return first?.title ?? current;
    };

    // «الهيكل»
    type UnitDef = { row: number; order: number | null; hidden: boolean | null };
    type LessonDef = UnitDef & { parent: string | null };
    const unitDefs = new Map<string, UnitDef>();
    const lessonDefs = new Map<string, LessonDef>();
    const structure = raw.structure;
    if (structure) {
      for (const r of structure.rows) {
        const n = r.rowNumber;
        const typeText = r.get('type').toLowerCase();
        const type =
          typeText === 'unit' || typeText === 'وحدة'
            ? 'unit'
            : typeText === 'lesson' || typeText === 'درس'
              ? 'lesson'
              : null;
        if (!type) {
          fail('structure', n, 'type', 'النوع يجب أن يكون unit أو lesson');
          continue;
        }
        const code = readCode('structure', n, 'code', r.get('code'));
        if (code === null) fail('structure', n, 'code', 'الرمز مطلوب');
        if (!code) continue;
        const defs = type === 'unit' ? unitDefs : lessonDefs;
        if (defs.has(code)) {
          fail('structure', n, 'code', `الرمز مكرر في «الهيكل» (الصف ${defs.get(code)!.row})`);
          continue;
        }
        const title = readTitle('structure', n, 'title', r.get('title'));
        const order = readOrder('structure', n, r.get('order'));
        const hiddenText = r.get('hidden').toLowerCase();
        let hidden: boolean | null = null;
        if (hiddenText) {
          if (TRUE_WORDS.has(hiddenText)) hidden = true;
          else if (FALSE_WORDS.has(hiddenText)) hidden = false;
          else fail('structure', n, 'hidden', 'اكتب yes أو no');
        }
        const parentText = r.get('parent_unit_code');
        if (type === 'unit') {
          if (parentText)
            fail('structure', n, 'parent_unit_code', 'الوحدة لا تتبع وحدة أخرى؛ اترك العمود فارغاً');
          if (scopeCode && code !== scopeCode)
            fail('structure', n, 'code', `خارج نطاق الملف: الوحدة ${scopeCode} فقط`);
          unitDefs.set(code, { row: n, order, hidden });
          vote(unitTitles, code, { title, sheet: 'structure', row: n, field: 'title' });
        } else {
          const parent = readCode('structure', n, 'parent_unit_code', parentText);
          if (parent === undefined) continue;
          if (scopeCode) {
            const existing = lessonByCode.get(code);
            if (parent !== scopeCode || (existing && existing.unitId !== s.scopeUnit!.id))
              fail('structure', n, 'parent_unit_code', `خارج نطاق الملف: دروس الوحدة ${scopeCode} فقط`);
          }
          lessonDefs.set(code, { row: n, order, hidden, parent });
          vote(lessonTitles, code, { title, sheet: 'structure', row: n, field: 'title' });
        }
      }
    }

    // «البطاقات»
    type CardRow = {
      row: number;
      cardId: string | null;
      deckId: string | null;
      deckTitle: string;
      unitCode: string | null;
      lessonCode: string | null;
      order: number | null;
    };
    const rows: CardRow[] = [];
    const deletes: { row: number; cardId: string }[] = [];
    const seenCards = new Map<string, number>();
    const badRows = new Set<number>();
    const cardFail = (row: number, field: string | null, message: string) => {
      badRows.add(row);
      fail('cards', row, field, message);
    };
    const checkCard = (row: number, id: string) => {
      if (!UUID.safeParse(id).success) {
        cardFail(row, 'card_id', 'معرّف البطاقة غير صالح');
        return false;
      }
      if (!cardById.has(id)) {
        cardFail(
          row,
          'card_id',
          outside.get(id) === 'other'
            ? 'البطاقة من نطاق آخر (مادة أو مسار أو وحدة غير التي صُدِّر لها الملف)'
            : 'بطاقة غير موجودة (ربما حُذفت)',
        );
        return false;
      }
      const before = seenCards.get(id);
      if (before) {
        cardFail(row, 'card_id', `البطاقة مكررة في الملف (الصف ${before})`);
        return false;
      }
      seenCards.set(id, row);
      return true;
    };
    for (const r of raw.cards.rows) {
      const n = r.rowNumber;
      const actionText = r.get('action').toLowerCase();
      const action =
        !actionText || actionText === 'keep'
          ? null
          : actionText === 'delete' || actionText === 'حذف'
            ? 'delete'
            : undefined;
      if (action === undefined) {
        cardFail(n, 'action', 'الإجراء إما فارغ أو delete');
        continue;
      }
      const cardId = r.get('card_id') || null;
      if (action === 'delete') {
        if (!cardId) cardFail(n, 'card_id', 'الحذف يحتاج card_id');
        else if (checkCard(n, cardId)) deletes.push({ row: n, cardId });
        continue;
      }
      if (cardId && !checkCard(n, cardId)) continue;
      const deckId = r.get('deck_id') || null;
      if (deckId && (!UUID.safeParse(deckId).success || !deckById.has(deckId))) {
        cardFail(n, 'deck_id', 'مجموعة غير موجودة في نطاق الملف؛ اترك deck_id فارغاً لمجموعة جديدة');
        continue;
      }
      const deckTitle = readTitle('cards', n, 'deck_title', r.get('deck_title'));
      if (!r.get('deck_title')) cardFail(n, 'deck_title', 'عنوان المجموعة مطلوب');
      const unitCode = readCode('cards', n, 'unit_code', r.get('unit_code'));
      const lessonCode = readCode('cards', n, 'lesson_code', r.get('lesson_code'));
      const order = readOrder('cards', n, r.get('order'));
      if (unitCode === undefined || lessonCode === undefined || !deckTitle) {
        badRows.add(n);
        continue;
      }
      if (unitCode)
        vote(unitTitles, unitCode, {
          title: readTitle('cards', n, 'unit_title', r.get('unit_title')),
          sheet: 'cards',
          row: n,
          field: 'unit_title',
        });
      if (lessonCode)
        vote(lessonTitles, lessonCode, {
          title: readTitle('cards', n, 'lesson_title', r.get('lesson_title')),
          sheet: 'cards',
          row: n,
          field: 'lesson_title',
        });
      rows.push({ row: n, cardId, deckId, deckTitle, unitCode, lessonCode, order });
    }

    // Units and lessons: existing, defined in «الهيكل», or new from a card row with a title.
    const unitTitle = new Map<string, string>();
    for (const code of new Set([...unitByCode.keys(), ...unitDefs.keys(), ...unitTitles.keys()])) {
      const t = resolveTitle(unitByCode.get(code)?.titleAr ?? null, unitTitles.get(code) ?? []);
      if (t) unitTitle.set(code, t);
      else if (unitDefs.has(code))
        fail('structure', unitDefs.get(code)!.row, 'title', 'عنوان الوحدة الجديدة مطلوب');
    }
    const unitKnown = (code: string) => unitTitle.has(code);

    const lessonParent = new Map<string, string | null>();
    for (const [code, def] of lessonDefs) lessonParent.set(code, def.parent);
    for (const l of s.lessons)
      if (!lessonParent.has(l.code))
        lessonParent.set(l.code, l.unitId ? (unitById.get(l.unitId)?.code ?? null) : null);
    // New lessons named only in «البطاقات»: their unit comes from the rows.
    for (const r of rows) {
      if (!r.lessonCode || lessonParent.has(r.lessonCode) || !lessonTitles.has(r.lessonCode)) continue;
      lessonParent.set(r.lessonCode, r.unitCode);
    }
    const lessonTitle = new Map<string, string>();
    for (const code of lessonParent.keys()) {
      const t = resolveTitle(lessonByCode.get(code)?.titleAr ?? null, lessonTitles.get(code) ?? []);
      if (t) lessonTitle.set(code, t);
      else if (lessonDefs.has(code))
        fail('structure', lessonDefs.get(code)!.row, 'title', 'عنوان الدرس الجديد مطلوب');
    }
    for (const [code, def] of lessonDefs) {
      if (def.parent && !unitKnown(def.parent))
        fail('structure', def.row, 'parent_unit_code', `الوحدة ${def.parent} غير موجودة وليست في «الهيكل»`);
      void code;
    }

    // Deck groups.
    type Group = {
      ref: string;
      deck: ScopeDeck | null;
      title: string;
      unitCode: string | null;
      lessonCode: string | null;
      firstRow: number;
      rows: CardRow[];
      votes: TitleVote[];
    };
    const groups = new Map<string, Group>();
    let newCount = 0;
    for (const r of rows) {
      if (badRows.has(r.row)) continue;
      let unitCode = r.unitCode;
      if (r.lessonCode) {
        if (!lessonTitle.has(r.lessonCode)) {
          cardFail(
            r.row,
            'lesson_code',
            `الدرس ${r.lessonCode} غير موجود: أضفه في «الهيكل» أو اكتب lesson_title`,
          );
          continue;
        }
        const parent = lessonParent.get(r.lessonCode) ?? null;
        const existing = lessonByCode.get(r.lessonCode);
        const before = existing?.unitId ? (unitById.get(existing.unitId)?.code ?? null) : null;
        const movedInStructure = lessonDefs.has(r.lessonCode) && !!existing && unitCode === before;
        if (unitCode && unitCode !== parent && !movedInStructure) {
          cardFail(
            r.row,
            'unit_code',
            parent
              ? `الدرس ${r.lessonCode} في الوحدة ${parent}؛ صحّح unit_code أو انقل الدرس في «الهيكل»`
              : `الدرس ${r.lessonCode} ليس داخل وحدة؛ اترك unit_code فارغاً أو انقل الدرس في «الهيكل»`,
          );
          continue;
        }
        unitCode = parent;
      }
      if (unitCode && !unitKnown(unitCode)) {
        cardFail(r.row, 'unit_code', `الوحدة ${unitCode} غير موجودة: أضفها في «الهيكل» أو اكتب unit_title`);
        continue;
      }
      if (scopeCode && unitCode !== scopeCode) {
        cardFail(r.row, 'unit_code', `خارج نطاق الملف: الوحدة ${scopeCode} فقط`);
        continue;
      }
      const key = r.deckId ?? `new|${unitCode ?? ''}|${r.lessonCode ?? ''}|${r.deckTitle}`;
      let g = groups.get(key);
      if (!g) {
        g = {
          ref: r.deckId ?? `new:${++newCount}`,
          deck: r.deckId ? deckById.get(r.deckId)! : null,
          title: r.deckTitle,
          unitCode,
          lessonCode: r.lessonCode,
          firstRow: r.row,
          rows: [],
          votes: [],
        };
        groups.set(key, g);
      } else if (g.unitCode !== unitCode || g.lessonCode !== r.lessonCode) {
        cardFail(r.row, 'lesson_code', `المجموعة نفسها (deck_id) في مكان مختلف عن الصف ${g.firstRow}`);
        continue;
      }
      g.votes.push({ title: r.deckTitle, sheet: 'cards', row: r.row, field: 'deck_title' });
      g.rows.push(r);
    }
    for (const g of groups.values()) if (g.deck) g.title = resolveTitle(g.deck.titleAr, g.votes)!;

    const finish = (): ReorganizeResult => ({
      dryRun: true,
      applied: false,
      cardRows: raw.cards.rows.length,
      structureRows: structure?.rows.length ?? 0,
      structure: [],
      decks: [],
      moves: [],
      deletedCards: [],
      emptyDecks: [],
      unchangedCards: 0,
      errors: errors
        .sort((a, b) => (a.sheet === b.sheet ? a.rowNumber - b.rowNumber : a.sheet === 'structure' ? -1 : 1))
        .slice(0, 500),
      createdDeckIds: [],
    });
    if (errors.length) return { result: finish(), ops: null };

    // ---- the plan ----

    // Units.
    type UnitPlan = {
      code: string;
      row: UnitRow | null;
      title: string;
      hidden: boolean;
      sortOrder: number;
      change: ReorganizeStructureChange;
    };
    const unitPlans = new Map<string, UnitPlan>();
    const firstUnitRow = new Map<string, number>();
    for (const [code, votes] of unitTitles) firstUnitRow.set(code, Math.min(...votes.map((v) => v.row)));
    for (const [code, title] of unitTitle) {
      const row = unitByCode.get(code) ?? null;
      const def = unitDefs.get(code);
      const hidden = def?.hidden ?? row?.isHidden ?? false;
      const changes: ReorganizeStructureChange['changes'] = [];
      if (!row) changes.push('create');
      else if (title !== row.titleAr) changes.push('rename');
      if (row && hidden !== row.isHidden) changes.push(hidden ? 'hide' : 'show');
      unitPlans.set(code, {
        code,
        row,
        title,
        hidden,
        sortOrder: row?.sortOrder ?? 0,
        change: {
          type: 'unit',
          code,
          titleAr: title,
          previousTitleAr: changes.includes('rename') ? row!.titleAr : null,
          parentCode: null,
          previousParentCode: null,
          changes,
        },
      });
    }
    // Unit order (not in a one-unit file).
    const unitSequence: string[] = [];
    if (!scopeCode) {
      const ordered = orderGroup(
        [...unitPlans.values()].map((u) => {
          const def = unitDefs.get(u.code);
          return {
            item: u.code,
            position: u.row ? s.units.indexOf(u.row) + 1 : null,
            order: def?.order ?? null,
            row: def?.row ?? 100_000 + (firstUnitRow.get(u.code) ?? 0),
            placeable: true,
          };
        }),
      );
      if (
        !sameSequence(
          ordered,
          s.units.map((u) => u.code),
        )
      )
        unitSequence.push(...ordered);
      for (const u of unitPlans.values()) {
        const def = unitDefs.get(u.code);
        if (u.row && def?.order != null && def.order !== s.units.indexOf(u.row) + 1)
          u.change.changes.push('reorder');
      }
    }

    // Lessons.
    type LessonPlan = {
      code: string;
      row: LessonRow | null;
      title: string;
      parent: string | null;
      hidden: boolean;
      change: ReorganizeStructureChange;
    };
    const lessonPlans = new Map<string, LessonPlan>();
    for (const [code, title] of lessonTitle) {
      const row = lessonByCode.get(code) ?? null;
      const def = lessonDefs.get(code);
      const parent = lessonParent.get(code) ?? null;
      const previousParent = row?.unitId ? (unitById.get(row.unitId)?.code ?? null) : null;
      const hidden = def?.hidden ?? row?.isHidden ?? false;
      const changes: ReorganizeStructureChange['changes'] = [];
      if (!row) changes.push('create');
      else {
        if (title !== row.titleAr) changes.push('rename');
        if (parent !== previousParent) changes.push('move');
        if (hidden !== row.isHidden) changes.push(hidden ? 'hide' : 'show');
      }
      lessonPlans.set(code, {
        code,
        row,
        title,
        parent,
        hidden,
        change: {
          type: 'lesson',
          code,
          titleAr: title,
          previousTitleAr: changes.includes('rename') ? row!.titleAr : null,
          parentCode: parent,
          previousParentCode: row ? previousParent : null,
          changes,
        },
      });
    }
    const firstLessonRow = new Map<string, number>();
    for (const [code, votes] of lessonTitles) firstLessonRow.set(code, Math.min(...votes.map((v) => v.row)));
    const lessonSequences = new Map<string | null, string[]>();
    const parents = new Set([...lessonPlans.values()].map((l) => l.parent));
    for (const parent of parents) {
      if (scopeCode && parent !== scopeCode) continue;
      const parentRow = parent ? unitByCode.get(parent) : null;
      const current = s.lessons.filter((l) => (parent ? l.unitId === parentRow?.id : !l.unitId));
      const members = [...lessonPlans.values()].filter((l) => l.parent === parent);
      const ordered = orderGroup(
        members.map((l) => {
          const def = lessonDefs.get(l.code);
          const index = l.row ? current.indexOf(l.row) : -1;
          return {
            item: l.code,
            position: index >= 0 ? index + 1 : null,
            order: def?.order ?? null,
            row: def?.row ?? 100_000 + (firstLessonRow.get(l.code) ?? 0),
            placeable: !l.row,
          };
        }),
      );
      if (
        !sameSequence(
          ordered,
          current.map((l) => l.code),
        )
      )
        lessonSequences.set(parent, ordered);
      for (const l of members) {
        const def = lessonDefs.get(l.code);
        const index = l.row ? current.indexOf(l.row) : -1;
        if (index >= 0 && def?.order != null && def.order !== index + 1) l.change.changes.push('reorder');
      }
    }

    // Decks and cards.
    const placeOf = (unitCode: string | null, lessonCode: string | null): ReorganizePlace => ({
      unitCode,
      unitTitleAr: unitCode ? (unitTitle.get(unitCode) ?? null) : null,
      lessonCode,
      lessonTitleAr: lessonCode ? (lessonTitle.get(lessonCode) ?? null) : null,
    });
    const currentPlace = (d: ScopeDeck): ReorganizePlace => {
      const u = d.unitId ? unitById.get(d.unitId) : undefined;
      const l = d.lessonId ? s.lessons.find((x) => x.id === d.lessonId) : undefined;
      return {
        unitCode: u?.code ?? null,
        unitTitleAr: u?.titleAr ?? null,
        lessonCode: l?.code ?? null,
        lessonTitleAr: l?.titleAr ?? null,
      };
    };
    const cardsOf = new Map<string, ScopeCard[]>();
    const beforeIndex = new Map<string, number>();
    for (const c of s.cards) {
      const list = cardsOf.get(c.deckId) ?? [];
      beforeIndex.set(c.id, list.length);
      list.push(c);
      cardsOf.set(c.deckId, list);
    }
    const deleted = new Set(deletes.map((d) => d.cardId));
    const listed = new Map<string, { group: Group; row: CardRow }>();
    for (const g of groups.values())
      for (const r of g.rows) if (r.cardId) listed.set(r.cardId, { group: g, row: r });
    const groupByRef = new Map([...groups.values()].map((g) => [g.ref, g]));
    const groupByDeck = new Map(
      [...groups.values()].flatMap((g) => (g.deck ? [[g.deck.id, g] as const] : [])),
    );

    // Target of each live card: its listed group, or its own deck when absent from the file.
    const refOf = (deckId: string) => groupByDeck.get(deckId)?.ref ?? deckId;
    const membersByRef = new Map<string, ScopeCard[]>();
    for (const c of s.cards) {
      if (deleted.has(c.id)) continue;
      const ref = listed.get(c.id)?.group.ref ?? refOf(c.deckId);
      membersByRef.set(ref, [...(membersByRef.get(ref) ?? []), c]);
    }
    type DeckPlan = {
      ref: string;
      deck: ScopeDeck | null;
      title: string;
      unitCode: string | null;
      lessonCode: string | null;
      status: Status;
      sequence: string[];
      /** Staying cards keep their sort order; only arrivals get new ones after the last. */
      appendOnly: boolean;
      changes: ReorganizeDeckChange['changes'];
    };
    const deckPlans = new Map<string, DeckPlan>();
    const allRefs = new Set<string>([
      ...groupByRef.keys(),
      ...membersByRef.keys(),
      ...s.decks.map((d) => refOf(d.id)),
    ]);
    const moves = new Map<string, { from: ScopeDeck; toRef: string; count: number }>();
    for (const ref of allRefs) {
      const group = groupByRef.get(ref) ?? null;
      const deck = group ? group.deck : (deckById.get(ref) ?? null);
      const beforeIds = deck ? (cardsOf.get(deck.id) ?? []).map((c) => c.id) : [];
      const sequence = orderGroup(
        (membersByRef.get(ref) ?? []).map((c) => {
          const hit = listed.get(c.id);
          const index = beforeIndex.get(c.id)!;
          return {
            item: c.id,
            position: deck && c.deckId === deck.id ? index + 1 : null,
            order: hit?.row.order ?? null,
            row: hit?.row.row ?? index + 1,
            placeable: false,
          };
        }),
      );
      const stays = (id: string) => !!deck && cardById.get(id)!.deckId === deck.id;
      const staying = sequence.filter(stays);
      const kept = new Set(staying);
      const final = new Set(sequence);
      const stayingBefore = beforeIds.filter((id) => kept.has(id));
      const arrivals = sequence.filter((id) => !stays(id));
      const reordered = !sameSequence(staying, stayingBefore);
      const appendOnly = !reordered && sameSequence(sequence.slice(0, staying.length), staying);
      for (const id of arrivals) {
        const from = deckById.get(cardById.get(id)!.deckId)!;
        const key = `${from.id}>${ref}`;
        const m = moves.get(key) ?? { from, toRef: ref, count: 0 };
        m.count++;
        moves.set(key, m);
      }
      const title = group?.title ?? deck!.titleAr;
      const cur = deck ? currentPlace(deck) : null;
      const unitCode = group ? group.unitCode : cur!.unitCode;
      const lessonCode = group ? group.lessonCode : cur!.lessonCode;
      const changes: ReorganizeDeckChange['changes'] = [];
      if (!deck) changes.push('create');
      else {
        if (title !== deck.titleAr) changes.push('rename');
        if (cur!.unitCode !== unitCode || cur!.lessonCode !== lessonCode) changes.push('move');
        if (reordered) changes.push('reorder');
      }
      if (arrivals.length) changes.push('cards_in');
      if (beforeIds.some((id) => !final.has(id))) changes.push('cards_out');
      // A new deck takes the status of the deck most of its cards come from (draft without cards).
      let status: Status = deck?.status ?? 'draft';
      if (!deck) {
        const tally = new Map<string, number>();
        for (const id of sequence) {
          const from = cardById.get(id)!.deckId;
          tally.set(from, (tally.get(from) ?? 0) + 1);
        }
        const top = [...tally].sort((a, b) => b[1] - a[1])[0];
        status = top ? deckById.get(top[0])!.status : 'draft';
      }
      deckPlans.set(ref, { ref, deck, title, unitCode, lessonCode, status, sequence, appendOnly, changes });
    }

    const empties = [...deckPlans.values()].filter(
      (p) => p.deck && (cardsOf.get(p.deck.id)?.length ?? 0) > 0 && p.sequence.length === 0,
    );
    let unchangedCards = 0;
    for (const p of deckPlans.values())
      p.sequence.forEach((id, index) => {
        if (listed.has(id) && p.deck?.id === cardById.get(id)!.deckId && beforeIndex.get(id) === index)
          unchangedCards++;
      });

    const titleOfRef = (ref: string) => deckPlans.get(ref)?.title ?? ref;
    const result: ReorganizeResult = {
      ...finish(),
      structure: [
        ...[...unitPlans.values()].map((u) => u.change),
        ...[...lessonPlans.values()].map((l) => l.change),
      ].filter((c) => c.changes.length),
      decks: [...deckPlans.values()]
        .filter((p) => p.changes.length)
        .map((p) => ({
          ref: p.ref,
          deckId: p.deck?.id ?? null,
          titleAr: p.title,
          previousTitleAr: p.changes.includes('rename') ? p.deck!.titleAr : null,
          place: placeOf(p.unitCode, p.lessonCode),
          previousPlace: p.changes.includes('move') ? currentPlace(p.deck!) : null,
          status: p.status,
          cardCount: p.sequence.length,
          previousCardCount: p.deck ? (cardsOf.get(p.deck.id)?.length ?? 0) : 0,
          changes: p.changes,
        })),
      moves: [...moves.values()].map((m) => ({
        fromDeckId: m.from.id,
        fromTitleAr: m.from.titleAr,
        toRef: m.toRef,
        toTitleAr: titleOfRef(m.toRef),
        count: m.count,
      })),
      deletedCards: deletes.map((d) => ({
        rowNumber: d.row,
        cardId: d.cardId,
        deckTitleAr: deckById.get(cardById.get(d.cardId)!.deckId)!.titleAr,
      })),
      emptyDecks: empties.map((p) => ({ deckId: p.deck!.id, titleAr: p.title, action: emptyDecks })),
      unchangedCards,
    };
    return {
      result,
      ops: { unitPlans, unitSequence, lessonPlans, lessonSequences, deckPlans, deletes, empties, cardById },
    };
  }

  type Ops = NonNullable<ReturnType<typeof plan>['ops']>;

  // ---- import: applying ----

  async function apply(
    tx: Tx,
    actor: AdminActor,
    s: Loaded,
    ops: Ops,
    fileName: string,
    emptyDecks: EmptyDecks,
  ) {
    const at = now();
    const log = (
      action: string,
      resourceType: string,
      resourceId: string,
      metadata: Record<string, unknown>,
    ) =>
      audit.record(
        {
          actorAdminId: actor.adminId,
          action,
          resourceType,
          resourceId,
          metadata: { ...metadata, import: fileName },
          ip: actor.ip,
        },
        tx,
      );

    // Units.
    const unitId = new Map<string, string>();
    let nextUnit = Math.max(-1, ...s.units.map((u) => u.sortOrder)) + 1;
    for (const u of ops.unitPlans.values()) {
      if (!u.row) {
        const row = await repo.insertUnit(tx, {
          subjectId: s.subjectId,
          code: u.code,
          titleAr: u.title,
          isHidden: u.hidden,
          sortOrder: nextUnit++,
        });
        unitId.set(u.code, row.id);
        await log('structure.unit.created', 'unit', row.id, { code: u.code, titleAr: u.title });
        continue;
      }
      unitId.set(u.code, u.row.id);
      if (u.title !== u.row.titleAr || u.hidden !== u.row.isHidden) {
        await repo.updateUnit(tx, u.row.id, { titleAr: u.title, isHidden: u.hidden, updatedAt: at });
        await log('structure.unit.updated', 'unit', u.row.id, {
          code: u.code,
          ...(u.title !== u.row.titleAr ? { from: u.row.titleAr, to: u.title } : {}),
          ...(u.hidden !== u.row.isHidden ? { hidden: u.hidden } : {}),
        });
      }
    }
    for (const [i, code] of ops.unitSequence.entries()) {
      const u = ops.unitPlans.get(code)!;
      if (u.row?.sortOrder !== i) await repo.updateUnit(tx, unitId.get(code)!, { sortOrder: i });
    }
    if (ops.unitSequence.length)
      await log('structure.unit.reordered', 'subject', s.subjectId, { codes: ops.unitSequence });

    // Lessons.
    const lessonId = new Map<string, string>();
    const nextLesson = new Map<string | null, number>();
    const next = (parent: string | null) => {
      const pid = parent ? unitId.get(parent) : null;
      const n =
        nextLesson.get(parent) ??
        Math.max(
          -1,
          ...s.lessons.filter((l) => (pid ? l.unitId === pid : !l.unitId)).map((l) => l.sortOrder),
        ) + 1;
      nextLesson.set(parent, n + 1);
      return n;
    };
    for (const l of ops.lessonPlans.values()) {
      const parentId = l.parent ? unitId.get(l.parent)! : null;
      if (!l.row) {
        const row = await repo.insertLesson(tx, {
          subjectId: s.subjectId,
          unitId: parentId,
          code: l.code,
          titleAr: l.title,
          isHidden: l.hidden,
          sortOrder: next(l.parent),
        });
        lessonId.set(l.code, row.id);
        await log('structure.lesson.created', 'lesson', row.id, {
          code: l.code,
          titleAr: l.title,
          unit: l.parent,
        });
        continue;
      }
      lessonId.set(l.code, l.row.id);
      const moved = parentId !== l.row.unitId;
      if (l.title !== l.row.titleAr || l.hidden !== l.row.isHidden || moved) {
        await repo.updateLesson(tx, l.row.id, {
          titleAr: l.title,
          isHidden: l.hidden,
          unitId: parentId,
          ...(moved ? { sortOrder: next(l.parent) } : {}),
          updatedAt: at,
        });
        if (moved) await structureRepo.relocateLessonContent(l.row.id, parentId, tx);
        await log('structure.lesson.updated', 'lesson', l.row.id, {
          code: l.code,
          ...(l.title !== l.row.titleAr ? { from: l.row.titleAr, to: l.title } : {}),
          ...(moved ? { fromUnit: l.change.previousParentCode, toUnit: l.parent } : {}),
          ...(l.hidden !== l.row.isHidden ? { hidden: l.hidden } : {}),
        });
      }
    }
    for (const [parent, codes] of ops.lessonSequences) {
      for (const [i, code] of codes.entries()) {
        const l = ops.lessonPlans.get(code)!;
        if (l.row?.sortOrder !== i || !l.row)
          await repo.updateLesson(tx, lessonId.get(code)!, { sortOrder: i });
      }
      await log('structure.lesson.reordered', 'subject', s.subjectId, { unit: parent, codes });
    }

    // Decks: create, rename, move.
    const deckIdOf = new Map<string, string>();
    const bump = new Set<string>();
    const createdDeckIds: string[] = [];
    let nextDeck = await repo.nextDeckSortOrder(tx, s.subjectId, s.trackId);
    for (const p of ops.deckPlans.values()) {
      const lesson = p.lessonCode ? lessonId.get(p.lessonCode)! : null;
      const unit = p.unitCode ? unitId.get(p.unitCode)! : null;
      if (!p.deck) {
        const row = await repo.insertDeck(tx, {
          subjectId: s.subjectId,
          teacherTrackId: s.trackId,
          unitId: unit,
          lessonId: lesson,
          titleAr: p.title,
          status: p.status,
          sortOrder: nextDeck++,
          createdByAdminId: actor.adminId,
          updatedByAdminId: actor.adminId,
          createdAt: at,
          updatedAt: at,
        });
        deckIdOf.set(p.ref, row.id);
        createdDeckIds.push(row.id);
        await log('deck.created', 'flashcard_deck', row.id, {
          ...scopeOf({ subjectId: s.subjectId, teacherTrackId: s.trackId }),
          titleAr: p.title,
        });
        continue;
      }
      deckIdOf.set(p.ref, p.deck.id);
      const moved = p.changes.includes('move');
      if (p.changes.includes('rename') || moved) {
        await repo.updateDeck(tx, p.deck.id, {
          titleAr: p.title,
          unitId: unit,
          lessonId: lesson,
          ...(moved ? { sortOrder: nextDeck++ } : {}),
        });
        bump.add(p.deck.id);
        await log('deck.updated', 'flashcard_deck', p.deck.id, {
          ...(p.changes.includes('rename') ? { from: p.deck.titleAr, to: p.title } : {}),
          ...(moved
            ? { fromUnit: p.deck.unitId, fromLesson: p.deck.lessonId, toUnit: unit, toLesson: lesson }
            : {}),
        });
      }
    }

    // Cards: delete, move, reorder.
    for (const d of ops.deletes) {
      const card = ops.cardById.get(d.cardId)!;
      await repo.updateCard(tx, d.cardId, { deletedAt: at, updatedAt: at });
      bump.add(card.deckId);
      await log('card.deleted', 'flashcard', d.cardId, { deckId: card.deckId });
    }
    const movedPairs = new Map<string, { from: string; to: string; cardIds: string[] }>();
    for (const p of ops.deckPlans.values()) {
      const target = deckIdOf.get(p.ref)!;
      const cards = p.sequence.map((id) => ops.cardById.get(id)!);
      const writes = p.appendOnly
        ? (() => {
            let n = Math.max(-1, ...cards.filter((c) => c.deckId === target).map((c) => c.sortOrder)) + 1;
            return cards.filter((c) => c.deckId !== target).map((c) => ({ c, sortOrder: n++ }));
          })()
        : cards
            .map((c, i) => ({ c, sortOrder: i }))
            .filter((w) => w.c.deckId !== target || w.c.sortOrder !== w.sortOrder);
      for (const { c, sortOrder } of writes) {
        await repo.updateCard(tx, c.id, {
          deckId: target,
          sortOrder,
          contentVersion: c.contentVersion + 1,
          updatedAt: at,
        });
        if (c.deckId !== target) {
          const key = `${c.deckId}>${target}`;
          const m = movedPairs.get(key) ?? { from: c.deckId, to: target, cardIds: [] };
          m.cardIds.push(c.id);
          movedPairs.set(key, m);
          bump.add(c.deckId);
        }
      }
      if (writes.length && p.deck) bump.add(p.deck.id);
      if (p.changes.includes('reorder'))
        await log('card.reordered', 'flashcard_deck', target, { ids: p.sequence });
    }
    for (const m of movedPairs.values())
      await log('card.moved', 'flashcard_deck', m.to, {
        fromDeckId: m.from,
        toDeckId: m.to,
        cardIds: m.cardIds,
      });

    // Decks the file emptied.
    for (const p of ops.empties) {
      const id = p.deck!.id;
      if (emptyDecks === 'delete') {
        await repo.updateDeck(tx, id, { deletedAt: at, updatedByAdminId: actor.adminId });
        bump.delete(id);
        await log('deck.deleted', 'flashcard_deck', id, { reason: 'empty_after_reorganize' });
      } else if (emptyDecks === 'hide' && p.deck!.status !== 'archived') {
        await repo.updateDeck(tx, id, { status: 'archived' });
        bump.add(id);
        await log('deck.archived', 'flashcard_deck', id, { reason: 'empty_after_reorganize' });
      }
    }

    // One version bump per changed deck (§22.3).
    const versions = new Map(s.decks.map((d) => [d.id, d.contentVersion]));
    for (const id of bump) {
      if (!versions.has(id)) continue;
      await repo.updateDeck(tx, id, {
        contentVersion: versions.get(id)! + 1,
        updatedByAdminId: actor.adminId,
        updatedAt: at,
      });
    }
    await log('flashcards.reorganized', 'subject', s.subjectId, {
      ...scopeOf({ subjectId: s.subjectId, teacherTrackId: s.trackId }),
      unitId: s.scopeUnit?.id ?? null,
      decksCreated: createdDeckIds.length,
      cardsMoved: [...movedPairs.values()].reduce((n, m) => n + m.cardIds.length, 0),
      cardsDeleted: ops.deletes.length,
    });
    const touched = [
      ...createdDeckIds,
      ...[...ops.deckPlans.values()].flatMap((p) => (p.deck && p.changes.length ? [p.deck.id] : [])),
    ].filter((id) => !(emptyDecks !== 'keep' && ops.empties.some((e) => e.deck!.id === id)));
    return { createdDeckIds, touched };
  }

  async function reorganize(
    actor: AdminActor,
    input: ScopeInput & {
      format: 'csv' | 'xlsx';
      fileName: string;
      contentBase64: string;
      dryRun: boolean;
      emptyDecks?: EmptyDecks | undefined;
      publish?: boolean | undefined;
    },
  ): Promise<ReorganizeResult> {
    const emptyDecks = input.emptyDecks ?? 'keep';
    const raw = readFile(input);
    const required = ['card_id', 'deck_id', 'deck_title'].filter((c) => !raw.cards.columns.has(c));
    if (raw.structure)
      required.push(
        ...['type', 'code']
          .filter((c) => !raw.structure!.columns.has(c))
          .map((c) => `${REORGANIZE_SHEETS.structure}.${c}`),
      );
    if (required.length)
      throw new AppError('VALIDATION_ERROR', {
        details: { field: 'columns', reason: 'missing', columns: required },
      });
    if (!raw.cards.rows.length && !raw.structure?.rows.length)
      throw new AppError('VALIDATION_ERROR', { details: { field: 'rows', reason: 'empty' } });
    if (
      raw.cards.rows.length > REORGANIZE_MAX_ROWS ||
      (raw.structure?.rows.length ?? 0) > REORGANIZE_MAX_ROWS
    )
      throw new AppError('VALIDATION_ERROR', {
        details: { field: 'rows', reason: 'too_many', max: REORGANIZE_MAX_ROWS },
      });

    if (input.dryRun) {
      const s = await load(input);
      return { ...plan(s, raw, emptyDecks, await outsideCards(s, raw, db)).result, dryRun: true };
    }
    const done = await db.transaction(async (tx) => {
      const s = await load(input, tx, true);
      const planned = plan(s, raw, emptyDecks, await outsideCards(s, raw, tx));
      const result = planned.result;
      if (!planned.ops) return { result, applied: null, scope: s };
      const applied = await apply(tx, actor, s, planned.ops, input.fileName, emptyDecks);
      return { result, applied, scope: s };
    });
    if (!done.applied) return { ...done.result, dryRun: false };
    const scope = scopeOf({ subjectId: done.scope.subjectId, teacherTrackId: done.scope.trackId });
    // A new deck that starts published gets its free status from the scope's rule, as on publish.
    for (const id of done.applied.createdDeckIds) {
      const deck = await flashcards.adminGet(id);
      if (deck.status === 'published' && deck.freeSource === 'rule')
        await repo.updateDeck(db, id, {
          isFree: await freeRules.isFreeOnPublish(scope, 'flashcard_decks', id),
        });
    }
    if (input.publish)
      for (const id of new Set(done.applied.touched)) {
        const deck = await flashcards.adminGet(id);
        if (deck.cardCount > 0) await flashcards.setDeckStatus(actor, id, 'published');
      }
    return { ...done.result, dryRun: false, applied: true, createdDeckIds: done.applied.createdDeckIds };
  }

  /** Card ids of the file that are not live cards of the scope: unknown (or deleted) or of another scope. */
  async function outsideCards(s: Loaded, raw: { cards: Raw }, conn: Conn) {
    const inScope = new Set(s.cards.map((c) => c.id));
    const ids = [
      ...new Set(raw.cards.rows.map((r) => r.get('card_id')).filter((id) => id && !inScope.has(id))),
    ].filter((id) => UUID.safeParse(id).success);
    const live = new Set((await repo.cardScopes(ids, conn)).filter((c) => !c.deckDeleted).map((c) => c.id));
    return new Map(ids.map((id) => [id, live.has(id) ? ('other' as const) : ('unknown' as const)]));
  }

  // ---- «نقل إلى مجموعة أخرى» ----

  /**
   * Moves cards (same subject) to the end of another deck in the given order. Cards keep their ids, so
   * reviews, stars and statistics stay; the cards and every deck involved get new versions.
   */
  async function moveCards(actor: AdminActor, input: { cardIds: string[]; targetDeckId: string }) {
    if (new Set(input.cardIds).size !== input.cardIds.length) invalid('cardIds', 'duplicate');
    return db.transaction(async (tx) => {
      const found = await repo.cardScopes(input.cardIds, tx);
      const sources = [...new Set(found.map((c) => c.deckId))].filter((id) => id !== input.targetDeckId);
      const decks = await repo.lockDecks(tx, [input.targetDeckId, ...sources]);
      const target = decks.find((d) => d.id === input.targetDeckId);
      if (!target) throw new AppError('NOT_FOUND');
      if (found.length !== input.cardIds.length || found.some((c) => c.deckDeleted))
        invalid('cardIds', 'unknown');
      if (found.some((c) => c.subjectId !== target.subjectId)) invalid('cardIds', 'other_subject');
      const byId = new Map(found.map((c) => [c.id, c]));
      const moving = input.cardIds.map((id) => byId.get(id)!).filter((c) => c.deckId !== target.id);
      const current = await repo.cards([target.id, ...sources], tx);
      let sortOrder =
        Math.max(-1, ...current.filter((c) => c.deckId === target.id).map((c) => c.sortOrder)) + 1;
      const version = new Map(current.map((c) => [c.id, c.contentVersion]));
      const at = now();
      for (const c of moving)
        await repo.updateCard(tx, c.id, {
          deckId: target.id,
          sortOrder: sortOrder++,
          contentVersion: (version.get(c.id) ?? 1) + 1,
          updatedAt: at,
        });
      if (moving.length) {
        for (const d of decks)
          await repo.updateDeck(tx, d.id, {
            contentVersion: d.contentVersion + 1,
            updatedByAdminId: actor.adminId,
            updatedAt: at,
          });
        for (const from of sources)
          await audit.record(
            {
              actorAdminId: actor.adminId,
              action: 'card.moved',
              resourceType: 'flashcard_deck',
              resourceId: target.id,
              metadata: {
                fromDeckId: from,
                toDeckId: target.id,
                cardIds: moving.filter((c) => c.deckId === from).map((c) => c.id),
              },
              ip: actor.ip,
            },
            tx,
          );
      }
      return { moved: moving.length, targetDeckId: target.id, sourceDeckIds: sources };
    });
  }

  return { exportFile, reorganize, moveCards };
}

export type FlashcardReorganizeService = ReturnType<typeof createFlashcardReorganizeService>;

/** The «تعليمات» sheet of the export: every column, the rules, and the typical edits. */
export const REORGANIZE_INSTRUCTIONS: Table = {
  header: ['البند', 'الشرح', 'مثال'],
  rows: [
    [
      'فكرة الملف',
      'عدّل هذا الملف ثم استورده من «استيراد إعادة التنظيم» للمادة نفسها (والمسار والوحدة نفسيهما). تظهر أولاً معاينة بكل التغييرات ولا يُحفظ شيء قبل التأكيد، ثم تُطبَّق كلها دفعة واحدة أو لا شيء.',
      '',
    ],
    [
      'ما لا يتغيّر',
      'الصفوف التي تحذفها من الملف تبقى كما هي (لا يُحذف شيء بحذف صفه). لا يُحذف إلا ما كتبت أمامه delete في عمود action، والمجموعات التي تصبح فارغة إن اخترت ذلك عند الاستيراد. الوحدات والدروس لا تُحذف من هنا.',
      '',
    ],
    [
      'ورقة «البطاقات»',
      'صف لكل بطاقة. الصف بلا card_id يعرّف مجموعة بلا بطاقات (لإعادة تسميتها أو لإنشاء مجموعة فارغة).',
      '',
    ],
    [
      'card_id',
      'معرّف البطاقة. لا تعدّله ولا تنسخه إلى صف آخر: به تبقى مراجعات الطلاب ونجومهم وإحصاءاتهم عند نقل البطاقة.',
      '3f2a…',
    ],
    [
      'unit_code / unit_title',
      'رمز الوحدة وعنوانها. تغيير العنوان يعيد تسمية الوحدة (ويجب أن يتطابق في كل صفوفها). رمز جديد مع عنوان ينشئ وحدة جديدة. فارغ = مجموعة على مستوى المادة.',
      'unit-1 / الوحدة الأولى',
    ],
    [
      'lesson_code / lesson_title',
      'رمز الدرس (التصنيف) وعنوانه. تغيير العنوان يعيد تسمية الدرس؛ رمز جديد مع عنوان ينشئ درساً جديداً داخل unit_code. يجب أن يكون الدرس داخل الوحدة المكتوبة؛ لنقل درس إلى وحدة أخرى غيّر parent_unit_code في «الهيكل».',
      'vocabulary / Vocabulary',
    ],
    [
      'deck_id',
      'معرّف المجموعة (التصنيف الفرعي). لا تعدّله. اتركه فارغاً لمجموعة جديدة: الصفوف الفارغة deck_id التي تحمل العنوان والمكان نفسيهما تصبح مجموعة واحدة جديدة.',
      '',
    ],
    [
      'deck_title',
      'عنوان المجموعة (مطلوب). تغييره في كل صفوف المجموعة يعيد تسميتها. تغيير unit_code/lesson_code في كل صفوف مجموعة ينقلها إلى ذلك المكان.',
      'الكلمات والمعاني',
    ],
    [
      'order',
      'ترتيب البطاقة داخل مجموعتها. البطاقات التي تبقى في مجموعتها تُرتَّب به؛ البطاقة المنقولة إلى مجموعة أخرى تُضاف في آخرها (بترتيبها بين المنقولات). فارغ = مكانها الحالي.',
      '3',
    ],
    [
      'front_preview / back_preview',
      'روابط صور الوجهين للتعرّف على البطاقة (تعمل ثلاثة أيام). للعرض فقط ولا تُقرأ عند الاستيراد.',
      '',
    ],
    ['action', 'فارغ = إبقاء. delete = حذف البطاقة (حذف ناعم كحذفها من لوحة التحكم).', 'delete'],
    ['ورقة «الهيكل»', 'صف لكل وحدة ودرس، لإعادة التسمية والترتيب والإخفاء والإضافة حتى بلا بطاقات.', ''],
    ['type', 'unit للوحدة أو lesson للدرس.', 'lesson'],
    [
      'code',
      'الرمز: حروف لاتينية صغيرة وأرقام و - أو _ . لا تغيّر رمزاً موجوداً (الرمز الجديد يعني وحدة أو درساً جديداً). كل الوحدات والدروس لها رموز في لوحة التحكم.',
      'grammar-2',
    ],
    ['title', 'العنوان. تغييره يعيد التسمية؛ مطلوب للجديد.', 'Grammar'],
    [
      'parent_unit_code',
      'للدرس: رمز الوحدة التي يتبعها (فارغ = مباشرة تحت المادة). تغييره ينقل الدرس ومحتواه إلى تلك الوحدة. فارغ دائماً للوحدات.',
      'unit-2',
    ],
    [
      'order',
      'الترتيب بين الوحدات، أو بين دروس الوحدة نفسها. ما بلا ترتيب يبقى في مكانه، والجديد بلا ترتيب يُضاف في الآخر. لا يتغيّر ترتيب الوحدات في ملف وحدة واحدة.',
      '2',
    ],
    ['hidden', 'yes = مخفي عن الطلاب (مع مجموعات البطاقات داخله)، no = ظاهر. فارغ = بلا تغيير.', 'no'],
    [
      'مثال: إعادة تسمية تصنيف',
      'غيّر title للدرس في «الهيكل» (أو lesson_title في كل صفوفه في «البطاقات»).',
      'Everyday English ← English in Daily Life',
    ],
    [
      'مثال: إضافة تصنيف فرعي',
      'أضف صفاً بلا card_id ولا deck_id فيه unit_code وlesson_code والعنوان الجديد في deck_title، أو انقل إليه بطاقات (المثال التالي).',
      'تمارين إضافية',
    ],
    [
      'مثال: نقل بطاقات',
      'في صفوف البطاقات المطلوبة: امسح deck_id واكتب deck_title لمجموعة جديدة، أو انسخ deck_id وdeck_title ومكان مجموعة موجودة.',
      '',
    ],
    [
      'مثال: تقسيم مجموعة',
      'امسح deck_id في نصف صفوف المجموعة واكتب لها عنواناً جديداً؛ تُنشأ مجموعة جديدة بهذه البطاقات بترتيبها.',
      'الكلمات والمعاني 2',
    ],
    ['مثال: حذف بطاقات', 'اكتب delete في عمود action لكل بطاقة تريد حذفها.', 'delete'],
    [
      'مثال: إضافة تصنيف أو وحدة',
      'أضف صفاً في «الهيكل»: type=lesson، code جديد، title، parent_unit_code. أو type=unit لوحدة جديدة.',
      'lesson / reading / Reading / unit-3',
    ],
    [
      'حالة المجموعات الجديدة',
      'المجموعة الجديدة تأخذ حالة المجموعة التي جاءت منها أكثر بطاقاتها (منشورة أو مسودة…)، والمجموعة بلا بطاقات مسودة. خيار «نشر» عند الاستيراد ينشر كل مجموعة أُنشئت أو تغيّرت.',
      '',
    ],
    [
      'المجموعات الفارغة',
      'عند الاستيراد تختار ما يحدث للمجموعات التي يُفرغها الملف: إبقاؤها، أو إخفاؤها (أرشفة)، أو حذفها.',
      '',
    ],
    [
      'الحدود',
      `حتى ${REORGANIZE_MAX_ROWS} صف في كل ورقة. ملف CSV يحمل ورقة «البطاقات» فقط؛ لتعديل الهيكل استخدم Excel.`,
      '',
    ],
  ],
};
