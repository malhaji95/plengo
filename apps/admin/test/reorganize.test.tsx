import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from '@/lib/api';
import { MoveCardsDialog } from '@/components/flashcards/move-cards';
import { ReorganizePanel } from '@/components/flashcards/reorganize-panel';
import {
  deckLines,
  errorLine,
  hasChanges,
  moveLine,
  placeText,
  structureLines,
  summaryLine,
  type DeckChange,
  type ReorganizeResult,
} from '@/lib/reorganize';

type Call = { method: string; path: string; init?: { body?: Record<string, unknown>; params?: unknown } };
const calls: Call[] = [];
const replies = new Map<string, unknown[]>();
const ok = (data: unknown) => ({ data: { success: true, data, error: null }, response: new Response(null) });

vi.mock('@/lib/api', async (importActual) => {
  const actual = await importActual<typeof ApiModule>();
  const handler = (method: string) => (path: string, init?: Call['init']) => {
    calls.push({ method, path, init });
    const queue = replies.get(`${method} ${path}`);
    return Promise.resolve(queue?.length ? (queue.length > 1 ? queue.shift() : queue[0]) : ok([]));
  };
  return { ...actual, api: { GET: handler('GET'), POST: handler('POST') } };
});
const saved: string[] = [];
vi.mock('@/lib/download', async (importActual) => ({
  ...(await importActual<object>()),
  saveFile: (_b: Blob, _r: Response, name: string) => saved.push(name),
}));

beforeEach(() => {
  calls.length = 0;
  replies.clear();
  saved.length = 0;
});
afterEach(() => cleanup());

const place = (unitCode: string | null, lessonCode: string | null, titles = true) => ({
  unitCode,
  unitTitleAr: titles && unitCode ? `Unit ${unitCode.slice(-1)}` : null,
  lessonCode,
  lessonTitleAr: titles && lessonCode ? lessonCode[0]!.toUpperCase() + lessonCode.slice(1) : null,
});

const empty: ReorganizeResult = {
  dryRun: true,
  applied: false,
  cardRows: 6,
  structureRows: 5,
  structure: [],
  decks: [],
  moves: [],
  deletedCards: [],
  emptyDecks: [],
  unchangedCards: 6,
  errors: [],
  createdDeckIds: [],
};

const newDeck: DeckChange = {
  ref: 'new:1',
  deckId: null,
  titleAr: 'نصوص',
  previousTitleAr: null,
  place: place('unit-3', 'reading'),
  previousPlace: null,
  status: 'published',
  cardCount: 2,
  previousCardCount: 0,
  changes: ['create', 'cards_in'],
};

const diff: ReorganizeResult = {
  ...empty,
  unchangedCards: 3,
  structure: [
    {
      type: 'lesson',
      code: 'vocabulary',
      titleAr: 'Words',
      previousTitleAr: 'Vocabulary',
      parentCode: 'unit-1',
      previousParentCode: 'unit-1',
      changes: ['rename'],
    },
    {
      type: 'lesson',
      code: 'reading',
      titleAr: 'Reading',
      previousTitleAr: null,
      parentCode: 'unit-3',
      previousParentCode: null,
      changes: ['create'],
    },
  ],
  decks: [
    newDeck,
    {
      ...newDeck,
      ref: 'd1',
      deckId: 'd1',
      titleAr: 'الكلمات والمعاني',
      previousTitleAr: 'كلمات',
      place: place('unit-1', 'vocabulary'),
      previousPlace: place('unit-1', 'grammar'),
      cardCount: 2,
      previousCardCount: 4,
      changes: ['rename', 'move', 'cards_out'],
    },
  ],
  moves: [{ fromDeckId: 'd1', fromTitleAr: 'الكلمات والمعاني', toRef: 'new:1', toTitleAr: 'نصوص', count: 2 }],
  deletedCards: [{ rowNumber: 7, cardId: 'c9', deckTitleAr: 'شرح القواعد' }],
  emptyDecks: [{ deckId: 'd2', titleAr: 'شرح القواعد', action: 'keep' }],
};

describe('reorganize lib', () => {
  it('describes structure, deck and card changes in Arabic', () => {
    expect(structureLines(diff.structure[0]!)).toEqual([
      'إعادة تسمية الدرس vocabulary: «Vocabulary» ← «Words»',
    ]);
    expect(structureLines(diff.structure[1]!)).toEqual(['درس جديد: «Reading» (reading) في الوحدة unit-3']);
    expect(
      structureLines({ ...diff.structure[0]!, changes: ['move', 'hide'], previousParentCode: null }),
    ).toEqual(['نقل الدرس «Words» من المادة مباشرة إلى الوحدة unit-1', 'إخفاء الدرس «Words» عن الطلاب']);
    expect(deckLines(newDeck)).toEqual(['مجموعة جديدة «نصوص» في Unit 3 › Reading · 2 بطاقة · منشورة']);
    expect(deckLines(diff.decks[1]!)).toEqual([
      'إعادة تسمية المجموعة «كلمات» ← «الكلمات والمعاني»',
      'نقل المجموعة «الكلمات والمعاني» من Unit 1 › Grammar إلى Unit 1 › Vocabulary',
      '«الكلمات والمعاني»: 4 ← 2 بطاقة',
    ]);
    expect(moveLine(diff.moves[0]!)).toBe('2 بطاقة من «الكلمات والمعاني» إلى «نصوص»');
    expect(placeText(place(null, null))).toBe('على مستوى المادة');
    expect(placeText(place('unit-1', null, false))).toBe('unit-1');
    expect(errorLine({ sheet: 'structure', rowNumber: 7, field: 'parent_unit_code', message: 'x' })).toBe(
      '«الهيكل» · الصف 7 · parent_unit_code: x',
    );
    expect(summaryLine(diff)).toBe(
      '1 وحدة/درس جديد · 2 إعادة تسمية · 1 مجموعة جديدة · 1 مجموعة منقولة · 2 بطاقة منقولة · 1 بطاقة للحذف · 1 مجموعة ستصبح فارغة',
    );
    expect(summaryLine(empty)).toBe('لا تغييرات');
    expect(hasChanges(empty)).toBe(false);
    expect(hasChanges(diff)).toBe(true);
  });
});

describe('ReorganizePanel', () => {
  it('exports, checks the file, shows the diff and applies it', async () => {
    replies.set('GET /api/v1/admin/flashcards/reorganize/export', [
      { data: new Blob(['x']), response: new Response(null, { status: 200 }) },
    ]);
    replies.set('POST /api/v1/admin/flashcards/reorganize', [
      ok(diff),
      ok({ ...diff, dryRun: false, applied: true, createdDeckIds: ['n1'] }),
    ]);
    render(<ReorganizePanel subjectId="s1" />);

    fireEvent.click(screen.getByText('تصدير Excel'));
    await waitFor(() => expect(saved).toEqual(['flashcards.xlsx']));
    const exportCall = calls.find((c) => c.path.endsWith('/export'))!;
    expect(exportCall.init!.params).toEqual({ query: { subjectId: 's1', format: 'xlsx' } });

    fireEvent.change(screen.getByLabelText('الملف المعدّل (xlsx أو csv)'), {
      target: { files: [new File(['x'], 'english.xlsx')] },
    });
    fireEvent.change(screen.getByLabelText('المجموعات التي تصبح فارغة'), { target: { value: 'delete' } });
    expect((screen.getByText('تطبيق التغييرات').closest('button') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText('تحقق ومعاينة التغييرات'));

    expect(await screen.findByText('إعادة تسمية الدرس vocabulary: «Vocabulary» ← «Words»')).toBeTruthy();
    expect(screen.getByText('2 بطاقة من «الكلمات والمعاني» إلى «نصوص»')).toBeTruthy();
    expect(screen.getByText('الصف 7: بطاقة من «شرح القواعد»')).toBeTruthy();
    expect(screen.getByText('مجموعات ستصبح فارغة (حذفها)')).toBeTruthy();
    const dry = calls.filter((c) => c.path === '/api/v1/admin/flashcards/reorganize')[0]!;
    expect(dry.init!.body).toMatchObject({
      subjectId: 's1',
      format: 'xlsx',
      fileName: 'english.xlsx',
      dryRun: true,
      emptyDecks: 'delete',
      publish: false,
    });

    fireEvent.click(screen.getByText('تطبيق التغييرات'));
    expect(await screen.findByText(/^تم تطبيق التغييرات/)).toBeTruthy();
    const real = calls.filter((c) => c.path === '/api/v1/admin/flashcards/reorganize')[1]!;
    expect(real.init!.body).toMatchObject({ dryRun: false, emptyDecks: 'delete' });
  });

  it('lists row errors and keeps «تطبيق» disabled', async () => {
    replies.set('POST /api/v1/admin/flashcards/reorganize', [
      ok({
        ...empty,
        errors: [
          { sheet: 'cards', rowNumber: 4, field: 'card_id', message: 'بطاقة غير موجودة (ربما حُذفت)' },
        ],
      }),
    ]);
    render(<ReorganizePanel />);
    fireEvent.change(screen.getByLabelText('المادة'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('الملف المعدّل (xlsx أو csv)'), {
      target: { files: [new File(['x'], 'cards.csv')] },
    });
    // No subject picked yet: nothing to check.
    expect((screen.getByText('تحقق ومعاينة التغييرات').closest('button') as HTMLButtonElement).disabled).toBe(
      true,
    );
    cleanup();
    render(<ReorganizePanel subjectId="s1" />);
    fireEvent.change(screen.getByLabelText('الملف المعدّل (xlsx أو csv)'), {
      target: { files: [new File(['x'], 'cards.csv')] },
    });
    fireEvent.click(screen.getByText('تحقق ومعاينة التغييرات'));
    expect(
      await screen.findByText('«البطاقات» · الصف 4 · card_id: بطاقة غير موجودة (ربما حُذفت)'),
    ).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST')!.init!.body).toMatchObject({ format: 'csv' });
    expect((screen.getByText('تطبيق التغييرات').closest('button') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('MoveCardsDialog', () => {
  it('searches decks of the subject and moves the selected cards', async () => {
    replies.set('GET /api/v1/admin/decks', [
      ok([
        {
          id: 'd1',
          titleAr: 'الحالية',
          unitId: null,
          lessonId: null,
          trackTitleAr: null,
          status: 'published',
          cardCount: 3,
        },
        {
          id: 'd2',
          titleAr: 'تمارين',
          unitId: 'u1',
          lessonId: 'l1',
          trackTitleAr: null,
          status: 'draft',
          cardCount: 5,
        },
        {
          id: 'd3',
          titleAr: 'شرح القواعد',
          unitId: 'u1',
          lessonId: null,
          trackTitleAr: 'مسار أ',
          status: 'published',
          cardCount: 1,
        },
      ]),
    ]);
    replies.set('GET /api/v1/admin/units', [ok([{ id: 'u1', titleAr: 'Unit 1' }])]);
    replies.set('GET /api/v1/admin/lessons', [ok([{ id: 'l1', titleAr: 'Grammar' }])]);
    replies.set('POST /api/v1/admin/cards/move', [
      ok({ moved: 2, targetDeckId: 'd2', sourceDeckIds: ['d1'] }),
    ]);
    const moved: string[] = [];
    render(
      <MoveCardsDialog
        deckId="d1"
        subjectId="s1"
        cardIds={['c1', 'c2']}
        onClose={() => {}}
        onMoved={(m) => moved.push(m)}
      />,
    );
    expect(await screen.findByText('تمارين')).toBeTruthy();
    expect(screen.queryByText('الحالية')).toBeNull();
    expect(screen.getByText('المحتوى العام › Unit 1 › Grammar · مسودة · 5 بطاقة')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('ابحث عن المجموعة'), { target: { value: 'grammar' } });
    expect(screen.queryByText('شرح القواعد')).toBeNull();
    fireEvent.click(screen.getByRole('radio'));
    fireEvent.click(screen.getByText('نقل'));
    await waitFor(() => expect(moved).toEqual(['نُقلت 2 بطاقة إلى «تمارين»']));
    const call = calls.find((c) => c.path === '/api/v1/admin/cards/move')!;
    expect(call.init!.body).toEqual({ cardIds: ['c1', 'c2'], targetDeckId: 'd2' });
    const decksCall = calls.find((c) => c.path === '/api/v1/admin/decks')!;
    expect(decksCall.init!.params).toEqual({ query: { subjectId: 's1' } });
  });
});
