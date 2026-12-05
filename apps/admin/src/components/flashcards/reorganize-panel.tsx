'use client';

import { Download, Loader2, Shuffle } from 'lucide-react';
import { useState } from 'react';
import { selectClass } from '@/components/access/scope-picker';
import { FormError } from '@/components/form-error';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/input';
import { api, unwrap } from '@/lib/api';
import { fileToBase64, saveFile } from '@/lib/download';
import {
  deckLines,
  EMPTY_DECK_OPTIONS,
  errorLine,
  hasChanges,
  moveLine,
  REORGANIZE_MAX_ROWS,
  structureLines,
  summaryLine,
  type EmptyDecks,
  type ReorganizeResult,
} from '@/lib/reorganize';
import { errorMessage, useLoad } from '@/lib/use-load';

const MAX_BYTES = 5 * 1024 * 1024;

/**
 * «تصدير وإعادة تنظيم البطاقات»: export the cards of a scope (general content or a teacher track,
 * optionally one unit) to Excel, edit it, then import it back: a dry run shows every change in
 * Arabic, «تطبيق» saves them in one transaction. With `subjectId` (subject page) the subject is fixed.
 */
export function ReorganizePanel({ subjectId: fixedSubject }: { subjectId?: string }) {
  const subjects = useLoad(
    () =>
      fixedSubject
        ? Promise.resolve([])
        : unwrap(api.GET('/api/v1/admin/subjects', { params: { query: {} } })),
    [fixedSubject],
  );
  const [picked, setPicked] = useState('');
  const subjectId = fixedSubject ?? picked;
  const tracks = useLoad(
    () =>
      subjectId
        ? unwrap(api.GET('/api/v1/admin/teacher-tracks', { params: { query: { subjectId } } }))
        : Promise.resolve([]),
    [subjectId],
  );
  const units = useLoad(
    () =>
      subjectId
        ? unwrap(api.GET('/api/v1/admin/units', { params: { query: { subjectId } } }))
        : Promise.resolve([]),
    [subjectId],
  );
  const [trackId, setTrackId] = useState('');
  const [unitId, setUnitId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [emptyDecks, setEmptyDecks] = useState<EmptyDecks>('keep');
  const [publish, setPublish] = useState(false);
  const [result, setResult] = useState<ReorganizeResult | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const scope = {
    subjectId,
    ...(trackId ? { teacherTrackId: trackId } : {}),
    ...(unitId ? { unitId } : {}),
  };

  function resetResult() {
    setResult(null);
    setMessage(null);
  }

  async function exportAs(format: 'xlsx' | 'csv') {
    setError(null);
    setBusy('export');
    try {
      const { data, response } = await api.GET('/api/v1/admin/flashcards/reorganize/export', {
        params: { query: { ...scope, format } },
        parseAs: 'blob',
      });
      if (response.ok && data) saveFile(data as Blob, response, `flashcards.${format}`);
      else setError('تعذر التصدير');
    } finally {
      setBusy(null);
    }
  }

  async function send(dryRun: boolean) {
    const format = /\.csv$/i.test(file!.name) ? ('csv' as const) : ('xlsx' as const);
    return unwrap(
      api.POST('/api/v1/admin/flashcards/reorganize', {
        body: {
          ...scope,
          format,
          fileName: file!.name,
          contentBase64: await fileToBase64(file!),
          dryRun,
          emptyDecks,
          publish,
        },
      }),
    );
  }

  async function check() {
    if (!file) return;
    if (file.size > MAX_BYTES) return setError('الحد الأقصى لحجم الملف 5 ميغابايت');
    setError(null);
    resetResult();
    setBusy('check');
    try {
      setResult(await send(true));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function apply() {
    setError(null);
    setBusy('apply');
    try {
      const done = await send(false);
      setResult(done);
      if (done.applied) {
        setMessage(`تم تطبيق التغييرات: ${summaryLine(done)}`);
        setFile(null);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const canApply = !!result && result.dryRun && !result.errors.length && hasChanges(result);

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        {!fixedSubject ? (
          <div className="space-y-1">
            <Label htmlFor="reorg-subject">المادة</Label>
            <select
              id="reorg-subject"
              className={selectClass}
              value={picked}
              onChange={(e) => {
                setPicked(e.target.value);
                setTrackId('');
                setUnitId('');
                resetResult();
              }}
            >
              <option value="">اختر المادة</option>
              {(subjects.data ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.nameAr} ({s.code})
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="space-y-1">
          <Label htmlFor="reorg-track">النطاق</Label>
          <select
            id="reorg-track"
            className={selectClass}
            value={trackId}
            disabled={!subjectId}
            onChange={(e) => {
              setTrackId(e.target.value);
              resetResult();
            }}
          >
            <option value="">المحتوى العام للمادة</option>
            {(tracks.data ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.titleAr}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="reorg-unit">الوحدة</Label>
          <select
            id="reorg-unit"
            className={selectClass}
            value={unitId}
            disabled={!subjectId}
            onChange={(e) => {
              setUnitId(e.target.value);
              resetResult();
            }}
          >
            <option value="">كل الوحدات</option>
            {(units.data ?? []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.titleAr} ({u.code})
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={!subjectId || !!busy} onClick={() => void exportAs('xlsx')}>
          <Download className="size-4" aria-hidden />
          تصدير Excel
        </Button>
        <Button variant="outline" disabled={!subjectId || !!busy} onClick={() => void exportAs('csv')}>
          <Download className="size-4" aria-hidden />
          تصدير CSV (البطاقات فقط)
        </Button>
      </div>
      <p className="text-xs text-muted">
        عدّل الملف (أسماء الوحدات والدروس والمجموعات، نقل البطاقات بين المجموعات، الترتيب، الحذف بكتابة{' '}
        <span dir="ltr">delete</span>) ثم استورده هنا بالنطاق نفسه. ورقة «تعليمات» في الملف تشرح كل عمود.
        الصفوف المحذوفة من الملف تبقى كما هي، وتبقى مراجعات الطلاب ونجومهم للبطاقات المنقولة. حتى{' '}
        {REORGANIZE_MAX_ROWS} صف.
      </p>

      <div className="space-y-3 rounded-xl border border-border p-4">
        <h3 className="font-semibold">استيراد إعادة التنظيم</h3>
        <div className="grid gap-3 md:grid-cols-3">
          <div className="space-y-1">
            <Label htmlFor="reorg-file">الملف المعدّل (xlsx أو csv)</Label>
            <input
              id="reorg-file"
              type="file"
              accept=".xlsx,.csv"
              className="block text-sm"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                resetResult();
              }}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="reorg-empty">المجموعات التي تصبح فارغة</Label>
            <select
              id="reorg-empty"
              className={selectClass}
              value={emptyDecks}
              onChange={(e) => setEmptyDecks(e.target.value as EmptyDecks)}
            >
              {(Object.keys(EMPTY_DECK_OPTIONS) as EmptyDecks[]).map((k) => (
                <option key={k} value={k}>
                  {EMPTY_DECK_OPTIONS[k]}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 self-end text-sm">
            <input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} />
            نشر المجموعات الجديدة والمعدّلة
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={!file || !subjectId || !!busy} onClick={() => void check()}>
            {busy === 'check' ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            تحقق ومعاينة التغييرات
          </Button>
          <Button disabled={!canApply || !!busy} onClick={() => void apply()}>
            {busy === 'apply' ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : (
              <Shuffle className="size-4" aria-hidden />
            )}
            تطبيق التغييرات
          </Button>
        </div>
        {result ? <ReorganizeDiff result={result} emptyDecks={emptyDecks} /> : null}
        {message ? <p className="text-sm text-brand">{message}</p> : null}
        <FormError message={error} />
      </div>
    </div>
  );
}

/** The dry run in Arabic: structure, decks, card moves, deletions, emptied decks, then row errors. */
export function ReorganizeDiff({ result, emptyDecks }: { result: ReorganizeResult; emptyDecks: EmptyDecks }) {
  const section = (title: string, lines: string[], tone = '') =>
    lines.length ? (
      <section className="space-y-1">
        <h4 className="font-medium">{title}</h4>
        <ul className={`list-inside list-disc space-y-0.5 ${tone}`}>
          {lines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      </section>
    ) : null;
  return (
    <div className="space-y-3 text-sm" aria-label="التغييرات">
      <p>
        {result.cardRows} صف بطاقات · {result.structureRows} صف هيكل ·{' '}
        {result.errors.length ? (
          <span className="text-danger">{result.errors.length} خطأ — صحّح الملف وأعد التحقق</span>
        ) : (
          <span className="font-medium">{summaryLine(result)}</span>
        )}
        {result.unchangedCards ? ` · ${result.unchangedCards} بطاقة بلا تغيير` : ''}
      </p>
      {result.errors.length ? (
        <ul className="max-h-64 overflow-auto rounded-lg border border-border p-2 text-danger">
          {result.errors.map((e, i) => (
            <li key={i}>{errorLine(e)}</li>
          ))}
        </ul>
      ) : (
        <div className="max-h-[28rem] space-y-3 overflow-auto rounded-lg border border-border p-3">
          {section('الوحدات والدروس', result.structure.flatMap(structureLines))}
          {section('المجموعات', result.decks.flatMap(deckLines))}
          {section('نقل البطاقات', result.moves.map(moveLine))}
          {section(
            'بطاقات ستُحذف',
            result.deletedCards.map((d) => `الصف ${d.rowNumber}: بطاقة من «${d.deckTitleAr}»`),
            'text-danger',
          )}
          {section(
            `مجموعات ستصبح فارغة (${EMPTY_DECK_OPTIONS[result.dryRun ? emptyDecks : (result.emptyDecks[0]?.action ?? emptyDecks)]})`,
            result.emptyDecks.map((d) => `«${d.titleAr}»`),
          )}
          {!hasChanges(result) ? <p className="text-muted">الملف مطابق للمحتوى الحالي: لا تغييرات.</p> : null}
        </div>
      )}
    </div>
  );
}
