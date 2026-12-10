import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mediaFiles } from '@plengo/db';
import {
  directImageUrl,
  fetchImage,
  isBlockedAddress,
  sniffImage,
  isHeif,
  UrlFetchError,
  type FetchOptions,
} from '../src/lib/safe-fetch.js';
import { readXlsx, toCsv, xlsxSheetNames } from '../src/lib/tabular.js';
import { readFace } from '../src/services/flashcard-import-service.js';
import { body, createTestApp, enrolledAdminSession, levelId, type TestContext } from './helpers.js';

/*
 * Flashcards from Excel: the guarded image-link download (SSRF) and the import itself.
 */

let png: Buffer;
let gif: Buffer;
let avif: Buffer;
let server: Server;
let base: string;
const big = Buffer.alloc(11 * 1024 * 1024, 1);

beforeAll(async () => {
  png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#3366cc' } })
    .png()
    .toBuffer();
  gif = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#cc0000' } })
    .gif()
    .toBuffer();
  avif = await sharp({ create: { width: 30, height: 40, channels: 3, background: '#22aa55' } })
    .avif()
    .toBuffer();
  server = createServer((req, res) => {
    const path = req.url ?? '/';
    if (path === '/card.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(png);
    if (path === '/photo.avif') return res.writeHead(200, { 'content-type': 'image/avif' }).end(avif);
    if (path === '/anim.gif') return res.writeHead(200, { 'content-type': 'image/gif' }).end(gif);
    // Wrong content type in the header does not matter; the bytes decide.
    if (path === '/octet') return res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(png);
    if (path === '/page.html')
      return res.writeHead(200, { 'content-type': 'text/html' }).end('<html></html>');
    if (path === '/big-declared')
      return res.writeHead(200, { 'content-length': String(big.length) }).end(big);
    if (path === '/big-chunked') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.write(png);
      return res.end(big);
    }
    if (path === '/hop1') return res.writeHead(302, { location: '/hop2' }).end();
    if (path === '/hop2') return res.writeHead(301, { location: '/card.png' }).end();
    if (path === '/loop') return res.writeHead(302, { location: '/loop' }).end();
    if (path === '/to-metadata')
      return res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }).end();
    if (path === '/to-private') return res.writeHead(302, { location: 'http://10.0.0.5/x.png' }).end();
    if (path === '/slow') return setTimeout(() => res.end(png), 2000);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const local: FetchOptions = { allowInsecureForTests: true };
async function reason(p: Promise<unknown>) {
  try {
    await p;
    return 'ok';
  } catch (err) {
    return err instanceof UrlFetchError ? err.reason : String(err);
  }
}

describe('guarded image download', () => {
  it('blocks private, loopback, link-local and other non-public addresses', () => {
    for (const a of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fe80::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '::ffff:a9fe:a9fe',
      '64:ff9b::10.0.0.1',
      'not-an-ip',
    ])
      expect(isBlockedAddress(a), a).toBe(true);
    for (const a of ['8.8.8.8', '142.250.74.46', '172.32.0.1', '2a00:1450:4001:82b::200e', '::ffff:8.8.8.8'])
      expect(isBlockedAddress(a), a).toBe(false);
  });

  it('recognises images by their bytes', () => {
    expect(sniffImage(png)).toBe('image/png');
    expect(sniffImage(gif)).toBe('image/gif');
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('image/webp');
    expect(sniffImage(Buffer.from('<html>'))).toBeNull();
    expect(isHeif(avif)).toBe(true);
    expect(isHeif(png)).toBe(false);
  });

  it('converts an AVIF link to PNG', async () => {
    const got = await fetchImage(`${base}/photo.avif`, local);
    expect(got.contentType).toBe('image/png');
    expect(sniffImage(got.bytes)).toBe('image/png');
    expect(await sharp(got.bytes).metadata()).toMatchObject({ width: 30, height: 40 });
  });

  it('takes a link written alone in a text column as the face image', () => {
    const fail = () => {
      throw new Error('no error expected');
    };
    expect(readFace('  https://host.test/p/card.avif ', '', fail, 'back')).toEqual({
      text: null,
      image: 'https://host.test/p/card.avif',
      imageSource: 'url',
      imageUrl: 'https://host.test/p/card.avif',
    });
    // A link inside a sentence stays text.
    expect(readFace('انظر https://host.test/a.png', '', fail, 'back')?.text).toBe(
      'انظر https://host.test/a.png',
    );
  });

  it('turns Google Drive and Dropbox share links into direct downloads', () => {
    const drive = 'https://drive.google.com/uc?export=download&id=1AbC-d_E';
    expect(directImageUrl('https://drive.google.com/file/d/1AbC-d_E/view?usp=sharing')).toBe(drive);
    expect(directImageUrl('https://drive.google.com/file/d/1AbC-d_E/view?usp=drive_link')).toBe(drive);
    expect(directImageUrl('https://drive.google.com/open?id=1AbC-d_E')).toBe(drive);
    expect(directImageUrl('https://drive.google.com/uc?id=1AbC-d_E&export=view')).toBe(drive);
    expect(directImageUrl('https://www.dropbox.com/s/abc123/card.png?dl=0')).toBe(
      'https://www.dropbox.com/s/abc123/card.png?dl=1',
    );
    expect(directImageUrl('https://www.dropbox.com/scl/fi/xyz/card.png?rlkey=k1&dl=0')).toBe(
      'https://www.dropbox.com/scl/fi/xyz/card.png?rlkey=k1&dl=1',
    );
    expect(directImageUrl('https://example.com/a.png?x=1')).toBe('https://example.com/a.png?x=1');
  });

  it('refuses non-https links, credentials, ports and names that resolve to private addresses', async () => {
    expect(await reason(fetchImage('http://example.com/a.png'))).toBe('not_https');
    expect(await reason(fetchImage('ftp://example.com/a.png'))).toBe('not_https');
    expect(await reason(fetchImage('not a url'))).toBe('bad_url');
    expect(await reason(fetchImage('https://user:pw@example.com/a.png'))).toBe('bad_url');
    expect(await reason(fetchImage('https://example.com:8443/a.png'))).toBe('bad_url');
    expect(await reason(fetchImage('https://169.254.169.254/latest/meta-data'))).toBe('blocked_address');
    expect(await reason(fetchImage('https://[::1]/a.png'))).toBe('blocked_address');
    const resolve = async (host: string) => (host === 'evil.test' ? ['93.184.216.34', '10.0.0.7'] : []);
    expect(await reason(fetchImage('https://evil.test/a.png', { resolve }))).toBe('blocked_address');
    expect(await reason(fetchImage('https://nothing.test/a.png', { resolve }))).toBe('dns');
  });

  it('downloads from a test server, following at most three redirects and re-checking each', async () => {
    const ok = await fetchImage(`${base}/hop1`, local);
    expect(ok.contentType).toBe('image/png');
    expect(ok.bytes.equals(png)).toBe(true);
    expect((await fetchImage(`${base}/octet`, local)).contentType).toBe('image/png');
    expect(await reason(fetchImage(`${base}/loop`, local))).toBe('too_many_redirects');
    expect(await reason(fetchImage(`${base}/to-metadata`, local))).toBe('blocked_address');
    expect(await reason(fetchImage(`${base}/to-private`, local))).toBe('blocked_address');
  });

  it('stops at the size and time limits and refuses what is not an image', async () => {
    expect(await reason(fetchImage(`${base}/big-declared`, local))).toBe('too_large');
    expect(await reason(fetchImage(`${base}/big-chunked`, local))).toBe('too_large');
    expect(await reason(fetchImage(`${base}/page.html`, local))).toBe('not_image');
    expect(await reason(fetchImage(`${base}/missing.png`, local))).toBe('http_status');
    expect(await reason(fetchImage(`${base}/slow`, { ...local, timeoutMs: 300 }))).toBe('timeout');
  });
});

// ---------------------------------------------------------------------------------------------

let t: TestContext;
let admin: Record<string, string>;
beforeAll(async () => {
  t = await createTestApp({ fetchImage: (url) => fetchImage(url, local) });
  admin = (await enrolledAdminSession(t)).headers;
});
afterAll(async () => {
  await t.close();
});

type Json = Record<string, unknown>;
async function adminCall<T = Json>(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const res = await t.app.inject({
    method,
    url: `/api/v1/admin${url}`,
    headers: admin,
    ...(payload ? { payload } : {}),
  });
  return { status: res.statusCode, ...body<T>(res) };
}

describe('images from links', () => {
  it('stores a linked image through the media pipeline (GIF as PNG)', async () => {
    for (const [path, mime] of [
      ['/card.png', 'image/png'],
      ['/anim.gif', 'image/png'],
    ] as const) {
      const res = await adminCall<{ id: string; status: string; kind: string }>('POST', '/uploads/from-url', {
        url: `${base}${path}`,
      });
      expect(res.status, JSON.stringify(res.error)).toBe(200);
      expect(res.data).toMatchObject({ status: 'pending', kind: 'flashcard' });
      await t.queue.drain(t.c.jobHandlers);
      const media = await adminCall<{ status: string; width: number }>('GET', `/uploads/${res.data.id}`);
      expect(media.data.status).toBe('ready');
      const [row] = await t.c.db.select().from(mediaFiles).where(eq(mediaFiles.id, res.data.id));
      expect(row!.mimeType).toBe(mime);
      expect(row!.variants.full).toBeDefined();
    }
  });

  it('returns the bytes for composing in the browser', async () => {
    const res = await adminCall<{ contentType: string; contentBase64: string; size: number }>(
      'POST',
      '/uploads/fetch-url',
      { url: `${base}/card.png` },
    );
    expect(res.status).toBe(200);
    expect(res.data.contentType).toBe('image/png');
    expect(Buffer.from(res.data.contentBase64, 'base64').equals(png)).toBe(true);
  });

  it('answers refused links with IMAGE_URL_FAILED', async () => {
    for (const url of [`${base}/page.html`, `${base}/to-metadata`, `${base}/big-declared`]) {
      const res = await adminCall('POST', '/uploads/from-url', { url });
      expect(res.status).toBe(422);
      expect(res.error).toMatchObject({ code: 'IMAGE_URL_FAILED', message: 'تعذّر تحميل الصورة من الرابط' });
    }
  });

  it('uses the strict guard outside tests and is admin-only', async () => {
    const strict = await createTestApp();
    try {
      const a = (await enrolledAdminSession(strict)).headers;
      const res = await strict.app.inject({
        method: 'POST',
        url: '/api/v1/admin/uploads/from-url',
        headers: a,
        payload: { url: `${base}/card.png` },
      });
      expect(res.statusCode).toBe(422);
      expect(body(res).error).toMatchObject({ code: 'IMAGE_URL_FAILED', details: { reason: 'not_https' } });
      const anonymous = await strict.app.inject({
        method: 'POST',
        url: '/api/v1/admin/uploads/fetch-url',
        payload: { url: 'https://example.com/a.png' },
      });
      expect(anonymous.statusCode).toBe(401);
    } finally {
      await strict.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------

const slug = (p: string) => `${p}-${randomUUID().slice(0, 8)}`;

async function image() {
  const id = randomUUID();
  const variants = {
    full: { key: `test/flashcard/${id}/full.webp`, width: 1080, height: 1527, size: 10 },
    thumb: { key: `test/flashcard/${id}/thumb.webp`, width: 360, height: 509, size: 5 },
  };
  for (const v of Object.values(variants))
    await t.storage.put('private', v.key, Buffer.from('img'), 'image/webp');
  await t.c.db.insert(mediaFiles).values({
    id,
    bucket: 'private',
    storageKey: `test/flashcard/${id}/original`,
    kind: 'flashcard',
    mimeType: 'image/png',
    originalSize: 100,
    variants,
    status: 'ready',
  });
  return id;
}

async function world() {
  const subject = (
    await adminCall<{ id: string; code: string }>('POST', '/subjects', {
      educationLevelId: await levelId(t, 'grade-12'),
      code: slug('phys'),
      nameAr: 'الفيزياء',
    })
  ).data;
  const unit = (
    await adminCall<{ id: string; code: string }>('POST', '/units', {
      subjectId: subject.id,
      code: slug('u'),
      titleAr: 'الميكانيك',
    })
  ).data;
  const lesson = (
    await adminCall<{ id: string; code: string }>('POST', '/lessons', {
      subjectId: subject.id,
      unitId: unit.id,
      code: slug('l'),
      titleAr: 'قوانين نيوتن (استيراد)',
    })
  ).data;
  return { subject, unit, lesson };
}

const HEADER = [
  'deck_ref',
  'education_level_code',
  'subject_code',
  'unit_code',
  'lesson_code',
  'teacher_track_code',
  'deck_title',
  'order',
  'front_text',
  'front_image',
  'back_text',
  'back_image',
];

type ImportResult = {
  decks: { ref: string; titleAr: string; existingDeckId: string | null; rowCount: number }[];
  rows: {
    rowNumber: number;
    deckRef: string;
    position: number;
    front: { text: string | null; image: string | null; imageSource: string | null; imageUrl: string | null };
    back: { text: string | null; image: string | null; imageSource: string | null } | null;
    alreadyImported: boolean;
  }[];
  requiredImages: string[];
  errors: { rowNumber: number; field: string | null; message: string }[];
  createdDeckIds: string[];
  createdCardIds: string[];
  skippedRows: number[];
};

const send = (rows: string[][], extra: Json, header = HEADER) =>
  adminCall<ImportResult>('POST', '/flashcards/import', {
    format: 'csv',
    fileName: 'cards.csv',
    contentBase64: toCsv({ header, rows }).toString('base64'),
    ...extra,
  });

describe('flashcard import from Excel', () => {
  it('validates, creates decks by placement, skips imported rows on retry and publishes', async () => {
    const w = await world();
    const place = ['grade-12', w.subject.code, w.unit.code, w.lesson.code, ''];
    const rows = [
      ['newton', ...place, 'قوانين نيوتن (استيراد)', '2', 'ما **القوة**؟', '', 'F = m × a', ''],
      ['newton', ...place, '', '1', '', 'newton.png', 'إسحاق نيوتن', ''],
      ['newton', ...place, '', '', '', 'https://drive.google.com/file/d/ID1/view?usp=sharing', '', ''],
      [
        'summary',
        'grade-12',
        w.subject.code,
        w.unit.code,
        '',
        '',
        'ملخص الوحدة',
        '',
        'سؤال',
        'q.jpg',
        'جواب',
        'a.webp',
      ],
    ];
    const dry = await send(rows, { dryRun: true });
    expect(dry.status, JSON.stringify(dry.error)).toBe(200);
    expect(dry.data.errors).toEqual([]);
    expect(dry.data.decks.map((d) => [d.ref, d.titleAr, d.existingDeckId, d.rowCount])).toEqual([
      ['newton', 'قوانين نيوتن (استيراد)', null, 3],
      ['summary', 'ملخص الوحدة', null, 1],
    ]);
    // `order` first, then rows without one in sheet order.
    expect(dry.data.rows.map((r) => [r.rowNumber, r.deckRef, r.position])).toEqual([
      [3, 'newton', 1],
      [2, 'newton', 2],
      [4, 'newton', 3],
      [5, 'summary', 1],
    ]);
    const urlRow = dry.data.rows.find((r) => r.rowNumber === 4)!;
    expect(urlRow.front).toMatchObject({
      text: null,
      imageSource: 'url',
      imageUrl: 'https://drive.google.com/uc?export=download&id=ID1',
    });
    expect(urlRow.back).toBeNull();
    expect(dry.data.rows.find((r) => r.rowNumber === 2)!.front).toMatchObject({
      text: 'ما **القوة**؟',
      imageSource: null,
    });
    expect(dry.data.requiredImages.sort()).toEqual(['a.webp', 'newton.png', 'q.jpg']);

    const broken = await send(
      [
        ...rows,
        ['newton', ...place, '', '1', 'مكرر', '', '', ''],
        ['newton', ...place, '', 'x', '', '', 'خلف فقط', ''],
        ['newton', ...place, '', '', 'نص', 'http://example.com/a.png', '', ''],
        ['newton', ...place, '', '', 'نص', 'photo.bmp', '', ''],
        ['other', 'grade-12', w.subject.code, '', 'nope', '', 'ت', '', 'نص', '', '', ''],
        ['', 'grade-12', w.subject.code, '', '', '', '', '', 'نص', '', '', ''],
      ],
      { dryRun: true },
    );
    expect(broken.data.errors.map((e) => [e.rowNumber, e.field])).toEqual([
      [6, 'order'],
      [7, 'order'],
      [7, 'front_text'],
      [8, 'front_image'],
      [9, 'front_image'],
      [10, 'lesson_code'],
      [11, 'deck_ref'],
    ]);
    expect(broken.data.errors.find((e) => e.rowNumber === 7 && e.field === 'front_text')!.message).toBe(
      'الوجه الأمامي مطلوب: نص أو صورة',
    );
    expect(broken.data.errors.find((e) => e.rowNumber === 8)!.message).toBe(
      'رابط الصورة يجب أن يبدأ بـ https://',
    );

    // The admin rendered and uploaded every face but one row failed: only the rest are created.
    const faces = new Map<number, { frontMediaId: string; backMediaId: string | null }>();
    for (const r of dry.data.rows)
      faces.set(r.rowNumber, { frontMediaId: await image(), backMediaId: r.back ? await image() : null });
    const cards = (skip: number[]) =>
      [...faces].filter(([n]) => !skip.includes(n)).map(([rowNumber, f]) => ({ rowNumber, ...f }));

    const first = await send(rows, { dryRun: false, cards: cards([2]) });
    expect(first.status, JSON.stringify(first.error)).toBe(200);
    expect(first.data.errors).toEqual([]);
    expect(first.data.createdDeckIds).toHaveLength(2);
    expect(first.data.createdCardIds).toHaveLength(3);
    const newtonId = first.data.createdDeckIds[0]!;
    const deck = await adminCall<{ status: string; lessonId: string; titleAr: string }>(
      'GET',
      `/decks/${newtonId}`,
    );
    expect(deck.data).toMatchObject({
      status: 'draft',
      lessonId: w.lesson.id,
      titleAr: 'قوانين نيوتن (استيراد)',
    });

    // Retry with the same file: the deck is found by placement and title, done rows are skipped.
    const again = await send(rows, { dryRun: true });
    expect(again.data.decks.map((d) => d.existingDeckId)).toEqual(first.data.createdDeckIds);
    expect(again.data.skippedRows).toEqual([3, 4, 5]);
    const retry = await send(rows, { dryRun: false, cards: cards([]), publish: true });
    expect(retry.status, JSON.stringify(retry.error)).toBe(200);
    expect(retry.data.createdDeckIds).toEqual([]);
    expect(retry.data.createdCardIds).toHaveLength(1);
    const list = await adminCall<{ front: { mediaId: string }; back: { mediaId: string } | null }[]>(
      'GET',
      `/decks/${newtonId}/cards`,
    );
    expect(list.data.map((c) => c.front.mediaId)).toEqual([
      faces.get(3)!.frontMediaId,
      faces.get(4)!.frontMediaId,
      faces.get(2)!.frontMediaId,
    ]);
    expect(list.data[1]!.back).toBeNull();
    const published = await adminCall<{ status: string }>('GET', `/decks/${newtonId}`);
    expect(published.data.status).toBe('published');

    // A real run whose media are not ready or do not match the faces creates nothing.
    const pending = randomUUID();
    const bad = await send(
      [['x', 'grade-12', w.subject.code, '', '', '', 'ثالثة', '', 'نص', '', 'خلف', '']],
      { dryRun: false, cards: [{ rowNumber: 2, frontMediaId: pending, backMediaId: null }] },
    );
    expect(bad.data.errors.map((e) => e.field)).toEqual(['back_image']);
    expect(bad.data.createdCardIds).toEqual([]);
  });

  it('imports into the deck of a deck page, ignoring placement columns', async () => {
    const w = await world();
    const deck = (
      await adminCall<{ id: string }>('POST', '/decks', { subjectId: w.subject.id, titleAr: 'مجموعة يدوية' })
    ).data;
    const header = ['front_text', 'back_text', 'subject_code'];
    const rows = [
      ['وجه 1', 'خلف 1', 'unknown-code'],
      ['وجه 2', '', ''],
    ];
    const dry = await send(rows, { dryRun: true, deckId: deck.id }, header);
    expect(dry.status, JSON.stringify(dry.error)).toBe(200);
    expect(dry.data.errors).toEqual([]);
    expect(dry.data.decks).toMatchObject([{ ref: 'deck', titleAr: 'مجموعة يدوية', existingDeckId: deck.id }]);
    const cards = [
      { rowNumber: 2, frontMediaId: await image(), backMediaId: await image() },
      { rowNumber: 3, frontMediaId: await image(), backMediaId: null },
    ];
    const done = await send(rows, { dryRun: false, deckId: deck.id, cards }, header);
    expect(done.data.createdCardIds).toHaveLength(2);
    expect(done.data.createdDeckIds).toEqual([]);
    const missing = await send(rows, { dryRun: true, deckId: randomUUID() }, header);
    expect(missing.status).toBe(404);
  });

  it('refuses sheets without the needed columns or with too many rows', async () => {
    const noFront = await send([['a']], { dryRun: true }, ['deck_title']);
    expect(noFront.status).toBe(400);
    const many = Array.from({ length: 501 }, (_, i) => ['d', 'grade-12', 's', '', '', '', 't', '', `${i}`]);
    const tooMany = await send(many, { dryRun: true }, HEADER.slice(0, 9));
    expect(tooMany.status).toBe(400);
    expect(tooMany.error).toMatchObject({ details: { reason: 'too_many' } });
  });

  it('serves the templates: XLSX with an «تعليمات» sheet, CSV with example rows', async () => {
    const xlsx = await t.app.inject({
      method: 'GET',
      url: '/api/v1/admin/flashcards/import/template?format=xlsx',
      headers: admin,
    });
    expect(xlsx.statusCode).toBe(200);
    const bytes = xlsx.rawPayload;
    const sheet = readXlsx(bytes);
    expect(sheet[0]).toEqual(HEADER);
    expect(sheet).toHaveLength(5);
    expect(xlsxSheetNames(bytes)).toEqual(['cards', 'تعليمات']);
    const csv = await t.app.inject({
      method: 'GET',
      url: '/api/v1/admin/flashcards/import/template?format=csv',
      headers: admin,
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-disposition']).toContain('flashcards-template.csv');
    expect(csv.body).toContain('front_image');
  });
});
