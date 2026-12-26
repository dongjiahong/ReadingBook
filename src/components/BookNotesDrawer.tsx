import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  AtSign,
  Bold,
  BookOpen,
  CheckSquare,
  ChevronRight,
  Columns2,
  Eye,
  FileText,
  Heading2,
  Heading3,
  List,
  ListTree,
  Maximize2,
  Minimize2,
  NotebookPen,
  Pencil,
  Plus,
  Quote,
  Search,
  Sparkles,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AnnotationCardItem,
  BookAnchor,
  BookNote,
  BookNoteScope,
  BookParagraph,
  CardEdge,
  TocEntry,
} from '../types';
import {
  buildDraftFromAnnotations,
  extractNoteRefTokens,
  formatNoteRefToken,
  type NoteRefTarget,
} from '../utils/noteMarkdown';
import { NoteMarkdownPreview } from './NoteMarkdownPreview';

export interface BookNotesDrawerProps {
  open: boolean;
  bookId: string;
  bookTitle: string;
  notes: BookNote[];
  toc: TocEntry[];
  activeTocEntry?: TocEntry | null;
  paragraphs: BookParagraph[];
  anchors: BookAnchor[];
  cards: AnnotationCardItem[];
  edges: CardEdge[];
  isMobile?: boolean;
  pendingInsertRef?: { token: string; nonce: number } | null;
  onPendingInsertConsumed?: () => void;
  onUpsertNote: (note: BookNote) => void;
  onDeleteNote: (noteId: string) => void;
  onJumpRef: (ref: NoteRefTarget) => void;
  onTagClick?: (tag: string) => void;
  onOpen?: () => void;
  onClose: () => void;
}

const NOTES_DRAWER_WIDTH_STORAGE_KEY = 'readingbook.notesDrawerWidth';
const DEFAULT_DRAWER_WIDTH = 428;
const MIN_DRAWER_WIDTH = 320;
const MAX_DRAWER_WIDTH = 960;

function clampDrawerWidth(width: number): number {
  const viewportMax =
    typeof window !== 'undefined'
      ? Math.max(MIN_DRAWER_WIDTH, window.innerWidth - 100)
      : MAX_DRAWER_WIDTH;
  const max = Math.min(MAX_DRAWER_WIDTH, viewportMax);
  return Math.round(Math.max(MIN_DRAWER_WIDTH, Math.min(max, width)));
}

function loadSavedDrawerWidth(): number {
  try {
    const raw = window.localStorage.getItem(NOTES_DRAWER_WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_DRAWER_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_DRAWER_WIDTH;
    return clampDrawerWidth(parsed);
  } catch {
    return DEFAULT_DRAWER_WIDTH;
  }
}

function saveDrawerWidth(width: number): void {
  try {
    window.localStorage.setItem(NOTES_DRAWER_WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch {
    // ignore storage errors
  }
}

type ScopeFilter = 'all' | BookNoteScope;
type EditorMode = 'edit' | 'split' | 'preview';

interface RefCandidate {
  key: string;
  kind: 'card' | 'anchor' | 'para';
  id: string;
  label: string;
  preview: string;
  sub: string;
}

function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `今天 ${hh}:${mm}`;
  }
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

function buildExcerpt(md: string): string {
  if (!md.trim()) return '';
  return md
    .replace(/\[\[(card|anchor|para):[^|\]]+\|([^\]]+)\]\]/g, '「$2」')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[-*+]\s+(\[[ xX]\]\s+)?/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function scopeLabel(scope: BookNoteScope): string {
  if (scope === 'book') return '全书笔记';
  if (scope === 'chapter') return '章节总结';
  return '专题便签';
}

export const BookNotesDrawer: React.FC<BookNotesDrawerProps> = ({
  open,
  bookId,
  bookTitle,
  notes,
  toc,
  activeTocEntry = null,
  paragraphs,
  anchors,
  cards,
  edges,
  isMobile = false,
  pendingInsertRef = null,
  onPendingInsertConsumed,
  onUpsertNote,
  onDeleteNote,
  onJumpRef,
  onTagClick,
  onOpen,
  onClose,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const pendingSaveNoteRef = useRef<BookNote | null>(null);
  const lastInsertedNonceRef = useRef<number>(0);

  const [drawerWidth, setDrawerWidth] = useState<number>(() => loadSavedDrawerWidth());
  const drawerWidthRef = useRef<number>(drawerWidth);
  drawerWidthRef.current = drawerWidth;
  const [isResizing, setIsResizing] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // List-first: null means browsing the note library cards; non-null means editing that note
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showChapterPicker, setShowChapterPicker] = useState(false);

  // Editor state
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [editorMode, setEditorMode] = useState<EditorMode>('edit');
  const [showRefPicker, setShowRefPicker] = useState(false);
  const [refQuery, setRefQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const bookNote = useMemo(
    () => notes.find((n) => n.scope === 'book') ?? null,
    [notes]
  );

  const chapterNotes = useMemo(
    () => notes.filter((n) => n.scope === 'chapter'),
    [notes]
  );

  const topicNotes = useMemo(
    () => notes.filter((n) => n.scope === 'topic'),
    [notes]
  );

  const activeChapterNote = useMemo(() => {
    if (!activeTocEntry) return null;
    return (
      chapterNotes.find((n) => n.tocTarget === activeTocEntry.target) ?? null
    );
  }, [activeTocEntry, chapterNotes]);

  const selectedNote = useMemo(
    () => notes.find((n) => n.id === selectedNoteId) ?? null,
    [notes, selectedNoteId]
  );

  const sortedNotes = useMemo(() => {
    return [...notes].sort((a, b) => {
      if (a.scope === 'book' && b.scope !== 'book') return -1;
      if (b.scope === 'book' && a.scope !== 'book') return 1;
      return b.updatedAt - a.updatedAt;
    });
  }, [notes]);

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortedNotes.filter((n) => {
      if (scopeFilter !== 'all' && n.scope !== scopeFilter) return false;
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        (n.tocLabel ?? '').toLowerCase().includes(q) ||
        n.contentMd.toLowerCase().includes(q)
      );
    });
  }, [sortedNotes, scopeFilter, searchQuery]);

  const showNotice = useCallback((msg: string) => {
    setStatusNotice(msg);
    window.setTimeout(() => {
      setStatusNotice((cur) => (cur === msg ? null : cur));
    }, 2200);
  }, []);

  const flushSaveNow = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (pendingSaveNoteRef.current) {
      const toSave = pendingSaveNoteRef.current;
      pendingSaveNoteRef.current = null;
      onUpsertNote(toSave);
    }
  }, [onUpsertNote]);

  // Flush pending edits on unmount or drawer close
  useEffect(() => {
    if (!open) {
      flushSaveNow();
      setShowChapterPicker(false);
      setShowRefPicker(false);
      setConfirmDeleteId(null);
      if (isFullscreen) setIsFullscreen(false);
    }
  }, [open, flushSaveNow, isFullscreen]);

  useEffect(() => {
    return () => flushSaveNow();
  }, [flushSaveNow]);

  // Sync draft state when selectedNote changes
  const prevNoteIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedNote) {
      prevNoteIdRef.current = null;
      setDraftTitle('');
      setDraftContent('');
      setConfirmDeleteId(null);
      setShowRefPicker(false);
      return;
    }
    if (prevNoteIdRef.current !== selectedNote.id) {
      prevNoteIdRef.current = selectedNote.id;
      setDraftTitle(selectedNote.title);
      setDraftContent(selectedNote.contentMd);
      setConfirmDeleteId(null);
      setShowRefPicker(false);
    }
  }, [selectedNote]);

  // If selected note was deleted externally (e.g., via LAN sync), return to list
  useEffect(() => {
    if (selectedNoteId && !notes.some((n) => n.id === selectedNoteId)) {
      setSelectedNoteId(null);
    }
  }, [selectedNoteId, notes]);

  // Fallback split -> edit when leaving fullscreen or on mobile
  useEffect(() => {
    if ((isMobile || !isFullscreen) && editorMode === 'split') {
      setEditorMode('edit');
    }
  }, [isMobile, isFullscreen, editorMode]);

  // Drag-resize left edge on desktop & persist width to localStorage
  useEffect(() => {
    if (!isResizing || isMobile) return;
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (e: MouseEvent) => {
      const next = clampDrawerWidth(window.innerWidth - e.clientX);
      drawerWidthRef.current = next;
      setDrawerWidth(next);
    };
    const onUp = () => {
      setIsResizing(false);
      saveDrawerWidth(drawerWidthRef.current);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isResizing, isMobile]);

  // Keep saved drawer width clamped if window shrinks
  useEffect(() => {
    if (isMobile) return;
    const onWindowResize = () => {
      setDrawerWidth((cur) => clampDrawerWidth(cur));
    };
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, [isMobile]);

  // Escape key: blur input if editing, else return to list or collapse drawer
  useEffect(() => {
    if (!open || isMobile) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')
      ) {
        e.preventDefault();
        e.stopPropagation();
        target.blur();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (showChapterPicker) {
        setShowChapterPicker(false);
        return;
      }
      if (showRefPicker) {
        setShowRefPicker(false);
        return;
      }
      if (isFullscreen) {
        setIsFullscreen(false);
        return;
      }
      flushSaveNow();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isMobile, showChapterPicker, showRefPicker, isFullscreen, flushSaveNow, onClose]);

  const scheduleSave = useCallback(
    (nextTitle: string, nextContent: string) => {
      if (!selectedNote) return;
      const updated: BookNote = {
        ...selectedNote,
        title: nextTitle,
        contentMd: nextContent,
        updatedAt: Date.now(),
      };
      pendingSaveNoteRef.current = updated;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        if (pendingSaveNoteRef.current) {
          const toSave = pendingSaveNoteRef.current;
          pendingSaveNoteRef.current = null;
          onUpsertNote(toSave);
        }
      }, 450);
    },
    [selectedNote, onUpsertNote]
  );

  const openNote = useCallback(
    (noteId: string) => {
      flushSaveNow();
      setSelectedNoteId(noteId);
      setShowChapterPicker(false);
      setShowRefPicker(false);
    },
    [flushSaveNow]
  );

  const returnToList = useCallback(() => {
    flushSaveNow();
    setSelectedNoteId(null);
    setShowRefPicker(false);
    setConfirmDeleteId(null);
  }, [flushSaveNow]);

  const openOrCreateBookNote = useCallback(() => {
    flushSaveNow();
    if (bookNote) {
      setSelectedNoteId(bookNote.id);
      return;
    }
    const now = Date.now();
    const created: BookNote = {
      id: `note-book-${bookId}`,
      bookId,
      scope: 'book',
      title: `《${bookTitle || '本书'}》全书笔记`,
      contentMd: '',
      createdAt: now,
      updatedAt: now,
    };
    onUpsertNote(created);
    setSelectedNoteId(created.id);
    setEditorMode('edit');
  }, [flushSaveNow, bookNote, bookId, bookTitle, onUpsertNote]);

  const openOrCreateChapterNote = useCallback(
    (entry: TocEntry) => {
      flushSaveNow();
      const existing = chapterNotes.find((n) => n.tocTarget === entry.target);
      if (existing) {
        setSelectedNoteId(existing.id);
        setShowChapterPicker(false);
        return;
      }
      const now = Date.now();
      const label = entry.label.trim() || '未命名章节';
      const created: BookNote = {
        id: `note-ch-${now}-${Math.random().toString(36).slice(2, 6)}`,
        bookId,
        scope: 'chapter',
        tocTarget: entry.target,
        tocLabel: label,
        title: `${label} · 章节总结`,
        contentMd: '',
        createdAt: now,
        updatedAt: now,
      };
      onUpsertNote(created);
      setSelectedNoteId(created.id);
      setShowChapterPicker(false);
      setEditorMode('edit');
    },
    [flushSaveNow, chapterNotes, bookId, onUpsertNote]
  );

  const createTopicNote = useCallback(() => {
    flushSaveNow();
    const now = Date.now();
    const idx = topicNotes.length + 1;
    const created: BookNote = {
      id: `note-topic-${now}-${Math.random().toString(36).slice(2, 6)}`,
      bookId,
      scope: 'topic',
      title: `专题便签 ${idx}`,
      contentMd: '',
      createdAt: now,
      updatedAt: now,
    };
    onUpsertNote(created);
    setSelectedNoteId(created.id);
    setShowChapterPicker(false);
    setEditorMode('edit');
  }, [flushSaveNow, topicNotes.length, bookId, onUpsertNote]);

  const handleDeleteNoteById = useCallback(
    (noteId: string) => {
      if (pendingSaveNoteRef.current?.id === noteId) {
        pendingSaveNoteRef.current = null;
        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
      }
      setConfirmDeleteId(null);
      if (selectedNoteId === noteId) {
        setSelectedNoteId(null);
      }
      onDeleteNote(noteId);
    },
    [selectedNoteId, onDeleteNote]
  );

  const insertAtCursor = useCallback(
    (snippet: string, wrapSelected?: { before: string; after: string }) => {
      const ta = textareaRef.current;
      let nextContent = draftContent;
      let nextCursor = draftContent.length;

      if (ta) {
        const start = ta.selectionStart ?? draftContent.length;
        const end = ta.selectionEnd ?? draftContent.length;
        if (wrapSelected) {
          const selected = draftContent.slice(start, end) || '文本';
          nextContent =
            draftContent.slice(0, start) +
            wrapSelected.before +
            selected +
            wrapSelected.after +
            draftContent.slice(end);
          nextCursor = start + wrapSelected.before.length + selected.length;
        } else {
          nextContent =
            draftContent.slice(0, start) + snippet + draftContent.slice(end);
          nextCursor = start + snippet.length;
        }
      } else {
        const prefix = draftContent && !draftContent.endsWith('\n') ? '\n' : '';
        nextContent = draftContent + prefix + snippet;
        nextCursor = nextContent.length;
      }

      setDraftContent(nextContent);
      scheduleSave(draftTitle, nextContent);
      if (editorMode === 'preview') {
        setEditorMode('edit');
      }
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [draftContent, draftTitle, editorMode, scheduleSave]
  );

  // Consume external "引用到笔记" action triggered from AnnotationDrawer
  useEffect(() => {
    if (
      !open ||
      !pendingInsertRef ||
      pendingInsertRef.nonce === lastInsertedNonceRef.current
    ) {
      return;
    }
    lastInsertedNonceRef.current = pendingInsertRef.nonce;

    const targetNote = selectedNote ?? activeChapterNote ?? bookNote ?? sortedNotes[0] ?? null;
    if (!targetNote) {
      const now = Date.now();
      const created: BookNote = activeTocEntry
        ? {
            id: `note-ch-${now}-${Math.random().toString(36).slice(2, 6)}`,
            bookId,
            scope: 'chapter',
            tocTarget: activeTocEntry.target,
            tocLabel: activeTocEntry.label.trim(),
            title: `${activeTocEntry.label.trim()} · 章节总结`,
            contentMd: `${pendingInsertRef.token}\n`,
            createdAt: now,
            updatedAt: now,
          }
        : {
            id: `note-book-${bookId}`,
            bookId,
            scope: 'book',
            title: `《${bookTitle || '本书'}》全书笔记`,
            contentMd: `${pendingInsertRef.token}\n`,
            createdAt: now,
            updatedAt: now,
          };
      onUpsertNote(created);
      setSelectedNoteId(created.id);
      setDraftTitle(created.title);
      setDraftContent(created.contentMd);
      prevNoteIdRef.current = created.id;
      setEditorMode('edit');
      showNotice('已插入批注引用');
      onPendingInsertConsumed?.();
      return;
    }

    if (selectedNote?.id !== targetNote.id) {
      const base = targetNote.contentMd;
      const prefix = base && !base.endsWith('\n') ? '\n' : '';
      const nextContent = `${base}${prefix}${pendingInsertRef.token} `;
      const updated: BookNote = {
        ...targetNote,
        contentMd: nextContent,
        updatedAt: Date.now(),
      };
      onUpsertNote(updated);
      setSelectedNoteId(updated.id);
      setDraftTitle(updated.title);
      setDraftContent(nextContent);
      prevNoteIdRef.current = updated.id;
      setEditorMode('edit');
      showNotice('已插入批注引用');
      onPendingInsertConsumed?.();
      return;
    }

    const prefix =
      draftContent && !draftContent.endsWith('\n') && !draftContent.endsWith(' ')
        ? ' '
        : '';
    insertAtCursor(`${prefix}${pendingInsertRef.token} `);
    showNotice('已插入批注引用');
    onPendingInsertConsumed?.();
  }, [
    open,
    pendingInsertRef,
    selectedNote,
    activeChapterNote,
    bookNote,
    sortedNotes,
    activeTocEntry,
    bookId,
    bookTitle,
    draftContent,
    insertAtCursor,
    onUpsertNote,
    onPendingInsertConsumed,
    showNotice,
  ]);

  const handleCompileDraft = useCallback(() => {
    if (!selectedNote) return;
    const { markdown, itemCount } = buildDraftFromAnnotations({
      scope: selectedNote.scope,
      tocTarget: selectedNote.tocTarget,
      tocLabel: selectedNote.tocLabel,
      bookTitle,
      toc,
      paragraphs,
      anchors,
      cards,
      edges,
    });
    if (itemCount === 0 || !markdown) {
      showNotice(
        selectedNote.scope === 'chapter'
          ? '本章暂无划线或批注卡片'
          : '本书暂无划线或批注卡片'
      );
      return;
    }
    const separator = draftContent.trim() ? '\n\n' : '';
    const nextContent = `${draftContent.trimEnd()}${separator}${markdown}\n`;
    setDraftContent(nextContent);
    scheduleSave(draftTitle, nextContent);
    showNotice(`已汇总 ${itemCount} 条批注`);
  }, [
    selectedNote,
    bookTitle,
    toc,
    paragraphs,
    anchors,
    cards,
    edges,
    draftContent,
    draftTitle,
    scheduleSave,
    showNotice,
  ]);

  const refCandidates = useMemo<RefCandidate[]>(() => {
    const anchorById = new Map<string, BookAnchor>();
    for (const a of anchors) anchorById.set(a.id, a);
    const list: RefCandidate[] = [];

    // Include all highlighted/underlined original quotes (whether or not a card is attached)
    for (const anchor of anchors) {
      const q = anchor.quote.trim();
      if (!q) continue;
      list.push({
        key: `anchor-${anchor.id}`,
        kind: 'anchor',
        id: anchor.id,
        label: q.slice(0, 22),
        preview: q,
        sub: anchor.pdfPage ? `划线原文 · P.${anchor.pdfPage}` : '划线原文',
      });
    }

    for (const card of cards) {
      const anchor = card.anchorId ? anchorById.get(card.anchorId) : undefined;
      const body = card.body.trim();
      const quote = anchor?.quote?.trim() || '';
      const firstLine = body.split('\n')[0]?.trim() || quote || '附图卡片';
      list.push({
        key: `card-${card.id}`,
        kind: 'card',
        id: card.id,
        label: firstLine.slice(0, 22),
        preview: body || quote || `附图批注 (${card.images?.length ?? 0} 张)`,
        sub: anchor?.pdfPage ? `批注卡片 · P.${anchor.pdfPage}` : '批注卡片',
      });
    }
    return list;
  }, [anchors, cards]);

  const filteredRefCandidates = useMemo(() => {
    const q = refQuery.trim().toLowerCase();
    if (!q) return refCandidates.slice(0, 24);

    const matchedRefs = refCandidates.filter(
      (c) =>
        c.preview.toLowerCase().includes(q) || c.sub.toLowerCase().includes(q)
    );

    // Also search unhighlighted original book paragraphs when typing a query
    const paraMatches: RefCandidate[] = [];
    if (paragraphs.length > 0) {
      for (const p of paragraphs) {
        if (p.type === 'image') continue;
        const text = (p.text ?? '').trim();
        if (!text) continue;
        const idx = text.toLowerCase().indexOf(q);
        if (idx === -1) continue;
        const start = Math.max(0, idx - 12);
        const snippet = (start > 0 ? '…' : '') + text.slice(start, start + 64);
        paraMatches.push({
          key: `para-${p.id}`,
          kind: 'para',
          id: p.id,
          label: text.slice(idx, idx + 22).trim() || text.slice(0, 22),
          preview: snippet,
          sub: '正文原文',
        });
        if (paraMatches.length >= 12) break;
      }
    }

    return [...matchedRefs, ...paraMatches].slice(0, 24);
  }, [refCandidates, refQuery, paragraphs]);

  const charCount = useMemo(
    () => draftContent.replace(/\s+/g, '').length,
    [draftContent]
  );

  const handleJumpRefSafe = useCallback(
    (ref: NoteRefTarget) => {
      if (isFullscreen) {
        setIsFullscreen(false);
      }
      onJumpRef(ref);
    },
    [isFullscreen, onJumpRef]
  );

  const renderChapterPickerPopover = () => {
    if (!showChapterPicker || toc.length === 0) return null;
    return (
      <div className="notes-chapter-popover" role="listbox" aria-label="选择章节新建总结">
        <div className="notes-chapter-popover__head">
          <span>按目录选择章节</span>
          <button
            type="button"
            className="topbar__icon-btn"
            onClick={() => setShowChapterPicker(false)}
          >
            <X size={12} />
          </button>
        </div>
        <div className="notes-chapter-popover__list">
          {toc.map((entry, idx) => {
            const hasNote = chapterNotes.some((n) => n.tocTarget === entry.target);
            const isCurrent = activeTocEntry?.target === entry.target;
            return (
              <button
                key={`${entry.target}-${idx}`}
                type="button"
                className={`notes-chapter-popover__item ${isCurrent ? 'is-current' : ''}`}
                style={{ paddingLeft: `${10 + entry.depth * 12}px` }}
                onClick={() => openOrCreateChapterNote(entry)}
              >
                <span className="notes-chapter-popover__text">{entry.label}</span>
                {hasNote && (
                  <span className="notes-chapter-popover__badge">已有</span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderNoteCardsList = (compactForFullscreen = false) => (
    <div className={`notes-library ${compactForFullscreen ? 'is-sidebar' : ''}`}>
      {/* Quick-create bar */}
      <div className="notes-library__create">
        {activeTocEntry && !activeChapterNote && !compactForFullscreen && (
          <button
            type="button"
            className="notes-context-cta"
            onClick={() => openOrCreateChapterNote(activeTocEntry)}
          >
            <ListTree size={14} className="notes-context-cta__icon" />
            <div className="notes-context-cta__text">
              <span className="notes-context-cta__title">
                为当前章写总结
              </span>
              <span className="notes-context-cta__sub">
                {activeTocEntry.label}
              </span>
            </div>
            <ChevronRight size={14} className="notes-context-cta__arrow" />
          </button>
        )}

        <div className="notes-quick-actions">
          <button
            type="button"
            className="notes-quick-btn"
            onClick={openOrCreateBookNote}
          >
            <BookOpen size={12} />
            <span>{bookNote ? '全书笔记' : '+ 全书笔记'}</span>
          </button>
          {toc.length > 0 && (
            <button
              type="button"
              className={`notes-quick-btn ${showChapterPicker ? 'is-active' : ''}`}
              onClick={() => setShowChapterPicker((v) => !v)}
            >
              <ListTree size={12} />
              <span>+ 章节总结</span>
            </button>
          )}
          <button
            type="button"
            className="notes-quick-btn"
            onClick={createTopicNote}
          >
            <StickyNote size={12} />
            <span>+ 专题便签</span>
          </button>
        </div>

        {renderChapterPickerPopover()}
      </div>

      {/* Filter chips + optional search */}
      {notes.length > 0 && (
        <div className="notes-library__filters">
          <div className="notes-filter-row">
            <button
              type="button"
              className={`review-chip ${scopeFilter === 'all' ? 'is-active' : ''}`}
              onClick={() => setScopeFilter('all')}
            >
              全部 {notes.length}
            </button>
            <button
              type="button"
              className={`review-chip ${scopeFilter === 'book' ? 'is-active' : ''}`}
              onClick={() =>
                setScopeFilter((prev) => (prev === 'book' ? 'all' : 'book'))
              }
            >
              全书 {bookNote ? 1 : 0}
            </button>
            <button
              type="button"
              className={`review-chip ${scopeFilter === 'chapter' ? 'is-active' : ''}`}
              onClick={() =>
                setScopeFilter((prev) => (prev === 'chapter' ? 'all' : 'chapter'))
              }
            >
              章节 {chapterNotes.length}
            </button>
            <button
              type="button"
              className={`review-chip ${scopeFilter === 'topic' ? 'is-active' : ''}`}
              onClick={() =>
                setScopeFilter((prev) => (prev === 'topic' ? 'all' : 'topic'))
              }
            >
              专题 {topicNotes.length}
            </button>
          </div>

          {notes.length >= 4 && (
            <div className="notes-search-box">
              <Search size={12} className="notes-search-box__icon" />
              <input
                type="text"
                className="notes-search-box__input"
                placeholder="筛选笔记标题或正文…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="notes-search-box__clear"
                  onClick={() => setSearchQuery('')}
                >
                  <X size={11} />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Note Cards List */}
      <div className="notes-card-list">
        {notes.length === 0 ? (
          <div className="notes-empty">
            <NotebookPen size={26} className="notes-empty__icon" />
            <p className="notes-empty__title">还没有长文笔记</p>
            <p className="notes-empty__sub">
              这里用来沉淀整章复盘、全书架构与专题便签；支持 Markdown、一键汇总本章批注，以及双向引用跳回原文。
            </p>
          </div>
        ) : filteredNotes.length === 0 ? (
          <div className="notes-empty is-compact">
            <p className="notes-empty__sub">当前筛选条件下没有笔记</p>
          </div>
        ) : (
          filteredNotes.map((note) => {
            const excerpt = buildExcerpt(note.contentMd);
            const chars = note.contentMd.replace(/\s+/g, '').length;
            const refCount = extractNoteRefTokens(note.contentMd).length;
            const isSelected = selectedNote?.id === note.id;
            const isConfirming = confirmDeleteId === note.id;
            const showChapterInFoot =
              note.scope === 'chapter' &&
              Boolean(note.tocLabel) &&
              !(note.title || '').includes(note.tocLabel!);

            return (
              <div
                key={note.id}
                role="button"
                tabIndex={0}
                className={[
                  'notes-card',
                  `notes-card--${note.scope}`,
                  isSelected ? 'is-selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => openNote(note.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openNote(note.id);
                  }
                }}
              >
                <div className="notes-card__top">
                  <div className="notes-card__title">
                    {note.title || '未命名笔记'}
                  </div>
                  {isConfirming ? (
                    <button
                      type="button"
                      className="notes-card__del-confirm"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteNoteById(note.id);
                      }}
                    >
                      确认删
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="notes-card__del-btn"
                      title="删除笔记"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteId(note.id);
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>

                {excerpt ? (
                  <div className="notes-card__excerpt">{excerpt}</div>
                ) : (
                  <div className="notes-card__excerpt is-empty">
                    暂无正文，点击开始写作…
                  </div>
                )}

                <div className="notes-card__foot">
                  <span className={`notes-scope-tag is-${note.scope}`}>
                    <span className="notes-scope-tag__dot" aria-hidden="true" />
                    <span>{scopeLabel(note.scope)}</span>
                  </span>
                  <span className="notes-card__dot">·</span>
                  <span>{chars} 字</span>
                  {refCount > 0 && (
                    <>
                      <span className="notes-card__dot">·</span>
                      <span>{refCount} 引用</span>
                    </>
                  )}
                  {showChapterInFoot && (
                    <>
                      <span className="notes-card__dot">·</span>
                      <span className="notes-card__chapter" title={note.tocLabel}>
                        {note.tocLabel}
                      </span>
                    </>
                  )}
                  <span className="notes-card__time">
                    {formatRelativeTime(note.updatedAt)}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  const renderDetailEditor = () => {
    if (!selectedNote) {
      return (
        <div className="notes-empty">
          <FileText size={26} className="notes-empty__icon" />
          <p className="notes-empty__title">从左侧选择或新建一篇笔记</p>
          <p className="notes-empty__sub">
            支持全书总览、章节总结与专题便签，编辑时自动保存。
          </p>
        </div>
      );
    }

    return (
      <div className="notes-detail">
        <div className="notes-detail__head">
          <div className="notes-detail__eyebrow">
            <span className={`notes-scope-tag is-${selectedNote.scope}`}>
              <span className="notes-scope-tag__dot" aria-hidden="true" />
              <span>{scopeLabel(selectedNote.scope)}</span>
            </span>
            <div className="notes-detail__eyebrow-actions">
              {confirmDeleteId === selectedNote.id ? (
                <button
                  type="button"
                  className="notes-card__del-confirm"
                  onClick={() => handleDeleteNoteById(selectedNote.id)}
                >
                  确认删除
                </button>
              ) : (
                <button
                  type="button"
                  className="notes-detail__del-btn"
                  title="删除当前笔记"
                  onClick={() => setConfirmDeleteId(selectedNote.id)}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          </div>
          <input
            type="text"
            className="notes-detail__title-input"
            placeholder="输入笔记标题…"
            value={draftTitle}
            onChange={(e) => {
              const val = e.target.value;
              setDraftTitle(val);
              scheduleSave(val, draftContent);
            }}
          />
        </div>

        <div className="notes-detail__toolbar">
          <div className="notes-toolbar-group">
            <button
              type="button"
              className="notes-tool-btn"
              title="二级标题"
              onClick={() => insertAtCursor('\n## ')}
            >
              <Heading2 size={14} />
            </button>
            <button
              type="button"
              className="notes-tool-btn"
              title="三级标题"
              onClick={() => insertAtCursor('\n### ')}
            >
              <Heading3 size={14} />
            </button>
            <button
              type="button"
              className="notes-tool-btn"
              title="加粗"
              onClick={() => insertAtCursor('', { before: '**', after: '**' })}
            >
              <Bold size={13} />
            </button>
            <button
              type="button"
              className="notes-tool-btn"
              title="引用"
              onClick={() => insertAtCursor('\n> ')}
            >
              <Quote size={13} />
            </button>
            <button
              type="button"
              className="notes-tool-btn"
              title="无序列表"
              onClick={() => insertAtCursor('\n- ')}
            >
              <List size={14} />
            </button>
            <button
              type="button"
              className="notes-tool-btn"
              title="待办清单"
              onClick={() => insertAtCursor('\n- [ ] ')}
            >
              <CheckSquare size={13} />
            </button>

            <span className="notes-toolbar-sep" aria-hidden="true" />

            <button
              type="button"
              className={`notes-action-btn ${showRefPicker ? 'is-active' : ''}`}
              title="插入可点击的批注卡片或原文引用"
              onClick={() => setShowRefPicker((v) => !v)}
            >
              <AtSign size={12.5} />
              <span>引用</span>
            </button>
            <button
              type="button"
              className="notes-action-btn"
              title={
                selectedNote.scope === 'chapter'
                  ? '一键汇总本章所有批注与划线作为写作底稿'
                  : '一键汇总全书所有批注与划线作为写作底稿'
              }
              onClick={handleCompileDraft}
            >
              <Sparkles size={12.5} />
              <span>汇总</span>
            </button>
          </div>

          <div className="notes-mode-group" role="group" aria-label="视图模式">
            <button
              type="button"
              className={`notes-mode-btn ${editorMode === 'edit' ? 'is-active' : ''}`}
              title="编辑模式"
              onClick={() => setEditorMode('edit')}
            >
              <Pencil size={12} />
            </button>
            {isFullscreen && !isMobile && (
              <button
                type="button"
                className={`notes-mode-btn ${editorMode === 'split' ? 'is-active' : ''}`}
                title="左右分栏（边写边预览）"
                onClick={() => setEditorMode('split')}
              >
                <Columns2 size={12} />
              </button>
            )}
            <button
              type="button"
              className={`notes-mode-btn ${editorMode === 'preview' ? 'is-active' : ''}`}
              title="预览模式（可点击引用跳回原文）"
              onClick={() => setEditorMode('preview')}
            >
              <Eye size={12} />
            </button>
          </div>
        </div>

        {showRefPicker && (
          <div className="notes-ref-picker">
            <input
              type="text"
              className="notes-ref-picker__search"
              placeholder="搜索划线原文、批注卡片或书中任意正文…"
              value={refQuery}
              onChange={(e) => setRefQuery(e.target.value)}
              autoFocus
            />
            <div className="notes-ref-picker__list">
              {filteredRefCandidates.length === 0 ? (
                <div className="notes-ref-picker__empty">没有找到匹配的原文或批注</div>
              ) : (
                filteredRefCandidates.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className="notes-ref-picker__item"
                    onClick={() => {
                      const token = formatNoteRefToken(
                        item.kind,
                        item.id,
                        item.label
                      );
                      insertAtCursor(` ${token} `);
                      setShowRefPicker(false);
                      setRefQuery('');
                    }}
                  >
                    <span className="notes-ref-picker__preview">{item.preview}</span>
                    <span className="notes-ref-picker__sub">{item.sub}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        <div className={`notes-detail__body is-mode-${editorMode}`}>
          {(editorMode === 'edit' || editorMode === 'split') && (
            <textarea
              ref={textareaRef}
              className="notes-detail__editor"
              placeholder="支持 Markdown 排版（# 标题、> 引用、- 列表、**加粗**）。点击上方「汇总批注」可一键拉取本章批注作底稿，或点「@ 引用」插入可跳回原文的链接…"
              value={draftContent}
              onChange={(e) => {
                const val = e.target.value;
                setDraftContent(val);
                scheduleSave(draftTitle, val);
              }}
            />
          )}
          {(editorMode === 'preview' || editorMode === 'split') && (
            <div className="notes-detail__preview-scroll">
              <NoteMarkdownPreview
                content={draftContent}
                onJumpRef={handleJumpRefSafe}
                onTagClick={onTagClick}
              />
            </div>
          )}
        </div>

        <div className="notes-detail__footer">
          <span>{charCount} 字</span>
          <span>{statusNotice || '自动保存'}</span>
        </div>
      </div>
    );
  };

  if (!open && isMobile) return null;

  const isEditingInDrawer = Boolean(selectedNote) && !(isFullscreen && !isMobile);
  const asideStyle =
    !isMobile && !isFullscreen
      ? ({ width: `${drawerWidth}px` } as React.CSSProperties)
      : undefined;

  return (
    <aside
      className={[
        'notes-drawer',
        open ? 'is-open' : '',
        isFullscreen && !isMobile ? 'is-fullscreen' : '',
        isResizing ? 'is-resizing' : '',
        isMobile ? 'is-mobile' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={asideStyle}
      aria-label="书本笔记抽屉"
    >
      {/* Attached left-edge pull tab on desktop: moves with drawer and toggles open/close */}
      {!isMobile && !isFullscreen && (
        <button
          type="button"
          className={`notes-edge-trigger ${open ? 'is-open' : ''}`}
          title={open ? '收起笔记抽屉 (Esc)' : '拉出右侧书本笔记抽屉'}
          aria-label={open ? '收起笔记抽屉' : '打开笔记抽屉'}
          aria-expanded={open}
          onClick={() => {
            if (open) {
              flushSaveNow();
              onClose();
            } else {
              onOpen?.();
            }
          }}
        >
          <NotebookPen size={15} />
          <span className="notes-edge-trigger__label">笔记</span>
          {notes.length > 0 && (
            <span className="notes-edge-trigger__count">{notes.length}</span>
          )}
        </button>
      )}

      {/* Left-edge drag resizer on desktop */}
      {!isMobile && !isFullscreen && open && (
        <div
          className="notes-drawer__resizer"
          aria-label="拖拽调整笔记抽屉宽度"
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsResizing(true);
          }}
        />
      )}

      {/* Unified Header */}
      <div className="notes-drawer__header">
        {isEditingInDrawer ? (
          <button
            type="button"
            className="notes-drawer__back-btn"
            onClick={returnToList}
          >
            <ArrowLeft size={14} />
            <span>全部笔记</span>
          </button>
        ) : (
          <div className="notes-drawer__title">
            <NotebookPen size={14} />
            <span>书本笔记</span>
            {notes.length > 0 && (
              <span className="review-drawer__count">{notes.length}</span>
            )}
          </div>
        )}

        <div className="notes-drawer__header-actions">
          {!isEditingInDrawer && notes.length > 0 && (
            <button
              type="button"
              className="topbar__icon-btn"
              title="快速新建专题便签"
              onClick={createTopicNote}
            >
              <Plus size={14} />
            </button>
          )}
          {!isMobile && (
            <button
              type="button"
              className="topbar__icon-btn"
              title={isFullscreen ? '退出沉浸全屏' : '沉浸全屏写作'}
              onClick={() => setIsFullscreen((v) => !v)}
            >
              {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          )}
          {isMobile && (
            <button
              type="button"
              className="topbar__icon-btn"
              title="关闭笔记"
              onClick={() => {
                flushSaveNow();
                onClose();
              }}
            >
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      {/* Body: Fullscreen = 2-column (Library + Detail); Drawer/Mobile = List-first -> Detail */}
      <div className="notes-drawer__content">
        {isFullscreen && !isMobile ? (
          <div className="notes-drawer__split">
            {renderNoteCardsList(true)}
            <div className="notes-drawer__split-main">{renderDetailEditor()}</div>
          </div>
        ) : selectedNote ? (
          renderDetailEditor()
        ) : (
          renderNoteCardsList(false)
        )}
      </div>
    </aside>
  );
};
