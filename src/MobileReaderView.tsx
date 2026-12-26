import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  Crop,
  Headphones,
  Images,
  ListTree,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Minus,
  NotebookPen,
  Pencil,
  Plus,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { AnchorMinimap } from './components/AnchorMinimap';
import { BookPane } from './components/BookPane';
import { MobileNoteSheet } from './components/MobileNoteSheet';
import type { LinkableCardOption } from './components/MobileSelectionDock';
import type { PdfSource } from './components/PdfBookPane';
import type { SearchResultAction } from './components/SearchModal';
import { SyncStatusBadge } from './components/SyncStatusBadge';

const AnnotationDrawer = lazy(() =>
  import('./components/AnnotationDrawer').then((m) => ({ default: m.AnnotationDrawer }))
);
const BookNotesDrawer = lazy(() =>
  import('./components/BookNotesDrawer').then((m) => ({ default: m.BookNotesDrawer }))
);
const GalleryModal = lazy(() =>
  import('./components/GalleryModal').then((m) => ({ default: m.GalleryModal }))
);
const ImageAnnotatorModal = lazy(() =>
  import('./components/ImageAnnotatorModal').then((m) => ({
    default: m.ImageAnnotatorModal,
  }))
);
const PdfBookPane = lazy(() =>
  import('./components/PdfBookPane').then((m) => ({ default: m.PdfBookPane }))
);
const SearchModal = lazy(() =>
  import('./components/SearchModal').then((m) => ({ default: m.SearchModal }))
);
const TtsPlayerBar = lazy(() =>
  import('./components/TtsPlayerBar').then((m) => ({ default: m.TtsPlayerBar }))
);
import {
  deleteBookNote,
  loadAnnotations,
  loadBookNotes,
  saveAnnotations,
  upsertBookNote,
} from './services/db';
import {
  subscribeRemoteSyncUpdates,
  type SyncRuntimeSnapshot,
} from './services/sync';
import { ANNOTATION_STYLE_LABELS, isUnderlineStyle } from './types';
import type {
  AnchorColor,
  AnnotationCardItem,
  AnnotationStyle,
  BookAnchor,
  BookNote,
  BookParagraph,
  BookRecord,
  CardEdge,
  CardImage,
  DocFormat,
  NormalizedPdfRect,
  ReaderSettings,
  TocEntry,
} from './types';
import {
  loadEpubImageDims,
  saveEpubImageDims,
  type ImageDimsMap,
} from './utils/epubDimsCache';
import { EpubImageLoader, parseEpubFile } from './utils/epubLoader';
import { loadParsedEpubCached } from './utils/epubParseCache';
import { useBackHandler } from './utils/backStack';
import {
  createFullImageUrl,
  deleteStoredImage,
  importImageFiles,
  restoreThumbUrls,
  revokeImageUrl,
  revokeObjectUrlIfBlob,
} from './utils/imageStore';
import {
  loadPdfMarginCropConfig,
  savePdfMarginCropConfig,
  type PdfAutoCropResult,
  type PdfLandscapeLayout,
  type PdfMarginCropConfig,
  type PdfMarginCropMode,
} from './utils/pdfMarginCrop';
import { findActiveTocIndex, scrollTocListToActive } from './utils/tocProgress';
import type { TtsSentence } from './utils/ttsEngine';
import { applyTtsSentenceFocus, clearTtsHighlight } from './utils/ttsHighlightAndScroll';

interface SavedLocator {
  top: number;
  left: number;
  paragraphId?: string;
  pdfPage?: number;
  offsetY?: number;
}

type ReadingAnchor =
  | { kind: 'pdf'; page: number; ratio: number }
  | { kind: 'epub'; paragraphId: string; ratio: number };

function parseLocator(locator: string | null): SavedLocator | null {
  if (!locator) return null;
  try {
    const parsed = JSON.parse(locator) as Partial<SavedLocator>;
    return {
      top: Number(parsed.top) || 0,
      left: Number(parsed.left) || 0,
      paragraphId: typeof parsed.paragraphId === 'string' ? parsed.paragraphId : undefined,
      pdfPage:
        typeof parsed.pdfPage === 'number' && Number.isFinite(parsed.pdfPage)
          ? parsed.pdfPage
          : undefined,
      offsetY:
        typeof parsed.offsetY === 'number' && Number.isFinite(parsed.offsetY)
          ? parsed.offsetY
          : undefined,
    };
  } catch {
    return null;
  }
}

interface MobileReaderViewProps {
  book: BookRecord;
  settings: ReaderSettings;
  syncRuntime?: SyncRuntimeSnapshot;
  initialJump?: { cardId?: string; anchorId?: string } | null;
  onInitialJumpConsumed?: () => void;
  onBack: () => void;
  onSwitchBook?: (bookId: string, jump?: { cardId?: string; anchorId?: string }) => void;
  onOpenSettings: () => void;
  onOpenSync?: () => void;
  onProgress: (bookId: string, progress: number, locator: string, immediate?: boolean) => void;
}

export default function MobileReaderView({
  book,
  settings,
  syncRuntime,
  initialJump,
  onInitialJumpConsumed,
  onBack,
  onSwitchBook,
  onOpenSettings,
  onOpenSync,
  onProgress,
}: MobileReaderViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentHostRef = useRef<HTMLDivElement | null>(null);
  const progressTimerRef = useRef<number | null>(null);
  const lastProgressRef = useRef<{ progress: number; locator: string } | null>(null);
  const hydratedRef = useRef(false);
  const restoreScrollRef = useRef<SavedLocator | null>(null);
  const activeRestoreTargetRef = useRef<SavedLocator | null>(null);
  const userInteractedAfterOpenRef = useRef(false);
  const pdfRestoreTimerRef = useRef<number | null>(null);
  const readingAnchorRef = useRef<ReadingAnchor | null>(null);
  const pendingLayoutAnchorRef = useRef<ReadingAnchor | null>(null);
  const layoutGuardUntilRef = useRef<number>(0);
  const layoutKeyRef = useRef<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const suppressNextSaveRef = useRef(false);
  const epubDimsRef = useRef<ImageDimsMap>({});
  const epubDimsDirtyRef = useRef(false);
  const epubDimsTimerRef = useRef<number | null>(null);
  const latestRef = useRef<{
    bookId: string;
    anchors: BookAnchor[];
    cards: AnnotationCardItem[];
    edges: CardEdge[];
  }>({ bookId: book.id, anchors: [], cards: [], edges: [] });

  const [docReady, setDocReady] = useState(false);
  const [pdfPagesReady, setPdfPagesReady] = useState(false);
  const [docFormat, setDocFormat] = useState<DocFormat>('epub');
  const [bookTitle, setBookTitle] = useState(book.title);
  const [paragraphs, setParagraphs] = useState<BookParagraph[]>([]);
  const [pdfSource, setPdfSource] = useState<PdfSource | null>(null);
  const [epubImageLoader, setEpubImageLoader] = useState<EpubImageLoader | null>(null);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [readingProgress, setReadingProgress] = useState(book.progress ?? 0);
  const readingProgressRef = useRef(readingProgress);
  readingProgressRef.current = readingProgress;
  const [remoteProgressPrompt, setRemoteProgressPrompt] = useState<{
    progress: number;
    locator: string | null;
  } | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() =>
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 390, height: 844 }
  );

  const [anchors, setAnchors] = useState<BookAnchor[]>([]);
  const [cards, setCards] = useState<AnnotationCardItem[]>([]);
  const [edges, setEdges] = useState<CardEdge[]>([]);
  const [bookNotes, setBookNotes] = useState<BookNote[]>([]);
  const cardsRef = useRef(cards);
  cardsRef.current = cards;

  const [activeAnchorId, setActiveAnchorId] = useState<string | null>(null);
  const [sheetAnchorId, setSheetAnchorId] = useState<string | null>(null);
  const [autoFocusCardId, setAutoFocusCardId] = useState<string | null>(null);

  const [showToc, setShowToc] = useState(false);
  const [activeTocIndex, setActiveTocIndex] = useState<number>(-1);
  const tocListRef = useRef<HTMLDivElement | null>(null);
  const tocRafRef = useRef<number | null>(null);
  const [showReviewDrawer, setShowReviewDrawer] = useState(false);
  const [showNotesDrawer, setShowNotesDrawer] = useState(false);
  const [pendingNoteRef, setPendingNoteRef] = useState<{ token: string; nonce: number } | null>(null);
  const [showGallery, setShowGallery] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showTts, setShowTts] = useState(false);
  const [cropMode, setCropMode] = useState(false);
  const [showMarginCropPanel, setShowMarginCropPanel] = useState(false);
  const [pdfMarginCrop, setPdfMarginCrop] = useState<PdfMarginCropConfig>(() =>
    loadPdfMarginCropConfig(book.id, 'auto')
  );
  const [pdfAutoCropInfo, setPdfAutoCropInfo] = useState<{
    result: PdfAutoCropResult | null;
    detecting: boolean;
  }>({ result: null, detecting: false });
  const [chromeHidden, setChromeHidden] = useState(false);
  const [scrubProgress, setScrubProgress] = useState<number | null>(null);
  const [ttsSentence, setTtsSentence] = useState<TtsSentence | null>(null);
  const [pdfTtsParagraphs, setPdfTtsParagraphs] = useState<BookParagraph[]>([]);
  const [pdfTtsExtracting, setPdfTtsExtracting] = useState<{ done: number; total: number } | null>(null);
  const [toastMessage, setToastMessage] = useState<{
    message: string;
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);
  const pendingDeleteImagesRef = useRef<CardImage[]>([]);
  const ttsAutoFollowRef = useRef(true);
  const ttsScrollLockUntilRef = useRef(0);
  const ttsRetryTimersRef = useRef<number[]>([]);
  const showTtsRef = useRef(showTts);
  showTtsRef.current = showTts;

  useEffect(() => {
    if (showTts) ttsAutoFollowRef.current = true;
  }, [showTts]);

  useEffect(() => {
    if (!showTts || docFormat !== 'pdf' || !pdfSource) {
      setPdfTtsExtracting(null);
      return;
    }
    const controller = new AbortController();
    setPdfTtsExtracting({ done: 0, total: 1 });
    void import('./utils/pdfTextExtractor')
      .then(({ extractPdfParagraphsForTts }) =>
        extractPdfParagraphsForTts(book.id, pdfSource, {
          signal: controller.signal,
          onProgress: (p) => setPdfTtsExtracting(p),
        })
      )
      .then((list) => {
        if (controller.signal.aborted) return;
        setPdfTtsParagraphs(list);
        setPdfTtsExtracting(null);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setPdfTtsParagraphs([]);
          setPdfTtsExtracting(null);
        }
      });
    return () => controller.abort();
  }, [showTts, docFormat, pdfSource, book.id]);

  useEffect(() => {
    setPdfMarginCrop(loadPdfMarginCropConfig(book.id, 'auto'));
    setPdfAutoCropInfo({ result: null, detecting: false });
    setShowMarginCropPanel(false);
  }, [book.id]);

  const captureReadingAnchor = useCallback((): ReadingAnchor | null => {
    const scroller = scrollRef.current;
    const host = contentHostRef.current;
    if (!scroller || !host) return null;
    const scrollerTop = scroller.getBoundingClientRect().top;
    if (docFormat === 'pdf') {
      const pages = host.querySelectorAll<HTMLElement>('[data-pdf-page]');
      for (let i = 0; i < pages.length; i += 1) {
        const rect = pages[i].getBoundingClientRect();
        if (rect.bottom > scrollerTop + 8) {
          const page = Number(pages[i].dataset.pdfPage);
          if (Number.isFinite(page) && page > 0) {
            const ratio =
              rect.height > 1
                ? Math.min(1, Math.max(0, (scrollerTop - rect.top) / rect.height))
                : 0;
            return { kind: 'pdf', page, ratio };
          }
          break;
        }
      }
      return null;
    }
    const nodes = host.querySelectorAll<HTMLElement>('[data-paragraph-id]');
    for (let i = 0; i < nodes.length; i += 1) {
      const rect = nodes[i].getBoundingClientRect();
      if (rect.bottom > scrollerTop + 8) {
        const paragraphId = nodes[i].dataset.paragraphId;
        if (paragraphId) {
          const ratio =
            rect.height > 1
              ? Math.min(1, Math.max(0, (scrollerTop - rect.top) / rect.height))
              : 0;
          return { kind: 'epub', paragraphId, ratio };
        }
        break;
      }
    }
    return null;
  }, [docFormat]);

  const applyReadingAnchor = useCallback((anchor: ReadingAnchor | null) => {
    const scroller = scrollRef.current;
    const host = contentHostRef.current;
    if (!scroller || !host || !anchor) return;
    const node =
      anchor.kind === 'pdf'
        ? host.querySelector<HTMLElement>(`[data-pdf-page="${anchor.page}"]`)
        : host.querySelector<HTMLElement>(`[data-paragraph-id="${anchor.paragraphId}"]`);
    if (!node) return;
    if (anchor.kind === 'pdf' && anchor.page === 1 && anchor.ratio === 0) {
      scroller.scrollTop = 0;
      return;
    }
    const scrollerTop = scroller.getBoundingClientRect().top;
    const rect = node.getBoundingClientRect();
    const targetScrollTop =
      scroller.scrollTop + (rect.top - scrollerTop) + anchor.ratio * rect.height;
    scroller.scrollTop = Math.max(0, Math.round(targetScrollTop));
  }, []);

  const updatePdfMarginCrop = useCallback(
    (patch: Partial<PdfMarginCropConfig>) => {
      if (Date.now() >= layoutGuardUntilRef.current) {
        const fresh = captureReadingAnchor();
        if (fresh) readingAnchorRef.current = fresh;
      }
      if (progressTimerRef.current) {
        window.clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      layoutGuardUntilRef.current = Date.now() + 750;
      setPdfMarginCrop((prev) => {
        const next: PdfMarginCropConfig = { ...prev, ...patch };
        savePdfMarginCropConfig(book.id, next);
        return next;
      });
    },
    [book.id, captureReadingAnchor]
  );

  const handleAutoCropDetected = useCallback(
    (result: PdfAutoCropResult | null, detecting: boolean) => {
      setPdfAutoCropInfo({ result, detecting });
    },
    []
  );

  useEffect(() => {
    if (
      showToc ||
      showReviewDrawer ||
      showNotesDrawer ||
      showGallery ||
      showSearch ||
      cropMode ||
      showMarginCropPanel ||
      sheetAnchorId !== null
    ) {
      setChromeHidden(false);
    }
  }, [
    showToc,
    showReviewDrawer,
    showNotesDrawer,
    showGallery,
    showSearch,
    cropMode,
    showMarginCropPanel,
    sheetAnchorId,
  ]);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback(
    (
      msg: string,
      options?: { actionLabel?: string; onAction?: () => void; durationMs?: number }
    ) => {
      setToastMessage({
        message: msg,
        actionLabel: options?.actionLabel,
        onAction: options?.onAction,
      });
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      const duration = options?.durationMs ?? (options?.actionLabel ? 3600 : 1800);
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setToastMessage(null);
      }, duration);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    for (const t of ttsRetryTimersRef.current) window.clearTimeout(t);
    ttsRetryTimersRef.current = [];

    const host = contentHostRef.current;
    if (!ttsSentence) {
      clearTtsHighlight(host);
      return;
    }

    const run = (shouldScroll: boolean) =>
      applyTtsSentenceFocus({
        bookRoot: contentHostRef.current,
        scroller: scrollRef.current,
        sentence: ttsSentence,
        shouldScroll,
        topReservePx: 68,
        bottomReservePx: 215,
        onBeforeScroll: () => {
          ttsScrollLockUntilRef.current = Date.now() + 850;
        },
      });

    const { needsRetry } = run(ttsAutoFollowRef.current);
    if (needsRetry) {
      const t1 = window.setTimeout(() => {
        const res = run(ttsAutoFollowRef.current);
        if (res.needsRetry) {
          const t2 = window.setTimeout(() => run(ttsAutoFollowRef.current), 420);
          ttsRetryTimersRef.current.push(t2);
        }
      }, 240);
      ttsRetryTimersRef.current.push(t1);
    }

    return () => {
      for (const t of ttsRetryTimersRef.current) window.clearTimeout(t);
      ttsRetryTimersRef.current = [];
    };
  }, [ttsSentence]);

  useEffect(() => {
    return () => clearTtsHighlight(contentHostRef.current);
  }, []);

  const [previewImage, setPreviewImage] = useState<{
    url: string;
    alt: string;
    cardId?: string;
    imageId?: string;
    epubParagraphId?: string;
    epubBlob?: Blob;
  } | null>(null);

  const [annotatingImage, setAnnotatingImage] = useState<{
    cardId: string;
    imageId: string;
    url: string;
  } | null>(null);

  const closePreview = useCallback(() => {
    setPreviewImage((prev) => {
      if (prev) revokeObjectUrlIfBlob(prev.url);
      return null;
    });
  }, []);

  const closeAnnotator = useCallback(() => {
    setAnnotatingImage((prev) => {
      if (prev) revokeObjectUrlIfBlob(prev.url);
      return null;
    });
  }, []);

  // Layered Android back-gesture navigation: close top-most overlay first, then exit to shelf.
  useBackHandler(true, onBack);
  useBackHandler(showMarginCropPanel, () => setShowMarginCropPanel(false));
  useBackHandler(cropMode, () => setCropMode(false));
  useBackHandler(showTts, () => {
    setShowTts(false);
    setTtsSentence(null);
  });
  useBackHandler(showToc, () => setShowToc(false));
  useBackHandler(showReviewDrawer, () => setShowReviewDrawer(false));
  useBackHandler(showNotesDrawer, () => setShowNotesDrawer(false));
  useBackHandler(showSearch, () => setShowSearch(false));
  useBackHandler(sheetAnchorId !== null, () => setSheetAnchorId(null));
  useBackHandler(previewImage !== null, closePreview);
  useBackHandler(annotatingImage !== null, closeAnnotator);

  const revokeCardUrls = useCallback((list: AnnotationCardItem[]) => {
    for (const card of list) {
      for (const img of card.images ?? []) revokeImageUrl(img.id);
    }
  }, []);

  useEffect(() => {
    let orientTimer: number | null = null;
    const syncViewport = () => {
      const nextW = window.innerWidth;
      const nextH = window.innerHeight;
      setViewportSize((prev) => {
        if (prev.width === nextW && prev.height === nextH) return prev;
        if (progressTimerRef.current) {
          window.clearTimeout(progressTimerRef.current);
          progressTimerRef.current = null;
        }
        layoutGuardUntilRef.current = Date.now() + 750;
        return { width: nextW, height: nextH };
      });
    };
    const onOrientationChange = () => {
      if (progressTimerRef.current) {
        window.clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      layoutGuardUntilRef.current = Date.now() + 750;
      syncViewport();
      if (orientTimer !== null) window.clearTimeout(orientTimer);
      orientTimer = window.setTimeout(syncViewport, 120);
    };
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', onOrientationChange);
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', onOrientationChange);
      if (orientTimer !== null) window.clearTimeout(orientTimer);
    };
  }, []);

  // Any real user gesture cancels pending layout-restore scroll locking
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const cancelLayoutRestore = () => {
      pendingLayoutAnchorRef.current = null;
      layoutGuardUntilRef.current = 0;
    };
    scroller.addEventListener('touchstart', cancelLayoutRestore, { passive: true });
    scroller.addEventListener('wheel', cancelLayoutRestore, { passive: true });
    scroller.addEventListener('pointerdown', cancelLayoutRestore, { passive: true });
    return () => {
      scroller.removeEventListener('touchstart', cancelLayoutRestore);
      scroller.removeEventListener('wheel', cancelLayoutRestore);
      scroller.removeEventListener('pointerdown', cancelLayoutRestore);
    };
  }, []);

  useEffect(() => {
    return () => {
      epubImageLoader?.dispose();
    };
  }, [epubImageLoader]);

  useEffect(() => {
    return () => {
      revokeCardUrls(cardsRef.current);
      closePreview();
    };
  }, [revokeCardUrls, closePreview]);

  // Load book + annotations
  useEffect(() => {
    let cancelled = false;
    const open = async () => {
      hydratedRef.current = false;
      lastProgressRef.current = null;
      const parsedLoc = parseLocator(book.locator);
      restoreScrollRef.current = parsedLoc;
      readingAnchorRef.current = parsedLoc?.pdfPage
        ? { kind: 'pdf', page: parsedLoc.pdfPage, ratio: 0 }
        : parsedLoc?.paragraphId
          ? { kind: 'epub', paragraphId: parsedLoc.paragraphId, ratio: 0 }
          : null;
      pendingLayoutAnchorRef.current = null;
      layoutGuardUntilRef.current = 0;
      layoutKeyRef.current = null;
      setDocReady(false);
      setPdfPagesReady(false);
      setShowToc(false);
      setSheetAnchorId(null);

      try {
        if (book.format === 'pdf') {
          const size = await invoke<number>('book_file_size', { path: book.filePath });
          if (cancelled) return;
          setDocFormat('pdf');
          setBookTitle(book.title);
          setPdfSource({ kind: 'disk', path: book.filePath, size });
          setToc([]);
        } else {
          const source = { diskPath: book.filePath };
          const [parsed, cachedDims] = await Promise.all([
            loadParsedEpubCached(book.id, book.fileSha256, () => parseEpubFile(source)),
            loadEpubImageDims(book.id),
          ]);
          if (cancelled) return;
          epubDimsRef.current = cachedDims;
          epubDimsDirtyRef.current = false;
          const sized = parsed.paragraphs.map((p) => {
            if (p.type !== 'image' || !p.imagePath) return p;
            if (p.imageWidth && p.imageHeight) return p;
            const dims = cachedDims[p.imagePath];
            return dims ? { ...p, imageWidth: dims[0], imageHeight: dims[1] } : p;
          });
          setDocFormat('epub');
          setBookTitle(parsed.title);
          setParagraphs(sized);
          setEpubImageLoader(new EpubImageLoader(source));
          setToc(parsed.toc);
        }

        const [saved, savedNotes] = await Promise.all([
          loadAnnotations(book.id),
          loadBookNotes(book.id).catch(() => [] as BookNote[]),
        ]);
        if (cancelled) return;
        const restoredCards = saved ? await restoreThumbUrls(saved.cards) : [];
        if (cancelled) return;

        setAnchors(saved?.anchors ?? []);
        setCards(restoredCards);
        setEdges(saved?.edges ?? []);
        setBookNotes(savedNotes);
        setLoadError(null);
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : '打开书籍失败');
        }
      } finally {
        if (!cancelled) {
          hydratedRef.current = true;
          setDocReady(true);
        }
      }
    };
    void open();
    return () => {
      cancelled = true;
    };
  }, [book]);

  const applySavedLocator = useCallback(
    (target: SavedLocator | null, fallbackProgress?: number) => {
      const scroller = scrollRef.current;
      const host = contentHostRef.current;
      if (!scroller) return;
      if (!target) {
        if (fallbackProgress && fallbackProgress > 0) {
          const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
          if (maxScroll > 0) {
            scroller.scrollTop = Math.round(maxScroll * Math.min(1, fallbackProgress));
          }
        }
        return;
      }
      if (host && target.paragraphId) {
        const node = host.querySelector<HTMLElement>(
          `[data-paragraph-id="${target.paragraphId}"]`
        );
        if (node) {
          const offset =
            node.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
          scroller.scrollTop = Math.max(
            0,
            scroller.scrollTop + offset - (target.offsetY ?? 0)
          );
          return;
        }
      } else if (host && target.pdfPage) {
        const pageNode = host.querySelector<HTMLElement>(
          `[data-pdf-page="${target.pdfPage}"]`
        );
        if (pageNode) {
          const offset =
            pageNode.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
          scroller.scrollTop = Math.max(
            0,
            scroller.scrollTop + offset - (target.offsetY ?? 0)
          );
          return;
        }
      }
      if (target.top > 0) {
        scroller.scrollTop = target.top;
      } else if (fallbackProgress && fallbackProgress > 0) {
        const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        if (maxScroll > 0) {
          scroller.scrollTop = Math.round(maxScroll * Math.min(1, fallbackProgress));
        }
      }
    },
    []
  );

  const restoredBookIdRef = useRef<string | null>(null);
  const initialBookProgressRef = useRef(book.progress);
  useEffect(() => {
    restoredBookIdRef.current = null;
    initialBookProgressRef.current = book.progress;
  }, [book.id]);

  // Restore scroll position strictly once per opened book (for PDFs, wait until placeholders mount)
  useEffect(() => {
    if (!docReady) return;
    if (docFormat === 'pdf' && !pdfPagesReady) return;
    if (restoredBookIdRef.current === book.id) return;
    restoredBookIdRef.current = book.id;
    const target = restoreScrollRef.current;
    restoreScrollRef.current = null;
    activeRestoreTargetRef.current = target;
    userInteractedAfterOpenRef.current = false;
    const initialProgress = initialBookProgressRef.current;
    const scroller = scrollRef.current;
    if (!scroller) return;

    const markUserInteracted = () => {
      userInteractedAfterOpenRef.current = true;
      activeRestoreTargetRef.current = null;
    };
    scroller.addEventListener('touchstart', markUserInteracted, { passive: true });
    scroller.addEventListener('wheel', markUserInteracted, { passive: true });
    scroller.addEventListener('pointerdown', markUserInteracted, { passive: true });

    const apply = () => {
      if (userInteractedAfterOpenRef.current) return;
      applySavedLocator(target, initialProgress);
      const captured = captureReadingAnchor();
      if (captured) readingAnchorRef.current = captured;
    };
    const raf = requestAnimationFrame(apply);
    const settle = window.setTimeout(apply, 180);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(settle);
      if (pdfRestoreTimerRef.current) {
        window.clearTimeout(pdfRestoreTimerRef.current);
        pdfRestoreTimerRef.current = null;
      }
      scroller.removeEventListener('touchstart', markUserInteracted);
      scroller.removeEventListener('wheel', markUserInteracted);
      scroller.removeEventListener('pointerdown', markUserInteracted);
    };
  }, [book.id, docReady, docFormat, pdfPagesReady, applySavedLocator, captureReadingAnchor]);

  const handlePdfPagesReady = useCallback(() => {
    setPdfPagesReady(true);
  }, []);

  const handlePdfPageRendered = useCallback(() => {
    if (pendingLayoutAnchorRef.current) {
      applyReadingAnchor(pendingLayoutAnchorRef.current);
      return;
    }
    if (!userInteractedAfterOpenRef.current && activeRestoreTargetRef.current) {
      if (pdfRestoreTimerRef.current) window.clearTimeout(pdfRestoreTimerRef.current);
      pdfRestoreTimerRef.current = window.setTimeout(() => {
        pdfRestoreTimerRef.current = null;
        if (!userInteractedAfterOpenRef.current && activeRestoreTargetRef.current) {
          applySavedLocator(activeRestoreTargetRef.current, book.progress);
          const captured = captureReadingAnchor();
          if (captured) readingAnchorRef.current = captured;
        }
      }, 120);
    }
  }, [applySavedLocator, applyReadingAnchor, captureReadingAnchor, book.progress]);

  // Persist annotations (debounced + flush on exit)
  const flushAnnotationsNow = useCallback(() => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    const snap = latestRef.current;
    void saveAnnotations(snap.bookId, {
      anchors: snap.anchors,
      cards: snap.cards,
      edges: snap.edges,
    }).catch((err) => console.warn('保存批注失败', err));
  }, []);

  useEffect(() => {
    latestRef.current = { bookId: book.id, anchors, cards, edges };
    if (!hydratedRef.current) return;
    if (suppressNextSaveRef.current) {
      suppressNextSaveRef.current = false;
      return;
    }
    dirtyRef.current = true;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(flushAnnotationsNow, 500);
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [book.id, anchors, cards, edges, flushAnnotationsNow]);

  // Live-refresh annotations and prompt on remote reading progress updates
  useEffect(() => {
    return subscribeRemoteSyncUpdates((updates) => {
      const match = updates.find((u) => u.bookId === book.id);
      if (!match) return;
      if (match.annotationsChanged) {
        void loadAnnotations(book.id).then(async (saved) => {
          const restoredCards = saved ? await restoreThumbUrls(saved.cards) : [];
          suppressNextSaveRef.current = true;
          setAnchors(saved?.anchors ?? []);
          setCards(restoredCards);
          setEdges(saved?.edges ?? []);
        });
      }
      if (match.notesChanged) {
        void loadBookNotes(book.id)
          .then((savedNotes) => setBookNotes(savedNotes))
          .catch(() => {});
      }
      if (
        match.progressChanged &&
        match.locator &&
        typeof match.progress === 'number' &&
        Math.abs(match.progress - readingProgressRef.current) >= 0.01
      ) {
        setRemoteProgressPrompt({
          progress: match.progress,
          locator: match.locator,
        });
      }
    });
  }, [book.id]);

  useEffect(() => {
    const onBeforeUnload = () => flushAnnotationsNow();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      flushAnnotationsNow();
    };
  }, [flushAnnotationsNow]);

  const paragraphIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    paragraphs.forEach((p, i) => map.set(p.id, i));
    return map;
  }, [paragraphs]);

  const computeReadingSnapshot = useCallback((): {
    progress: number;
    locator: string;
  } | null => {
    const scroller = scrollRef.current;
    if (!scroller) return null;
    const scrollerRect = scroller.getBoundingClientRect();
    const max = scroller.scrollHeight - scroller.clientHeight;
    let ratio = max > 0 ? Math.min(1, Math.max(0, scroller.scrollTop / max)) : 0;
    const saved: SavedLocator = { top: Math.round(scroller.scrollTop), left: 0 };

    const host = contentHostRef.current;
    if (host && docFormat === 'epub') {
      const nodes = host.querySelectorAll<HTMLElement>('[data-paragraph-id]');
      for (let i = 0; i < nodes.length; i += 1) {
        const rect = nodes[i].getBoundingClientRect();
        if (rect.bottom > scrollerRect.top + 8) {
          const pid = nodes[i].dataset.paragraphId;
          if (pid) {
            saved.paragraphId = pid;
            saved.offsetY = Math.round(rect.top - scrollerRect.top);
            const idx = paragraphIndexMap.get(pid);
            if (idx !== undefined && paragraphs.length > 1) {
              ratio =
                max > 0 && scroller.scrollTop >= max - 4
                  ? 1
                  : Math.min(1, Math.max(0, idx / (paragraphs.length - 1)));
            }
          }
          break;
        }
      }
    } else if (host && docFormat === 'pdf') {
      const pages = host.querySelectorAll<HTMLElement>('[data-pdf-page]');
      if (pages.length === 0) return null;
      for (let i = 0; i < pages.length; i += 1) {
        const rect = pages[i].getBoundingClientRect();
        if (rect.bottom > scrollerRect.top + 8) {
          const pageNum = Number(pages[i].dataset.pdfPage);
          if (Number.isFinite(pageNum) && pageNum > 0) {
            saved.pdfPage = pageNum;
            saved.offsetY = Math.round(rect.top - scrollerRect.top);
            if (pages.length > 1) {
              ratio =
                max > 0 && scroller.scrollTop >= max - 4
                  ? 1
                  : Math.min(1, Math.max(0, (pageNum - 1) / (pages.length - 1)));
            }
          }
          break;
        }
      }
    }
    return { progress: ratio, locator: JSON.stringify(saved) };
  }, [docFormat, paragraphIndexMap, paragraphs.length]);

  const syncActiveTocIndex = useCallback(() => {
    const next = findActiveTocIndex({
      toc,
      docFormat,
      scroller: scrollRef.current,
      bookHost: contentHostRef.current,
      paragraphIndexMap,
    });
    setActiveTocIndex((prev) => (prev === next ? prev : next));
  }, [toc, docFormat, paragraphIndexMap]);

  useEffect(() => {
    if (!docReady || toc.length === 0) {
      setActiveTocIndex(-1);
      return;
    }
    const raf = requestAnimationFrame(syncActiveTocIndex);
    const settle = window.setTimeout(syncActiveTocIndex, 240);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(settle);
    };
  }, [docReady, toc, syncActiveTocIndex]);

  useEffect(() => {
    if (!showToc) return;
    syncActiveTocIndex();
    const raf = requestAnimationFrame(() => {
      const idx = findActiveTocIndex({
        toc,
        docFormat,
        scroller: scrollRef.current,
        bookHost: contentHostRef.current,
        paragraphIndexMap,
      });
      scrollTocListToActive(tocListRef.current, idx);
    });
    return () => cancelAnimationFrame(raf);
  }, [showToc, toc, docFormat, paragraphIndexMap, syncActiveTocIndex]);

  const handleScroll = useCallback(() => {
    if (Date.now() < layoutGuardUntilRef.current) {
      if (progressTimerRef.current) {
        window.clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      return;
    }
    if (showTtsRef.current && Date.now() > ttsScrollLockUntilRef.current) {
      ttsAutoFollowRef.current = false;
    }
    if (tocRafRef.current === null) {
      tocRafRef.current = requestAnimationFrame(() => {
        tocRafRef.current = null;
        if (Date.now() >= layoutGuardUntilRef.current) {
          const captured = captureReadingAnchor();
          if (captured) readingAnchorRef.current = captured;
        }
        syncActiveTocIndex();
      });
    }
    if (progressTimerRef.current) window.clearTimeout(progressTimerRef.current);
    progressTimerRef.current = window.setTimeout(() => {
      if (Date.now() < layoutGuardUntilRef.current) return;
      const snap = computeReadingSnapshot();
      if (!snap) return;
      setReadingProgress(snap.progress);
      lastProgressRef.current = snap;
      onProgress(book.id, snap.progress, snap.locator);
    }, 350);
  }, [book.id, captureReadingAnchor, computeReadingSnapshot, onProgress, syncActiveTocIndex]);

  useEffect(() => {
    return () => {
      const hadPending = progressTimerRef.current !== null;
      if (progressTimerRef.current) {
        window.clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      if (tocRafRef.current !== null) cancelAnimationFrame(tocRafRef.current);
      if (epubDimsTimerRef.current) window.clearTimeout(epubDimsTimerRef.current);
      if (epubDimsDirtyRef.current) {
        epubDimsDirtyRef.current = false;
        void saveEpubImageDims(book.id, epubDimsRef.current);
      }
      const finalSnap = hadPending
        ? computeReadingSnapshot() ?? lastProgressRef.current
        : lastProgressRef.current;
      if (finalSnap) {
        onProgress(book.id, finalSnap.progress, finalSnap.locator, true);
      }
    };
  }, [book.id, onProgress, computeReadingSnapshot]);

  const handleEpubImageLoaded = useCallback(
    (imagePath?: string, width?: number, height?: number) => {
      if (!imagePath || !width || !height) return;
      const prev = epubDimsRef.current[imagePath];
      if (prev && prev[0] === width && prev[1] === height) return;
      epubDimsRef.current[imagePath] = [width, height];
      epubDimsDirtyRef.current = true;
      if (epubDimsTimerRef.current) window.clearTimeout(epubDimsTimerRef.current);
      epubDimsTimerRef.current = window.setTimeout(() => {
        epubDimsTimerRef.current = null;
        if (!epubDimsDirtyRef.current) return;
        epubDimsDirtyRef.current = false;
        void saveEpubImageDims(book.id, epubDimsRef.current);
      }, 800);
    },
    [book.id]
  );

  // Create annotation (highlight/underline, optionally with a mobile-created card or linked to existing card)
  const createAnchorAndOptionalCard = useCallback(
    (
      anchorMeta: Omit<BookAnchor, 'id' | 'badgeNumber' | 'kind' | 'targetNodeId'>,
      withCard: boolean,
      linkToExistingNodeId?: string
    ) => {
      const kind = anchorMeta.style === 'highlight' ? 'review' : 'revision';
      const anchorId = `anchor-${Date.now()}`;

      if (linkToExistingNodeId) {
        const targetCard = cardsRef.current.find((c) => c.id === linkToExistingNodeId);
        const newAnchor: BookAnchor = {
          ...anchorMeta,
          id: anchorId,
          badgeNumber: targetCard?.badgeNumber ?? 0,
          kind: targetCard?.kind ?? kind,
          targetNodeId: linkToExistingNodeId,
        };
        setAnchors((prev) => [...prev, newAnchor]);
        setActiveAnchorId(anchorId);
        showToast('已关联到已有卡片');
        return;
      }

      if (!withCard) {
        const newAnchor: BookAnchor = {
          ...anchorMeta,
          id: anchorId,
          badgeNumber: 0,
          kind,
        };
        setAnchors((prev) => [...prev, newAnchor]);
        setActiveAnchorId(null);
        showToast(`已添加${ANNOTATION_STYLE_LABELS[anchorMeta.style] ?? '标注'}`);
        return;
      }

      const cardId = `card-${Date.now()}`;
      const badgeNumber = anchors.filter((a) => a.kind === kind && a.targetNodeId).length + 1;
      const newAnchor: BookAnchor = {
        ...anchorMeta,
        id: anchorId,
        badgeNumber,
        kind,
        targetNodeId: cardId,
      };
      const newCard: AnnotationCardItem = {
        id: cardId,
        x: 44,
        y: 0,
        kind,
        badgeNumber,
        body: '',
        status: kind === 'revision' ? 'pending' : undefined,
        anchorId,
        needsLayout: true,
      };
      setAnchors((prev) => [...prev, newAnchor]);
      setCards((prev) => [...prev, newCard]);
      setActiveAnchorId(anchorId);
      setSheetAnchorId(anchorId);
      setAutoFocusCardId(cardId);
    },
    [anchors, showToast]
  );

  const handleCreateTextAnnotation = useCallback(
    (draft: {
      paragraphId: string;
      quote: string;
      startOffset: number;
      endOffset: number;
      style: AnnotationStyle;
      color?: AnchorColor;
      anchorScreenY: number;
      withCard?: boolean;
      linkToExistingNodeId?: string;
    }) => {
      const para = paragraphs.find((p) => p.id === draft.paragraphId);
      const epubCfi = para?.epubCfiBase
        ? `${para.epubCfiBase}/1:${draft.startOffset}`
        : undefined;
      createAnchorAndOptionalCard(
        {
          docFormat: 'epub',
          paragraphId: draft.paragraphId,
          epubCfi,
          quote: draft.quote,
          startOffset: draft.startOffset,
          endOffset: draft.endOffset,
          style: draft.style,
          color: draft.color,
        },
        draft.withCard !== false,
        draft.linkToExistingNodeId
      );
    },
    [paragraphs, createAnchorAndOptionalCard]
  );

  const handleCreatePdfAnnotation = useCallback(
    (draft: {
      pageNumber: number;
      quote: string;
      rects: NormalizedPdfRect[];
      style: AnnotationStyle;
      color?: AnchorColor;
      anchorScreenY: number;
      withCard?: boolean;
      linkToExistingNodeId?: string;
    }) => {
      createAnchorAndOptionalCard(
        {
          docFormat: 'pdf',
          paragraphId: `pdf-page-${draft.pageNumber}`,
          pdfPage: draft.pageNumber,
          pdfRects: draft.rects,
          quote: draft.quote,
          startOffset: 0,
          endOffset: draft.quote.length,
          style: draft.style,
          color: draft.color,
        },
        draft.withCard !== false,
        draft.linkToExistingNodeId
      );
    },
    [createAnchorAndOptionalCard]
  );

  const handleCreatePdfCropCard = useCallback(
    async (draft: {
      pageNumber: number;
      rect: NormalizedPdfRect;
      blob: Blob;
      anchorScreenY: number;
    }) => {
      const file = new File([draft.blob], `pdf-crop-p${draft.pageNumber}-${Date.now()}.png`, {
        type: 'image/png',
      });
      const imported = await importImageFiles([file]);
      if (imported.length === 0) return;

      const anchorId = `anchor-${Date.now()}`;
      const cardId = `card-${Date.now()}`;
      const badgeNumber = anchors.filter((a) => a.kind === 'thought').length + 1;
      const newAnchor: BookAnchor = {
        id: anchorId,
        docFormat: 'pdf',
        paragraphId: `pdf-page-${draft.pageNumber}`,
        pdfPage: draft.pageNumber,
        pdfRects: [draft.rect],
        quote: `PDF 第 ${draft.pageNumber} 页图表`,
        startOffset: 0,
        endOffset: 0,
        style: 'pin',
        color: 'blue',
        badgeNumber,
        kind: 'thought',
        targetNodeId: cardId,
      };
      const newCard: AnnotationCardItem = {
        id: cardId,
        x: 44,
        y: 0,
        kind: 'thought',
        badgeNumber,
        body: '',
        images: imported,
        anchorId,
        needsLayout: true,
      };
      setAnchors((prev) => [...prev, newAnchor]);
      setCards((prev) => [...prev, newCard]);
      setActiveAnchorId(anchorId);
      setSheetAnchorId(anchorId);
      setAutoFocusCardId(cardId);
      showToast('已裁图建卡');
    },
    [anchors, showToast]
  );

  const handleCreateImageCard = useCallback(
    async (paragraphId: string, blob: Blob, alt: string) => {
      const ext = blob.type.includes('png')
        ? 'png'
        : blob.type.includes('webp')
          ? 'webp'
          : 'jpg';
      const file = new File([blob], `epub-figure-${Date.now()}.${ext}`, {
        type: blob.type || 'image/png',
      });
      const imported = await importImageFiles([file]);
      if (imported.length === 0) return;

      const anchorId = `anchor-${Date.now()}`;
      const cardId = `card-${Date.now()}`;
      const badgeNumber = anchors.filter((a) => a.kind === 'thought').length + 1;
      const newAnchor: BookAnchor = {
        id: anchorId,
        docFormat: 'epub',
        paragraphId,
        quote: alt || '插图批注',
        startOffset: 0,
        endOffset: 0,
        style: 'pin',
        color: 'blue',
        badgeNumber,
        kind: 'thought',
        targetNodeId: cardId,
      };
      const newCard: AnnotationCardItem = {
        id: cardId,
        x: 44,
        y: 0,
        kind: 'thought',
        badgeNumber,
        body: '',
        images: imported,
        anchorId,
        needsLayout: true,
      };
      setAnchors((prev) => [...prev, newAnchor]);
      setCards((prev) => [...prev, newCard]);
      setActiveAnchorId(anchorId);
      setSheetAnchorId(anchorId);
      setAutoFocusCardId(cardId);
      showToast('已生成插图卡片');
    },
    [anchors, showToast]
  );

  const handlePromoteAnchor = useCallback(
    (anchor: BookAnchor) => {
      const kind = anchor.style === 'highlight' ? 'review' : 'revision';
      const cardId = `card-${Date.now()}`;
      const badgeNumber = anchors.filter((a) => a.kind === kind && a.targetNodeId).length + 1;
      const newCard: AnnotationCardItem = {
        id: cardId,
        x: 44,
        y: 0,
        kind,
        badgeNumber,
        body: '',
        status: kind === 'revision' ? 'pending' : undefined,
        anchorId: anchor.id,
        needsLayout: true,
      };
      setAnchors((prev) =>
        prev.map((a) =>
          a.id === anchor.id ? { ...a, targetNodeId: cardId, badgeNumber, kind } : a
        )
      );
      setCards((prev) => [...prev, newCard]);
      setAutoFocusCardId(cardId);
    },
    [anchors]
  );

  const handleUpdateAnchor = useCallback(
    (anchorId: string, patch: Partial<Pick<BookAnchor, 'color' | 'style'>>) => {
      setAnchors((prev) =>
        prev.map((a) => {
          if (a.id !== anchorId) return a;
          const nextStyle = patch.style ?? a.style;
          return {
            ...a,
            ...patch,
            kind:
              nextStyle === 'highlight'
                ? 'review'
                : isUnderlineStyle(nextStyle)
                  ? 'revision'
                  : a.kind,
          };
        })
      );
    },
    []
  );

  const handleDeleteAnchor = useCallback(
    (anchorId: string) => {
      const prevAnchors = latestRef.current.anchors;
      setAnchors((prev) => prev.filter((a) => a.id !== anchorId));
      setActiveAnchorId((cur) => (cur === anchorId ? null : cur));
      setSheetAnchorId((cur) => (cur === anchorId ? null : cur));
      showToast('已删除标注', {
        actionLabel: '撤销',
        onAction: () => {
          setAnchors(prevAnchors);
          showToast('已恢复标注');
        },
      });
    },
    [showToast]
  );

  const handleChangeBody = useCallback((cardId: string, body: string) => {
    setCards((prev) => prev.map((c) => (c.id === cardId ? { ...c, body } : c)));
  }, []);

  const handleAddChildCard = useCallback((parentCardId: string) => {
    const childId = `card-${Date.now()}`;
    setCards((prev) => [
      ...prev,
      {
        id: childId,
        x: 336,
        y: 0,
        kind: 'thought',
        body: '',
        needsLayout: true,
      },
    ]);
    setEdges((prev) => [
      ...prev,
      {
        id: `edge-${parentCardId}-${childId}`,
        source: parentCardId,
        target: childId,
        color: '#3b82f6',
      },
    ]);
    setAutoFocusCardId(childId);
  }, []);

  const handleAddCardImages = useCallback(
    async (cardId: string, files: FileList | File[]) => {
      const imported = await importImageFiles(files);
      if (imported.length === 0) return;
      setCards((prev) =>
        prev.map((c) =>
          c.id === cardId ? { ...c, images: [...(c.images ?? []), ...imported] } : c
        )
      );
      showToast(`已添加 ${imported.length} 张附图`);
    },
    [showToast]
  );

  const handleRemoveCardImage = useCallback((cardId: string, imageId: string) => {
    const targetCard = cardsRef.current.find((c) => c.id === cardId);
    const targetImg = targetCard?.images?.find((img) => img.id === imageId);
    if (targetImg) void deleteStoredImage(targetImg);
    setCards((prev) =>
      prev.map((c) =>
        c.id === cardId
          ? { ...c, images: (c.images ?? []).filter((img) => img.id !== imageId) }
          : c
      )
    );
  }, []);

  const handleSaveAnnotatedImage = useCallback(
    async (file: File) => {
      if (!annotatingImage) return;
      const { cardId, imageId } = annotatingImage;
      const imported = await importImageFiles([file]);
      if (imported.length === 0) return;
      const replacement = imported[0];
      const oldCard = cardsRef.current.find((c) => c.id === cardId);
      const oldImg = oldCard?.images?.find((img) => img.id === imageId);
      setCards((prev) =>
        prev.map((c) => {
          if (c.id !== cardId) return c;
          const nextImages = (c.images ?? []).map((img) =>
            img.id === imageId ? replacement : img
          );
          return { ...c, images: nextImages };
        })
      );
      if (oldImg) void deleteStoredImage(oldImg);
      closeAnnotator();
      showToast('已保存图片标注');
    },
    [annotatingImage, closeAnnotator, showToast]
  );

  const handleDeleteCard = useCallback(
    (cardId: string) => {
      const snap = {
        anchors: latestRef.current.anchors,
        cards: latestRef.current.cards,
        edges: latestRef.current.edges,
      };
      const target = cardsRef.current.find((c) => c.id === cardId);
      if (target?.images?.length) {
        pendingDeleteImagesRef.current.push(...target.images);
      }
      setCards((prev) => prev.filter((c) => c.id !== cardId));
      setEdges((prev) => prev.filter((e) => e.source !== cardId && e.target !== cardId));
      setAnchors((prev) => prev.filter((a) => a.targetNodeId !== cardId));
      showToast('已删除批注卡片', {
        actionLabel: '撤销',
        onAction: () => {
          setAnchors(snap.anchors);
          setCards(snap.cards);
          setEdges(snap.edges);
          showToast('已恢复批注卡片');
        },
      });
    },
    [showToast]
  );

  const handlePreviewCardImage = useCallback(
    async (cardId: string, image: CardImage) => {
      const url = await createFullImageUrl(image);
      if (!url) return;
      setPreviewImage((prev) => {
        if (prev) revokeObjectUrlIfBlob(prev.url);
        return { url, alt: '批注附图', cardId, imageId: image.id };
      });
    },
    []
  );

  const handlePreviewBlob = useCallback(
    (blob: Blob, alt: string, epubParagraphId?: string) => {
      const url = URL.createObjectURL(blob);
      setPreviewImage((prev) => {
        if (prev) revokeObjectUrlIfBlob(prev.url);
        return {
          url,
          alt,
          epubParagraphId,
          epubBlob: epubParagraphId ? blob : undefined,
        };
      });
    },
    []
  );

  const recentCards = useMemo<LinkableCardOption[]>(() => {
    const anchorByCard = new Map<string, BookAnchor>();
    for (const a of anchors) {
      if (a.targetNodeId && !anchorByCard.has(a.targetNodeId)) {
        anchorByCard.set(a.targetNodeId, a);
      }
    }
    const sorted = [...cards].sort(
      (a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0)
    );
    return sorted.slice(0, 6).map((card) => {
      const bodyLine = card.body.trim().split('\n')[0]?.trim();
      const quoteLine = anchorByCard.get(card.id)?.quote?.trim();
      const preview =
        bodyLine ||
        quoteLine ||
        (card.images?.length ? `附图批注 (${card.images.length} 张)` : '空白批注卡');
      return {
        id: card.id,
        preview: preview.length > 48 ? `${preview.slice(0, 48)}…` : preview,
        badgeNumber: card.badgeNumber,
      };
    });
  }, [cards, anchors]);

  const flashElement = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    el.classList.remove('jump-flash-highlight');
    void el.offsetWidth;
    el.classList.add('jump-flash-highlight');
    window.setTimeout(() => {
      el.classList.remove('jump-flash-highlight');
    }, 1250);
  }, []);

  const scrollToSelector = useCallback(
    (selector: string, options?: { flash?: boolean }) => {
      const host = contentHostRef.current;
      const scroller = scrollRef.current;
      if (!host || !scroller) return;
      const target = host.querySelector<HTMLElement>(selector);
      if (!target) return;
      const offset =
        target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      ttsScrollLockUntilRef.current = Date.now() + 800;
      scroller.scrollTo({
        top: Math.max(0, scroller.scrollTop + offset - 64),
        behavior: 'smooth',
      });
      if (options?.flash !== false) {
        flashElement(target);
      }
    },
    [flashElement]
  );

  const handleStageClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (cropMode) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'button, a, input, textarea, img, [data-anchor-id], .mobile-selection-dock, .mobile-pdf-crop-panel'
        )
      ) {
        return;
      }
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
        return;
      }
      if (showMarginCropPanel) {
        setShowMarginCropPanel(false);
        return;
      }
      setChromeHidden((prev) => !prev);
    },
    [cropMode, showMarginCropPanel]
  );

  const handleTocJump = useCallback(
    (entry: TocEntry, index?: number) => {
      const selector =
        entry.kind === 'pdf'
          ? `[data-pdf-page="${entry.target}"]`
          : `[data-paragraph-id="${entry.target}"]`;
      scrollToSelector(selector);
      if (typeof index === 'number') {
        setActiveTocIndex(index);
      } else {
        syncActiveTocIndex();
      }
      setShowToc(false);
    },
    [scrollToSelector, syncActiveTocIndex]
  );

  const handleSearchSelect = useCallback(
    (action: SearchResultAction) => {
      setShowReviewDrawer(false);
      setShowNotesDrawer(false);
      setShowSearch(false);
      if (action.kind === 'command') {
        action.run();
        return;
      }
      if (action.kind === 'other-book') {
        onSwitchBook?.(action.bookId, {
          cardId: action.cardId,
          anchorId: action.anchorId,
        });
        return;
      }
      if (action.kind === 'paragraph') {
        scrollToSelector(`[data-paragraph-id="${action.paragraphId}"]`);
        return;
      }
      if (action.kind === 'anchor') {
        setActiveAnchorId(action.anchorId);
        scrollToSelector(`[data-anchor-id="${action.anchorId}"]`);
        setSheetAnchorId(action.anchorId);
        return;
      }
      if (action.anchorId) {
        setActiveAnchorId(action.anchorId);
        scrollToSelector(`[data-anchor-id="${action.anchorId}"]`);
        setSheetAnchorId(action.anchorId);
      }
    },
    [onSwitchBook, scrollToSelector]
  );

  useEffect(() => {
    if (!docReady || !initialJump) return;
    const targetAnchorId =
      initialJump.anchorId ??
      (initialJump.cardId
        ? anchors.find((a) => a.targetNodeId === initialJump.cardId)?.id
        : undefined);
    if (targetAnchorId) {
      const timer = window.setTimeout(() => {
        setActiveAnchorId(targetAnchorId);
        scrollToSelector(`[data-anchor-id="${targetAnchorId}"]`);
        setSheetAnchorId(targetAnchorId);
        onInitialJumpConsumed?.();
      }, 260);
      return () => window.clearTimeout(timer);
    }
    onInitialJumpConsumed?.();
  }, [docReady, initialJump, anchors, scrollToSelector, onInitialJumpConsumed]);

  const sheetAnchor = useMemo(
    () => (sheetAnchorId ? anchors.find((a) => a.id === sheetAnchorId) ?? null : null),
    [sheetAnchorId, anchors]
  );

  const isLandscape = viewportSize.width > viewportSize.height && viewportSize.width >= 520;
  const useTwoColumnPdf = isLandscape && pdfMarginCrop.landscapeLayout === 'double';
  const activePdfWidthRatio = isLandscape
    ? pdfMarginCrop.landscapeWidthRatio
    : pdfMarginCrop.portraitWidthRatio;
  const effectivePdfWidth = useTwoColumnPdf
    ? viewportSize.width
    : Math.round(viewportSize.width * activePdfWidthRatio);

  // Lock reading position across orientation switches, width/crop adjustments, and 1/2-col toggles
  useLayoutEffect(() => {
    if (!docReady) return;
    if (docFormat === 'pdf' && !pdfPagesReady) return;
    const autoCropSig = pdfAutoCropInfo.result
      ? `${pdfAutoCropInfo.result.odd.left.toFixed(3)},${pdfAutoCropInfo.result.odd.right.toFixed(3)},${pdfAutoCropInfo.result.even.left.toFixed(3)},${pdfAutoCropInfo.result.even.right.toFixed(3)}`
      : 'none';
    const layoutKey = `${docFormat}|${viewportSize.width}x${viewportSize.height}|${effectivePdfWidth}|${useTwoColumnPdf ? 2 : 1}|${pdfMarginCrop.mode}|${pdfMarginCrop.manualPercent}|${autoCropSig}`;
    if (layoutKeyRef.current === null) {
      layoutKeyRef.current = layoutKey;
      return;
    }
    if (layoutKeyRef.current === layoutKey) return;
    layoutKeyRef.current = layoutKey;

    const anchor = pendingLayoutAnchorRef.current ?? readingAnchorRef.current;
    if (!anchor) return;
    pendingLayoutAnchorRef.current = anchor;
    layoutGuardUntilRef.current = Date.now() + 750;
    if (progressTimerRef.current) {
      window.clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }

    applyReadingAnchor(anchor);
    const raf = requestAnimationFrame(() => {
      if (pendingLayoutAnchorRef.current) {
        applyReadingAnchor(pendingLayoutAnchorRef.current);
      }
    });
    const t1 = window.setTimeout(() => {
      if (pendingLayoutAnchorRef.current) {
        applyReadingAnchor(pendingLayoutAnchorRef.current);
      }
    }, 180);
    const t2 = window.setTimeout(() => {
      if (pendingLayoutAnchorRef.current) {
        applyReadingAnchor(pendingLayoutAnchorRef.current);
        pendingLayoutAnchorRef.current = null;
      }
      layoutGuardUntilRef.current = 0;
      syncActiveTocIndex();
      const snap = computeReadingSnapshot();
      if (snap) {
        setReadingProgress(snap.progress);
        lastProgressRef.current = snap;
      }
    }, 360);

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [
    docReady,
    docFormat,
    pdfPagesReady,
    viewportSize.width,
    viewportSize.height,
    effectivePdfWidth,
    useTwoColumnPdf,
    pdfMarginCrop.mode,
    pdfMarginCrop.manualPercent,
    pdfAutoCropInfo.result,
    applyReadingAnchor,
    syncActiveTocIndex,
    computeReadingSnapshot,
  ]);

  return (
    <div
      className={[
        'mobile-reader',
        chromeHidden ? 'is-chrome-hidden' : '',
        settings.textJustify !== false ? 'is-text-justify' : '',
        settings.pdfDarkInvert !== false ? 'is-pdf-dark-invert' : '',
        showTts ? 'has-tts-open' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <header className="mobile-topbar">
        <button
          type="button"
          className="mobile-topbar__btn"
          title="返回书架"
          onClick={onBack}
        >
          <ArrowLeft size={18} />
        </button>

        <div className="mobile-topbar__doc">
          <span className="mobile-topbar__title">{bookTitle}</span>
          <div className="mobile-topbar__meta">
            {docReady ? (
              <>
                <span className="mobile-topbar__progress">
                  {Math.round(readingProgress * 100)}%
                </span>
                {settings.showFloatingTocTitle !== false &&
                  activeTocIndex >= 0 &&
                  toc[activeTocIndex] && (
                    <>
                      <span className="topbar__dot">·</span>
                      <button
                        type="button"
                        className="mobile-topbar__chapter"
                        title={`当前章节：${toc[activeTocIndex].label}（点击打开目录）`}
                        onClick={() => {
                          setShowReviewDrawer(false);
                          setShowToc(true);
                        }}
                      >
                        {toc[activeTocIndex].label}
                      </button>
                    </>
                  )}
              </>
            ) : (
              <>
                <Loader2 size={11} className="topbar__spinner" /> 加载中
              </>
            )}
          </div>
        </div>

        <button
          type="button"
          className={`mobile-topbar__btn mobile-topbar__notes-btn ${showNotesDrawer ? 'is-active' : ''}`}
          title="读书笔记"
          onClick={() => {
            setShowToc(false);
            setShowReviewDrawer(false);
            setShowNotesDrawer((v) => !v);
          }}
        >
          <NotebookPen size={17} />
          {bookNotes.length > 0 && <span className="topbar__notes-dot" />}
        </button>
        <button
          type="button"
          className="mobile-topbar__btn"
          title="搜索"
          onClick={() => setShowSearch(true)}
        >
          <Search size={17} />
        </button>
        {syncRuntime && onOpenSync && (
          <SyncStatusBadge
            runtime={syncRuntime}
            variant="icon"
            className="mobile-topbar__btn"
            onClick={onOpenSync}
          />
        )}
        <button
          type="button"
          className="mobile-topbar__btn"
          title="阅读设置"
          onClick={onOpenSettings}
        >
          <Settings size={17} />
        </button>
      </header>

      {loadError && <div className="book-error-banner">{loadError}</div>}

      <div className="mobile-reader__stage">
        <div
          ref={scrollRef}
          className="mobile-reader__scroll"
          onScroll={handleScroll}
          onClick={handleStageClick}
        >
          <div
            ref={contentHostRef}
            className="mobile-reader__content"
            style={
              {
                '--reader-font-size': `${settings.fontSize}px`,
                '--reader-line-height': `${settings.lineHeight}`,
                '--reader-font-family':
                  settings.fontFamily === 'serif'
                    ? "'Songti SC', 'Noto Serif CJK SC', SimSun, serif"
                    : settings.fontFamily === 'sans'
                      ? "'PingFang SC', 'Heiti SC', 'Noto Sans CJK SC', sans-serif"
                      : "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Segoe UI', sans-serif",
              } as React.CSSProperties
            }
          >
            {docFormat === 'pdf' && pdfSource ? (
              <Suspense fallback={<div className="book-loading-placeholder">正在加载 PDF 渲染引擎…</div>}>
                <PdfBookPane
                  bookId={book.id}
                  source={pdfSource}
                  scale={1}
                  containerWidth={effectivePdfWidth}
                  edgeToEdge={true}
                  twoColumn={useTwoColumnPdf}
                  marginCrop={pdfMarginCrop}
                  onAutoCropDetected={handleAutoCropDetected}
                  anchors={anchors}
                  activeAnchorId={activeAnchorId}
                  selectedCardId={null}
                  isDraggingWireToBook={false}
                  selectionMode="dock"
                  recentCards={recentCards}
                  cropMode={cropMode}
                  onExitCropMode={() => setCropMode(false)}
                  scrollContainerRef={scrollRef}
                  onScroll={handleScroll}
                  onPagesReady={handlePdfPagesReady}
                  onPageRendered={handlePdfPageRendered}
                  onCreatePdfAnnotation={handleCreatePdfAnnotation}
                  onCreatePdfCropCard={(draft) => {
                    void handleCreatePdfCropCard(draft);
                  }}
                  onClickAnchor={(anchor) => {
                    setActiveAnchorId(anchor.id);
                    setSheetAnchorId(anchor.id);
                  }}
                  onPreviewImage={handlePreviewBlob}
                  onOutline={setToc}
                />
              </Suspense>
            ) : (
              <BookPane
                paragraphs={paragraphs}
                anchors={anchors}
                activeAnchorId={activeAnchorId}
                selectedCardId={null}
                isDraggingWireToBook={false}
                selectionMode="dock"
                recentCards={recentCards}
                scrollContainerRef={scrollRef}
                epubImageLoader={epubImageLoader}
                onImageLoaded={handleEpubImageLoaded}
                onCreateImageCard={(paragraphId, blob, alt) => {
                  void handleCreateImageCard(paragraphId, blob, alt);
                }}
                onScroll={handleScroll}
                onCreateAnnotation={handleCreateTextAnnotation}
                onClickAnchor={(anchor) => {
                  setActiveAnchorId(anchor.id);
                  setSheetAnchorId(anchor.id);
                }}
                onPreviewImage={handlePreviewBlob}
              />
            )}
          </div>
        </div>

        <div className="mobile-reader__minimap">
          <AnchorMinimap
            docFormat={docFormat}
            anchors={anchors}
            paragraphs={paragraphs}
            activeAnchorId={activeAnchorId}
            onJumpAnchor={(anchor) => {
              setActiveAnchorId(anchor.id);
              scrollToSelector(`[data-anchor-id="${anchor.id}"]`);
              setSheetAnchorId(anchor.id);
            }}
          />
        </div>
      </div>

      {showTts && (
        <Suspense fallback={null}>
          <TtsPlayerBar
            open={showTts}
            bookId={book.id}
            bookTitle={bookTitle || book.title}
            docFormat={docFormat}
            initialLocator={book.ttsLocator}
            paragraphs={docFormat === 'pdf' ? pdfTtsParagraphs : paragraphs}
            extractingProgress={docFormat === 'pdf' ? pdfTtsExtracting : null}
            isMobileLayout={true}
            getCurrentVisibleParagraphId={() => {
              const scroller = scrollRef.current;
              const host = contentHostRef.current;
              if (!scroller || !host) return null;
              const top = scroller.getBoundingClientRect().top;
              if (docFormat === 'pdf') {
                const pages = host.querySelectorAll<HTMLElement>('[data-pdf-page]');
                for (let i = 0; i < pages.length; i += 1) {
                  if (pages[i].getBoundingClientRect().bottom > top + 12) {
                    const pno = pages[i].dataset.pdfPage;
                    return pno ? `pdf-page-${pno}` : null;
                  }
                }
                return null;
              }
              const nodes = host.querySelectorAll<HTMLElement>('[data-paragraph-id]');
              for (let i = 0; i < nodes.length; i += 1) {
                if (nodes[i].getBoundingClientRect().bottom > top + 12) {
                  return nodes[i].dataset.paragraphId ?? null;
                }
              }
              return null;
            }}
            onClose={() => {
              setShowTts(false);
              setTtsSentence(null);
            }}
            onLocate={() => {
              ttsAutoFollowRef.current = true;
            }}
            onFocusSentence={(sentence) => {
              const { hostEl } = applyTtsSentenceFocus({
                bookRoot: contentHostRef.current,
                scroller: scrollRef.current,
                sentence,
                shouldScroll: true,
                forceScroll: true,
                topReservePx: 68,
                bottomReservePx: 215,
                onBeforeScroll: () => {
                  ttsScrollLockUntilRef.current = Date.now() + 850;
                },
              });
              if (hostEl && docFormat === 'epub') flashElement(hostEl);
            }}
            onActiveSentenceChange={(sentence) => {
              setTtsSentence(sentence);
            }}
          />
        </Suspense>
      )}

      {docReady && (
        <div className="mobile-immersive-status" aria-hidden="true">
          <span className="mobile-immersive-status__chapter">
            {activeTocIndex >= 0 && toc[activeTocIndex]
              ? toc[activeTocIndex].label
              : bookTitle}
          </span>
          <span className="mobile-immersive-status__pct">
            {Math.round((scrubProgress ?? readingProgress) * 100)}%
          </span>
        </div>
      )}

      {docFormat === 'pdf' && showMarginCropPanel && !cropMode && (
        <div
          className={`mobile-pdf-crop-panel ${isLandscape ? 'is-landscape' : ''}`}
          role="region"
          aria-label="PDF 版面与切边"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mobile-pdf-crop-panel__top">
            <div className="mobile-pdf-crop-panel__modes" role="tablist">
              {(
                [
                  { id: 'off', label: '原页' },
                  { id: 'auto', label: '自动切边' },
                  { id: 'manual', label: '手动' },
                ] as { id: PdfMarginCropMode; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={pdfMarginCrop.mode === opt.id}
                  className={`mobile-pdf-crop-panel__mode-btn ${
                    pdfMarginCrop.mode === opt.id ? 'is-active' : ''
                  }`}
                  onClick={() => updatePdfMarginCrop({ mode: opt.id })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {isLandscape && (
              <div className="mobile-pdf-crop-panel__layout-modes" role="tablist">
                {(
                  [
                    { id: 'single', label: '单页' },
                    { id: 'double', label: '双页' },
                  ] as { id: PdfLandscapeLayout; label: string }[]
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={pdfMarginCrop.landscapeLayout === opt.id}
                    className={`mobile-pdf-crop-panel__mode-btn ${
                      pdfMarginCrop.landscapeLayout === opt.id ? 'is-active' : ''
                    }`}
                    onClick={() => updatePdfMarginCrop({ landscapeLayout: opt.id })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="mobile-pdf-crop-panel__close"
              title="关闭版面面板"
              onClick={() => setShowMarginCropPanel(false)}
            >
              <X size={15} />
            </button>
          </div>

          {!useTwoColumnPdf && (
            <div className="mobile-pdf-crop-panel__slider-row">
              <span className="mobile-pdf-crop-panel__label">
                {isLandscape ? '横屏字号' : '页宽字号'}
              </span>
              <button
                type="button"
                className="mobile-pdf-crop-panel__step"
                aria-label="缩小页面"
                onClick={() => {
                  const minR = isLandscape ? 0.45 : 0.75;
                  const next = Math.max(
                    minR,
                    Math.round((activePdfWidthRatio - 0.05) * 100) / 100
                  );
                  updatePdfMarginCrop(
                    isLandscape
                      ? { landscapeWidthRatio: next }
                      : { portraitWidthRatio: next }
                  );
                }}
              >
                <Minus size={14} />
              </button>
              <input
                type="range"
                className="mobile-pdf-crop-panel__range"
                min={isLandscape ? 45 : 75}
                max={100}
                step={1}
                value={Math.round(activePdfWidthRatio * 100)}
                onChange={(e) => {
                  const next = Number(e.target.value) / 100;
                  updatePdfMarginCrop(
                    isLandscape
                      ? { landscapeWidthRatio: next }
                      : { portraitWidthRatio: next }
                  );
                }}
              />
              <button
                type="button"
                className="mobile-pdf-crop-panel__step"
                aria-label="放大页面"
                onClick={() => {
                  const next = Math.min(
                    1,
                    Math.round((activePdfWidthRatio + 0.05) * 100) / 100
                  );
                  updatePdfMarginCrop(
                    isLandscape
                      ? { landscapeWidthRatio: next }
                      : { portraitWidthRatio: next }
                  );
                }}
              >
                <Plus size={14} />
              </button>
              <span className="mobile-pdf-crop-panel__readout">
                {Math.round(activePdfWidthRatio * 100)}%
              </span>
            </div>
          )}

          {pdfMarginCrop.mode === 'manual' ? (
            <div className="mobile-pdf-crop-panel__slider-row">
              <span className="mobile-pdf-crop-panel__label">切边幅度</span>
              <button
                type="button"
                className="mobile-pdf-crop-panel__step"
                aria-label="减少切边"
                onClick={() =>
                  updatePdfMarginCrop({
                    manualPercent: Math.max(
                      0,
                      Math.round((pdfMarginCrop.manualPercent - 0.01) * 100) / 100
                    ),
                  })
                }
              >
                <Minus size={14} />
              </button>
              <input
                type="range"
                className="mobile-pdf-crop-panel__range"
                min={0}
                max={25}
                step={1}
                value={Math.round(pdfMarginCrop.manualPercent * 100)}
                onChange={(e) =>
                  updatePdfMarginCrop({ manualPercent: Number(e.target.value) / 100 })
                }
              />
              <button
                type="button"
                className="mobile-pdf-crop-panel__step"
                aria-label="增加切边"
                onClick={() =>
                  updatePdfMarginCrop({
                    manualPercent: Math.min(
                      0.25,
                      Math.round((pdfMarginCrop.manualPercent + 0.01) * 100) / 100
                    ),
                  })
                }
              >
                <Plus size={14} />
              </button>
              <span className="mobile-pdf-crop-panel__readout">
                {Math.round(pdfMarginCrop.manualPercent * 100)}%
              </span>
            </div>
          ) : (
            <div className="mobile-pdf-crop-panel__hint">
              {useTwoColumnPdf
                ? '横屏双页并排显示，已充分利用宽屏空间'
                : pdfMarginCrop.mode === 'off'
                  ? '显示 PDF 原始完整页边距'
                  : pdfAutoCropInfo.detecting
                    ? '正在检测本书页边距…'
                    : pdfAutoCropInfo.result
                      ? (() => {
                          const totalPct = Math.round(
                            ((pdfAutoCropInfo.result.odd.left +
                              pdfAutoCropInfo.result.odd.right +
                              pdfAutoCropInfo.result.even.left +
                              pdfAutoCropInfo.result.even.right) /
                              2) *
                              100
                          );
                          if (totalPct <= 1) return '本书白边极窄，已按原幅铺满';
                          return pdfAutoCropInfo.result.asymmetric
                            ? `已自动切去约 ${totalPct}% 两侧白边（奇偶页独立对齐）`
                            : `已自动切去约 ${totalPct}% 两侧白边`;
                        })()
                      : '自动裁去 PDF 两侧留白'}
            </div>
          )}
        </div>
      )}

      {docReady && !showTts && !cropMode && !showMarginCropPanel && (
        <div className="mobile-progress-scrubber" aria-label="快速跳转阅读进度">
          <span className="mobile-progress-scrubber__pct">
            {Math.round((scrubProgress ?? readingProgress) * 100)}%
          </span>
          <input
            type="range"
            className="mobile-progress-scrubber__range"
            min={0}
            max={1000}
            value={Math.round((scrubProgress ?? readingProgress) * 1000)}
            onChange={(e) => setScrubProgress(Number(e.target.value) / 1000)}
            onTouchEnd={() => {
              if (scrubProgress === null) return;
              const scroller = scrollRef.current;
              const targetRatio = scrubProgress;
              setScrubProgress(null);
              if (!scroller) return;
              const prevTop = scroller.scrollTop;
              const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
              scroller.scrollTo({ top: Math.round(maxScroll * targetRatio), behavior: 'auto' });
              setReadingProgress(targetRatio);
              showToast(`已跳转至 ${Math.round(targetRatio * 100)}%`, {
                actionLabel: '返回原位',
                onAction: () => {
                  scroller.scrollTo({ top: prevTop, behavior: 'smooth' });
                },
              });
            }}
            onMouseUp={() => {
              if (scrubProgress === null) return;
              const scroller = scrollRef.current;
              const targetRatio = scrubProgress;
              setScrubProgress(null);
              if (!scroller) return;
              const prevTop = scroller.scrollTop;
              const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
              scroller.scrollTo({ top: Math.round(maxScroll * targetRatio), behavior: 'auto' });
              setReadingProgress(targetRatio);
              showToast(`已跳转至 ${Math.round(targetRatio * 100)}%`, {
                actionLabel: '返回原位',
                onAction: () => {
                  scroller.scrollTo({ top: prevTop, behavior: 'smooth' });
                },
              });
            }}
          />
        </div>
      )}

      <nav className="mobile-bottom-bar" aria-label="阅读工具栏">
        <button
          type="button"
          className={`mobile-bottom-bar__item ${showToc ? 'is-active' : ''}`}
          disabled={toc.length === 0}
          onClick={() => {
            setShowReviewDrawer(false);
            setShowToc((v) => !v);
          }}
        >
          <ListTree size={18} />
          <span>目录</span>
        </button>

        <button
          type="button"
          className={`mobile-bottom-bar__item ${showReviewDrawer ? 'is-active' : ''}`}
          onClick={() => {
            setShowToc(false);
            setShowReviewDrawer((v) => !v);
          }}
        >
          <Bookmark size={18} />
          <span>批注 {anchors.length > 0 ? `(${anchors.length})` : ''}</span>
        </button>

        <button
          type="button"
          className="mobile-bottom-bar__item"
          onClick={() => {
            setShowToc(false);
            setShowReviewDrawer(false);
            setShowGallery(true);
          }}
        >
          <Images size={18} />
          <span>闪卡</span>
        </button>

        {docFormat === 'pdf' && (
          <button
            type="button"
            className={`mobile-bottom-bar__item ${
              showMarginCropPanel || pdfMarginCrop.mode !== 'off' ? 'is-active' : ''
            }`}
            onClick={() => {
              setShowToc(false);
              setShowReviewDrawer(false);
              setCropMode(false);
              setShowMarginCropPanel((v) => !v);
            }}
          >
            <Maximize2 size={18} />
            <span>
              {pdfMarginCrop.mode === 'manual'
                ? `切边 ${Math.round(pdfMarginCrop.manualPercent * 100)}%`
                : pdfMarginCrop.mode === 'auto'
                  ? '切边'
                  : '原页'}
            </span>
          </button>
        )}

        {docFormat === 'pdf' && (
          <button
            type="button"
            className={`mobile-bottom-bar__item ${cropMode ? 'is-active' : ''}`}
            onClick={() => {
              setShowToc(false);
              setShowReviewDrawer(false);
              setShowMarginCropPanel(false);
              setCropMode((v) => !v);
            }}
          >
            <Crop size={18} />
            <span>{cropMode ? '框选中' : '框选'}</span>
          </button>
        )}

        <button
          type="button"
          className={`mobile-bottom-bar__item ${showTts ? 'is-active' : ''}`}
          onClick={() => setShowTts((v) => !v)}
        >
          <Headphones size={18} />
          <span>听书</span>
        </button>
      </nav>

      {showToc && (
        <div className="mobile-sheet-backdrop" onClick={() => setShowToc(false)}>
          <aside
            className="toc-panel mobile-drawer-sheet"
            aria-label="目录"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="toc-panel__header">
              <span>目录</span>
              <button
                type="button"
                className="topbar__icon-btn"
                onClick={() => setShowToc(false)}
              >
                <X size={16} />
              </button>
            </div>
            <div ref={tocListRef} className="toc-panel__list">
              {toc.map((entry, index) => (
                <button
                  key={`${entry.target}-${index}`}
                  type="button"
                  data-toc-index={index}
                  className={`toc-panel__item ${index === activeTocIndex ? 'is-active' : ''}`}
                  style={{ paddingLeft: `${12 + entry.depth * 14}px` }}
                  onClick={() => handleTocJump(entry, index)}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          </aside>
        </div>
      )}

      {showReviewDrawer && (
        <div
          className="mobile-sheet-backdrop"
          onClick={() => setShowReviewDrawer(false)}
        >
          <div
            className="mobile-drawer-host"
            onClick={(e) => e.stopPropagation()}
          >
            <Suspense fallback={null}>
              <AnnotationDrawer
                anchors={anchors}
                cards={cards}
                paragraphs={paragraphs}
                onClose={() => setShowReviewDrawer(false)}
                onSelect={handleSearchSelect}
                onCiteToNote={(token) => {
                  setShowReviewDrawer(false);
                  setShowNotesDrawer(true);
                  setPendingNoteRef({ token, nonce: Date.now() });
                }}
              />
            </Suspense>
          </div>
        </div>
      )}

      {showNotesDrawer && (
        <div
          className="mobile-sheet-backdrop"
          onClick={() => setShowNotesDrawer(false)}
        >
          <div
            className="mobile-drawer-host is-notes-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <Suspense fallback={null}>
              <BookNotesDrawer
                open={showNotesDrawer}
                bookId={book.id}
                bookTitle={bookTitle || book.title}
                notes={bookNotes}
                toc={toc}
                activeTocEntry={activeTocIndex >= 0 ? toc[activeTocIndex] ?? null : null}
                paragraphs={paragraphs}
                anchors={anchors}
                cards={cards}
                edges={edges}
                isMobile={true}
                pendingInsertRef={pendingNoteRef}
                onPendingInsertConsumed={() => setPendingNoteRef(null)}
                onUpsertNote={(note) => {
                  setBookNotes((prev) => {
                    const exists = prev.some((n) => n.id === note.id);
                    return exists
                      ? prev.map((n) => (n.id === note.id ? note : n))
                      : [note, ...prev];
                  });
                  void upsertBookNote(note).catch(() => {});
                }}
                onDeleteNote={(noteId) => {
                  setBookNotes((prev) => prev.filter((n) => n.id !== noteId));
                  void deleteBookNote(book.id, noteId).catch(() => {});
                  showToast('已删除笔记');
                }}
                onJumpRef={(ref) => {
                  setShowNotesDrawer(false);
                  if (ref.kind === 'anchor') {
                    setActiveAnchorId(ref.id);
                    scrollToSelector(`[data-anchor-id="${ref.id}"]`);
                    setSheetAnchorId(ref.id);
                  } else if (ref.kind === 'para') {
                    scrollToSelector(`[data-paragraph-id="${ref.id}"]`);
                  } else {
                    const linked = anchors.find((a) => a.targetNodeId === ref.id);
                    if (linked) {
                      setActiveAnchorId(linked.id);
                      scrollToSelector(`[data-anchor-id="${linked.id}"]`);
                      setSheetAnchorId(linked.id);
                    }
                  }
                }}
                onClose={() => setShowNotesDrawer(false)}
              />
            </Suspense>
          </div>
        </div>
      )}

      <MobileNoteSheet
        anchor={sheetAnchor}
        cards={cards}
        edges={edges}
        autoFocusCardId={autoFocusCardId}
        onAutoFocused={() => setAutoFocusCardId(null)}
        onClose={() => setSheetAnchorId(null)}
        onUpdateAnchor={handleUpdateAnchor}
        onDeleteAnchor={handleDeleteAnchor}
        onPromoteAnchor={handlePromoteAnchor}
        onChangeBody={handleChangeBody}
        onAddChildCard={handleAddChildCard}
        onDeleteCard={handleDeleteCard}
        onAddImages={(cardId, files) => void handleAddCardImages(cardId, files)}
        onRemoveImage={handleRemoveCardImage}
        onPreviewImage={(cardId, img) => void handlePreviewCardImage(cardId, img)}
      />

      {showSearch && (
        <Suspense fallback={null}>
          <SearchModal
            open={showSearch}
            currentBookId={book.id}
            currentBookTitle={bookTitle || book.title}
            paragraphs={paragraphs}
            anchors={anchors}
            cards={cards}
            onClose={() => setShowSearch(false)}
            onSelect={handleSearchSelect}
          />
        </Suspense>
      )}

      {showGallery && (
        <Suspense fallback={null}>
          <GalleryModal
            open={showGallery}
            bookTitle={bookTitle || book.title}
            anchors={anchors}
            cards={cards}
            paragraphs={paragraphs}
            onClose={() => setShowGallery(false)}
            onJump={handleSearchSelect}
          />
        </Suspense>
      )}

      {remoteProgressPrompt && (
        <div className="sync-progress-toast is-mobile" role="status" aria-live="polite">
          <span>
            对端已读到 {Math.round(remoteProgressPrompt.progress * 100)}%
          </span>
          <button
            type="button"
            className="sync-progress-toast__jump"
            onClick={() => {
              const parsed = parseLocator(remoteProgressPrompt.locator);
              const scroller = scrollRef.current;
              const host = contentHostRef.current;
              if (scroller && parsed) {
                if (host && parsed.paragraphId) {
                  scrollToSelector(`[data-paragraph-id="${parsed.paragraphId}"]`);
                } else if (host && parsed.pdfPage) {
                  scrollToSelector(`[data-pdf-page="${parsed.pdfPage}"]`);
                } else {
                  scroller.scrollTo({ top: parsed.top, behavior: 'smooth' });
                }
              }
              setReadingProgress(remoteProgressPrompt.progress);
              setRemoteProgressPrompt(null);
            }}
          >
            跳转
          </button>
          <button
            type="button"
            className="sync-progress-toast__close"
            title="忽略"
            onClick={() => setRemoteProgressPrompt(null)}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {toastMessage && (
        <div className="mobile-toast" role="status" aria-live="polite">
          <span>{toastMessage.message}</span>
          {toastMessage.actionLabel && toastMessage.onAction && (
            <button
              type="button"
              className="mobile-toast__action"
              onClick={() => {
                const fn = toastMessage.onAction;
                setToastMessage(null);
                fn?.();
              }}
            >
              {toastMessage.actionLabel}
            </button>
          )}
        </div>
      )}

      {previewImage && (
        <div className="image-lightbox-backdrop" onClick={closePreview}>
          <div
            className="image-lightbox-frame"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="image-lightbox-actions">
              {previewImage.cardId && previewImage.imageId && (
                <button
                  type="button"
                  className="image-lightbox-pill-btn"
                  onClick={() => {
                    const { cardId, imageId, url } = previewImage;
                    if (!cardId || !imageId) return;
                    setPreviewImage(null);
                    setAnnotatingImage({ cardId, imageId, url });
                  }}
                >
                  <Pencil size={13} />
                  <span>涂鸦标注</span>
                </button>
              )}
              {previewImage.epubParagraphId && previewImage.epubBlob && (
                <button
                  type="button"
                  className="image-lightbox-pill-btn"
                  onClick={() => {
                    const { epubParagraphId, epubBlob, alt } = previewImage;
                    if (!epubParagraphId || !epubBlob) return;
                    closePreview();
                    void handleCreateImageCard(epubParagraphId, epubBlob, alt);
                  }}
                >
                  <MessageSquarePlus size={13} />
                  <span>转成批注卡</span>
                </button>
              )}
              <button
                type="button"
                className="image-lightbox-action-btn"
                title="关闭预览"
                onClick={closePreview}
              >
                <X size={15} />
              </button>
            </div>
            <img
              src={previewImage.url}
              alt={previewImage.alt}
              className="image-lightbox-img"
            />
          </div>
        </div>
      )}

      {annotatingImage && (
        <Suspense fallback={null}>
          <ImageAnnotatorModal
            imageUrl={annotatingImage.url}
            defaultShowShortcuts={false}
            onCancel={closeAnnotator}
            onSave={handleSaveAnnotatedImage}
          />
        </Suspense>
      )}
    </div>
  );
}
