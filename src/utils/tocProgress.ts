import type { DocFormat, TocEntry } from '../types';

/**
 * Binary-searches the first element whose bottom edge is below `thresholdY`,
 * assuming elements are laid out monotonically from top to bottom.
 */
export function findFirstVisibleIndex(
  nodes: ArrayLike<HTMLElement>,
  thresholdY: number
): number {
  if (nodes.length === 0) return -1;
  let lo = 0;
  let hi = nodes.length - 1;
  let hit = nodes.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (nodes[mid].getBoundingClientRect().bottom > thresholdY) {
      hit = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return hit;
}

/**
 * Resolves the index in `toc` corresponding to the current scroll position.
 * Returns -1 if `toc` is empty or the reader is before the first TOC entry.
 */
export function findActiveTocIndex(params: {
  toc: TocEntry[];
  docFormat: DocFormat;
  scroller: HTMLElement | null;
  bookHost: HTMLElement | null;
  paragraphIndexMap: Map<string, number>;
  cachedNodes?: HTMLElement[] | null;
}): number {
  const { toc, docFormat, scroller, bookHost, paragraphIndexMap, cachedNodes } = params;
  if (toc.length === 0 || !scroller || !bookHost) return -1;

  const thresholdY = scroller.getBoundingClientRect().top + 44;

  if (docFormat === 'epub') {
    const nodes: ArrayLike<HTMLElement> =
      cachedNodes && cachedNodes.length > 0
        ? cachedNodes
        : bookHost.querySelectorAll<HTMLElement>('[data-paragraph-id]');
    const hit = findFirstVisibleIndex(nodes, thresholdY);
    if (hit < 0) return -1;
    const pid = nodes[hit].dataset.paragraphId;
    const curParaIdx = pid ? paragraphIndexMap.get(pid) : undefined;
    if (curParaIdx === undefined) return -1;

    let bestIndex = -1;
    let bestParaIdx = -1;
    for (let i = 0; i < toc.length; i += 1) {
      const entryIdx = paragraphIndexMap.get(toc[i].target);
      if (entryIdx !== undefined && entryIdx <= curParaIdx && entryIdx >= bestParaIdx) {
        bestParaIdx = entryIdx;
        bestIndex = i;
      }
    }
    return bestIndex;
  }

  const pages: ArrayLike<HTMLElement> =
    cachedNodes && cachedNodes.length > 0
      ? cachedNodes
      : bookHost.querySelectorAll<HTMLElement>('[data-pdf-page]');
  const hit = findFirstVisibleIndex(pages, thresholdY);
  if (hit < 0) return -1;
  const curPage = Number(pages[hit].dataset.pdfPage);
  if (!Number.isFinite(curPage) || curPage <= 0) return -1;

  let bestIndex = -1;
  let bestPage = -1;
  for (let i = 0; i < toc.length; i += 1) {
    const pageNum = Number(toc[i].target);
    if (Number.isFinite(pageNum) && pageNum <= curPage && pageNum >= bestPage) {
      bestPage = pageNum;
      bestIndex = i;
    }
  }
  return bestIndex;
}

/**
 * Scrolls the TOC list container so the active entry sits near the center.
 */
export function scrollTocListToActive(
  listEl: HTMLElement | null,
  activeIndex: number
): void {
  if (!listEl || activeIndex < 0) return;
  const items = listEl.querySelectorAll<HTMLElement>('[data-toc-index]');
  const target = items[activeIndex];
  if (!target) return;
  const desiredTop =
    target.offsetTop - listEl.clientHeight / 2 + target.offsetHeight / 2;
  listEl.scrollTop = Math.max(0, desiredTop);
}
