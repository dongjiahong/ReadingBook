import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, FileText, Search, StickyNote, Terminal, X } from 'lucide-react';
import { loadAllBookAnnotations, type BookAnnotationsSummary } from '../services/db';
import { isDesktop } from '../services/library';
import type { AnnotationCardItem, BookAnchor, BookParagraph } from '../types';

type SearchScope = 'notes' | 'book' | 'all' | 'commands';

export interface QuickCommand {
  id: string;
  label: string;
  keywords?: string;
  shortcut?: string;
  run: () => void;
}

export type SearchResultAction =
  | { kind: 'card'; cardId: string; anchorId?: string }
  | { kind: 'anchor'; anchorId: string }
  | { kind: 'paragraph'; paragraphId: string }
  | { kind: 'other-book'; bookId: string; cardId?: string; anchorId?: string }
  | { kind: 'command'; run: () => void };

interface SearchResultItem {
  id: string;
  title: string;
  subtitle?: string;
  badge: string;
  action: SearchResultAction;
}

interface SearchModalProps {
  open: boolean;
  currentBookId: string;
  currentBookTitle: string;
  paragraphs: BookParagraph[];
  anchors: BookAnchor[];
  cards: AnnotationCardItem[];
  commands?: QuickCommand[];
  onClose: () => void;
  onSelect: (action: SearchResultAction) => void;
}

function buildSnippet(text: string, query: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!query) return clean.slice(0, 90);
  const idx = clean.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return clean.slice(0, 90);
  const start = Math.max(0, idx - 24);
  const end = Math.min(clean.length, idx + query.length + 56);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

function renderHighlightedSnippet(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
  if (parts.length === 1) return text;
  const lowerQ = q.toLowerCase();
  return parts.map((part, idx) =>
    part.toLowerCase() === lowerQ ? (
      <mark key={idx} className="search-modal__mark">
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export const SearchModal: React.FC<SearchModalProps> = ({
  open,
  currentBookId,
  currentBookTitle,
  paragraphs,
  anchors,
  cards,
  commands = [],
  onClose,
  onSelect,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScope>('notes');
  const [activeIndex, setActiveIndex] = useState(0);
  const [allBooksData, setAllBooksData] = useState<BookAnnotationsSummary[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open || scope !== 'all' || !isDesktop()) return;
    let alive = true;
    void loadAllBookAnnotations()
      .then((rows) => {
        if (alive) setAllBooksData(rows);
      })
      .catch(() => {
        if (alive) setAllBooksData([]);
      });
    return () => {
      alive = false;
    };
  }, [open, scope]);

  const results = useMemo<SearchResultItem[]>(() => {
    const rawQuery = query.trim();
    const isCommandPrefix = rawQuery.startsWith('>') && commands.length > 0;
    const effectiveScope: SearchScope = isCommandPrefix ? 'commands' : scope;
    const q = (isCommandPrefix ? rawQuery.slice(1).trim() : rawQuery).toLowerCase();
    const items: SearchResultItem[] = [];

    if (effectiveScope === 'commands') {
      for (const cmd of commands) {
        const haystack = `${cmd.label} ${cmd.keywords ?? ''}`.toLowerCase();
        if (q && !haystack.includes(q)) continue;
        items.push({
          id: `cmd-${cmd.id}`,
          title: cmd.label,
          badge: cmd.shortcut || '命令',
          action: { kind: 'command', run: cmd.run },
        });
      }
      return items;
    }

    if (scope === 'notes') {
      const anchorById = new Map(anchors.map((a) => [a.id, a]));
      for (const card of cards) {
        const anchor = card.anchorId ? anchorById.get(card.anchorId) : undefined;
        const body = card.body.trim();
        const quote = anchor?.quote.trim() ?? '';
        const haystack = `${body}\n${quote}`.toLowerCase();
        if (q && !haystack.includes(q)) continue;
        const label =
          body ||
          quote ||
          ((card.images?.length ?? 0) > 0 ? `图片卡片 ×${card.images?.length}` : '空卡片');
        items.push({
          id: `card-${card.id}`,
          title: buildSnippet(label, q),
          subtitle: quote && body && quote !== body ? `原文：${buildSnippet(quote, q)}` : undefined,
          badge: (card.images?.length ?? 0) > 0 ? `图×${card.images?.length}` : '卡片',
          action: { kind: 'card', cardId: card.id, anchorId: card.anchorId },
        });
      }
      for (const anchor of anchors) {
        if (anchor.targetNodeId) continue;
        const quote = anchor.quote.trim();
        if (!quote) continue;
        if (q && !quote.toLowerCase().includes(q)) continue;
        items.push({
          id: `anc-${anchor.id}`,
          title: buildSnippet(quote, q),
          badge: anchor.style === 'highlight' ? '高亮' : '划线',
          action: { kind: 'anchor', anchorId: anchor.id },
        });
      }
      return items.slice(0, 60);
    }

    if (scope === 'book') {
      if (!q) return [];
      for (const p of paragraphs) {
        const text = p.text?.trim();
        if (!text) continue;
        if (!text.toLowerCase().includes(q)) continue;
        items.push({
          id: `para-${p.id}`,
          title: buildSnippet(text, q),
          badge: p.type === 'heading' ? '标题' : '正文',
          action: { kind: 'paragraph', paragraphId: p.id },
        });
        if (items.length >= 45) break;
      }
      return items;
    }

    // scope === 'all'（跨书批注搜索）
    const dataset: BookAnnotationsSummary[] = allBooksData ?? [
      {
        bookId: currentBookId,
        bookTitle: currentBookTitle,
        annotations: { anchors, cards, edges: [] },
      },
    ];
    for (const entry of dataset) {
      const anchorById = new Map(entry.annotations.anchors.map((a) => [a.id, a]));
      for (const card of entry.annotations.cards) {
        const anchor = card.anchorId ? anchorById.get(card.anchorId) : undefined;
        const body = card.body.trim();
        const quote = anchor?.quote.trim() ?? '';
        const haystack = `${entry.bookTitle}\n${body}\n${quote}`.toLowerCase();
        if (q && !haystack.includes(q)) continue;
        const label = body || quote || ((card.images?.length ?? 0) > 0 ? '图片卡片' : '');
        if (!label) continue;
        const isCurrent = entry.bookId === currentBookId;
        items.push({
          id: `all-${entry.bookId}-${card.id}`,
          title: buildSnippet(label, q),
          subtitle: `《${entry.bookTitle}》`,
          badge: isCurrent ? '本书' : '切换书',
          action: isCurrent
            ? { kind: 'card', cardId: card.id, anchorId: card.anchorId }
            : {
                kind: 'other-book',
                bookId: entry.bookId,
                cardId: card.id,
                anchorId: card.anchorId,
              },
        });
        if (items.length >= 60) return items;
      }
    }
    return items;
  }, [query, scope, anchors, cards, paragraphs, allBooksData, currentBookId, currentBookTitle, commands]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, scope]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // 避免中文/日文输入法（IME）选词按 Enter 时误触列表第 0 条命令
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => Math.min(Math.max(0, results.length - 1), prev + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
    } else if (e.key === 'Enter') {
      // 若当前焦点在顶部 Tab 按钮上，让按钮自己处理点击，不要误执行列表第 0 项
      const target = e.target as HTMLElement | null;
      if (target?.closest('.search-modal__tab')) return;
      if (results[activeIndex]) {
        e.preventDefault();
        const chosen = results[activeIndex].action;
        onClose();
        if (chosen.kind === 'command') chosen.run();
        else onSelect(chosen);
      }
    }
  };

  const switchScope = (next: SearchScope) => {
    setScope(next);
    if (next !== 'commands' && query.trim().startsWith('>')) {
      setQuery((prev) => prev.replace(/^\s*>\s*/, ''));
    }
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  return (
    <div
      className="search-modal-backdrop"
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="search-modal" onKeyDown={handleKeyDown}>
        <div className="search-modal__input-row">
          <Search size={15} className="search-modal__icon" />
          <input
            ref={inputRef}
            type="text"
            className="search-modal__input"
            placeholder={
              scope === 'commands'
                ? '输入快捷命令（如 排列、深色、导出、听书、目录）…'
                : scope === 'book'
                  ? '输入关键词搜索本书原文段落…'
                  : scope === 'all'
                    ? '搜索书库中所有书籍的批注卡片…'
                    : commands.length > 0
                      ? '搜索批注卡片与划线，或输入 > 执行快捷命令…'
                      : '搜索当前书的批注卡片与划线…'
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            type="button"
            className="topbar__icon-btn"
            title="关闭 (Esc)"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="search-modal__tabs">
          <button
            type="button"
            className={`search-modal__tab ${scope === 'notes' ? 'is-active' : ''}`}
            onClick={() => switchScope('notes')}
          >
            <StickyNote size={12} />
            <span>本书批注</span>
          </button>
          <button
            type="button"
            className={`search-modal__tab ${scope === 'book' ? 'is-active' : ''}`}
            onClick={() => switchScope('book')}
          >
            <FileText size={12} />
            <span>本书原文</span>
          </button>
          {isDesktop() && (
            <button
              type="button"
              className={`search-modal__tab ${scope === 'all' ? 'is-active' : ''}`}
              onClick={() => switchScope('all')}
            >
              <BookOpen size={12} />
              <span>全部书籍批注</span>
            </button>
          )}
          {commands.length > 0 && (
            <button
              type="button"
              className={`search-modal__tab ${scope === 'commands' ? 'is-active' : ''}`}
              onClick={() => switchScope('commands')}
            >
              <Terminal size={12} />
              <span>快捷命令</span>
            </button>
          )}
        </div>

        <div className="search-modal__list">
          {results.length === 0 ? (
            <div className="search-modal__empty">
              {scope === 'book' && !query.trim()
                ? '输入关键词开始搜索正文内容'
                : '没有找到匹配的结果'}
            </div>
          ) : (
            results.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                className={`search-modal__item ${idx === activeIndex ? 'is-active' : ''}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                  if (item.action.kind === 'command') item.action.run();
                  else onSelect(item.action);
                }}
              >
                <div className="search-modal__item-main">
                  <span className="search-modal__item-title">
                    {renderHighlightedSnippet(item.title, query)}
                  </span>
                  {item.subtitle && (
                    <span className="search-modal__item-sub">
                      {renderHighlightedSnippet(item.subtitle, query)}
                    </span>
                  )}
                </div>
                <span className="search-modal__badge">{item.badge}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
