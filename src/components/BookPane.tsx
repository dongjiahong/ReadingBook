import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MessageSquarePlus } from 'lucide-react';
import type { AnchorColor, AnnotationStyle, BookAnchor, BookParagraph } from '../types';
import type { EpubImageLoader } from '../utils/epubLoader';
import {
  MobileSelectionDock,
  type LinkableCardOption,
} from './MobileSelectionDock';
import { SelectionPopover } from './SelectionPopover';

interface SelectionDraft {
  paragraphId: string;
  quote: string;
  startOffset: number;
  endOffset: number;
  popupX: number;
  popupY: number;
  popupBottomY: number;
  anchorScreenY: number;
  crossParagraphTruncated?: boolean;
}

interface BookPaneProps {
  paragraphs: BookParagraph[];
  anchors: BookAnchor[];
  activeAnchorId: string | null;
  selectedCardId: string | null;
  isDraggingWireToBook: boolean;
  selectionMode?: 'popover' | 'dock';
  recentCards?: LinkableCardOption[];
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  epubImageLoader?: EpubImageLoader | null;
  onPreviewImage?: (blob: Blob, alt: string, paragraphId?: string) => void;
  onImageLoaded?: (imagePath?: string, width?: number, height?: number) => void;
  onCreateImageCard?: (
    paragraphId: string,
    blob: Blob,
    alt: string,
    anchorScreenY: number
  ) => void;
  onScroll: () => void;
  onCreateAnnotation: (draft: {
    paragraphId: string;
    quote: string;
    startOffset: number;
    endOffset: number;
    style: AnnotationStyle;
    color?: AnchorColor;
    anchorScreenY: number;
    /** false 时只做基础标注，不创建卡片。 */
    withCard?: boolean;
    linkToExistingNodeId?: string;
  }) => void;
  onClickAnchor: (anchor: BookAnchor, point?: { x: number; y: number }) => void;
}

export const BookPane: React.FC<BookPaneProps> = memo(function BookPane({
  paragraphs,
  anchors,
  activeAnchorId,
  selectedCardId,
  isDraggingWireToBook,
  selectionMode = 'popover',
  recentCards = [],
  scrollContainerRef,
  epubImageLoader,
  onPreviewImage,
  onImageLoaded,
  onCreateImageCard,
  onScroll,
  onCreateAnnotation,
  onClickAnchor,
}) {
  const anchorsByParagraph = useMemo(() => {
    const map = new Map<string, BookAnchor[]>();
    for (const anchor of anchors) {
      const list = map.get(anchor.paragraphId);
      if (list) list.push(anchor);
      else map.set(anchor.paragraphId, [anchor]);
    }
    return map;
  }, [anchors]);
  const [selectionDraft, setSelectionDraft] = useState<SelectionDraft | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const selectionTimerRef = useRef<number | null>(null);

  const readSelectionDraft = useCallback(() => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      if (selectionMode === 'dock') setSelectionDraft(null);
      return;
    }

    const range = selection.getRangeAt(0);
    if (!range.toString().trim()) {
      if (selectionMode === 'dock') setSelectionDraft(null);
      return;
    }

    const findParagraphEl = (startNode: Node | null): HTMLElement | null => {
      let node: Node | null = startNode;
      while (node) {
        if (node instanceof HTMLElement && node.dataset.paragraphId) {
          return node;
        }
        node = node.parentNode;
      }
      return null;
    };

    const startParaEl = findParagraphEl(range.startContainer);
    const endParaEl = findParagraphEl(range.endContainer);

    // Ensure selection is inside this BookPane's content container.
    const host = contentRef.current;
    if (
      host &&
      startParaEl &&
      !host.contains(startParaEl)
    ) {
      return;
    }

    let paragraphEl: HTMLElement | null = startParaEl;
    let effectiveRange = range;
    let crossParagraphTruncated = false;

    if (!paragraphEl && endParaEl && (!host || host.contains(endParaEl))) {
      paragraphEl = endParaEl;
      const clamped = document.createRange();
      clamped.setStart(endParaEl, 0);
      clamped.setEnd(range.endContainer, range.endOffset);
      effectiveRange = clamped;
      crossParagraphTruncated = true;
    } else if (paragraphEl && paragraphEl !== endParaEl) {
      // On touch devices (and when dragging slightly past a paragraph), clamp to
      // the first paragraph instead of silently dropping the selection.
      const clamped = document.createRange();
      clamped.setStart(range.startContainer, range.startOffset);
      clamped.setEnd(paragraphEl, paragraphEl.childNodes.length);
      effectiveRange = clamped;
      crossParagraphTruncated = true;
    }

    if (!paragraphEl) {
      if (selectionMode === 'dock') setSelectionDraft(null);
      return;
    }

    const fullSelected = effectiveRange.toString();
    const selectedText = fullSelected.trim();
    if (!selectedText) {
      if (selectionMode === 'dock') setSelectionDraft(null);
      return;
    }

    const paragraphId = paragraphEl.dataset.paragraphId!;

    const preRange = document.createRange();
    preRange.selectNodeContents(paragraphEl);
    preRange.setEnd(effectiveRange.startContainer, effectiveRange.startOffset);
    const rawStart = preRange.toString().length;

    const leadingSpaces = fullSelected.length - fullSelected.trimStart().length;
    const startOffset = rawStart + leadingSpaces;
    const endOffset = startOffset + selectedText.length;

    const rects = effectiveRange.getClientRects();
    const firstRect = rects[0] ?? effectiveRange.getBoundingClientRect();
    const lastRect = rects[rects.length - 1] ?? firstRect;

    setSelectionDraft({
      paragraphId,
      quote: selectedText,
      startOffset,
      endOffset,
      popupX: firstRect.left + firstRect.width / 2,
      popupY: firstRect.top - 10,
      popupBottomY: lastRect.bottom,
      // 与自动排列算法统一：以选区首行顶部为基准，避免多行高亮时新卡落到下沿
      anchorScreenY: firstRect.top,
      crossParagraphTruncated,
    });
  }, [selectionMode]);

  useEffect(() => {
    if (selectionMode !== 'popover') return;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.selection-popover')) {
        setSelectionDraft(null);
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    return () => window.removeEventListener('mousedown', handleMouseDown);
  }, [selectionMode]);

  // On mobile/touch ('dock' mode), Android selection teardrop drags fire
  // `selectionchange` continuously rather than `mouseup`/`touchend`.
  useEffect(() => {
    if (selectionMode !== 'dock') return;
    const onSelectionChange = () => {
      if (selectionTimerRef.current) window.clearTimeout(selectionTimerRef.current);
      selectionTimerRef.current = window.setTimeout(() => {
        selectionTimerRef.current = null;
        readSelectionDraft();
      }, 140);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      if (selectionTimerRef.current) {
        window.clearTimeout(selectionTimerRef.current);
        selectionTimerRef.current = null;
      }
    };
  }, [selectionMode, readSelectionDraft]);

  const handleMouseUp = useCallback(() => {
    readSelectionDraft();
  }, [readSelectionDraft]);

  const handleAnnotateFromPopover = useCallback(
    (options: {
      style: AnnotationStyle;
      color: AnchorColor;
      withCard: boolean;
      linkToExistingNodeId?: string;
    }) => {
      if (!selectionDraft) return;
      onCreateAnnotation({
        paragraphId: selectionDraft.paragraphId,
        quote: selectionDraft.quote,
        startOffset: selectionDraft.startOffset,
        endOffset: selectionDraft.endOffset,
        style: options.style,
        color: options.color,
        anchorScreenY: selectionDraft.anchorScreenY,
        withCard: options.withCard,
        linkToExistingNodeId: options.linkToExistingNodeId,
      });
      window.getSelection()?.removeAllRanges();
      setSelectionDraft(null);
    },
    [selectionDraft, onCreateAnnotation]
  );

  const handleDismissPopover = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    setSelectionDraft(null);
  }, []);

  // Splits a text range into styled fragments using the paragraph's inline runs.
  const renderFormattedSlice = (
    paragraph: BookParagraph,
    from: number,
    to: number,
    keyPrefix: string
  ): React.ReactNode[] => {
    const text = paragraph.text ?? '';
    const runs = paragraph.runs?.length ? paragraph.runs : [{ text }];
    const nodes: React.ReactNode[] = [];
    let offset = 0;

    for (let i = 0; i < runs.length; i += 1) {
      const run = runs[i];
      const start = Math.max(from, offset);
      const end = Math.min(to, offset + run.text.length);
      offset += run.text.length;
      if (end <= start) continue;

      let node: React.ReactNode = text.slice(start, end);
      if (run.sup) node = <sup>{node}</sup>;
      else if (run.sub) node = <sub>{node}</sub>;
      if (run.bold) node = <strong>{node}</strong>;
      if (run.italic) node = <em>{node}</em>;
      nodes.push(<React.Fragment key={`${keyPrefix}-${i}`}>{node}</React.Fragment>);
    }

    return nodes;
  };

  const renderTextWithAnchors = (paragraph: BookParagraph) => {
    const text = paragraph.text ?? '';
    const rawAnchors = anchorsByParagraph.get(paragraph.id);
    if (!rawAnchors || rawAnchors.length === 0) {
      return renderFormattedSlice(paragraph, 0, text.length, 'fmt');
    }
    const paraAnchors = rawAnchors
      .map((anchor) => ({
        anchor,
        start: Math.max(0, Math.min(anchor.startOffset, text.length)),
        end: Math.max(0, Math.min(anchor.endOffset, text.length)),
      }))
      .filter((item) => item.end > item.start);

    if (paraAnchors.length === 0) {
      return renderFormattedSlice(paragraph, 0, text.length, 'fmt');
    }

    // 按所有标注起止点切分原子区间，支持同段落内重叠/嵌套高亮与划线同时渲染。
    const pointSet = new Set<number>([0, text.length]);
    for (const item of paraAnchors) {
      pointSet.add(item.start);
      pointSet.add(item.end);
    }
    const points = Array.from(pointSet).sort((a, b) => a - b);
    const firstRenderedAnchor = new Set<string>();
    const segments: React.ReactNode[] = [];

    for (let i = 0; i < points.length - 1; i += 1) {
      const segStart = points[i];
      const segEnd = points[i + 1];
      if (segEnd <= segStart) continue;

      const covering = paraAnchors
        .filter((item) => item.start < segEnd && item.end > segStart)
        .sort((a, b) => b.end - b.start - (a.end - a.start));

      let node: React.ReactNode = renderFormattedSlice(
        paragraph,
        segStart,
        segEnd,
        `seg-${segStart}`
      );

      // 从内到外包裹，确保最内层（或更精确的）标注优先响应点击，同时每层都保留 data-anchor-group。
      for (let j = covering.length - 1; j >= 0; j -= 1) {
        const { anchor } = covering[j];
        const isActive = activeAnchorId === anchor.id;
        const isFirst = !firstRenderedAnchor.has(anchor.id);
        if (isFirst) firstRenderedAnchor.add(anchor.id);
        node = (
          <span
            key={`${anchor.id}-${segStart}`}
            data-anchor-id={isFirst ? anchor.id : undefined}
            data-anchor-group={anchor.id}
            className={[
              'book-anchor',
              anchor.style === 'highlight'
                ? 'book-anchor--highlight'
                : anchor.style === 'underline-wavy'
                  ? 'book-anchor--underline book-anchor--underline-wavy'
                  : anchor.style === 'underline-dashed'
                    ? 'book-anchor--underline book-anchor--underline-dashed'
                    : 'book-anchor--underline book-anchor--underline-solid',
              anchor.color ? `book-anchor--${anchor.color}` : '',
              isActive ? 'book-anchor--active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            onClick={(e) => {
              e.stopPropagation();
              onClickAnchor(anchor, { x: e.clientX, y: e.clientY });
            }}
            title={
              anchor.targetNodeId
                ? '点击聚焦右侧关联批注卡片'
                : '点击管理该标注'
            }
          >
            {node}
          </span>
        );
      }

      segments.push(
        <React.Fragment key={`slice-${segStart}`}>{node}</React.Fragment>
      );
    }

    return segments;
  };

  return (
    <div
      className={`book-pane ${isDraggingWireToBook ? 'book-pane--drop-target' : ''}`}
      onMouseUp={handleMouseUp}
      onTouchEnd={() => {
        window.setTimeout(handleMouseUp, 120);
      }}
    >
      {isDraggingWireToBook && (
        <div className="pdf-drop-hint-banner">
          松开鼠标即可将卡片连接到当前指向的书籍段落
        </div>
      )}
      <div ref={contentRef} className="book-page">
        {paragraphs.map((p) => {
          if (p.type === 'image') {
            return (
              <EpubImage
                key={p.id}
                paragraph={p}
                loader={epubImageLoader ?? null}
                scrollContainerRef={scrollContainerRef}
                onPreviewImage={onPreviewImage}
                onImageLoaded={onImageLoaded}
                onCreateImageCard={onCreateImageCard}
              />
            );
          }

          if (p.type === 'heading') {
            return (
              <div key={p.id} className="book-heading-wrap">
                <h2 className="book-heading" data-paragraph-id={p.id}>
                  {renderTextWithAnchors(p)}
                </h2>
                <div className="book-divider" />
              </div>
            );
          }

          if (p.type === 'stage') {
            return (
              <p key={p.id} className="book-stage" data-paragraph-id={p.id}>
                {renderTextWithAnchors(p)}
              </p>
            );
          }

          if (p.type === 'quote' && p.lines) {
            return (
              <blockquote key={p.id} className="book-quote-box">
                {p.lines.map((line) => (
                  <div
                    key={line.id}
                    className="book-quote-line"
                    data-paragraph-id={line.id}
                  >
                    {renderTextWithAnchors({
                      id: line.id,
                      type: 'prose',
                      text: line.text,
                    })}
                  </div>
                ))}
              </blockquote>
            );
          }

          if (p.type === 'prose') {
            return (
              <p key={p.id} className="book-prose" data-paragraph-id={p.id}>
                {renderTextWithAnchors(p)}
              </p>
            );
          }

          if (p.type === 'table' && p.rows) {
            return (
              <div key={p.id} className="book-table-wrap">
                <table className="book-table">
                  <thead>
                    <tr>
                      <th>Line</th>
                      <th>Image</th>
                      <th>Reading</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.rows.map((row) => (
                      <tr key={row.line}>
                        <td>{row.line}</td>
                        <td>{row.image}</td>
                        <td>{row.reading}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          }

          return null;
        })}
      </div>

      {selectionDraft &&
        (selectionMode === 'dock' ? (
          <MobileSelectionDock
            quote={selectionDraft.quote}
            crossParagraphTruncated={selectionDraft.crossParagraphTruncated}
            recentCards={recentCards}
            onAnnotate={handleAnnotateFromPopover}
            onDismiss={handleDismissPopover}
          />
        ) : (
          <SelectionPopover
            x={selectionDraft.popupX}
            y={selectionDraft.popupY}
            anchorBottomY={selectionDraft.popupBottomY}
            quote={selectionDraft.quote}
            selectedCardId={selectedCardId}
            onAnnotate={handleAnnotateFromPopover}
            onDismiss={handleDismissPopover}
          />
        ))}
    </div>
  );
});

interface EpubImageProps {
  paragraph: BookParagraph;
  loader: EpubImageLoader | null;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  onPreviewImage?: (blob: Blob, alt: string, paragraphId?: string) => void;
  onImageLoaded?: (imagePath?: string, width?: number, height?: number) => void;
  onCreateImageCard?: (
    paragraphId: string,
    blob: Blob,
    alt: string,
    anchorScreenY: number
  ) => void;
}

const EpubImage: React.FC<EpubImageProps> = ({
  paragraph,
  loader,
  scrollContainerRef,
  onPreviewImage,
  onImageLoaded,
  onCreateImageCard,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const blobRef = useRef<Blob | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  // 只在首次进入视口时触发一次加载；滚出视口后保留已加载的图片，
  // 避免它被卸载又重载，导致书页高度反复变化（闪烁 + 卡片错位）。
  const [shouldLoad, setShouldLoad] = useState(false);
  const [src, setSrc] = useState<string | null>(paragraph.imageSrc ?? null);
  const [failed, setFailed] = useState(false);

  // 卸载时释放唯一的 object URL
  useEffect(() => {
    return () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (paragraph.imageSrc) {
      blobRef.current = null;
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      setSrc(paragraph.imageSrc);
      setFailed(false);
      setShouldLoad(false);
      return;
    }

    if (shouldLoad) return;

    const el = wrapperRef.current;
    const root = scrollContainerRef.current;
    if (!el || !root) {
      setShouldLoad(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      {
        root,
        rootMargin: '500px 0px',
      }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [paragraph.imageSrc, scrollContainerRef, shouldLoad]);

  useEffect(() => {
    if (!shouldLoad || paragraph.imageSrc || !paragraph.imagePath) return;
    if (!loader) {
      setFailed(true);
      return;
    }

    let cancelled = false;
    setFailed(false);

    loader
      .readImage(paragraph.imagePath)
      .then((blob) => {
        if (cancelled) return;
        if (!blob) {
          setFailed(true);
          return;
        }
        blobRef.current = blob;
        if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
        const url = URL.createObjectURL(blob);
        objectUrlRef.current = url;
        setSrc(url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [shouldLoad, loader, paragraph.imagePath, paragraph.imageSrc]);

  const aspectRatio =
    paragraph.imageWidth && paragraph.imageHeight
      ? `${paragraph.imageWidth} / ${paragraph.imageHeight}`
      : undefined;
  const isInlineImage =
    paragraph.imageWidth !== undefined && paragraph.imageWidth <= 64;
  const inlineSize = isInlineImage ? paragraph.imageWidth : undefined;

  return (
    <div
      ref={wrapperRef}
      className={`book-epub-image ${
        isInlineImage ? 'book-epub-image--inline' : ''
      } ${!isInlineImage && aspectRatio ? 'book-epub-image--sized' : ''}`}
      data-paragraph-id={paragraph.id}
      style={
        !isInlineImage && aspectRatio ? { aspectRatio } : undefined
      }
    >
      {src ? (
        <>
          <img
            className="book-epub-image__img"
            src={src}
            alt={paragraph.imageAlt || ''}
            loading="eager"
            decoding="async"
            style={
              inlineSize
                ? { width: `${inlineSize}px`, height: 'auto' }
                : undefined
            }
            onLoad={(e) => {
              const img = e.currentTarget;
              onImageLoaded?.(
                paragraph.imagePath,
                img.naturalWidth || undefined,
                img.naturalHeight || undefined
              );
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (!onPreviewImage) return;
              if (blobRef.current) {
                onPreviewImage(blobRef.current, paragraph.imageAlt || '', paragraph.id);
                return;
              }
              if (paragraph.imageSrc) {
                fetch(paragraph.imageSrc)
                  .then((res) => res.blob())
                  .then((blob) => onPreviewImage(blob, paragraph.imageAlt || '', paragraph.id))
                  .catch(() => {});
              }
            }}
            onError={() => {
              setSrc(null);
              setFailed(true);
            }}
          />
          {!isInlineImage && onCreateImageCard && (
            <button
              type="button"
              className="book-epub-image__to-card"
              title="将这张插图直接生成右侧批注卡片"
              onClick={(e) => {
                e.stopPropagation();
                const rect = wrapperRef.current?.getBoundingClientRect();
                const screenY = rect ? rect.top : e.clientY;
                if (blobRef.current) {
                  onCreateImageCard(
                    paragraph.id,
                    blobRef.current,
                    paragraph.imageAlt || '',
                    screenY
                  );
                  return;
                }
                if (paragraph.imageSrc) {
                  fetch(paragraph.imageSrc)
                    .then((res) => res.blob())
                    .then((blob) =>
                      onCreateImageCard(
                        paragraph.id,
                        blob,
                        paragraph.imageAlt || '',
                        screenY
                      )
                    )
                    .catch(() => {});
                }
              }}
            >
              <MessageSquarePlus size={12} />
              <span>转成卡片</span>
            </button>
          )}
        </>
      ) : (
        <div
          className={`book-epub-image__placeholder ${
            failed ? 'book-epub-image__placeholder--error' : ''
          }`}
          style={
            isInlineImage
              ? { width: `${inlineSize}px`, height: `${inlineSize}px`, minHeight: 0 }
              : aspectRatio
                ? { aspectRatio }
                : undefined
          }
        >
          {isInlineImage ? '' : failed ? '图片无法显示' : '图片加载中…'}
        </div>
      )}
    </div>
  );
};
