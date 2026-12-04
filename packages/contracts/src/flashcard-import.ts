import { z } from 'zod';
import { IMPORT_MAX_BYTES, importErrorSchema, importFormatSchema } from './admin-tools.js';
import { mediaKindSchema } from './uploads.js';

/*
 * Flashcards from Excel/CSV: one row per card. A face is text, an image, or both (image above the
 * text). An image cell is the name of a file picked alongside the sheet (several files or a ZIP) or
 * a direct https URL that the API downloads. The admin renders text faces to PNG in the browser,
 * uploads them through the usual media flow, then sends the media ids back with the real run.
 */

const int = () => z.number().int();

export const FLASHCARD_IMPORT_COLUMNS = [
  'deck_ref',
  'education_level_code',
  'subject_code',
  'unit_code',
  'lesson_code',
  'teacher_track_code',
  'deck_title',
  'order',
  'front_text',
  'front_image',
  'back_text',
  'back_image',
] as const;

export const FLASHCARD_IMPORT_MAX_ROWS = 500;
/** Characters of text on one face. */
export const CARD_FACE_TEXT_MAX = 2000;
/** Image download limit for URLs (same as uploads). */
export const IMAGE_URL_MAX_BYTES = 10 * 1024 * 1024;

export const flashcardImportCardSchema = z.object({
  rowNumber: int().min(2),
  frontMediaId: z.uuid(),
  backMediaId: z.uuid().nullable(),
});

export const flashcardImportBodySchema = z.object({
  format: importFormatSchema,
  fileName: z.string().trim().min(1).max(200),
  contentBase64: z
    .string()
    .min(1)
    .max(Math.ceil((IMPORT_MAX_BYTES * 4) / 3) + 4),
  /** From a deck page: every row goes into this deck; placement, deck_ref and deck_title are ignored. */
  deckId: z.uuid().optional(),
  /** Validate and preview only; nothing is created. */
  dryRun: z.boolean(),
  /** Publish every deck the import touched (decks otherwise keep their status; new ones are drafts). */
  publish: z.boolean().optional(),
  /**
   * The real run: the faces the admin prepared, by sheet row. Rows left out are not created (they
   * failed to render or upload and can be retried); rows already imported are skipped.
   */
  cards: z.array(flashcardImportCardSchema).max(FLASHCARD_IMPORT_MAX_ROWS).optional(),
});

export const flashcardImportFaceSchema = z.object({
  /** Text as in the sheet (line breaks kept; `**bold**` allowed), or null. */
  text: z.string().nullable(),
  /** The image cell as written, or null. */
  image: z.string().nullable(),
  /** `file`: a picked file by that name; `url`: downloaded by the API from `imageUrl`. */
  imageSource: z.enum(['file', 'url']).nullable(),
  /** The URL to download (share links of Google Drive and Dropbox turned into direct links). */
  imageUrl: z.string().nullable(),
});

export const flashcardImportRowSchema = z.object({
  rowNumber: int(),
  /** The deck group (deck_ref, or `deck` on a deck page). */
  deckRef: z.string(),
  /** Position in its deck after sorting by `order` (1-based). */
  position: int(),
  front: flashcardImportFaceSchema,
  /** Null for a single-face card. */
  back: flashcardImportFaceSchema.nullable(),
  /** Same content was imported into the same deck before: skipped (not duplicated). */
  alreadyImported: z.boolean(),
});

export const flashcardImportDeckSchema = z.object({
  ref: z.string(),
  titleAr: z.string(),
  subjectCode: z.string().nullable(),
  unitCode: z.string().nullable(),
  lessonCode: z.string().nullable(),
  teacherTrackCode: z.string().nullable(),
  /** The existing deck the rows extend (same placement and title, or the deck page's deck). */
  existingDeckId: z.string().nullable(),
  rowCount: int(),
});

export const flashcardImportResultSchema = z.object({
  dryRun: z.boolean(),
  totalRows: int(),
  decks: z.array(flashcardImportDeckSchema),
  /** Every valid row in deck order (rows with errors are left out). */
  rows: z.array(flashcardImportRowSchema),
  /** File names the image cells reference. */
  requiredImages: z.array(z.string()),
  errors: z.array(importErrorSchema),
  createdDeckIds: z.array(z.string()),
  createdCardIds: z.array(z.string()),
  /** Rows skipped because they were imported before. */
  skippedRows: z.array(int()),
});

export const flashcardImportTemplateQuerySchema = z.object({ format: importFormatSchema });

// ---- images from links ----

export const imageFromUrlBodySchema = z.object({
  url: z.string().trim().min(1).max(2000),
  kind: mediaKindSchema.default('flashcard'),
});

export const imageFetchBodySchema = z.object({ url: z.string().trim().min(1).max(2000) });

/** The downloaded image itself, for composing a face in the browser (nothing is stored). */
export const fetchedImageSchema = z.object({
  contentType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  contentBase64: z.string(),
  size: int(),
});

export type FlashcardImportResult = z.infer<typeof flashcardImportResultSchema>;
export type FlashcardImportRow = z.infer<typeof flashcardImportRowSchema>;
export type FlashcardImportFace = z.infer<typeof flashcardImportFaceSchema>;

const named: [z.ZodType, string][] = [
  [flashcardImportCardSchema, 'FlashcardImportCard'],
  [flashcardImportBodySchema, 'FlashcardImportRequest'],
  [flashcardImportFaceSchema, 'FlashcardImportFace'],
  [flashcardImportRowSchema, 'FlashcardImportRow'],
  [flashcardImportDeckSchema, 'FlashcardImportDeck'],
  [flashcardImportResultSchema, 'FlashcardImportResult'],
  [imageFromUrlBodySchema, 'ImageFromUrlRequest'],
  [imageFetchBodySchema, 'ImageFetchRequest'],
  [fetchedImageSchema, 'FetchedImage'],
];
for (const [schema, id] of named) z.globalRegistry.add(schema, { id });
