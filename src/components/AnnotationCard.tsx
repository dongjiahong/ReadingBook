import React, { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Highlighter,
  ImagePlus,
  Link2,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  Trash2,
  Underline,
  X,
} from 'lucide-react';
import { ANCHOR_COLORS } from './SelectionPopover';
import { ANNOTATION_STYLE_LABELS, isUnderlineStyle } from '../types';
import type {
  AnchorColor,
  AnnotationCardItem,
  AnnotationStyle,
  BookAnchor,
  CardImage,
} from '../types';
import { importImageFiles } from '../utils/imageStore';

interface AnnotationCardProps {
  card: AnnotationCardItem;
  cardScale?: number;
  autoFocus?: boolean;
  onAutoFocused?: () => void;
  anchorColor?: AnchorColor;
  anchorStyle?: AnnotationStyle;
  isSelected: boolean;
  onSelect: (cardId: string) => void;
  onMoveCard: (cardId: string, nextX: number, nextY: number) => void;
  onResizeCard?: (cardId: string, nextWidth: number) => void;
  onChangeBody: (cardId: string, newBody: string) => void;
  onAddImages: (cardId: string, newImages: CardImage[]) => void;
  onRemoveImage: (cardId: string, image: CardImage) => void;
  onPreviewImage: (image: CardImage) => void;
  onAnnotateImage?: (cardId: string, image: CardImage) => void;
  onUpdateStatus: (cardId: string, status: 'accepted' | 'rejected') => void;
  onUpdateAnchor?: (
    anchorId: string,
    patch: Partial<Pick<BookAnchor, 'color' | 'style'>>
  ) => void;
  onAddChild: (sourceCardId: string) => void;
  onDelete: (cardId: string) => void;
  onFocusAnchor: (anchorId: string) => void;
  onStartDragToBook: (cardId: string, clientX: number, clientY: number) => void;
  onStartDragToCard: (cardId: string, clientX: number, clientY: number) => void;
  onToggleCollapse: (cardId: string) => void;
  onTagClick?: (tag: string) => void;
  /** 收起后会随之隐藏的后代卡片数量。 */
  hiddenCount: number;
  onLayoutChange: () => void;
}

const DEFAULT_CARD_WIDTH = 248;
const WIDE_CARD_WIDTH = 380;

function renderInlineMarkdown(
  line: string,
  keyPrefix: string,
  onTagClick?: (tag: string) => void
): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|#[\w\u4e00-\u9fa5/-]+)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIdx) {
      tokens.push(line.slice(lastIdx, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      tokens.push(
        <strong key={`${keyPrefix}-b-${idx}`}>{token.slice(2, -2)}</strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push(
        <code key={`${keyPrefix}-c-${idx}`} className="anno-md-code">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('#')) {
      tokens.push(
        <button
          key={`${keyPrefix}-t-${idx}`}
          type="button"
          className="anno-md-tag"
          title={`按 ${token} 筛选批注`}
          onClick={(e) => {
            e.stopPropagation();
            onTagClick?.(token);
          }}
        >
          {token}
        </button>
      );
    }
    lastIdx = match.index + token.length;
    idx += 1;
  }
  if (lastIdx < line.length) {
    tokens.push(line.slice(lastIdx));
  }
  return tokens;
}

export function renderCardMarkdown(
  text: string,
  onTagClick?: (tag: string) => void
): React.ReactNode {
  const lines = text.split('\n');
  return lines.map((line, i) => {
    const bulletMatch = line.match(/^\s*[-*•]\s+(.*)$/);
    if (bulletMatch) {
      return (
        <div key={i} className="anno-md-li">
          <span className="anno-md-bullet">•</span>
          <span>{renderInlineMarkdown(bulletMatch[1], `l${i}`, onTagClick)}</span>
        </div>
      );
    }
    if (!line.trim()) {
      return <div key={i} className="anno-md-blank" />;
    }
    return (
      <div key={i} className="anno-md-line">
        {renderInlineMarkdown(line, `l${i}`, onTagClick)}
      </div>
    );
  });
}

export const AnnotationCard: React.FC<AnnotationCardProps> = memo(function AnnotationCard({
  card,
  cardScale = 1,
  autoFocus = false,
  onAutoFocused,
  anchorColor,
  anchorStyle,
  isSelected,
  onSelect,
  onMoveCard,
  onResizeCard,
  onChangeBody,
  onAddImages,
  onRemoveImage,
  onPreviewImage,
  onAnnotateImage,
  onUpdateAnchor,
  onAddChild,
  onDelete,
  onFocusAnchor,
  onStartDragToBook,
  onStartDragToCard,
  onToggleCollapse,
  onTagClick,
  hiddenCount,
  onLayoutChange,
}) {
  const { id, x, y, kind, body, images = [], anchorId, collapsed = false } = card;
  const cardWidth = card.width ?? DEFAULT_CARD_WIDTH;
  const isWide = cardWidth >= 340;
  const cardElRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [draftBody, setDraftBody] = useState(body);
  const draftBodyRef = useRef(draftBody);
  draftBodyRef.current = draftBody;
  const committedBodyRef = useRef(body);
  const bodySyncTimerRef = useRef<number | null>(null);

  // 外部 body 变更（如撤销/重做/远程同步）时同步到本地草稿
  useEffect(() => {
    committedBodyRef.current = body;
    if (body !== draftBodyRef.current) {
      setDraftBody(body);
    }
  }, [body]);

  const flushDraftBody = useCallback(() => {
    if (bodySyncTimerRef.current !== null) {
      window.clearTimeout(bodySyncTimerRef.current);
      bodySyncTimerRef.current = null;
    }
    const latest = draftBodyRef.current;
    if (latest !== committedBodyRef.current) {
      committedBodyRef.current = latest;
      onChangeBody(id, latest);
    }
  }, [id, onChangeBody]);

  useEffect(() => {
    return () => {
      flushDraftBody();
    };
  }, [flushDraftBody]);

  const handleDraftChange = useCallback(
    (nextValue: string) => {
      setDraftBody(nextValue);
      draftBodyRef.current = nextValue;
      if (bodySyncTimerRef.current !== null) {
        window.clearTimeout(bodySyncTimerRef.current);
      }
      bodySyncTimerRef.current = window.setTimeout(() => {
        bodySyncTimerRef.current = null;
        const latest = draftBodyRef.current;
        if (latest !== committedBodyRef.current) {
          committedBodyRef.current = latest;
          onChangeBody(id, latest);
        }
      }, 160);
    },
    [id, onChangeBody]
  );

  const adjustTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.max(22, el.scrollHeight)}px`;
    onLayoutChange();
  }, [onLayoutChange]);

  useLayoutEffect(() => {
    if (isEditing || !draftBody.trim()) {
      adjustTextareaHeight();
    } else {
      onLayoutChange();
    }
  }, [draftBody, images.length, collapsed, cardWidth, isEditing, adjustTextareaHeight, onLayoutChange]);

  // 仅图片卡片在未选中且无文字时收起文字行，选中后重新显示以便输入。
  const hasBody = draftBody.trim().length > 0;
  const showTextRow = hasBody || images.length === 0 || isSelected || isEditing;

  // 收起时用第一行正文做摘要，保持卡片仍然可读。
  const firstLine = draftBody.trim().split('\n')[0].trim();
  const collapsedPreview =
    firstLine || (images.length > 0 ? `图片 ×${images.length}` : '空卡片');

  useLayoutEffect(() => {
    onLayoutChange();
  }, [isSelected, collapsed, cardWidth, onLayoutChange]);

  useLayoutEffect(() => {
    if (autoFocus && !collapsed) {
      setIsEditing(true);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        onAutoFocused?.();
      });
    }
  }, [autoFocus, collapsed, onAutoFocused]);

  // 零 React 重渲染瞬态拖拽：拖动期间仅操作 GPU 合成层 transform + RAF 刷新连线，松手再一次性提交坐标
  const handleCardMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (
      target.closest('button') ||
      target.closest('textarea') ||
      target.closest('input') ||
      target.closest('img') ||
      target.closest('[data-port]') ||
      target.closest('.anno-card__resize-handle') ||
      target.closest('.anno-card__markdown')
    ) {
      return;
    }
    e.stopPropagation();
    onSelect(id);

    const startMouseX = e.clientX;
    const startMouseY = e.clientY;
    const origX = x;
    const origY = y;
    let finalX = origX;
    let finalY = origY;
    let moved = false;
    let rafId: number | null = null;
    const cardEl = cardElRef.current;
    const baseScale = cardScale !== 1 ? ` scale(${cardScale})` : '';

    const applyTransform = () => {
      rafId = null;
      if (cardEl) {
        const tx = finalX - origX;
        const ty = finalY - origY;
        cardEl.style.transform = `translate3d(${tx}px, ${ty}px, 0)${baseScale}`;
      }
      onLayoutChange();
    };

    const handleMouseMove = (moveEvt: MouseEvent) => {
      const dx = moveEvt.clientX - startMouseX;
      const dy = moveEvt.clientY - startMouseY;
      if (!moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      moved = true;
      finalX = Math.max(16, origX + dx);
      finalY = Math.max(16, origY + dy);
      if (rafId === null) {
        rafId = requestAnimationFrame(applyTransform);
      }
    };

    const handleMouseUp = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (cardEl) {
        cardEl.style.transform = cardScale !== 1 ? `scale(${cardScale})` : '';
      }
      if (moved && (finalX !== origX || finalY !== origY)) {
        onMoveCard(id, finalX, finalY);
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  const handleResizeMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onResizeCard) return;
    e.stopPropagation();
    e.preventDefault();
    onSelect(id);

    const startX = e.clientX;
    const startWidth = cardWidth;
    let finalWidth = startWidth;
    let rafId: number | null = null;
    const cardEl = cardElRef.current;

    const applyWidth = () => {
      rafId = null;
      if (cardEl) {
        cardEl.style.width = `${finalWidth}px`;
      }
      onLayoutChange();
    };

    const onMove = (moveEvt: MouseEvent) => {
      const dx = (moveEvt.clientX - startX) / (cardScale || 1);
      finalWidth = Math.round(Math.min(520, Math.max(220, startWidth + dx)));
      if (rafId === null) {
        rafId = requestAnimationFrame(applyWidth);
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (finalWidth !== startWidth) {
        onResizeCard(id, finalWidth);
      } else if (cardEl) {
        cardEl.style.width = `${startWidth}px`;
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handlePaste = useCallback(
    async (e: React.ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        const imported = await importImageFiles(imageFiles);
        if (imported.length > 0) onAddImages(id, imported);
      }
    },
    [id, onAddImages]
  );

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragOver(false);
      if (e.dataTransfer?.files?.length) {
        const imported = await importImageFiles(e.dataTransfer.files);
        if (imported.length > 0) onAddImages(id, imported);
      }
    },
    [id, onAddImages]
  );

  const handleSelectImageFiles = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files ? Array.from(e.target.files) : [];
      e.target.value = '';
      if (files.length === 0) return;
      const imported = await importImageFiles(files);
      if (imported.length > 0) onAddImages(id, imported);
    },
    [id, onAddImages]
  );

  const effectiveAnchorColor: AnchorColor =
    anchorColor ?? (isUnderlineStyle(anchorStyle) ? 'green' : 'amber');
  const showTextarea = isEditing || !hasBody;

  return (
    <div
      ref={cardElRef}
      data-card-id={id}
      onMouseDown={handleCardMouseDown}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(id);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          setIsDragOver(true);
        }
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
      style={{
        position: 'absolute',
        left: `${x}px`,
        top: `${y}px`,
        width: `${cardWidth}px`,
        transform: cardScale !== 1 ? `scale(${cardScale})` : undefined,
        transformOrigin: 'left top',
      }}
      className={[
        'anno-card',
        `anno-card--${kind}`,
        anchorId ? `anno-card--accent-${effectiveAnchorColor}` : '',
        isSelected ? 'anno-card--active' : '',
        isDragOver ? 'anno-card--dragover' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {/* Left Anchor Target Port */}
      <div
        data-port="target"
        data-card-handle-id={id}
        className={`card-port card-port--left card-port--${kind}`}
        title="接收连线端口"
      />

      {/* Left Drag Pin: drag leftward onto sticky PDF / EPUB */}
      <button
        type="button"
        className={`anno-book-drag-pin anno-book-drag-pin--${kind}`}
        title="按住向左拖拽到 PDF 或书籍任意位置建立连线"
        onMouseDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
          onStartDragToBook(id, e.clientX, e.clientY);
        }}
      >
        <Link2 size={10} />
      </button>

      {/* Hover-only Compact Floating Toolbar */}
      <div className="anno-card__floating-actions">
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          onChange={handleSelectImageFiles}
        />

        {anchorId && onUpdateAnchor && (
          <>
            <div className="anno-card__swatches">
              {ANCHOR_COLORS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`anno-card__swatch ${
                    effectiveAnchorColor === item.id ? 'is-active' : ''
                  }`}
                  style={{ background: item.swatch }}
                  title={`改标注与连线为${item.label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateAnchor(anchorId, { color: item.id });
                  }}
                />
              ))}
            </div>
            {anchorStyle && anchorStyle !== 'pin' && (() => {
              const styleCycle: AnnotationStyle[] = [
                'highlight',
                'underline',
                'underline-wavy',
                'underline-dashed',
              ];
              const curIdx = styleCycle.indexOf(anchorStyle);
              const nextStyle = styleCycle[(curIdx + 1) % styleCycle.length];
              return (
                <button
                  type="button"
                  className="anno-icon-btn"
                  title={`当前${ANNOTATION_STYLE_LABELS[anchorStyle]}，点击切换为${ANNOTATION_STYLE_LABELS[nextStyle]}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateAnchor(anchorId, { style: nextStyle });
                  }}
                >
                  {anchorStyle === 'highlight' ? (
                    <Underline size={11} />
                  ) : (
                    <Highlighter size={11} />
                  )}
                </button>
              );
            })()}
            <span className="anno-card__action-sep" />
          </>
        )}

        <button
          type="button"
          className="anno-icon-btn anno-icon-btn--link"
          title="按住拖拽到左侧 PDF / 书籍建立连线"
          onMouseDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
            onStartDragToBook(id, e.clientX, e.clientY);
          }}
        >
          <Link2 size={12} />
        </button>

        <button
          type="button"
          className="anno-icon-btn"
          title="插入图片（也支持直接粘贴截图或拖入图片）"
          onClick={() => imageInputRef.current?.click()}
        >
          <ImagePlus size={12} />
        </button>

        {onResizeCard && (
          <button
            type="button"
            className="anno-icon-btn"
            title={isWide ? '恢复标准卡片宽度' : '切换宽卡（看 K 线图更清晰）'}
            onClick={(e) => {
              e.stopPropagation();
              onResizeCard(id, isWide ? DEFAULT_CARD_WIDTH : WIDE_CARD_WIDTH);
            }}
          >
            {isWide ? <Minimize2 size={11} /> : <Maximize2 size={11} />}
          </button>
        )}

        {anchorId && (
          <button
            type="button"
            className="anno-icon-btn"
            title="定位到书籍原文"
            onClick={() => onFocusAnchor(anchorId)}
          >
            <BookOpen size={12} />
          </button>
        )}

        <button
          type="button"
          className="anno-icon-btn anno-icon-btn--danger"
          title="删除卡片"
          onClick={() => onDelete(id)}
        >
          <Trash2 size={12} />
        </button>
      </div>

      {/* Minimalist Content Area */}
      <div className="anno-card__content">
        <div className="anno-card__text-row">
          <button
            type="button"
            className={`anno-collapse-btn ${collapsed ? 'is-collapsed' : ''}`}
            title={
              collapsed
                ? hiddenCount > 0
                  ? `展开卡片，同时显示 ${hiddenCount} 张子卡片`
                  : '展开卡片'
                : hiddenCount > 0
                  ? `收起卡片，同时隐藏 ${hiddenCount} 张子卡片`
                  : '收起卡片'
            }
            onClick={(e) => {
              e.stopPropagation();
              onToggleCollapse(id);
            }}
          >
            {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          </button>

          {collapsed ? (
            <div className="anno-card__preview" title={firstLine || collapsedPreview}>
              <span className="anno-card__preview-text">{collapsedPreview}</span>
              {hiddenCount > 0 && (
                <span className="anno-collapse-count">+{hiddenCount}</span>
              )}
            </div>
          ) : showTextRow ? (
            showTextarea ? (
              <textarea
                ref={textareaRef}
                className="anno-card__textarea"
                value={draftBody}
                rows={1}
                placeholder="输入笔记（支持 **加粗**、- 列表、#标签 或粘贴截图）..."
                onFocus={() => setIsEditing(true)}
                onBlur={() => {
                  flushDraftBody();
                  setIsEditing(false);
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Escape' ||
                    ((e.metaKey || e.ctrlKey) && e.key === 'Enter')
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    e.currentTarget.blur();
                  }
                }}
                onPaste={handlePaste}
                onChange={(e) => handleDraftChange(e.target.value)}
              />
            ) : (
              <div
                className="anno-card__markdown"
                title="点击编辑笔记"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect(id);
                  setIsEditing(true);
                  requestAnimationFrame(() => textareaRef.current?.focus());
                }}
              >
                {renderCardMarkdown(draftBody, onTagClick)}
              </div>
            )
          ) : null}
        </div>

        {!collapsed && images.length > 0 && (
          <div className="anno-card__images">
            {images.map((image, idx) => (
              <div key={image.id} className="anno-card__image-item">
                <img
                  src={image.thumbUrl}
                  alt={`批注附图 ${idx + 1}`}
                  className="anno-card__img"
                  width={image.width}
                  height={image.height}
                  loading="lazy"
                  decoding="async"
                  onLoad={onLayoutChange}
                  onClick={(e) => {
                    e.stopPropagation();
                    onPreviewImage(image);
                  }}
                />
                {onAnnotateImage && (
                  <button
                    type="button"
                    className="anno-card__img-edit"
                    title="标注图片（箭头 / 方框 / 文字）"
                    onClick={(e) => {
                      e.stopPropagation();
                      onAnnotateImage(id, image);
                    }}
                  >
                    <Pencil size={10} />
                  </button>
                )}
                <button
                  type="button"
                  className="anno-card__img-remove"
                  title="移除图片"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveImage(id, image);
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Right Resize Handle for dragging custom card width */}
      {onResizeCard && !collapsed && (
        <div
          className="anno-card__resize-handle"
          title="拖拽调整卡片宽度"
          onMouseDown={handleResizeMouseDown}
        />
      )}

      {/* Right Source Port (drag to connect to another card) + Quick Branch '+' */}
      <div
        data-port="source"
        data-card-source-id={id}
        className={`card-port card-port--right card-port--${kind}`}
        title="按住拖线连接到其他卡片"
        onMouseDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
          onStartDragToCard(id, e.clientX, e.clientY);
        }}
      />

      <button
        type="button"
        className="anno-branch-btn"
        title="向右延伸新卡片"
        onClick={(e) => {
          e.stopPropagation();
          onAddChild(id);
        }}
      >
        <Plus size={12} />
      </button>
    </div>
  );
});
