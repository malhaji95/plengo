import { CARD, cardTextHtml, fitCard, frameSlice, IMAGE_GAP, IMAGE_SHARE } from '@/lib/flashcard-import';

/*
 * Renders a text face to PNG in the browser, matching the cards the owner made by hand: 1080×1527,
 * the deck's frame behind (a 9-slice border image, so a taller card stretches the edges and keeps
 * the corners), Montserrat Arabic, right-to-left with Latin runs isolated, centred, auto-sized text.
 */

export type Frame = { src: string; width: number } | null;

let fontCss: Promise<string> | null = null;

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** The two weights the cards use, embedded once (html-to-image then skips scanning the page CSS). */
function fontEmbedCss(): Promise<string> {
  fontCss ??= (async () => {
    const face = async (file: string, weight: number) => {
      const res = await fetch(`/fonts/${file}`);
      if (!res.ok) throw new Error('font');
      const url = await dataUrl(await res.blob());
      return `@font-face{font-family:'Montserrat Arabic';src:url(${url}) format('opentype');font-weight:${weight};}`;
    };
    const css = (
      await Promise.all([face('MontserratArabic-Medium.otf', 500), face('MontserratArabic-Bold.otf', 700)])
    ).join('');
    await Promise.all([
      document.fonts.load("500 40px 'Montserrat Arabic'"),
      document.fonts.load("700 40px 'Montserrat Arabic'"),
    ]);
    return css;
  })().catch((err: unknown) => {
    fontCss = null;
    throw err;
  });
  return fontCss;
}

/** A frame image (public path, or a picked file) as a data URL with its width. */
export async function loadFrame(source: string | Blob): Promise<Frame> {
  const src =
    typeof source === 'string' ? await dataUrl(await (await fetch(source)).blob()) : await dataUrl(source);
  const img = new Image();
  img.src = src;
  await img.decode();
  return { src, width: img.naturalWidth };
}

export const blobToDataUrl = dataUrl;

/** One face (text, optionally with an image above it) as a PNG blob. */
export async function renderFace(face: { text: string; image: string | null }, frame: Frame): Promise<Blob> {
  const fontEmbedCSS = await fontEmbedCss();
  const { toBlob } = await import('html-to-image');

  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-20000px;top:0;pointer-events:none;';
  const card = document.createElement('div');
  const inner = CARD.width - 2 * CARD.side;
  card.dir = 'rtl';
  card.style.cssText = [
    `width:${CARD.width}px`,
    `height:${CARD.height}px`,
    'box-sizing:border-box',
    'display:flex',
    'flex-direction:column',
    'align-items:center',
    'justify-content:center',
    'background:#ffffff',
    'color:#1b1b1f',
    "font-family:'Montserrat Arabic',sans-serif",
    'font-weight:500',
    'text-align:center',
    'overflow:hidden',
  ].join(';');
  if (frame) {
    const s = frameSlice(frame.width);
    card.style.borderStyle = 'solid';
    card.style.borderWidth = `${CARD.top}px ${CARD.side}px ${CARD.bottom}px`;
    card.style.borderImageSource = `url("${frame.src}")`;
    card.style.borderImageSlice = `${s.top} ${s.side} ${s.bottom} ${s.side} fill`;
    card.style.borderImageRepeat = 'stretch';
  } else {
    card.style.padding = `${CARD.top}px ${CARD.side}px ${CARD.bottom}px`;
  }

  let reserved = 0;
  if (face.image) {
    const img = document.createElement('img');
    img.src = face.image;
    await img.decode();
    const maxH = (CARD.height - CARD.top - CARD.bottom) * IMAGE_SHARE;
    const scale = Math.min(inner / img.naturalWidth, maxH / img.naturalHeight, 1.5);
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    img.style.cssText = `width:${w}px;height:${h}px;object-fit:contain;flex:none;margin-bottom:${IMAGE_GAP}px;border-radius:16px;`;
    card.appendChild(img);
    reserved = h + IMAGE_GAP;
  }
  const text = document.createElement('div');
  text.style.cssText = `width:${inner}px;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.55;flex:none;`;
  text.innerHTML = cardTextHtml(face.text);
  card.appendChild(text);
  host.appendChild(card);
  document.body.appendChild(host);
  try {
    const { fontSize, height } = fitCard((size) => {
      text.style.fontSize = `${size}px`;
      return text.scrollHeight;
    }, reserved);
    text.style.fontSize = `${fontSize}px`;
    card.style.height = `${height}px`;
    const blob = await toBlob(card, {
      width: CARD.width,
      height,
      pixelRatio: 1,
      fontEmbedCSS,
      cacheBust: false,
      backgroundColor: '#ffffff',
    });
    if (!blob) throw new Error('render');
    return blob;
  } finally {
    host.remove();
  }
}
