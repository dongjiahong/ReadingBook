import type { TtsSentence } from './ttsEngine';

const TTS_HIGHLIGHT_NAME = 'tts-sentence';

interface CssHighlightRegistryLike {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => void;
}

function getCssHighlights(): CssHighlightRegistryLike | null {
  if (typeof CSS === 'undefined') return null;
  const cssAny = CSS as unknown as { highlights?: CssHighlightRegistryLike };
  return cssAny.highlights ?? null;
}

function normalizeForMatch(raw: string): string {
  return raw.replace(/\s+/g, '').toLowerCase();
}

/**
 * Find the best [normStart, normEnd] slice of `haystack` matching `needle`,
 * anchored near `approxStart` so repeated short phrases in long paragraphs/pages
 * pick the right occurrence.
 */
function findBestNormalizedRange(
  haystack: string,
  needle: string,
  startRatio: number,
  endRatio: number
): { start: number; end: number } {
  const total = haystack.length;
  if (total === 0) return { start: 0, end: 0 };

  const approxStart = Math.max(0, Math.min(total - 1, Math.round(total * startRatio)));
  const approxEnd = Math.max(
    approxStart + 1,
    Math.min(total, Math.round(total * Math.max(endRatio, startRatio + 0.04)))
  );

  if (!needle) {
    return { start: approxStart, end: approxEnd };
  }

  // Try exact full match near approxStart first
  const searchWindowStart = Math.max(0, approxStart - Math.max(80, needle.length));
  const fullIdx = haystack.indexOf(needle, searchWindowStart);
  if (fullIdx >= 0 && fullIdx <= approxStart + Math.max(160, needle.length * 2)) {
    return { start: fullIdx, end: Math.min(total, fullIdx + needle.length) };
  }

  // Fallback: match head anchor (first 16 chars) and tail anchor (last 14 chars)
  const headLen = Math.min(16, needle.length);
  const head = needle.slice(0, headLen);
  if (head.length >= 4) {
    // Search closest occurrence to approxStart
    let bestStart = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    let pos = Math.max(0, approxStart - 240);
    const maxPos = Math.min(total, approxStart + 360);
    while (pos < maxPos) {
      const idx = haystack.indexOf(head, pos);
      if (idx < 0 || idx >= maxPos) break;
      const dist = Math.abs(idx - approxStart);
      if (dist < bestDist) {
        bestDist = dist;
        bestStart = idx;
      }
      pos = idx + 1;
    }

    if (bestStart >= 0) {
      let bestEnd = Math.min(total, bestStart + needle.length);
      const tailLen = Math.min(14, needle.length);
      const tail = needle.slice(needle.length - tailLen);
      if (tail.length >= 4 && needle.length > headLen) {
        const tailSearchFrom = Math.max(bestStart + headLen, bestStart + needle.length - 48);
        const tailIdx = haystack.indexOf(tail, tailSearchFrom);
        if (tailIdx >= 0 && tailIdx <= bestStart + needle.length + 64) {
          bestEnd = Math.min(total, tailIdx + tail.length);
        }
      }
      return { start: bestStart, end: Math.max(bestStart + 1, bestEnd) };
    }
  }

  return { start: approxStart, end: approxEnd };
}

/**
 * Locate and highlight a sentence inside an EPUB paragraph using Range + CSS Custom Highlight API
 * (zero DOM mutation, safe with existing annotations and selections).
 */
function highlightEpubSentence(
  paraEl: HTMLElement,
  sentence: TtsSentence
): { top: number; bottom: number } | null {
  const walker = document.createTreeWalker(paraEl, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue && node.nodeValue.length > 0) {
      textNodes.push(node as Text);
    }
    node = walker.nextNode();
  }
  if (textNodes.length === 0) return null;

  // Map every non-whitespace character in normalized string back to (Text, offset)
  const normChars: string[] = [];
  const charMap: { node: Text; offset: number }[] = [];

  for (const textNode of textNodes) {
    const val = textNode.nodeValue ?? '';
    for (let i = 0; i < val.length; i += 1) {
      const ch = val[i];
      if (/\s/.test(ch)) continue;
      normChars.push(ch.toLowerCase());
      charMap.push({ node: textNode, offset: i });
    }
  }

  if (charMap.length === 0) return null;

  const normHaystack = normChars.join('');
  const normNeedle = normalizeForMatch(sentence.text);
  const { start, end } = findBestNormalizedRange(
    normHaystack,
    normNeedle,
    sentence.startRatio,
    sentence.endRatio
  );

  const startPos = charMap[Math.max(0, Math.min(start, charMap.length - 1))];
  const endPos = charMap[Math.max(0, Math.min(end - 1, charMap.length - 1))];
  if (!startPos || !endPos) return null;

  const range = document.createRange();
  try {
    range.setStart(startPos.node, startPos.offset);
    range.setEnd(endPos.node, Math.min((endPos.node.nodeValue ?? '').length, endPos.offset + 1));
  } catch {
    return null;
  }

  // Apply non-invasive CSS Custom Highlight if supported
  const registry = getCssHighlights();
  const HighlightCtor = (window as unknown as { Highlight?: new (...ranges: AbstractRange[]) => unknown }).Highlight;
  if (registry && HighlightCtor) {
    try {
      registry.set(TTS_HIGHLIGHT_NAME, new HighlightCtor(range));
    } catch {
      // ignore unsupported Highlight constructor
    }
  }

  const rects = range.getClientRects();
  if (rects.length > 0) {
    let minTop = Number.POSITIVE_INFINITY;
    let maxBottom = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < rects.length; i += 1) {
      const r = rects[i];
      if (r.height <= 0 && r.width <= 0) continue;
      if (r.top < minTop) minTop = r.top;
      if (r.bottom > maxBottom) maxBottom = r.bottom;
    }
    if (Number.isFinite(minTop) && Number.isFinite(maxBottom)) {
      return { top: minTop, bottom: maxBottom };
    }
  }

  const bounding = range.getBoundingClientRect();
  if (bounding.height > 0) {
    return { top: bounding.top, bottom: bounding.bottom };
  }
  return null;
}

/**
 * Locate and highlight the spans corresponding to a sentence inside a PDF page's text layer.
 */
function highlightPdfSentence(
  pageEl: HTMLElement,
  sentence: TtsSentence
): { rect: { top: number; bottom: number } | null; textLayerReady: boolean } {
  const spans = Array.from(
    pageEl.querySelectorAll<HTMLElement>('.pdf-text-layer [data-pdf-text-item="true"]')
  );
  if (spans.length === 0) {
    return { rect: null, textLayerReady: false };
  }

  const parts: string[] = [];
  const spanRanges: { el: HTMLElement; start: number; end: number }[] = [];
  let cursor = 0;
  for (const span of spans) {
    const norm = normalizeForMatch(span.textContent ?? '');
    if (!norm) continue;
    parts.push(norm);
    spanRanges.push({ el: span, start: cursor, end: cursor + norm.length });
    cursor += norm.length;
  }

  if (spanRanges.length === 0) {
    return { rect: null, textLayerReady: true };
  }

  const normHaystack = parts.join('');
  const normNeedle = normalizeForMatch(sentence.text);
  const { start, end } = findBestNormalizedRange(
    normHaystack,
    normNeedle,
    sentence.startRatio,
    sentence.endRatio
  );

  let minTop = Number.POSITIVE_INFINITY;
  let maxBottom = Number.NEGATIVE_INFINITY;
  let matchedCount = 0;

  for (const item of spanRanges) {
    if (item.end > start && item.start < end) {
      item.el.setAttribute('data-tts-sentence-active', 'true');
      matchedCount += 1;
      const r = item.el.getBoundingClientRect();
      if (r.height > 0) {
        if (r.top < minTop) minTop = r.top;
        if (r.bottom > maxBottom) maxBottom = r.bottom;
      }
    }
  }

  // Fallback if span ranges missed due to edge rounding
  if (matchedCount === 0) {
    const idx = Math.max(
      0,
      Math.min(spanRanges.length - 1, Math.floor(spanRanges.length * sentence.startRatio))
    );
    const fallbackEl = spanRanges[idx].el;
    fallbackEl.setAttribute('data-tts-sentence-active', 'true');
    const r = fallbackEl.getBoundingClientRect();
    if (r.height > 0) {
      minTop = r.top;
      maxBottom = r.bottom;
    }
  }

  if (Number.isFinite(minTop) && Number.isFinite(maxBottom)) {
    return { rect: { top: minTop, bottom: maxBottom }, textLayerReady: true };
  }
  return { rect: null, textLayerReady: true };
}

export function clearTtsHighlight(bookRoot: HTMLElement | null): void {
  getCssHighlights()?.delete(TTS_HIGHLIGHT_NAME);
  if (!bookRoot) return;
  bookRoot.querySelectorAll('[data-tts-active="true"]').forEach((el) => {
    el.removeAttribute('data-tts-active');
  });
  bookRoot.querySelectorAll('[data-tts-sentence-active="true"]').forEach((el) => {
    el.removeAttribute('data-tts-sentence-active');
  });
}

export interface ApplyTtsFocusOptions {
  bookRoot: HTMLElement | null;
  scroller: HTMLElement | null;
  sentence: TtsSentence | null;
  shouldScroll: boolean;
  forceScroll?: boolean;
  topReservePx?: number;
  bottomReservePx?: number;
  onBeforeScroll?: () => void;
  onAfterScroll?: () => void;
}

/**
 * Applies sentence-level highlighting (both EPUB & PDF) and smoothly keeps the
 * currently spoken sentence inside the comfortable viewing zone.
 * Returns `{ needsRetry: true }` when a PDF page's text layer hasn't rendered yet.
 */
export function applyTtsSentenceFocus({
  bookRoot,
  scroller,
  sentence,
  shouldScroll,
  forceScroll = false,
  topReservePx = 84,
  bottomReservePx = 190,
  onBeforeScroll,
  onAfterScroll,
}: ApplyTtsFocusOptions): { hostEl: HTMLElement | null; needsRetry: boolean } {
  clearTtsHighlight(bookRoot);
  if (!bookRoot || !sentence) {
    return { hostEl: null, needsRetry: false };
  }

  const pdfMatch = sentence.paragraphId.match(/^pdf-page-(\d+)$/);
  const selector = pdfMatch
    ? `[data-pdf-page="${pdfMatch[1]}"]`
    : `[data-paragraph-id="${sentence.paragraphId}"]`;
  const hostEl = bookRoot.querySelector<HTMLElement>(selector);
  if (!hostEl) {
    return { hostEl: null, needsRetry: Boolean(pdfMatch) };
  }

  hostEl.setAttribute('data-tts-active', 'true');

  let sentenceRect: { top: number; bottom: number } | null = null;
  let needsRetry = false;

  if (pdfMatch) {
    const res = highlightPdfSentence(hostEl, sentence);
    sentenceRect = res.rect;
    needsRetry = !res.textLayerReady;
  } else {
    sentenceRect = highlightEpubSentence(hostEl, sentence);
  }

  // Fallback to proportional interpolation inside the host element (crucial for long paragraphs & unrendered PDF pages)
  if (!sentenceRect) {
    const hostRect = hostEl.getBoundingClientRect();
    if (hostRect.height > 0) {
      const approxTop = hostRect.top + hostRect.height * sentence.startRatio;
      const approxBottom = Math.min(
        hostRect.bottom,
        Math.max(approxTop + 32, hostRect.top + hostRect.height * sentence.endRatio)
      );
      sentenceRect = { top: approxTop, bottom: approxBottom };
    }
  }

  if (scroller && sentenceRect && (shouldScroll || forceScroll)) {
    const scrollerRect = scroller.getBoundingClientRect();
    const safeTop = scrollerRect.top + topReservePx;
    const safeBottom = Math.max(safeTop + 60, scrollerRect.bottom - bottomReservePx);

    const outOfView =
      sentenceRect.top < safeTop ||
      sentenceRect.bottom > safeBottom;

    if (forceScroll || outOfView) {
      const desiredOffset = Math.max(
        topReservePx,
        Math.min(scrollerRect.height * 0.28, 220)
      );
      const delta = sentenceRect.top - (scrollerRect.top + desiredOffset);
      if (Math.abs(delta) > 6) {
        onBeforeScroll?.();
        scroller.scrollTo({
          top: Math.max(0, scroller.scrollTop + delta),
          left: scroller.scrollLeft,
          behavior: 'smooth',
        });
        onAfterScroll?.();
      }
    }
  }

  return { hostEl, needsRetry };
}
