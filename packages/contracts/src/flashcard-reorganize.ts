import { z } from 'zod';
import { IMPORT_MAX_BYTES, importFormatSchema } from './admin-tools.js';

/*
 * «تصدير وإعادة تنظيم البطاقات»: the cards of one scope (a subject's general content or a teacher
 * track, optionally one unit) as a workbook the admin edits and imports back. Cards keep their ids,
 * so moving one between decks keeps students' reviews, stars and statistics.
 */

const int = () => z.number().int();

/** The «البطاقات» sheet: one row per card (a row without `card_id` is a deck without cards). */
export const REORGANIZE_CARD_COLUMNS = [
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
] as const;

/** The «الهيكل» sheet: one row per unit and lesson. */
export const REORGANIZE_STRUCTURE_COLUMNS = [
  'type',
  'code',
  'title',
  'parent_unit_code',
  'order',
  'hidden',
] as const;

export const REORGANIZE_SHEETS = { cards: 'البطاقات', structure: 'الهيكل', help: 'تعليمات' } as const;
export const REORGANIZE_MAX_ROWS = 5000;
/** Preview links in an export stay valid this long. */
export const REORGANIZE_PREVIEW_TTL_SECONDS = 3 * 24 * 3600;

export const reorganizeEmptyDecksSchema = z.enum(['keep', 'hide', 'delete']);

const scopeFields = {
  subjectId: z.uuid(),
  /** Omitted: the subject's general content. */
  teacherTrackId: z.uuid().optional(),
  /** Only this unit (its decks, and the unit and its lessons in «الهيكل»). */
  unitId: z.uuid().optional(),
};

export const reorganizeExportQuerySchema = z.object({ ...scopeFields, format: importFormatSchema });

export const reorganizeBodySchema = z.object({
  ...scopeFields,
  format: importFormatSchema,
  fileName: z.string().trim().min(1).max(200),
  contentBase64: z
    .string()
    .min(1)
    .max(Math.ceil((IMPORT_MAX_BYTES * 4) / 3) + 4),
  /** Compute and show the changes only; nothing is saved. */
  dryRun: z.boolean(),
  /** Decks the file leaves without cards: keep them, hide them (archive) or delete them. */
  emptyDecks: reorganizeEmptyDecksSchema.default('keep'),
  /** Publish every deck the import created or changed (that has cards). */
  publish: z.boolean().optional(),
});

export const reorganizeErrorSchema = z.object({
  sheet: z.enum(['cards', 'structure']),
  rowNumber: int(),
  field: z.string().nullable(),
  message: z.string(),
});

export const reorganizeStructureChangeSchema = z.object({
  type: z.enum(['unit', 'lesson']),
  code: z.string(),
  titleAr: z.string(),
  /** Set when renamed. */
  previousTitleAr: z.string().nullable(),
  /** Lessons: the unit code after the import (null: directly under the subject). */
  parentCode: z.string().nullable(),
  previousParentCode: z.string().nullable(),
  changes: z.array(z.enum(['create', 'rename', 'move', 'reorder', 'hide', 'show'])),
});

export const reorganizePlaceSchema = z.object({
  unitCode: z.string().nullable(),
  unitTitleAr: z.string().nullable(),
  lessonCode: z.string().nullable(),
  lessonTitleAr: z.string().nullable(),
});

export const reorganizeDeckChangeSchema = z.object({
  /** The deck id, or `new:<n>` for a deck the import creates. */
  ref: z.string(),
  deckId: z.string().nullable(),
  titleAr: z.string(),
  previousTitleAr: z.string().nullable(),
  place: reorganizePlaceSchema,
  /** Set when the deck moves to another unit or lesson. */
  previousPlace: reorganizePlaceSchema.nullable(),
  status: z.enum(['draft', 'published', 'archived']),
  cardCount: int(),
  previousCardCount: int(),
  changes: z.array(z.enum(['create', 'rename', 'move', 'reorder', 'cards_in', 'cards_out'])),
});

export const reorganizeMoveSchema = z.object({
  fromDeckId: z.string(),
  fromTitleAr: z.string(),
  toRef: z.string(),
  toTitleAr: z.string(),
  count: int(),
});

export const reorganizeDeletedCardSchema = z.object({
  rowNumber: int(),
  cardId: z.string(),
  deckTitleAr: z.string(),
});

export const reorganizeEmptyDeckSchema = z.object({
  deckId: z.string(),
  titleAr: z.string(),
  action: reorganizeEmptyDecksSchema,
});

export const reorganizeResultSchema = z.object({
  dryRun: z.boolean(),
  /** The changes were saved (a real run without errors). */
  applied: z.boolean(),
  cardRows: int(),
  structureRows: int(),
  structure: z.array(reorganizeStructureChangeSchema),
  decks: z.array(reorganizeDeckChangeSchema),
  moves: z.array(reorganizeMoveSchema),
  deletedCards: z.array(reorganizeDeletedCardSchema),
  emptyDecks: z.array(reorganizeEmptyDeckSchema),
  /** Cards that stay where they are, in the same order. */
  unchangedCards: int(),
  errors: z.array(reorganizeErrorSchema),
  createdDeckIds: z.array(z.string()),
});

/** «نقل إلى مجموعة أخرى»: cards keep their ids and are appended to the target deck in this order. */
export const moveCardsBodySchema = z.object({
  cardIds: z.array(z.uuid()).min(1).max(REORGANIZE_MAX_ROWS),
  targetDeckId: z.uuid(),
});

export const movedCardsSchema = z.object({
  moved: int(),
  targetDeckId: z.string(),
  sourceDeckIds: z.array(z.string()),
});

export type ReorganizeResult = z.infer<typeof reorganizeResultSchema>;
export type ReorganizeError = z.infer<typeof reorganizeErrorSchema>;
export type ReorganizeStructureChange = z.infer<typeof reorganizeStructureChangeSchema>;
export type ReorganizeDeckChange = z.infer<typeof reorganizeDeckChangeSchema>;
export type ReorganizePlace = z.infer<typeof reorganizePlaceSchema>;

const named: [z.ZodType, string][] = [
  [reorganizeEmptyDecksSchema, 'ReorganizeEmptyDecks'],
  [reorganizeBodySchema, 'ReorganizeRequest'],
  [reorganizeErrorSchema, 'ReorganizeError'],
  [reorganizeStructureChangeSchema, 'ReorganizeStructureChange'],
  [reorganizePlaceSchema, 'ReorganizePlace'],
  [reorganizeDeckChangeSchema, 'ReorganizeDeckChange'],
  [reorganizeMoveSchema, 'ReorganizeMove'],
  [reorganizeDeletedCardSchema, 'ReorganizeDeletedCard'],
  [reorganizeEmptyDeckSchema, 'ReorganizeEmptyDeck'],
  [reorganizeResultSchema, 'ReorganizeResult'],
  [moveCardsBodySchema, 'MoveCardsRequest'],
  [movedCardsSchema, 'MovedCardsResult'],
];
for (const [schema, id] of named) z.globalRegistry.add(schema, { id });
