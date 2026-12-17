'use client';

import { ArrowDown, ArrowLeftRight, ArrowRight, ArrowUp, Eye, Loader2, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { selectClass } from '@/components/access/scope-picker';
import { FormError } from '@/components/form-error';
import { BulkUpload } from '@/components/flashcards/bulk-upload';
import { ExcelImport } from '@/components/flashcards/excel-import';
import { CardPreview } from '@/components/flashcards/card-preview';
import { MoveCardsDialog } from '@/components/flashcards/move-cards';
import { ReframeDeck } from '@/components/flashcards/reframe-deck';
import { ImageUpload, uploadImage } from '@/components/image-upload';
import { PlacementPicker, type Placement } from '@/components/questions/placement-picker';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FilePicker } from '@/components/ui/file-picker';
import { Input, Label } from '@/components/ui/input';
import { api, unwrap } from '@/lib/api';
import type { components } from '@/lib/api-schema';
import { freeLabel, STATUS_LABELS } from '@/lib/questions';
import { errorMessage, useLoad } from '@/lib/use-load';

type Deck = components['schemas']['AdminDeck'];
type AdminCard = components['schemas']['AdminCard'];

/** One deck: details, publishing, free status, and its front/back image cards (spec §13.1). */
export default function DeckPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const deck = useLoad(() => unwrap(api.GET('/api/v1/admin/decks/{id}', { params: { path: { id } } })), [id]);
  const cards = useLoad(
    () => unwrap(api.GET('/api/v1/admin/decks/{id}/cards', { params: { path: { id } } })),
    [id],
  );
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(call: () => Promise<unknown>) {
    setError(null);
    try {
      await call();
      await Promise.all([deck.reload(), cards.reload()]);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const d = deck.data;
  const list = cards.data ?? [];
  const chosen = list.filter((c) => selected.has(c.id)).map((c) => c.id);
  const allChosen = list.length > 0 && chosen.length === list.length;
  const toggle = (cardId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });

  const move = (index: number, delta: number) => {
    const ids = list.map((c) => c.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + delta, 0, moved!);
    return run(() =>
      unwrap(api.POST('/api/v1/admin/decks/{id}/cards/reorder', { params: { path: { id } }, body: { ids } })),
    );
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <Link href="/flashcards" className="inline-flex items-center gap-1 text-sm text-brand">
        <ArrowRight className="size-4" aria-hidden />
        كل المجموعات
      </Link>
      <FormError message={deck.error ?? cards.error ?? error} />
      {d ? (
        <>
          <Card className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 text-sm">
              <h1 className="text-xl font-semibold">{d.titleAr}</h1>
              <p>
                <span className="font-semibold">{STATUS_LABELS[d.status]}</span> · {freeLabel(d)} ·{' '}
                {d.cardCount} بطاقة منشورة · الإصدار {d.contentVersion}
              </p>
              <p className="text-muted">
                {d.subjectNameAr}
                {d.trackTitleAr ? ` · ${d.trackTitleAr}` : ' · المحتوى العام'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {d.status !== 'published' ? (
                <Button
                  onClick={() =>
                    void run(() =>
                      unwrap(
                        api.POST('/api/v1/admin/decks/{id}/status', {
                          params: { path: { id } },
                          body: { status: 'published' },
                        }),
                      ),
                    )
                  }
                >
                  نشر
                </Button>
              ) : (
                <Button
                  variant="outline"
                  onClick={() =>
                    void run(() =>
                      unwrap(
                        api.POST('/api/v1/admin/decks/{id}/status', {
                          params: { path: { id } },
                          body: { status: 'archived' },
                        }),
                      ),
                    )
                  }
                >
                  أرشفة
                </Button>
              )}
              <select
                aria-label="الوصول المجاني"
                className={`${selectClass} w-44`}
                value={d.freeSource === 'rule' ? 'rule' : d.isFree ? 'free' : 'paid'}
                onChange={(e) =>
                  void run(() =>
                    unwrap(
                      api.PUT('/api/v1/admin/decks/{id}/free', {
                        params: { path: { id } },
                        body: { mode: e.target.value as 'rule' | 'free' | 'paid' },
                      }),
                    ),
                  )
                }
              >
                <option value="rule">حسب قاعدة النطاق</option>
                <option value="free">مجانية دائماً</option>
                <option value="paid">مدفوعة دائماً</option>
              </select>
              <Button
                variant="ghost"
                className="text-danger"
                onClick={() => {
                  if (!window.confirm('حذف هذه المجموعة؟ تبقى مراجعات الطلاب السابقة محفوظة.')) return;
                  void run(async () => {
                    await unwrap(api.DELETE('/api/v1/admin/decks/{id}', { params: { path: { id } } }));
                    router.push('/flashcards');
                  });
                }}
              >
                حذف
              </Button>
            </div>
          </Card>
          <DeckDetails key={`${d.id}-${d.contentVersion}`} deck={d} onSaved={() => void deck.reload()} />
        </>
      ) : null}

      <Card className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-semibold">البطاقات ({list.length})</h2>
          {list.length ? (
            <Button size="sm" variant="outline" onClick={() => setPreview(0)}>
              <Eye className="size-4" aria-hidden />
              معاينة المجموعة
            </Button>
          ) : null}
        </div>
        <NewCard deckId={id} onCreated={() => void run(async () => {})} />
        <BulkUpload deckId={id} onDone={() => void run(async () => {})} />
        <ExcelImport deckId={id} onDone={() => void run(async () => {})} />
        <ReframeDeck cards={list} onDone={() => void run(async () => {})} />
        {list.length ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg bg-black/5 p-2 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={allChosen}
                onChange={() => setSelected(allChosen ? new Set() : new Set(list.map((c) => c.id)))}
              />
              تحديد الكل
            </label>
            <span className="text-muted">{chosen.length} محددة</span>
            <Button size="sm" variant="outline" disabled={!chosen.length} onClick={() => setMoving(true)}>
              <ArrowLeftRight className="size-4" aria-hidden />
              نقل إلى مجموعة أخرى
            </Button>
            {notice ? <span className="text-brand">{notice}</span> : null}
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((c, i) => (
            <CardTile
              key={c.id}
              card={c}
              index={i}
              count={list.length}
              onMove={(delta) => void move(i, delta)}
              onPreview={() => setPreview(i)}
              selected={selected.has(c.id)}
              onSelect={() => toggle(c.id)}
              run={run}
            />
          ))}
        </div>
      </Card>
      {preview !== null ? (
        <CardPreview cards={list} start={preview} onClose={() => setPreview(null)} />
      ) : null}
      {moving && d ? (
        <MoveCardsDialog
          deckId={id}
          subjectId={d.subjectId}
          cardIds={chosen}
          onClose={() => setMoving(false)}
          onMoved={(text) => {
            setMoving(false);
            setSelected(new Set());
            setNotice(text);
            void run(async () => {});
          }}
        />
      ) : null}
    </div>
  );
}

function DeckDetails({ deck, onSaved }: { deck: Deck; onSaved: () => void }) {
  const [title, setTitle] = useState(deck.titleAr);
  const [description, setDescription] = useState(deck.description ?? '');
  const [placement, setPlacement] = useState<Placement>({
    subjectId: deck.subjectId,
    track: deck.teacherTrackId ?? 'general',
    unitId: deck.unitId,
    lessonId: deck.lessonId,
  });
  const [error, setError] = useState<string | null>(null);

  const save = (body: components['schemas']['UpdateDeckRequest']) =>
    unwrap(api.PATCH('/api/v1/admin/decks/{id}', { params: { path: { id: deck.id } }, body }));

  return (
    <Card className="space-y-3">
      <div className="grid gap-4 md:grid-cols-[1fr_12rem]">
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="deck-title">العنوان</Label>
            <Input id="deck-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="deck-description">الوصف</Label>
            <Input
              id="deck-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </div>
        <ImageUpload
          kind="cover"
          label="صورة الغلاف"
          imageUrl={deck.coverUrl}
          onChange={async (coverMediaId) => {
            await save({ coverMediaId });
            onSaved();
          }}
        />
      </div>
      <PlacementPicker value={placement} onChange={setPlacement} lockScope />
      <FormError message={error} />
      <Button
        disabled={!title.trim()}
        onClick={async () => {
          setError(null);
          try {
            await save({
              titleAr: title,
              description: description.trim() || null,
              unitId: placement.unitId,
              lessonId: placement.lessonId,
            });
            onSaved();
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        حفظ التفاصيل
      </Button>
    </Card>
  );
}

const IMAGE_TYPES = 'image/png,image/jpeg,image/webp';

/**
 * Pick the front and back images, upload them, then add the card. Without a back image the card is
 * single-face (v3 §6): a ready-made card shown without flipping.
 */
function NewCard({ deckId, onCreated }: { deckId: string; onCreated: () => void }) {
  const [front, setFront] = useState<File | null>(null);
  const [back, setBack] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add() {
    if (!front) return;
    setBusy(true);
    setError(null);
    try {
      const [frontMediaId, backMediaId] = await Promise.all([
        uploadImage('flashcard', front),
        back ? uploadImage('flashcard', back) : Promise.resolve(null),
      ]);
      await unwrap(
        api.POST('/api/v1/admin/decks/{id}/cards', {
          params: { path: { id: deckId } },
          body: { frontMediaId, backMediaId },
        }),
      );
      setFront(null);
      setBack(null);
      onCreated();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-end gap-3 rounded-lg border border-dashed border-border p-3">
      <FilePicker
        id="card-front"
        label="الوجه الأمامي"
        accept={IMAGE_TYPES}
        file={front}
        onChange={setFront}
      />
      <FilePicker
        id="card-back"
        label="الوجه الخلفي (اختياري)"
        accept={IMAGE_TYPES}
        file={back}
        onChange={setBack}
      />
      <Button disabled={!front || busy} onClick={() => void add()}>
        {busy ? (
          <Loader2 className="size-4 animate-spin" aria-hidden />
        ) : (
          <Plus className="size-4" aria-hidden />
        )}
        {front && !back ? 'إضافة بطاقة بوجه واحد' : 'إضافة بطاقة'}
      </Button>
      <FormError message={error} />
    </div>
  );
}

function CardTile({
  card,
  index,
  count,
  onMove,
  onPreview,
  selected,
  onSelect,
  run,
}: {
  card: AdminCard;
  index: number;
  count: number;
  onMove: (delta: number) => void;
  onPreview: () => void;
  selected: boolean;
  onSelect: () => void;
  run: (call: () => Promise<unknown>) => Promise<void>;
}) {
  const update = (body: components['schemas']['UpdateCardRequest']) =>
    run(() => unwrap(api.PATCH('/api/v1/admin/cards/{id}', { params: { path: { id: card.id } }, body })));
  return (
    <div
      className={`space-y-2 rounded-lg border border-border p-3 ${card.status !== 'published' ? 'opacity-60' : ''}`}
    >
      <div className="flex items-center justify-between text-sm">
        <label className="flex items-center gap-2 font-medium">
          <input
            type="checkbox"
            checked={selected}
            onChange={onSelect}
            aria-label={`تحديد البطاقة ${index + 1}`}
          />
          {index + 1} · {STATUS_LABELS[card.status]}
        </label>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={onPreview}>
            <Eye className="size-4" aria-hidden />
            عرض
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="أعلى"
            disabled={index === 0}
            onClick={() => onMove(-1)}
          >
            <ArrowUp className="size-4" aria-hidden />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="أسفل"
            disabled={index === count - 1}
            onClick={() => onMove(1)}
          >
            <ArrowDown className="size-4" aria-hidden />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="حذف البطاقة"
            className="text-danger"
            onClick={() => {
              if (window.confirm('حذف هذه البطاقة؟'))
                void run(() =>
                  unwrap(api.DELETE('/api/v1/admin/cards/{id}', { params: { path: { id: card.id } } })),
                );
            }}
          >
            <Trash2 className="size-4" aria-hidden />
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <ImageUpload
          kind="flashcard"
          label="الأمام"
          imageUrl={card.front.thumbUrl}
          onChange={async (frontMediaId) => {
            if (frontMediaId) await update({ frontMediaId });
          }}
        />
        <div className="space-y-1">
          <ImageUpload
            kind="flashcard"
            label={card.back ? 'الخلف' : 'الخلف (بطاقة بوجه واحد)'}
            imageUrl={card.back?.thumbUrl ?? null}
            onChange={async (backMediaId) => {
              if (backMediaId) await update({ backMediaId });
            }}
          />
          {card.back ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                if (window.confirm('إزالة الوجه الخلفي وجعلها بطاقة بوجه واحد؟'))
                  void update({ backMediaId: null });
              }}
            >
              إزالة الخلف
            </Button>
          ) : null}
        </div>
      </div>
      <Button
        size="sm"
        variant="outline"
        onClick={() => void update({ status: card.status === 'published' ? 'archived' : 'published' })}
      >
        {card.status === 'published' ? 'إخفاء البطاقة' : 'إظهار البطاقة'}
      </Button>
    </div>
  );
}
