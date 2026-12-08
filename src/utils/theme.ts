import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { ReaderTheme, ResolvedReaderTheme } from '../types';

export type SystemColorScheme = 'light' | 'dark';

function readMediaColorScheme(): SystemColorScheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/**
 * Tracks the OS light/dark appearance via both CSS `prefers-color-scheme`
 * and Tauri's native window theme change events when running in Tauri.
 */
export function useSystemTheme(): SystemColorScheme {
  const [scheme, setScheme] = useState<SystemColorScheme>(readMediaColorScheme);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const mediaQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;

    const syncFromMedia = (matches: boolean) => {
      setScheme(matches ? 'dark' : 'light');
    };

    const handleMediaChange = (event: MediaQueryListEvent) => {
      syncFromMedia(event.matches);
    };

    if (mediaQuery) {
      syncFromMedia(mediaQuery.matches);
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', handleMediaChange);
      } else {
        mediaQuery.addListener(handleMediaChange);
      }
    }

    let unlistenTauri: (() => void) | null = null;
    let disposed = false;

    if ('__TAURI_INTERNALS__' in window) {
      try {
        const win = getCurrentWindow();
        void win
          .theme()
          .then((nativeTheme) => {
            if (!disposed && (nativeTheme === 'dark' || nativeTheme === 'light')) {
              setScheme(nativeTheme);
            }
          })
          .catch(() => {});

        void win
          .onThemeChanged(({ payload }) => {
            if (!disposed && (payload === 'dark' || payload === 'light')) {
              setScheme(payload);
            }
          })
          .then((unlisten) => {
            if (disposed) {
              unlisten();
            } else {
              unlistenTauri = unlisten;
            }
          })
          .catch(() => {});
      } catch {
        // Ignore on environments where the window API is unavailable
      }
    }

    return () => {
      disposed = true;
      if (mediaQuery) {
        if (typeof mediaQuery.removeEventListener === 'function') {
          mediaQuery.removeEventListener('change', handleMediaChange);
        } else {
          mediaQuery.removeListener(handleMediaChange);
        }
      }
      unlistenTauri?.();
    };
  }, []);

  return scheme;
}

export function resolveReaderTheme(
  theme: ReaderTheme,
  systemScheme: SystemColorScheme
): ResolvedReaderTheme {
  if (theme === 'system') {
    return systemScheme === 'dark' ? 'dark' : 'light';
  }
  return theme;
}

export function isDarkReaderTheme(theme: ResolvedReaderTheme): boolean {
  return theme === 'dark' || theme === 'ink';
}
