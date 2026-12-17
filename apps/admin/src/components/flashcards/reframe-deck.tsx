'use client';

import { Frame as FrameIcon, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { selectClass } from '@/components/access/scope-picker';
import { FormError } from '@/components/form-error';
import { uploadImage } from '@/components/image-upload';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/input';
import { api, unwrap } from '@/lib/api';
import type { components } from '@/lib/api-schema';
import { loadFrame, reframeFace, type Frame } from '@/lib/card-render';
import { CONCURRENCY, FRAMES, pool, type FrameKey } from '@/lib/flashcard-import';
import { errorMessage } from '@/lib/use-load';

type AdminCard = components['schemas']['AdminCard'];
type Face = 'front' | 'back';

/** The original upload behind one face, through the API (R2 does not serve the admin origin). */
async function original(cardId: string, face: Face): Promise<Blob> {
  const { data, response } = await api.GET('/api/v1/admin/cards/{id}/original', {
    params: { path: { id: cardId }, query: { face } },
    parseAs: 'blob',
  });
  if (!response.ok || !data) throw new Error('original');
  return data as Blob;
}

type Outcome = { changed: number; skipped: number; failed: string[] };

/**
 * «تغيير إطار المجموعة»: one new frame for every existing card of the deck, without importing the
 * cards again. Each face's original is redrawn in the browser on the new frame, uploaded, and
 * swapped onto the card (the card's version goes up, so apps and offline packs pick it up). Faces
 * that are not 1080 wide (picture cards with their own layout) stay as they are.
 */
export function ReframeDeck({ cards, onDone }: { cards: AdminCard[]; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [frameKey, setFrameKey] = useState<FrameKey>('custom');
  const [customFrame, setCustomFrame] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ before: string; after: string | null } | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const urls = useRef<string[]>([]);

  const revoke = () => {
    urls.current.forEach((u) => URL.revokeObjectURL(u));
    urls.current = [];
  };
  useEffect(() => revoke, []);

  const ready = frameKey !== 'custom' || !!customFrame;

  function frame(): Promise<Frame> {
    if (frameKey === 'none') return Promise.resolve(null);
    if (frameKey === 'custom') return loadFrame(customFrame!);
    return loadFrame(FRAMES.find((f) => f.key === frameKey)!.src!);
  }

  function changeFrame(update: () => void) {
    update();
    revoke();
    setPreview(null);
    setOutcome(null);
  }

  async function showPreview() {
    setError(null);
    revoke();
    try {
      const card = cards[0];
      if (!card) return;
      const before = await original(card.id, 'front');
      const after = await reframeFace(before, await frame());
      const url = (b: Blob) => {
        const u = URL.createObjectURL(b);
        urls.current.push(u);
        return u;
      };
      setPreview({ before: url(before), after: after ? url(after) : null });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function apply(targets: AdminCard[]) {
    setError(null);
    setOutcome(null);
    let done = 0;
    let changed = 0;
    let skipped = 0;
    const failed: string[] = [];
    setProgress(`0/${targets.length}`);
    try {
      const art = await frame();
      await pool(targets, CONCURRENCY, async (card) => {
        try {
          const patch: { frontMediaId?: string; backMediaId?: string } = {};
          for (const face of card.back ? (['front', 'back'] as const) : (['front'] as const)) {
            const png = await reframeFace(await original(card.id, face), art);
            if (!png) {
              skipped++;
              continue;
            }
            const id = await uploadImage(
              'flashcard',
              new File([png], `card-${face}.png`, { type: 'image/png' }),
            );
            patch[face === 'front' ? 'frontMediaId' : 'backMediaId'] = id;
          }
          if (patch.frontMediaId || patch.backMediaId) {
            await unwrap(
              api.PATCH('/api/v1/admin/cards/{id}', { params: { path: { id: card.id } }, body: patch }),
            );
            changed++;
          }
        } catch {
          failed.push(card.id);
        } finally {
          setProgress(`${++done}/${targets.length}`);
        }
      });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setProgress(null);
      setOutcome({ changed, skipped, failed });
      onDone();
    }
  }

  if (!open)
    return (
      <Button variant="outline" disabled={!cards.length} onClick={() => setOpen(true)}>
        <FrameIcon className="size-4" aria-hidden />
        تغيير إطار المجموعة
      </Button>
    );

  const busy = !!progress;
  const retry = outcome ? cards.filter((c) => outcome.failed.includes(c.id)) : [];
  return (
    <div className="space-y-3 rounded-xl border border-border p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">تغيير إطار المجموعة</h2>
        <Button size="sm" variant="ghost" aria-label="إغلاق" disabled={busy} onClick={() => setOpen(false)}>
          <X className="size-4" aria-hidden />
        </Button>
      </div>
      <p className="text-xs text-muted">
        يُطبَّق الإطار الجديد على كل بطاقات المجموعة الحالية ({cards.length}) دون إعادة رفعها، وتتحدّث عند
        الطلاب تلقائياً. يعمل على البطاقات النصية وعلى البطاقات الجاهزة بنفس شكل البطاقة (1080×1527 أو بنفس
        النسبة)، أما الصور بشكل مختلف فتبقى كما هي. الإطار صورة بنسبة البطاقة (مثل 1080×1527) ووسطها أبيض.
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="reframe-frame">الإطار الجديد</Label>
          <select
            id="reframe-frame"
            className={selectClass}
            value={frameKey}
            disabled={busy}
            onChange={(e) => changeFrame(() => setFrameKey(e.target.value as FrameKey))}
          >
            {FRAMES.map((f) => (
              <option key={f.key} value={f.key}>
                {f.key === 'none' ? 'إزالة الإطار' : f.label}
              </option>
            ))}
          </select>
        </div>
        {frameKey === 'custom' ? (
          <div className="space-y-1">
            <Label htmlFor="reframe-file">صورة الإطار</Label>
            <input
              id="reframe-file"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="block text-sm"
              disabled={busy}
              onChange={(e) => changeFrame(() => setCustomFrame(e.target.files?.[0] ?? null))}
            />
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" disabled={!ready || busy} onClick={() => void showPreview()}>
          معاينة على أول بطاقة
        </Button>
        <Button disabled={!ready || busy} onClick={() => void apply(cards)}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {busy ? `جارٍ التطبيق ${progress}` : `تطبيق على ${cards.length} بطاقة`}
        </Button>
      </div>
      <FormError message={error} />
      {preview ? (
        <div className="grid max-w-md grid-cols-2 gap-3">
          <figure className="space-y-1">
            <figcaption className="text-xs text-muted">الحالية</figcaption>
            <img
              src={preview.before}
              alt="البطاقة الحالية"
              className="w-full rounded-lg border border-border"
            />
          </figure>
          <figure className="space-y-1">
            <figcaption className="text-xs text-muted">بالإطار الجديد</figcaption>
            {preview.after ? (
              <img
                src={preview.after}
                alt="البطاقة بالإطار الجديد"
                className="w-full rounded-lg border border-border"
              />
            ) : (
              <p className="text-xs text-muted">هذه البطاقة بمقاس مختلف فستبقى كما هي.</p>
            )}
          </figure>
        </div>
      ) : null}
      {outcome ? (
        <div className="space-y-2 text-sm">
          <p>
            تغيّر إطار {outcome.changed} بطاقة
            {outcome.skipped ? ` · ${outcome.skipped} وجه بمقاس مختلف بقي كما هو` : ''}
            {outcome.failed.length ? (
              <span className="text-danger"> · تعذّر تحديث {outcome.failed.length} بطاقة</span>
            ) : null}
          </p>
          {retry.length ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void apply(retry)}>
              إعادة المحاولة ({retry.length})
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
