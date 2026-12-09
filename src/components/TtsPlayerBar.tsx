import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  ChevronUp,
  Crosshair,
  GripHorizontal,
  Headphones,
  Loader2,
  Moon,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { updateBookTtsLocator } from '../services/db';
import type { BookParagraph, DocFormat } from '../types';
import { useBackHandler } from '../utils/backStack';
import {
  buildSentencesFromParagraphs,
  DEFAULT_EDGE_VOICE,
  EDGE_VOICES,
  parseTtsLocator,
  SentenceTtsController,
  type TtsSentence,
} from '../utils/ttsEngine';

const VOICE_PREVIEW_TEXT = '阅读不是被动接收，而是在字里行间建立属于自己的思考网络。';
const voicePreviewCache = new Map<string, string>();

interface TtsPlayerBarProps {
  open: boolean;
  bookId: string;
  bookTitle?: string;
  docFormat?: DocFormat;
  initialLocator?: string | null;
  paragraphs: BookParagraph[];
  extractingProgress?: { done: number; total: number } | null;
  /** 桌面端非专注模式时传入左侧书栏右边缘 X 坐标，让听书栏自动停靠到右侧画布不挡正文。 */
  anchorLeftPx?: number;
  /** 移动端布局下默认以超薄单行胶囊呈现，点击正文空白处自动收起。 */
  isMobileLayout?: boolean;
  getCurrentVisibleParagraphId?: () => string | null;
  onClose: () => void;
  onActiveParagraphChange?: (paragraphId: string | null) => void;
  onActiveSentenceChange?: (sentence: TtsSentence | null) => void;
  onFocusSentenceParagraph?: (paragraphId: string) => void;
  onFocusSentence?: (sentence: TtsSentence) => void;
  onLocate?: () => void;
}

const SPEED_OPTIONS = [0.85, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5];
const SLEEP_OPTIONS = [
  { label: '关闭定时', minutes: 0 },
  { label: '15 分钟', minutes: 15 },
  { label: '30 分钟', minutes: 30 },
  { label: '45 分钟', minutes: 45 },
  { label: '60 分钟', minutes: 60 },
];
const COLLAPSED_STORAGE_KEY = 'readingbook:tts-bar-collapsed';

type TtsBarMode = 'expanded' | 'compact' | 'edge';

function readInitialBarMode(isMobileLayout: boolean): TtsBarMode {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_STORAGE_KEY);
    if (raw === '2') return 'edge';
    if (isMobileLayout) return 'compact';
    if (raw === '0') return 'expanded';
    return 'compact';
  } catch {
    return 'compact';
  }
}

function formatCountdown(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatSpeedLabel(val: number): string {
  return `${Number.isInteger(val) ? val.toFixed(1) : parseFloat(val.toFixed(2))}x`;
}

export const TtsPlayerBar: React.FC<TtsPlayerBarProps> = ({
  open,
  bookId,
  bookTitle,
  docFormat = 'epub',
  initialLocator,
  paragraphs,
  extractingProgress = null,
  anchorLeftPx,
  isMobileLayout = false,
  getCurrentVisibleParagraphId,
  onClose,
  onActiveParagraphChange,
  onActiveSentenceChange,
  onFocusSentenceParagraph,
  onFocusSentence,
  onLocate,
}) => {
  const sentences = useMemo(
    () => buildSentencesFromParagraphs(paragraphs),
    [paragraphs]
  );

  const parsedInitial = useMemo(
    () => parseTtsLocator(initialLocator),
    [initialLocator]
  );

  const [voice, setVoice] = useState<string>(parsedInitial?.voice ?? DEFAULT_EDGE_VOICE);
  const [speed, setSpeed] = useState<number>(parsedInitial?.speed ?? 1.0);
  const [voicePickerOpen, setVoicePickerOpen] = useState(false);
  const [speedPickerOpen, setSpeedPickerOpen] = useState(false);
  const [sleepPickerOpen, setSleepPickerOpen] = useState(false);
  const [sleepRemainingSec, setSleepRemainingSec] = useState<number>(0);
  const [scrubIndex, setScrubIndex] = useState<number | null>(null);
  const [barMode, setBarMode] = useState<TtsBarMode>(() =>
    readInitialBarMode(isMobileLayout)
  );
  const [dragPos, setDragPos] = useState<{
    left: number;
    top?: number;
    bottom?: number;
  } | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() =>
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1280, height: 800 }
  );
  const viewportWidth = viewportSize.width;
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);

  useEffect(() => {
    if (isMobileLayout || typeof window === 'undefined') return;
    const onResize = () =>
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isMobileLayout]);
  const [previewLoadingVoiceId, setPreviewLoadingVoiceId] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  const stopVoicePreview = useCallback(() => {
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current.src = '';
      previewAudioRef.current = null;
    }
    setPreviewingVoiceId(null);
    setPreviewLoadingVoiceId(null);
  }, []);

  useEffect(() => {
    if (!voicePickerOpen) stopVoicePreview();
  }, [voicePickerOpen, stopVoicePreview]);

  useEffect(() => () => stopVoicePreview(), [stopVoicePreview]);

  const handlePreviewVoice = useCallback(
    async (voiceId: string, e: React.MouseEvent) => {
      e.stopPropagation();
      if (previewingVoiceId === voiceId) {
        stopVoicePreview();
        return;
      }
      stopVoicePreview();
      setPreviewLoadingVoiceId(voiceId);
      try {
        let url = voicePreviewCache.get(voiceId);
        if (!url) {
          const mp3Buffer = await invoke<ArrayBuffer>('tts_synthesize', {
            text: VOICE_PREVIEW_TEXT,
            voice: voiceId,
          });
          const blob = new Blob([mp3Buffer], { type: 'audio/mpeg' });
          url = URL.createObjectURL(blob);
          voicePreviewCache.set(voiceId, url);
        }
        const audio = new Audio(url);
        previewAudioRef.current = audio;
        audio.onended = () => {
          setPreviewingVoiceId(null);
        };
        audio.onerror = () => {
          setPreviewingVoiceId(null);
        };
        setPreviewLoadingVoiceId(null);
        setPreviewingVoiceId(voiceId);
        await audio.play();
      } catch {
        setPreviewLoadingVoiceId(null);
        setPreviewingVoiceId(null);
      }
    },
    [previewingVoiceId, stopVoicePreview]
  );

  const handleBarDragMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (isMobileLayout) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, input, select')) return;
      const barEl = barRef.current;
      if (!barEl) return;
      e.preventDefault();
      const rect = barEl.getBoundingClientRect();
      const startMouseX = e.clientX;
      const startMouseY = e.clientY;
      const origLeft = rect.left;
      const origTop = rect.top;
      const width = rect.width;
      const height = rect.height;
      let moved = false;

      const onMove = (moveEvt: MouseEvent) => {
        const dx = moveEvt.clientX - startMouseX;
        const dy = moveEvt.clientY - startMouseY;
        if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
        moved = true;
        const clampedLeft = Math.max(
          12,
          Math.min(window.innerWidth - width - 12, origLeft + dx)
        );
        const clampedTop = Math.max(
          54,
          Math.min(window.innerHeight - height - 12, origTop + dy)
        );
        // 拖在下半屏时按 bottom 锚定，展开时自然向上生长；上半屏按 top 锚定，向下生长
        const centerY = clampedTop + height / 2;
        if (centerY > window.innerHeight / 2) {
          const bottomDist = Math.max(12, window.innerHeight - (clampedTop + height));
          setDragPos({ left: Math.round(clampedLeft), bottom: Math.round(bottomDist) });
        } else {
          setDragPos({ left: Math.round(clampedLeft), top: Math.round(clampedTop) });
        }
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [isMobileLayout]
  );

  // 移动端展开态点击正文阅读区自动收起回单行胶囊，绝不赖在正文上挡字
  useEffect(() => {
    if (!open || !isMobileLayout || barMode !== 'expanded' || voicePickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('.tts-bar, .voice-sheet-backdrop')) return;
      if (target.closest('.mobile-reader__scroll')) {
        setBarMode('compact');
        setSpeedPickerOpen(false);
        setSleepPickerOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, isMobileLayout, barMode, voicePickerOpen]);

  const handleSetBarMode = useCallback((next: TtsBarMode) => {
    setBarMode(next);
    setSpeedPickerOpen(false);
    setSleepPickerOpen(false);
    try {
      const val = next === 'expanded' ? '0' : next === 'compact' ? '1' : '2';
      window.localStorage.setItem(COLLAPSED_STORAGE_KEY, val);
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleCycleBarMode = useCallback(() => {
    const next: TtsBarMode =
      barMode === 'expanded' ? 'compact' : barMode === 'compact' ? 'edge' : 'expanded';
    handleSetBarMode(next);
  }, [barMode, handleSetBarMode]);

  useBackHandler(open && voicePickerOpen, () => setVoicePickerOpen(false));
  useBackHandler(open && speedPickerOpen, () => setSpeedPickerOpen(false));
  useBackHandler(open && sleepPickerOpen, () => setSleepPickerOpen(false));

  const [playState, setPlayState] = useState<{
    playing: boolean;
    loading: boolean;
    index: number;
    total: number;
    sentence: TtsSentence | null;
    audioProgress: number;
    error: string | null;
  }>({
    playing: false,
    loading: false,
    index: 0,
    total: sentences.length,
    sentence: sentences[0] ?? null,
    audioProgress: 0,
    error: null,
  });

  const controllerRef = useRef<SentenceTtsController | null>(null);
  const onActiveParaRef = useRef(onActiveParagraphChange);
  onActiveParaRef.current = onActiveParagraphChange;
  const onActiveSentenceRef = useRef(onActiveSentenceChange);
  onActiveSentenceRef.current = onActiveSentenceChange;
  const lastSentenceKeyRef = useRef<string | null>(null);
  const getVisibleParaRef = useRef(getCurrentVisibleParagraphId);
  getVisibleParaRef.current = getCurrentVisibleParagraphId;
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const playStateRef = useRef(playState);
  playStateRef.current = playState;

  const findStartIndexForParagraph = useCallback(
    (pid: string | null): number => {
      if (!pid) return -1;
      const exactIdx = sentences.findIndex((s) => s.paragraphId === pid);
      if (exactIdx >= 0) return exactIdx;
      const paraOrder = new Map(paragraphs.map((p, i) => [p.id, i]));
      const targetOrder = paraOrder.get(pid);
      if (targetOrder === undefined) return -1;
      return sentences.findIndex((s) => (paraOrder.get(s.paragraphId) ?? -1) >= targetOrder);
    },
    [paragraphs, sentences]
  );

  // 初始化 TTS 控制器
  useEffect(() => {
    if (!open) {
      setVoicePickerOpen(false);
      setSpeedPickerOpen(false);
      setSleepPickerOpen(false);
      setSleepRemainingSec(0);
      controllerRef.current?.dispose();
      controllerRef.current = null;
      lastSentenceKeyRef.current = null;
      onActiveParaRef.current?.(null);
      onActiveSentenceRef.current?.(null);
      return;
    }

    if (sentences.length === 0) {
      setPlayState({
        playing: false,
        loading: false,
        index: 0,
        total: 0,
        sentence: null,
        audioProgress: 0,
        error: null,
      });
      lastSentenceKeyRef.current = null;
      onActiveSentenceRef.current?.(null);
      return;
    }

    const ctrl = new SentenceTtsController(
      bookId,
      (next) => {
        setPlayState(next);
        const nextKey = next.sentence
          ? `${next.sentence.paragraphId}#${next.sentence.sentenceInParagraph}`
          : null;
        if (nextKey !== lastSentenceKeyRef.current) {
          lastSentenceKeyRef.current = nextKey;
          onActiveParaRef.current?.(next.sentence ? next.sentence.paragraphId : null);
          onActiveSentenceRef.current?.(next.sentence ?? null);
          if (next.sentence) {
            const locator = JSON.stringify({
              paragraphId: next.sentence.paragraphId,
              sentenceInParagraph: next.sentence.sentenceInParagraph,
              voice: voiceRef.current,
              speed: speedRef.current,
            });
            void updateBookTtsLocator(bookId, locator).catch(() => {});
          }
        }
      },
      bookTitle
    );

    // 优先对齐当前视口内正在阅读的段落/PDF页，其次恢复上次听书断点
    let startIdx = 0;
    const visiblePid = getVisibleParaRef.current?.() ?? null;
    const fromVisible = findStartIndexForParagraph(visiblePid);
    if (fromVisible >= 0) {
      startIdx = fromVisible;
    } else if (parsedInitial) {
      const found = sentences.findIndex(
        (s) =>
          s.paragraphId === parsedInitial.paragraphId &&
          s.sentenceInParagraph >= parsedInitial.sentenceInParagraph
      );
      if (found >= 0) startIdx = found;
    }

    ctrl.setVoice(voiceRef.current);
    ctrl.setSpeed(speedRef.current);
    ctrl.setSentences(sentences, startIdx);
    controllerRef.current = ctrl;

    return () => {
      ctrl.dispose();
      controllerRef.current = null;
      lastSentenceKeyRef.current = null;
      onActiveParaRef.current?.(null);
      onActiveSentenceRef.current?.(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, bookId, sentences]);

  // 睡眠定时倒计时
  useEffect(() => {
    if (!open || sleepRemainingSec <= 0) return;
    const timer = window.setInterval(() => {
      setSleepRemainingSec((prev) => {
        if (prev <= 1) {
          controllerRef.current?.pause();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open, sleepRemainingSec > 0]);

  const handleClose = useCallback(() => {
    setVoicePickerOpen(false);
    setSpeedPickerOpen(false);
    setSleepPickerOpen(false);
    setSleepRemainingSec(0);
    controllerRef.current?.dispose();
    controllerRef.current = null;
    lastSentenceKeyRef.current = null;
    onActiveParaRef.current?.(null);
    onActiveSentenceRef.current?.(null);
    onClose();
  }, [onClose]);

  const handleTogglePlay = useCallback(() => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    if (playStateRef.current.playing) {
      ctrl.pause();
    } else {
      void ctrl.play();
    }
  }, []);

  const handleSetSpeed = useCallback((nextSpeed: number) => {
    setSpeed(nextSpeed);
    speedRef.current = nextSpeed;
    controllerRef.current?.setSpeed(nextSpeed);
    setSpeedPickerOpen(false);
  }, []);

  const handleStepSpeed = useCallback(
    (delta: -1 | 1) => {
      const curIdx = SPEED_OPTIONS.indexOf(speedRef.current);
      const base = curIdx >= 0 ? curIdx : 1;
      const nextIdx = Math.max(0, Math.min(SPEED_OPTIONS.length - 1, base + delta));
      handleSetSpeed(SPEED_OPTIONS[nextIdx]);
    },
    [handleSetSpeed]
  );

  const handleLocateCurrent = useCallback(() => {
    onLocate?.();
    const idx = findStartIndexForParagraph(getVisibleParaRef.current?.() ?? null);
    if (idx >= 0) {
      void controllerRef.current?.play(idx);
    }
  }, [findStartIndexForParagraph, onLocate]);

  // 桌面端听书全局快捷键：Space 播放/暂停、←/→ 切句、[/] 调速、L 定位当前、M 收起/展开
  useEffect(() => {
    if (!open || sentences.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.isComposing) return;

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      // 有全屏模态框打开时不抢占键盘事件
      if (
        document.querySelector(
          '.search-modal-backdrop, .gallery-backdrop, .image-lightbox-backdrop, .img-annotator-backdrop, .settings-backdrop'
        )
      ) {
        return;
      }

      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        handleTogglePlay();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onLocate?.();
        void controllerRef.current?.prev();
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        onLocate?.();
        void controllerRef.current?.next();
        return;
      }
      if (e.key === '[') {
        e.preventDefault();
        handleStepSpeed(-1);
        return;
      }
      if (e.key === ']') {
        e.preventDefault();
        handleStepSpeed(1);
        return;
      }
      if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        handleLocateCurrent();
        return;
      }
      if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        handleCycleBarMode();
        return;
      }
      if (e.key === 'Escape') {
        if (voicePickerOpen) {
          setVoicePickerOpen(false);
        } else if (speedPickerOpen) {
          setSpeedPickerOpen(false);
        } else if (sleepPickerOpen) {
          setSleepPickerOpen(false);
        } else if (barMode === 'expanded') {
          handleSetBarMode('compact');
        } else if (barMode === 'compact') {
          handleSetBarMode('edge');
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    open,
    sentences.length,
    barMode,
    voicePickerOpen,
    speedPickerOpen,
    sleepPickerOpen,
    handleTogglePlay,
    handleStepSpeed,
    handleLocateCurrent,
    handleSetBarMode,
    handleCycleBarMode,
    onLocate,
  ]);

  // 点击弹窗外关闭倍速/定时小浮层
  useEffect(() => {
    if (!speedPickerOpen && !sleepPickerOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.tts-popover-anchor')) return;
      setSpeedPickerOpen(false);
      setSleepPickerOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, [speedPickerOpen, sleepPickerOpen]);

  // 切换展开/收起态或窗口尺寸变化后，同步校正自定义拖拽位置，保证四边绝不越出视口
  useLayoutEffect(() => {
    const isExtractingNow = Boolean(
      extractingProgress && extractingProgress.done < extractingProgress.total
    );
    const isEdgeNow = sentences.length > 0 && !isExtractingNow && barMode === 'edge';
    if (!open || isMobileLayout || isEdgeNow || !dragPos) return;
    const barEl = barRef.current;
    if (!barEl) return;
    const rect = barEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const padX = 12;
    const padTop = 54;
    const padBottom = 12;

    let nextLeft = dragPos.left;
    if (rect.right > vw - padX) {
      nextLeft = Math.max(padX, Math.round(vw - rect.width - padX));
    } else if (rect.left < padX) {
      nextLeft = padX;
    }

    let nextTop = dragPos.top;
    let nextBottom = dragPos.bottom;

    if (typeof nextBottom === 'number') {
      if (rect.top < padTop) {
        nextBottom = Math.max(padBottom, Math.round(vh - padTop - rect.height));
      } else if (rect.bottom > vh - padBottom) {
        nextBottom = padBottom;
      }
    } else if (typeof nextTop === 'number') {
      if (rect.bottom > vh - padBottom) {
        nextTop = Math.max(padTop, Math.round(vh - rect.height - padBottom));
      } else if (rect.top < padTop) {
        nextTop = padTop;
      }
    }

    if (
      nextLeft !== dragPos.left ||
      nextTop !== dragPos.top ||
      nextBottom !== dragPos.bottom
    ) {
      setDragPos(
        typeof nextBottom === 'number'
          ? { left: nextLeft, bottom: nextBottom }
          : { left: nextLeft, top: nextTop }
      );
    }
  }, [open, isMobileLayout, barMode, sentences.length, extractingProgress, dragPos, viewportSize]);

  if (!open) return null;

  const displayIndex = scrubIndex ?? playState.index;
  const displaySentence =
    scrubIndex !== null ? sentences[scrubIndex] ?? playState.sentence : playState.sentence;

  const progressPct =
    playState.total > 0
      ? Math.round(((displayIndex + 1) / playState.total) * 100)
      : 0;

  const currentVoice =
    EDGE_VOICES.find((v) => v.id === voice) ?? EDGE_VOICES[0];
  const femaleVoices = EDGE_VOICES.filter((v) => v.gender === 'female');
  const maleVoices = EDGE_VOICES.filter((v) => v.gender === 'male');

  const handleSelectVoice = (nextVoice: string) => {
    setVoice(nextVoice);
    voiceRef.current = nextVoice;
    controllerRef.current?.setVoice(nextVoice);
    setVoicePickerOpen(false);
  };

  const formattedSpeed = formatSpeedLabel(speed);
  const isExtracting = Boolean(extractingProgress && extractingProgress.done < extractingProgress.total);
  const effectiveMode: TtsBarMode =
    sentences.length > 0 && !isExtracting ? barMode : 'expanded';
  const isCompact = effectiveMode === 'compact';
  const isEdge = effectiveMode === 'edge';

  const statusBadgeText = playState.loading
    ? '合成中'
    : playState.playing
      ? '朗读中'
      : '已暂停';

  // 桌面端智能停靠：优先在右侧画布底部与右下角 Dock 并排；空间不足时自动上移至 Dock 正上方并右对齐，绝不挡正文也不压住 Dock
  const barPositionStyle: React.CSSProperties | undefined = (() => {
    if (isMobileLayout || isEdge) return undefined;
    if (dragPos) {
      if (typeof dragPos.bottom === 'number') {
        return {
          left: `${dragPos.left}px`,
          right: 'auto',
          top: 'auto',
          bottom: `${dragPos.bottom}px`,
        };
      }
      return {
        left: `${dragPos.left}px`,
        right: 'auto',
        top: `${dragPos.top ?? 54}px`,
        bottom: 'auto',
      };
    }
    if (typeof anchorLeftPx === 'number') {
      const estWidth = isCompact ? 420 : 440;
      const dockReserve = 340;
      const rightCanvasAvail = viewportWidth - anchorLeftPx - 18;
      if (rightCanvasAvail >= estWidth + dockReserve) {
        return { left: `${Math.max(16, anchorLeftPx)}px`, right: 'auto', bottom: '18px' };
      }
      const maxBarWidth = rightCanvasAvail >= 320 ? rightCanvasAvail : undefined;
      return {
        left: 'auto',
        right: '18px',
        bottom: '68px',
        ...(maxBarWidth ? { maxWidth: `${Math.min(estWidth + 40, maxBarWidth)}px` } : {}),
      };
    }
    return undefined;
  })();

  return (
    <>
      {isEdge ? (
        <div
          ref={barRef}
          className={`tts-bar tts-bar--edge ${playState.playing ? 'is-playing' : ''}`}
          role="region"
          aria-label="听书最简播放键"
          onContextMenu={(e) => {
            e.preventDefault();
            handleSetBarMode('compact');
          }}
        >
          <button
            type="button"
            className="tts-bar__edge-play-btn"
            title={
              playState.playing
                ? '暂停朗读 (Space · 右键或 M 展开)'
                : '开始朗读 (Space · 右键或 M 展开)'
            }
            aria-label={playState.playing ? '暂停朗读' : '开始朗读'}
            onClick={handleTogglePlay}
          >
            {playState.loading ? (
              <Loader2 size={16} className="topbar__spinner" />
            ) : playState.playing ? (
              <Pause size={16} />
            ) : (
              <Play size={16} style={{ marginLeft: '2px' }} />
            )}
          </button>
          <button
            type="button"
            className="tts-bar__edge-expand"
            title="展开听书胶囊 (M)"
            aria-label="展开听书胶囊"
            onClick={() => handleSetBarMode('compact')}
          >
            <ChevronRight size={13} />
          </button>
        </div>
      ) : isCompact ? (
        <div
          ref={barRef}
          className={`tts-bar tts-bar--collapsed ${playState.playing ? 'is-playing' : ''}`}
          style={barPositionStyle}
          role="region"
          aria-label="在线听书灵动胶囊"
          onMouseDown={handleBarDragMouseDown}
          onDoubleClick={() => setDragPos(null)}
        >
          <div className="tts-bar__mini-progress" aria-hidden="true">
            <div
              className="tts-bar__mini-progress-fill"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="tts-bar__mini-row">
            {!isMobileLayout && (
              <span
                className="tts-bar__drag-grip"
                title="按住拖动听书胶囊到任意位置（双击复位）"
              >
                <GripHorizontal size={13} />
              </span>
            )}
            <button
              type="button"
              className="tts-bar__mini-play-btn"
              title={playState.playing ? '暂停 (Space)' : '继续朗读 (Space)'}
              aria-label={playState.playing ? '暂停' : '开始朗读'}
              onClick={handleTogglePlay}
            >
              {playState.loading ? (
                <Loader2 size={15} className="topbar__spinner" />
              ) : playState.playing ? (
                <Pause size={15} />
              ) : (
                <Play size={15} style={{ marginLeft: '1.5px' }} />
              )}
            </button>

            <button
              type="button"
              className="tts-bar__mini-caption"
              title="点击展开听书面板"
              onClick={() => handleSetBarMode('expanded')}
            >
              <span
                className={`tts-wave ${playState.playing && !playState.loading ? 'is-active' : ''}`}
                aria-hidden="true"
              >
                <i />
                <i />
                <i />
              </span>
              <span className="tts-bar__mini-text">
                {displaySentence?.text ?? '准备就绪'}
              </span>
            </button>

            <button
              type="button"
              className="tts-bar__mini-btn"
              title="上一句 (←)"
              aria-label="上一句"
              disabled={playState.index <= 0}
              onClick={() => {
                onLocate?.();
                void controllerRef.current?.prev();
              }}
            >
              <SkipBack size={14} />
            </button>

            <button
              type="button"
              className="tts-bar__mini-btn"
              title="下一句 (→)"
              aria-label="下一句"
              disabled={playState.index + 1 >= playState.total}
              onClick={() => {
                onLocate?.();
                void controllerRef.current?.next();
              }}
            >
              <SkipForward size={14} />
            </button>

            {getCurrentVisibleParagraphId && (
              <button
                type="button"
                className="tts-bar__mini-btn"
                title="从当前阅读位置开始朗读 (L)"
                aria-label="从当前位置朗读"
                onClick={handleLocateCurrent}
              >
                <Crosshair size={13} />
              </button>
            )}

            <div className="tts-popover-anchor">
              <button
                type="button"
                className="tts-bar__mini-speed-btn"
                title="选择朗读倍速 ([ / ])"
                onClick={() => {
                  setSleepPickerOpen(false);
                  setSpeedPickerOpen((v) => !v);
                }}
              >
                {formattedSpeed}
              </button>
              {speedPickerOpen && (
                <div className="tts-mini-popover tts-mini-popover--speed" role="menu">
                  {SPEED_OPTIONS.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      className={`tts-mini-popover__item ${
                        Math.abs(speed - opt) < 0.01 ? 'is-active' : ''
                      }`}
                      onClick={() => handleSetSpeed(opt)}
                    >
                      {formatSpeedLabel(opt)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <span className="tts-bar__mini-sep" aria-hidden="true" />

            <button
              type="button"
              className="tts-bar__mini-btn"
              title="折叠到最左边，只留播放键 (M)"
              aria-label="折叠到最左边"
              onClick={() => handleSetBarMode('edge')}
            >
              <ChevronsLeft size={15} />
            </button>

            <button
              type="button"
              className={`tts-bar__mini-btn tts-bar__expand-btn ${playState.error ? 'has-error' : ''}`}
              title={
                playState.error
                  ? `展开面板（错误：${playState.error}）`
                  : `展开听书面板 (${progressPct}%)`
              }
              aria-label="展开听书面板"
              onClick={() => handleSetBarMode('expanded')}
            >
              <ChevronUp size={15} />
            </button>

            <button
              type="button"
              className="tts-bar__mini-btn"
              title="关闭听书"
              aria-label="关闭听书"
              onClick={handleClose}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      ) : (
        <div
          ref={barRef}
          className={`tts-bar tts-bar--expanded ${playState.playing ? 'is-playing' : ''}`}
          style={barPositionStyle}
          role="region"
          aria-label="在线听书控制台"
        >
          <div
            className={`tts-bar__top ${!isMobileLayout ? 'is-draggable' : ''}`}
            title={!isMobileLayout ? '按住可拖动到任意位置，双击复位' : undefined}
            onMouseDown={handleBarDragMouseDown}
            onDoubleClick={() => setDragPos(null)}
          >
            <div className="tts-bar__title">
              <span
                className={`tts-wave ${playState.playing && !playState.loading ? 'is-active' : ''}`}
                aria-hidden="true"
              >
                <i />
                <i />
                <i />
              </span>
              <span className="tts-bar__status-pill">{statusBadgeText}</span>
              {playState.total > 0 && (
                <span className="tts-bar__counter">
                  {displayIndex + 1}/{playState.total} · {progressPct}%
                </span>
              )}
              {sleepRemainingSec > 0 && (
                <span className="tts-bar__sleep-badge" title="睡眠定时剩余时间">
                  <Moon size={10} />
                  {formatCountdown(sleepRemainingSec)}
                </span>
              )}
            </div>

            <div className="tts-bar__top-actions">
              {sentences.length > 0 && (
                <div className="tts-popover-anchor">
                  <button
                    type="button"
                    className={`topbar__icon-btn ${sleepRemainingSec > 0 ? 'is-active' : ''}`}
                    title="睡眠定时自动暂停"
                    aria-label="睡眠定时"
                    onClick={() => {
                      setSpeedPickerOpen(false);
                      setSleepPickerOpen((v) => !v);
                    }}
                  >
                    <Moon size={14} />
                  </button>
                  {sleepPickerOpen && (
                    <div className="tts-mini-popover" role="menu">
                      {SLEEP_OPTIONS.map((opt) => (
                        <button
                          key={opt.minutes}
                          type="button"
                          className={`tts-mini-popover__item ${
                            (opt.minutes === 0 && sleepRemainingSec === 0) ||
                            (opt.minutes > 0 &&
                              Math.ceil(sleepRemainingSec / 60) === opt.minutes)
                              ? 'is-active'
                              : ''
                          }`}
                          onClick={() => {
                            setSleepRemainingSec(opt.minutes * 60);
                            setSleepPickerOpen(false);
                          }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {sentences.length > 0 && (
                <button
                  type="button"
                  className="topbar__icon-btn"
                  title="收起为灵动胶囊 (M)"
                  aria-label="收起为灵动胶囊"
                  onClick={() => handleSetBarMode('compact')}
                >
                  <ChevronDown size={15} />
                </button>
              )}

              <button
                type="button"
                className="topbar__icon-btn"
                title="关闭听书"
                aria-label="关闭听书"
                onClick={handleClose}
              >
                <X size={14} />
              </button>
            </div>
          </div>

          {isExtracting ? (
            <div className="tts-bar__extracting">
              <Loader2 size={15} className="topbar__spinner" />
              <div className="tts-bar__extracting-info">
                <span>
                  正在提取 PDF 文字层（{extractingProgress?.done ?? 0}/
                  {extractingProgress?.total ?? 0} 页）…
                </span>
                <div className="tts-bar__extracting-track">
                  <div
                    className="tts-bar__extracting-fill"
                    style={{
                      width: `${Math.round(
                        ((extractingProgress?.done ?? 0) /
                          Math.max(1, extractingProgress?.total ?? 1)) *
                          100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            </div>
          ) : sentences.length === 0 ? (
            <div className="tts-bar__empty">
              {docFormat === 'pdf'
                ? '当前 PDF 未检测到可提取的文字层（可能为纯扫描图片 PDF），暂无法朗读。'
                : '当前文档无可朗读正文。'}
            </div>
          ) : (
            <>
              <button
                type="button"
                className="tts-bar__sentence"
                title="点击定位并高亮该句所在原文"
                onClick={() => {
                  if (displaySentence) {
                    onLocate?.();
                    onFocusSentence?.(displaySentence);
                    onFocusSentenceParagraph?.(displaySentence.paragraphId);
                  }
                }}
              >
                <span className="tts-bar__sentence-text">
                  {displaySentence?.text ?? '准备就绪'}
                </span>
                <span className="tts-bar__sentence-progress" aria-hidden="true">
                  <span
                    className="tts-bar__sentence-progress-fill"
                    style={{
                      width: `${Math.round((scrubIndex !== null ? 0 : playState.audioProgress) * 100)}%`,
                    }}
                  />
                </span>
              </button>

              {playState.error && <div className="tts-bar__error">{playState.error}</div>}

              {playState.total > 1 && (
                <div className="tts-bar__scrubber">
                  <input
                    type="range"
                    className="tts-bar__range"
                    min={0}
                    max={playState.total - 1}
                    value={displayIndex}
                    aria-label="听书全书进度"
                    onChange={(e) => setScrubIndex(Number(e.target.value))}
                    onMouseUp={() => {
                      if (scrubIndex !== null) {
                        const target = scrubIndex;
                        setScrubIndex(null);
                        onLocate?.();
                        void controllerRef.current?.jumpTo(target, true);
                      }
                    }}
                    onTouchEnd={() => {
                      if (scrubIndex !== null) {
                        const target = scrubIndex;
                        setScrubIndex(null);
                        onLocate?.();
                        void controllerRef.current?.jumpTo(target, true);
                      }
                    }}
                    onKeyUp={() => {
                      if (scrubIndex !== null) {
                        const target = scrubIndex;
                        setScrubIndex(null);
                        onLocate?.();
                        void controllerRef.current?.jumpTo(target, true);
                      }
                    }}
                  />
                </div>
              )}

              <div className="tts-bar__controls">
                <div className="tts-bar__transport-row">
                  {getCurrentVisibleParagraphId ? (
                    <button
                      type="button"
                      className="tts-bar__locate-btn"
                      title="从当前阅读位置开始朗读 (L)"
                      onClick={handleLocateCurrent}
                    >
                      <Crosshair size={13} />
                      <span>当前位置</span>
                    </button>
                  ) : (
                    <span />
                  )}

                  <div className="tts-bar__transport">
                    <button
                      type="button"
                      className="tts-bar__icon-btn"
                      title="上一句 (←)"
                      disabled={playState.index <= 0}
                      onClick={() => {
                        onLocate?.();
                        void controllerRef.current?.prev();
                      }}
                    >
                      <SkipBack size={15} />
                    </button>

                    <button
                      type="button"
                      className="tts-bar__play-btn"
                      title={playState.playing ? '暂停 (Space)' : '继续朗读 (Space)'}
                      onClick={handleTogglePlay}
                    >
                      {playState.loading ? (
                        <Loader2 size={17} className="topbar__spinner" />
                      ) : playState.playing ? (
                        <Pause size={17} />
                      ) : (
                        <Play size={17} style={{ marginLeft: '2px' }} />
                      )}
                    </button>

                    <button
                      type="button"
                      className="tts-bar__icon-btn"
                      title="下一句 (→)"
                      disabled={playState.index + 1 >= playState.total}
                      onClick={() => {
                        onLocate?.();
                        void controllerRef.current?.next();
                      }}
                    >
                      <SkipForward size={15} />
                    </button>
                  </div>

                  <div className="tts-popover-anchor">
                    <button
                      type="button"
                      className="tts-bar__speed-btn"
                      title="选择朗读倍速 ([ / ])"
                      onClick={() => {
                        setSleepPickerOpen(false);
                        setSpeedPickerOpen((v) => !v);
                      }}
                    >
                      {formattedSpeed}
                    </button>
                    {speedPickerOpen && (
                      <div className="tts-mini-popover tts-mini-popover--speed" role="menu">
                        {SPEED_OPTIONS.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            className={`tts-mini-popover__item ${
                              Math.abs(speed - opt) < 0.01 ? 'is-active' : ''
                            }`}
                            onClick={() => handleSetSpeed(opt)}
                          >
                            {formatSpeedLabel(opt)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="tts-bar__options">
                  <button
                    type="button"
                    className="tts-bar__voice-trigger"
                    onClick={() => setVoicePickerOpen(true)}
                    aria-haspopup="dialog"
                    aria-expanded={voicePickerOpen}
                  >
                    <Volume2 size={13} className="tts-bar__voice-icon" />
                    <span className="tts-bar__voice-badge">
                      {currentVoice.gender === 'female' ? '女' : '男'}
                    </span>
                    <span className="tts-bar__voice-name">{currentVoice.name}</span>
                    <span className="tts-bar__voice-desc">{currentVoice.desc}</span>
                    <ChevronDown size={13} className="tts-bar__voice-caret" />
                  </button>
                </div>

                <div className="tts-bar__shortcut-hint" aria-hidden="true">
                  <span>Space 播放/暂停</span>
                  <span>← / → 切句</span>
                  <span>[ / ] 倍速</span>
                  <span>L 当前位置</span>
                  <span>M 三态折叠</span>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {voicePickerOpen && (
        <div
          className="voice-sheet-backdrop"
          onClick={() => setVoicePickerOpen(false)}
        >
          <div
            className="voice-sheet"
            role="dialog"
            aria-label="选择朗读音色"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="voice-sheet__handle" aria-hidden="true" />
            <div className="voice-sheet__header">
              <div className="voice-sheet__title">
                <Headphones size={15} />
                <span>选择朗读人声</span>
              </div>
              <button
                type="button"
                className="topbar__icon-btn"
                title="关闭"
                onClick={() => setVoicePickerOpen(false)}
              >
                <X size={15} />
              </button>
            </div>

            <div className="voice-sheet__body">
              <div className="voice-sheet__group">
                <div className="voice-sheet__group-label">女声精选</div>
                <div className="voice-sheet__list">
                  {femaleVoices.map((v) => {
                    const active = v.id === voice;
                    const isPreviewing = previewingVoiceId === v.id;
                    const isPreviewLoading = previewLoadingVoiceId === v.id;
                    return (
                      <div
                        key={v.id}
                        role="button"
                        tabIndex={0}
                        className={`voice-card ${active ? 'is-active' : ''}`}
                        onClick={() => handleSelectVoice(v.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectVoice(v.id);
                          }
                        }}
                      >
                        <span className="voice-card__avatar is-female">女</span>
                        <div className="voice-card__meta">
                          <div className="voice-card__name">
                            {v.name}
                            {v.lang === 'en' && (
                              <span className="voice-card__tag">双语</span>
                            )}
                          </div>
                          <div className="voice-card__desc">{v.desc}</div>
                        </div>
                        <button
                          type="button"
                          className={`voice-card__preview ${isPreviewing ? 'is-playing' : ''}`}
                          title={isPreviewing ? '停止试听' : '试听人声'}
                          onClick={(e) => void handlePreviewVoice(v.id, e)}
                        >
                          {isPreviewLoading ? (
                            <Loader2 size={12} className="topbar__spinner" />
                          ) : isPreviewing ? (
                            <Square size={10} />
                          ) : (
                            <Play size={11} style={{ marginLeft: '1px' }} />
                          )}
                          <span>{isPreviewing ? '停止' : '试听'}</span>
                        </button>
                        {active && (
                          <span className="voice-card__check">
                            <Check size={14} />
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="voice-sheet__group">
                <div className="voice-sheet__group-label">男声精选</div>
                <div className="voice-sheet__list">
                  {maleVoices.map((v) => {
                    const active = v.id === voice;
                    const isPreviewing = previewingVoiceId === v.id;
                    const isPreviewLoading = previewLoadingVoiceId === v.id;
                    return (
                      <div
                        key={v.id}
                        role="button"
                        tabIndex={0}
                        className={`voice-card ${active ? 'is-active' : ''}`}
                        onClick={() => handleSelectVoice(v.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectVoice(v.id);
                          }
                        }}
                      >
                        <span className="voice-card__avatar is-male">男</span>
                        <div className="voice-card__meta">
                          <div className="voice-card__name">
                            {v.name}
                            {v.lang === 'en' && (
                              <span className="voice-card__tag">双语</span>
                            )}
                          </div>
                          <div className="voice-card__desc">{v.desc}</div>
                        </div>
                        <button
                          type="button"
                          className={`voice-card__preview ${isPreviewing ? 'is-playing' : ''}`}
                          title={isPreviewing ? '停止试听' : '试听人声'}
                          onClick={(e) => void handlePreviewVoice(v.id, e)}
                        >
                          {isPreviewLoading ? (
                            <Loader2 size={12} className="topbar__spinner" />
                          ) : isPreviewing ? (
                            <Square size={10} />
                          ) : (
                            <Play size={11} style={{ marginLeft: '1px' }} />
                          )}
                          <span>{isPreviewing ? '停止' : '试听'}</span>
                        </button>
                        {active && (
                          <span className="voice-card__check">
                            <Check size={14} />
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
