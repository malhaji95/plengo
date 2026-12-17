import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from '@/lib/api';
import {
  CARD,
  cardTextHtml,
  describeFace,
  errorLine,
  facePlan,
  fitCard,
  frameSlice,
  missingFiles,
  nineSlice,
  reframeHeight,
  whitenPaper,
  pool,
  type ImportFace,
  type ImportResult,
} from '@/lib/flashcard-import';

type Call = { method: string; path: string; init?: { body?: unknown; params?: unknown } };
const calls: Call[] = [];
const replies = new Map<string, unknown>();
const ok = (data: unknown) => ({ data: { success: true, data, error: null }, response: new Response(null) });

vi.mock('@/lib/api', async (importActual) => {
  const actual = await importActual<typeof ApiModule>();
  const handler = (method: string) => (path: string, init?: Call['init']) => {
    calls.push({ method, path, init });
    return Promise.resolve(replies.get(`${method} ${path}`) ?? ok(null));
  };
  return { ...actual, api: { GET: handler('GET'), POST: handler('POST'), PUT: handler('PUT') } };
});

const uploads: string[] = [];
const links: string[] = [];
vi.mock('@/components/image-upload', async () => {
  const { ApiError } = await vi.importActual<typeof ApiModule>('@/lib/api');
  return {
    uploadImage: (_kind: string, file: File) => {
      uploads.push(file.name);
      return Promise.resolve(`m-${file.name}`);
    },
    uploadFromUrl: (url: string) => {
      links.push(url);
      if (url.includes('broken'))
        return Promise.reject(new ApiError('IMAGE_URL_FAILED', 'تعذّر تحميل الصورة من الرابط', 422));
      return Promise.resolve(`m-url-${links.length}`);
    },
  };
});
const rendered: { text: string; image: string | null }[] = [];
vi.mock('@/lib/card-render', () => ({
  loadFrame: () => Promise.resolve({ src: 'data:image/png;base64,AA', width: 828 }),
  blobToDataUrl: () => Promise.resolve('data:image/png;base64,BB'),
  renderFace: (face: { text: string; image: string | null }) => {
    rendered.push(face);
    return Promise.resolve(new Blob(['png'], { type: 'image/png' }));
  },
}));
const saved: string[] = [];
vi.mock('@/lib/download', async (importActual) => ({
  ...(await importActual<object>()),
  saveFile: (_b: Blob, _r: Response, name: string) => saved.push(name),
}));

beforeEach(() => {
  calls.length = 0;
  replies.clear();
  uploads.length = 0;
  links.length = 0;
  rendered.length = 0;
  saved.length = 0;
  URL.createObjectURL = () => 'blob:preview';
  URL.revokeObjectURL = () => {};
});
afterEach(() => cleanup());

const face = (f: Partial<ImportFace>): ImportFace => ({
  text: null,
  image: null,
  imageSource: null,
  imageUrl: null,
  ...f,
});

describe('card text', () => {
  it('draws HTML formatting from the sheet (e.g. copied from Word) and removes anything else', () => {
    expect(cardTextHtml('قانون <b>نيوتن</b> الثاني')).toBe('قانون <strong>نيوتن</strong> الثاني');
    expect(cardTextHtml('<strong>أ</strong> <i>ب</i> <u>ج</u> <em>د</em>')).toBe(
      '<strong>أ</strong> <em>ب</em> <u>ج</u> <em>د</em>',
    );
    expect(cardTextHtml('m<sup>2</sup> و H<sub>2</sub>O')).toBe(
      '<bdi dir="ltr">m</bdi><sup><bdi dir="ltr">2</bdi></sup> و <bdi dir="ltr">H</bdi><sub><bdi dir="ltr">2</bdi></sub><bdi dir="ltr">O</bdi>',
    );
    expect(cardTextHtml('سطر<br>سطر<br/>سطر')).toBe('سطر\nسطر\nسطر');
    expect(cardTextHtml('<p>أولاً</p><p>ثانياً</p>')).toBe('أولاً\nثانياً');
    expect(cardTextHtml('<span style="color: red">أحمر</span> <font color="#0074b4">أزرق</font>')).toBe(
      '<span style="color:red">أحمر</span> <span style="color:#0074b4">أزرق</span>',
    );
    // Upper case, nesting closed in order, unclosed tags closed at the end, entities decoded.
    expect(cardTextHtml('<B>عريض <I>ومائل</B> نص')).toBe('<strong>عريض <em>ومائل</em></strong> نص');
    expect(cardTextHtml('<b>مفتوح')).toBe('<strong>مفتوح</strong>');
    expect(cardTextHtml('أ&nbsp;ب &amp; ج')).toBe('أ\u00a0ب &amp; ج');
    // Nothing that runs or loads: scripts and styles go with their content, attributes are dropped.
    expect(cardTextHtml('نص <script>alert(1)</script>آمن')).toBe('نص آمن');
    expect(cardTextHtml('<b onclick="x()">أ</b><img src=x onerror="y()">')).toBe('<strong>أ</strong>');
    expect(cardTextHtml('<span style="color:red;background:url(x)">أ</span>')).toBe(
      '<span style="color:red">أ</span>',
    );
    expect(cardTextHtml('<span style="color:expression(alert(1))">أ</span>')).toBe('<span>أ</span>');
    expect(cardTextHtml('<a href="javascript:x">رابط</a>')).toBe('رابط');
    expect(cardTextHtml('<p class=MsoNormal dir=RTL><b>نص</b><o:p></o:p></p>')).toBe('<strong>نص</strong>');
    // Not tags: comparisons in a formula stay text.
    expect(cardTextHtml('إذا a<b و c>d')).toBe(
      'إذا <bdi dir="ltr">a&lt;b</bdi> و <bdi dir="ltr">c&gt;d</bdi>',
    );
  });

  it('keeps line breaks, bolds **text** and isolates Latin runs', () => {
    expect(cardTextHtml('ما **القوة**؟\nسطر')).toBe('ما <strong>القوة</strong>؟\nسطر');
    expect(cardTextHtml('القانون F = m × a هنا')).toBe('القانون <bdi dir="ltr">F = m × a</bdi> هنا');
    expect(cardTextHtml('راسلنا على test@example.com')).toBe(
      'راسلنا على <bdi dir="ltr">test@example.com</bdi>',
    );
    // A bracket the run did not open stays outside, so it mirrors with the Arabic text.
    expect(cardTextHtml('التيار (Ampere) بوحدة A')).toBe(
      'التيار (<bdi dir="ltr">Ampere</bdi>) بوحدة <bdi dir="ltr">A</bdi>',
    );
    expect(cardTextHtml('الدالة f(x) هنا')).toBe('الدالة <bdi dir="ltr">f(x)</bdi> هنا');
  });

  it('picks the largest size that fits, then grows the card in steps', () => {
    const area = CARD.height - CARD.top - CARD.bottom;
    expect(fitCard(() => 100)).toEqual({ fontSize: 56, height: CARD.height });
    expect(fitCard((size) => (size > 40 ? area + 1 : area))).toEqual({ fontSize: 40, height: CARD.height });
    expect(fitCard(() => area + 1)).toEqual({ fontSize: 34, height: CARD.height + 200 });
    expect(fitCard(() => area + 450)).toEqual({ fontSize: 34, height: CARD.height + 600 });
    // The image above the text counts against the area.
    expect(fitCard(() => area - 100, 200).fontSize).toBe(34);
  });

  it('slices frames in their own pixels', () => {
    expect(frameSlice(1080)).toEqual({ top: 120, side: 118, bottom: 104 });
    expect(frameSlice(828)).toEqual({ top: 92, side: 90, bottom: 80 });
  });
});

describe('face options', () => {
  it('plans every combination of text and image', () => {
    expect(facePlan(face({ text: 'نص' }))).toEqual({ kind: 'render', text: 'نص', image: null });
    expect(facePlan(face({ image: 'a.png', imageSource: 'file' }))).toEqual({ kind: 'file', name: 'a.png' });
    expect(facePlan(face({ image: 'https://x/y', imageSource: 'url', imageUrl: 'https://x/y' }))).toEqual({
      kind: 'url',
      url: 'https://x/y',
    });
    expect(facePlan(face({ text: 'نص', image: 'a.png', imageSource: 'file' }))).toEqual({
      kind: 'render',
      text: 'نص',
      image: { kind: 'file', name: 'a.png' },
    });
    expect(
      facePlan(
        face({ text: 'نص', image: 'https://drive/x', imageSource: 'url', imageUrl: 'https://direct/x' }),
      ),
    ).toEqual({ kind: 'render', text: 'نص', image: { kind: 'url', url: 'https://direct/x' } });
    expect(() => facePlan(face({}))).toThrow();
    expect(describeFace(null)).toBe('بلا وجه خلفي');
    expect(describeFace(face({ text: 'x', image: 'a.png', imageSource: 'file' }))).toBe('نص + صورة (ملف)');
    expect(describeFace(face({ image: 'https://x', imageSource: 'url' }))).toBe('صورة (رابط)');
  });

  it('lists picked files the sheet names but are missing (case-insensitive)', () => {
    const result = { requiredImages: ['A.png', 'b.jpg'] } as ImportResult;
    expect(missingFiles(result, new Map([['a.PNG', new File([], 'a.PNG')]]))).toEqual(['b.jpg']);
  });

  it('runs at most four at a time and keeps order', async () => {
    let running = 0;
    let peak = 0;
    const out = await pool([1, 2, 3, 4, 5, 6, 7, 8, 9], 4, async (n) => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18]);
    expect(peak).toBe(4);
  });

  it('writes row errors in Arabic with the column name', () => {
    expect(errorLine({ rowNumber: 4, field: 'front_image', message: 'رابط الصورة غير صالح' })).toBe(
      'الصف 4 · صورة الوجه الأمامي: رابط الصورة غير صالح',
    );
    expect(errorLine({ rowNumber: 2, field: null, message: 'صف غير موجود' })).toBe('الصف 2: صف غير موجود');
  });
});

const result = (over: Partial<ImportResult> = {}): ImportResult => ({
  dryRun: true,
  totalRows: 3,
  decks: [
    {
      ref: 'deck',
      titleAr: 'المجموعة',
      subjectCode: null,
      unitCode: null,
      lessonCode: null,
      teacherTrackCode: null,
      existingDeckId: 'd1',
      rowCount: 3,
    },
  ],
  rows: [
    {
      rowNumber: 2,
      deckRef: 'deck',
      position: 1,
      alreadyImported: false,
      front: face({ text: 'سؤال' }),
      back: face({ text: 'جواب' }),
    },
    {
      rowNumber: 3,
      deckRef: 'deck',
      position: 2,
      alreadyImported: false,
      front: face({ image: 'a.png', imageSource: 'file' }),
      back: null,
    },
    {
      rowNumber: 4,
      deckRef: 'deck',
      position: 3,
      alreadyImported: false,
      front: face({
        text: 'نص',
        image: 'https://ok.example/y',
        imageSource: 'url',
        imageUrl: 'https://ok.example/y',
      }),
      back: face({
        image: 'https://broken.example/x',
        imageSource: 'url',
        imageUrl: 'https://broken.example/x',
      }),
    },
  ],
  requiredImages: ['a.png'],
  errors: [],
  createdDeckIds: [],
  createdCardIds: [],
  skippedRows: [],
  ...over,
});

async function openImport(deckId?: string) {
  const { ExcelImport } = await import('@/components/flashcards/excel-import');
  render(<ExcelImport {...(deckId ? { deckId } : {})} onDone={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'استيراد البطاقات من Excel' }));
}

describe('Excel import panel', () => {
  it('downloads the templates', async () => {
    replies.set('GET /api/v1/admin/flashcards/import/template', {
      data: new Blob(['x']),
      response: new Response(null, { status: 200 }),
    });
    await openImport();
    fireEvent.click(screen.getByRole('button', { name: 'قالب Excel' }));
    fireEvent.click(screen.getByRole('button', { name: 'قالب CSV' }));
    await waitFor(() => expect(saved).toEqual(['flashcards-template.xlsx', 'flashcards-template.csv']));
    expect(calls.map((c) => c.init?.params)).toEqual([
      { query: { format: 'xlsx' } },
      { query: { format: 'csv' } },
    ]);
  });

  it('shows dry-run row errors in Arabic and keeps import disabled', async () => {
    replies.set(
      'POST /api/v1/admin/flashcards/import',
      ok(
        result({
          errors: [{ rowNumber: 5, field: 'front_text', message: 'الوجه الأمامي مطلوب: نص أو صورة' }],
        }),
      ),
    );
    await openImport();
    const sheet = new File(['front_text\nx'], 'cards.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByLabelText('ملف الجدول (xlsx أو csv)'), { target: { files: [sheet] } });
    fireEvent.click(screen.getByRole('button', { name: 'تحقق ومعاينة' }));
    expect(
      await screen.findByText('الصف 5 · نص الوجه الأمامي: الوجه الأمامي مطلوب: نص أو صورة'),
    ).toBeTruthy();
    expect(screen.getByText(/صور غير مرفوعة/)).toBeTruthy();
    const body = calls.find((c) => c.path === '/api/v1/admin/flashcards/import')!.init!.body as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({ format: 'csv', fileName: 'cards.csv', dryRun: true });
    expect(body.deckId).toBeUndefined();
    expect((screen.getByRole('button', { name: /^استيراد \d+ بطاقة$/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('previews, renders text faces, uploads files and links, and lists failed rows', async () => {
    replies.set('POST /api/v1/admin/flashcards/import', ok(result()));
    replies.set(
      'POST /api/v1/admin/uploads/fetch-url',
      ok({ contentType: 'image/png', contentBase64: 'QUJD', size: 3 }),
    );
    await openImport('d1');
    fireEvent.change(screen.getByLabelText('ملف الجدول (xlsx أو csv)'), {
      target: { files: [new File(['x'], 'cards.xlsx')] },
    });
    fireEvent.change(screen.getByLabelText('الصور (عدة ملفات أو ZIP)'), {
      target: { files: [new File(['img'], 'a.png', { type: 'image/png' })] },
    });
    await screen.findByText('1 صورة محددة');
    fireEvent.change(screen.getByLabelText('إطار البطاقات النصية'), { target: { value: 'physics' } });
    fireEvent.click(screen.getByRole('button', { name: 'تحقق ومعاينة' }));
    await screen.findByText('معاينة أول البطاقات');
    expect(screen.getAllByRole('button', { name: /^عرض الوجه/ }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole('button', { name: 'عرض' })[0]!);
    expect(screen.getByRole('dialog', { name: 'عرض البطاقة' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'إغلاق العرض' }));

    replies.set(
      'POST /api/v1/admin/flashcards/import',
      ok(result({ dryRun: false, createdCardIds: ['c1', 'c2'] })),
    );
    rendered.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'استيراد 3 بطاقة' }));
    expect(await screen.findByText(/تم إنشاء 2 بطاقة · 1 صف لم يُستورد/)).toBeTruthy();
    // Text faces rendered (the linked image fetched through the API and composed above the text).
    expect([...rendered].sort((a, b) => a.text.localeCompare(b.text))).toEqual([
      { text: 'جواب', image: null },
      { text: 'سؤال', image: null },
      { text: 'نص', image: 'data:image/png;base64,QUJD' },
    ]);
    expect(uploads.sort()).toEqual(['a.png', 'row-2-back.png', 'row-2-front.png', 'row-4-front.png']);
    expect(links).toEqual(['https://broken.example/x']);
    const real = calls.filter((c) => c.path === '/api/v1/admin/flashcards/import').at(-1)!.init!.body as {
      deckId: string;
      dryRun: boolean;
      cards: unknown[];
    };
    expect(real).toMatchObject({ deckId: 'd1', dryRun: false });
    expect(real.cards).toEqual([
      { rowNumber: 2, frontMediaId: 'm-row-2-front.png', backMediaId: 'm-row-2-back.png' },
      { rowNumber: 3, frontMediaId: 'm-a.png', backMediaId: null },
    ]);
    expect(screen.getByText('تعذّر تحميل الصورة من الرابط')).toBeTruthy();
    // Only the failed row is left to retry.
    expect(screen.getByRole('button', { name: 'إعادة المحاولة (1)' })).toBeTruthy();
  });
});

describe('deck frame change', () => {
  it('only redraws faces with the card layout', () => {
    expect(reframeHeight(1080, 1527)).toBe(1527);
    expect(reframeHeight(1080, 2600)).toBe(2600);
    expect(reframeHeight(1080, 300)).toBeNull();
    // A hand-made card at another size with the card's proportions is scaled to 1080 wide.
    expect(reframeHeight(2160, 3054)).toBe(1527);
    expect(reframeHeight(828, 1170)).toBe(1526);
    // Pictures of other shapes keep their own layout.
    expect(reframeHeight(1600, 1200)).toBeNull();
    expect(reframeHeight(1200, 1527)).toBeNull();
  });

  it('turns the old frame centre pure white and keeps the ink', () => {
    const px = new Uint8ClampedArray([253, 254, 253, 255, 27, 27, 31, 255, 250, 120, 120, 255]);
    whitenPaper(px);
    expect(Array.from(px)).toEqual([255, 255, 255, 255, 27, 27, 31, 255, 250, 120, 120, 255]);
  });

  it('cuts the frame into nine pieces that cover the whole card', () => {
    const pieces = nineSlice(828, 1170, 2000);
    expect(pieces).toHaveLength(9);
    // Corners keep their scale; the frame's 828 px width maps onto 1080.
    expect(pieces[0]).toEqual({ from: [0, 0, 90, 92], to: [0, 0, 118, 120] });
    expect(pieces[8]!.to).toEqual([962, 1896, 118, 104]);
    // The centre stretches to the inside of the card.
    expect(pieces[4]!.to).toEqual([118, 120, 844, 1776]);
    const area = pieces.reduce((sum, p) => sum + p.to[2] * p.to[3], 0);
    expect(area).toBe(1080 * 2000);
  });
});
