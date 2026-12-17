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

/** Entities Word and Excel exports use, decoded before the text is escaped again. */
const ENTITIES: Record<string, string> = { nbsp: '\u00a0', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name: string) => {
    if (name[0] === '#') {
      const code =
        name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    }
    return ENTITIES[name.toLowerCase()] ?? all;
  });

/** Formatting tags a sheet may carry (e.g. copied from Word), each mapped to the tag drawn. */
const INLINE_TAGS: Record<string, string> = {
  b: 'strong',
  strong: 'strong',
  i: 'em',
  em: 'em',
  u: 'u',
  ins: 'u',
  s: 's',
  strike: 's',
  del: 's',
  sup: 'sup',
  sub: 'sub',
  mark: 'mark',
  small: 'small',
  big: 'big',
};
/** Tags that end a line: their text is kept and a line break stands for the tag. */
const BLOCK_TAGS = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr']);
/** Tags dropped together with everything inside them. */
const DROPPED_TAGS = new Set([
  'script',
  'style',
  'head',
  'title',
  'iframe',
  'object',
  'svg',
  'math',
  'template',
]);
/** Other HTML tags (Word/Office export, tables, links): removed, their text kept. */
const STRIPPED_TAGS = new Set([
  'html',
  'body',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'td',
  'th',
  'caption',
  'col',
  'colgroup',
  'ul',
  'ol',
  'dl',
  'dt',
  'dd',
  'a',
  'img',
  'hr',
  'center',
  'blockquote',
  'section',
  'article',
  'header',
  'footer',
  'label',
  'code',
  'pre',
  'abbr',
  'cite',
  'q',
  'meta',
  'link',
]);
const TAG =
  /<(\/?)([a-z][a-z0-9]*(?::[a-z][a-z0-9]*)?)((?:\s+[a-z_:][-a-z0-9_:.]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*\s*\/?)>/gi;
/** A CSS colour: a hex value, rgb()/hsl(), or a named colour. Anything else is ignored. */
const SAFE_COLOR = /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([\d\s.,%]+\)|[a-z]{3,20})$/i;

function colorOf(attrs: string): string | null {
  const attr = (name: string) =>
    new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
  const font = attr('color');
  const style = attr('style');
  const fromStyle = style
    ? /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(style[2] ?? style[3] ?? style[4] ?? '')
    : null;
  const color = (fromStyle?.[1] ?? font?.[2] ?? font?.[3] ?? font?.[4] ?? '').trim();
  return color && SAFE_COLOR.test(color) ? color : null;
}

/** Plain text as card HTML: escaped, with Latin runs isolated left-to-right. */
function textHtml(text: string): string {
  return escapeHtml(isolate(decodeEntities(text))).replace(
    new RegExp(`${LRI}([\\s\\S]*?)${PDI}`, 'g'),
    '<bdi dir="ltr">$1</bdi>',
  );
}

/**
 * Card text as HTML. Formatting written in the cell is drawn: `**bold**`, and HTML formatting tags
 * such as `<b>`, `<i>`, `<u>`, `<sup>`, `<sub>`, `<br>` and a colour (`<span style="color:…">` or
 * `<font color="…">`), e.g. text copied from Word. Paragraph tags become line breaks; any other tag
 * is removed but its text kept; script/style blocks are removed entirely, and no attribute other
 * than a checked colour reaches the page. Latin runs are wrapped in LTR isolates and line breaks are
 * kept (the element uses `white-space: pre-wrap`).
 */
export function cardTextHtml(text: string): string {
  const source = text.replace(/\r\n?/g, '\n').replace(/\*\*([\s\S]+?)\*\*/g, '<b>$1</b>');
  const out: string[] = [];
  const open: string[] = [];
  let dropping: string | null = null;
  let last = 0;
  for (const m of source.matchAll(TAG)) {
    const [whole, slash, rawName, attrs = ''] = m;
    const name = rawName!.toLowerCase();
    const closing = slash === '/';
    // Not an HTML tag (e.g. «a<b و c>d» in a formula): left as text.
    const known =
      name in INLINE_TAGS ||
      BLOCK_TAGS.has(name) ||
      DROPPED_TAGS.has(name) ||
      STRIPPED_TAGS.has(name) ||
      name === 'br' ||
      name === 'span' ||
      name === 'font' ||
      name.includes(':'); // Office tags such as <o:p>
    if (!known) continue;
    if (dropping === null) out.push(textHtml(source.slice(last, m.index)));
    last = m.index + whole.length;
    if (dropping !== null) {
      if (closing && name === dropping) dropping = null;
      continue;
    }
    if (DROPPED_TAGS.has(name)) {
      if (!closing && !/\/\s*$/.test(attrs)) dropping = name;
      continue;
    }
    if (name === 'br') {
      out.push('\n');
      continue;
    }
    if (BLOCK_TAGS.has(name)) {
      // A line break between blocks, not before the first one or after the last.
      if (closing && last < source.length) out.push('\n');
      continue;
    }
    const tag = INLINE_TAGS[name] ?? ((name === 'span' || name === 'font') && !closing ? 'span' : null);
    const closeTag = INLINE_TAGS[name] ?? (name === 'span' || name === 'font' ? 'span' : null);
    if (!closing) {
      if (!tag) continue;
      if (tag === 'span') {
        const color = colorOf(attrs);
        out.push(color ? `<span style="color:${color}">` : '<span>');
      } else {
        out.push(`<${tag}>`);
      }
      open.push(tag);
    } else if (closeTag) {
      const at = open.lastIndexOf(closeTag);
      if (at === -1) continue; // a closing tag that was never opened
      // Close what was opened inside it, then the tag itself.
      while (open.length > at) out.push(`</${open.pop()}>`);
    }
  }
  if (dropping === null) out.push(textHtml(source.slice(last)));
  while (open.length) out.push(`</${open.pop()}>`);
  return out.join('').replace(/^\n+|\n+$/g, '');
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

/**
 * The height a stored face has once drawn 1080 wide, or null when it does not have the card layout:
 * the importer's faces are 1080 wide (taller ones grow), and a hand-made card at another size keeps
 * the 1080×1527 proportions.
 */
export function reframeHeight(width: number, height: number): number | null {
  if (width === CARD.width) return height >= CARD.top + CARD.bottom + 200 ? height : null;
  const ratio = height / width;
  const card = CARD.height / CARD.width;
  return Math.abs(ratio - card) <= card * 0.02 ? Math.round(ratio * CARD.width) : null;
}

/** Channel value from which a pixel counts as the card's paper (frame centres are 253–255). */
export const PAPER = 240;

/** Turns near-white RGBA pixels pure white in place; text, pictures and anti-aliasing stay. */
export function whitenPaper(data: Uint8ClampedArray) {
  for (let i = 0; i < data.length; i += 4) {
    if (data[i]! >= PAPER && data[i + 1]! >= PAPER && data[i + 2]! >= PAPER) {
      data[i] = data[i + 1] = data[i + 2] = 255;
    }
  }
}

type Rect = [x: number, y: number, w: number, h: number];

/**
 * The nine pieces of a frame image drawn around a card of `cardHeight` (CSS border-image with
 * `stretch` and `fill`): each source rectangle in frame pixels with its destination on the card.
 */
export function nineSlice(frameWidth: number, frameHeight: number, cardHeight: number) {
  const s = frameSlice(frameWidth);
  const sx = [0, s.side, frameWidth - s.side, frameWidth];
  const sy = [0, s.top, frameHeight - s.bottom, frameHeight];
  const dx = [0, CARD.side, CARD.width - CARD.side, CARD.width];
  const dy = [0, CARD.top, cardHeight - CARD.bottom, cardHeight];
  const pieces: { from: Rect; to: Rect }[] = [];
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      pieces.push({
        from: [sx[c]!, sy[r]!, sx[c + 1]! - sx[c]!, sy[r + 1]! - sy[r]!],
        to: [dx[c]!, dy[r]!, dx[c + 1]! - dx[c]!, dy[r + 1]! - dy[r]!],
      });
  return pieces;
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
