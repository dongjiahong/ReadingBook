import type * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

export type PdfMarginCropMode = 'off' | 'auto' | 'manual';

export type PdfLandscapeLayout = 'single' | 'double';

export interface PdfMarginCropConfig {
  mode: PdfMarginCropMode;
  /** Manual horizontal crop per side (0 ~ 0.25). */
  manualPercent: number;
  /** Display width ratio in portrait mode (0.75 ~ 1.0, default 1.0). */
  portraitWidthRatio: number;
  /** Display width ratio in landscape single-page mode (0.45 ~ 1.0, default 0.68). */
  landscapeWidthRatio: number;
  /** Landscape layout mode: single centered page or 2-page spread. */
  landscapeLayout: PdfLandscapeLayout;
}

export interface PdfPageCropInsets {
  /** Fraction of full page width cropped from left (0 ~ 0.28). */
  left: number;
  /** Fraction of full page width cropped from right (0 ~ 0.28). */
  right: number;
}

export interface PdfAutoCropResult {
  odd: PdfPageCropInsets;
  even: PdfPageCropInsets;
  asymmetric: boolean;
}

export const ZERO_CROP_INSETS: PdfPageCropInsets = { left: 0, right: 0 };

const CROP_CFG_PREFIX = 'rb:pdf-crop-cfg:v1:';
const AUTO_CROP_CACHE_PREFIX = 'rb:pdf-autocrop:v1:';

const SAFETY_MARGIN = 0.018;
const MAX_SINGLE_SIDE_CROP = 0.28;
const MAX_TOTAL_CROP = 0.46;

export function loadPdfMarginCropConfig(
  bookId: string,
  defaultMode: PdfMarginCropMode = 'auto'
): PdfMarginCropConfig {
  try {
    const raw = window.localStorage.getItem(`${CROP_CFG_PREFIX}${bookId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PdfMarginCropConfig>;
      const mode: PdfMarginCropMode =
        parsed.mode === 'off' || parsed.mode === 'auto' || parsed.mode === 'manual'
          ? parsed.mode
          : defaultMode;
      const manualPercent =
        typeof parsed.manualPercent === 'number' && Number.isFinite(parsed.manualPercent)
          ? Math.max(0, Math.min(0.25, parsed.manualPercent))
          : 0.08;
      const portraitWidthRatio =
        typeof parsed.portraitWidthRatio === 'number' &&
        Number.isFinite(parsed.portraitWidthRatio)
          ? Math.max(0.75, Math.min(1, parsed.portraitWidthRatio))
          : 1;
      const landscapeWidthRatio =
        typeof parsed.landscapeWidthRatio === 'number' &&
        Number.isFinite(parsed.landscapeWidthRatio)
          ? Math.max(0.45, Math.min(1, parsed.landscapeWidthRatio))
          : 0.68;
      const landscapeLayout: PdfLandscapeLayout =
        parsed.landscapeLayout === 'double' ? 'double' : 'single';
      return {
        mode,
        manualPercent,
        portraitWidthRatio,
        landscapeWidthRatio,
        landscapeLayout,
      };
    }
  } catch {
    // Ignore storage failures
  }
  return {
    mode: defaultMode,
    manualPercent: 0.08,
    portraitWidthRatio: 1,
    landscapeWidthRatio: 0.68,
    landscapeLayout: 'single',
  };
}

export function savePdfMarginCropConfig(
  bookId: string,
  config: PdfMarginCropConfig
): void {
  try {
    window.localStorage.setItem(`${CROP_CFG_PREFIX}${bookId}`, JSON.stringify(config));
  } catch {
    // Ignore storage failures
  }
}

export function loadCachedPdfAutoCrop(bookId: string): PdfAutoCropResult | null {
  try {
    const raw = window.localStorage.getItem(`${AUTO_CROP_CACHE_PREFIX}${bookId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PdfAutoCropResult>;
    if (
      parsed.odd &&
      parsed.even &&
      typeof parsed.odd.left === 'number' &&
      typeof parsed.odd.right === 'number' &&
      typeof parsed.even.left === 'number' &&
      typeof parsed.even.right === 'number'
    ) {
      return {
        odd: clampInsets(parsed.odd),
        even: clampInsets(parsed.even),
        asymmetric: Boolean(parsed.asymmetric),
      };
    }
  } catch {
    // Ignore
  }
  return null;
}

export function saveCachedPdfAutoCrop(
  bookId: string,
  result: PdfAutoCropResult
): void {
  try {
    window.localStorage.setItem(
      `${AUTO_CROP_CACHE_PREFIX}${bookId}`,
      JSON.stringify(result)
    );
  } catch {
    // Ignore
  }
}

function clampInsets(insets: PdfPageCropInsets): PdfPageCropInsets {
  let left = Math.max(0, Math.min(MAX_SINGLE_SIDE_CROP, insets.left));
  let right = Math.max(0, Math.min(MAX_SINGLE_SIDE_CROP, insets.right));
  if (left + right > MAX_TOTAL_CROP) {
    const scale = MAX_TOTAL_CROP / (left + right);
    left *= scale;
    right *= scale;
  }
  return {
    left: Math.round(left * 1000) / 1000,
    right: Math.round(right * 1000) / 1000,
  };
}

export function resolvePageCropInsets(
  pageNumber: number,
  config: PdfMarginCropConfig | undefined,
  autoCrop: PdfAutoCropResult | null
): PdfPageCropInsets {
  if (!config || config.mode === 'off') return ZERO_CROP_INSETS;
  if (config.mode === 'manual') {
    const p = Math.max(0, Math.min(0.25, config.manualPercent));
    return p > 0 ? { left: p, right: p } : ZERO_CROP_INSETS;
  }
  if (!autoCrop) return ZERO_CROP_INSETS;
  return pageNumber % 2 === 1 ? autoCrop.odd : autoCrop.even;
}

function pickSamplePages(numPages: number): number[] {
  if (numPages <= 0) return [];
  if (numPages === 1) return [1];
  if (numPages === 2) return [1, 2];

  const candidates = new Set<number>();
  // Skip page 1 (often cover) when there are enough pages; include both odd & even body pages.
  const fixed = [2, 3, 4, 5];
  for (const p of fixed) {
    if (p <= numPages) candidates.add(p);
  }
  if (numPages >= 10) {
    const mid = Math.floor(numPages * 0.42);
    if (mid >= 2 && mid <= numPages) candidates.add(mid);
    if (mid + 1 <= numPages) candidates.add(mid + 1);
  }
  return Array.from(candidates).slice(0, 6);
}

async function measureSinglePageMargins(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number
): Promise<PdfPageCropInsets | null> {
  let page: pdfjsLib.PDFPageProxy | null = null;
  try {
    page = await pdfDoc.getPage(pageNumber);
    const baseVp = page.getViewport({ scale: 1 });
    if (baseVp.width <= 0 || baseVp.height <= 0) return null;

    const targetWidth = 260;
    const scale = Math.min(0.6, targetWidth / baseVp.width);
    const viewport = page.getViewport({ scale });
    const width = Math.max(32, Math.round(viewport.width));
    const height = Math.max(32, Math.round(viewport.height));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);

    const renderTask = page.render({ canvasContext: ctx, viewport, canvas });
    await renderTask.promise;

    const { data } = ctx.getImageData(0, 0, width, height);

    // Estimate page background color from the four corners (handles tinted/scanned pages).
    const cornerCoords = [
      [2, 2],
      [width - 3, 2],
      [2, height - 3],
      [width - 3, height - 3],
    ];
    let bgR = 0;
    let bgG = 0;
    let bgB = 0;
    for (const [cx, cy] of cornerCoords) {
      const idx = (cy * width + cx) * 4;
      bgR += data[idx];
      bgG += data[idx + 1];
      bgB += data[idx + 2];
    }
    bgR = Math.round(bgR / cornerCoords.length);
    bgG = Math.round(bgG / cornerCoords.length);
    bgB = Math.round(bgB / cornerCoords.length);

    // Exclude top/bottom 6% to avoid full-width header rules or edge scan artifacts.
    const yStart = Math.floor(height * 0.06);
    const yEnd = Math.ceil(height * 0.94);
    const scanHeight = Math.max(1, yEnd - yStart);
    const minInkPixelsPerCol = Math.max(2, Math.floor(scanHeight * 0.004));
    const colorDiffThreshold = 24;

    let minX = -1;
    let maxX = -1;

    for (let x = 0; x < width; x += 1) {
      let inkCount = 0;
      for (let y = yStart; y < yEnd; y += 1) {
        const idx = (y * width + x) * 4;
        const dr = Math.abs(data[idx] - bgR);
        const dg = Math.abs(data[idx + 1] - bgG);
        const db = Math.abs(data[idx + 2] - bgB);
        if (dr > colorDiffThreshold || dg > colorDiffThreshold || db > colorDiffThreshold) {
          inkCount += 1;
          if (inkCount >= minInkPixelsPerCol) break;
        }
      }
      if (inkCount >= minInkPixelsPerCol) {
        if (minX === -1) minX = x;
        maxX = x;
      }
    }

    // Blank page or unreadable
    if (minX === -1 || maxX <= minX) return null;

    const rawLeft = minX / width - SAFETY_MARGIN;
    const rawRight = (width - 1 - maxX) / width - SAFETY_MARGIN;
    return clampInsets({ left: rawLeft, right: rawRight });
  } catch {
    return null;
  } finally {
    try {
      page?.cleanup();
    } catch {
      // Ignore
    }
  }
}

function mergeConservative(list: PdfPageCropInsets[]): PdfPageCropInsets | null {
  if (list.length === 0) return null;
  let left = list[0].left;
  let right = list[0].right;
  for (let i = 1; i < list.length; i += 1) {
    left = Math.min(left, list[i].left);
    right = Math.min(right, list[i].right);
  }
  return clampInsets({ left, right });
}

export async function detectPdfAutoCrop(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  isCancelled?: () => boolean
): Promise<PdfAutoCropResult> {
  const samplePages = pickSamplePages(pdfDoc.numPages);
  const oddSamples: PdfPageCropInsets[] = [];
  const evenSamples: PdfPageCropInsets[] = [];

  for (const pageNo of samplePages) {
    if (isCancelled?.()) break;
    const measured = await measureSinglePageMargins(pdfDoc, pageNo);
    if (!measured) continue;
    if (pageNo % 2 === 1) oddSamples.push(measured);
    else evenSamples.push(measured);
  }

  let odd = mergeConservative(oddSamples);
  let even = mergeConservative(evenSamples);

  if (!odd && !even) {
    return { odd: ZERO_CROP_INSETS, even: ZERO_CROP_INSETS, asymmetric: false };
  }
  if (!odd && even) odd = even;
  if (!even && odd) even = odd;

  const finalOdd = odd!;
  const finalEven = even!;
  const asymmetric =
    Math.abs(finalOdd.left - finalEven.left) >= 0.015 ||
    Math.abs(finalOdd.right - finalEven.right) >= 0.015;

  if (!asymmetric) {
    const unified = clampInsets({
      left: Math.min(finalOdd.left, finalEven.left),
      right: Math.min(finalOdd.right, finalEven.right),
    });
    return { odd: unified, even: unified, asymmetric: false };
  }

  return { odd: finalOdd, even: finalEven, asymmetric: true };
}
