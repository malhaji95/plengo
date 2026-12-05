/* global require, __dirname, document, console */
/* eslint-disable @typescript-eslint/no-require-imports -- a plain Node script (CommonJS) */
/**
 * Builds plengo_admin_guide_ar.pdf from plengo_admin_guide_ar.html (A4, Chromium via Playwright).
 * Two passes: the first PDF is searched (pdftotext, poppler-utils) for the hidden ZQSnnQZ markers in
 * each chapter heading to fill the page numbers of the table of contents; the second is the result.
 *   node docs/admin-guide/build-pdf.cjs
 */
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = __dirname;
const htmlPath = path.join(dir, 'plengo_admin_guide_ar.html');
const pdfPath = path.join(dir, 'plengo_admin_guide_ar.pdf');

async function render(browser, out) {
  const page = await browser.newPage();
  await page.goto('file://' + htmlPath, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: out, format: 'A4', printBackground: true, preferCSSPageSize: true });
  await page.close();
}

function sectionPages(pdf) {
  const text = execFileSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8', maxBuffer: 64e6 });
  const pages = {};
  text.split('\f').forEach((pageText, i) => {
    for (const m of pageText.matchAll(/ZQS(\d\d)QZ/g)) pages[m[1]] ??= i + 1;
  });
  return pages;
}

(async () => {
  const browser = await chromium.launch();
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'guide-')), 'pass1.pdf');
  await render(browser, tmp);
  const pages = sectionPages(tmp);
  let html = fs.readFileSync(htmlPath, 'utf8');
  html = html.replace(/(<span class="pn" data-s="(\d\d)">)[^<]*(<\/span>)/g, (all, open, s, close) =>
    pages[s] ? `${open}${pages[s]}${close}` : all,
  );
  fs.writeFileSync(htmlPath, html);
  await render(browser, pdfPath);
  const check = sectionPages(pdfPath);
  const moved = Object.keys(pages).filter((s) => pages[s] !== check[s]);
  await browser.close();
  console.log('sections:', JSON.stringify(check));
  if (moved.length) console.log('page numbers moved in pass 2, run again:', moved.join(','));
})();
