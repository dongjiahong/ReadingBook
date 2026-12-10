import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Check,
  ChevronUp,
  Copy,
  Eraser,
  Highlighter,
  Keyboard,
  Minus,
  MousePointer2,
  Pencil,
  Plus,
  Redo2,
  Rows3,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

type AnnotatorTool =
  | 'select'
  | 'arrow'
  | 'line'
  | 'rect'
  | 'highlighter'
  | 'fib-mm'
  | 'fib-ext'
  | 'text';
type ConvertibleKind = 'arrow' | 'line' | 'rect';
type StrokeWeight = 1 | 2 | 3;
type TextBgStyle = 'none' | 'light' | 'dark';

type Shape =
  | {
      id: string;
      kind: 'arrow';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      strokeWidth?: StrokeWeight;
      dashed?: boolean;
    }
  | {
      id: string;
      kind: 'line';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      strokeWidth?: StrokeWeight;
      dashed?: boolean;
    }
  | {
      id: string;
      kind: 'rect';
      x: number;
      y: number;
      w: number;
      h: number;
      color: string;
      strokeWidth?: StrokeWeight;
      dashed?: boolean;
      filled?: boolean;
    }
  | {
      id: string;
      kind: 'highlighter';
      points: { x: number; y: number }[];
      color: string;
      strokeWidth?: StrokeWeight;
    }
  | {
      id: string;
      kind: 'fib-mm';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      strokeWidth?: StrokeWeight;
      dashed?: boolean;
    }
  | {
      id: string;
      kind: 'fib-ext';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      x3: number;
      y3: number;
      color: string;
      strokeWidth?: StrokeWeight;
      dashed?: boolean;
    }
  | {
      id: string;
      kind: 'text';
      x: number;
      y: number;
      text: string;
      color: string;
      fontSize?: number;
      maxWidth?: number;
      bgStyle?: TextBgStyle;
    };

type HandleId =
  | 'start'
  | 'end'
  | 'p1'
  | 'p2'
  | 'p3'
  | 'nw'
  | 'ne'
  | 'sw'
  | 'se'
  | 'w'
  | 'e';

interface HandlePoint {
  id: HandleId;
  x: number;
  y: number;
}

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface TextDraftState {
  sessionId: number;
  editingId: string | null;
  imgX: number;
  imgY: number;
  cssX: number;
  cssY: number;
  value: string;
  color: string;
  fontSize: number;
  bgStyle: TextBgStyle;
  maxWidth?: number;
  initialCssWidth: number;
}

interface FibExtDraftState {
  points: { x: number; y: number }[];
  cursor: { x: number; y: number } | null;
  color: string;
  strokeWidth: StrokeWeight;
  dashed: boolean;
}

interface AnnotatorPrefs {
  color: string;
  textBaseSize: number;
  strokeWeight: StrokeWeight;
  lineDashed: boolean;
  rectFilled: boolean;
  textBg: TextBgStyle;
}

const PREFS_STORAGE_KEY = 'readingbook.imgAnnotator.prefs.v1';

const PALETTE = [
  { name: '红', value: '#ef4444' },
  { name: '绿', value: '#16a34a' },
  { name: '蓝', value: '#2563eb' },
  { name: '黄', value: '#eab308' },
  { name: '橙', value: '#f97316' },
  { name: '紫', value: '#9333ea' },
  { name: '黑', value: '#18181b' },
  { name: '白', value: '#ffffff' },
] as const;

const STROKE_WEIGHTS: { value: StrokeWeight; label: string; mult: number }[] = [
  { value: 1, label: '细', mult: 0.65 },
  { value: 2, label: '中', mult: 1.0 },
  { value: 3, label: '粗', mult: 1.65 },
];

const TEXT_BG_OPTIONS: { value: TextBgStyle; label: string }[] = [
  { value: 'none', label: '无底' },
  { value: 'light', label: '白底' },
  { value: 'dark', label: '黑底' },
];

const TEXT_FONT_SIZES = [
  10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 42, 48, 56, 64, 72,
] as const;

const MIN_TEXT_BASE_SIZE = 10;
const MAX_TEXT_BASE_SIZE = 72;
const TEXT_SIZE_STEP = 2;
const DEFAULT_TEXT_BASE_SIZE = 20;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4.0;

function loadAnnotatorPrefs(): AnnotatorPrefs {
  const defaults: AnnotatorPrefs = {
    color: PALETTE[0].value,
    textBaseSize: DEFAULT_TEXT_BASE_SIZE,
    strokeWeight: 2,
    lineDashed: false,
    rectFilled: false,
    textBg: 'none',
  };
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<AnnotatorPrefs>;
    const validColors = new Set<string>(PALETTE.map((p) => p.value));
    return {
      color: typeof parsed.color === 'string' && validColors.has(parsed.color) ? parsed.color : defaults.color,
      textBaseSize:
        typeof parsed.textBaseSize === 'number' && Number.isFinite(parsed.textBaseSize)
          ? Math.max(MIN_TEXT_BASE_SIZE, Math.min(MAX_TEXT_BASE_SIZE, Math.round(parsed.textBaseSize)))
          : defaults.textBaseSize,
      strokeWeight: parsed.strokeWeight === 1 || parsed.strokeWeight === 2 || parsed.strokeWeight === 3 ? parsed.strokeWeight : defaults.strokeWeight,
      lineDashed: typeof parsed.lineDashed === 'boolean' ? parsed.lineDashed : defaults.lineDashed,
      rectFilled: typeof parsed.rectFilled === 'boolean' ? parsed.rectFilled : defaults.rectFilled,
      textBg: parsed.textBg === 'none' || parsed.textBg === 'light' || parsed.textBg === 'dark' ? parsed.textBg : defaults.textBg,
    };
  } catch {
    return defaults;
  }
}

function saveAnnotatorPrefs(prefs: AnnotatorPrefs): void {
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

function getStrokeMult(weight?: StrokeWeight): number {
  if (weight === 1) return 0.65;
  if (weight === 3) return 1.65;
  return 1.0;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

const SHORTCUT_GROUPS: {
  title: string;
  items: { keys: string; desc: string }[];
}[] = [
  {
    title: '工具切换',
    items: [
      { keys: 'V / 1', desc: '选择与移动' },
      { keys: 'A / 2', desc: '箭头' },
      { keys: 'L / 3', desc: '线段' },
      { keys: 'R / 4', desc: '方框' },
      { keys: 'H / 5', desc: '荧光笔' },
      { keys: 'M / 6', desc: 'MM 等距目标' },
      { keys: 'E / 7', desc: 'AB=CD 扩展' },
      { keys: 'T / 8', desc: '文字标注' },
    ],
  },
  {
    title: '画布与编辑',
    items: [
      { keys: '滚轮', desc: '缩放画布' },
      { keys: '空格 + 拖', desc: '平移画布' },
      { keys: '⌘ 0', desc: '复位 100%' },
      { keys: 'Shift', desc: '锁定水平/45°' },
      { keys: '⌘ D', desc: '复制选中' },
      { keys: 'Delete', desc: '删除选中' },
      { keys: '双击文字', desc: '重新编辑' },
    ],
  },
  {
    title: '通用操作',
    items: [
      { keys: '⌘ Z', desc: '撤销' },
      { keys: '⌘ ⇧ Z', desc: '重做' },
      { keys: '⌘ S', desc: '保存标注' },
      { keys: '?', desc: '显隐本列表' },
      { keys: 'Esc', desc: '取消 / 退出' },
    ],
  },
];

interface ImageAnnotatorModalProps {
  imageUrl: string;
  defaultShowShortcuts?: boolean;
  onCancel: () => void;
  onSave: (file: File) => Promise<void> | void;
}

let shapeIdSeq = 1;
function nextShapeId(): string {
  shapeIdSeq += 1;
  return `shape-${Date.now()}-${shapeIdSeq}`;
}

function getStrokeScale(width: number, height: number): number {
  return Math.max(0.75, Math.min(2.2, Math.max(width, height) / 900));
}

function getTextMetrics(strokeScale: number, baseSize = DEFAULT_TEXT_BASE_SIZE) {
  const fontSize = Math.max(8, Math.round(baseSize * strokeScale));
  const lineHeight = Math.round(fontSize * 1.32);
  const font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif`;
  return { fontSize, lineHeight, font };
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D | null,
  text: string,
  font: string,
  fontSize: number,
  maxWidth?: number
): string[] {
  const paragraphs = text.split('\n');
  if (!maxWidth || maxWidth <= 0) return paragraphs;

  const measure = (s: string) =>
    ctx ? ctx.measureText(s).width : s.length * fontSize * 0.75;
  if (ctx) {
    ctx.save();
    ctx.font = font;
  }

  const limit = maxWidth + 0.5;
  const result: string[] = [];
  for (const para of paragraphs) {
    if (!para) {
      result.push('');
      continue;
    }
    let line = '';
    for (const ch of para) {
      const next = line + ch;
      if (line.length > 0 && measure(next) > limit) {
        const lastSpace = line.lastIndexOf(' ');
        if (lastSpace > 0 && ch !== ' ') {
          result.push(line.slice(0, lastSpace));
          line = line.slice(lastSpace + 1) + ch;
        } else {
          result.push(line);
          line = ch === ' ' ? '' : ch;
        }
      } else {
        line = next;
      }
    }
    if (line.length > 0) result.push(line);
  }

  if (ctx) ctx.restore();
  return result.length > 0 ? result : [''];
}

/** Snap endpoint to horizontal, vertical, or 45-degree angle when Shift is held. */
function snapEndpoint(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  shiftKey: boolean
): { x: number; y: number } {
  if (!shiftKey) return { x: x2, y: y2 };
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return { x: x2, y: y2 };
  const angle = Math.atan2(dy, dx);
  const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
  return {
    x: x1 + dist * Math.cos(snapped),
    y: y1 + dist * Math.sin(snapped),
  };
}

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function getFibMmLayout(
  shape: Pick<Extract<Shape, { kind: 'fib-mm' }>, 'x1' | 'y1' | 'x2' | 'y2'>,
  strokeScale: number
) {
  const minSpan = Math.max(48, 56 * strokeScale);
  let leftX = Math.min(shape.x1, shape.x2);
  let rightX = Math.max(shape.x1, shape.x2);
  if (rightX - leftX < minSpan) {
    rightX = leftX + minSpan;
  }
  const dy = shape.y2 - shape.y1;
  const levels = [
    { label: '1', y: shape.y1 },
    { label: '0', y: shape.y2 },
    { label: '-1', y: shape.y2 + dy },
  ];
  return { leftX, rightX, levels };
}

function getFibExtLayout(
  shape: Pick<
    Extract<Shape, { kind: 'fib-ext' }>,
    'x1' | 'y1' | 'x2' | 'y2' | 'x3' | 'y3'
  >,
  strokeScale: number
) {
  const minSpan = Math.max(48, 56 * strokeScale);
  let leftX = Math.min(shape.x2, shape.x3);
  let rightX = Math.max(shape.x2, shape.x3);
  if (rightX - leftX < minSpan) {
    rightX = leftX + minSpan;
  }
  const dy = shape.y2 - shape.y1;
  const levels = [
    { label: '0', y: shape.y3 },
    { label: '1', y: shape.y3 + dy },
  ];
  return { leftX, rightX, levels };
}

function getShapeBounds(
  ctx: CanvasRenderingContext2D | null,
  shape: Shape,
  strokeScale: number
): Bounds {
  if (shape.kind === 'arrow' || shape.kind === 'line') {
    return {
      minX: Math.min(shape.x1, shape.x2),
      minY: Math.min(shape.y1, shape.y2),
      maxX: Math.max(shape.x1, shape.x2),
      maxY: Math.max(shape.y1, shape.y2),
    };
  }
  if (shape.kind === 'rect') {
    return {
      minX: Math.min(shape.x, shape.x + shape.w),
      minY: Math.min(shape.y, shape.y + shape.h),
      maxX: Math.max(shape.x, shape.x + shape.w),
      maxY: Math.max(shape.y, shape.y + shape.h),
    };
  }
  if (shape.kind === 'fib-mm') {
    const { leftX, rightX, levels } = getFibMmLayout(shape, strokeScale);
    const ys = levels.map((l) => l.y);
    return {
      minX: leftX,
      minY: Math.min(...ys),
      maxX: rightX,
      maxY: Math.max(...ys),
    };
  }
  if (shape.kind === 'fib-ext') {
    const { leftX, rightX, levels } = getFibExtLayout(shape, strokeScale);
    const xs = [shape.x1, shape.x2, shape.x3, leftX, rightX];
    const ys = [shape.y1, shape.y2, shape.y3, ...levels.map((l) => l.y)];
    return {
      minX: Math.min(...xs),
      minY: Math.min(...ys),
      maxX: Math.max(...xs),
      maxY: Math.max(...ys),
    };
  }
  if (shape.kind === 'highlighter') {
    const pad = Math.max(7, 9 * strokeScale * getStrokeMult(shape.strokeWidth));
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of shape.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
    if (!Number.isFinite(minX)) {
      return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    }
    return {
      minX: minX - pad,
      minY: minY - pad,
      maxX: maxX + pad,
      maxY: maxY + pad,
    };
  }
  // text
  const { fontSize, lineHeight, font } = getTextMetrics(strokeScale, shape.fontSize);
  const lines = wrapTextLines(ctx, shape.text, font, fontSize, shape.maxWidth);
  let maxW = fontSize;
  if (ctx) {
    ctx.save();
    ctx.font = font;
    for (const line of lines) {
      maxW = Math.max(maxW, ctx.measureText(line).width);
    }
    ctx.restore();
  } else {
    for (const line of lines) {
      maxW = Math.max(maxW, line.length * fontSize * 0.75);
    }
  }
  const boxW = shape.maxWidth ? Math.max(shape.maxWidth, maxW) : maxW;
  const hasBg = Boolean(shape.bgStyle && shape.bgStyle !== 'none');
  const padX = hasBg ? Math.max(8, Math.round(fontSize * 0.36)) : Math.max(4, 4 * strokeScale);
  const padY = hasBg ? Math.max(5, Math.round(fontSize * 0.22)) : Math.max(4, 4 * strokeScale);
  return {
    minX: shape.x - padX,
    minY: shape.y - padY,
    maxX: shape.x + boxW + padX,
    maxY: shape.y + lines.length * lineHeight + padY,
  };
}

function getShapeHandles(
  ctx: CanvasRenderingContext2D | null,
  shape: Shape,
  strokeScale: number
): HandlePoint[] {
  if (shape.kind === 'arrow' || shape.kind === 'line' || shape.kind === 'fib-mm') {
    return [
      { id: 'start', x: shape.x1, y: shape.y1 },
      { id: 'end', x: shape.x2, y: shape.y2 },
    ];
  }
  if (shape.kind === 'fib-ext') {
    return [
      { id: 'p1', x: shape.x1, y: shape.y1 },
      { id: 'p2', x: shape.x2, y: shape.y2 },
      { id: 'p3', x: shape.x3, y: shape.y3 },
    ];
  }
  if (shape.kind === 'rect' || shape.kind === 'highlighter') {
    const b = getShapeBounds(ctx, shape, strokeScale);
    return [
      { id: 'nw', x: b.minX, y: b.minY },
      { id: 'ne', x: b.maxX, y: b.minY },
      { id: 'sw', x: b.minX, y: b.maxY },
      { id: 'se', x: b.maxX, y: b.maxY },
    ];
  }
  if (shape.kind === 'text') {
    const b = getShapeBounds(ctx, shape, strokeScale);
    const midY = (b.minY + b.maxY) / 2;
    return [
      { id: 'w', x: b.minX, y: midY },
      { id: 'e', x: b.maxX, y: midY },
    ];
  }
  return [];
}

function hitTestHandle(
  ctx: CanvasRenderingContext2D | null,
  shape: Shape,
  px: number,
  py: number,
  strokeScale: number,
  hitRadius: number
): HandleId | null {
  const handles = getShapeHandles(ctx, shape, strokeScale);
  for (const h of handles) {
    if (Math.hypot(px - h.x, py - h.y) <= hitRadius) {
      return h.id;
    }
  }
  if (shape.kind === 'text') {
    const b = getShapeBounds(ctx, shape, strokeScale);
    if (py >= b.minY - hitRadius && py <= b.maxY + hitRadius) {
      if (Math.abs(px - b.maxX) <= hitRadius * 0.85) return 'e';
      if (Math.abs(px - b.minX) <= hitRadius * 0.85) return 'w';
    }
  }
  return null;
}

function hitTestShape(
  ctx: CanvasRenderingContext2D | null,
  shape: Shape,
  px: number,
  py: number,
  strokeScale: number,
  tolerance: number,
  allowRectInterior: boolean
): boolean {
  const tol = Math.max(tolerance, 8 * strokeScale);
  if (shape.kind === 'arrow' || shape.kind === 'line') {
    return distToSegment(px, py, shape.x1, shape.y1, shape.x2, shape.y2) <= tol;
  }
  if (shape.kind === 'fib-mm') {
    const { leftX, rightX, levels } = getFibMmLayout(shape, strokeScale);
    if (distToSegment(px, py, shape.x1, shape.y1, shape.x2, shape.y2) <= tol) return true;
    for (const lv of levels) {
      if (distToSegment(px, py, leftX - 18 * strokeScale, lv.y, rightX, lv.y) <= tol) {
        return true;
      }
    }
    return false;
  }
  if (shape.kind === 'fib-ext') {
    const { leftX, rightX, levels } = getFibExtLayout(shape, strokeScale);
    if (
      distToSegment(px, py, shape.x1, shape.y1, shape.x2, shape.y2) <= tol ||
      distToSegment(px, py, shape.x2, shape.y2, shape.x3, shape.y3) <= tol
    ) {
      return true;
    }
    for (const lv of levels) {
      if (distToSegment(px, py, leftX - 18 * strokeScale, lv.y, rightX, lv.y) <= tol) {
        return true;
      }
    }
    return false;
  }
  if (shape.kind === 'rect') {
    const b = getShapeBounds(ctx, shape, strokeScale);
    const onBorder =
      distToSegment(px, py, b.minX, b.minY, b.maxX, b.minY) <= tol ||
      distToSegment(px, py, b.maxX, b.minY, b.maxX, b.maxY) <= tol ||
      distToSegment(px, py, b.maxX, b.maxY, b.minX, b.maxY) <= tol ||
      distToSegment(px, py, b.minX, b.maxY, b.minX, b.minY) <= tol;
    if (onBorder) return true;
    if (allowRectInterior || shape.filled) {
      return px >= b.minX && px <= b.maxX && py >= b.minY && py <= b.maxY;
    }
    return false;
  }
  if (shape.kind === 'highlighter') {
    const hTol = Math.max(tol, 11 * strokeScale * getStrokeMult(shape.strokeWidth));
    for (let i = 1; i < shape.points.length; i += 1) {
      const a = shape.points[i - 1];
      const b = shape.points[i];
      if (distToSegment(px, py, a.x, a.y, b.x, b.y) <= hTol) return true;
    }
    return false;
  }
  // text
  const b = getShapeBounds(ctx, shape, strokeScale);
  return px >= b.minX - 4 && px <= b.maxX + 4 && py >= b.minY - 4 && py <= b.maxY + 4;
}

function findTopShapeAt(
  ctx: CanvasRenderingContext2D | null,
  shapes: Shape[],
  px: number,
  py: number,
  strokeScale: number,
  tolerance: number
): Shape | null {
  for (let i = shapes.length - 1; i >= 0; i -= 1) {
    if (hitTestShape(ctx, shapes[i], px, py, strokeScale, tolerance, false)) {
      return shapes[i];
    }
  }
  for (let i = shapes.length - 1; i >= 0; i -= 1) {
    if (
      shapes[i].kind === 'rect' &&
      hitTestShape(ctx, shapes[i], px, py, strokeScale, tolerance, true)
    ) {
      return shapes[i];
    }
  }
  return null;
}

function translateShape(shape: Shape, dx: number, dy: number): Shape {
  if (shape.kind === 'arrow' || shape.kind === 'line' || shape.kind === 'fib-mm') {
    return {
      ...shape,
      x1: shape.x1 + dx,
      y1: shape.y1 + dy,
      x2: shape.x2 + dx,
      y2: shape.y2 + dy,
    };
  }
  if (shape.kind === 'fib-ext') {
    return {
      ...shape,
      x1: shape.x1 + dx,
      y1: shape.y1 + dy,
      x2: shape.x2 + dx,
      y2: shape.y2 + dy,
      x3: shape.x3 + dx,
      y3: shape.y3 + dy,
    };
  }
  if (shape.kind === 'rect') {
    return { ...shape, x: shape.x + dx, y: shape.y + dy };
  }
  if (shape.kind === 'highlighter') {
    return {
      ...shape,
      points: shape.points.map((pt) => ({ x: pt.x + dx, y: pt.y + dy })),
    };
  }
  return { ...shape, x: shape.x + dx, y: shape.y + dy };
}

function convertShapeKind(shape: Shape, targetKind: ConvertibleKind): Shape {
  if (shape.kind === targetKind) return shape;
  if (shape.kind === 'arrow' || shape.kind === 'line') {
    if (targetKind === 'arrow' || targetKind === 'line') {
      return {
        id: shape.id,
        kind: targetKind,
        x1: shape.x1,
        y1: shape.y1,
        x2: shape.x2,
        y2: shape.y2,
        color: shape.color,
        strokeWidth: shape.strokeWidth,
        dashed: shape.dashed,
      };
    }
    const minX = Math.min(shape.x1, shape.x2);
    const minY = Math.min(shape.y1, shape.y2);
    const w = Math.max(24, Math.abs(shape.x2 - shape.x1));
    const h = Math.max(24, Math.abs(shape.y2 - shape.y1));
    return {
      id: shape.id,
      kind: 'rect',
      x: minX,
      y: minY,
      w,
      h,
      color: shape.color,
      strokeWidth: shape.strokeWidth,
      dashed: shape.dashed,
    };
  }
  if (shape.kind === 'rect' && (targetKind === 'arrow' || targetKind === 'line')) {
    return {
      id: shape.id,
      kind: targetKind,
      x1: shape.x,
      y1: shape.y + shape.h,
      x2: shape.x + shape.w,
      y2: shape.y,
      color: shape.color,
      strokeWidth: shape.strokeWidth,
      dashed: shape.dashed,
    };
  }
  return shape;
}

function drawFibLevels(
  ctx: CanvasRenderingContext2D,
  leftX: number,
  rightX: number,
  levels: { label: string; y: number }[],
  color: string,
  strokeScale: number,
  strokeWeight?: StrokeWeight,
  dashed?: boolean
) {
  const mult = getStrokeMult(strokeWeight);
  const lineWidth = Math.max(1.5, 2.2 * strokeScale * mult);
  const labelSize = Math.max(12, Math.round(14 * strokeScale));
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.setLineDash(dashed ? [8 * strokeScale, 5 * strokeScale] : []);
  ctx.font = `600 ${labelSize}px -apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';

  const labelGap = Math.max(7, 8 * strokeScale);
  const isWhite = color.toLowerCase() === '#ffffff';
  for (const lv of levels) {
    ctx.beginPath();
    ctx.moveTo(leftX, lv.y);
    ctx.lineTo(rightX, lv.y);
    ctx.stroke();

    ctx.save();
    ctx.setLineDash([]);
    ctx.lineWidth = Math.max(3, 3.5 * strokeScale);
    ctx.strokeStyle = isWhite ? 'rgba(24, 24, 27, 0.88)' : 'rgba(255, 255, 255, 0.92)';
    ctx.strokeText(lv.label, leftX - labelGap, lv.y);
    ctx.fillStyle = color;
    ctx.fillText(lv.label, leftX - labelGap, lv.y);
    ctx.restore();
  }
  ctx.restore();
}

function drawShape(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  strokeScale: number
): void {
  const mult =
    shape.kind === 'text' ? 1 : getStrokeMult(shape.strokeWidth);
  const lineWidth = Math.max(1.6, 3 * strokeScale * mult);
  const dashPattern = [9 * strokeScale * Math.max(0.85, mult * 0.9), 6 * strokeScale];

  ctx.save();
  ctx.strokeStyle = shape.color;
  ctx.fillStyle = shape.color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (shape.kind === 'arrow') {
    const { x1, y1, x2, y2 } = shape;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = Math.max(10, 15 * strokeScale * (0.8 + mult * 0.25));

    ctx.save();
    if (shape.dashed) ctx.setLineDash(dashPattern);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(
      x2 - headLen * Math.cos(angle - Math.PI / 6),
      y2 - headLen * Math.sin(angle - Math.PI / 6)
    );
    ctx.lineTo(
      x2 - headLen * Math.cos(angle + Math.PI / 6),
      y2 - headLen * Math.sin(angle + Math.PI / 6)
    );
    ctx.closePath();
    ctx.fill();
  } else if (shape.kind === 'line') {
    if (shape.dashed) ctx.setLineDash(dashPattern);
    ctx.beginPath();
    ctx.moveTo(shape.x1, shape.y1);
    ctx.lineTo(shape.x2, shape.y2);
    ctx.stroke();
  } else if (shape.kind === 'rect') {
    if (shape.filled) {
      ctx.save();
      ctx.globalAlpha = 0.14;
      ctx.fillStyle = shape.color;
      ctx.fillRect(shape.x, shape.y, shape.w, shape.h);
      ctx.restore();
    }
    if (shape.dashed) ctx.setLineDash(dashPattern);
    ctx.strokeRect(shape.x, shape.y, shape.w, shape.h);
  } else if (shape.kind === 'fib-mm') {
    const { leftX, rightX, levels } = getFibMmLayout(shape, strokeScale);
    drawFibLevels(
      ctx,
      leftX,
      rightX,
      levels,
      shape.color,
      strokeScale,
      shape.strokeWidth,
      shape.dashed
    );

    ctx.save();
    ctx.strokeStyle = shape.color;
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = Math.max(1.4, 1.8 * strokeScale * mult);
    ctx.setLineDash([6 * strokeScale, 5 * strokeScale]);
    ctx.beginPath();
    ctx.moveTo(shape.x1, shape.y1);
    ctx.lineTo(shape.x2, shape.y2);
    ctx.stroke();
    ctx.restore();
  } else if (shape.kind === 'fib-ext') {
    const { leftX, rightX, levels } = getFibExtLayout(shape, strokeScale);
    drawFibLevels(
      ctx,
      leftX,
      rightX,
      levels,
      shape.color,
      strokeScale,
      shape.strokeWidth,
      shape.dashed
    );

    ctx.save();
    ctx.strokeStyle = shape.color;
    ctx.globalAlpha = 0.75;
    ctx.lineWidth = Math.max(1.5, 2 * strokeScale * mult);
    ctx.setLineDash([7 * strokeScale, 5 * strokeScale]);
    ctx.beginPath();
    ctx.moveTo(shape.x1, shape.y1);
    ctx.lineTo(shape.x2, shape.y2);
    ctx.lineTo(shape.x3, shape.y3);
    ctx.stroke();
    ctx.restore();
  } else if (shape.kind === 'highlighter') {
    if (shape.points.length >= 2) {
      ctx.globalAlpha = 0.32;
      ctx.lineWidth = Math.max(10, 18 * strokeScale * mult);
      ctx.beginPath();
      ctx.moveTo(shape.points[0].x, shape.points[0].y);
      for (let i = 1; i < shape.points.length; i += 1) {
        ctx.lineTo(shape.points[i].x, shape.points[i].y);
      }
      ctx.stroke();
    }
  } else if (shape.kind === 'text') {
    const { fontSize, lineHeight, font } = getTextMetrics(strokeScale, shape.fontSize);
    ctx.font = font;
    ctx.textBaseline = 'top';
    const lines = wrapTextLines(ctx, shape.text, font, fontSize, shape.maxWidth);
    const bgStyle = shape.bgStyle ?? 'none';

    if (bgStyle !== 'none') {
      let maxW = fontSize;
      for (const line of lines) {
        maxW = Math.max(maxW, ctx.measureText(line).width);
      }
      const boxW = shape.maxWidth ? Math.max(shape.maxWidth, maxW) : maxW;
      const padX = Math.max(8, Math.round(fontSize * 0.36));
      const padY = Math.max(5, Math.round(fontSize * 0.22));
      const bx = shape.x - padX;
      const by = shape.y - padY;
      const bw = boxW + padX * 2;
      const bh = lines.length * lineHeight + padY * 2;
      const radius = Math.max(6, Math.round(fontSize * 0.26));

      ctx.save();
      drawRoundedRectPath(ctx, bx, by, bw, bh, radius);
      ctx.fillStyle =
        bgStyle === 'dark' ? 'rgba(24, 24, 27, 0.86)' : 'rgba(255, 255, 255, 0.9)';
      ctx.fill();
      ctx.lineWidth = Math.max(1, strokeScale);
      ctx.strokeStyle =
        bgStyle === 'dark' ? 'rgba(255, 255, 255, 0.16)' : 'rgba(15, 23, 42, 0.14)';
      ctx.stroke();
      ctx.restore();
    }

    const isWhite = shape.color.toLowerCase() === '#ffffff';
    lines.forEach((line, idx) => {
      const ly = shape.y + idx * lineHeight;
      if (bgStyle === 'none') {
        ctx.lineWidth = Math.max(3, Math.round(fontSize * 0.18));
        ctx.strokeStyle = isWhite ? 'rgba(24, 24, 27, 0.88)' : 'rgba(255, 255, 255, 0.92)';
        ctx.strokeText(line, shape.x, ly);
      }
      ctx.fillStyle = shape.color;
      ctx.fillText(line, shape.x, ly);
    });
  }

  ctx.restore();
}

function drawSelectionOverlay(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  strokeScale: number,
  imgPerCss: number
): void {
  const px = Math.max(1, imgPerCss);
  ctx.save();
  ctx.strokeStyle = '#3b82f6';
  ctx.lineWidth = 1.5 * px;
  ctx.setLineDash([5 * px, 4 * px]);

  if (shape.kind === 'rect' || shape.kind === 'highlighter' || shape.kind === 'text') {
    const b = getShapeBounds(ctx, shape, strokeScale);
    const pad = 3 * px;
    ctx.strokeRect(
      b.minX - pad,
      b.minY - pad,
      b.maxX - b.minX + pad * 2,
      b.maxY - b.minY + pad * 2
    );
  } else if (shape.kind === 'arrow' || shape.kind === 'line') {
    ctx.beginPath();
    ctx.moveTo(shape.x1, shape.y1);
    ctx.lineTo(shape.x2, shape.y2);
    ctx.stroke();
  }

  ctx.setLineDash([]);
  const handles = getShapeHandles(ctx, shape, strokeScale);
  const radius = 5.5 * px;
  for (const h of handles) {
    ctx.beginPath();
    ctx.arc(h.x, h.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 2 * px;
    ctx.strokeStyle = '#2563eb';
    ctx.stroke();
  }
  ctx.restore();
}

export const ImageAnnotatorModal: React.FC<ImageAnnotatorModalProps> = ({
  imageUrl,
  defaultShowShortcuts = true,
  onCancel,
  onSave,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const textInputRef = useRef<HTMLTextAreaElement | null>(null);
  const textSessionSeqRef = useRef(1);

  const initialPrefs = useMemo(() => loadAnnotatorPrefs(), []);

  const [tool, setTool] = useState<AnnotatorTool>('arrow');
  const [color, setColor] = useState<string>(initialPrefs.color);
  const [textBaseSize, setTextBaseSize] = useState<number>(initialPrefs.textBaseSize);
  const [strokeWeight, setStrokeWeight] = useState<StrokeWeight>(initialPrefs.strokeWeight);
  const [lineDashed, setLineDashed] = useState<boolean>(initialPrefs.lineDashed);
  const [rectFilled, setRectFilled] = useState<boolean>(initialPrefs.rectFilled);
  const [textBg, setTextBg] = useState<TextBgStyle>(initialPrefs.textBg);
  const [fontSizeMenuOpen, setFontSizeMenuOpen] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState<boolean>(defaultShowShortcuts);

  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [isPanning, setIsPanning] = useState(false);

  const [shapes, setShapes] = useState<Shape[]>([]);
  const [undoStack, setUndoStack] = useState<Shape[][]>([]);
  const [redoStack, setRedoStack] = useState<Shape[][]>([]);
  const [draftShape, setDraftShape] = useState<Shape | null>(null);
  const [fibExtDraft, setFibExtDraft] = useState<FibExtDraftState | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverCursor, setHoverCursor] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraftState | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  const shapesRef = useRef(shapes);
  shapesRef.current = shapes;
  const panRef = useRef(pan);
  panRef.current = pan;

  useEffect(() => {
    saveAnnotatorPrefs({
      color,
      textBaseSize,
      strokeWeight,
      lineDashed,
      rectFilled,
      textBg,
    });
  }, [color, textBaseSize, strokeWeight, lineDashed, rectFilled, textBg]);

  const hasUnsavedChanges =
    shapes.length > 0 || Boolean(textDraft && textDraft.value.trim().length > 0);

  const requestClose = useCallback(() => {
    if (saving) return;
    if (hasUnsavedChanges) {
      setConfirmDiscard(true);
      return;
    }
    onCancel();
  }, [saving, hasUnsavedChanges, onCancel]);

  const selectedShape = useMemo(
    () => (selectedId ? shapes.find((s) => s.id === selectedId) ?? null : null),
    [shapes, selectedId]
  );

  const activeColor = textDraft?.color ?? selectedShape?.color ?? color;
  const activeTextBaseSize =
    textDraft?.fontSize ??
    (selectedShape?.kind === 'text'
      ? (selectedShape.fontSize ?? DEFAULT_TEXT_BASE_SIZE)
      : textBaseSize);
  const activeTextBg: TextBgStyle =
    textDraft?.bgStyle ??
    (selectedShape?.kind === 'text' ? (selectedShape.bgStyle ?? 'none') : textBg);
  const activeStrokeWeight: StrokeWeight =
    selectedShape && selectedShape.kind !== 'text'
      ? (selectedShape.strokeWidth ?? 2)
      : strokeWeight;
  const activeLineDashed: boolean =
    selectedShape &&
    selectedShape.kind !== 'text' &&
    selectedShape.kind !== 'highlighter'
      ? Boolean(selectedShape.dashed)
      : lineDashed;
  const activeRectFilled: boolean =
    selectedShape?.kind === 'rect' ? Boolean(selectedShape.filled) : rectFilled;

  const pushHistory = useCallback((snapshot: Shape[]) => {
    setUndoStack((prev) => [...prev.slice(-49), snapshot]);
    setRedoStack([]);
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      const current = shapesRef.current;
      setRedoStack((r) => [...r.slice(-49), current]);
      setShapes(last);
      setSelectedId((cur) => (cur && last.some((s) => s.id === cur) ? cur : null));
      return prev.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1];
      const current = shapesRef.current;
      setUndoStack((u) => [...u.slice(-49), current]);
      setShapes(next);
      setSelectedId((cur) => (cur && next.some((s) => s.id === cur) ? cur : null));
      return prev.slice(0, -1);
    });
  }, []);

  const handleClearAll = useCallback(() => {
    const cur = shapesRef.current;
    if (cur.length === 0 && !textDraft && !fibExtDraft) return;
    if (cur.length > 0) {
      pushHistory(cur);
      setShapes([]);
    }
    setSelectedId(null);
    setTextDraft(null);
    setFibExtDraft(null);
    setFontSizeMenuOpen(false);
  }, [textDraft, fibExtDraft, pushHistory]);

  const handleZoomBy = useCallback((factor: number) => {
    setZoom((prev) => {
      const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((prev * factor).toFixed(2))));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }, []);

  const handleResetZoom = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    let alive = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!alive) return;
      imgRef.current = img;
      setLoaded(true);
    };
    img.src = imageUrl;
    return () => {
      alive = false;
    };
  }, [imageUrl]);

  const toImageCoords = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return null;
    const rect = canvas.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const imgX = ((clientX - rect.left) / rect.width) * canvas.width;
    const imgY = ((clientY - rect.top) / rect.height) * canvas.height;
    const imgPerCss = canvas.width / rect.width;
    return {
      imgX,
      imgY,
      cssX: clientX - stageRect.left,
      cssY: clientY - stageRect.top,
      stageWidth: stageRect.width,
      stageHeight: stageRect.height,
      imgPerCss,
    };
  }, []);

  const imgToStageCss = useCallback(
    (
      imgX: number,
      imgY: number,
      baseSize = DEFAULT_TEXT_BASE_SIZE,
      bgStyle: TextBgStyle = 'none'
    ) => {
      const canvas = canvasRef.current;
      const stage = stageRef.current;
      if (!canvas || !stage) {
        return {
          cssX: 16,
          cssY: 16,
          fontSize: 16,
          lineHeight: 21,
          padX: 5,
          padY: 2,
          borderRadius: 5,
          scaleX: 1,
        };
      }
      const rect = canvas.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      const scaleX = rect.width / canvas.width;
      const scaleY = rect.height / canvas.height;
      const strokeScale = getStrokeScale(canvas.width, canvas.height);
      const { fontSize, lineHeight } = getTextMetrics(strokeScale, baseSize);
      const hasBg = bgStyle !== 'none';
      const padX = hasBg ? Math.max(8, Math.round(fontSize * 0.36)) * scaleX : 5;
      const padY = hasBg ? Math.max(5, Math.round(fontSize * 0.22)) * scaleY : 2;
      const borderRadius = hasBg ? Math.max(6, Math.round(fontSize * 0.26)) * scaleX : 5;
      const borderCss = 1.5;
      const rawCssX = rect.left - stageRect.left + imgX * scaleX - padX - borderCss;
      const rawCssY = rect.top - stageRect.top + imgY * scaleY - padY - borderCss;
      const maxCssX = Math.max(4, stageRect.width - 120);
      const maxCssY = Math.max(4, stageRect.height - 40);
      return {
        cssX: Math.min(Math.max(4, rawCssX), maxCssX),
        cssY: Math.min(Math.max(4, rawCssY), maxCssY),
        fontSize: Math.max(8, Math.min(96, Number((fontSize * scaleX).toFixed(2)))),
        lineHeight: Math.max(10, Math.min(130, Number((lineHeight * scaleY).toFixed(2)))),
        padX: Number(padX.toFixed(2)),
        padY: Number(padY.toFixed(2)),
        borderRadius: Number(borderRadius.toFixed(2)),
        scaleX,
      };
    },
    []
  );

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    if (canvas.width !== img.naturalWidth || canvas.height !== img.naturalHeight) {
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);

    const strokeScale = getStrokeScale(canvas.width, canvas.height);
    const rect = canvas.getBoundingClientRect();
    const imgPerCss = rect.width > 0 ? canvas.width / rect.width : 1;

    for (const s of shapes) {
      if (textDraft?.editingId === s.id) continue;
      drawShape(ctx, s, strokeScale);
    }
    if (draftShape) drawShape(ctx, draftShape, strokeScale);

    if (fibExtDraft && fibExtDraft.points.length > 0) {
      const pts = fibExtDraft.points;
      const cur = fibExtDraft.cursor;
      if (pts.length === 2 && cur) {
        drawShape(
          ctx,
          {
            id: 'fib-ext-preview',
            kind: 'fib-ext',
            x1: pts[0].x,
            y1: pts[0].y,
            x2: pts[1].x,
            y2: pts[1].y,
            x3: cur.x,
            y3: cur.y,
            color: fibExtDraft.color,
            strokeWidth: fibExtDraft.strokeWidth,
            dashed: fibExtDraft.dashed,
          },
          strokeScale
        );
      } else if (pts.length === 1 && cur) {
        ctx.save();
        ctx.strokeStyle = fibExtDraft.color;
        ctx.globalAlpha = 0.78;
        ctx.lineWidth = Math.max(1.5, 2 * strokeScale * getStrokeMult(fibExtDraft.strokeWidth));
        ctx.setLineDash([7 * strokeScale, 5 * strokeScale]);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(cur.x, cur.y);
        ctx.stroke();
        ctx.restore();
      }
      const px = Math.max(1, imgPerCss);
      ctx.save();
      for (const p of pts) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 5 * px, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.lineWidth = 2 * px;
        ctx.strokeStyle = '#2563eb';
        ctx.stroke();
      }
      ctx.restore();
    }

    if (selectedId && !textDraft) {
      const sel = shapes.find((s) => s.id === selectedId);
      if (sel) drawSelectionOverlay(ctx, sel, strokeScale, imgPerCss);
    }
  }, [shapes, draftShape, fibExtDraft, selectedId, textDraft]);

  useEffect(() => {
    if (loaded) redraw();
  }, [loaded, redraw, zoom, pan]);

  const textSessionId = textDraft?.sessionId ?? null;
  useEffect(() => {
    if (textSessionId === null) return;
    const raf = requestAnimationFrame(() => {
      const el = textInputRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    });
    return () => cancelAnimationFrame(raf);
  }, [textSessionId]);

  const textDraftValue = textDraft?.value ?? '';
  const textDraftFontSize = textDraft?.fontSize ?? DEFAULT_TEXT_BASE_SIZE;
  const textDraftBgStyle = textDraft?.bgStyle ?? 'none';
  useEffect(() => {
    const el = textInputRef.current;
    if (!el || textSessionId === null) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [textDraftValue, textDraftFontSize, textDraftBgStyle, textSessionId, zoom]);

  useEffect(() => {
    const el = textInputRef.current;
    if (!el || textSessionId === null || typeof ResizeObserver === 'undefined') return;
    let lastWidth = el.offsetWidth;
    const observer = new ResizeObserver(() => {
      const w = el.offsetWidth;
      if (Math.abs(w - lastWidth) < 1) return;
      lastWidth = w;
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [textSessionId]);

  const getCommittedTextMaxWidth = useCallback((draft: TextDraftState): number | undefined => {
    const el = textInputRef.current;
    const canvas = canvasRef.current;
    if (el && canvas) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0) {
        const imgPerCss = canvas.width / rect.width;
        const computed = window.getComputedStyle(el);
        const padLeft = parseFloat(computed.paddingLeft) || 0;
        const padRight = parseFloat(computed.paddingRight) || 0;
        const innerCssWidth = Math.max(24, el.clientWidth - padLeft - padRight);
        return Math.max(48, innerCssWidth * imgPerCss);
      }
    }
    return draft.maxWidth;
  }, []);

  const applyTextDraftToShapes = useCallback(
    (
      draft: TextDraftState,
      currentShapes: Shape[]
    ): { nextShapes: Shape[]; nextSelectedId: string | null } => {
      const trimmed = draft.value.replace(/^\s+|\s+$/g, '');
      const committedMaxWidth = getCommittedTextMaxWidth(draft);
      if (draft.editingId) {
        if (!trimmed) {
          return {
            nextShapes: currentShapes.filter((s) => s.id !== draft.editingId),
            nextSelectedId: null,
          };
        }
        return {
          nextShapes: currentShapes.map((s) =>
            s.id === draft.editingId && s.kind === 'text'
              ? {
                  ...s,
                  text: trimmed,
                  color: draft.color,
                  fontSize: draft.fontSize,
                  bgStyle: draft.bgStyle,
                  ...(committedMaxWidth ? { maxWidth: committedMaxWidth } : {}),
                }
              : s
          ),
          nextSelectedId: draft.editingId,
        };
      }
      if (!trimmed) {
        return { nextShapes: currentShapes, nextSelectedId: null };
      }
      const newId = nextShapeId();
      return {
        nextShapes: [
          ...currentShapes,
          {
            id: newId,
            kind: 'text',
            x: draft.imgX,
            y: draft.imgY,
            text: trimmed,
            color: draft.color,
            fontSize: draft.fontSize,
            bgStyle: draft.bgStyle,
            ...(committedMaxWidth ? { maxWidth: committedMaxWidth } : {}),
          },
        ],
        nextSelectedId: newId,
      };
    },
    [getCommittedTextMaxWidth]
  );

  const commitTextDraft = useCallback(() => {
    if (!textDraft) return;
    const cur = shapesRef.current;
    const { nextShapes, nextSelectedId } = applyTextDraftToShapes(textDraft, cur);
    if (nextShapes !== cur) {
      pushHistory(cur);
      setShapes(nextShapes);
    }
    setSelectedId(nextSelectedId);
    setTextDraft(null);
    setFontSizeMenuOpen(false);
  }, [textDraft, applyTextDraftToShapes, pushHistory]);

  const openTextEditorForShape = useCallback(
    (shape: Extract<Shape, { kind: 'text' }>) => {
      const baseSize = shape.fontSize ?? DEFAULT_TEXT_BASE_SIZE;
      const bg = shape.bgStyle ?? 'none';
      const pos = imgToStageCss(shape.x, shape.y, baseSize, bg);
      const extraCssWidth = pos.padX * 2 + 3;
      const initialCssWidth = shape.maxWidth
        ? Math.max(72, Math.round(shape.maxWidth * pos.scaleX + extraCssWidth))
        : 220;
      textSessionSeqRef.current += 1;
      setSelectedId(shape.id);
      setTextBaseSize(baseSize);
      setTextBg(bg);
      setTextDraft({
        sessionId: textSessionSeqRef.current,
        editingId: shape.id,
        imgX: shape.x,
        imgY: shape.y,
        cssX: pos.cssX,
        cssY: pos.cssY,
        value: shape.text,
        color: shape.color,
        fontSize: baseSize,
        bgStyle: bg,
        maxWidth: shape.maxWidth,
        initialCssWidth,
      });
    },
    [imgToStageCss]
  );

  const handleDeleteSelected = useCallback(() => {
    if (!selectedId) return;
    const cur = shapesRef.current;
    if (!cur.some((s) => s.id === selectedId)) return;
    pushHistory(cur);
    setShapes(cur.filter((s) => s.id !== selectedId));
    setSelectedId(null);
  }, [selectedId, pushHistory]);

  const handleDuplicateSelected = useCallback(() => {
    if (!selectedId) return;
    const cur = shapesRef.current;
    const target = cur.find((s) => s.id === selectedId);
    if (!target) return;
    const canvas = canvasRef.current;
    const strokeScale = canvas ? getStrokeScale(canvas.width, canvas.height) : 1;
    const offset = Math.round(20 * strokeScale);
    const cloned = translateShape({ ...target, id: nextShapeId() }, offset, offset);
    pushHistory(cur);
    setShapes([...cur, cloned]);
    setSelectedId(cloned.id);
  }, [selectedId, pushHistory]);

  const handleColorSelect = useCallback(
    (nextColor: string) => {
      setColor(nextColor);
      if (fibExtDraft) {
        setFibExtDraft((prev) => (prev ? { ...prev, color: nextColor } : null));
      }
      if (textDraft) {
        setTextDraft((prev) => (prev ? { ...prev, color: nextColor } : null));
        return;
      }
      if (selectedId) {
        const cur = shapesRef.current;
        const target = cur.find((s) => s.id === selectedId);
        if (target && target.color !== nextColor) {
          pushHistory(cur);
          setShapes(cur.map((s) => (s.id === selectedId ? { ...s, color: nextColor } : s)));
        }
      }
    },
    [selectedId, textDraft, fibExtDraft, pushHistory]
  );

  const handleTextSizeSelect = useCallback(
    (rawSize: number) => {
      const nextBaseSize = Math.max(
        MIN_TEXT_BASE_SIZE,
        Math.min(MAX_TEXT_BASE_SIZE, Math.round(rawSize))
      );
      setTextBaseSize(nextBaseSize);
      if (textDraft) {
        setTextDraft((prev) => (prev ? { ...prev, fontSize: nextBaseSize } : null));
        return;
      }
      if (selectedId) {
        const cur = shapesRef.current;
        const target = cur.find((s) => s.id === selectedId);
        if (
          target &&
          target.kind === 'text' &&
          (target.fontSize ?? DEFAULT_TEXT_BASE_SIZE) !== nextBaseSize
        ) {
          pushHistory(cur);
          setShapes(
            cur.map((s) =>
              s.id === selectedId && s.kind === 'text' ? { ...s, fontSize: nextBaseSize } : s
            )
          );
        }
      }
    },
    [selectedId, textDraft, pushHistory]
  );

  const handleStepTextSize = useCallback(
    (delta: number) => {
      handleTextSizeSelect(activeTextBaseSize + delta);
    },
    [activeTextBaseSize, handleTextSizeSelect]
  );

  const handleTextBgSelect = useCallback(
    (nextBg: TextBgStyle) => {
      setTextBg(nextBg);
      if (textDraft) {
        setTextDraft((prev) => (prev ? { ...prev, bgStyle: nextBg } : null));
        return;
      }
      if (selectedId) {
        const cur = shapesRef.current;
        const target = cur.find((s) => s.id === selectedId);
        if (target && target.kind === 'text' && (target.bgStyle ?? 'none') !== nextBg) {
          pushHistory(cur);
          setShapes(
            cur.map((s) =>
              s.id === selectedId && s.kind === 'text' ? { ...s, bgStyle: nextBg } : s
            )
          );
        }
      }
    },
    [selectedId, textDraft, pushHistory]
  );

  const handleStrokeWeightSelect = useCallback(
    (nextWeight: StrokeWeight) => {
      setStrokeWeight(nextWeight);
      if (fibExtDraft) {
        setFibExtDraft((prev) => (prev ? { ...prev, strokeWidth: nextWeight } : null));
      }
      if (selectedId) {
        const cur = shapesRef.current;
        const target = cur.find((s) => s.id === selectedId);
        if (target && target.kind !== 'text' && (target.strokeWidth ?? 2) !== nextWeight) {
          pushHistory(cur);
          setShapes(
            cur.map((s) =>
              s.id === selectedId && s.kind !== 'text' ? { ...s, strokeWidth: nextWeight } : s
            )
          );
        }
      }
    },
    [selectedId, fibExtDraft, pushHistory]
  );

  const handleLineDashedToggle = useCallback(() => {
    const nextDashed = !activeLineDashed;
    setLineDashed(nextDashed);
    if (fibExtDraft) {
      setFibExtDraft((prev) => (prev ? { ...prev, dashed: nextDashed } : null));
    }
    if (selectedId) {
      const cur = shapesRef.current;
      const target = cur.find((s) => s.id === selectedId);
      if (
        target &&
        target.kind !== 'text' &&
        target.kind !== 'highlighter' &&
        Boolean(target.dashed) !== nextDashed
      ) {
        pushHistory(cur);
        setShapes(
          cur.map((s) =>
            s.id === selectedId && s.kind !== 'text' && s.kind !== 'highlighter'
              ? { ...s, dashed: nextDashed }
              : s
          )
        );
      }
    }
  }, [activeLineDashed, selectedId, fibExtDraft, pushHistory]);

  const handleRectFilledToggle = useCallback(() => {
    const nextFilled = !activeRectFilled;
    setRectFilled(nextFilled);
    if (selectedId) {
      const cur = shapesRef.current;
      const target = cur.find((s) => s.id === selectedId);
      if (target && target.kind === 'rect' && Boolean(target.filled) !== nextFilled) {
        pushHistory(cur);
        setShapes(
          cur.map((s) =>
            s.id === selectedId && s.kind === 'rect' ? { ...s, filled: nextFilled } : s
          )
        );
      }
    }
  }, [activeRectFilled, selectedId, pushHistory]);

  const handleConvertSelectedKind = useCallback(
    (targetKind: ConvertibleKind) => {
      if (!selectedId) return;
      const cur = shapesRef.current;
      const target = cur.find((s) => s.id === selectedId);
      if (!target || target.kind === targetKind) return;
      if (target.kind !== 'arrow' && target.kind !== 'line' && target.kind !== 'rect') return;
      pushHistory(cur);
      setShapes(cur.map((s) => (s.id === selectedId ? convertShapeKind(s, targetKind) : s)));
    },
    [selectedId, pushHistory]
  );

  const handleSave = useCallback(async () => {
    if (saving) return;
    const img = imgRef.current;
    if (!img) return;

    let finalShapes = shapesRef.current;
    if (textDraft) {
      const { nextShapes } = applyTextDraftToShapes(textDraft, finalShapes);
      finalShapes = nextShapes;
      setShapes(finalShapes);
      setTextDraft(null);
    }
    setFibExtDraft(null);
    setFontSizeMenuOpen(false);

    setSaving(true);
    try {
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = img.naturalWidth;
      exportCanvas.height = img.naturalHeight;
      const ctx = exportCanvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      const strokeScale = getStrokeScale(exportCanvas.width, exportCanvas.height);
      for (const s of finalShapes) {
        drawShape(ctx, s, strokeScale);
      }

      const blob = await new Promise<Blob | null>((resolve) =>
        exportCanvas.toBlob(resolve, 'image/png')
      );
      if (!blob) return;
      const file = new File([blob], `annotated-${Date.now()}.png`, {
        type: 'image/png',
      });
      await onSave(file);
    } finally {
      setSaving(false);
    }
  }, [saving, textDraft, applyTextDraftToShapes, onSave]);

  const switchTool = useCallback(
    (nextTool: AnnotatorTool) => {
      if (textDraft) commitTextDraft();
      setFibExtDraft(null);
      setFontSizeMenuOpen(false);
      setTool(nextTool);
    },
    [textDraft, commitTextDraft]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (confirmDiscard) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setConfirmDiscard(false);
        }
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      const lower = e.key.toLowerCase();

      if (mod && lower === 's') {
        e.preventDefault();
        void handleSave();
        return;
      }

      if (textDraft) return;

      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        setSpaceHeld(true);
        return;
      }

      if (e.key === 'Escape') {
        if (fontSizeMenuOpen) setFontSizeMenuOpen(false);
        else if (fibExtDraft) setFibExtDraft(null);
        else if (selectedId) setSelectedId(null);
        else requestClose();
      } else if (mod && lower === 'z' && e.shiftKey) {
        e.preventDefault();
        handleRedo();
      } else if (mod && lower === 'y') {
        e.preventDefault();
        handleRedo();
      } else if (mod && lower === 'z') {
        e.preventDefault();
        handleUndo();
      } else if (mod && lower === 'd' && selectedId) {
        e.preventDefault();
        handleDuplicateSelected();
      } else if (mod && e.key === '0') {
        e.preventDefault();
        handleResetZoom();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault();
        handleDeleteSelected();
      } else if (e.key === 'Enter' && selectedShape?.kind === 'text') {
        e.preventDefault();
        openTextEditorForShape(selectedShape);
      } else if (!mod && !e.altKey && (e.key === '?' || e.key === '？')) {
        e.preventDefault();
        setShowShortcuts((prev) => !prev);
      } else if (!mod && !e.altKey) {
        const toolMap: Record<string, AnnotatorTool> = {
          v: 'select',
          '1': 'select',
          a: 'arrow',
          '2': 'arrow',
          l: 'line',
          '3': 'line',
          r: 'rect',
          '4': 'rect',
          h: 'highlighter',
          '5': 'highlighter',
          m: 'fib-mm',
          '6': 'fib-mm',
          e: 'fib-ext',
          '7': 'fib-ext',
          t: 'text',
          '8': 'text',
        };
        const mapped = toolMap[lower];
        if (mapped) {
          e.preventDefault();
          switchTool(mapped);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpaceHeld(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    confirmDiscard,
    requestClose,
    textDraft,
    fontSizeMenuOpen,
    fibExtDraft,
    selectedId,
    selectedShape,
    handleUndo,
    handleRedo,
    handleDuplicateSelected,
    handleDeleteSelected,
    handleResetZoom,
    handleSave,
    openTextEditorForShape,
    switchTool,
  ]);

  const startPanStage = (startClientX: number, startClientY: number) => {
    const startPan = panRef.current;
    setIsPanning(true);
    const handleMove = (moveEvt: PointerEvent) => {
      setPan({
        x: startPan.x + (moveEvt.clientX - startClientX),
        y: startPan.y + (moveEvt.clientY - startClientY),
      });
    };
    const handleUp = () => {
      setIsPanning(false);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (textDraft) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    handleZoomBy(factor);
  };

  const startDragHandle = (
    shape: Shape,
    handleId: HandleId,
    strokeScale: number
  ) => {
    const snapshot = shapesRef.current;
    const origShape = shape;
    const ctx = canvasRef.current?.getContext('2d') ?? null;
    const origBounds = getShapeBounds(ctx, origShape, strokeScale);
    let mutated = false;

    const handleMove = (moveEvt: PointerEvent) => {
      const cur = toImageCoords(moveEvt.clientX, moveEvt.clientY);
      if (!cur) return;
      mutated = true;

      let updated: Shape = origShape;
      if (
        origShape.kind === 'arrow' ||
        origShape.kind === 'line' ||
        origShape.kind === 'fib-mm'
      ) {
        const useSnap = origShape.kind !== 'fib-mm' && moveEvt.shiftKey;
        if (handleId === 'start') {
          const snapped = snapEndpoint(
            origShape.x2,
            origShape.y2,
            cur.imgX,
            cur.imgY,
            useSnap
          );
          updated = { ...origShape, x1: snapped.x, y1: snapped.y };
        } else {
          const snapped = snapEndpoint(
            origShape.x1,
            origShape.y1,
            cur.imgX,
            cur.imgY,
            useSnap
          );
          updated = { ...origShape, x2: snapped.x, y2: snapped.y };
        }
      } else if (origShape.kind === 'fib-ext') {
        if (handleId === 'p1') {
          updated = { ...origShape, x1: cur.imgX, y1: cur.imgY };
        } else if (handleId === 'p2') {
          updated = { ...origShape, x2: cur.imgX, y2: cur.imgY };
        } else if (handleId === 'p3') {
          updated = { ...origShape, x3: cur.imgX, y3: cur.imgY };
        }
      } else if (origShape.kind === 'rect') {
        const x1 = handleId === 'nw' || handleId === 'sw' ? cur.imgX : origBounds.minX;
        const x2 = handleId === 'ne' || handleId === 'se' ? cur.imgX : origBounds.maxX;
        const y1 = handleId === 'nw' || handleId === 'ne' ? cur.imgY : origBounds.minY;
        const y2 = handleId === 'sw' || handleId === 'se' ? cur.imgY : origBounds.maxY;
        updated = {
          ...origShape,
          x: Math.min(x1, x2),
          y: Math.min(y1, y2),
          w: Math.max(8, Math.abs(x2 - x1)),
          h: Math.max(8, Math.abs(y2 - y1)),
        };
      } else if (origShape.kind === 'highlighter') {
        const oldW = Math.max(1, origBounds.maxX - origBounds.minX);
        const oldH = Math.max(1, origBounds.maxY - origBounds.minY);
        const anchorX = handleId === 'nw' || handleId === 'sw' ? origBounds.maxX : origBounds.minX;
        const anchorY = handleId === 'nw' || handleId === 'ne' ? origBounds.maxY : origBounds.minY;
        const newMinX = Math.min(anchorX, cur.imgX);
        const newMaxX = Math.max(anchorX, cur.imgX);
        const newMinY = Math.min(anchorY, cur.imgY);
        const newMaxY = Math.max(anchorY, cur.imgY);
        const newW = Math.max(12, newMaxX - newMinX);
        const newH = Math.max(12, newMaxY - newMinY);
        updated = {
          ...origShape,
          points: origShape.points.map((pt) => ({
            x: newMinX + ((pt.x - origBounds.minX) / oldW) * newW,
            y: newMinY + ((pt.y - origBounds.minY) / oldH) * newH,
          })),
        };
      } else if (origShape.kind === 'text') {
        const pad = Math.max(4, 4 * strokeScale);
        const { fontSize } = getTextMetrics(strokeScale, origShape.fontSize);
        const minTextW = Math.max(48, fontSize * 2);
        if (handleId === 'e') {
          const nextMaxW = Math.max(minTextW, cur.imgX - origShape.x);
          updated = { ...origShape, maxWidth: nextMaxW };
        } else if (handleId === 'w') {
          const rightEdge = origBounds.maxX - pad;
          const nextX = Math.min(rightEdge - minTextW, cur.imgX);
          const nextMaxW = Math.max(minTextW, rightEdge - nextX);
          updated = { ...origShape, x: nextX, maxWidth: nextMaxW };
        }
      }

      setShapes((prev) => prev.map((s) => (s.id === origShape.id ? updated : s)));
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      if (mutated) pushHistory(snapshot);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const startDragMoveShape = (
    shape: Shape,
    startImgX: number,
    startImgY: number
  ) => {
    const snapshot = shapesRef.current;
    const origShape = shape;
    let moved = false;

    const handleMove = (moveEvt: PointerEvent) => {
      const cur = toImageCoords(moveEvt.clientX, moveEvt.clientY);
      if (!cur) return;
      const dx = cur.imgX - startImgX;
      const dy = cur.imgY - startImgY;
      if (!moved && Math.hypot(dx, dy) < 2) return;
      moved = true;
      const updated = translateShape(origShape, dx, dy);
      setShapes((prev) => prev.map((s) => (s.id === origShape.id ? updated : s)));
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      if (moved) pushHistory(snapshot);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType !== 'mouse') return;
    if (spaceHeld || isPanning) return;
    const canvas = canvasRef.current;
    if (!canvas || textDraft) {
      if (hoverCursor) setHoverCursor(null);
      return;
    }
    const pt = toImageCoords(e.clientX, e.clientY);
    if (!pt) return;

    if (fibExtDraft) {
      setFibExtDraft((prev) =>
        prev ? { ...prev, cursor: { x: pt.imgX, y: pt.imgY } } : null
      );
      if (hoverCursor !== 'crosshair') setHoverCursor('crosshair');
      return;
    }

    const ctx = canvas.getContext('2d');
    const strokeScale = getStrokeScale(canvas.width, canvas.height);
    const handleRadius = Math.max(10 * pt.imgPerCss, 10 * strokeScale);

    if (selectedShape) {
      const h = hitTestHandle(ctx, selectedShape, pt.imgX, pt.imgY, strokeScale, handleRadius);
      if (h) {
        const cursor =
          h === 'w' || h === 'e'
            ? 'ew-resize'
            : h === 'nw' || h === 'se'
              ? 'nwse-resize'
              : h === 'ne' || h === 'sw'
                ? 'nesw-resize'
                : 'grab';
        if (hoverCursor !== cursor) setHoverCursor(cursor);
        return;
      }
      if (
        tool === 'select' &&
        hitTestShape(ctx, selectedShape, pt.imgX, pt.imgY, strokeScale, 8 * pt.imgPerCss, true)
      ) {
        if (hoverCursor !== 'move') setHoverCursor('move');
        return;
      }
    }

    if (tool === 'select') {
      const hit = findTopShapeAt(ctx, shapes, pt.imgX, pt.imgY, strokeScale, 8 * pt.imgPerCss);
      const next = hit ? 'move' : 'default';
      if (hoverCursor !== next) setHoverCursor(next);
      return;
    }

    if (hoverCursor !== null) setHoverCursor(null);
  };

  const handleCanvasDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || fibExtDraft || spaceHeld) return;
    const pt = toImageCoords(e.clientX, e.clientY);
    if (!pt) return;
    const ctx = canvas.getContext('2d');
    const strokeScale = getStrokeScale(canvas.width, canvas.height);
    const hit = findTopShapeAt(ctx, shapes, pt.imgX, pt.imgY, strokeScale, 8 * pt.imgPerCss);
    if (hit && hit.kind === 'text') {
      e.preventDefault();
      openTextEditorForShape(hit);
    }
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (fontSizeMenuOpen) {
      setFontSizeMenuOpen(false);
    }
    if (e.pointerType === 'mouse' && (e.button === 1 || (e.button === 0 && spaceHeld))) {
      e.preventDefault();
      startPanStage(e.clientX, e.clientY);
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (textDraft) {
      e.preventDefault();
      commitTextDraft();
      return;
    }
    const canvas = canvasRef.current;
    const pt = toImageCoords(e.clientX, e.clientY);
    if (!canvas || !pt) return;

    const isTouch = e.pointerType !== 'mouse';
    const ctx = canvas.getContext('2d');
    const strokeScale = getStrokeScale(canvas.width, canvas.height);
    const handleRadius = Math.max(
      (isTouch ? 20 : 10) * pt.imgPerCss,
      (isTouch ? 18 : 10) * strokeScale
    );
    const hitTol = (isTouch ? 16 : 8) * pt.imgPerCss;

    if (tool === 'fib-ext' && !fibExtDraft && selectedShape) {
      const hitHandle = hitTestHandle(
        ctx,
        selectedShape,
        pt.imgX,
        pt.imgY,
        strokeScale,
        handleRadius
      );
      if (hitHandle) {
        e.preventDefault();
        startDragHandle(selectedShape, hitHandle, strokeScale);
        return;
      }
    }

    if (tool === 'fib-ext') {
      e.preventDefault();
      const p = { x: pt.imgX, y: pt.imgY };
      if (!fibExtDraft) {
        setSelectedId(null);
        setFibExtDraft({
          points: [p],
          cursor: p,
          color,
          strokeWidth: strokeWeight,
          dashed: lineDashed,
        });
        return;
      }
      if (fibExtDraft.points.length === 1) {
        setFibExtDraft({
          ...fibExtDraft,
          points: [...fibExtDraft.points, p],
          cursor: p,
        });
        return;
      }
      const [p1, p2] = fibExtDraft.points;
      const newId = nextShapeId();
      const created: Shape = {
        id: newId,
        kind: 'fib-ext',
        x1: p1.x,
        y1: p1.y,
        x2: p2.x,
        y2: p2.y,
        x3: p.x,
        y3: p.y,
        color: fibExtDraft.color,
        strokeWidth: fibExtDraft.strokeWidth,
        dashed: fibExtDraft.dashed,
      };
      const cur = shapesRef.current;
      pushHistory(cur);
      setShapes([...cur, created]);
      setFibExtDraft(null);
      setSelectedId(newId);
      return;
    }

    if (selectedShape) {
      const hitHandle = hitTestHandle(
        ctx,
        selectedShape,
        pt.imgX,
        pt.imgY,
        strokeScale,
        handleRadius
      );
      if (hitHandle) {
        e.preventDefault();
        startDragHandle(selectedShape, hitHandle, strokeScale);
        return;
      }
    }

    if (tool === 'select') {
      e.preventDefault();
      const hit = findTopShapeAt(ctx, shapes, pt.imgX, pt.imgY, strokeScale, hitTol);
      if (hit) {
        setSelectedId(hit.id);
        setColor(hit.color);
        if (hit.kind === 'text') {
          setTextBaseSize(hit.fontSize ?? DEFAULT_TEXT_BASE_SIZE);
          setTextBg(hit.bgStyle ?? 'none');
        } else {
          setStrokeWeight(hit.strokeWidth ?? 2);
          if (hit.kind !== 'highlighter') {
            setLineDashed(Boolean(hit.dashed));
          }
          if (hit.kind === 'rect') {
            setRectFilled(Boolean(hit.filled));
          }
        }
        startDragMoveShape(hit, pt.imgX, pt.imgY);
      } else {
        setSelectedId(null);
      }
      return;
    }

    if (tool === 'text') {
      e.preventDefault();
      const hit = findTopShapeAt(ctx, shapes, pt.imgX, pt.imgY, strokeScale, hitTol);
      if (hit && hit.kind === 'text') {
        openTextEditorForShape(hit);
        return;
      }
      const pos = imgToStageCss(pt.imgX, pt.imgY, textBaseSize, textBg);
      const availCssWidth = Math.max(110, Math.floor(pt.stageWidth - pos.cssX - 12));
      const initialCssWidth = Math.min(220, availCssWidth);
      textSessionSeqRef.current += 1;
      setSelectedId(null);
      setTextDraft({
        sessionId: textSessionSeqRef.current,
        editingId: null,
        imgX: pt.imgX,
        imgY: pt.imgY,
        cssX: pos.cssX,
        cssY: pos.cssY,
        value: '',
        color,
        fontSize: textBaseSize,
        bgStyle: textBg,
        initialCssWidth,
      });
      return;
    }

    setSelectedId(null);
    const startX = pt.imgX;
    const startY = pt.imgY;
    const strokePoints: { x: number; y: number }[] = [{ x: startX, y: startY }];
    const drawColor = color;
    const drawWeight = strokeWeight;
    const drawDashed = lineDashed;
    const drawFilled = rectFilled;
    const draftId = nextShapeId();

    const handleMove = (moveEvt: PointerEvent) => {
      const cur = toImageCoords(moveEvt.clientX, moveEvt.clientY);
      if (!cur) return;
      if (tool === 'arrow') {
        const snapped = snapEndpoint(startX, startY, cur.imgX, cur.imgY, moveEvt.shiftKey);
        setDraftShape({
          id: draftId,
          kind: 'arrow',
          x1: startX,
          y1: startY,
          x2: snapped.x,
          y2: snapped.y,
          color: drawColor,
          strokeWidth: drawWeight,
          dashed: drawDashed,
        });
      } else if (tool === 'line') {
        const snapped = snapEndpoint(startX, startY, cur.imgX, cur.imgY, moveEvt.shiftKey);
        setDraftShape({
          id: draftId,
          kind: 'line',
          x1: startX,
          y1: startY,
          x2: snapped.x,
          y2: snapped.y,
          color: drawColor,
          strokeWidth: drawWeight,
          dashed: drawDashed,
        });
      } else if (tool === 'fib-mm') {
        setDraftShape({
          id: draftId,
          kind: 'fib-mm',
          x1: startX,
          y1: startY,
          x2: cur.imgX,
          y2: cur.imgY,
          color: drawColor,
          strokeWidth: drawWeight,
          dashed: drawDashed,
        });
      } else if (tool === 'highlighter') {
        const last = strokePoints[strokePoints.length - 1];
        if (Math.hypot(cur.imgX - last.x, cur.imgY - last.y) >= 3) {
          strokePoints.push({ x: cur.imgX, y: cur.imgY });
          setDraftShape({
            id: draftId,
            kind: 'highlighter',
            points: [...strokePoints],
            color: drawColor,
            strokeWidth: drawWeight,
          });
        }
      } else {
        setDraftShape({
          id: draftId,
          kind: 'rect',
          x: Math.min(startX, cur.imgX),
          y: Math.min(startY, cur.imgY),
          w: Math.abs(cur.imgX - startX),
          h: Math.abs(cur.imgY - startY),
          color: drawColor,
          strokeWidth: drawWeight,
          dashed: drawDashed,
          filled: drawFilled,
        });
      }
    };

    const handleUp = (upEvt: PointerEvent) => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      const end = toImageCoords(upEvt.clientX, upEvt.clientY);
      setDraftShape(null);
      if (!end) return;

      let created: Shape | null = null;
      if (tool === 'highlighter') {
        if (strokePoints.length >= 2) {
          created = {
            id: draftId,
            kind: 'highlighter',
            points: [...strokePoints],
            color: drawColor,
            strokeWidth: drawWeight,
          };
        }
      } else {
        const dist = Math.hypot(end.imgX - startX, end.imgY - startY);
        if (dist >= 6) {
          if (tool === 'arrow') {
            const snapped = snapEndpoint(startX, startY, end.imgX, end.imgY, upEvt.shiftKey);
            created = {
              id: draftId,
              kind: 'arrow',
              x1: startX,
              y1: startY,
              x2: snapped.x,
              y2: snapped.y,
              color: drawColor,
              strokeWidth: drawWeight,
              dashed: drawDashed,
            };
          } else if (tool === 'line') {
            const snapped = snapEndpoint(startX, startY, end.imgX, end.imgY, upEvt.shiftKey);
            created = {
              id: draftId,
              kind: 'line',
              x1: startX,
              y1: startY,
              x2: snapped.x,
              y2: snapped.y,
              color: drawColor,
              strokeWidth: drawWeight,
              dashed: drawDashed,
            };
          } else if (tool === 'fib-mm') {
            created = {
              id: draftId,
              kind: 'fib-mm',
              x1: startX,
              y1: startY,
              x2: end.imgX,
              y2: end.imgY,
              color: drawColor,
              strokeWidth: drawWeight,
              dashed: drawDashed,
            };
          } else {
            created = {
              id: draftId,
              kind: 'rect',
              x: Math.min(startX, end.imgX),
              y: Math.min(startY, end.imgY),
              w: Math.abs(end.imgX - startX),
              h: Math.abs(end.imgY - startY),
              color: drawColor,
              strokeWidth: drawWeight,
              dashed: drawDashed,
              filled: drawFilled,
            };
          }
        }
      }

      if (created) {
        const cur = shapesRef.current;
        pushHistory(cur);
        setShapes([...cur, created]);
        setSelectedId(created.id);
      }
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const canvasCursor = isPanning
    ? 'grabbing'
    : spaceHeld
      ? 'grab'
      : hoverCursor ??
        (tool === 'select' ? 'default' : tool === 'text' ? 'text' : 'crosshair');

  const textInputPos = textDraft
    ? imgToStageCss(textDraft.imgX, textDraft.imgY, textDraft.fontSize, textDraft.bgStyle)
    : null;
  const textInputFontSize = textInputPos?.fontSize ?? 15;

  const showTextSizeBar =
    Boolean(textDraft) || tool === 'text' || selectedShape?.kind === 'text';

  const showStrokeBar =
    !textDraft &&
    (selectedShape
      ? selectedShape.kind !== 'text'
      : tool !== 'select' && tool !== 'text');

  const showDashToggle =
    !textDraft &&
    (selectedShape
      ? selectedShape.kind !== 'text' && selectedShape.kind !== 'highlighter'
      : tool !== 'select' && tool !== 'text' && tool !== 'highlighter');

  const showRectFillToggle =
    !textDraft && (selectedShape ? selectedShape.kind === 'rect' : tool === 'rect');

  useEffect(() => {
    if (!showTextSizeBar) setFontSizeMenuOpen(false);
  }, [showTextSizeBar]);

  const showFibExtPrompt = tool === 'fib-ext' && !selectedShape && !textDraft;
  const showContextBar =
    Boolean(selectedShape && !textDraft) ||
    showTextSizeBar ||
    showStrokeBar ||
    showFibExtPrompt;

  return (
    <div
      className="img-annotator-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          if (fontSizeMenuOpen) setFontSizeMenuOpen(false);
          else if (textDraft) commitTextDraft();
          else if (fibExtDraft) setFibExtDraft(null);
          else requestClose();
        }
      }}
    >
      <div
        className="img-annotator-toolbar"
        onMouseDown={(e) => {
          e.stopPropagation();
          if (textDraft) e.preventDefault();
        }}
      >
        <button
          type="button"
          className={`img-annotator-btn ${tool === 'select' ? 'is-active' : ''}`}
          title="选择并移动、调整形状或换色 (V / 1)"
          onClick={() => switchTool('select')}
        >
          <MousePointer2 size={14} />
          <span>选择</span>
        </button>
        <button
          type="button"
          className={`img-annotator-btn ${tool === 'arrow' ? 'is-active' : ''}`}
          title="画箭头 (A / 2，按住 Shift 锁定角度)"
          onClick={() => switchTool('arrow')}
        >
          <ArrowUpRight size={15} />
          <span>箭头</span>
        </button>
        <button
          type="button"
          className={`img-annotator-btn ${tool === 'line' ? 'is-active' : ''}`}
          title="画线段 (L / 3，按住 Shift 锁定角度)"
          onClick={() => switchTool('line')}
        >
          <Minus size={15} />
          <span>线段</span>
        </button>
        <button
          type="button"
          className={`img-annotator-btn ${tool === 'rect' ? 'is-active' : ''}`}
          title="画矩形框 (R / 4)"
          onClick={() => switchTool('rect')}
        >
          <Square size={14} />
          <span>方框</span>
        </button>
        <button
          type="button"
          className={`img-annotator-btn ${tool === 'highlighter' ? 'is-active' : ''}`}
          title="半透明荧光笔 (H / 5)"
          onClick={() => switchTool('highlighter')}
        >
          <Highlighter size={14} />
          <span>荧光笔</span>
        </button>
        <button
          type="button"
          className={`img-annotator-btn ${tool === 'fib-mm' ? 'is-active' : ''}`}
          title="斐波那契等距目标 MM (M / 6)"
          onClick={() => switchTool('fib-mm')}
        >
          <Rows3 size={14} />
          <span>MM</span>
        </button>
        <button
          type="button"
          className={`img-annotator-btn ${tool === 'fib-ext' ? 'is-active' : ''}`}
          title="斐波那契扩展 AB=CD (E / 7)"
          onClick={() => switchTool('fib-ext')}
        >
          <Activity size={14} />
          <span>AB=CD</span>
        </button>
        <button
          type="button"
          className={`img-annotator-btn ${tool === 'text' ? 'is-active' : ''}`}
          title="添加或点击修改文字标注 (T / 8)"
          onClick={() => switchTool('text')}
        >
          <Type size={14} />
          <span>文字</span>
        </button>

        <span className="img-annotator-sep" />

        <div className="img-annotator-colors">
          {PALETTE.map((swatch) => (
            <button
              key={swatch.value}
              type="button"
              className={`img-annotator-swatch ${
                activeColor === swatch.value ? 'is-active' : ''
              } ${swatch.value === '#18181b' ? 'is-dark-swatch' : ''}`}
              style={{ background: swatch.value }}
              title={selectedShape || textDraft ? `将选中标注改为${swatch.name}色` : swatch.name}
              onClick={() => handleColorSelect(swatch.value)}
            />
          ))}
        </div>

        <span className="img-annotator-sep" />

        <div className="img-annotator-zoom-group">
          <button
            type="button"
            className="img-annotator-btn img-annotator-btn--icon"
            title="缩小画布（滚轮向下）"
            disabled={zoom <= MIN_ZOOM}
            onClick={() => handleZoomBy(1 / 1.2)}
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            className="img-annotator-btn img-annotator-zoom-val"
            title="点击复位 100% (⌘0)，按住空格可拖动画布"
            onClick={handleResetZoom}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="img-annotator-btn img-annotator-btn--icon"
            title="放大画布（滚轮向上）"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => handleZoomBy(1.2)}
          >
            <ZoomIn size={14} />
          </button>
        </div>

        <span className="img-annotator-sep" />

        <button
          type="button"
          className="img-annotator-btn img-annotator-btn--icon"
          title="撤销上一步 (⌘Z)"
          disabled={undoStack.length === 0}
          onClick={handleUndo}
        >
          <Undo2 size={14} />
        </button>

        <button
          type="button"
          className="img-annotator-btn img-annotator-btn--icon"
          title="重做 (⌘⇧Z)"
          disabled={redoStack.length === 0}
          onClick={handleRedo}
        >
          <Redo2 size={14} />
        </button>

        <button
          type="button"
          className="img-annotator-btn img-annotator-btn--icon"
          title="清空全部标注（可撤销）"
          disabled={shapes.length === 0 && !textDraft && !fibExtDraft}
          onClick={handleClearAll}
        >
          <Eraser size={14} />
        </button>

        <button
          type="button"
          className={`img-annotator-btn img-annotator-btn--icon img-annotator-shortcuts-toggle ${
            showShortcuts ? 'is-active' : ''
          }`}
          title="显示 / 隐藏快捷键说明 (?)"
          onClick={() => setShowShortcuts((prev) => !prev)}
        >
          <Keyboard size={14} />
        </button>

        <span className="img-annotator-sep" />

        <button
          type="button"
          className="img-annotator-btn"
          title="取消 (Esc)"
          onClick={requestClose}
        >
          <X size={14} />
          <span>取消</span>
        </button>

        <button
          type="button"
          className="img-annotator-btn img-annotator-btn--primary"
          title="保存标注 (⌘S)"
          disabled={saving || !loaded}
          onClick={() => void handleSave()}
        >
          <Check size={14} />
          <span>{saving ? '保存中…' : '保存标注'}</span>
        </button>
      </div>

      <div
        ref={stageRef}
        className="img-annotator-stage"
        onMouseDown={(e) => e.stopPropagation()}
        onWheel={handleStageWheel}
      >
        <div
          className="img-annotator-viewport"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }}
        >
          <canvas
            ref={canvasRef}
            className="img-annotator-canvas"
            style={{ cursor: canvasCursor, touchAction: 'none' }}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onDoubleClick={handleCanvasDoubleClick}
          />
        </div>
        {textDraft && textInputPos && (
          <textarea
            ref={textInputRef}
            className={`img-annotator-text-input ${
              textDraft.bgStyle === 'light'
                ? 'is-bg-light'
                : textDraft.bgStyle === 'dark'
                  ? 'is-bg-dark'
                  : textDraft.color.toLowerCase() === '#ffffff'
                    ? 'is-light-text'
                    : ''
            }`}
            style={{
              left: `${textInputPos.cssX}px`,
              top: `${textInputPos.cssY}px`,
              width: `${textDraft.initialCssWidth}px`,
              color: textDraft.color,
              fontSize: `${textInputFontSize}px`,
              lineHeight: `${textInputPos.lineHeight}px`,
              padding: `${textInputPos.padY}px ${textInputPos.padX}px`,
              borderRadius: `${textInputPos.borderRadius}px`,
            }}
            rows={1}
            placeholder="输入文字（可拖右下角调宽）"
            value={textDraft.value}
            onMouseDown={(e) => e.stopPropagation()}
            onChange={(e) =>
              setTextDraft((prev) => (prev ? { ...prev, value: e.target.value } : null))
            }
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                commitTextDraft();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                if (fontSizeMenuOpen) setFontSizeMenuOpen(false);
                else setTextDraft(null);
              }
            }}
          />
        )}
      </div>

      {showShortcuts && (
        <aside
          className="img-annotator-shortcuts"
          aria-label="快捷键说明"
          onMouseDown={(e) => {
            e.stopPropagation();
            if (textDraft) e.preventDefault();
          }}
        >
          <div className="img-annotator-shortcuts__header">
            <span className="img-annotator-shortcuts__title">
              <Keyboard size={13} />
              <span>快捷键</span>
            </span>
            <button
              type="button"
              className="img-annotator-shortcuts__close"
              title="收起（可在阅读设置中关闭默认显示）"
              onClick={() => setShowShortcuts(false)}
            >
              <X size={12} />
            </button>
          </div>
          <div className="img-annotator-shortcuts__body">
            {SHORTCUT_GROUPS.map((group) => (
              <div key={group.title} className="img-annotator-shortcuts__group">
                <div className="img-annotator-shortcuts__group-title">{group.title}</div>
                {group.items.map((item) => (
                  <div key={item.keys} className="img-annotator-shortcuts__row">
                    <span className="img-annotator-shortcuts__desc">{item.desc}</span>
                    <kbd className="img-annotator-shortcuts__kbd">{item.keys}</kbd>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </aside>
      )}

      {showTextSizeBar && fontSizeMenuOpen && (
        <div
          className="img-annotator-size-popover"
          onMouseDown={(e) => {
            e.stopPropagation();
            if (textDraft) e.preventDefault();
          }}
        >
          {TEXT_FONT_SIZES.map((size) => (
            <button
              key={size}
              type="button"
              className={`img-annotator-size-option ${
                activeTextBaseSize === size ? 'is-active' : ''
              }`}
              onClick={() => {
                handleTextSizeSelect(size);
                setFontSizeMenuOpen(false);
              }}
            >
              {size}
            </button>
          ))}
        </div>
      )}

      {showContextBar && (
        <div
          className="img-annotator-selection-bar"
          onMouseDown={(e) => {
            e.stopPropagation();
            if (textDraft) e.preventDefault();
          }}
        >
          {showFibExtPrompt && (
            <>
              <span className="img-annotator-selection-hint">
                {!fibExtDraft
                  ? 'AB=CD：依次点击 A、B、C 三点'
                  : fibExtDraft.points.length === 1
                    ? '已定 A 点，请点击 B 点'
                    : '已定 A、B 点，请点击 C 点完成投射'}
              </span>
              <span className="img-annotator-sep" />
            </>
          )}

          {showStrokeBar && (
            <>
              <span className="img-annotator-selection-label">线宽</span>
              <div className="img-annotator-pill-group">
                {STROKE_WEIGHTS.map((w) => (
                  <button
                    key={w.value}
                    type="button"
                    className={`img-annotator-btn img-annotator-btn--compact ${
                      activeStrokeWeight === w.value ? 'is-active' : ''
                    }`}
                    onClick={() => handleStrokeWeightSelect(w.value)}
                  >
                    <span>{w.label}</span>
                  </button>
                ))}
              </div>
              {showDashToggle && (
                <button
                  type="button"
                  className={`img-annotator-btn img-annotator-btn--compact ${
                    activeLineDashed ? 'is-active' : ''
                  }`}
                  title="切换实线 / 虚线"
                  onClick={handleLineDashedToggle}
                >
                  <span>虚线</span>
                </button>
              )}
              {showRectFillToggle && (
                <button
                  type="button"
                  className={`img-annotator-btn img-annotator-btn--compact ${
                    activeRectFilled ? 'is-active' : ''
                  }`}
                  title="切换方框半透明填充"
                  onClick={handleRectFilledToggle}
                >
                  <span>填充</span>
                </button>
              )}
              {selectedShape && <span className="img-annotator-sep" />}
            </>
          )}

          {showTextSizeBar && (
            <>
              <span className="img-annotator-selection-label">字号</span>
              <div className="img-annotator-size-stepper">
                <button
                  type="button"
                  className="img-annotator-btn img-annotator-btn--compact img-annotator-size-step"
                  title="减小字号"
                  disabled={activeTextBaseSize <= MIN_TEXT_BASE_SIZE}
                  onClick={() => handleStepTextSize(-TEXT_SIZE_STEP)}
                >
                  <Minus size={12} />
                </button>
                <button
                  type="button"
                  className={`img-annotator-btn img-annotator-btn--compact img-annotator-size-trigger ${
                    fontSizeMenuOpen ? 'is-active' : ''
                  }`}
                  title="选择字号"
                  onClick={() => setFontSizeMenuOpen((prev) => !prev)}
                >
                  <span>{activeTextBaseSize}</span>
                  <ChevronUp
                    size={12}
                    className={`img-annotator-size-caret ${fontSizeMenuOpen ? 'is-open' : ''}`}
                  />
                </button>
                <button
                  type="button"
                  className="img-annotator-btn img-annotator-btn--compact img-annotator-size-step"
                  title="增大字号"
                  disabled={activeTextBaseSize >= MAX_TEXT_BASE_SIZE}
                  onClick={() => handleStepTextSize(TEXT_SIZE_STEP)}
                >
                  <Plus size={12} />
                </button>
              </div>

              <span className="img-annotator-sep" />
              <span className="img-annotator-selection-label">底色</span>
              <div className="img-annotator-pill-group">
                {TEXT_BG_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`img-annotator-btn img-annotator-btn--compact ${
                      activeTextBg === opt.value ? 'is-active' : ''
                    }`}
                    onClick={() => handleTextBgSelect(opt.value)}
                  >
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>

              {(selectedShape && !textDraft) || textDraft ? (
                <span className="img-annotator-sep" />
              ) : null}
            </>
          )}

          {textDraft && (
            <>
              <button
                type="button"
                className="img-annotator-btn img-annotator-btn--compact img-annotator-btn--primary"
                title="完成文字输入 (⌘+Enter)"
                onClick={commitTextDraft}
              >
                <Check size={12} />
                <span>完成</span>
              </button>
              <span className="img-annotator-selection-hint">
                拖右下角调宽 · Enter 换行 · ⌘+Enter 确认
              </span>
            </>
          )}

          {selectedShape && !textDraft && (
            <>
              {(selectedShape.kind === 'arrow' ||
                selectedShape.kind === 'line' ||
                selectedShape.kind === 'rect') && (
                <>
                  <span className="img-annotator-selection-label">形状</span>
                  <button
                    type="button"
                    className={`img-annotator-btn img-annotator-btn--compact ${
                      selectedShape.kind === 'arrow' ? 'is-active' : ''
                    }`}
                    onClick={() => handleConvertSelectedKind('arrow')}
                  >
                    <ArrowUpRight size={13} />
                    <span>箭头</span>
                  </button>
                  <button
                    type="button"
                    className={`img-annotator-btn img-annotator-btn--compact ${
                      selectedShape.kind === 'line' ? 'is-active' : ''
                    }`}
                    onClick={() => handleConvertSelectedKind('line')}
                  >
                    <Minus size={13} />
                    <span>线段</span>
                  </button>
                  <button
                    type="button"
                    className={`img-annotator-btn img-annotator-btn--compact ${
                      selectedShape.kind === 'rect' ? 'is-active' : ''
                    }`}
                    onClick={() => handleConvertSelectedKind('rect')}
                  >
                    <Square size={12} />
                    <span>方框</span>
                  </button>
                  <span className="img-annotator-sep" />
                </>
              )}

              {selectedShape.kind === 'text' && (
                <>
                  <button
                    type="button"
                    className="img-annotator-btn img-annotator-btn--compact"
                    onClick={() => openTextEditorForShape(selectedShape)}
                  >
                    <Pencil size={12} />
                    <span>编辑</span>
                  </button>
                  <span className="img-annotator-sep" />
                </>
              )}

              <button
                type="button"
                className="img-annotator-btn img-annotator-btn--compact"
                title="复制选中标注 (⌘D)"
                onClick={handleDuplicateSelected}
              >
                <Copy size={12} />
                <span>复制</span>
              </button>

              <button
                type="button"
                className="img-annotator-btn img-annotator-btn--compact img-annotator-btn--danger"
                title="删除选中标注 (Delete)"
                onClick={handleDeleteSelected}
              >
                <Trash2 size={13} />
                <span>删除</span>
              </button>
            </>
          )}
        </div>
      )}

      {confirmDiscard && (
        <div
          className="img-annotator-confirm-backdrop"
          onMouseDown={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) setConfirmDiscard(false);
          }}
        >
          <div
            className="confirm-dialog"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <h2>放弃未保存的标注？</h2>
            <p>当前图片还有未保存的标注，直接离开会丢失这些修改。</p>
            <div className="confirm-dialog__actions">
              <button
                type="button"
                className="confirm-dialog__cancel"
                onClick={() => setConfirmDiscard(false)}
              >
                继续编辑
              </button>
              <button
                type="button"
                className="confirm-dialog__danger"
                onClick={() => {
                  setConfirmDiscard(false);
                  onCancel();
                }}
              >
                放弃离开
              </button>
              <button
                type="button"
                className="img-annotator-confirm-primary"
                disabled={saving || !loaded}
                onClick={() => {
                  setConfirmDiscard(false);
                  void handleSave();
                }}
              >
                保存并离开
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
