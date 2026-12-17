import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from '@/lib/api';

type Call = { method: string; path: string; init?: { body?: unknown; params?: unknown } };
const calls: Call[] = [];
const ok = (data: unknown) => ({ data: { success: true, data, error: null }, response: new Response(null) });

vi.mock('@/lib/api', async (importActual) => {
  const actual = await importActual<typeof ApiModule>();
  const handler = (method: string) => (path: string, init?: Call['init']) => {
    calls.push({ method, path, init });
    if (path.endsWith('/original')) {
      const { path: p, query } = init!.params as { path: { id: string }; query: { face: string } };
      // Card c3 is a picture card of another size; c2 fails to load.
      if (p.id === 'c2')
        return Promise.resolve({ data: undefined, response: new Response(null, { status: 500 }) });
      return Promise.resolve({
        data: new Blob([`${p.id}-${query.face}${p.id === 'c3' ? '-wide' : ''}`]),
        response: new Response(null),
      });
    }
    return Promise.resolve(ok({ id: 'updated' }));
  };
  return { ...actual, api: { GET: handler('GET'), PATCH: handler('PATCH') } };
});

const uploads: string[] = [];
vi.mock('@/components/image-upload', () => ({
  uploadImage: (_kind: string, file: File) => {
    uploads.push(file.name);
    return Promise.resolve(`m${uploads.length}`);
  },
}));
const frames: unknown[] = [];
vi.mock('@/lib/card-render', () => ({
  loadFrame: (src: unknown) => Promise.resolve({ src: String(src), width: 828 }),
  reframeFace: async (blob: Blob, frame: unknown) => {
    frames.push(frame);
    return (await blob.text()).endsWith('-wide') ? null : new Blob(['png'], { type: 'image/png' });
  },
}));

const { ReframeDeck } = await import('@/components/flashcards/reframe-deck');

const img = (id: string) => ({
  mediaId: id,
  cacheKey: id,
  fullUrl: '',
  thumbUrl: '',
  width: 1080,
  height: 1527,
});
const card = (id: string, back = true) => ({
  id,
  deckId: 'd1',
  sortOrder: 0,
  status: 'published' as const,
  contentVersion: 1,
  front: img(`${id}f`),
  back: back ? img(`${id}b`) : null,
});

beforeEach(() => {
  calls.length = 0;
  uploads.length = 0;
  frames.length = 0;
  URL.createObjectURL = () => 'blob:preview';
  URL.revokeObjectURL = () => {};
});
afterEach(() => cleanup());

describe('deck frame change', () => {
  it('redraws every card on the new frame and swaps the images in place', async () => {
    const onDone = vi.fn();
    render(<ReframeDeck cards={[card('c1'), card('c2'), card('c3'), card('c4', false)]} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: /تغيير إطار المجموعة/ }));
    const apply = screen.getByRole('button', { name: 'تطبيق على 4 بطاقة' });
    // A custom frame needs its picture first.
    expect(apply).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('الإطار الجديد'), { target: { value: 'medical' } });
    fireEvent.click(screen.getByRole('button', { name: 'تطبيق على 4 بطاقة' }));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const patches = calls.filter((c) => c.method === 'PATCH');
    expect(patches.map((c) => (c.init!.params as { path: { id: string } }).path.id).sort()).toEqual([
      'c1',
      'c4',
    ]);
    const c1 = patches.find((c) => (c.init!.params as { path: { id: string } }).path.id === 'c1')!;
    expect(Object.keys(c1.init!.body as object).sort()).toEqual(['backMediaId', 'frontMediaId']);
    const c4 = patches.find((c) => (c.init!.params as { path: { id: string } }).path.id === 'c4')!;
    expect(Object.keys(c4.init!.body as object)).toEqual(['frontMediaId']);
    expect(frames.every((f) => (f as { src: string }).src === '/frames/medical.png')).toBe(true);

    expect(document.body.textContent).toContain(
      'تغيّر إطار 2 بطاقة · 2 وجه بمقاس مختلف بقي كما هو · تعذّر تحديث 1 بطاقة',
    );

    calls.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة (1)' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(2));
    expect(
      calls
        .filter((c) => c.method === 'GET')
        .map((c) => (c.init!.params as { path: { id: string } }).path.id),
    ).toEqual(['c2']);
  });

  it('removes the frame when asked', async () => {
    const onDone = vi.fn();
    render(<ReframeDeck cards={[card('c1', false)]} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: /تغيير إطار المجموعة/ }));
    fireEvent.change(screen.getByLabelText('الإطار الجديد'), { target: { value: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: 'تطبيق على 1 بطاقة' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(frames).toEqual([null]);
  });
});
