import { createHash } from 'node:crypto';
import {
  CARD_FACE_TEXT_MAX,
  FLASHCARD_IMPORT_COLUMNS,
  FLASHCARD_IMPORT_MAX_ROWS,
  IMPORT_MAX_BYTES,
  type FlashcardImportFace,
  type FlashcardImportResult,
} from '@plengo/contracts';
import type { Db } from '@plengo/db';
import { AppError } from '../lib/app-error.js';
import { directImageUrl } from '../lib/safe-fetch.js';
import { parseCsv, readXlsx, toCsv, toXlsxBook } from '../lib/tabular.js';
import type { FlashcardRepository } from '../repositories/flashcard-repository.js';
import { scopeOf } from './access-service.js';
import type { AuditService } from './audit-service.js';
import type { FlashcardService } from './flashcard-service.js';
import { CONTENT_TYPES, type ImportService } from './import-service.js';
import type { AdminActor } from './structure-service.js';

type Face = FlashcardImportFace;
type RowError = FlashcardImportResult['errors'][number];

type ParsedRow = {
  rowNumber: number;
  order: number | null;
  front: Face;
  back: Face | null;
  key: string;
  position: number;
};

type Group = {
  ref: string;
  firstRow: number;
  codes: { level: string; subject: string; unit: string | null; lesson: string | null; track: string | null };
  title: string;
  rows: ParsedRow[];
  valid: boolean;
  placement: {
    subjectId: string;
    teacherTrackId: string | null;
    unitId: string | null;
    lessonId: string | null;
  } | null;
  deckId: string | null;
};

const FILE_IMAGE = /\.(png|jpe?g|webp)$/i;
const ORDER_MAX = 100_000;

/** Reads one face of a row: text, image cell, or both; `null` when the face is empty. */
export function readFace(
  text: string,
  image: string,
  fail: (field: string, message: string) => void,
  prefix: 'front' | 'back',
): Face | null {
  let cleanText = text.replace(/\r\n?/g, '\n').trim() || null;
  let cell = image.trim() || null;
  // A link alone in the text column is the face's image (a common slip when filling the sheet).
  if (cleanText && !cell && /^https?:\/\/\S+$/i.test(cleanText)) {
    cell = cleanText;
    cleanText = null;
  }
  if (cleanText && cleanText.length > CARD_FACE_TEXT_MAX)
    fail(`${prefix}_text`, `النص أطول من ${CARD_FACE_TEXT_MAX} حرف`);
  let imageSource: Face['imageSource'] = null;
  let imageUrl: string | null = null;
  if (cell) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(cell)) {
      let url: URL | null = null;
      try {
        url = new URL(cell);
      } catch {
        // reported below
      }
      if (!url) fail(`${prefix}_image`, 'رابط الصورة غير صالح');
      else if (url.protocol !== 'https:') fail(`${prefix}_image`, 'رابط الصورة يجب أن يبدأ بـ https://');
      else {
        imageSource = 'url';
        imageUrl = directImageUrl(cell);
      }
    } else if (!FILE_IMAGE.test(cell) || /[\\/]/.test(cell))
      fail(
        `${prefix}_image`,
        'اسم ملف الصورة يجب أن ينتهي بـ png أو jpg أو webp، أو رابطاً يبدأ بـ https://',
      );
    else imageSource = 'file';
  }
  if (!cleanText && !cell) return null;
  return { text: cleanText, image: cell, imageSource, imageUrl };
}

/** Stable identity of a row within its deck: its content plus how many identical rows came before. */
export function rowKey(front: Face, back: Face | null, occurrence: number) {
  const hash = createHash('sha256')
    .update(JSON.stringify([front.text, front.image, back?.text ?? null, back?.image ?? null]))
    .digest('hex')
    .slice(0, 24);
  return `${hash}#${occurrence}`;
}

/**
 * Flashcards from a sheet (one row per card). A dry run validates and lists the rows with their
 * faces; the admin then renders text faces, uploads every image and sends the media ids back. The
 * real run creates the decks it needs and appends the cards in order in one transaction. Rows already
 * imported into a deck (same content) are skipped, so a retry after a partial failure only adds what
 * is missing.
 */
export function createFlashcardImportService(deps: {
  db: Db;
  repo: FlashcardRepository;
  imports: ImportService;
  flashcards: FlashcardService;
  audit: AuditService;
  now?: (() => Date) | undefined;
}) {
  const { db, repo, imports, flashcards, audit } = deps;
  const now = deps.now ?? (() => new Date());

  function readTable(input: { format: 'csv' | 'xlsx'; contentBase64: string }) {
    const bytes = Buffer.from(input.contentBase64, 'base64');
    if (!bytes.length || bytes.length > IMPORT_MAX_BYTES)
      throw new AppError('VALIDATION_ERROR', { details: { field: 'contentBase64', reason: 'size' } });
    try {
      return input.format === 'csv' ? parseCsv(bytes) : readXlsx(bytes);
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: { field: 'contentBase64', reason: 'unreadable' } });
    }
  }

  async function importCards(
    actor: AdminActor,
    input: {
      format: 'csv' | 'xlsx';
      fileName: string;
      contentBase64: string;
      deckId?: string | undefined;
      dryRun: boolean;
      publish?: boolean | undefined;
      cards?: { rowNumber: number; frontMediaId: string; backMediaId: string | null }[] | undefined;
    },
  ): Promise<FlashcardImportResult> {
    const fixedDeck = input.deckId ? await repo.getDeck(input.deckId) : null;
    if (input.deckId && !fixedDeck) throw new AppError('NOT_FOUND');

    const raw = imports.rowsOf(readTable(input));
    const required = fixedDeck
      ? []
      : ['education_level_code', 'subject_code', 'deck_title'].filter((c) => !raw.columns.has(c));
    if (!raw.columns.has('front_text') && !raw.columns.has('front_image')) required.push('front_text');
    if (required.length)
      throw new AppError('VALIDATION_ERROR', {
        details: { field: 'columns', reason: 'missing', columns: required },
      });
    if (!raw.rows.length)
      throw new AppError('VALIDATION_ERROR', { details: { field: 'rows', reason: 'empty' } });
    if (raw.rows.length > FLASHCARD_IMPORT_MAX_ROWS)
      throw new AppError('VALIDATION_ERROR', {
        details: { field: 'rows', reason: 'too_many', max: FLASHCARD_IMPORT_MAX_ROWS },
      });

    const errors: RowError[] = [];
    const fail = (rowNumber: number, field: string | null, message: string) =>
      errors.push({ rowNumber, field, message });
    const badRows = new Set<number>();
    const groups = new Map<string, Group>();

    for (const r of raw.rows) {
      const rowFail = (field: string | null, message: string) => {
        badRows.add(r.rowNumber);
        fail(r.rowNumber, field, message);
      };
      let ref = 'deck';
      if (!fixedDeck) {
        ref = r.get('deck_ref') || r.get('deck_title');
        if (!ref) {
          rowFail('deck_ref', 'مطلوب (أو deck_title)');
          continue;
        }
      }
      let g = groups.get(ref);
      if (!g) {
        g = {
          ref,
          firstRow: r.rowNumber,
          codes: {
            level: r.get('education_level_code'),
            subject: r.get('subject_code'),
            unit: r.get('unit_code') || null,
            lesson: r.get('lesson_code') || null,
            track: r.get('teacher_track_code') || null,
          },
          title: fixedDeck ? fixedDeck.titleAr : r.get('deck_title'),
          rows: [],
          valid: true,
          placement: null,
          deckId: fixedDeck?.id ?? null,
        };
        groups.set(ref, g);
      } else if (!fixedDeck) {
        // Later rows of a deck may repeat its columns; they must agree with the first row.
        const codes = g.codes;
        const same = (column: string, value: string | null) => {
          const v = r.get(column);
          if (v && v !== (value ?? '')) rowFail(column, 'يختلف عن الصف الأول لهذه المجموعة');
        };
        same('education_level_code', codes.level);
        same('subject_code', codes.subject);
        same('unit_code', codes.unit);
        same('lesson_code', codes.lesson);
        same('teacher_track_code', codes.track);
        if (g.title) same('deck_title', g.title);
        else g.title = r.get('deck_title');
      }

      const orderText = r.get('order');
      let order: number | null = null;
      if (orderText) {
        order = Number(orderText);
        if (!/^\d{1,6}$/.test(orderText) || order < 1 || order > ORDER_MAX) {
          rowFail('order', 'الترتيب يجب أن يكون عدداً صحيحاً موجباً');
          order = null;
        } else if (g.rows.some((x) => x.order === order)) rowFail('order', 'الترتيب مكرر في هذه المجموعة');
      }
      const faceFail = (field: string, message: string) => rowFail(field, message);
      const front = readFace(r.get('front_text'), r.get('front_image'), faceFail, 'front');
      const back = readFace(r.get('back_text'), r.get('back_image'), faceFail, 'back');
      if (!front) rowFail('front_text', 'الوجه الأمامي مطلوب: نص أو صورة');
      if (front)
        g.rows.push({ rowNumber: r.rowNumber, order, front, back, key: '', position: g.rows.length + 1 });
    }

    const list = [...groups.values()];
    if (!fixedDeck) {
      const placed = await imports.placements(list.map((g) => ({ ...g.codes, category: null })));
      for (const [i, g] of list.entries()) {
        for (const e of placed[i]!.errors) fail(g.firstRow, e.field, e.message);
        if (!g.title) fail(g.firstRow, 'deck_title', 'مطلوب');
        else if (g.title.length > 200) fail(g.firstRow, 'deck_title', 'العنوان أطول من 200 حرف');
        g.placement = placed[i]!.placement;
        if (!g.placement || !g.title || g.title.length > 200) g.valid = false;
        else g.deckId = await repo.findDeck({ ...g.placement, titleAr: g.title });
      }
    }

    // Deck order: by `order` where given, otherwise by place in the sheet.
    for (const g of list) {
      g.rows.sort((a, b) => (a.order ?? a.position) - (b.order ?? b.position) || a.rowNumber - b.rowNumber);
      const seen = new Map<string, number>();
      for (const [i, row] of g.rows.entries()) {
        row.position = i + 1;
        const base = rowKey(row.front, row.back, 0);
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        row.key = rowKey(row.front, row.back, n);
      }
    }
    const imported = await repo.importedRows(list.flatMap((g) => (g.deckId ? [g.deckId] : [])));
    const done = (g: Group, row: ParsedRow) => !!g.deckId && !!imported.get(g.deckId)?.has(row.key);
    const validRows = (g: Group) => (g.valid ? g.rows.filter((row) => !badRows.has(row.rowNumber)) : []);

    const requiredImages = [
      ...new Set(
        list.flatMap((g) =>
          validRows(g).flatMap((row) =>
            [row.front, row.back].flatMap((f) => (f?.imageSource === 'file' ? [f.image!] : [])),
          ),
        ),
      ),
    ];

    const byRow = new Map(
      list.flatMap((g) => validRows(g).map((row) => [row.rowNumber, { g, row }] as const)),
    );
    const toCreate: { g: Group; row: ParsedRow; frontMediaId: string; backMediaId: string | null }[] = [];
    if (!input.dryRun && !errors.length) {
      const used = new Set<string>();
      for (const c of input.cards ?? []) {
        const hit = byRow.get(c.rowNumber);
        if (!hit) {
          fail(c.rowNumber, null, 'صف غير موجود في الملف');
          continue;
        }
        if (done(hit.g, hit.row)) continue;
        if (!!hit.row.back !== !!c.backMediaId) {
          fail(
            c.rowNumber,
            'back_image',
            hit.row.back ? 'صورة الوجه الخلفي مفقودة' : 'هذه البطاقة بوجه واحد',
          );
          continue;
        }
        const ids = c.backMediaId ? [c.frontMediaId, c.backMediaId] : [c.frontMediaId];
        if (ids.some((id) => used.has(id)) || c.frontMediaId === c.backMediaId) {
          fail(c.rowNumber, 'front_image', 'الصورة مستخدمة في بطاقة أخرى');
          continue;
        }
        ids.forEach((id) => used.add(id));
        for (const [field, id] of [
          ['front_image', c.frontMediaId],
          ['back_image', c.backMediaId],
        ] as const) {
          if (!id) continue;
          const m = await repo.getMedia(id);
          if (!m || m.deletedAt || m.kind !== 'flashcard' || m.status !== 'ready')
            fail(c.rowNumber, field, 'الصورة غير جاهزة');
        }
        toCreate.push({ ...hit, frontMediaId: c.frontMediaId, backMediaId: c.backMediaId });
      }
    }
    errors.sort((a, b) => a.rowNumber - b.rowNumber);

    const result: FlashcardImportResult = {
      dryRun: input.dryRun,
      totalRows: raw.rows.length,
      decks: list.map((g) => ({
        ref: g.ref,
        titleAr: g.title || g.ref,
        subjectCode: fixedDeck ? null : g.codes.subject || null,
        unitCode: fixedDeck ? null : g.codes.unit,
        lessonCode: fixedDeck ? null : g.codes.lesson,
        teacherTrackCode: fixedDeck ? null : g.codes.track,
        existingDeckId: g.deckId,
        rowCount: g.rows.length,
      })),
      rows: list.flatMap((g) =>
        validRows(g).map((row) => ({
          rowNumber: row.rowNumber,
          deckRef: g.ref,
          position: row.position,
          front: row.front,
          back: row.back,
          alreadyImported: done(g, row),
        })),
      ),
      requiredImages,
      errors: errors.slice(0, 500),
      createdDeckIds: [],
      createdCardIds: [],
      skippedRows: list.flatMap((g) =>
        validRows(g)
          .filter((row) => done(g, row))
          .map((row) => row.rowNumber),
      ),
    };
    if (input.dryRun || errors.length || !toCreate.length) return result;

    const at = now();
    const touched = new Map<Group, typeof toCreate>();
    for (const item of toCreate) touched.set(item.g, [...(touched.get(item.g) ?? []), item]);
    const created = await db.transaction(async (tx) => {
      const deckIds: string[] = [];
      const cardIds: string[] = [];
      const touchedDecks: string[] = [];
      for (const [g, items] of touched) {
        items.sort((a, b) => a.row.position - b.row.position);
        let deckId = g.deckId;
        if (deckId) {
          const deck = await repo.getDeckForUpdate(tx, deckId);
          if (!deck) throw new AppError('NOT_FOUND');
          await repo.updateDeck(tx, deckId, {
            contentVersion: deck.contentVersion + 1,
            updatedByAdminId: actor.adminId,
            updatedAt: at,
          });
        } else {
          const p = g.placement!;
          const deck = await repo.insertDeck(tx, {
            ...p,
            titleAr: g.title,
            sortOrder: await repo.nextDeckSortOrder(tx, scopeOf(p)),
            createdByAdminId: actor.adminId,
            updatedByAdminId: actor.adminId,
            createdAt: at,
            updatedAt: at,
          });
          deckId = deck.id;
          deckIds.push(deckId);
          await audit.record(
            {
              actorAdminId: actor.adminId,
              action: 'deck.created',
              resourceType: 'flashcard_deck',
              resourceId: deckId,
              metadata: { ...scopeOf(p), import: input.fileName },
              ip: actor.ip,
            },
            tx,
          );
        }
        let sortOrder = await repo.nextCardSortOrder(tx, deckId);
        const rows: Record<string, string> = {};
        for (const item of items) {
          const card = await repo.insertCard(tx, {
            deckId,
            frontMediaId: item.frontMediaId,
            backMediaId: item.backMediaId,
            sortOrder: sortOrder++,
          });
          rows[item.row.key] = card.id;
          cardIds.push(card.id);
        }
        // The row keys make a retry skip rows that are already in the deck.
        await audit.record(
          {
            actorAdminId: actor.adminId,
            action: 'card.imported',
            resourceType: 'flashcard_deck',
            resourceId: deckId,
            metadata: { fileName: input.fileName, count: items.length, rows },
            ip: actor.ip,
          },
          tx,
        );
        touchedDecks.push(deckId);
      }
      return { deckIds, cardIds, touchedDecks };
    });
    if (input.publish)
      for (const id of created.touchedDecks) await flashcards.setDeckStatus(actor, id, 'published');
    return { ...result, createdDeckIds: created.deckIds, createdCardIds: created.cardIds };
  }

  return {
    importCards,

    /** The layout with four example rows; the XLSX adds an «تعليمات» sheet explaining every column. */
    template(format: 'csv' | 'xlsx') {
      const placement = {
        deck_ref: 'newton',
        education_level_code: 'grade-12',
        subject_code: 'physics',
        unit_code: 'unit-1',
        lesson_code: 'lesson-1',
        deck_title: 'قوانين نيوتن',
      };
      const example = (values: Record<string, string>) =>
        FLASHCARD_IMPORT_COLUMNS.map((c) => ({ ...placement, ...values })[c as string] ?? '');
      const table = {
        header: [...FLASHCARD_IMPORT_COLUMNS],
        rows: [
          example({
            order: '1',
            front_text: 'ما نص **قانون نيوتن الثاني**؟',
            back_text: 'القوة المحصلة = الكتلة × التسارع\nF = m × a',
          }),
          example({ order: '2', front_image: 'newton.png', back_text: 'إسحاق نيوتن (1643–1727)' }),
          example({ order: '3', front_image: 'https://example.com/cards/summary.png' }),
          example({
            order: '4',
            front_text: 'ما اسم هذا الجهاز؟',
            front_image: 'https://drive.google.com/file/d/FILE_ID/view?usp=sharing',
            back_text: 'الأميتر: يقيس شدة التيار الكهربائي',
          }),
        ],
      };
      return {
        body:
          format === 'csv'
            ? toCsv(table)
            : toXlsxBook([
                { name: 'cards', table },
                { name: 'تعليمات', table: INSTRUCTIONS },
              ]),
        contentType: CONTENT_TYPES[format],
        filename: `flashcards-template.${format}`,
      };
    },
  };
}

/** The «تعليمات» sheet: every column with what it takes and an example. */
export const INSTRUCTIONS = {
  header: ['العمود', 'الشرح', 'مثال'],
  rows: [
    [
      'deck_ref',
      'يجمع الصفوف في مجموعة بطاقات واحدة: كل الصفوف التي تحمل المرجع نفسه تصبح مجموعة واحدة. يُتجاهل عند الاستيراد من صفحة مجموعة (كل الصفوف تدخل تلك المجموعة).',
      'newton',
    ],
    [
      'education_level_code',
      'رمز المرحلة الدراسية كما في لوحة التحكم (مطلوب في الاستيراد متعدد المجموعات).',
      'grade-12',
    ],
    ['subject_code', 'رمز المادة (مطلوب في الاستيراد متعدد المجموعات).', 'physics'],
    ['unit_code', 'رمز الوحدة (اختياري). اتركه فارغاً لمجموعة على مستوى المادة.', 'unit-1'],
    ['lesson_code', 'رمز الدرس (اختياري)، ويجب أن يتبع الوحدة إن حُدِّدت.', 'lesson-1'],
    ['teacher_track_code', 'رمز مسار المدرّس (اختياري). فارغ = محتوى المادة العام.', ''],
    [
      'deck_title',
      'عنوان المجموعة. إن وُجدت مجموعة بالعنوان والمكان نفسيهما تُضاف البطاقات إلى آخرها، وإلا تُنشأ مجموعة جديدة كمسودة.',
      'قوانين نيوتن',
    ],
    ['order', 'ترتيب البطاقة داخل المجموعة (اختياري، عدد صحيح موجب). فارغ = ترتيب الصفوف في الملف.', '1'],
    [
      'front_text',
      'نص الوجه الأمامي. يُحفظ تقسيم الأسطر (Alt+Enter في Excel)، والنص بين نجمتين مزدوجتين يظهر عريضاً: **كلمة**. يصغُر الخط تلقائياً، وإن طال النص جداً تطول البطاقة ويتمرّر الطالب داخلها.',
      'ما نص **قانون نيوتن الثاني**؟',
    ],
    [
      'front_image',
      'صورة الوجه الأمامي: اسم ملف صورة ترفعه مع الملف (عدة صور أو ملف ZIP)، أو رابط مباشر يبدأ بـ https://. مع نص في الوجه نفسه تظهر الصورة أعلى النص.',
      'newton.png',
    ],
    [
      'back_text',
      'نص الوجه الخلفي (اختياري). اترك الوجه الخلفي فارغاً تماماً لبطاقة بوجه واحد.',
      'F = m × a',
    ],
    ['back_image', 'صورة الوجه الخلفي: اسم ملف أو رابط https (اختياري).', 'https://example.com/answer.png'],
    [
      'خيارات الوجه',
      'كل وجه يقبل: نصاً فقط، أو صورة فقط، أو نصاً + صورة (الصورة فوق النص). الوجه الأمامي مطلوب؛ الوجه الخلفي الفارغ يعني بطاقة بوجه واحد.',
      '',
    ],
    [
      'روابط الصور',
      'يقبل أي رابط مباشر لصورة PNG أو JPG أو WebP أو GIF حتى 10 ميغابايت. روابط المشاركة تُحوَّل تلقائياً: Google Drive (drive.google.com/file/d/…/view) بشرط أن يكون الملف «أي شخص لديه الرابط»، وDropbox (dropbox.com/…?dl=0). الروابط الداخلية أو الخاصة مرفوضة.',
      'https://drive.google.com/file/d/FILE_ID/view?usp=sharing',
    ],
    [
      'أسماء الملفات',
      'اكتب اسم الملف كما هو مع الامتداد (png أو jpg أو webp)، بلا مجلدات. حجم الصورة حتى 10 ميغابايت.',
      'cell-diagram.jpg',
    ],
    ['الحدود', `حتى ${FLASHCARD_IMPORT_MAX_ROWS} صف في الملف الواحد. الصف الأول للعناوين ولا يُحذف.`, ''],
    [
      'إعادة المحاولة',
      'إن فشلت بعض الصفوف أعد الاستيراد بالملف نفسه: الصفوف المستوردة سابقاً (المحتوى نفسه في المجموعة نفسها) تُتخطّى ولا تتكرر.',
      '',
    ],
  ],
};

export type FlashcardImportService = ReturnType<typeof createFlashcardImportService>;
