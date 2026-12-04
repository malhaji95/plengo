'use client';

import { FileSpreadsheet, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { selectClass } from '@/components/access/scope-picker';
import { FormError } from '@/components/form-error';
import { uploadFromUrl, uploadImage } from '@/components/image-upload';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/input';
import { api, unwrap } from '@/lib/api';
import { isImageName } from '@/lib/bulk-pairs';
import { blobToDataUrl, loadFrame, renderFace, type Frame } from '@/lib/card-render';
import { fileToBase64, saveFile } from '@/lib/download';
import {
  CONCURRENCY,
  describeFace,
  errorLine,
  facePlan,
  findFile,
  FRAMES,
  IMPORT_MAX_ROWS,
  missingFiles,
  pool,
  type FrameKey,
  type ImportFace,
  type ImportResult,
  type ImportRow,
} from '@/lib/flashcard-import';
import { errorMessage } from '@/lib/use-load';
import { unzipImages } from '@/lib/zip';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const PREVIEW_CARDS = 6;

type RowState = { state: 'done' | 'failed'; message?: string };
type PreviewCard = { rowNumber: number; front: string | null; back: string | null; error?: string };

/**
 * «استيراد البطاقات من Excel»: a sheet with one row per card plus the images it names (files or a
 * ZIP); image cells may also be https links, downloaded by the API. «تحقق» validates on the server
 * and previews the first cards; «استيراد» renders every text face to PNG here (frame, font, auto
 * size), uploads the faces four at a time and creates the cards in order. Failed rows are listed and
 * can be retried; rows already imported are skipped by the API, so nothing is duplicated.
 *
 * With `deckId` (deck page) every row goes into that deck; without it (import/export page) rows
 * create or extend decks by placement and `deck_title`.
 */
export function ExcelImport({ deckId, onDone }: { deckId?: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState<File | null>(null);
  const [files, setFiles] = useState<Map<string, File>>(new Map());
  const [frameKey, setFrameKey] = useState<FrameKey>('none');
  const [customFrame, setCustomFrame] = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [preview, setPreview] = useState<PreviewCard[]>([]);
  const [viewing, setViewing] = useState<string | null>(null);
  const [states, setStates] = useState<Map<number, RowState>>(new Map());
  const [publish, setPublish] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const frames = useRef(new Map<string, Promise<Frame>>());
  const urls = useRef<string[]>([]);

  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  const objectUrl = (blob: Blob) => {
    const u = URL.createObjectURL(blob);
    urls.current.push(u);
    return u;
  };

  const format = (f: File) => (/\.csv$/i.test(f.name) ? ('csv' as const) : ('xlsx' as const));
  const missing = result ? missingFiles(result, files) : [];
  const pending = result
    ? result.rows.filter((r) => !r.alreadyImported && states.get(r.rowNumber)?.state !== 'done')
    : [];
  const failed = [...states].filter(([, s]) => s.state === 'failed');
  const ready =
    !!result &&
    result.errors.length === 0 &&
    missing.length === 0 &&
    pending.length > 0 &&
    (frameKey !== 'custom' || !!customFrame);

  function reset() {
    setResult(null);
    setPreview([]);
    setStates(new Map());
    setMessage(null);
  }

  async function pickImages(list: FileList | null) {
    if (!list?.length) return;
    setError(null);
    try {
      const picked: File[] = [];
      for (const f of Array.from(list)) {
        if (/\.zip$/i.test(f.name)) picked.push(...(await unzipImages(f, isImageName)));
        else if (isImageName(f.name)) picked.push(f);
      }
      const tooBig = picked.find((f) => f.size > MAX_IMAGE_BYTES);
      if (tooBig) return setError(`الملف ${tooBig.name} أكبر من 10 ميغابايت`);
      setFiles((prev) => new Map([...prev, ...picked.map((f) => [f.name, f] as const)]));
    } catch {
      setError('تعذرت قراءة الملفات');
    }
  }

  function frame(): Promise<Frame> {
    const key = frameKey === 'custom' ? `custom:${customFrame?.name}:${customFrame?.size}` : frameKey;
    let loaded = frames.current.get(key);
    if (!loaded) {
      const spec = FRAMES.find((f) => f.key === frameKey)!;
      loaded =
        frameKey === 'none'
          ? Promise.resolve(null)
          : frameKey === 'custom'
            ? loadFrame(customFrame!)
            : loadFrame(spec.src!);
      frames.current.set(key, loaded);
      loaded.catch(() => frames.current.delete(key));
    }
    return loaded;
  }

  /** The picture behind an image cell as a data URL (links go through the API). */
  async function imageData(image: { kind: 'file'; name: string } | { kind: 'url'; url: string }) {
    if (image.kind === 'file') return blobToDataUrl(findFile(files, image.name)!);
    const got = await unwrap(api.POST('/api/v1/admin/uploads/fetch-url', { body: { url: image.url } }));
    return `data:${got.contentType};base64,${got.contentBase64}`;
  }

  async function renderText(plan: Extract<ReturnType<typeof facePlan>, { kind: 'render' }>) {
    const image = plan.image ? await imageData(plan.image) : null;
    return renderFace({ text: plan.text, image }, await frame());
  }

  /** A face as an uploaded, processed media id. */
  async function faceMedia(face: ImportFace, name: string): Promise<string> {
    const plan = facePlan(face);
    if (plan.kind === 'file') return uploadImage('flashcard', findFile(files, plan.name)!);
    if (plan.kind === 'url') return uploadFromUrl(plan.url);
    const png = await renderText(plan);
    return uploadImage('flashcard', new File([png], name, { type: 'image/png' }));
  }

  /** A face for the preview grid: rendered PNG, the picked file, or the link itself. */
  async function facePreview(face: ImportFace): Promise<string> {
    const plan = facePlan(face);
    if (plan.kind === 'file') return objectUrl(findFile(files, plan.name)!);
    if (plan.kind === 'url') return plan.url;
    return objectUrl(await renderText(plan));
  }

  async function buildPreview(rows: ImportRow[]) {
    const cards = await pool(rows.slice(0, PREVIEW_CARDS), CONCURRENCY, async (row) => {
      try {
        return {
          rowNumber: row.rowNumber,
          front: await facePreview(row.front),
          back: row.back ? await facePreview(row.back) : null,
        };
      } catch (err) {
        return { rowNumber: row.rowNumber, front: null, back: null, error: errorMessage(err) };
      }
    });
    setPreview(cards);
  }

  async function send(
    dryRun: boolean,
    cards?: { rowNumber: number; frontMediaId: string; backMediaId: string | null }[],
  ) {
    return unwrap(
      api.POST('/api/v1/admin/flashcards/import', {
        body: {
          format: format(sheet!),
          fileName: sheet!.name,
          contentBase64: await fileToBase64(sheet!),
          dryRun,
          publish,
          ...(deckId ? { deckId } : {}),
          ...(cards ? { cards } : {}),
        },
      }),
    );
  }

  async function validate() {
    setError(null);
    reset();
    setProgress('تحقق');
    try {
      const dry = await send(true);
      setResult(dry);
      if (!dry.errors.length && !missingFiles(dry, files).length && (frameKey !== 'custom' || customFrame))
        await buildPreview(dry.rows.filter((r) => !r.alreadyImported));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setProgress(null);
    }
  }

  async function run() {
    if (!result) return;
    setError(null);
    setMessage(null);
    const todo = pending;
    const next = new Map(states);
    const cards: { rowNumber: number; frontMediaId: string; backMediaId: string | null }[] = [];
    let n = 0;
    setProgress(`0 / ${todo.length}`);
    try {
      await pool(todo, CONCURRENCY, async (row) => {
        try {
          const frontMediaId = await faceMedia(row.front, `row-${row.rowNumber}-front.png`);
          const backMediaId = row.back ? await faceMedia(row.back, `row-${row.rowNumber}-back.png`) : null;
          cards.push({ rowNumber: row.rowNumber, frontMediaId, backMediaId });
        } catch (err) {
          next.set(row.rowNumber, { state: 'failed', message: errorMessage(err) });
        }
        setProgress(`${++n} / ${todo.length}`);
      });
      if (cards.length) {
        setProgress('إنشاء البطاقات…');
        cards.sort((a, b) => a.rowNumber - b.rowNumber);
        const done = await send(false, cards);
        if (done.errors.length) {
          setResult(done);
        } else {
          for (const c of cards) next.set(c.rowNumber, { state: 'done' });
          const failedCount = [...next.values()].filter((s) => s.state === 'failed').length;
          setMessage(
            `تم إنشاء ${done.createdCardIds.length} بطاقة` +
              (done.createdDeckIds.length ? ` و${done.createdDeckIds.length} مجموعة جديدة` : '') +
              (done.skippedRows.length ? ` · تُخطّي ${done.skippedRows.length} صف مستورد سابقاً` : '') +
              (failedCount ? ` · ${failedCount} صف لم يُستورد` : ''),
          );
          onDone();
        }
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setStates(next);
      setProgress(null);
    }
  }

  async function template(fmt: 'csv' | 'xlsx') {
    const { data, response } = await api.GET('/api/v1/admin/flashcards/import/template', {
      params: { query: { format: fmt } },
      parseAs: 'blob',
    });
    if (response.ok && data) saveFile(data as Blob, response, `flashcards-template.${fmt}`);
    else setError('تعذر تنزيل القالب');
  }

  if (!open)
    return (
      <Button variant="outline" onClick={() => setOpen(true)}>
        <FileSpreadsheet className="size-4" aria-hidden />
        استيراد البطاقات من Excel
      </Button>
    );

  const busy = !!progress;
  return (
    <div className="space-y-3 rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">استيراد البطاقات من Excel</h2>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void template('xlsx')}>
            قالب Excel
          </Button>
          <Button size="sm" variant="outline" onClick={() => void template('csv')}>
            قالب CSV
          </Button>
          <Button size="sm" variant="ghost" aria-label="إغلاق" onClick={() => setOpen(false)}>
            <X className="size-4" aria-hidden />
          </Button>
        </div>
      </div>
      <p className="text-xs text-muted">
        صف لكل بطاقة. كل وجه يقبل نصاً أو صورة أو الاثنين (الصورة فوق النص)، والصورة اسم ملف ترفعه هنا أو رابط
        https مباشر (روابط Google Drive وDropbox تُحوَّل تلقائياً). الوجه الخلفي الفارغ = بطاقة بوجه واحد. حتى{' '}
        {IMPORT_MAX_ROWS} صف. الأعمدة:{' '}
        <span dir="ltr">
          {deckId
            ? ''
            : 'deck_ref, education_level_code, subject_code, unit_code, lesson_code, teacher_track_code, deck_title, '}
          order, front_text, front_image, back_text, back_image
        </span>
      </p>
      <div className="grid gap-3 md:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor="cards-sheet">ملف الجدول (xlsx أو csv)</Label>
          <input
            id="cards-sheet"
            type="file"
            accept=".xlsx,.csv"
            className="block text-sm"
            onChange={(e) => {
              setSheet(e.target.files?.[0] ?? null);
              reset();
            }}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="cards-images">الصور (عدة ملفات أو ZIP)</Label>
          <input
            id="cards-images"
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp,.zip,application/zip"
            className="block text-sm"
            onChange={(e) => void pickImages(e.target.files)}
          />
          {files.size ? <p className="text-xs text-muted">{files.size} صورة محددة</p> : null}
        </div>
        <div className="space-y-1">
          <Label htmlFor="cards-frame">إطار البطاقات النصية</Label>
          <select
            id="cards-frame"
            className={selectClass}
            value={frameKey}
            onChange={(e) => {
              setFrameKey(e.target.value as FrameKey);
              setPreview([]);
            }}
          >
            {FRAMES.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
          {frameKey === 'custom' ? (
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="صورة الإطار"
              className="block text-sm"
              onChange={(e) => {
                setCustomFrame(e.target.files?.[0] ?? null);
                setPreview([]);
              }}
            />
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" disabled={!sheet || busy} onClick={() => void validate()}>
          تحقق ومعاينة
        </Button>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} />
          نشر المجموعات بعد الاستيراد
        </label>
        <Button disabled={!ready || busy} onClick={() => void run()}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {busy && progress !== 'تحقق'
            ? `جارٍ الاستيراد ${progress}`
            : failed.length
              ? `إعادة المحاولة (${pending.length})`
              : `استيراد ${pending.length} بطاقة`}
        </Button>
      </div>

      {result ? (
        <div className="space-y-2 text-sm">
          <p>
            {result.totalRows} صف · {result.decks.length} مجموعة
            {result.skippedRows.length ? ` · ${result.skippedRows.length} مستورد سابقاً (سيُتخطّى)` : ''}
            {result.errors.length ? <span className="text-danger"> · {result.errors.length} خطأ</span> : null}
          </p>
          {missing.length ? (
            <p className="text-danger">
              صور غير مرفوعة: <span dir="ltr">{missing.join('، ')}</span>
            </p>
          ) : null}
          {result.errors.length ? (
            <ul className="max-h-48 overflow-auto rounded-lg border border-border p-2 text-danger">
              {result.errors.map((e, i) => (
                <li key={i}>{errorLine(e)}</li>
              ))}
            </ul>
          ) : null}
          {!deckId ? (
            <ul className="rounded-lg border border-border p-2">
              {result.decks.map((d) => (
                <li key={d.ref}>
                  <span dir="ltr">{d.ref}</span> · {d.titleAr} · {d.rowCount} بطاقة ·{' '}
                  {d.existingDeckId ? 'تُضاف إلى مجموعة موجودة' : 'مجموعة جديدة'}
                </li>
              ))}
            </ul>
          ) : null}
          {preview.length ? (
            <div className="space-y-1">
              <p className="font-medium">معاينة أول البطاقات</p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {preview.map((p) => (
                  <figure key={p.rowNumber} className="space-y-1 rounded-lg border border-border p-2">
                    <figcaption className="text-xs text-muted">الصف {p.rowNumber}</figcaption>
                    {p.error ? <p className="text-xs text-danger">{p.error}</p> : null}
                    <div className="flex gap-1">
                      {[p.front, p.back].map((src, i) =>
                        src ? (
                          <button
                            key={i}
                            type="button"
                            className="w-1/2"
                            aria-label={`عرض ${i ? 'الوجه الخلفي' : 'الوجه الأمامي'} للصف ${p.rowNumber}`}
                            onClick={() => setViewing(src)}
                          >
                            <img
                              src={src}
                              alt=""
                              className="aspect-[1080/1527] w-full rounded border border-border object-cover object-top"
                            />
                          </button>
                        ) : (
                          <span key={i} className="w-1/2 text-center text-xs text-muted">
                            {i ? 'بلا خلف' : ''}
                          </span>
                        ),
                      )}
                    </div>
                    {p.front ? (
                      <Button size="sm" variant="ghost" onClick={() => setViewing(p.front)}>
                        عرض
                      </Button>
                    ) : null}
                  </figure>
                ))}
              </div>
            </div>
          ) : null}
          <div className="max-h-64 overflow-auto rounded-lg border border-border">
            <table className="w-full">
              <thead className="sticky top-0 bg-surface text-muted">
                <tr>
                  <th className="p-2 text-start font-medium">الصف</th>
                  {!deckId ? <th className="p-2 text-start font-medium">المجموعة</th> : null}
                  <th className="p-2 text-start font-medium">الترتيب</th>
                  <th className="p-2 text-start font-medium">الأمامي</th>
                  <th className="p-2 text-start font-medium">الخلفي</th>
                  <th className="p-2 text-start font-medium">الحالة</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r) => {
                  const s = states.get(r.rowNumber);
                  return (
                    <tr key={r.rowNumber} className="border-t border-border">
                      <td className="p-2">{r.rowNumber}</td>
                      {!deckId ? (
                        <td className="p-2" dir="ltr">
                          {r.deckRef}
                        </td>
                      ) : null}
                      <td className="p-2">{r.position}</td>
                      <td className="p-2">{describeFace(r.front)}</td>
                      <td className="p-2">{describeFace(r.back)}</td>
                      <td className={`p-2 ${s?.state === 'failed' ? 'text-danger' : ''}`}>
                        {r.alreadyImported
                          ? 'مستورد سابقاً'
                          : s?.state === 'done'
                            ? 'تم'
                            : s?.state === 'failed'
                              ? s.message
                              : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
      {message ? <p className="text-sm text-brand">{message}</p> : null}
      <FormError message={error} />
      {viewing ? (
        <div
          role="dialog"
          aria-label="عرض البطاقة"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setViewing(null)}
        >
          <div
            className="max-h-[90vh] overflow-auto rounded-lg bg-surface p-2"
            onClick={(e) => e.stopPropagation()}
          >
            <Button size="sm" variant="ghost" aria-label="إغلاق العرض" onClick={() => setViewing(null)}>
              <X className="size-4" aria-hidden />
            </Button>
            <img src={viewing} alt="" className="w-[min(540px,85vw)]" />
          </div>
        </div>
      ) : null}
    </div>
  );
}
