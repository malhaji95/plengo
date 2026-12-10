import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import sharp from 'sharp';

/*
 * Downloading admin-supplied image links without opening the API's network to them (SSRF): https
 * only on the default port, every address the name resolves to must be public, the connection is
 * pinned to the address that was checked (no DNS rebinding), redirects are followed by hand (at most
 * three, each re-checked), and the download stops at the time and byte limits. The content must be a
 * PNG, JPEG, WebP or GIF by its magic bytes, whatever the server claims; AVIF and HEIC are converted
 * to PNG.
 */

export type FetchFailure =
  | 'bad_url'
  | 'not_https'
  | 'blocked_address'
  | 'dns'
  | 'too_many_redirects'
  | 'http_status'
  | 'too_large'
  | 'timeout'
  | 'not_image'
  | 'network';

export class UrlFetchError extends Error {
  constructor(readonly reason: FetchFailure) {
    super(reason);
  }
}

export type ImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
export type FetchedImage = { bytes: Buffer; contentType: ImageType; finalUrl: string };

export const FETCH_TIMEOUT_MS = 15_000;
export const FETCH_MAX_BYTES = 10 * 1024 * 1024;
export const FETCH_MAX_REDIRECTS = 3;

/** Private, loopback, link-local (cloud metadata), CGNAT, multicast, documentation and reserved ranges. */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(net, prefix, 'ipv6');

/** The IPv4 address embedded in an IPv4-mapped, -compatible or NAT64 IPv6 address, if any. */
function embeddedIpv4(address: string): string | null {
  const lower = address.toLowerCase();
  const dotted = /^(?:::ffff:|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (dotted) return dotted[1]!;
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (!hex) return null;
  const hi = parseInt(hex[1]!, 16);
  const lo = parseInt(hex[2]!, 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}

/** True when the address may not be fetched: anything that is not a public unicast address. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 4) return blocked.check(address, 'ipv4');
  const v4 = embeddedIpv4(address);
  if (v4) return blocked.check(v4, 'ipv4') || isBlockedAddress(v4);
  return blocked.check(address, 'ipv6');
}

/** PNG, JPEG, WebP or GIF by the first bytes; null for anything else. */
export function sniffImage(bytes: Buffer): ImageType | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 12 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP'
  )
    return 'image/webp';
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return 'image/gif';
  return null;
}

/** An AVIF or HEIC image (an ISO-BMFF `ftyp` box with an image brand). */
export function isHeif(bytes: Buffer): boolean {
  if (bytes.length < 12 || bytes.toString('latin1', 4, 8) !== 'ftyp') return false;
  return ['avif', 'avis', 'heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1'].includes(
    bytes.toString('latin1', 8, 12),
  );
}

/**
 * Share links of Google Drive and Dropbox turned into direct downloads; other links unchanged.
 * Drive: /file/d/{id}/view, /open?id=, /uc?id= → /uc?export=download&id={id}. Dropbox: dl=1.
 */
export function directImageUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return input.trim();
  }
  const host = url.hostname.toLowerCase();
  if (host === 'drive.google.com' || host === 'docs.google.com') {
    const id =
      /\/file\/d\/([\w-]+)/.exec(url.pathname)?.[1] ??
      (/^\/(open|uc)$/.test(url.pathname) ? url.searchParams.get('id') : null);
    if (id) return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`;
  }
  if (host === 'dropbox.com' || host === 'www.dropbox.com') {
    url.searchParams.delete('raw');
    url.searchParams.set('dl', '1');
    url.protocol = 'https:';
    return url.toString();
  }
  return url.toString();
}

export type FetchOptions = {
  /** Tests only: allow http, any port and loopback addresses (a local test server); other blocked ranges stay blocked. */
  allowInsecureForTests?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
  resolve?: (host: string) => Promise<string[]>;
};

const defaultResolve = async (host: string) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

type Checked = { url: URL; address: string };

async function check(raw: string, opts: FetchOptions): Promise<Checked> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UrlFetchError('bad_url');
  }
  const insecure = !!opts.allowInsecureForTests;
  if (url.protocol !== 'https:' && !(insecure && url.protocol === 'http:'))
    throw new UrlFetchError('not_https');
  if (url.username || url.password) throw new UrlFetchError('bad_url');
  if (url.port && !insecure) throw new UrlFetchError('bad_url');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (isIP(host)) addresses = [host];
  else {
    try {
      addresses = await (opts.resolve ?? defaultResolve)(host);
    } catch {
      throw new UrlFetchError('dns');
    }
  }
  if (!addresses.length) throw new UrlFetchError('dns');
  // Every address must be public, so a name with one private record cannot be used to reach it.
  const loopback = (a: string) => a === '::1' || a.startsWith('127.');
  if (addresses.some((a) => isBlockedAddress(a) && !(insecure && loopback(a))))
    throw new UrlFetchError('blocked_address');
  return { url, address: addresses[0]! };
}

function once(
  target: Checked,
  deadline: number,
  maxBytes: number,
): Promise<{ status: number; location: string | null; bytes: Buffer | null }> {
  return new Promise((resolve, reject) => {
    const pinned: LookupFunction = (_host, options, callback) => {
      const family = isIP(target.address);
      if (options.all) callback(null, [{ address: target.address, family }]);
      else callback(null, target.address, family);
    };
    const client = target.url.protocol === 'https:' ? https : http;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new UrlFetchError('timeout'));
    const req = client.request(
      target.url,
      {
        method: 'GET',
        lookup: pinned,
        agent: false,
        headers: { accept: 'image/*', 'user-agent': 'PlengoImageFetcher/1.0' },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, location: res.headers.location ?? null, bytes: null });
        }
        if (status !== 200) {
          res.resume();
          return resolve({ status, location: null, bytes: null });
        }
        const declared = Number(res.headers['content-length'] ?? 0);
        if (declared > maxBytes) {
          res.destroy();
          return reject(new UrlFetchError('too_large'));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            req.destroy();
            reject(new UrlFetchError('too_large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ status, location: null, bytes: Buffer.concat(chunks) }));
        res.on('error', () => reject(new UrlFetchError('network')));
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      reject(new UrlFetchError('timeout'));
    }, remaining);
    req.on('close', () => clearTimeout(timer));
    req.on('error', (err) => reject(err instanceof UrlFetchError ? err : new UrlFetchError('network')));
    req.end();
  });
}

/** Downloads an image from an admin-supplied link within the limits above. */
export async function fetchImage(rawUrl: string, opts: FetchOptions = {}): Promise<FetchedImage> {
  const deadline = Date.now() + (opts.timeoutMs ?? FETCH_TIMEOUT_MS);
  const maxBytes = opts.maxBytes ?? FETCH_MAX_BYTES;
  let current = directImageUrl(rawUrl);
  for (let hop = 0; hop <= FETCH_MAX_REDIRECTS; hop++) {
    const target = await check(current, opts);
    const res = await once(target, deadline, maxBytes);
    if (res.location) {
      if (hop === FETCH_MAX_REDIRECTS) throw new UrlFetchError('too_many_redirects');
      current = new URL(res.location, target.url).toString();
      continue;
    }
    if (!res.bytes) throw new UrlFetchError('http_status');
    const contentType = sniffImage(res.bytes);
    if (contentType) return { bytes: res.bytes, contentType, finalUrl: target.url.toString() };
    // AVIF/HEIC (common on image hosts and iPhones): converted to PNG, which every step after accepts.
    if (!isHeif(res.bytes)) throw new UrlFetchError('not_image');
    try {
      const png = await sharp(res.bytes, { limitInputPixels: 40_000_000 }).rotate().png().toBuffer();
      return { bytes: png, contentType: 'image/png', finalUrl: target.url.toString() };
    } catch {
      throw new UrlFetchError('not_image');
    }
  }
  throw new UrlFetchError('too_many_redirects');
}
