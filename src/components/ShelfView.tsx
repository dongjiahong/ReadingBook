import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  FolderOpen,
  LayoutGrid,
  List,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { loadAllBookAnnotations } from '../services/db';
import { getCoverUrl } from '../services/library';
import type { SyncRuntimeSnapshot } from '../services/sync';
import type { BookRecord } from '../types';
import { SyncStatusBadge } from './SyncStatusBadge';

type ShelfSortKey = 'recent' | 'progress' | 'notes';
type ShelfViewMode = 'grid' | 'table';

const SHELF_VIEW_STORAGE_KEY = 'readingbook.shelfViewMode';

function loadShelfViewMode(): ShelfViewMode {
  try {
    const raw = window.localStorage.getItem(SHELF_VIEW_STORAGE_KEY);
    if (raw === 'table' || raw === 'grid') return raw;
  } catch {
    // ignore storage errors
  }
  return 'grid';
}

function formatLastOpened(ts: number | null): string {
  if (!ts) return '未读';
  const now = new Date();
  const d = new Date(ts);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfTarget) / 86_400_000);
  if (diffDays <= 0) return '今天';
  if (diffDays === 1) return '昨天';
  if (diffDays < 7) return `${diffDays} 天前`;
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  if (d.getFullYear() === now.getFullYear()) return `${mm}-${dd}`;
  return `${d.getFullYear()}-${mm}-${dd}`;
}

const PROCEDURAL_COVERS: { bg: string; fg: string; accent: string }[] = [
  { bg: 'linear-gradient(155deg, #2b3a4a 0%, #1c2733 100%)', fg: '#f3f6fa', accent: 'rgba(147, 197, 253, 0.35)' },
  { bg: 'linear-gradient(155deg, #4a352d 0%, #2f201b 100%)', fg: '#fbf5ee', accent: 'rgba(251, 191, 36, 0.35)' },
  { bg: 'linear-gradient(155deg, #27443b 0%, #192d27 100%)', fg: '#eefaf5', accent: 'rgba(110, 231, 183, 0.35)' },
  { bg: 'linear-gradient(155deg, #3e3252 0%, #261e36 100%)', fg: '#f5f2fb', accent: 'rgba(196, 181, 253, 0.35)' },
  { bg: 'linear-gradient(155deg, #54323c 0%, #361e26 100%)', fg: '#fdf2f5', accent: 'rgba(253, 164, 175, 0.35)' },
  { bg: 'linear-gradient(155deg, #34444a 0%, #1f2b30 100%)', fg: '#f1f7f9', accent: 'rgba(125, 211, 252, 0.35)' },
  { bg: 'linear-gradient(155deg, #4b432b 0%, #2e2919 100%)', fg: '#faf7ed', accent: 'rgba(253, 224, 71, 0.32)' },
  { bg: 'linear-gradient(155deg, #2f3640 0%, #1b1f26 100%)', fg: '#f4f6f8', accent: 'rgba(156, 163, 175, 0.38)' },
];

function pickProceduralCover(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return PROCEDURAL_COVERS[hash % PROCEDURAL_COVERS.length];
}

interface ShelfViewProps {
  books: BookRecord[];
  desktop: boolean;
  isMobile?: boolean;
  importing: boolean;
  error: string | null;
  isDragOver?: boolean;
  syncRuntime: SyncRuntimeSnapshot;
  onImport: () => void;
  onOpen: (book: BookRecord) => void;
  onDelete: (book: BookRecord) => void;
  onUpdateBookMeta?: (bookId: string, patch: { title: string; author: string }) => Promise<void>;
  onRevealInFolder?: (book: BookRecord) => void;
  onOpenSettings: () => void;
  onOpenSync: () => void;
}

interface BookStats {
  cards: number;
  images: number;
  anchors: number;
}

export const ShelfView: React.FC<ShelfViewProps> = ({
  books,
  desktop,
  isMobile = false,
  importing,
  error,
  isDragOver = false,
  syncRuntime,
  onImport,
  onOpen,
  onDelete,
  onUpdateBookMeta,
  onRevealInFolder,
  onOpenSettings,
  onOpenSync,
}) => {
  const [statsByBook, setStatsByBook] = useState<Record<string, BookStats>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<ShelfSortKey>('recent');
  const [viewMode, setViewMode] = useState<ShelfViewMode>(loadShelfViewMode);
  const [editingBook, setEditingBook] = useState<BookRecord | null>(null);

  const handleViewModeChange = (mode: ShelfViewMode) => {
    setViewMode(mode);
    try {
      window.localStorage.setItem(SHELF_VIEW_STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  };
  const [editTitle, setEditTitle] = useState('');
  const [editAuthor, setEditAuthor] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);

  useEffect(() => {
    if (!desktop || books.length === 0) return;
    let alive = true;
    void loadAllBookAnnotations()
      .then((list) => {
        if (!alive) return;
        const map: Record<string, BookStats> = {};
        for (const item of list) {
          const images = item.annotations.cards.reduce(
            (sum, c) => sum + (c.images?.length ?? 0),
            0
          );
          map[item.bookId] = {
            cards: item.annotations.cards.length,
            images,
            anchors: item.annotations.anchors.length,
          };
        }
        setStatsByBook(map);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [desktop, books]);

  const recentBook = books.find((b) => b.lastOpenedAt !== null) ?? books[0] ?? null;

  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? books.filter(
          (b) =>
            b.title.toLowerCase().includes(q) ||
            (b.author ?? '').toLowerCase().includes(q)
        )
      : [...books];

    if (sortBy === 'progress') {
      list.sort((a, b) => (b.progress ?? 0) - (a.progress ?? 0));
    } else if (sortBy === 'notes') {
      list.sort(
        (a, b) =>
          (statsByBook[b.id]?.cards ?? 0) - (statsByBook[a.id]?.cards ?? 0) ||
          (statsByBook[b.id]?.anchors ?? 0) - (statsByBook[a.id]?.anchors ?? 0)
      );
    }
    return list;
  }, [books, searchQuery, sortBy, statsByBook]);

  const openEditModal = (book: BookRecord) => {
    setEditingBook(book);
    setEditTitle(book.title);
    setEditAuthor(book.author || '');
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBook || !onUpdateBookMeta || !editTitle.trim()) return;
    setSavingMeta(true);
    try {
      await onUpdateBookMeta(editingBook.id, {
        title: editTitle.trim(),
        author: editAuthor.trim(),
      });
      setEditingBook(null);
    } finally {
      setSavingMeta(false);
    }
  };

  return (
    <div className="shelf">
      <header className="shelf__header" data-tauri-drag-region>
        <div className="shelf__brand" data-tauri-drag-region>
          <BookOpen size={16} />
          <h1>书架</h1>
          <span className="shelf__count">{books.length} 本</span>
        </div>
        <div className="shelf__actions">
          <button
            type="button"
            className="shelf__import"
            onClick={onImport}
            disabled={!desktop || importing}
          >
            {importing ? (
              <Loader2 size={14} className="topbar__spinner" />
            ) : (
              <Plus size={14} />
            )}
            {importing ? '导入中…' : '导入书籍'}
          </button>
          {desktop && (
            <SyncStatusBadge
              runtime={syncRuntime}
              variant={isMobile ? 'icon' : 'pill'}
              onClick={onOpenSync}
            />
          )}
          <button
            type="button"
            className="topbar__icon-btn"
            title="阅读设置"
            onClick={onOpenSettings}
          >
            <Settings size={15} />
          </button>
        </div>
      </header>

      {isDragOver && (
        <div className="shelf-drop-overlay" aria-live="polite">
          <div className="shelf-drop-overlay__card">
            <Upload size={26} />
            <strong>松开鼠标导入书籍</strong>
            <span>支持将 .epub / .pdf 直接拖入书架</span>
          </div>
        </div>
      )}

      <main className="shelf__body">
        {!desktop && (
          <div className="shelf__notice">
            书架与本地文件需要桌面版（Tauri）。当前是浏览器预览模式，可先用示例文档体验批注工作台。
          </div>
        )}
        {error && <div className="shelf__error">{error}</div>}

        {recentBook && !searchQuery.trim() && (
          <ContinueReadingHero
            book={recentBook}
            stats={statsByBook[recentBook.id]}
            onOpen={() => onOpen(recentBook)}
          />
        )}

        {books.length > 0 && (
          <div className="shelf__section-head">
            <span>
              全部书籍
              {searchQuery.trim() ? `（匹配 ${filteredBooks.length} 本）` : ''}
            </span>
            <div className="shelf__controls">
              <div className="shelf__search">
                <Search size={13} className="shelf__search-icon" />
                <input
                  type="text"
                  className="shelf__search-input"
                  placeholder="筛选书名或作者…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="shelf__search-clear"
                    title="清空筛选"
                    onClick={() => setSearchQuery('')}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
              <div className="shelf__sort" role="group" aria-label="排序方式">
                {(
                  [
                    { id: 'recent', label: '最近' },
                    { id: 'progress', label: '进度' },
                    { id: 'notes', label: '笔记' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`shelf__sort-btn ${sortBy === opt.id ? 'is-active' : ''}`}
                    onClick={() => setSortBy(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="shelf__view-toggle" role="group" aria-label="展示方式">
                <button
                  type="button"
                  className={`shelf__view-btn ${viewMode === 'grid' ? 'is-active' : ''}`}
                  title="网格视图"
                  aria-label="网格视图"
                  aria-pressed={viewMode === 'grid'}
                  onClick={() => handleViewModeChange('grid')}
                >
                  <LayoutGrid size={13} strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  className={`shelf__view-btn ${viewMode === 'table' ? 'is-active' : ''}`}
                  title="表格视图"
                  aria-label="表格视图"
                  aria-pressed={viewMode === 'table'}
                  onClick={() => handleViewModeChange('table')}
                >
                  <List size={13} strokeWidth={1.75} />
                </button>
              </div>
            </div>
          </div>
        )}

        {viewMode === 'grid' ? (
          <div className="shelf__grid">
            {filteredBooks.map((book) => (
              <BookCard
                key={book.id}
                book={book}
                stats={statsByBook[book.id]}
                onOpen={() => onOpen(book)}
                onEditMeta={onUpdateBookMeta ? () => openEditModal(book) : undefined}
                onRevealInFolder={onRevealInFolder}
                onDelete={onDelete}
              />
            ))}
            {desktop && !searchQuery.trim() && (
              <button
                type="button"
                className="shelf__add-tile"
                onClick={onImport}
                disabled={importing}
              >
                <Plus size={20} />
                <span>导入 EPUB / PDF</span>
              </button>
            )}
          </div>
        ) : (
          (filteredBooks.length > 0 || (desktop && !searchQuery.trim())) && (
            <div className="shelf-table" role="table" aria-label="书籍列表">
              <div className="shelf-table__head" role="row">
                <div className="shelf-table__th is-title" role="columnheader">书名</div>
                <div className="shelf-table__th is-author" role="columnheader">作者</div>
                <div className="shelf-table__th is-format" role="columnheader">格式</div>
                <div className="shelf-table__th is-progress" role="columnheader">阅读进度</div>
                <div className="shelf-table__th is-notes" role="columnheader">笔记</div>
                <div className="shelf-table__th is-recent" role="columnheader">最近阅读</div>
                <div className="shelf-table__th is-actions" role="columnheader" aria-label="操作" />
              </div>
              <div className="shelf-table__body" role="rowgroup">
                {filteredBooks.map((book) => (
                  <BookTableRow
                    key={book.id}
                    book={book}
                    stats={statsByBook[book.id]}
                    onOpen={() => onOpen(book)}
                    onEditMeta={onUpdateBookMeta ? () => openEditModal(book) : undefined}
                    onRevealInFolder={onRevealInFolder}
                    onDelete={onDelete}
                  />
                ))}
                {desktop && !searchQuery.trim() && (
                  <button
                    type="button"
                    className="shelf-table__add"
                    onClick={onImport}
                    disabled={importing}
                  >
                    <Plus size={14} strokeWidth={1.75} />
                    <span>导入 EPUB / PDF</span>
                  </button>
                )}
              </div>
            </div>
          )
        )}

        {books.length > 0 && filteredBooks.length === 0 && (
          <p className="shelf__hint">没有找到匹配「{searchQuery.trim()}」的书籍。</p>
        )}

        {desktop && books.length === 0 && (
          <p className="shelf__hint">
            书库是空的。点击上方导入或直接将 .epub / .pdf 拖到窗口中，批注与进度均保存在本地 SQLite。
          </p>
        )}
      </main>

      {editingBook && (
        <div className="settings-backdrop" onClick={() => setEditingBook(null)}>
          <form
            className="confirm-dialog shelf-edit-dialog"
            role="dialog"
            aria-label="编辑书籍信息"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleSaveMeta(e)}
          >
            <h2>编辑书籍信息</h2>
            <label className="shelf-edit-field">
              <span>书名</span>
              <input
                type="text"
                className="sync-input"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                autoFocus
                required
              />
            </label>
            <label className="shelf-edit-field">
              <span>作者</span>
              <input
                type="text"
                className="sync-input"
                placeholder="未知作者"
                value={editAuthor}
                onChange={(e) => setEditAuthor(e.target.value)}
              />
            </label>
            <div className="confirm-dialog__actions">
              <button
                type="button"
                className="confirm-dialog__cancel"
                onClick={() => setEditingBook(null)}
              >
                取消
              </button>
              <button
                type="submit"
                className="img-annotator-confirm-primary"
                disabled={savingMeta || !editTitle.trim()}
              >
                {savingMeta ? '保存中…' : '保存'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

interface ProceduralCoverProps {
  book: BookRecord;
  compact?: boolean;
}

const ProceduralCover: React.FC<ProceduralCoverProps> = ({ book, compact = false }) => {
  const palette = useMemo(() => pickProceduralCover(book.id), [book.id]);
  return (
    <div
      className={`book-card__gen-cover ${compact ? 'is-compact' : ''}`}
      style={{ background: palette.bg, color: palette.fg }}
    >
      <div
        className="book-card__gen-frame"
        style={{ borderColor: palette.accent }}
      >
        <div className="book-card__gen-title">{book.title}</div>
        {!compact && book.author && (
          <div className="book-card__gen-author">{book.author}</div>
        )}
      </div>
    </div>
  );
};

interface ContinueReadingHeroProps {
  book: BookRecord;
  stats?: BookStats;
  onOpen: () => void;
}

const ContinueReadingHero: React.FC<ContinueReadingHeroProps> = ({
  book,
  stats,
  onOpen,
}) => {
  const [coverUrl, setCoverUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    if (book.coverPath) {
      void getCoverUrl(book)
        .then((url) => {
          if (alive) setCoverUrl(url);
        })
        .catch(() => {});
    } else {
      setCoverUrl(null);
    }
    return () => {
      alive = false;
    };
  }, [book.id, book.coverPath]);

  const percent = Math.round((book.progress ?? 0) * 100);

  return (
    <section
      className="shelf-hero"
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="shelf-hero__cover">
        {coverUrl ? (
          <img src={coverUrl} alt={`${book.title} 封面`} />
        ) : (
          <ProceduralCover book={book} compact />
        )}
        <span className="book-card__spine" aria-hidden="true" />
      </div>

      <div className="shelf-hero__content">
        <div className="shelf-hero__eyebrow-row">
          <span className="shelf-hero__eyebrow">继续阅读</span>
          <span className="shelf-hero__format-badge">{book.format.toUpperCase()}</span>
        </div>
        <h2 className="shelf-hero__title">{book.title}</h2>
        <div className="shelf-hero__author">{book.author || '未知作者'}</div>

        <div className="shelf-hero__progress-row">
          <div className="shelf-hero__progress-bar">
            <span style={{ width: `${Math.min(100, percent)}%` }} />
          </div>
          <span className="shelf-hero__progress-text">
            {percent > 0 ? `已读 ${percent}%` : '刚开读 · 0%'}
          </span>
        </div>
      </div>

      <div className="shelf-hero__right">
        <div className="shelf-hero__metrics">
          <div className="shelf-hero__metric">
            <span className="shelf-hero__metric-num">{stats?.anchors ?? 0}</span>
            <span className="shelf-hero__metric-label">高亮</span>
          </div>
          <div className="shelf-hero__metric">
            <span className="shelf-hero__metric-num">{stats?.cards ?? 0}</span>
            <span className="shelf-hero__metric-label">批注卡</span>
          </div>
          <div className="shelf-hero__metric">
            <span className="shelf-hero__metric-num">{stats?.images ?? 0}</span>
            <span className="shelf-hero__metric-label">图表</span>
          </div>
        </div>

        <span className="shelf-hero__cta">
          <span>继续阅读</span>
          <ArrowRight size={14} />
        </span>
      </div>
    </section>
  );
};

interface BookCardProps {
  book: BookRecord;
  stats?: BookStats;
  onOpen: () => void;
  onEditMeta?: () => void;
  onRevealInFolder?: (book: BookRecord) => void;
  onDelete: (book: BookRecord) => void;
}

const BookCard: React.FC<BookCardProps> = ({
  book,
  stats,
  onOpen,
  onEditMeta,
  onRevealInFolder,
  onDelete,
}) => {
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    if (book.coverPath) {
      void getCoverUrl(book)
        .then((url) => {
          if (alive) setCoverUrl(url);
        })
        .catch(() => {});
    } else {
      setCoverUrl(null);
    }
    return () => {
      alive = false;
    };
  }, [book.id, book.coverPath]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.book-card__menu-wrap')) return;
      setMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [menuOpen]);

  const percent = Math.round((book.progress ?? 0) * 100);

  return (
    <div
      className="book-card"
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuOpen(true);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="book-card__cover">
        {coverUrl ? (
          <img src={coverUrl} alt={`${book.title} 封面`} loading="lazy" />
        ) : (
          <ProceduralCover book={book} />
        )}
        <span className="book-card__spine" aria-hidden="true" />
        <div
          className={`book-card__menu-wrap ${menuOpen ? 'is-open' : ''}`}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="book-card__more"
            title="管理书籍"
            aria-label="管理书籍"
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((v) => !v);
            }}
          >
            <MoreHorizontal size={14} />
          </button>
          {menuOpen && (
            <div className="book-card__menu" role="menu">
              {onEditMeta && (
                <button
                  type="button"
                  className="book-card__menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onEditMeta();
                  }}
                >
                  <Pencil size={12} />
                  <span>编辑信息</span>
                </button>
              )}
              {onRevealInFolder && (
                <button
                  type="button"
                  className="book-card__menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onRevealInFolder(book);
                  }}
                >
                  <FolderOpen size={12} />
                  <span>在文件夹中打开</span>
                </button>
              )}
              <button
                type="button"
                className="book-card__menu-item is-danger"
                onClick={() => {
                  setMenuOpen(false);
                  onDelete(book);
                }}
              >
                <Trash2 size={12} />
                <span>移除书籍</span>
              </button>
            </div>
          )}
        </div>
        {book.format === 'pdf' && <span className="book-card__format">PDF</span>}
      </div>

      <div className="book-card__info">
        <div className="book-card__title" title={book.title}>
          {book.title}
        </div>
        <div className="book-card__author">{book.author || '未知作者'}</div>
        <div className="book-card__progress">
          <span style={{ width: `${Math.min(100, percent)}%` }} />
        </div>
        <div className="book-card__meta">
          {percent > 0 ? `已读 ${percent}%` : '尚未开始'}
          {stats && stats.cards > 0 ? ` · ${stats.cards} 笔记` : ''}
        </div>
      </div>
    </div>
  );
};

const BookTableRow: React.FC<BookCardProps> = ({
  book,
  stats,
  onOpen,
  onEditMeta,
  onRevealInFolder,
  onDelete,
}) => {
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    if (book.coverPath) {
      void getCoverUrl(book)
        .then((url) => {
          if (alive) setCoverUrl(url);
        })
        .catch(() => {});
    } else {
      setCoverUrl(null);
    }
    return () => {
      alive = false;
    };
  }, [book.id, book.coverPath]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.shelf-table__menu-wrap')) return;
      setMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [menuOpen]);

  const percent = Math.round((book.progress ?? 0) * 100);
  const noteCount = stats?.cards ?? 0;

  return (
    <div
      className="shelf-table__row"
      role="row"
      tabIndex={0}
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuOpen(true);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="shelf-table__cell is-title" role="cell">
        <div className="shelf-table__thumb">
          {coverUrl ? (
            <img src={coverUrl} alt={`${book.title} 封面`} loading="lazy" />
          ) : (
            <ProceduralCover book={book} compact />
          )}
        </div>
        <div className="shelf-table__title-group">
          <span className="shelf-table__title" title={book.title}>
            {book.title}
          </span>
          <span className="shelf-table__mobile-sub">
            {book.author || '未知作者'} · {book.format.toUpperCase()}
          </span>
        </div>
      </div>

      <div className="shelf-table__cell is-author" role="cell" title={book.author || '未知作者'}>
        {book.author || '未知作者'}
      </div>

      <div className="shelf-table__cell is-format" role="cell">
        <span className="shelf-table__format">{book.format.toUpperCase()}</span>
      </div>

      <div className="shelf-table__cell is-progress" role="cell">
        <div className="shelf-table__progress-bar">
          <span style={{ width: `${Math.min(100, percent)}%` }} />
        </div>
        <span className="shelf-table__progress-val">
          {percent > 0 ? `${percent}%` : '未开始'}
        </span>
      </div>

      <div className="shelf-table__cell is-notes" role="cell">
        {noteCount > 0 ? `${noteCount}` : '—'}
      </div>

      <div className="shelf-table__cell is-recent" role="cell">
        {formatLastOpened(book.lastOpenedAt)}
      </div>

      <div
        className="shelf-table__cell is-actions"
        role="cell"
        onClick={(e) => e.stopPropagation()}
      >
        <div className={`shelf-table__menu-wrap ${menuOpen ? 'is-open' : ''}`}>
          <button
            type="button"
            className="shelf-table__more"
            title="管理书籍"
            aria-label="管理书籍"
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((v) => !v);
            }}
          >
            <MoreHorizontal size={14} strokeWidth={1.75} />
          </button>
          {menuOpen && (
            <div className="book-card__menu" role="menu">
              {onEditMeta && (
                <button
                  type="button"
                  className="book-card__menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onEditMeta();
                  }}
                >
                  <Pencil size={12} />
                  <span>编辑信息</span>
                </button>
              )}
              {onRevealInFolder && (
                <button
                  type="button"
                  className="book-card__menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onRevealInFolder(book);
                  }}
                >
                  <FolderOpen size={12} />
                  <span>在文件夹中打开</span>
                </button>
              )}
              <button
                type="button"
                className="book-card__menu-item is-danger"
                onClick={() => {
                  setMenuOpen(false);
                  onDelete(book);
                }}
              >
                <Trash2 size={12} />
                <span>移除书籍</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
