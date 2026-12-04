import type { components } from '@/lib/api-schema';

/*
 * Flashcards from Excel: the parts of the import that do not need a browser to test. The sheet is
 * parsed and validated by the API (dry run); here are the face plans, the text markup, the fitting
 * rule of rendered cards and the frames.
 */

export type ImportResult = components['schemas']['FlashcardImportResult'];
export type ImportRow = components['schemas']['FlashcardImportRow'];
export type ImportFace = components['schemas']['FlashcardImportFace'];

export const IMPORT_MAX_ROWS = 500;
export const CONCURRENCY = 4;

/** The card the owner's frames were drawn for, and the text area inside them. */
export const CARD = { width: 1080, height: 1527, top: 120, side: 118, bottom: 104 } as const;
export const FONT_MAX = 56;
export const FONT_MIN = 34;
/** A card whose text does not fit at the smallest size grows by this much at a time. */
export const GROW_STEP = 200;
/** Image above text: at most this share of the text area, and the gap below it. */
export const IMAGE_SHARE = 0.45;
export const IMAGE_GAP = 40;

export type FrameKey = 'none' | 'physics' | 'medical' | 'custom';
export const FRAMES: { key: FrameKey; label: string; src: string | null }[] = [
  { key: 'none', label: 'بدون إطار', src: null },
  { key: 'physics', label: 'إطار الفيزياء', src: '/frames/physics.png' },
  { key: 'medical', label: 'إطار طبي', src: '/frames/medical.png' },
  { key: 'custom', label: 'رفع إطار', src: null },
];

/** What has to happen to turn one face into a card image. */
export type FacePlan =
  | { kind: 'file'; name: string }
  | { kind: 'url'; url: string }
  | {
      kind: 'render';
      text: string;
      image: { kind: 'file'; name: string } | { kind: 'url'; url: string } | null;
    };

export function facePlan(face: ImportFace): FacePlan {
  const image =
    face.imageSource === 'file' && face.image
      ? ({ kind: 'file', name: face.image } as const)
      : face.imageSource === 'url' && face.imageUrl
        ? ({ kind: 'url', url: face.imageUrl } as const)
        : null;
  if (!face.text) {
    if (!image) throw new Error('empty face');
    return image;
  }
  return { kind: 'render', text: face.text, image };
}

/** A short Arabic description of a face for the preview table. */
export function describeFace(face: ImportFace | null): string {
  if (!face) return 'بلا وجه خلفي';
  const parts = [face.text ? 'نص' : null, face.imageSource === 'file' ? 'صورة (ملف)' : null];
  if (face.imageSource === 'url') parts.push('صورة (رابط)');
  return parts.filter(Boolean).join(' + ');
}

/** File names the rows need that are not among the picked files (names compare case-insensitively). */
export function missingFiles(result: ImportResult, files: Map<string, File>): string[] {
  const have = new Set([...files.keys()].map((n) => n.toLowerCase()));
  return result.requiredImages.filter((n) => !have.has(n.toLowerCase()));
}

export function findFile(files: Map<string, File>, name: string): File | undefined {
  return files.get(name) ?? [...files.values()].find((f) => f.name.toLowerCase() === name.toLowerCase());
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Latin runs (words, formulas, emails, URLs, numbers) inside Arabic text, so each can be isolated
 * left-to-right: starts and ends on a letter or digit, may contain spaces and ASCII punctuation.
 */
const LATIN_RUN = /[A-Za-z0-9][A-Za-z0-9 .,:;@_%+\-–/\\=×·^()[\]'’"!?#&*<>|~]*[A-Za-z0-9)\]%]|[A-Za-z0-9]/g;

const LRI = '\u2066';
const PDI = '\u2069';

function isolate(text: string): string {
  return text.replace(LATIN_RUN, (run) => {
    // A closing bracket belongs to the run only when the run opened it: «(Ampere)» isolates «Ampere».
    let tail = '';
    while (/[)\]]$/.test(run) && (run.match(/[([]/g)?.length ?? 0) < (run.match(/[)\]]/g)?.length ?? 0)) {
      tail = run.slice(-1) + tail;
      run = run.slice(0, -1);
    }
    return `${LRI}${run}${PDI}${tail}`;
  });
}

/**
 * Card text as HTML: escaped, `**bold**` as <strong>, Latin runs wrapped in LTR isolates, line
 * breaks kept (the element uses `white-space: pre-wrap`).
 */
export function cardTextHtml(text: string): string {
  const parts = text.replace(/\r\n?/g, '\n').split(/\*\*([\s\S]+?)\*\*/g);
  return parts
    .map((part, i) => {
      const html = escapeHtml(isolate(part)).replace(
        new RegExp(`${LRI}([\\s\\S]*?)${PDI}`, 'g'),
        '<bdi dir="ltr">$1</bdi>',
      );
      return i % 2 ? `<strong>${html}</strong>` : html;
    })
    .join('');
}

/**
 * The largest font size between FONT_MAX and FONT_MIN (steps of 2) at which the text fits; when it
 * does not fit even at FONT_MIN, the card grows in GROW_STEP steps until it does. `measure` returns
 * the text height at a size; `reserved` is the height above the text (image and gap).
 */
export function fitCard(
  measure: (fontSize: number) => number,
  reserved = 0,
): { fontSize: number; height: number } {
  const area = CARD.height - CARD.top - CARD.bottom;
  for (let size = FONT_MAX; size >= FONT_MIN; size -= 2) {
    if (measure(size) + reserved <= area) return { fontSize: size, height: CARD.height };
  }
  const needed = measure(FONT_MIN) + reserved;
  const extra = Math.ceil((needed - area) / GROW_STEP) * GROW_STEP;
  return { fontSize: FONT_MIN, height: CARD.height + extra };
}

/**
 * The 9-slice of a frame image: the slice in the image's own pixels for the text-area insets of a
 * 1080-wide card, so the corners keep their art when the card grows taller.
 */
export function frameSlice(naturalWidth: number) {
  const scale = naturalWidth / CARD.width;
  return {
    top: Math.round(CARD.top * scale),
    side: Math.round(CARD.side * scale),
    bottom: Math.round(CARD.bottom * scale),
  };
}

/** Runs `fn` over the items with at most `limit` running at once; results in input order. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>) {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Field names of the sheet in Arabic, for the error list. */
export const FIELD_LABELS: Record<string, string> = {
  deck_ref: 'المرجع',
  education_level_code: 'المرحلة',
  subject_code: 'المادة',
  unit_code: 'الوحدة',
  lesson_code: 'الدرس',
  teacher_track_code: 'المسار',
  deck_title: 'عنوان المجموعة',
  order: 'الترتيب',
  front_text: 'نص الوجه الأمامي',
  front_image: 'صورة الوجه الأمامي',
  back_text: 'نص الوجه الخلفي',
  back_image: 'صورة الوجه الخلفي',
};

/** «الصف 4 · صورة الوجه الأمامي: رابط الصورة يجب…» */
export function errorLine(e: { rowNumber: number; field?: string | null; message: string }) {
  const field = e.field ? ` · ${FIELD_LABELS[e.field] ?? e.field}` : '';
  return `الصف ${e.rowNumber}${field}: ${e.message}`;
}
