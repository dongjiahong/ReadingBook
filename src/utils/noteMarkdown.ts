import type {
  AnnotationCardItem,
  BookAnchor,
  BookNoteScope,
  BookParagraph,
  CardEdge,
  TocEntry,
} from '../types';

export interface NoteRefTarget {
  kind: 'card' | 'anchor' | 'para';
  id: string;
  label: string;
}

const REF_TOKEN_REGEX = /\[\[(card|anchor|para):([^|\]]+?)(?:\|([^\]]*))?\]\]/g;

export function formatNoteRefToken(
  kind: 'card' | 'anchor' | 'para',
  id: string,
  label: string
): string {
  const cleanLabel = label.replace(/[\r\n|\]]+/g, ' ').trim().slice(0, 36) || '定位原文';
  return `[[${kind}:${id}|${cleanLabel}]]`;
}

export function stripNoteRefTokensForExport(md: string): string {
  return md.replace(REF_TOKEN_REGEX, (_full, _kind, _id, label?: string) => {
    const clean = (label || '').trim();
    return clean ? `（引自：${clean}）` : '';
  });
}

export function extractNoteRefTokens(text: string): NoteRefTarget[] {
  const results: NoteRefTarget[] = [];
  let match: RegExpExecArray | null;
  REF_TOKEN_REGEX.lastIndex = 0;
  while ((match = REF_TOKEN_REGEX.exec(text)) !== null) {
    const rawKind = match[1];
    results.push({
      kind: rawKind === 'card' ? 'card' : rawKind === 'para' ? 'para' : 'anchor',
      id: match[2],
      label: (match[3] || '').trim() || '定位原文',
    });
  }
  return results;
}

interface ChapterRange {
  tocTarget: string;
  label: string;
  startOrder: number;
  endOrder: number;
}

function buildChapterRanges(
  toc: TocEntry[],
  paragraphs: BookParagraph[]
): {
  paraIndex: Map<string, number>;
  ranges: ChapterRange[];
} {
  const paraIndex = new Map<string, number>();
  paragraphs.forEach((p, idx) => paraIndex.set(p.id, idx));

  const epubItems = toc
    .filter((t) => t.kind === 'epub')
    .map((t) => ({
      target: t.target,
      label: t.label.trim(),
      order: paraIndex.get(t.target) ?? -1,
    }))
    .filter((t) => t.order >= 0)
    .sort((a, b) => a.order - b.order);

  const pdfItems = toc
    .filter((t) => t.kind === 'pdf')
    .map((t) => ({
      target: t.target,
      label: t.label.trim(),
      order: Number(t.target) || 0,
    }))
    .filter((t) => t.order > 0)
    .sort((a, b) => a.order - b.order);

  const source = epubItems.length > 0 ? epubItems : pdfItems;
  const ranges: ChapterRange[] = [];
  for (let i = 0; i < source.length; i += 1) {
    const cur = source[i];
    const next = source[i + 1];
    ranges.push({
      tocTarget: cur.target,
      label: cur.label,
      startOrder: cur.order,
      endOrder: next ? next.order : Number.POSITIVE_INFINITY,
    });
  }
  return { paraIndex, ranges };
}

function getAnchorPositionOrder(
  anchor: BookAnchor,
  paraIndex: Map<string, number>
): number {
  if (anchor.pdfPage && anchor.pdfPage > 0) return anchor.pdfPage;
  return paraIndex.get(anchor.paragraphId) ?? -1;
}

export function resolveChapterTargetForAnchor(
  anchor: BookAnchor,
  toc: TocEntry[],
  paragraphs: BookParagraph[]
): string | null {
  const { paraIndex, ranges } = buildChapterRanges(toc, paragraphs);
  if (ranges.length === 0) return null;
  const pos = getAnchorPositionOrder(anchor, paraIndex);
  if (pos < 0) return null;
  for (const r of ranges) {
    if (pos >= r.startOrder && pos < r.endOrder) {
      return r.tocTarget;
    }
  }
  return ranges[ranges.length - 1]?.tocTarget ?? null;
}

/**
 * Collects cards and highlights belonging to a chapter (or the whole book)
 * and renders a structured Markdown draft with clickable backlinks.
 */
export function buildDraftFromAnnotations(params: {
  scope: BookNoteScope;
  tocTarget?: string;
  tocLabel?: string;
  bookTitle: string;
  toc: TocEntry[];
  paragraphs: BookParagraph[];
  anchors: BookAnchor[];
  cards: AnnotationCardItem[];
  edges: CardEdge[];
}): { markdown: string; itemCount: number } {
  const {
    scope,
    tocTarget,
    tocLabel,
    toc,
    paragraphs,
    anchors,
    cards,
    edges,
  } = params;

  const { paraIndex, ranges } = buildChapterRanges(toc, paragraphs);
  const anchorById = new Map<string, BookAnchor>();
  for (const a of anchors) anchorById.set(a.id, a);
  const cardById = new Map<string, AnnotationCardItem>();
  for (const c of cards) cardById.set(c.id, c);

  const childrenByParent = new Map<string, string[]>();
  const hasIncoming = new Set<string>();
  for (const edge of edges) {
    if (!cardById.has(edge.source) || !cardById.has(edge.target)) continue;
    const list = childrenByParent.get(edge.source) ?? [];
    list.push(edge.target);
    childrenByParent.set(edge.source, list);
    hasIncoming.add(edge.target);
  }

  const targetRange =
    scope === 'chapter' && tocTarget
      ? ranges.find((r) => r.tocTarget === tocTarget) ?? null
      : null;

  const matchesScope = (anchor?: BookAnchor): boolean => {
    if (scope !== 'chapter' || !targetRange) return true;
    if (!anchor) return false;
    const pos = getAnchorPositionOrder(anchor, paraIndex);
    if (pos < 0) return false;
    return pos >= targetRange.startOrder && pos < targetRange.endOrder;
  };

  const sortKeyForAnchor = (anchor?: BookAnchor, fallbackY = 0): number => {
    if (!anchor) return 900_000_000 + Math.round(fallbackY);
    if (anchor.pdfPage) return anchor.pdfPage * 10_000;
    const pIdx = paraIndex.get(anchor.paragraphId) ?? 800_000;
    return pIdx * 1000 + anchor.startOffset;
  };

  const matchedAnchoredCards = cards
    .filter((c) => {
      if (!c.anchorId) return false;
      const a = anchorById.get(c.anchorId);
      return Boolean(a && matchesScope(a));
    })
    .sort((a, b) => {
      const ka = sortKeyForAnchor(anchorById.get(a.anchorId!), a.y);
      const kb = sortKeyForAnchor(anchorById.get(b.anchorId!), b.y);
      return ka - kb;
    });

  const matchedPlainAnchors = anchors
    .filter((a) => !a.targetNodeId && a.quote.trim() && matchesScope(a))
    .sort((a, b) => sortKeyForAnchor(a) - sortKeyForAnchor(b));

  const matchedFreeCards =
    scope === 'book'
      ? cards
          .filter((c) => !c.anchorId && !hasIncoming.has(c.id) && c.body.trim())
          .sort((a, b) => a.y - b.y)
      : [];

  const totalCount =
    matchedAnchoredCards.length + matchedPlainAnchors.length + matchedFreeCards.length;

  if (totalCount === 0) {
    return { markdown: '', itemCount: 0 };
  }

  const lines: string[] = [];
  const heading =
    scope === 'chapter'
      ? `## ${tocLabel?.trim() || '本章'}批注汇总`
      : '## 全书批注汇总';
  lines.push(heading);
  lines.push('');

  const visited = new Set<string>();
  const appendCardTree = (card: AnnotationCardItem, depth: number) => {
    if (visited.has(card.id)) return;
    visited.add(card.id);
    const indent = '  '.repeat(depth);
    const body = card.body.trim();
    const shortPreview =
      body.split('\n')[0]?.trim().slice(0, 18) || '查看卡片';
    const refToken = formatNoteRefToken('card', card.id, shortPreview);
    if (body) {
      const bodyLines = body.split('\n');
      lines.push(`${indent}- ${bodyLines[0]} ${refToken}`);
      for (let i = 1; i < bodyLines.length; i += 1) {
        if (bodyLines[i].trim()) {
          lines.push(`${indent}  ${bodyLines[i]}`);
        }
      }
    } else if ((card.images?.length ?? 0) > 0) {
      lines.push(`${indent}- （附图笔记 ×${card.images!.length}） ${refToken}`);
    }
    const childIds = childrenByParent.get(card.id) ?? [];
    for (const cid of childIds) {
      const child = cardById.get(cid);
      if (child) appendCardTree(child, depth + 1);
    }
  };

  for (const card of matchedAnchoredCards) {
    const anchor = anchorById.get(card.anchorId!)!;
    const quoteText = anchor.quote.trim().replace(/\n+/g, ' ');
    if (quoteText) {
      const shortQuote = quoteText.length > 160 ? `${quoteText.slice(0, 160)}…` : quoteText;
      const loc = anchor.pdfPage ? ` P.${anchor.pdfPage}` : '';
      lines.push(`> ${shortQuote}${loc}`);
      lines.push('');
    }
    appendCardTree(card, 0);
    lines.push('');
  }

  if (matchedPlainAnchors.length > 0) {
    lines.push('### 划线摘录');
    lines.push('');
    for (const anchor of matchedPlainAnchors) {
      const quoteText = anchor.quote.trim().replace(/\n+/g, ' ');
      const shortLabel = quoteText.slice(0, 16);
      const refToken = formatNoteRefToken('anchor', anchor.id, shortLabel);
      lines.push(`- ${quoteText} ${refToken}`);
    }
    lines.push('');
  }

  if (matchedFreeCards.length > 0) {
    lines.push('### 自由思考卡片');
    lines.push('');
    for (const card of matchedFreeCards) {
      appendCardTree(card, 0);
    }
    lines.push('');
  }

  return { markdown: lines.join('\n').trim(), itemCount: totalCount };
}
