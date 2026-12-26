import React, { useEffect, useMemo, useState } from 'react';
import { Bookmark, Image as ImageIcon, Quote, X } from 'lucide-react';
import { ANCHOR_COLORS } from './SelectionPopover';
import type {
  AnchorColor,
  AnnotationCardItem,
  BookAnchor,
  BookParagraph,
  TocEntry,
} from '../types';
import type { SearchResultAction } from './SearchModal';
import { formatNoteRefToken } from '../utils/noteMarkdown';

interface AnnotationDrawerProps {
  anchors: BookAnchor[];
  cards: AnnotationCardItem[];
  paragraphs: BookParagraph[];
  toc?: TocEntry[];
  initialTagFilter?: string | null;
  onCiteToNote?: (token: string) => void;
  onClose: () => void;
  onSelect: (action: SearchResultAction) => void;
}

type ColorFilter = 'all' | AnchorColor;

interface ReviewEntry {
  key: string;
  color: AnchorColor;
  quote: string;
  note: string;
  tags: string[];
  imageCount: number;
  thumbUrl?: string;
  isPlainAnchor: boolean;
  locationLabel: string;
  orderKey: number;
  refKind: 'card' | 'anchor';
  refId: string;
  refLabel: string;
  action: SearchResultAction;
}

function resolveAnchorColor(anchor?: BookAnchor): AnchorColor {
  if (!anchor) return 'blue';
  if (anchor.color) return anchor.color;
  if (
    anchor.style === 'underline' ||
    anchor.style === 'underline-wavy' ||
    anchor.style === 'underline-dashed' ||
    anchor.kind === 'revision'
  ) {
    return 'green';
  }
  if (anchor.kind === 'thought') return 'blue';
  return 'amber';
}

function extractTags(text: string): string[] {
  const matches = text.match(/#[\w\u4e00-\u9fa5/-]+/g);
  if (!matches) return [];
  return Array.from(new Set(matches));
}

const SWATCH_MAP: Record<AnchorColor, string> = {
  amber: '#eab308',
  green: '#16a34a',
  rose: '#e11d48',
  blue: '#2563eb',
};

export const AnnotationDrawer: React.FC<AnnotationDrawerProps> = ({
  anchors,
  cards,
  paragraphs,
  toc = [],
  initialTagFilter = null,
  onCiteToNote,
  onClose,
  onSelect,
}) => {
  const [colorFilter, setColorFilter] = useState<ColorFilter>('all');
  const [tagFilter, setTagFilter] = useState<string | null>(initialTagFilter);
  const [imagesOnly, setImagesOnly] = useState(false);
  const [cardsOnly, setCardsOnly] = useState(false);

  useEffect(() => {
    if (initialTagFilter) setTagFilter(initialTagFilter);
  }, [initialTagFilter]);

  const allEntries = useMemo<ReviewEntry[]>(() => {
    const paraIndex = new Map<string, number>();
    paragraphs.forEach((p, idx) => paraIndex.set(p.id, idx));

    const epubTocSorted = toc
      .filter((t) => t.kind === 'epub')
      .map((t) => ({
        label: t.label.trim(),
        paraIdx: paraIndex.get(t.target) ?? -1,
      }))
      .filter((t) => t.paraIdx >= 0)
      .sort((a, b) => a.paraIdx - b.paraIdx);

    const pdfTocSorted = toc
      .filter((t) => t.kind === 'pdf')
      .map((t) => ({
        label: t.label.trim(),
        page: Number(t.target) || 0,
      }))
      .filter((t) => t.page > 0)
      .sort((a, b) => a.page - b.page);

    const resolveChapterLabel = (anchor?: BookAnchor): string => {
      if (!anchor) return '自由卡片';
      if (anchor.pdfPage) {
        let matched = '';
        for (const item of pdfTocSorted) {
          if (item.page <= anchor.pdfPage) matched = item.label;
          else break;
        }
        return matched ? `P.${anchor.pdfPage} · ${matched}` : `P.${anchor.pdfPage}`;
      }
      const pIdx = paraIndex.get(anchor.paragraphId);
      if (pIdx !== undefined && epubTocSorted.length > 0) {
        let matched = '';
        for (const item of epubTocSorted) {
          if (item.paraIdx <= pIdx) matched = item.label;
          else break;
        }
        if (matched) return matched;
      }
      return '书页批注';
    };

    const anchorById = new Map<string, BookAnchor>();
    for (const a of anchors) anchorById.set(a.id, a);

    const list: ReviewEntry[] = [];

    for (const card of cards) {
      const anchor = card.anchorId ? anchorById.get(card.anchorId) : undefined;
      const color = resolveAnchorColor(anchor);
      const orderKey = anchor
        ? anchor.pdfPage
          ? anchor.pdfPage * 10000
          : (paraIndex.get(anchor.paragraphId) ?? 900000) * 1000 + anchor.startOffset
        : 990000000 + Math.round(card.y);
      const locationLabel = resolveChapterLabel(anchor);
      const trimmedNote = card.body.trim();
      const trimmedQuote = anchor?.quote?.trim() || '';

      list.push({
        key: `card-${card.id}`,
        color,
        quote: trimmedQuote,
        note: trimmedNote,
        tags: extractTags(card.body),
        imageCount: card.images?.length ?? 0,
        thumbUrl: card.images?.[0]?.thumbUrl || undefined,
        isPlainAnchor: false,
        locationLabel,
        orderKey,
        refKind: 'card',
        refId: card.id,
        refLabel:
          trimmedNote.split('\n')[0]?.trim().slice(0, 20) ||
          trimmedQuote.slice(0, 20) ||
          '批注卡片',
        action: { kind: 'card', cardId: card.id, anchorId: card.anchorId },
      });
    }

    for (const anchor of anchors) {
      if (anchor.targetNodeId) continue;
      const color = resolveAnchorColor(anchor);
      const orderKey = anchor.pdfPage
        ? anchor.pdfPage * 10000
        : (paraIndex.get(anchor.paragraphId) ?? 900000) * 1000 + anchor.startOffset;
      const chapter = resolveChapterLabel(anchor);
      const styleLabel = anchor.style === 'highlight' ? '高亮' : '划线';
      const trimmedQuote = anchor.quote.trim();

      list.push({
        key: `anchor-${anchor.id}`,
        color,
        quote: trimmedQuote,
        note: '',
        tags: [],
        imageCount: 0,
        isPlainAnchor: true,
        locationLabel:
          chapter === '书页批注'
            ? `纯${styleLabel}`
            : `${chapter} · ${styleLabel}`,
        orderKey,
        refKind: 'anchor',
        refId: anchor.id,
        refLabel: trimmedQuote.slice(0, 20) || '原文标注',
        action: { kind: 'anchor', anchorId: anchor.id },
      });
    }

    list.sort((a, b) => a.orderKey - b.orderKey);
    return list;
  }, [anchors, cards, paragraphs, toc]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of allEntries) {
      for (const tag of item.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12);
  }, [allEntries]);

  const countsByColor = useMemo(() => {
    const counts: Record<AnchorColor, number> = {
      amber: 0,
      green: 0,
      rose: 0,
      blue: 0,
    };
    for (const e of allEntries) counts[e.color] += 1;
    return counts;
  }, [allEntries]);

  const filtered = useMemo(() => {
    return allEntries.filter((item) => {
      if (colorFilter !== 'all' && item.color !== colorFilter) return false;
      if (tagFilter && !item.tags.includes(tagFilter)) return false;
      if (imagesOnly && item.imageCount === 0) return false;
      if (cardsOnly && item.isPlainAnchor) return false;
      return true;
    });
  }, [allEntries, colorFilter, tagFilter, imagesOnly, cardsOnly]);

  return (
    <aside className="review-drawer" aria-label="批注复盘列表">
      <div className="review-drawer__header">
        <div className="review-drawer__title">
          <Bookmark size={14} />
          <span>批注复盘</span>
          <span className="review-drawer__count">{allEntries.length}</span>
        </div>
        <button
          type="button"
          className="topbar__icon-btn"
          title="关闭批注列表 (Esc)"
          onClick={onClose}
        >
          <X size={14} />
        </button>
      </div>

      <div className="review-drawer__filters">
        <div className="review-drawer__color-row">
          <button
            type="button"
            className={`review-chip ${colorFilter === 'all' ? 'is-active' : ''}`}
            onClick={() => setColorFilter('all')}
          >
            全部 {allEntries.length}
          </button>
          {ANCHOR_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`review-chip ${colorFilter === c.id ? 'is-active' : ''}`}
              title={`仅看${c.label}`}
              onClick={() =>
                setColorFilter((prev) => (prev === c.id ? 'all' : c.id))
              }
            >
              <span
                className="review-chip__dot"
                style={{ background: c.swatch }}
              />
              <span>{countsByColor[c.id]}</span>
            </button>
          ))}
        </div>

        <div className="review-drawer__toggle-row">
          <button
            type="button"
            className={`review-chip ${imagesOnly ? 'is-active' : ''}`}
            onClick={() => setImagesOnly((v) => !v)}
          >
            <ImageIcon size={11} />
            <span>仅看附图</span>
          </button>
          <button
            type="button"
            className={`review-chip ${cardsOnly ? 'is-active' : ''}`}
            onClick={() => setCardsOnly((v) => !v)}
          >
            <span>仅看卡片</span>
          </button>
          {tagFilter && (
            <button
              type="button"
              className="review-chip is-active"
              title="点击清除标签筛选"
              onClick={() => setTagFilter(null)}
            >
              <span>{tagFilter}</span>
              <X size={10} />
            </button>
          )}
        </div>

        {allTags.length > 0 && (
          <div className="review-drawer__toggle-row">
            {allTags.map(([tag, count]) => (
              <button
                key={tag}
                type="button"
                className={`review-chip ${tagFilter === tag ? 'is-active' : ''}`}
                onClick={() =>
                  setTagFilter((prev) => (prev === tag ? null : tag))
                }
              >
                <span>
                  {tag} ({count})
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="review-drawer__list">
        {filtered.length === 0 ? (
          <div className="review-drawer__empty">当前筛选条件下没有批注</div>
        ) : (
          filtered.map((item) => (
            <div
              key={item.key}
              className="review-item"
              role="button"
              tabIndex={0}
              onClick={() => onSelect(item.action)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(item.action);
                }
              }}
            >
              <div className="review-item__meta">
                <span
                  className="review-item__dot"
                  style={{ background: SWATCH_MAP[item.color] }}
                />
                <span className="review-item__loc" title={item.locationLabel}>
                  {item.locationLabel}
                </span>
                {item.imageCount > 0 && (
                  <span className="review-item__img-badge">
                    <ImageIcon size={10} />×{item.imageCount}
                  </span>
                )}
                {onCiteToNote && (
                  <button
                    type="button"
                    className="review-item__cite-btn"
                    title="引用这条批注到右侧书本笔记"
                    onClick={(e) => {
                      e.stopPropagation();
                      const token = formatNoteRefToken(
                        item.refKind,
                        item.refId,
                        item.refLabel
                      );
                      onCiteToNote(token);
                    }}
                  >
                    <Quote size={10} />
                    <span>引用</span>
                  </button>
                )}
              </div>

              {item.note && (
                <div className="review-item__note">{item.note}</div>
              )}

              {item.quote && (
                <div className="review-item__quote">“{item.quote}”</div>
              )}

              {item.thumbUrl && (
                <img
                  src={item.thumbUrl}
                  alt="附图缩略图"
                  className="review-item__thumb"
                  loading="lazy"
                />
              )}
            </div>
          ))
        )}
      </div>
    </aside>
  );
};
