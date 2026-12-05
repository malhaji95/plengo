'use client';

import { Loader2, X } from 'lucide-react';
import { useState } from 'react';
import { FormError } from '@/components/form-error';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { api, unwrap } from '@/lib/api';
import { STATUS_LABELS } from '@/lib/questions';
import { errorMessage, useLoad } from '@/lib/use-load';

/**
 * «نقل إلى مجموعة أخرى»: pick a deck of the same subject (searchable by title, unit or lesson) and
 * move the selected cards to its end. Cards keep their ids, so students' reviews and stars stay.
 */
export function MoveCardsDialog({
  deckId,
  subjectId,
  cardIds,
  onClose,
  onMoved,
}: {
  deckId: string;
  subjectId: string;
  cardIds: string[];
  onClose: () => void;
  onMoved: (message: string) => void;
}) {
  const decks = useLoad(
    () => unwrap(api.GET('/api/v1/admin/decks', { params: { query: { subjectId } } })),
    [subjectId],
  );
  const units = useLoad(
    () => unwrap(api.GET('/api/v1/admin/units', { params: { query: { subjectId } } })),
    [subjectId],
  );
  const lessons = useLoad(
    () => unwrap(api.GET('/api/v1/admin/lessons', { params: { query: { subjectId } } })),
    [subjectId],
  );
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unitName = new Map((units.data ?? []).map((u) => [u.id, u.titleAr]));
  const lessonName = new Map((lessons.data ?? []).map((l) => [l.id, l.titleAr]));
  const options = (decks.data ?? [])
    .filter((d) => d.id !== deckId)
    .map((d) => ({
      ...d,
      place: [
        d.trackTitleAr ?? 'المحتوى العام',
        d.unitId ? unitName.get(d.unitId) : null,
        d.lessonId ? lessonName.get(d.lessonId) : null,
      ]
        .filter(Boolean)
        .join(' › '),
    }));
  const q = query.trim().toLowerCase();
  const shown = q ? options.filter((d) => `${d.titleAr} ${d.place}`.toLowerCase().includes(q)) : options;

  async function move() {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      const done = await unwrap(
        api.POST('/api/v1/admin/cards/move', { body: { cardIds, targetDeckId: target } }),
      );
      const title = options.find((d) => d.id === target)?.titleAr ?? '';
      onMoved(`نُقلت ${done.moved} بطاقة إلى «${title}»`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-label="نقل إلى مجموعة أخرى"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg space-y-3 rounded-xl bg-surface p-4 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">نقل {cardIds.length} بطاقة إلى مجموعة أخرى</h2>
          <Button size="sm" variant="ghost" aria-label="إغلاق" onClick={onClose}>
            <X className="size-4" aria-hidden />
          </Button>
        </div>
        <div className="space-y-1">
          <Label htmlFor="move-search">ابحث عن المجموعة</Label>
          <Input
            id="move-search"
            value={query}
            placeholder="العنوان أو الوحدة أو الدرس"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <ul
          className="max-h-72 space-y-1 overflow-auto rounded-lg border border-border p-2"
          role="radiogroup"
        >
          {shown.map((d) => (
            <li key={d.id}>
              <label className="flex cursor-pointer items-start gap-2 rounded p-1 hover:bg-black/5">
                <input
                  type="radio"
                  name="move-target"
                  className="mt-1"
                  checked={target === d.id}
                  onChange={() => setTarget(d.id)}
                />
                <span>
                  <span className="font-medium">{d.titleAr}</span>
                  <span className="block text-xs text-muted">
                    {d.place} · {STATUS_LABELS[d.status]} · {d.cardCount} بطاقة
                  </span>
                </span>
              </label>
            </li>
          ))}
          {!shown.length ? <li className="p-1 text-sm text-muted">لا توجد مجموعات مطابقة</li> : null}
        </ul>
        <p className="text-xs text-muted">
          تُضاف البطاقات في آخر المجموعة المختارة بالترتيب نفسه، وتبقى مراجعات الطلاب ونجومهم.
        </p>
        <FormError message={error ?? decks.error} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            إلغاء
          </Button>
          <Button disabled={!target || busy} onClick={() => void move()}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            نقل
          </Button>
        </div>
      </div>
    </div>
  );
}
