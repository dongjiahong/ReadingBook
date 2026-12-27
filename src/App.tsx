import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { ShelfView } from './components/ShelfView';
import {
  deleteBookRecord,
  listBooks,
  listReferencedImageRefs,
  loadAnnotations,
  loadSettings,
  saveSettings,
  startBookReread,
  toggleBookStarred,
  updateBookMeta,
  updateBookProgress,
} from './services/db';
import {
  deleteBookFromDisk,
  importBookFromDisk,
  importBookFromPath,
  isDesktop,
  markBookOpenedNow,
  revealBookInFolder,
} from './services/library';
import {
  flushPendingSyncNow,
  getSyncRuntimeSnapshot,
  initSyncHost,
  subscribeSyncRuntime,
  type SyncRuntimeSnapshot,
} from './services/sync';
import type { BookRecord, ReaderSettings } from './types';
import { useBackHandler } from './utils/backStack';
import { invalidateEpubParseCache } from './utils/epubParseCache';
import { cleanupOrphanImages, deleteStoredImage } from './utils/imageStore';
import {
  isMacDesktopRuntime,
  isMobileUserAgent,
  useIsMobileLayout,
} from './utils/platform';
import { isDarkReaderTheme, resolveReaderTheme, useSystemTheme } from './utils/theme';

const ReaderView = lazy(() => import('./ReaderView'));
const MobileReaderView = lazy(() => import('./MobileReaderView'));
const SettingsPanel = lazy(() =>
  import('./components/SettingsPanel').then((m) => ({ default: m.SettingsPanel }))
);
const SyncModal = lazy(() =>
  import('./components/SyncModal').then((m) => ({ default: m.SyncModal }))
);

const DEFAULT_SETTINGS: ReaderSettings = {
  theme: 'system',
  fontSize: 15,
  lineHeight: 1.85,
  bookWidth: 580,
  fontFamily: 'system',
  cardScale: 1,
  showAnnotatorShortcuts: true,
  showFloatingTocTitle: true,
};

export default function App() {
  const desktop = isDesktop();
  const isMobile = useIsMobileLayout();
  const isMacDesktop = isMacDesktopRuntime();
  const systemTheme = useSystemTheme();
  const [settings, setSettings] = useState<ReaderSettings>(DEFAULT_SETTINGS);
  const resolvedTheme = resolveReaderTheme(settings.theme, systemTheme);
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [activeBookId, setActiveBookId] = useState<string | null>(null);
  const [pendingBookJump, setPendingBookJump] = useState<{
    bookId: string;
    cardId?: string;
    anchorId?: string;
  } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showSync, setShowSync] = useState(false);
  const [syncRuntime, setSyncRuntime] = useState<SyncRuntimeSnapshot>(() =>
    getSyncRuntimeSnapshot()
  );
  const [isDragOver, setIsDragOver] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shelfToast, setShelfToast] = useState<{
    message: string;
    book?: BookRecord;
  } | null>(null);
  const shelfToastTimerRef = useRef<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<BookRecord | null>(null);
  const progressTimerRef = useRef<number | null>(null);
  const pendingProgressRef = useRef<{
    bookId: string;
    progress: number;
    locator: string;
  } | null>(null);

  const showShelfToast = useCallback((message: string, book?: BookRecord) => {
    setShelfToast({ message, book });
    if (shelfToastTimerRef.current) window.clearTimeout(shelfToastTimerRef.current);
    shelfToastTimerRef.current = window.setTimeout(() => {
      shelfToastTimerRef.current = null;
      setShelfToast(null);
    }, 4000);
  }, []);

  useBackHandler(showSettings, () => setShowSettings(false));
  useBackHandler(showSync, () => setShowSync(false));
  useBackHandler(pendingDelete !== null, () => setPendingDelete(null));

  const refreshBooks = useCallback(async () => {
    if (!desktop) return;
    try {
      setBooks(await listBooks());
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取书架失败');
    }
  }, [desktop]);

  const runOrphanImageCleanup = useCallback(
    async (minAgeMs = 60_000) => {
      if (!desktop) return;
      try {
        const { ids, filenames } = await listReferencedImageRefs();
        await cleanupOrphanImages(ids, filenames, { minAgeMs });
      } catch (err) {
        console.warn('清理未引用图片失败', err);
      }
    },
    [desktop]
  );

  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    let gcTimer: number | null = null;
    void (async () => {
      try {
        const stored = await loadSettings();
        if (alive && stored) {
          setSettings({ ...DEFAULT_SETTINGS, ...stored });
        }
      } catch (err) {
        console.warn('读取设置失败', err);
      }
      await refreshBooks();
      if (alive) {
        gcTimer = window.setTimeout(() => {
          void runOrphanImageCleanup(60_000);
        }, 1500);
      }
    })();
    return () => {
      alive = false;
      if (gcTimer !== null) window.clearTimeout(gcTimer);
    };
  }, [desktop, refreshBooks, runOrphanImageCleanup]);

  useEffect(() => {
    document.documentElement.style.colorScheme = isDarkReaderTheme(resolvedTheme)
      ? 'dark'
      : 'light';
  }, [resolvedTheme]);

  useEffect(() => {
    if (!desktop) return;
    const timer = window.setTimeout(() => {
      void saveSettings(settings).catch((err) => console.warn('保存设置失败', err));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [desktop, settings]);

  // Start WiFi LAN sync host (UDP discovery + embedded HTTP server) on Tauri runtimes
  useEffect(() => {
    if (!desktop) return;
    const unsubRuntime = subscribeSyncRuntime(setSyncRuntime);
    let cleanup: (() => void) | null = null;
    let disposed = false;
    void initSyncHost(() => {
      void refreshBooks();
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          cleanup = fn;
        }
      })
      .catch((err) => console.warn('启动局域网同步服务失败', err));
    return () => {
      disposed = true;
      unsubRuntime();
      cleanup?.();
    };
  }, [desktop, refreshBooks]);

  // Support dragging .epub / .pdf files directly onto the bookshelf window (macOS Finder)
  useEffect(() => {
    if (!desktop || activeBookId !== null) {
      setIsDragOver(false);
      return;
    }
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === 'enter' || payload.type === 'over') {
          setIsDragOver(true);
        } else if (payload.type === 'leave') {
          setIsDragOver(false);
        } else if (payload.type === 'drop') {
          setIsDragOver(false);
          const bookPaths = payload.paths.filter((p) => /\.(epub|pdf)$/i.test(p));
          if (bookPaths.length === 0) {
            setError('仅支持拖入 .epub 或 .pdf 电子书文件');
            return;
          }
          setImporting(true);
          setError(null);
          void (async () => {
            try {
              for (const path of bookPaths) {
                await importBookFromPath(path);
              }
              await refreshBooks();
            } catch (err) {
              setError(err instanceof Error ? err.message : '拖拽导入失败');
            } finally {
              setImporting(false);
            }
          })();
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [desktop, activeBookId, refreshBooks]);

  const updateSettings = useCallback((patch: Partial<ReaderSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleOpenBook = useCallback(
    async (book: BookRecord, jump?: { cardId?: string; anchorId?: string }) => {
      setError(null);
      await markBookOpenedNow(book).catch(() => {});
      setPendingBookJump(
        jump && (jump.cardId || jump.anchorId)
          ? { bookId: book.id, ...jump }
          : null
      );
      setActiveBookId(book.id);
    },
    []
  );

  const handleImport = useCallback(async () => {
    if (!desktop || importing) return;
    setImporting(true);
    setError(null);
    try {
      const book = await importBookFromDisk();
      await refreshBooks();
      if (book) {
        setActiveBookId(null);
        showShelfToast(`已导入《${book.title}》`, book);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入失败');
    } finally {
      setImporting(false);
    }
  }, [desktop, importing, refreshBooks, showShelfToast]);

  const handleUpdateBookMeta = useCallback(
    async (bookId: string, patch: { title: string; author: string; readCount?: number }) => {
      await updateBookMeta(bookId, patch);
      await refreshBooks();
      showShelfToast('已更新书籍信息');
    },
    [refreshBooks, showShelfToast]
  );

  const handleToggleStarBook = useCallback(
    async (book: BookRecord) => {
      const nextStarred = !book.starred;
      await toggleBookStarred(book.id, nextStarred);
      await refreshBooks();
      showShelfToast(nextStarred ? `已标为好书《${book.title}》` : `已取消好书标记`);
    },
    [refreshBooks, showShelfToast]
  );

  const handleStartReread = useCallback(
    async (book: BookRecord) => {
      const nextReadCount = await startBookReread(book.id);
      await refreshBooks();
      showShelfToast(`已开启《${book.title}》第 ${nextReadCount + 1} 遍阅读`, book);
    },
    [refreshBooks, showShelfToast]
  );

  const handleRevealBookInFolder = useCallback(async (book: BookRecord) => {
    try {
      await revealBookInFolder(book);
    } catch (err) {
      setError(err instanceof Error ? err.message : '在文件夹中打开失败');
    }
  }, []);

  const handleDeleteBook = useCallback((book: BookRecord) => {
    setPendingDelete(book);
  }, []);

  const confirmDeleteBook = useCallback(async () => {
    const book = pendingDelete;
    if (!book) return;
    setPendingDelete(null);
    try {
      const saved = await loadAnnotations(book.id);
      for (const card of saved?.cards ?? []) {
        for (const image of card.images ?? []) void deleteStoredImage(image);
      }
      await deleteBookFromDisk(book);
      await deleteBookRecord(book.id);
      void invalidateEpubParseCache(book.id);
      if (activeBookId === book.id) setActiveBookId(null);
      await refreshBooks();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    }
  }, [pendingDelete, activeBookId, refreshBooks]);

  // Only persist progress. Updating `books` here would hand ReaderView a new
  // book object on every scroll and reload the whole document.
  const handleProgress = useCallback(
    (bookId: string, progress: number, locator: string, immediate?: boolean) => {
      if (!desktop) return;
      if (progressTimerRef.current) {
        window.clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      if (immediate) {
        pendingProgressRef.current = null;
        void updateBookProgress(bookId, progress, locator)
          .then(() => refreshBooks())
          .catch((err) => console.warn('保存阅读进度失败', err));
        return;
      }
      pendingProgressRef.current = { bookId, progress, locator };
      progressTimerRef.current = window.setTimeout(() => {
        progressTimerRef.current = null;
        const pending = pendingProgressRef.current;
        pendingProgressRef.current = null;
        if (!pending) return;
        void updateBookProgress(pending.bookId, pending.progress, pending.locator).catch((err) =>
          console.warn('保存阅读进度失败', err)
        );
      }, 400);
    },
    [desktop, refreshBooks]
  );

  const flushPendingProgressNow = useCallback(async () => {
    if (progressTimerRef.current) {
      window.clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    const pending = pendingProgressRef.current;
    pendingProgressRef.current = null;
    if (!desktop || !pending) return;
    await updateBookProgress(pending.bookId, pending.progress, pending.locator).catch((err) =>
      console.warn('保存阅读进度失败', err)
    );
  }, [desktop]);

  const activeBook =
    activeBookId === null
      ? null
      : (books.find((item) => item.id === activeBookId) ?? null);

  return (
    <div
      className={`app-root ${resolvedTheme === 'ink' ? 'theme-dark ' : ''}theme-${resolvedTheme} ${
        isMacDesktop ? 'is-desktop' : ''
      } ${isMobile ? 'is-mobile' : ''}`}
    >
      {activeBook ? (
        <Suspense fallback={<div className="app-loading-fallback" />}>
          {isMobile ? (
            <MobileReaderView
              key={activeBook.id}
              book={activeBook}
              settings={settings}
              syncRuntime={syncRuntime}
              initialJump={
                pendingBookJump?.bookId === activeBook.id
                  ? { cardId: pendingBookJump.cardId, anchorId: pendingBookJump.anchorId }
                  : null
              }
              onInitialJumpConsumed={() => setPendingBookJump(null)}
              onBack={() => {
                setPendingBookJump(null);
                setActiveBookId(null);
                void flushPendingProgressNow().finally(() => {
                  flushPendingSyncNow();
                  void refreshBooks();
                });
              }}
              onSwitchBook={(bookId, jump) => {
                const target = books.find((item) => item.id === bookId);
                if (target) void handleOpenBook(target, jump);
              }}
              onOpenSettings={() => setShowSettings(true)}
              onOpenSync={() => setShowSync(true)}
              onProgress={handleProgress}
            />
          ) : (
            <ReaderView
              key={activeBook.id}
              book={activeBook}
              settings={settings}
              syncRuntime={syncRuntime}
              initialJump={
                pendingBookJump?.bookId === activeBook.id
                  ? { cardId: pendingBookJump.cardId, anchorId: pendingBookJump.anchorId }
                  : null
              }
              onInitialJumpConsumed={() => setPendingBookJump(null)}
              onBack={() => {
                setPendingBookJump(null);
                setActiveBookId(null);
                void flushPendingProgressNow().finally(() => {
                  flushPendingSyncNow();
                  void refreshBooks();
                });
              }}
              onSwitchBook={(bookId, jump) => {
                const target = books.find((item) => item.id === bookId);
                if (target) void handleOpenBook(target, jump);
              }}
              onOpenSettings={() => setShowSettings(true)}
              onOpenSync={() => setShowSync(true)}
              onSettingsChange={updateSettings}
              onProgress={handleProgress}
            />
          )}
        </Suspense>
      ) : (
        <ShelfView
          books={books}
          desktop={desktop}
          isMobile={isMobile}
          importing={importing}
          error={error}
          isDragOver={isDragOver}
          syncRuntime={syncRuntime}
          onImport={handleImport}
          onOpen={handleOpenBook}
          onDelete={handleDeleteBook}
          onUpdateBookMeta={handleUpdateBookMeta}
          onToggleStar={handleToggleStarBook}
          onStartReread={handleStartReread}
          onRevealInFolder={
            desktop && !isMobileUserAgent() ? handleRevealBookInFolder : undefined
          }
          onOpenSettings={() => setShowSettings(true)}
          onOpenSync={() => setShowSync(true)}
        />
      )}

      {showSettings && (
        <Suspense fallback={null}>
          <SettingsPanel
            open={showSettings}
            settings={settings}
            resolvedTheme={resolvedTheme}
            onClose={() => setShowSettings(false)}
            onChange={updateSettings}
            defaults={DEFAULT_SETTINGS}
          />
        </Suspense>
      )}

      {showSync && (
        <Suspense fallback={null}>
          <SyncModal
            open={showSync}
            onClose={() => setShowSync(false)}
            onSynced={() => {
              void refreshBooks();
              void runOrphanImageCleanup(60_000);
            }}
          />
        </Suspense>
      )}

      {pendingDelete && (
        <div className="settings-backdrop" onClick={() => setPendingDelete(null)}>
          <div
            className="confirm-dialog"
            role="dialog"
            aria-label="移除书籍"
            onClick={(event) => event.stopPropagation()}
          >
            <h2>从书架移除？</h2>
            <p>
              《{pendingDelete.title}》的书籍文件、批注与阅读进度都会被删除，且无法恢复。
            </p>
            <div className="confirm-dialog__actions">
              <button
                type="button"
                className="confirm-dialog__cancel"
                onClick={() => setPendingDelete(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="confirm-dialog__danger"
                onClick={confirmDeleteBook}
              >
                删除
              </button>
            </div>
          </div>
        </div>
      )}

      {shelfToast && !activeBook && (
        <div className="desktop-toast" role="status" aria-live="polite">
          <span>{shelfToast.message}</span>
          {shelfToast.book && (
            <button
              type="button"
              className="desktop-toast__action"
              onClick={() => {
                const target = shelfToast.book!;
                setShelfToast(null);
                void handleOpenBook(target);
              }}
            >
              立即阅读
            </button>
          )}
        </div>
      )}
    </div>
  );
}
