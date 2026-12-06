import {
  BaseDirectory,
  exists,
  mkdir,
  readTextFile,
  remove,
  writeTextFile,
} from '@tauri-apps/plugin-fs';
import { isDesktop } from '../services/library';
import type { ParsedEpubBook } from './epubLoader';

const CACHE_DIR = 'cache';
const CACHE_VERSION = 1;
const MEMORY_LRU_LIMIT = 3;

interface CachedEpubPayload {
  version: number;
  fileSha256: string;
  book: ParsedEpubBook;
}

const memoryLru = new Map<string, CachedEpubPayload>();

function cacheKey(bookId: string, fileSha256: string | null | undefined): string {
  return `${bookId}::${fileSha256 ?? ''}`;
}

function cachePathFor(bookId: string): string {
  const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${CACHE_DIR}/${safeId}.parsed.v${CACHE_VERSION}.json`;
}

function putMemoryLru(key: string, payload: CachedEpubPayload): void {
  if (memoryLru.has(key)) {
    memoryLru.delete(key);
  }
  memoryLru.set(key, payload);
  while (memoryLru.size > MEMORY_LRU_LIMIT) {
    const oldest = memoryLru.keys().next().value;
    if (oldest !== undefined) memoryLru.delete(oldest);
    else break;
  }
}

function isValidParsedBook(raw: unknown): raw is ParsedEpubBook {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Partial<ParsedEpubBook>;
  return (
    typeof candidate.title === 'string' &&
    typeof candidate.author === 'string' &&
    Array.isArray(candidate.paragraphs) &&
    candidate.paragraphs.length > 0 &&
    Array.isArray(candidate.toc)
  );
}

/**
 * 读取已缓存的 EPUB 解析结果（内存 LRU -> 磁盘 JSON 缓存），未命中时执行 parseFn
 * 并在后台异步落盘，避免每次打开大体积 EPUB 都重新解压和 DOMParser 全量解析。
 */
export async function loadParsedEpubCached(
  bookId: string,
  fileSha256: string | null | undefined,
  parseFn: () => Promise<ParsedEpubBook>
): Promise<ParsedEpubBook> {
  const sha = fileSha256 ?? '';
  const memKey = cacheKey(bookId, sha);

  // 1. 内存 LRU 命中：切回书架再打开 0ms 瞬开
  const memHit = memoryLru.get(memKey);
  if (memHit && memHit.version === CACHE_VERSION && memHit.fileSha256 === sha) {
    putMemoryLru(memKey, memHit);
    return memHit.book;
  }

  // 2. 桌面/移动端磁盘持久化缓存命中
  if (isDesktop()) {
    const path = cachePathFor(bookId);
    try {
      const ok = await exists(path, { baseDir: BaseDirectory.AppData });
      if (ok) {
        const raw = await readTextFile(path, { baseDir: BaseDirectory.AppData });
        const parsed = JSON.parse(raw) as Partial<CachedEpubPayload>;
        if (
          parsed &&
          parsed.version === CACHE_VERSION &&
          (parsed.fileSha256 ?? '') === sha &&
          isValidParsedBook(parsed.book)
        ) {
          const payload: CachedEpubPayload = {
            version: CACHE_VERSION,
            fileSha256: sha,
            book: parsed.book,
          };
          putMemoryLru(memKey, payload);
          return parsed.book;
        }
      }
    } catch {
      // 缓存损坏或格式变化时静默回退到实时解析
    }
  }

  // 3. 实时解析并异步写回缓存（不阻塞首屏渲染）
  const parsedBook = await parseFn();
  const payload: CachedEpubPayload = {
    version: CACHE_VERSION,
    fileSha256: sha,
    book: parsedBook,
  };
  putMemoryLru(memKey, payload);

  if (isDesktop()) {
    void (async () => {
      try {
        await mkdir(CACHE_DIR, { baseDir: BaseDirectory.AppData, recursive: true });
        await writeTextFile(cachePathFor(bookId), JSON.stringify(payload), {
          baseDir: BaseDirectory.AppData,
        });
      } catch (err) {
        console.warn('写入 EPUB 解析缓存失败', err);
      }
    })();
  }

  return parsedBook;
}

export async function invalidateEpubParseCache(bookId: string): Promise<void> {
  for (const key of Array.from(memoryLru.keys())) {
    if (key.startsWith(`${bookId}::`)) {
      memoryLru.delete(key);
    }
  }
  if (!isDesktop()) return;
  try {
    const path = cachePathFor(bookId);
    if (await exists(path, { baseDir: BaseDirectory.AppData })) {
      await remove(path, { baseDir: BaseDirectory.AppData });
    }
  } catch {
    // ignore cleanup failure
  }
}
