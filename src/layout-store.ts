import {
  appendLayout, checkBackupSize, decodeLayoutCatalog, defaultCatalog, encodeLayoutCatalog,
  STORAGE_KEY, type LayoutCatalog,
} from './workspace.ts';

type LocalStore = Pick<Storage, 'getItem' | 'setItem'>;
type SaveIssue = 'unavailable' | 'damaged' | 'unsafe' | 'conflict' | 'write';
export type SaveAction = 'auto' | 'recover' | 'copy' | 'retry';
type Exclusive = (write: (advanced: boolean, revision: number) => boolean) => Promise<void>;

// Immutable layout objects make it possible to keep every pending edit, even when
// the user switches layouts while waiting for another tab to release the lock.
function copyChanges(latest: LayoutCatalog, saved: LayoutCatalog, pending: LayoutCatalog) {
  let result = latest;
  for (const [id, layout] of Object.entries(pending.layouts)) {
    if (id !== pending.activeId && layout !== saved.layouts[id]) {
      result = appendLayout(result, crypto.randomUUID(), layout, true);
    }
  }
  return appendLayout(result, crypto.randomUUID(), pending.layouts[pending.activeId], true);
}

export class LayoutStore {
  private readonly storage: () => LocalStore;
  private readonly exclusive?: Exclusive;
  private raw: string | null = null;
  private saved: LayoutCatalog;
  private writing?: Promise<void>;
  catalog: LayoutCatalog;
  issue: SaveIssue | null = null;
  recovered = 0;
  failure = '';

  constructor(storage: () => LocalStore, exclusive?: Exclusive) {
    this.storage = storage;
    this.exclusive = exclusive;
    this.saved = this.catalog = this.open();
  }

  private open() {
    try {
      this.raw = this.storage().getItem(STORAGE_KEY);
    } catch {
      this.issue = 'unavailable';
      return defaultCatalog();
    }
    try {
      const current = decodeLayoutCatalog(this.raw);
      if (!this.exclusive) this.issue = 'unsafe';
      return current;
    } catch {
      this.issue = 'damaged';
      try {
        const valid = decodeLayoutCatalog(this.raw, true);
        this.recovered = Object.keys(valid.layouts).length;
        return valid;
      } catch {
        // The temporary chart is never written over the damaged original automatically.
        return defaultCatalog();
      }
    }
  }

  get original() { return this.issue === 'damaged' ? this.raw : null; }
  get dirty() { return this.catalog !== this.saved; }
  get saving() { return !!this.writing; }
  get canWrite() { return !!this.exclusive && this.issue !== 'unavailable'; }

  stage(next: LayoutCatalog) {
    checkBackupSize(next);
    this.catalog = next;
  }

  flush(action: SaveAction = 'auto'): Promise<void> {
    if (this.writing) return this.writing;
    const required = { auto: null, recover: 'damaged', copy: 'conflict', retry: 'write' };
    if (!this.exclusive || this.issue !== required[action]) return Promise.resolve();
    this.failure = '';
    this.writing = this.drain(action, this.exclusive).finally(() => { this.writing = undefined; });
    return this.writing;
  }

  private async drain(action: SaveAction, exclusive: Exclusive) {
    try {
      do {
        // Compare and write in the same exclusive section. Storage events can
        // arrive after a second tab has already started its own save.
        await exclusive((advanced, revision) => this.commit(action, advanced, revision));
        action = 'auto';
      } while (!this.issue && this.dirty);
    } catch {
      // Preserve the original recovery or conflict guard across failed retries.
      this.issue ??= 'write';
      this.failure = 'Save failed. Check browser permissions and free space.';
    }
  }

  private commit(action: SaveAction, advanced: boolean, revision: number) {
    const storage = this.storage();
    const current = storage.getItem(STORAGE_KEY);
    let next = this.catalog;
    if (action === 'copy') {
      let latest: LayoutCatalog;
      try {
        if (advanced && (!current || JSON.parse(current)?.revision !== revision)) {
          this.failure = 'Waiting for the other tab’s saved changes. Try saving a copy again.';
          return false;
        }
        latest = decodeLayoutCatalog(current);
      } catch {
        this.failure = 'The saved collection cannot be read. Export your edits before reloading.';
        return false;
      }
      next = copyChanges(latest, this.saved, next);
    } else if (advanced || current !== this.raw) {
      this.issue = 'conflict';
      return false;
    }
    const encoded = encodeLayoutCatalog(next, revision + 1);
    storage.setItem(STORAGE_KEY, encoded);
    this.raw = encoded;
    this.saved = this.catalog = next;
    this.issue = null;
    return true;
  }
}
