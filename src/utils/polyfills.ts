/**
 * Runtime polyfills for ES2026 Map/WeakMap upsert methods required by pdfjs-dist v6
 * in older WKWebView / WebView engines (macOS Safari / Android WebView).
 */
declare global {
  interface Map<K, V> {
    getOrInsert?(key: K, defaultValue: V): V;
    getOrInsertComputed?(key: K, callback: (key: K) => V): V;
  }
  interface WeakMap<K extends WeakKey, V> {
    getOrInsert?(key: K, defaultValue: V): V;
    getOrInsertComputed?(key: K, callback: (key: K) => V): V;
  }
}

if (typeof Map !== 'undefined') {
  if (typeof Map.prototype.getOrInsert !== 'function') {
    Object.defineProperty(Map.prototype, 'getOrInsert', {
      configurable: true,
      writable: true,
      value<K, V>(this: Map<K, V>, key: K, defaultValue: V): V {
        if (this.has(key)) return this.get(key) as V;
        this.set(key, defaultValue);
        return defaultValue;
      },
    });
  }
  if (typeof Map.prototype.getOrInsertComputed !== 'function') {
    Object.defineProperty(Map.prototype, 'getOrInsertComputed', {
      configurable: true,
      writable: true,
      value<K, V>(this: Map<K, V>, key: K, callback: (key: K) => V): V {
        if (this.has(key)) return this.get(key) as V;
        const value = callback(key);
        this.set(key, value);
        return value;
      },
    });
  }
}

if (typeof WeakMap !== 'undefined') {
  if (typeof WeakMap.prototype.getOrInsert !== 'function') {
    Object.defineProperty(WeakMap.prototype, 'getOrInsert', {
      configurable: true,
      writable: true,
      value<K extends WeakKey, V>(this: WeakMap<K, V>, key: K, defaultValue: V): V {
        if (this.has(key)) return this.get(key) as V;
        this.set(key, defaultValue);
        return defaultValue;
      },
    });
  }
  if (typeof WeakMap.prototype.getOrInsertComputed !== 'function') {
    Object.defineProperty(WeakMap.prototype, 'getOrInsertComputed', {
      configurable: true,
      writable: true,
      value<K extends WeakKey, V>(
        this: WeakMap<K, V>,
        key: K,
        callback: (key: K) => V
      ): V {
        if (this.has(key)) return this.get(key) as V;
        const value = callback(key);
        this.set(key, value);
        return value;
      },
    });
  }
}

export {};
