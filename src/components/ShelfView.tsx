import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
  FolderOpen,
  FolderPlus,
  LayoutGrid,
  Library,
  List,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { loadAllBookAnnotations, updateBookTotalParagraphs } from '../services/db';
import { getCoverUrl, getPdfPageCount } from '../services/library';
import type { SyncRuntimeSnapshot } from '../services/sync';
import type { BookRecord } from '../types';
import {
  createShelfGroup,
  deleteShelfGroup,
  getBookGroupId,
  loadShelfLayout,
  moveBookInLayout,
  renameShelfGroup,
  reorderShelfGroup,
  resolveShelfSections,
  saveShelfLayout,
  UNGROUPED_ID,
  type ShelfLayout,
} from '../utils/shelfLayout';
import { SyncStatusBadge } from './SyncStatusBadge';

type ShelfSortKey = 'custom' | 'recent' | 'progress' | 'notes';
type ShelfViewMode = 'shelf' | 'grid' | 'table';

const SHELF_VIEW_STORAGE_KEY = 'readingbook.shelfViewMode';

function loadShelfViewMode(): ShelfViewMode {
  try {
    const raw = window.localStorage.getItem(SHELF_VIEW_STORAGE_KEY);
    if (raw === 'shelf' || raw === 'table' || raw === 'grid') return raw;
  } catch {
    // ignore storage errors
  }
  return 'shelf';
}

function formatReadProgress(book: BookRecord, compact = false): string {
  const reads = Math.max(0, book.readCount ?? 0);
  const percent = Math.round((book.progress ?? 0) * 100);
  if (reads === 0) {
    if (percent >= 98) return '已读完';
    if (percent > 0) return compact ? `${percent}%` : `已读 ${percent}%`;
    return compact ? '未开始' : '尚未开始';
  }
  if (percent >= 98) return `已读 ${reads + 1} 遍`;
  if (percent > 0) return `第 ${reads + 1} 遍 · ${percent}%`;
  return compact ? `第 ${reads + 1} 遍` : `已读 ${reads} 遍 · 重读中`;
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
  onUpdateBookMeta?: (
    bookId: string,
    patch: { title: string; author: string; readCount?: number }
  ) => Promise<void>;
  onToggleStar?: (book: BookRecord) => void;
  onStartReread?: (book: BookRecord) => void;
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
  onToggleStar,
  onStartReread,
  onRevealInFolder,
  onOpenSettings,
  onOpenSync,
}) => {
  const [statsByBook, setStatsByBook] = useState<Record<string, BookStats>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [starredOnly, setStarredOnly] = useState(false);
  const [shelfLayout, setShelfLayout] = useState<ShelfLayout>(loadShelfLayout);
  const [viewMode, setViewMode] = useState<ShelfViewMode>(loadShelfViewMode);
  const [sortBy, setSortBy] = useState<ShelfSortKey>(() =>
    loadShelfViewMode() === 'shelf' ? 'custom' : 'recent'
  );
  const [editingBook, setEditingBook] = useState<BookRecord | null>(null);
  const [newGroupModal, setNewGroupModal] = useState<{ bookId?: string } | null>(null);
  const [newGroupName, setNewGroupName] = useState('');

  const updateShelfLayout = (updater: (prev: ShelfLayout) => ShelfLayout) => {
    setShelfLayout((prev) => {
      const next = updater(prev);
      saveShelfLayout(next);
      return next;
    });
  };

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
  const [editReadCount, setEditReadCount] = useState('0');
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
  const starredCount = useMemo(() => books.filter((b) => b.starred).length, [books]);
  const isFiltering = Boolean(searchQuery.trim()) || starredOnly;

  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let list = q
      ? books.filter(
          (b) =>
            b.title.toLowerCase().includes(q) ||
            (b.author ?? '').toLowerCase().includes(q)
        )
      : [...books];

    if (starredOnly) {
      list = list.filter((b) => b.starred);
    }

    if (sortBy === 'progress') {
      list.sort(
        (a, b) =>
          (b.readCount ?? 0) + (b.progress ?? 0) - ((a.readCount ?? 0) + (a.progress ?? 0))
      );
    } else if (sortBy === 'notes') {
      list.sort(
        (a, b) =>
          (statsByBook[b.id]?.cards ?? 0) - (statsByBook[a.id]?.cards ?? 0) ||
          (statsByBook[b.id]?.anchors ?? 0) - (statsByBook[a.id]?.anchors ?? 0)
      );
    }
    return list;
  }, [books, searchQuery, starredOnly, sortBy, statsByBook]);

  const shelfSections = useMemo(
    () => resolveShelfSections(filteredBooks, shelfLayout, sortBy === 'custom'),
    [filteredBooks, shelfLayout, sortBy]
  );
  const hasCustomGroups = shelfLayout.groups.length > 0;

  const openEditModal = (book: BookRecord) => {
    setEditingBook(book);
    setEditTitle(book.title);
    setEditAuthor(book.author || '');
    setEditReadCount(String(Math.max(0, book.readCount ?? 0)));
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBook || !onUpdateBookMeta || !editTitle.trim()) return;
    setSavingMeta(true);
    try {
      const parsedReads = Number.parseInt(editReadCount, 10);
      await onUpdateBookMeta(editingBook.id, {
        title: editTitle.trim(),
        author: editAuthor.trim(),
        readCount: Number.isFinite(parsedReads) ? Math.max(0, parsedReads) : 0,
      });
      setEditingBook(null);
    } finally {
      setSavingMeta(false);
    }
  };

  const openNewGroupModal = (bookId?: string) => {
    setNewGroupName('');
    setNewGroupModal({ bookId });
  };

  const handleCreateGroupSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newGroupName.trim();
    if (!trimmed) return;
    const bookToAssign = newGroupModal?.bookId;
    updateShelfLayout((prev) => {
      const { layout, group } = createShelfGroup(prev, trimmed);
      if (bookToAssign) {
        return moveBookInLayout(layout, books, bookToAssign, group.id);
      }
      return layout;
    });
    setSortBy('custom');
    setNewGroupModal(null);
    setNewGroupName('');
  };

  const handleMoveBook = (
    bookId: string,
    targetGroupId: string,
    anchorBookId?: string,
    position: 'before' | 'after' = 'before'
  ) => {
    updateShelfLayout((prev) =>
      moveBookInLayout(prev, filteredBooks, bookId, targetGroupId, anchorBookId, position)
    );
    if (sortBy !== 'custom') setSortBy('custom');
  };

  const handleRenameGroup = (groupId: string, name: string) => {
    updateShelfLayout((prev) => renameShelfGroup(prev, groupId, name));
  };

  const handleDeleteGroup = (groupId: string) => {
    updateShelfLayout((prev) => deleteShelfGroup(prev, groupId));
  };

  const handleReorderGroup = (groupId: string, direction: 'up' | 'down') => {
    updateShelfLayout((prev) => reorderShelfGroup(prev, groupId, direction));
  };

  useEffect(() => {
    if (!editingBook && !newGroupModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (newGroupModal) setNewGroupModal(null);
      else if (editingBook) setEditingBook(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingBook, newGroupModal]);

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
                    { id: 'custom', label: '自定义' },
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
              {(starredCount > 0 || starredOnly) && (
                <button
                  type="button"
                  className={`shelf__star-filter ${starredOnly ? 'is-active' : ''}`}
                  title={starredOnly ? '显示全部书籍' : '只看标星好书'}
                  aria-pressed={starredOnly}
                  onClick={() => setStarredOnly((v) => !v)}
                >
                  <Star
                    size={12}
                    strokeWidth={1.8}
                    fill={starredOnly ? 'currentColor' : 'none'}
                  />
                  <span>好书{starredCount > 0 ? ` ${starredCount}` : ''}</span>
                </button>
              )}
              <button
                type="button"
                className="shelf__group-btn"
                title="新建分组"
                onClick={() => openNewGroupModal()}
              >
                <FolderPlus size={13} strokeWidth={1.75} />
                <span>分组</span>
              </button>
              <div className="shelf__view-toggle" role="group" aria-label="展示方式">
                <button
                  type="button"
                  className={`shelf__view-btn ${viewMode === 'shelf' ? 'is-active' : ''}`}
                  title="实体书架视图"
                  aria-label="实体书架视图"
                  aria-pressed={viewMode === 'shelf'}
                  onClick={() => handleViewModeChange('shelf')}
                >
                  <Library size={13} strokeWidth={1.75} />
                </button>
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

        {viewMode === 'shelf' ? (
          <Bookshelf25D
            books={filteredBooks}
            desktop={desktop}
            statsByBook={statsByBook}
            layout={shelfLayout}
            useCustomOrder={sortBy === 'custom'}
            isFiltering={isFiltering}
            isMobile={isMobile}
            showAddSlot={desktop && !isFiltering}
            importing={importing}
            onImport={onImport}
            onOpen={onOpen}
            onEditMeta={onUpdateBookMeta ? openEditModal : undefined}
            onToggleStar={onToggleStar}
            onStartReread={onStartReread}
            onRevealInFolder={onRevealInFolder}
            onDelete={onDelete}
            onMoveBook={handleMoveBook}
            onCreateGroup={(bookId) => openNewGroupModal(bookId)}
            onRenameGroup={handleRenameGroup}
            onDeleteGroup={handleDeleteGroup}
            onReorderGroup={handleReorderGroup}
          />
        ) : viewMode === 'grid' ? (
          hasCustomGroups ? (
            <div className="shelf-grouped-views">
              {shelfSections.groups
                .filter((g) => !isFiltering || g.books.length > 0)
                .map((group, idx, arr) => (
                  <section key={group.id} className="shelf-group-section">
                    <ShelfGroupHeader
                      groupId={group.id}
                      name={group.name}
                      count={group.books.length}
                      canMoveUp={idx > 0}
                      canMoveDown={idx < arr.length - 1}
                      onRename={(name) => handleRenameGroup(group.id, name)}
                      onDelete={() => handleDeleteGroup(group.id)}
                      onReorder={(dir) => handleReorderGroup(group.id, dir)}
                    />
                    {group.books.length > 0 ? (
                      <div className="shelf__grid">
                        {group.books.map((book) => (
                          <BookCard
                            key={book.id}
                            book={book}
                            stats={statsByBook[book.id]}
                            shelfLayout={shelfLayout}
                            onMoveToGroup={(gid) => handleMoveBook(book.id, gid)}
                            onCreateGroupForBook={() => openNewGroupModal(book.id)}
                            onOpen={() => onOpen(book)}
                            onEditMeta={onUpdateBookMeta ? () => openEditModal(book) : undefined}
                            onToggleStar={onToggleStar}
                            onStartReread={onStartReread}
                            onRevealInFolder={onRevealInFolder}
                            onDelete={onDelete}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="shelf-group-empty">该分组暂无书籍，可在书籍菜单中「移至分组」</div>
                    )}
                  </section>
                ))}
              {(shelfSections.ungrouped.length > 0 || (desktop && !isFiltering)) && (
                <section className="shelf-group-section">
                  <ShelfGroupHeader
                    groupId={UNGROUPED_ID}
                    name="未分组"
                    count={shelfSections.ungrouped.length}
                  />
                  <div className="shelf__grid">
                    {shelfSections.ungrouped.map((book) => (
                      <BookCard
                        key={book.id}
                        book={book}
                        stats={statsByBook[book.id]}
                        shelfLayout={shelfLayout}
                        onMoveToGroup={(gid) => handleMoveBook(book.id, gid)}
                        onCreateGroupForBook={() => openNewGroupModal(book.id)}
                        onOpen={() => onOpen(book)}
                        onEditMeta={onUpdateBookMeta ? () => openEditModal(book) : undefined}
                        onToggleStar={onToggleStar}
                        onStartReread={onStartReread}
                        onRevealInFolder={onRevealInFolder}
                        onDelete={onDelete}
                      />
                    ))}
                    {desktop && !isFiltering && (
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
                </section>
              )}
            </div>
          ) : (
            <div className="shelf__grid">
              {shelfSections.ungrouped.map((book) => (
                <BookCard
                  key={book.id}
                  book={book}
                  stats={statsByBook[book.id]}
                  shelfLayout={shelfLayout}
                  onMoveToGroup={(gid) => handleMoveBook(book.id, gid)}
                  onCreateGroupForBook={() => openNewGroupModal(book.id)}
                  onOpen={() => onOpen(book)}
                  onEditMeta={onUpdateBookMeta ? () => openEditModal(book) : undefined}
                  onToggleStar={onToggleStar}
                  onStartReread={onStartReread}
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
          )
        ) : hasCustomGroups ? (
          <div className="shelf-grouped-views">
            {shelfSections.groups
              .filter((g) => !isFiltering || g.books.length > 0)
              .map((group, idx, arr) => (
                <section key={group.id} className="shelf-group-section">
                  <ShelfGroupHeader
                    groupId={group.id}
                    name={group.name}
                    count={group.books.length}
                    canMoveUp={idx > 0}
                    canMoveDown={idx < arr.length - 1}
                    onRename={(name) => handleRenameGroup(group.id, name)}
                    onDelete={() => handleDeleteGroup(group.id)}
                    onReorder={(dir) => handleReorderGroup(group.id, dir)}
                  />
                  {group.books.length > 0 ? (
                    <div className="shelf-table" role="table" aria-label={group.name}>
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
                        {group.books.map((book) => (
                          <BookTableRow
                            key={book.id}
                            book={book}
                            stats={statsByBook[book.id]}
                            shelfLayout={shelfLayout}
                            onMoveToGroup={(gid) => handleMoveBook(book.id, gid)}
                            onCreateGroupForBook={() => openNewGroupModal(book.id)}
                            onOpen={() => onOpen(book)}
                            onEditMeta={onUpdateBookMeta ? () => openEditModal(book) : undefined}
                            onToggleStar={onToggleStar}
                            onStartReread={onStartReread}
                            onRevealInFolder={onRevealInFolder}
                            onDelete={onDelete}
                          />
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="shelf-group-empty">该分组暂无书籍，可在书籍菜单中「移至分组」</div>
                  )}
                </section>
              ))}
            {(shelfSections.ungrouped.length > 0 || (desktop && !isFiltering)) && (
              <section className="shelf-group-section">
                <ShelfGroupHeader
                  groupId={UNGROUPED_ID}
                  name="未分组"
                  count={shelfSections.ungrouped.length}
                />
                <div className="shelf-table" role="table" aria-label="未分组书籍">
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
                    {shelfSections.ungrouped.map((book) => (
                      <BookTableRow
                        key={book.id}
                        book={book}
                        stats={statsByBook[book.id]}
                        shelfLayout={shelfLayout}
                        onMoveToGroup={(gid) => handleMoveBook(book.id, gid)}
                        onCreateGroupForBook={() => openNewGroupModal(book.id)}
                        onOpen={() => onOpen(book)}
                        onEditMeta={onUpdateBookMeta ? () => openEditModal(book) : undefined}
                        onToggleStar={onToggleStar}
                        onStartReread={onStartReread}
                        onRevealInFolder={onRevealInFolder}
                        onDelete={onDelete}
                      />
                    ))}
                    {desktop && !isFiltering && (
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
              </section>
            )}
          </div>
        ) : (
          (shelfSections.ungrouped.length > 0 || (desktop && !isFiltering)) && (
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
                {shelfSections.ungrouped.map((book) => (
                  <BookTableRow
                    key={book.id}
                    book={book}
                    stats={statsByBook[book.id]}
                    shelfLayout={shelfLayout}
                    onMoveToGroup={(gid) => handleMoveBook(book.id, gid)}
                    onCreateGroupForBook={() => openNewGroupModal(book.id)}
                    onOpen={() => onOpen(book)}
                    onEditMeta={onUpdateBookMeta ? () => openEditModal(book) : undefined}
                    onToggleStar={onToggleStar}
                    onStartReread={onStartReread}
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
            <label className="shelf-edit-field">
              <span>已完整读完遍数</span>
              <input
                type="number"
                min={0}
                max={99}
                className="sync-input"
                value={editReadCount}
                onChange={(e) => setEditReadCount(e.target.value)}
              />
              <span className="shelf-edit-hint">0 表示首读，1 表示已读完 1 遍（当前为第 2 遍）</span>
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
                className="confirm-dialog__primary"
                disabled={savingMeta || !editTitle.trim()}
              >
                {savingMeta ? '保存中…' : '保存'}
              </button>
            </div>
          </form>
        </div>
      )}

      {newGroupModal && (
        <div className="settings-backdrop" onClick={() => setNewGroupModal(null)}>
          <form
            className="confirm-dialog shelf-edit-dialog"
            role="dialog"
            aria-label="新建分组"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateGroupSubmit}
          >
            <h2>新建书架分组</h2>
            <label className="shelf-edit-field">
              <span>分组名称</span>
              <input
                type="text"
                className="sync-input"
                placeholder="例如：交易与投资、认知与系统…"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                autoFocus
                required
              />
            </label>
            <div className="confirm-dialog__actions">
              <button
                type="button"
                className="confirm-dialog__cancel"
                onClick={() => setNewGroupModal(null)}
              >
                取消
              </button>
              <button
                type="submit"
                className="confirm-dialog__primary"
                disabled={!newGroupName.trim()}
              >
                创建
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
          {book.starred && (
            <span className="shelf-hero__star-badge" title="标星好书">
              <Star size={11} fill="currentColor" strokeWidth={1.75} />
              好书
            </span>
          )}
        </div>
        <h2 className="shelf-hero__title">{book.title}</h2>
        <div className="shelf-hero__author">{book.author || '未知作者'}</div>

        <div className="shelf-hero__progress-row">
          <div className="shelf-hero__progress-bar">
            <span style={{ width: `${Math.min(100, percent)}%` }} />
          </div>
          <span className="shelf-hero__progress-text">
            {formatReadProgress(book)}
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

interface ShelfGroupHeaderProps {
  groupId: string;
  name: string;
  count: number;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  onRename?: (name: string) => void;
  onDelete?: () => void;
  onReorder?: (dir: 'up' | 'down') => void;
}

const ShelfGroupHeader: React.FC<ShelfGroupHeaderProps> = ({
  groupId,
  name,
  count,
  canMoveUp,
  canMoveDown,
  onRename,
  onDelete,
  onReorder,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const isUngrouped = groupId === UNGROUPED_ID;

  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== name && onRename) {
      onRename(trimmed);
    } else {
      setDraft(name);
    }
    setEditing(false);
  };

  return (
    <div className="shelf-group-head">
      <div className="shelf-group-head__left">
        {editing && !isUngrouped ? (
          <input
            type="text"
            className="shelf-group-head__input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') {
                setDraft(name);
                setEditing(false);
              }
            }}
            autoFocus
          />
        ) : (
          <h3
            className="shelf-group-head__title"
            onDoubleClick={() => {
              if (!isUngrouped && onRename) {
                setDraft(name);
                setEditing(true);
              }
            }}
            title={!isUngrouped ? '双击重命名分组' : undefined}
          >
            {name}
          </h3>
        )}
        <span className="shelf-group-head__count">{count} 本</span>
      </div>
      {!isUngrouped && (
        <div className="shelf-group-head__actions">
          {onReorder && canMoveUp && (
            <button
              type="button"
              className="shelf-group-head__btn"
              title="上移分组"
              onClick={() => onReorder('up')}
            >
              <ArrowUp size={12} />
            </button>
          )}
          {onReorder && canMoveDown && (
            <button
              type="button"
              className="shelf-group-head__btn"
              title="下移分组"
              onClick={() => onReorder('down')}
            >
              <ArrowDown size={12} />
            </button>
          )}
          {onRename && (
            <button
              type="button"
              className="shelf-group-head__btn"
              title="重命名分组"
              onClick={() => {
                setDraft(name);
                setEditing(true);
              }}
            >
              <Pencil size={11.5} />
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              className="shelf-group-head__btn is-danger"
              title="删除分组（书籍将保留在未分组）"
              onClick={onDelete}
            >
              <Trash2 size={11.5} />
            </button>
          )}
        </div>
      )}
    </div>
  );
};

interface BookGroupMenuSectionProps {
  bookId: string;
  shelfLayout?: ShelfLayout;
  onMoveToGroup?: (groupId: string) => void;
  onCreateGroupForBook?: () => void;
  onClose: () => void;
}

const BookGroupMenuSection: React.FC<BookGroupMenuSectionProps> = ({
  bookId,
  shelfLayout,
  onMoveToGroup,
  onCreateGroupForBook,
  onClose,
}) => {
  if (!shelfLayout || !onMoveToGroup) return null;
  const currentGroupId = getBookGroupId(shelfLayout, bookId);
  return (
    <>
      <div className="book-card__menu-sep" />
      <div className="book-card__menu-label">移至分组</div>
      {shelfLayout.groups.map((g) => {
        const active = currentGroupId === g.id;
        return (
          <button
            key={g.id}
            type="button"
            className={`book-card__menu-item ${active ? 'is-checked' : ''}`}
            onClick={() => {
              onClose();
              if (!active) onMoveToGroup(g.id);
            }}
          >
            <span className="book-card__menu-check">
              {active && <Check size={11} />}
            </span>
            <span className="book-card__menu-truncate">{g.name}</span>
          </button>
        );
      })}
      {currentGroupId !== UNGROUPED_ID && (
        <button
          type="button"
          className="book-card__menu-item"
          onClick={() => {
            onClose();
            onMoveToGroup(UNGROUPED_ID);
          }}
        >
          <span className="book-card__menu-check" />
          <span>移出分组</span>
        </button>
      )}
      {onCreateGroupForBook && (
        <button
          type="button"
          className="book-card__menu-item"
          onClick={() => {
            onClose();
            onCreateGroupForBook();
          }}
        >
          <FolderPlus size={12} />
          <span>新建分组…</span>
        </button>
      )}
      <div className="book-card__menu-sep" />
    </>
  );
};

interface BookCardProps {
  book: BookRecord;
  stats?: BookStats;
  shelfLayout?: ShelfLayout;
  onMoveToGroup?: (groupId: string) => void;
  onCreateGroupForBook?: () => void;
  onOpen: () => void;
  onEditMeta?: () => void;
  onToggleStar?: (book: BookRecord) => void;
  onStartReread?: (book: BookRecord) => void;
  onRevealInFolder?: (book: BookRecord) => void;
  onDelete: (book: BookRecord) => void;
}

const BookCard: React.FC<BookCardProps> = ({
  book,
  stats,
  shelfLayout,
  onMoveToGroup,
  onCreateGroupForBook,
  onOpen,
  onEditMeta,
  onToggleStar,
  onStartReread,
  onRevealInFolder,
  onDelete,
}) => {
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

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
      if (menuWrapRef.current?.contains(e.target as Node)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const percent = Math.round((book.progress ?? 0) * 100);

  return (
    <div
      className={`book-card ${book.starred ? 'is-starred' : ''}`}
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
        {book.starred && (
          <button
            type="button"
            className="book-card__star-pip"
            title="已标为好书 · 点击取消"
            aria-label="取消好书标记"
            onClick={(e) => {
              e.stopPropagation();
              onToggleStar?.(book);
            }}
          >
            <Star size={11} fill="currentColor" strokeWidth={1.75} />
          </button>
        )}
        <div
          ref={menuWrapRef}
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
              {onToggleStar && (
                <button
                  type="button"
                  className={`book-card__menu-item ${book.starred ? 'is-star-active' : ''}`}
                  onClick={() => {
                    setMenuOpen(false);
                    onToggleStar(book);
                  }}
                >
                  <Star size={12} fill={book.starred ? 'currentColor' : 'none'} />
                  <span>{book.starred ? '取消好书' : '标为好书'}</span>
                </button>
              )}
              {onStartReread && (
                <button
                  type="button"
                  className="book-card__menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onStartReread(book);
                  }}
                >
                  <RotateCcw size={12} />
                  <span>开始第 {(book.readCount ?? 0) + 2} 遍重读</span>
                </button>
              )}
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
              <BookGroupMenuSection
                bookId={book.id}
                shelfLayout={shelfLayout}
                onMoveToGroup={onMoveToGroup}
                onCreateGroupForBook={onCreateGroupForBook}
                onClose={() => setMenuOpen(false)}
              />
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
          {formatReadProgress(book)}
          {stats && stats.cards > 0 ? ` · ${stats.cards} 笔记` : ''}
        </div>
      </div>
    </div>
  );
};

const BookTableRow: React.FC<BookCardProps> = ({
  book,
  stats,
  shelfLayout,
  onMoveToGroup,
  onCreateGroupForBook,
  onOpen,
  onEditMeta,
  onToggleStar,
  onStartReread,
  onRevealInFolder,
  onDelete,
}) => {
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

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
      if (menuWrapRef.current?.contains(e.target as Node)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const percent = Math.round((book.progress ?? 0) * 100);
  const noteCount = stats?.cards ?? 0;

  return (
    <div
      className={`shelf-table__row ${book.starred ? 'is-starred' : ''}`}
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
            {book.starred && (
              <Star
                size={12}
                className="shelf-table__star-icon"
                fill="currentColor"
                strokeWidth={1.75}
                aria-label="好书"
              />
            )}
            <span className="shelf-table__title-text">{book.title}</span>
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
          {formatReadProgress(book, true)}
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
        <div ref={menuWrapRef} className={`shelf-table__menu-wrap ${menuOpen ? 'is-open' : ''}`}>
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
              {onToggleStar && (
                <button
                  type="button"
                  className={`book-card__menu-item ${book.starred ? 'is-star-active' : ''}`}
                  onClick={() => {
                    setMenuOpen(false);
                    onToggleStar(book);
                  }}
                >
                  <Star size={12} fill={book.starred ? 'currentColor' : 'none'} />
                  <span>{book.starred ? '取消好书' : '标为好书'}</span>
                </button>
              )}
              {onStartReread && (
                <button
                  type="button"
                  className="book-card__menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onStartReread(book);
                  }}
                >
                  <RotateCcw size={12} />
                  <span>开始第 {(book.readCount ?? 0) + 2} 遍重读</span>
                </button>
              )}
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
              <BookGroupMenuSection
                bookId={book.id}
                shelfLayout={shelfLayout}
                onMoveToGroup={onMoveToGroup}
                onCreateGroupForBook={onCreateGroupForBook}
                onClose={() => setMenuOpen(false)}
              />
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

interface Bookshelf25DProps {
  books: BookRecord[];
  desktop: boolean;
  statsByBook: Record<string, BookStats>;
  layout: ShelfLayout;
  useCustomOrder: boolean;
  isFiltering: boolean;
  isMobile: boolean;
  showAddSlot: boolean;
  importing: boolean;
  onImport: () => void;
  onOpen: (book: BookRecord) => void;
  onEditMeta?: (book: BookRecord) => void;
  onRevealInFolder?: (book: BookRecord) => void;
  onDelete: (book: BookRecord) => void;
  onMoveBook: (
    bookId: string,
    targetGroupId: string,
    anchorBookId?: string,
    position?: 'before' | 'after'
  ) => void;
  onCreateGroup: (bookId?: string) => void;
  onRenameGroup: (groupId: string, name: string) => void;
  onToggleStar?: (book: BookRecord) => void;
  onStartReread?: (book: BookRecord) => void;
  onDeleteGroup: (groupId: string) => void;
  onReorderGroup: (groupId: string, direction: 'up' | 'down') => void;
}

interface SpinePalette {
  bg: string;
  fg: string;
  band: string;
  isLight?: boolean;
}

const SPINE_PALETTES: SpinePalette[] = [
  { bg: '#253447', fg: '#eef3f8', band: 'rgba(219, 234, 254, 0.28)' }, // slate navy
  { bg: '#8c4a3c', fg: '#fdf4f0', band: 'rgba(254, 215, 170, 0.34)' }, // warm terracotta
  { bg: '#274239', fg: '#edf7f2', band: 'rgba(167, 243, 208, 0.28)' }, // forest pine
  { bg: '#e6dfd1', fg: '#2b261f', band: 'rgba(58, 48, 36, 0.2)', isLight: true }, // cream linen
  { bg: '#4a354d', fg: '#f6f0f8', band: 'rgba(233, 213, 255, 0.28)' }, // muted plum
  { bg: '#957036', fg: '#fefaf0', band: 'rgba(254, 240, 138, 0.34)' }, // warm ochre
  { bg: '#2b2e33', fg: '#f1f3f5', band: 'rgba(229, 231, 235, 0.24)' }, // charcoal ink
  { bg: '#50675a', fg: '#f2f7f4', band: 'rgba(209, 250, 229, 0.28)' }, // sage mist
  { bg: '#5d2c36', fg: '#fcf2f4', band: 'rgba(254, 205, 211, 0.28)' }, // burgundy cloth
  { bg: '#cfc6b6', fg: '#2b2620', band: 'rgba(58, 48, 36, 0.22)', isLight: true }, // warm stone
  { bg: '#2d4d57', fg: '#eef7fa', band: 'rgba(186, 230, 253, 0.28)' }, // dusty teal
  { bg: '#43332a', fg: '#f8f2ec', band: 'rgba(253, 230, 138, 0.26)' }, // espresso leather
];

function hashBookId(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function getSpineMetrics(
  book: BookRecord,
  isMobile: boolean,
  lengthOverride?: number
) {
  const hash = hashBookId(book.id);
  const palette = SPINE_PALETTES[hash % SPINE_PALETTES.length];

  const rawCount =
    typeof lengthOverride === 'number' && lengthOverride > 0
      ? lengthOverride
      : typeof book.totalParagraphs === 'number' && book.totalParagraphs > 0
        ? book.totalParagraphs
        : 0;

  // Map PDF exact pages & EPUB paragraph counts onto a unified page-equivalent scale
  let estimatedPages: number | null = null;
  let pageLabel: string | null = null;
  if (rawCount > 0) {
    if (book.format === 'pdf') {
      estimatedPages = rawCount;
      pageLabel = `${estimatedPages} 页`;
    } else {
      estimatedPages = Math.max(12, Math.round(rawCount / 6.5));
      pageLabel = `约 ${estimatedPages} 页`;
    }
  }

  // Dynamic spine thickness: 28~68px desktop (24~54px mobile) reflecting actual book length
  let thicknessNorm: number;
  if (estimatedPages !== null) {
    const minPages = 40;
    const maxPages = 900;
    const clamped = Math.min(maxPages, Math.max(minPages, estimatedPages));
    const linear = (clamped - minPages) / (maxPages - minPages);
    thicknessNorm = Math.pow(linear, 0.68);
  } else {
    thicknessNorm = 0.28 + (((hash >>> 4) % 40) / 100);
  }
  // Organic height variation: PDFs slightly taller like folios/textbooks
  const heightSeed = ((hash >>> 8) % 100) / 100;
  const minH = isMobile
    ? book.format === 'pdf' ? 174 : 160
    : book.format === 'pdf' ? 208 : 190;
  const spanH = isMobile ? 22 : 28;
  const height = Math.round(minH + heightSeed * spanH);

  // Starred books stand face-out displaying their full cover
  const isFaceOut = Boolean(book.starred);
  const spineWidth = isMobile
    ? Math.round(24 + thicknessNorm * 30)
    : Math.round(28 + thicknessNorm * 40);
  const width = isFaceOut
    ? Math.min(isMobile ? 114 : 142, Math.max(isMobile ? 96 : 120, Math.round(height * 0.66)))
    : spineWidth;

  return { width, height, palette, pageLabel, isFaceOut };
}

interface ShelfCluster {
  groupId: string;
  name: string;
  books: BookRecord[];
  isCustom: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
}

type ShelfSlot =
  | {
      kind: 'bookend';
      groupId: string;
      name: string;
      count: number;
      isCustom: boolean;
      canMoveUp: boolean;
      canMoveDown: boolean;
      width: number;
      height: number;
      leadingGap: number;
    }
  | {
      kind: 'book';
      groupId: string;
      book: BookRecord;
      width: number;
      height: number;
      palette: SpinePalette;
      pageLabel: string | null;
      isFaceOut: boolean;
      leanDeg?: number;
      leanGap?: number;
      leanTrailGap?: number;
    }
  | { kind: 'add'; width: number; height: number; leadingGap: number };

interface PackedShelfRow {
  slots: ShelfSlot[];
  tailGroupId: string;
  plateLabel?: string;
  plateCount?: number;
}

function estimateBookendFlagWidth(name: string, count: number, isMobile: boolean): number {
  let units = 0;
  for (const ch of name) {
    units += ch.charCodeAt(0) > 255 ? 1 : 0.62;
  }
  const charPx = isMobile ? 11.5 : 13;
  const countPx = String(count).length * 7 + 14;
  const raw = Math.ceil(units * charPx + countPx + (isMobile ? 24 : 32));
  return Math.min(isMobile ? 132 : 168, Math.max(isMobile ? 64 : 78, raw));
}

function packContinuousShelfRows(
  clusters: ShelfCluster[],
  showBookends: boolean,
  includeAddSlot: boolean,
  containerWidth: number,
  isMobile: boolean,
  pageCountOverrides: Record<string, number>
): PackedShelfRow[] {
  const horizontalPad = isMobile ? 28 : 56;
  const gap = isMobile ? 4 : 6;
  const baseGroupGap = isMobile ? 14 : 22;
  const stemW = isMobile ? 14 : 18;
  const dividerH = isMobile ? 218 : 260;
  const maxRowWidth = Math.max(220, containerWidth - horizontalPad);

  const rows: PackedShelfRow[] = [];
  let current: ShelfSlot[] = [];
  let used = 0;
  let tailGroupId = UNGROUPED_ID;
  // Track horizontal nameplate right edge so adjacent dividers never collide
  let flagRightEdge = 0;
  const groupNameById = new Map<string, string>();
  let totalBooks = 0;
  for (const c of clusters) {
    groupNameById.set(c.groupId, c.name);
    totalBooks += c.books.length;
  }

  const flushRow = () => {
    if (current.length > 0) {
      // Give the last upright spine in an upright run a natural gentle lean when room permits
      const leanAngle = isMobile ? 7.5 : 8.5;
      const sinA = Math.sin((leanAngle * Math.PI) / 180);
      for (let i = 1; i < current.length; i++) {
        const slot = current[i];
        const prev = current[i - 1];
        if (slot.kind !== 'book' || slot.isFaceOut) continue;
        if (prev.kind !== 'book' || prev.isFaceOut || prev.groupId !== slot.groupId) continue;
        const next = current[i + 1];
        const isEndOfRun =
          !next ||
          next.kind !== 'book' ||
          next.isFaceOut ||
          next.groupId !== slot.groupId;
        if (!isEndOfRun) continue;
        const extraW = Math.round(slot.height * sinA);
        const trailW = next ? (isMobile ? 4 : 6) : 0;
        if (used + extraW + trailW <= maxRowWidth) {
          slot.leanDeg = -leanAngle;
          slot.leanGap = Math.max(14, extraW - 4);
          slot.leanTrailGap = trailW;
          used += extraW + trailW;
        }
      }

      let plateLabel: string | undefined;
      let plateCount: number | undefined;
      if (!showBookends && rows.length === 0 && totalBooks > 0) {
        plateLabel = '藏书';
        plateCount = totalBooks;
      } else if (showBookends && current[0]?.kind === 'book') {
        const gName = groupNameById.get(current[0].groupId);
        if (gName) plateLabel = `${gName} · 续`;
      }

      rows.push({ slots: current, tailGroupId, plateLabel, plateCount });
      current = [];
      used = 0;
      flagRightEdge = 0;
    }
  };

  for (const cluster of clusters) {
    const bookSlots = cluster.books.map((book) => ({
      kind: 'book' as const,
      groupId: cluster.groupId,
      book,
      ...getSpineMetrics(book, isMobile, pageCountOverrides[book.id]),
    }));

    if (showBookends) {
      const flagW = estimateBookendFlagWidth(cluster.name, cluster.books.length, isMobile);
      const bookendW = bookSlots.length === 0 ? Math.max(flagW + 8, isMobile ? 80 : 96) : stemW;
      const firstBookW = bookSlots.length > 0 ? gap + bookSlots[0].width : 0;
      const clearance = Math.max(0, flagRightEdge - used);
      const leadGap = current.length > 0 ? Math.max(baseGroupGap, clearance + (isMobile ? 10 : 14)) : 0;
      const step = current.length > 0 ? gap + leadGap : 0;

      // Keep divider together with its first book (and flag overhang) instead of orphaning at row end
      const neededW = Math.max(bookendW + firstBookW, flagW + 4);
      if (current.length > 0 && used + step + neededW > maxRowWidth) {
        flushRow();
      }
      const actualLeadGap = current.length > 0 ? leadGap : 0;
      const actualStep = current.length > 0 ? gap + actualLeadGap : 0;
      const startX = used + actualStep;

      current.push({
        kind: 'bookend',
        groupId: cluster.groupId,
        name: cluster.name,
        count: cluster.books.length,
        isCustom: cluster.isCustom,
        canMoveUp: cluster.canMoveUp,
        canMoveDown: cluster.canMoveDown,
        width: bookendW,
        height: dividerH,
        leadingGap: actualLeadGap,
      });
      used = startX + bookendW;
      flagRightEdge = Math.max(flagRightEdge, startX + 4 + flagW);
      tailGroupId = cluster.groupId;
    }

    for (const slot of bookSlots) {
      const nextUsed = current.length === 0 ? slot.width : used + gap + slot.width;
      if (current.length > 0 && nextUsed > maxRowWidth) {
        flushRow();
      }
      current.push(slot);
      used = current.length === 1 ? slot.width : used + gap + slot.width;
      tailGroupId = cluster.groupId;
    }
  }

  if (includeAddSlot) {
    const addW = isMobile ? 34 : 40;
    const addH = isMobile ? 168 : 196;
    const clearance = Math.max(0, flagRightEdge - used);
    const leadGap = current.length > 0 && showBookends ? Math.max(isMobile ? 8 : 12, clearance) : 0;
    const step = current.length > 0 ? gap + leadGap : 0;
    if (current.length > 0 && used + step + addW > maxRowWidth) {
      flushRow();
    }
    const actualLeadGap = current.length > 0 && showBookends ? leadGap : 0;
    current.push({
      kind: 'add',
      width: addW,
      height: addH,
      leadingGap: actualLeadGap,
    });
  }

  flushRow();
  return rows;
}

interface SpineDragState {
  book: BookRecord;
  width: number;
  height: number;
  palette: SpinePalette;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
}

interface SpineDropTarget {
  groupId: string;
  anchorBookId?: string;
  position: 'before' | 'after';
}

const Bookshelf25D: React.FC<Bookshelf25DProps> = ({
  books,
  desktop,
  statsByBook,
  layout,
  useCustomOrder,
  isFiltering,
  isMobile,
  showAddSlot,
  importing,
  onImport,
  onOpen,
  onEditMeta,
  onToggleStar,
  onStartReread,
  onRevealInFolder,
  onDelete,
  onMoveBook,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onReorderGroup,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(isMobile ? 360 : 960);
  const [dragState, setDragState] = useState<SpineDragState | null>(null);
  const [dropTarget, setDropTarget] = useState<SpineDropTarget | null>(null);
  const [pageCountOverrides, setPageCountOverrides] = useState<Record<string, number>>({});

  const dragRef = useRef<SpineDragState | null>(null);
  const dropRef = useRef<SpineDropTarget | null>(null);
  const justDraggedRef = useRef(false);
  const probedPdfIdsRef = useRef<Set<string>>(new Set());
  const onMoveBookRef = useRef(onMoveBook);
  onMoveBookRef.current = onMoveBook;

  // Silently backfill page counts once for legacy PDFs imported before page-count persistence
  useEffect(() => {
    if (!desktop) return;
    const pending = books.filter(
      (b) =>
        b.format === 'pdf' &&
        !(typeof b.totalParagraphs === 'number' && b.totalParagraphs > 0) &&
        !probedPdfIdsRef.current.has(b.id)
    );
    if (pending.length === 0) return;
    let alive = true;
    void (async () => {
      for (const b of pending) {
        if (!alive) break;
        probedPdfIdsRef.current.add(b.id);
        const pages = await getPdfPageCount(b);
        if (!alive || !pages) continue;
        setPageCountOverrides((prev) =>
          prev[b.id] === pages ? prev : { ...prev, [b.id]: pages }
        );
        void updateBookTotalParagraphs(b.id, pages).catch(() => {});
      }
    })();
    return () => {
      alive = false;
    };
  }, [desktop, books]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = (w: number) => {
      if (w > 0) setContainerWidth((prev) => (Math.abs(prev - w) < 2 ? prev : w));
    };
    update(el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        update(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const hitTestDropTarget = (
    clientX: number,
    clientY: number,
    draggedBookId: string
  ): SpineDropTarget | null => {
    const els = document.elementsFromPoint(clientX, clientY);
    for (const el of els) {
      const spineEl = (el as HTMLElement).closest?.('[data-shelf-book-id]') as HTMLElement | null;
      if (spineEl) {
        const targetBookId = spineEl.dataset.shelfBookId;
        const targetGroupId = spineEl.dataset.shelfGroupId;
        if (targetBookId && targetGroupId) {
          if (targetBookId === draggedBookId) return null;
          const rect = spineEl.getBoundingClientRect();
          const position: 'before' | 'after' =
            clientX < rect.left + rect.width / 2 ? 'before' : 'after';
          return { groupId: targetGroupId, anchorBookId: targetBookId, position };
        }
      }
    }
    for (const el of els) {
      const zoneEl = (el as HTMLElement).closest?.('[data-shelf-drop-group]') as HTMLElement | null;
      if (zoneEl?.dataset.shelfDropGroup) {
        return { groupId: zoneEl.dataset.shelfDropGroup, position: 'after' };
      }
    }
    return null;
  };

  const handleSpinePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    book: BookRecord,
    width: number,
    height: number,
    palette: SpinePalette
  ) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest('.shelf25d-spine__menu-wrap')) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const offsetX = startX - rect.left;
    const offsetY = startY - rect.top;
    const isTouch = e.pointerType === 'touch';

    let active = false;
    let holdTimer: number | null = null;

    const activate = (cx: number, cy: number) => {
      if (active) return;
      active = true;
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (isTouch && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate(12);
        } catch {
          // ignore
        }
      }
      const nextDrag: SpineDragState = {
        book,
        width,
        height,
        palette,
        x: cx,
        y: cy,
        offsetX,
        offsetY,
      };
      dragRef.current = nextDrag;
      setDragState(nextDrag);
      const hit = hitTestDropTarget(cx, cy, book.id);
      dropRef.current = hit;
      setDropTarget(hit);
    };

    holdTimer = window.setTimeout(() => {
      activate(startX, startY);
    }, isTouch ? 260 : 180);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const dist = Math.hypot(dx, dy);

      if (!active) {
        if (isTouch) {
          // Cancel long-press if user starts scrolling on touch screen
          if (dist > 8) cleanup();
          return;
        }
        if (dist > 7) {
          activate(ev.clientX, ev.clientY);
        }
        return;
      }

      ev.preventDefault();
      const updated: SpineDragState = {
        ...dragRef.current!,
        x: ev.clientX,
        y: ev.clientY,
      };
      dragRef.current = updated;
      setDragState(updated);

      const hit = hitTestDropTarget(ev.clientX, ev.clientY, book.id);
      dropRef.current = hit;
      setDropTarget(hit);
    };

    const onUp = () => {
      if (active) {
        justDraggedRef.current = true;
        window.setTimeout(() => {
          justDraggedRef.current = false;
        }, 80);
        const target = dropRef.current;
        if (target) {
          onMoveBookRef.current(
            book.id,
            target.groupId,
            target.anchorBookId,
            target.position
          );
        }
      }
      cleanup();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        cleanup();
      }
    };

    const cleanup = () => {
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKeyDown);
      dragRef.current = null;
      dropRef.current = null;
      setDragState(null);
      setDropTarget(null);
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKeyDown);
  };

  const sections = useMemo(
    () => resolveShelfSections(books, layout, useCustomOrder),
    [books, layout, useCustomOrder]
  );

  const hasCustomGroups = layout.groups.length > 0;

  const packedRows = useMemo(() => {
    const clusters: ShelfCluster[] = [];
    if (hasCustomGroups) {
      const visibleGroups = isFiltering
        ? sections.groups.filter((g) => g.books.length > 0)
        : sections.groups;
      visibleGroups.forEach((g, idx) => {
        clusters.push({
          groupId: g.id,
          name: g.name,
          books: g.books,
          isCustom: true,
          canMoveUp: idx > 0,
          canMoveDown: idx < visibleGroups.length - 1,
        });
      });
      if (sections.ungrouped.length > 0) {
        clusters.push({
          groupId: UNGROUPED_ID,
          name: '未分组',
          books: sections.ungrouped,
          isCustom: false,
          canMoveUp: false,
          canMoveDown: false,
        });
      }
    } else {
      clusters.push({
        groupId: UNGROUPED_ID,
        name: '未分组',
        books: sections.ungrouped,
        isCustom: false,
        canMoveUp: false,
        canMoveDown: false,
      });
    }
    return packContinuousShelfRows(
      clusters,
      hasCustomGroups,
      showAddSlot,
      containerWidth,
      isMobile,
      pageCountOverrides
    );
  }, [sections, hasCustomGroups, isFiltering, showAddSlot, containerWidth, isMobile, pageCountOverrides]);

  return (
    <div
      ref={containerRef}
      className={`shelf25d ${isMobile ? 'is-mobile' : ''} ${
        dragState ? 'is-dragging' : ''
      }`}
    >
      {packedRows.map((row, rowIdx) => (
        <div
          key={rowIdx}
          className="shelf25d__tier"
          data-shelf-drop-group={row.tailGroupId}
        >
          <div className="shelf25d__spines">
            {row.slots.map((slot, slotIdx) => {
              const edgeAlign =
                slotIdx <= 1
                  ? 'left'
                  : slotIdx >= row.slots.length - 2
                    ? 'right'
                    : 'center';
              if (slot.kind === 'bookend') {
                const isBookendDrop =
                  dropTarget?.groupId === slot.groupId && !dropTarget.anchorBookId;
                return (
                  <Shelf25DBookend
                    key={`bookend-${slot.groupId}`}
                    groupId={slot.groupId}
                    name={slot.name}
                    count={slot.count}
                    isCustom={slot.isCustom}
                    canMoveUp={slot.canMoveUp}
                    canMoveDown={slot.canMoveDown}
                    width={slot.width}
                    height={slot.height}
                    leadingGap={slot.leadingGap}
                    edgeAlign={edgeAlign}
                    isDropTarget={isBookendDrop}
                    isDraggingAny={dragState !== null}
                    onRename={(name) => onRenameGroup(slot.groupId, name)}
                    onDelete={() => onDeleteGroup(slot.groupId)}
                    onReorder={(dir) => onReorderGroup(slot.groupId, dir)}
                  />
                );
              }
              if (slot.kind === 'add') {
                return (
                  <button
                    key="__add__"
                    type="button"
                    className="shelf25d__add-spine"
                    style={{
                      width: `${slot.width}px`,
                      height: `${slot.height}px`,
                      ...(slot.leadingGap > 0 ? { marginLeft: `${slot.leadingGap}px` } : {}),
                    }}
                    onClick={onImport}
                    disabled={importing}
                    title="导入 EPUB / PDF"
                  >
                    <Plus size={14} strokeWidth={1.75} />
                    <span>导入书籍</span>
                  </button>
                );
              }
              return (
                <Shelf25DSpine
                  key={slot.book.id}
                  book={slot.book}
                  groupId={slot.groupId}
                  stats={statsByBook[slot.book.id]}
                  shelfLayout={layout}
                  width={slot.width}
                  height={slot.height}
                  palette={slot.palette}
                  pageLabel={slot.pageLabel}
                  isFaceOut={slot.isFaceOut}
                  leanDeg={slot.leanDeg}
                  leanGap={slot.leanGap}
                  leanTrailGap={slot.leanTrailGap}
                  edgeAlign={edgeAlign}
                  isMobile={isMobile}
                  isDraggingAny={dragState !== null}
                  isDraggingSelf={dragState?.book.id === slot.book.id}
                  dropIndicator={
                    dropTarget?.anchorBookId === slot.book.id
                      ? dropTarget.position
                      : null
                  }
                  onPointerDown={(e) =>
                    handleSpinePointerDown(
                      e,
                      slot.book,
                      slot.width,
                      slot.height,
                      slot.palette
                    )
                  }
                  onOpen={() => {
                    if (justDraggedRef.current) return;
                    onOpen(slot.book);
                  }}
                  onEditMeta={onEditMeta ? () => onEditMeta(slot.book) : undefined}
                  onToggleStar={onToggleStar}
                  onStartReread={onStartReread}
                  onRevealInFolder={onRevealInFolder}
                  onDelete={onDelete}
                  onMoveToGroup={(gid) => onMoveBook(slot.book.id, gid)}
                  onCreateGroupForBook={() => onCreateGroup(slot.book.id)}
                />
              );
            })}
          </div>
          <div className="shelf25d__plank" aria-hidden="true">
            <span className="shelf25d__plank-top" />
            <span className="shelf25d__plank-front" />
            {row.plateLabel && (
              <span className="shelf25d__plank-plate">
                <span>{row.plateLabel}</span>
                {typeof row.plateCount === 'number' && (
                  <span className="shelf25d__plank-plate-count">· {row.plateCount}</span>
                )}
              </span>
            )}
          </div>
        </div>
      ))}

      {/* Floating cursor-following drag ghost */}
      {dragState && (
        <div
          className={`shelf25d-drag-ghost ${
            dragState.palette.isLight ? 'is-light-spine' : ''
          }`}
          style={
            {
              width: `${dragState.width}px`,
              height: `${dragState.height}px`,
              left: `${dragState.x - dragState.offsetX}px`,
              top: `${dragState.y - dragState.offsetY}px`,
              '--spine-bg': dragState.palette.bg,
              '--spine-fg': dragState.palette.fg,
              '--spine-band': dragState.palette.band,
            } as React.CSSProperties
          }
          aria-hidden="true"
        >
          <div className="shelf25d-spine__face">
            <span className="shelf25d-spine__band shelf25d-spine__band--top" />
            <span className="shelf25d-spine__title">{dragState.book.title}</span>
            <span className="shelf25d-spine__band shelf25d-spine__band--bottom" />
          </div>
        </div>
      )}
    </div>
  );
};

interface Shelf25DBookendProps {
  groupId: string;
  name: string;
  count: number;
  isCustom: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  width: number;
  height: number;
  leadingGap: number;
  edgeAlign: 'left' | 'center' | 'right';
  isDropTarget: boolean;
  isDraggingAny: boolean;
  onRename: (name: string) => void;
  onDelete: () => void;
  onReorder: (dir: 'up' | 'down') => void;
}

const Shelf25DBookend: React.FC<Shelf25DBookendProps> = ({
  groupId,
  name,
  count,
  isCustom,
  canMoveUp,
  canMoveDown,
  width,
  height,
  leadingGap,
  edgeAlign,
  isDropTarget,
  isDraggingAny,
  onRename,
  onDelete,
  onReorder,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuWrapRef.current?.contains(e.target as Node)) return;
      setMenuOpen(false);
      setEditing(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
        setEditing(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const commitRename = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== name) onRename(trimmed);
    setEditing(false);
    setMenuOpen(false);
  };

  return (
    <div
      ref={menuWrapRef}
      className={`shelf25d-bookend shelf25d-bookend__menu-anchor ${
        isCustom ? 'is-custom' : 'is-ungrouped'
      } ${count === 0 ? 'is-empty' : ''} ${isDropTarget ? 'is-drop-target' : ''} ${
        menuOpen ? 'is-menu-open' : ''
      } is-align-${edgeAlign}`}
      data-shelf-drop-group={groupId}
      style={{
        width: `${width}px`,
        height: `${height}px`,
        ...(leadingGap > 0 ? { marginLeft: `${leadingGap}px` } : {}),
      }}
      role={isCustom ? 'button' : undefined}
      tabIndex={isCustom ? 0 : undefined}
      title={isCustom ? `${name}（${count} 本）· 点击管理分组，或将书籍拖至此处` : `${name}（${count} 本）`}
      onClick={() => {
        if (!isCustom || isDraggingAny) return;
        setDraft(name);
        setEditing(false);
        setMenuOpen((v) => !v);
      }}
      onKeyDown={(e) => {
        if (!isCustom) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setDraft(name);
          setEditing(false);
          setMenuOpen((v) => !v);
        }
      }}
    >
      {/* Bookstore-style vertical divider fin + horizontal top index nameplate */}
      <span className="shelf25d-bookend__stem" aria-hidden="true" />
      <div className="shelf25d-bookend__flag">
        <span className="shelf25d-bookend__label">{name}</span>
        <span className="shelf25d-bookend__count">{count}</span>
      </div>
      {count === 0 && (
        <span className="shelf25d-bookend__empty-zone" aria-hidden="true">
          拖入书籍
        </span>
      )}
      <span className="shelf25d-bookend__foot" aria-hidden="true" />
      <span className="shelf25d-bookend__shadow" aria-hidden="true" />

      {isCustom && menuOpen && !isDraggingAny && (
        <div
          className="shelf25d-bookend__popover"
          role="menu"
          onClick={(e) => e.stopPropagation()}
        >
          {editing ? (
            <form
              className="shelf25d-bookend__rename-form"
              onSubmit={(e) => {
                e.preventDefault();
                commitRename();
              }}
            >
              <input
                type="text"
                className="shelf-group-head__input"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setEditing(false);
                    setDraft(name);
                  }
                }}
                autoFocus
              />
              <button
                type="submit"
                className="shelf25d-bookend__rename-ok"
                disabled={!draft.trim()}
              >
                <Check size={12} />
              </button>
            </form>
          ) : (
            <>
              <button
                type="button"
                className="book-card__menu-item"
                onClick={() => {
                  setDraft(name);
                  setEditing(true);
                }}
              >
                <Pencil size={12} />
                <span>重命名</span>
              </button>
              {canMoveUp && (
                <button
                  type="button"
                  className="book-card__menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onReorder('up');
                  }}
                >
                  <ArrowUp size={12} />
                  <span>向前移动</span>
                </button>
              )}
              {canMoveDown && (
                <button
                  type="button"
                  className="book-card__menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onReorder('down');
                  }}
                >
                  <ArrowDown size={12} />
                  <span>向后移动</span>
                </button>
              )}
              <button
                type="button"
                className="book-card__menu-item is-danger"
                onClick={() => {
                  setMenuOpen(false);
                  onDelete();
                }}
              >
                <Trash2 size={12} />
                <span>删除分组</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};

interface Shelf25DSpineProps extends BookCardProps {
  groupId: string;
  width: number;
  height: number;
  palette: SpinePalette;
  pageLabel: string | null;
  isFaceOut?: boolean;
  leanDeg?: number;
  leanGap?: number;
  leanTrailGap?: number;
  edgeAlign: 'left' | 'center' | 'right';
  isMobile: boolean;
  isDraggingAny: boolean;
  isDraggingSelf: boolean;
  dropIndicator: 'before' | 'after' | null;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
}

const Shelf25DSpine: React.FC<Shelf25DSpineProps> = ({
  book,
  groupId,
  stats,
  shelfLayout,
  width,
  height,
  palette,
  pageLabel,
  isFaceOut = false,
  leanDeg,
  leanGap,
  leanTrailGap,
  edgeAlign,
  isMobile,
  isDraggingAny,
  isDraggingSelf,
  dropIndicator,
  onPointerDown,
  onOpen,
  onEditMeta,
  onToggleStar,
  onStartReread,
  onRevealInFolder,
  onDelete,
  onMoveToGroup,
  onCreateGroupForBook,
}) => {
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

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
    const onPointerDownOutside = (e: PointerEvent) => {
      if (menuWrapRef.current?.contains(e.target as Node)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDownOutside);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDownOutside);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const percent = Math.round((book.progress ?? 0) * 100);
  const isLeaning = !isFaceOut && typeof leanDeg === 'number' && leanDeg !== 0;
  const isReading = percent > 0 && percent < 99;

  return (
    <div
      className={`shelf25d-spine ${palette.isLight ? 'is-light-spine' : ''} ${
        book.starred ? 'is-starred' : ''
      } ${isFaceOut ? 'is-faceout' : ''} ${isLeaning ? 'is-leaning' : ''} ${
        menuOpen ? 'is-menu-open' : ''
      } ${isDraggingSelf ? 'is-dragging-source' : ''} ${
        dropIndicator === 'before' ? 'is-drop-before' : ''
      } ${dropIndicator === 'after' ? 'is-drop-after' : ''} is-align-${edgeAlign}`}
      data-shelf-book-id={book.id}
      data-shelf-group-id={groupId}
      style={
        {
          width: `${width}px`,
          height: `${height}px`,
          '--spine-bg': palette.bg,
          '--spine-fg': palette.fg,
          '--spine-band': palette.band,
          ...(isLeaning ? { '--lean-deg': `${leanDeg}deg`, marginLeft: `${leanGap ?? 20}px` } : {}),
          ...(leanTrailGap ? { marginRight: `${leanTrailGap}px` } : {}),
        } as React.CSSProperties
      }
      role="button"
      tabIndex={0}
      aria-label={`${book.title}${book.author ? ` · ${book.author}` : ''}`}
      onPointerDown={onPointerDown}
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
      {/* Floating cover preview card on hover (desktop, suppressed while dragging) */}
      {!isMobile && !menuOpen && !isDraggingAny && (
        <div className="shelf25d-spine__popover" aria-hidden="true">
          <div className="shelf25d-spine__popover-cover">
            {coverUrl ? (
              <img src={coverUrl} alt="" loading="lazy" />
            ) : (
              <ProceduralCover book={book} compact />
            )}
            <span className="book-card__spine" />
          </div>
          <div className="shelf25d-spine__popover-info">
            <div className="shelf25d-spine__popover-title">
              {book.starred && (
                <Star
                  size={12}
                  className="shelf25d-spine__popover-star"
                  fill="currentColor"
                  strokeWidth={1.75}
                />
              )}
              <span>{book.title}</span>
            </div>
            <div className="shelf25d-spine__popover-author">
              {book.author || '未知作者'}
            </div>
            <div className="shelf25d-spine__popover-bar">
              <span style={{ width: `${Math.min(100, percent)}%` }} />
            </div>
            <div className="shelf25d-spine__popover-meta">
              <span>{formatReadProgress(book)}</span>
              {pageLabel && <span>· {pageLabel}</span>}
              {stats && stats.cards > 0 && <span>· {stats.cards} 笔记</span>}
              <span className="shelf25d-spine__popover-fmt">
                {book.format.toUpperCase()}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* 2.5D Spine or Face-out Cover Body */}
      <div className="shelf25d-spine__body">
        <span className="shelf25d-spine__top-edge" aria-hidden="true" />

        {isFaceOut ? (
          <div className="shelf25d-faceout">
            <div className="shelf25d-faceout__cover">
              {coverUrl ? (
                <img src={coverUrl} alt={book.title} loading="lazy" draggable={false} />
              ) : (
                <ProceduralCover book={book} />
              )}
              <span className="shelf25d-faceout__crease" aria-hidden="true" />
              {isReading && (
                <span className="shelf25d-faceout__ribbon" aria-hidden="true" />
              )}
              {book.starred && (
                <span className="shelf25d-faceout__star" aria-hidden="true">
                  <Star size={9} fill="currentColor" strokeWidth={1.75} />
                </span>
              )}
              {(percent > 0 || (book.readCount ?? 0) > 0) && (
                <span className="shelf25d-faceout__progress" aria-hidden="true">
                  <i style={{ width: `${Math.min(100, percent > 0 ? percent : 100)}%` }} />
                </span>
              )}
            </div>
            <span className="shelf25d-faceout__pages" aria-hidden="true" />
          </div>
        ) : (
          <div className="shelf25d-spine__face">
            <span className="shelf25d-spine__band shelf25d-spine__band--top" aria-hidden="true" />
            {book.starred && (
              <span className="shelf25d-spine__star" aria-hidden="true">
                <Star size={8} fill="currentColor" strokeWidth={1.6} />
              </span>
            )}
            <span className="shelf25d-spine__title">{book.title}</span>
            <span className="shelf25d-spine__band shelf25d-spine__band--bottom" aria-hidden="true" />

            {(percent > 0 || (book.readCount ?? 0) > 0) && (
              <span className="shelf25d-spine__progress" aria-hidden="true">
                <i style={{ width: `${Math.min(100, percent > 0 ? percent : 100)}%` }} />
              </span>
            )}
          </div>
        )}

        <div
          ref={menuWrapRef}
          className={`shelf25d-spine__menu-wrap ${menuOpen ? 'is-open' : ''}`}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="shelf25d-spine__more"
            title="管理书籍"
            aria-label="管理书籍"
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((v) => !v);
            }}
          >
            <MoreHorizontal size={12} />
          </button>
          {menuOpen && (
            <div className="book-card__menu" role="menu">
              {onToggleStar && (
                <button
                  type="button"
                  className={`book-card__menu-item ${book.starred ? 'is-star-active' : ''}`}
                  onClick={() => {
                    setMenuOpen(false);
                    onToggleStar(book);
                  }}
                >
                  <Star size={12} fill={book.starred ? 'currentColor' : 'none'} />
                  <span>{book.starred ? '取消好书' : '标为好书'}</span>
                </button>
              )}
              {onStartReread && (
                <button
                  type="button"
                  className="book-card__menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onStartReread(book);
                  }}
                >
                  <RotateCcw size={12} />
                  <span>开始第 {(book.readCount ?? 0) + 2} 遍重读</span>
                </button>
              )}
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
              <BookGroupMenuSection
                bookId={book.id}
                shelfLayout={shelfLayout}
                onMoveToGroup={onMoveToGroup}
                onCreateGroupForBook={onCreateGroupForBook}
                onClose={() => setMenuOpen(false)}
              />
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

      <span className="shelf25d-spine__shadow" aria-hidden="true" />
    </div>
  );
};
