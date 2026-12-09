import React, { useEffect, useRef } from 'react';
import type { BookAnchor, DraggingWireState } from '../types';

export type MidLineRoutingMode = 'interline' | 'margin-align';

interface BookToCanvasBridgeProps {
  anchors: BookAnchor[];
  activeAnchorId: string | null;
  draggingWire: DraggingWireState | null;
  midLineMode?: MidLineRoutingMode;
  workspaceOuterRef: React.RefObject<HTMLDivElement | null>;
  bookStickyRef: React.RefObject<HTMLDivElement | null>;
  bridgeTriggerRef: React.MutableRefObject<() => void>;
}

/**
 * Given all line rects of an annotation (1 or multiple lines),
 * pick the best line rect to attach the connector:
 * - If multiple lines exist, filter to the lines that reach near the rightmost edge
 *   (within 24px of the max right among this annotation's lines), and pick the one
 *   closest to the vertical middle of the highlight.
 */
function pickBestAnchorLineRect(rects: DOMRect[]): DOMRect {
  if (rects.length === 1) return rects[0];

  const maxRight = Math.max(...rects.map((r) => r.right));
  const rightmostCandidates = rects.filter((r) => r.right >= maxRight - 24);
  const pool = rightmostCandidates.length > 0 ? rightmostCandidates : rects;

  const overallMidY = (rects[0].top + rects[rects.length - 1].bottom) / 2;
  let best = pool[0];
  let bestDist = Math.abs((best.top + best.bottom) / 2 - overallMidY);

  for (let i = 1; i < pool.length; i++) {
    const r = pool[i];
    const dist = Math.abs((r.top + r.bottom) / 2 - overallMidY);
    if (dist < bestDist) {
      best = r;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Detect whether there is still text to the right of `chosenRect` on the same line,
 * and return the X coordinate of the end of that text line (`lineEndX`).
 */
function detectSameLineRightEdge(
  anchorEl: HTMLElement,
  chosenRect: DOMRect,
  bookRect: DOMRect
): { isMidLine: boolean; lineEndX: number } {
  const midY = (chosenRect.top + chosenRect.bottom) / 2;
  const pageEl = anchorEl.closest<HTMLElement>('[data-pdf-page]');

  if (pageEl) {
    // PDF mode: inspect text spans on the same horizontal line
    const spans = pageEl.querySelectorAll<HTMLElement>('[data-pdf-text-item="true"]');
    let maxLineRight = chosenRect.right;
    const tolerance = Math.max(6, chosenRect.height * 0.55);

    for (let i = 0; i < spans.length; i++) {
      const sr = spans[i].getBoundingClientRect();
      if (sr.width <= 0 || sr.height <= 0) continue;
      const sMidY = (sr.top + sr.bottom) / 2;
      if (Math.abs(sMidY - midY) <= tolerance && sr.right > maxLineRight) {
        maxLineRight = sr.right;
      }
    }

    const isMidLine = maxLineRight > chosenRect.right + 14;
    return {
      isMidLine,
      lineEndX: Math.min(maxLineRight + 6, bookRect.right - 8),
    };
  }

  // EPUB / HTML mode: check containing paragraph or quote line
  const blockEl = anchorEl.closest<HTMLElement>('[data-paragraph-id]');
  if (blockEl) {
    const blockRect = blockEl.getBoundingClientRect();
    const isMidLine = blockRect.right > chosenRect.right + 28;
    return {
      isMidLine,
      lineEndX: Math.min(blockRect.right + 4, bookRect.right - 8),
    };
  }

  return { isMidLine: false, lineEndX: chosenRect.right + 4 };
}

export const BookToCanvasBridge: React.FC<BookToCanvasBridgeProps> = React.memo(
  ({
    anchors,
    activeAnchorId,
    draggingWire,
    midLineMode = 'interline',
    workspaceOuterRef,
    bookStickyRef,
    bridgeTriggerRef,
  }) => {
    const svgRef = useRef<SVGSVGElement | null>(null);
    const rafIdRef = useRef<number | null>(null);
    const latestPropsRef = useRef({ anchors, activeAnchorId, midLineMode });
    latestPropsRef.current = { anchors, activeAnchorId, midLineMode };

    useEffect(() => {
      const svgEl = svgRef.current;
      // 预先缓存所有 SVG 桥接节点引用，消除每帧滚动时 N 次 querySelector 开销
      const bridgeNodeMap = new Map<
        string,
        { group: SVGGElement; path: SVGPathElement; circle: SVGCircleElement }
      >();
      if (svgEl) {
        svgEl.querySelectorAll<SVGGElement>('[data-bridge-id]').forEach((group) => {
          const id = group.dataset.bridgeId;
          const path = group.querySelector('path');
          const circle = group.querySelector('circle');
          if (id && path && circle) {
            bridgeNodeMap.set(id, { group, path, circle });
          }
        });
      }

      type CachedAnchorDom = {
        handleEl: HTMLElement | null;
        groupEls: HTMLElement[];
        primaryEl: HTMLElement | null;
        /** 缓存同行的行末偏移（相对于 bookRect.left），避免滚动时重复扫描整页 PDF 文字层 */
        lineEdgeCache?: {
          bookWidth: number;
          isMidLine: boolean;
          lineEndOffsetFromBookLeft: number;
        };
      };
      const anchorDomCache = new Map<string, CachedAnchorDom>();

      const resolveAnchorDom = (
        anchor: BookAnchor,
        outerEl: HTMLElement,
        bookEl: HTMLElement
      ): CachedAnchorDom => {
        let cached = anchorDomCache.get(anchor.id);
        const handleValid = cached?.handleEl ? cached.handleEl.isConnected : false;
        const primaryValid = cached?.primaryEl ? cached.primaryEl.isConnected : false;
        if (cached && handleValid && primaryValid) {
          return cached;
        }
        const handleEl = anchor.targetNodeId
          ? outerEl.querySelector<HTMLElement>(
              `[data-card-handle-id="${anchor.targetNodeId}"]`
            )
          : null;
        const groupList = bookEl.querySelectorAll<HTMLElement>(
          `[data-anchor-group="${anchor.id}"]`
        );
        const groupEls = groupList.length > 0 ? Array.from(groupList) : [];
        const primaryEl =
          groupEls[0] ??
          bookEl.querySelector<HTMLElement>(`[data-anchor-id="${anchor.id}"]`) ??
          (anchor.style === 'pin'
            ? bookEl.querySelector<HTMLElement>(
                `[data-paragraph-id="${anchor.paragraphId}"]`
              )
            : null);

        cached = { handleEl, groupEls, primaryEl };
        anchorDomCache.set(anchor.id, cached);
        return cached;
      };

      type BridgeWriteOp =
        | { kind: 'hide'; group: SVGGElement }
        | {
            kind: 'show';
            group: SVGGElement;
            path: SVGPathElement;
            circle: SVGCircleElement;
            d: string;
            x1: number;
            y1: number;
            isActive: boolean;
            isDimmed: boolean;
            clamped: boolean;
          };

      const updateSvgDom = () => {
        rafIdRef.current = null;
        const outerEl = workspaceOuterRef.current;
        const bookEl = bookStickyRef.current;
        if (!outerEl || !bookEl) return;

        // ===== Phase 1: Batch Read（纯几何读取，不写任何 DOM 属性，彻底消灭强制同步回流）=====
        const outerRect = outerEl.getBoundingClientRect();
        const bookRect = bookEl.getBoundingClientRect();
        const {
          anchors: curAnchors,
          activeAnchorId: curActiveId,
          midLineMode: curMode,
        } = latestPropsRef.current;

        const topLimit = outerRect.top + 14;
        const bottomLimit = outerRect.bottom - 14;
        const minCardX = bookRect.right - outerRect.left - 8;
        const writeOps: BridgeWriteOp[] = [];

        for (const anchor of curAnchors) {
          const nodes = bridgeNodeMap.get(anchor.id);
          if (!nodes) continue;

          if (!anchor.targetNodeId) {
            writeOps.push({ kind: 'hide', group: nodes.group });
            continue;
          }

          const dom = resolveAnchorDom(anchor, outerEl, bookEl);
          if (!dom.handleEl || !dom.primaryEl) {
            writeOps.push({ kind: 'hide', group: nodes.group });
            continue;
          }

          const handleRect = dom.handleEl.getBoundingClientRect();
          const x2 = handleRect.left + handleRect.width / 2 - outerRect.left;
          const y2 = handleRect.top + handleRect.height / 2 - outerRect.top;

          if (x2 < minCardX) {
            writeOps.push({ kind: 'hide', group: nodes.group });
            continue;
          }

          // 快速视口剔除：如果卡片和主锚点都在视口外很远，跳过多行 rect 与行尾检测
          const primaryQuickRect = dom.primaryEl.getBoundingClientRect();
          if (
            (primaryQuickRect.bottom < outerRect.top - 160 &&
              handleRect.bottom < outerRect.top - 160) ||
            (primaryQuickRect.top > outerRect.bottom + 160 &&
              handleRect.top > outerRect.bottom + 160)
          ) {
            writeOps.push({ kind: 'hide', group: nodes.group });
            continue;
          }

          const lineRects: DOMRect[] = [];
          if (dom.groupEls.length > 0) {
            for (let i = 0; i < dom.groupEls.length; i++) {
              const r =
                i === 0 ? primaryQuickRect : dom.groupEls[i].getBoundingClientRect();
              if (r.width > 0 && r.height > 0) lineRects.push(r);
            }
          } else {
            const rects = dom.primaryEl.getClientRects();
            for (let i = 0; i < rects.length; i++) {
              if (rects[i].width > 0 && rects[i].height > 0) {
                lineRects.push(rects[i]);
              }
            }
          }

          if (lineRects.length === 0) {
            writeOps.push({ kind: 'hide', group: nodes.group });
            continue;
          }

          const chosenRect = pickBestAnchorLineRect(lineRects);

          if (
            (chosenRect.bottom < outerRect.top - 100 &&
              handleRect.bottom < outerRect.top - 100) ||
            (chosenRect.top > outerRect.bottom + 100 &&
              handleRect.top > outerRect.bottom + 100)
          ) {
            writeOps.push({ kind: 'hide', group: nodes.group });
            continue;
          }

          const roundedBookWidth = Math.round(bookRect.width);
          let isMidLine: boolean;
          let lineEndX: number;
          if (
            dom.lineEdgeCache &&
            dom.lineEdgeCache.bookWidth === roundedBookWidth
          ) {
            isMidLine = dom.lineEdgeCache.isMidLine;
            lineEndX = bookRect.left + dom.lineEdgeCache.lineEndOffsetFromBookLeft;
          } else {
            const detected = detectSameLineRightEdge(
              dom.primaryEl,
              chosenRect,
              bookRect
            );
            isMidLine = detected.isMidLine;
            lineEndX = detected.lineEndX;
            dom.lineEdgeCache = {
              bookWidth: roundedBookWidth,
              isMidLine,
              lineEndOffsetFromBookLeft: lineEndX - bookRect.left,
            };
          }

          const preferBottomY = isMidLine && curMode === 'interline';
          let rawY1 = preferBottomY
            ? chosenRect.bottom + 1.5
            : chosenRect.top + chosenRect.height / 2;

          let clamped = false;
          if (rawY1 < topLimit) {
            rawY1 = topLimit;
            clamped = true;
          } else if (rawY1 > bottomLimit) {
            rawY1 = bottomLimit;
            clamped = true;
          }

          let rawX1: number;
          if (clamped) {
            rawX1 = bookRect.right - 10;
          } else if (isMidLine && curMode === 'margin-align') {
            rawX1 = lineEndX;
          } else {
            rawX1 = Math.min(chosenRect.right + 2, bookRect.right - 6);
          }

          const x1 = rawX1 - outerRect.left;
          const y1 = rawY1 - outerRect.top;

          let d: string;
          if (!clamped && isMidLine && curMode === 'interline') {
            const corridorX = Math.max(x1 + 8, lineEndX - outerRect.left);
            const dx = Math.max(36, Math.abs(x2 - corridorX) * 0.5);
            const cx1 = corridorX + dx;
            const cx2 = x2 - dx;
            d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${corridorX.toFixed(1)} ${y1.toFixed(1)} C ${cx1.toFixed(1)} ${y1.toFixed(1)}, ${cx2.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
          } else {
            const dx = Math.max(40, Math.abs(x2 - x1) * 0.5);
            const cx1 = x1 + dx;
            const cx2 = x2 - dx;
            d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx1.toFixed(1)} ${y1.toFixed(1)}, ${cx2.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
          }

          const isActive = curActiveId === anchor.id;
          const isDimmed = Boolean(curActiveId) && !isActive;

          writeOps.push({
            kind: 'show',
            group: nodes.group,
            path: nodes.path,
            circle: nodes.circle,
            d,
            x1,
            y1,
            isActive,
            isDimmed,
            clamped,
          });
        }

        // ===== Phase 2: Batch Write（一次性批量写回 SVG 属性）=====
        for (let i = 0; i < writeOps.length; i++) {
          const op = writeOps[i];
          if (op.kind === 'hide') {
            if (op.group.style.display !== 'none') {
              op.group.style.display = 'none';
            }
            continue;
          }
          if (op.group.style.display !== '') {
            op.group.style.display = '';
          }
          op.path.setAttribute('d', op.d);
          op.path.setAttribute('stroke-width', op.isActive ? '2.4' : '1.5');
          op.path.setAttribute(
            'stroke-opacity',
            op.isDimmed ? '0.2' : op.clamped ? '0.45' : op.isActive ? '1' : '0.78'
          );
          if (op.clamped) {
            op.path.setAttribute('stroke-dasharray', '4 4');
          } else {
            op.path.removeAttribute('stroke-dasharray');
          }

          op.circle.setAttribute('cx', op.x1.toFixed(1));
          op.circle.setAttribute('cy', op.y1.toFixed(1));
          op.circle.setAttribute('r', op.isActive ? '3.6' : '2.6');
          op.circle.setAttribute(
            'fill-opacity',
            op.isDimmed ? '0.24' : op.clamped ? '0.5' : '0.95'
          );
        }
      };

      const scheduleUpdate = () => {
        if (rafIdRef.current !== null) return;
        rafIdRef.current = requestAnimationFrame(updateSvgDom);
      };

      bridgeTriggerRef.current = scheduleUpdate;
      scheduleUpdate();

      return () => {
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
      };
    }, [
      anchors,
      activeAnchorId,
      midLineMode,
      workspaceOuterRef,
      bookStickyRef,
      bridgeTriggerRef,
    ]);

    let liveDragPath: string | null = null;
    if (draggingWire) {
      const { startX, startY, currentX, currentY } = draggingWire;
      if (draggingWire.mode === 'to-book') {
        const dx = Math.max(40, Math.abs(startX - currentX) * 0.5);
        const cx1 = currentX + dx;
        const cx2 = startX - dx;
        liveDragPath = `M ${currentX.toFixed(1)} ${currentY.toFixed(1)} C ${cx1.toFixed(1)} ${currentY.toFixed(1)}, ${cx2.toFixed(1)} ${startY.toFixed(1)}, ${startX.toFixed(1)} ${startY.toFixed(1)}`;
      } else {
        const dx = Math.max(40, Math.abs(currentX - startX) * 0.5);
        const cx1 = startX + dx;
        const cx2 = currentX - dx;
        liveDragPath = `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${cx1.toFixed(1)} ${startY.toFixed(1)}, ${cx2.toFixed(1)} ${currentY.toFixed(1)}, ${currentX.toFixed(1)} ${currentY.toFixed(1)}`;
      }
    }

    return (
      <svg ref={svgRef} className="bridge-svg-layer" aria-hidden="true">
        {anchors.map((anchor) => {
          const color =
            anchor.color === 'amber'
              ? '#c99b26'
              : anchor.color === 'green'
                ? '#1a8f5c'
                : anchor.color === 'rose'
                  ? '#e11d48'
                  : anchor.color === 'blue'
                    ? '#2563eb'
                    : anchor.kind === 'review'
                      ? '#c99b26'
                      : anchor.kind === 'revision'
                        ? '#1a8f5c'
                        : '#2563eb';
          return (
            <g key={anchor.id} data-bridge-id={anchor.id} style={{ display: 'none' }}>
              <path fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round" />
              <circle fill={color} />
            </g>
          );
        })}

        {draggingWire && liveDragPath && (
          <g>
            <path
              d={liveDragPath}
              fill="none"
              stroke="#2563eb"
              strokeWidth={2.2}
              strokeDasharray="5 4"
            />
            <circle
              cx={draggingWire.currentX}
              cy={draggingWire.currentY}
              r={5}
              fill="#2563eb"
              fillOpacity={0.25}
              stroke="#2563eb"
              strokeWidth={1.5}
            />
            <circle cx={draggingWire.startX} cy={draggingWire.startY} r={3.5} fill="#2563eb" />
          </g>
        )}
      </svg>
    );
  }
);
