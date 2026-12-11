import React from 'react';
import { Link2 } from 'lucide-react';
import type { NoteRefTarget } from '../utils/noteMarkdown';

interface NoteMarkdownPreviewProps {
  content: string;
  onJumpRef?: (ref: NoteRefTarget) => void;
  onTagClick?: (tag: string) => void;
  emptyPlaceholder?: string;
}

const INLINE_TOKEN_RE =
  /(\[\[(?:card|anchor|para):[^|\]]+(?:\|[^\]]*)?\]\]|\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|#[\w\u4e00-\u9fa5/-]+)/g;

function renderInline(
  text: string,
  onJumpRef?: (ref: NoteRefTarget) => void,
  onTagClick?: (tag: string) => void
): React.ReactNode[] {
  const parts = text.split(INLINE_TOKEN_RE);
  return parts.map((part, idx) => {
    if (!part) return null;

    if (part.startsWith('[[') && part.endsWith(']]')) {
      const inner = part.slice(2, -2);
      const colonIdx = inner.indexOf(':');
      if (colonIdx > 0) {
        const rawKind = inner.slice(0, colonIdx);
        const rest = inner.slice(colonIdx + 1);
        const pipeIdx = rest.indexOf('|');
        const id = pipeIdx >= 0 ? rest.slice(0, pipeIdx) : rest;
        const label = (pipeIdx >= 0 ? rest.slice(pipeIdx + 1) : '').trim() || '定位原文';
        if ((rawKind === 'card' || rawKind === 'anchor' || rawKind === 'para') && id) {
          const kindLabel =
            rawKind === 'card' ? '批注卡片' : rawKind === 'para' ? '正文原文' : '划线原文';
          return (
            <button
              key={idx}
              type="button"
              className="note-md-ref-pill"
              title={`点击跳回${kindLabel}：${label}`}
              onClick={(e) => {
                e.stopPropagation();
                onJumpRef?.({ kind: rawKind, id, label });
              }}
            >
              <Link2 size={11} />
              <span>{label}</span>
            </button>
          );
        }
      }
    }

    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={idx}>{part.slice(1, -1)}</em>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={idx} className="note-md-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('#') && part.length > 1) {
      return (
        <button
          key={idx}
          type="button"
          className="anno-md-tag"
          onClick={(e) => {
            e.stopPropagation();
            onTagClick?.(part);
          }}
        >
          {part}
        </button>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const NoteMarkdownPreview: React.FC<NoteMarkdownPreviewProps> = ({
  content,
  onJumpRef,
  onTagClick,
  emptyPlaceholder = '暂无内容，切换到编辑模式开始记录…',
}) => {
  if (!content.trim()) {
    return <div className="note-md-empty">{emptyPlaceholder}</div>;
  }

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(
        <pre key={`code-${i}`} className="note-md-pre">
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${i}`} className="note-md-hr" />);
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const cls = `note-md-h note-md-h${level}`;
      blocks.push(
        <div key={`h-${i}`} className={cls}>
          {renderInline(text, onJumpRef, onTagClick)}
        </div>
      );
      i += 1;
      continue;
    }

    // Blockquote (group consecutive > lines)
    if (line.trimStart().startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith('>')) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote key={`q-${i}`} className="note-md-quote">
          {quoteLines.map((ql, qIdx) => (
            <div key={qIdx}>{renderInline(ql, onJumpRef, onTagClick)}</div>
          ))}
        </blockquote>
      );
      continue;
    }

    // Unordered or task list
    const ulMatch = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (ulMatch) {
      const items: { indent: number; checked?: boolean; text: string }[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)[-*+]\s+(.*)$/);
        if (!m) break;
        const indent = Math.min(3, Math.floor(m[1].length / 2));
        const taskMatch = m[2].match(/^\[( |x|X)\]\s+(.*)$/);
        if (taskMatch) {
          items.push({
            indent,
            checked: taskMatch[1].toLowerCase() === 'x',
            text: taskMatch[2],
          });
        } else {
          items.push({ indent, text: m[2] });
        }
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="note-md-ul">
          {items.map((item, idx) => (
            <li
              key={idx}
              className={`note-md-li ${item.checked !== undefined ? 'is-task' : ''} ${item.checked ? 'is-checked' : ''}`}
              style={{ marginLeft: `${item.indent * 16}px` }}
            >
              {item.checked !== undefined && (
                <span className="note-md-checkbox" aria-hidden="true">
                  {item.checked ? '✓' : ''}
                </span>
              )}
              <span>{renderInline(item.text, onJumpRef, onTagClick)}</span>
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    const olMatch = line.match(/^(\s*)(\d+)\.\s+(.*)$/);
    if (olMatch) {
      const items: { num: string; text: string }[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)(\d+)\.\s+(.*)$/);
        if (!m) break;
        items.push({ num: m[2], text: m[3] });
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="note-md-ol">
          {items.map((item, idx) => (
            <li key={idx} className="note-md-li">
              {renderInline(item.text, onJumpRef, onTagClick)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Regular paragraph (group consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !lines[i].trimStart().startsWith('>') &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={`p-${i}`} className="note-md-p">
        {paraLines.map((pl, pIdx) => (
          <React.Fragment key={pIdx}>
            {pIdx > 0 && <br />}
            {renderInline(pl, onJumpRef, onTagClick)}
          </React.Fragment>
        ))}
      </p>
    );
  }

  return <div className="note-md-preview">{blocks}</div>;
};
