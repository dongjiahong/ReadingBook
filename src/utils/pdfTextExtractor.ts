import { invoke } from '@tauri-apps/api/core';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PdfSource } from '../components/PdfBookPane';
import type { BookParagraph } from '../types';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

class ExtractDiskRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly path: string;

  constructor(path: string, size: number) {
    super(size, new Uint8Array(), false);
    this.path = path;
  }

  requestDataRange(begin: number, end: number): void {
    void invoke<ArrayBuffer>('read_book_range', {
      path: this.path,
      offset: begin,
      length: end - begin,
    })
      .then((buffer) => this.onDataRange(begin, new Uint8Array(buffer)))
      .catch(() => {
        this.onDataRange(begin, new Uint8Array());
      });
  }

  abort(): void {}
}

const pdfParagraphCache = new Map<string, BookParagraph[]>();

function cacheKeyFor(bookId: string, source: PdfSource): string {
  return source.kind === 'disk'
    ? `${bookId}::${source.path}::${source.size}`
    : `${bookId}::file::${source.file.size}`;
}

/**
 * 清理 PDF 文本层常见碎片：合并断词连字符、压缩多余空格，尽量还原自然语流。
 */
function normalizePdfPageText(items: unknown[]): string {
  let out = '';
  let lastY: number | null = null;

  for (const raw of items) {
    if (!raw || typeof raw !== 'object' || !('str' in raw)) continue;
    const item = raw as { str: string; hasEOL?: boolean; transform?: number[] };
    const str = item.str;
    if (!str) continue;

    const y = Array.isArray(item.transform) ? item.transform[5] : null;
    const lineBreak =
      Boolean(item.hasEOL) ||
      (lastY !== null && y !== null && Math.abs(y - lastY) > 6);

    if (lineBreak && out.length > 0) {
      if (out.endsWith('-')) {
        // 英文行尾断词连字符直接拼接
        out = out.slice(0, -1);
      } else if (/[。！？；.!?\n]$/.test(out)) {
        out += '\n';
      } else if (/[\u4e00-\u9fa5]$/.test(out) && /^[\u4e00-\u9fa5]/.test(str)) {
        // 中文跨行不插空格
      } else if (!out.endsWith(' ') && !out.endsWith('\n')) {
        out += ' ';
      }
    }

    out += str;
    if (y !== null) lastY = y;
  }

  return out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface PdfExtractProgress {
  done: number;
  total: number;
}

/**
 * 按页异步提取 PDF 文字层组装为 BookParagraph[]（id 为 `pdf-page-${pageNum}`），
 * 供听书引擎直接复用。结果按 bookId 缓存于内存，重复开启秒级命中。
 */
export async function extractPdfParagraphsForTts(
  bookId: string,
  source: PdfSource,
  options?: {
    signal?: AbortSignal;
    onProgress?: (progress: PdfExtractProgress) => void;
  }
): Promise<BookParagraph[]> {
  const key = cacheKeyFor(bookId, source);
  const cached = pdfParagraphCache.get(key);
  if (cached) return cached;

  const loadingTask =
    source.kind === 'disk'
      ? pdfjsLib.getDocument({
          range: new ExtractDiskRangeTransport(source.path, source.size),
          disableStream: true,
          disableAutoFetch: true,
        })
      : pdfjsLib.getDocument({ data: await source.file.arrayBuffer() });

  try {
    const doc = await loadingTask.promise;
    const total = doc.numPages;
    const paragraphs: BookParagraph[] = [];

    for (let pageNo = 1; pageNo <= total; pageNo += 1) {
      if (options?.signal?.aborted) {
        return [];
      }
      const page = await doc.getPage(pageNo);
      try {
        const textContent = await page.getTextContent();
        const cleaned = normalizePdfPageText(textContent.items as unknown[]);
        if (cleaned) {
          paragraphs.push({
            id: `pdf-page-${pageNo}`,
            type: 'prose',
            text: cleaned,
          });
        }
      } finally {
        try {
          page.cleanup();
        } catch {
          // ignore
        }
      }
      if (pageNo === 1 || pageNo % 5 === 0 || pageNo === total) {
        options?.onProgress?.({ done: pageNo, total });
      }
    }

    if (!options?.signal?.aborted) {
      pdfParagraphCache.set(key, paragraphs);
    }
    return paragraphs;
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}
