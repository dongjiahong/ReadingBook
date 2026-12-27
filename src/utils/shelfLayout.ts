import type { BookRecord } from '../types';

export interface ShelfGroup {
  id: string;
  name: string;
  bookIds: string[];
}

export interface ShelfLayout {
  groups: ShelfGroup[];
  ungroupedOrder: string[];
}

const SHELF_LAYOUT_STORAGE_KEY = 'readingbook.shelfLayout.v1';

export const UNGROUPED_ID = '__ungrouped__';

export function loadShelfLayout(): ShelfLayout {
  try {
    const raw = window.localStorage.getItem(SHELF_LAYOUT_STORAGE_KEY);
    if (!raw) return { groups: [], ungroupedOrder: [] };
    const parsed = JSON.parse(raw) as Partial<ShelfLayout>;
    const groups: ShelfGroup[] = Array.isArray(parsed.groups)
      ? parsed.groups
          .filter(
            (g): g is ShelfGroup =>
              Boolean(g && typeof g.id === 'string' && typeof g.name === 'string')
          )
          .map((g) => ({
            id: g.id,
            name: g.name.trim() || '未命名分组',
            bookIds: Array.isArray(g.bookIds)
              ? g.bookIds.filter((id): id is string => typeof id === 'string')
              : [],
          }))
      : [];
    const ungroupedOrder = Array.isArray(parsed.ungroupedOrder)
      ? parsed.ungroupedOrder.filter((id): id is string => typeof id === 'string')
      : [];
    return { groups, ungroupedOrder };
  } catch {
    return { groups: [], ungroupedOrder: [] };
  }
}

export function saveShelfLayout(layout: ShelfLayout): void {
  try {
    window.localStorage.setItem(SHELF_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // ignore storage quota errors
  }
}

export function createShelfGroup(layout: ShelfLayout, name: string): {
  layout: ShelfLayout;
  group: ShelfGroup;
} {
  const trimmed = name.trim() || '新分组';
  const id = `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const group: ShelfGroup = { id, name: trimmed, bookIds: [] };
  return {
    group,
    layout: {
      ...layout,
      groups: [...layout.groups, group],
    },
  };
}

export function renameShelfGroup(
  layout: ShelfLayout,
  groupId: string,
  name: string
): ShelfLayout {
  const trimmed = name.trim();
  if (!trimmed) return layout;
  return {
    ...layout,
    groups: layout.groups.map((g) => (g.id === groupId ? { ...g, name: trimmed } : g)),
  };
}

export function deleteShelfGroup(layout: ShelfLayout, groupId: string): ShelfLayout {
  const target = layout.groups.find((g) => g.id === groupId);
  if (!target) return layout;
  const remainingUngrouped = [
    ...layout.ungroupedOrder.filter((id) => !target.bookIds.includes(id)),
    ...target.bookIds,
  ];
  return {
    groups: layout.groups.filter((g) => g.id !== groupId),
    ungroupedOrder: remainingUngrouped,
  };
}

export function reorderShelfGroup(
  layout: ShelfLayout,
  groupId: string,
  direction: 'up' | 'down'
): ShelfLayout {
  const idx = layout.groups.findIndex((g) => g.id === groupId);
  if (idx < 0) return layout;
  const nextIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (nextIdx < 0 || nextIdx >= layout.groups.length) return layout;
  const nextGroups = [...layout.groups];
  const [moved] = nextGroups.splice(idx, 1);
  nextGroups.splice(nextIdx, 0, moved);
  return { ...layout, groups: nextGroups };
}

export function getBookGroupId(layout: ShelfLayout, bookId: string): string {
  for (const g of layout.groups) {
    if (g.bookIds.includes(bookId)) return g.id;
  }
  return UNGROUPED_ID;
}

/**
 * Resolves live books into ordered group sections + ungrouped list.
 * Respects `layout` ordering when `useCustomOrder` is true; otherwise preserves `books` order inside each group.
 */
export function resolveShelfSections(
  books: BookRecord[],
  layout: ShelfLayout,
  useCustomOrder: boolean
): {
  groups: { id: string; name: string; books: BookRecord[] }[];
  ungrouped: BookRecord[];
} {
  const byId = new Map<string, BookRecord>();
  for (const b of books) byId.set(b.id, b);

  const assigned = new Set<string>();
  const resolvedGroups = layout.groups.map((g) => {
    const groupBooks: BookRecord[] = [];
    if (useCustomOrder) {
      for (const id of g.bookIds) {
        const b = byId.get(id);
        if (b && !assigned.has(id)) {
          groupBooks.push(b);
          assigned.add(id);
        }
      }
    } else {
      const idSet = new Set(g.bookIds);
      for (const b of books) {
        if (idSet.has(b.id) && !assigned.has(b.id)) {
          groupBooks.push(b);
          assigned.add(b.id);
        }
      }
    }
    return { id: g.id, name: g.name, books: groupBooks };
  });

  const ungrouped: BookRecord[] = [];
  if (useCustomOrder) {
    for (const id of layout.ungroupedOrder) {
      const b = byId.get(id);
      if (b && !assigned.has(id)) {
        ungrouped.push(b);
        assigned.add(id);
      }
    }
  }
  for (const b of books) {
    if (!assigned.has(b.id)) {
      ungrouped.push(b);
      assigned.add(b.id);
    }
  }

  return { groups: resolvedGroups, ungrouped };
}

/**
 * Moves `bookId` into `targetGroupId` (or UNGROUPED_ID), optionally before/after `anchorBookId`.
 * Snapshots any currently visible books that weren't yet tracked in `ungroupedOrder` so custom order stays stable.
 */
export function moveBookInLayout(
  layout: ShelfLayout,
  allBooks: BookRecord[],
  bookId: string,
  targetGroupId: string,
  anchorBookId?: string,
  position: 'before' | 'after' = 'before'
): ShelfLayout {
  if (anchorBookId === bookId) return layout;

  const validIds = new Set(allBooks.map((b) => b.id));
  if (!validIds.has(bookId)) return layout;

  // Snapshot complete current ungrouped order so books stay in place when reordering
  const groupedSet = new Set<string>();
  const cleanGroups = layout.groups.map((g) => {
    const filtered = g.bookIds.filter((id) => validIds.has(id) && id !== bookId);
    for (const id of filtered) groupedSet.add(id);
    return { ...g, bookIds: filtered };
  });

  const ungroupedSeen = new Set<string>();
  const cleanUngrouped: string[] = [];
  for (const id of layout.ungroupedOrder) {
    if (validIds.has(id) && id !== bookId && !groupedSet.has(id) && !ungroupedSeen.has(id)) {
      cleanUngrouped.push(id);
      ungroupedSeen.add(id);
    }
  }
  for (const b of allBooks) {
    if (b.id !== bookId && !groupedSet.has(b.id) && !ungroupedSeen.has(b.id)) {
      cleanUngrouped.push(b.id);
      ungroupedSeen.add(b.id);
    }
  }

  const insertInto = (list: string[]): string[] => {
    const next = [...list];
    if (anchorBookId) {
      const idx = next.indexOf(anchorBookId);
      if (idx >= 0) {
        next.splice(position === 'after' ? idx + 1 : idx, 0, bookId);
        return next;
      }
    }
    next.push(bookId);
    return next;
  };

  if (targetGroupId === UNGROUPED_ID) {
    return {
      groups: cleanGroups,
      ungroupedOrder: insertInto(cleanUngrouped),
    };
  }

  return {
    groups: cleanGroups.map((g) =>
      g.id === targetGroupId ? { ...g, bookIds: insertInto(g.bookIds) } : g
    ),
    ungroupedOrder: cleanUngrouped,
  };
}
