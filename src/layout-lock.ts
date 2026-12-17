import { STORAGE_KEY } from './workspace.ts';

// Chrome can grant the next Web Lock before a second tab sees the previous
// localStorage write. Keep an independent revision in a serialized transaction.
// The local catalog carries the revision too. Individual backups don't need it.
export function browserLock() {
  try {
    const locks = navigator.locks;
    const db = indexedDB;
    if (!locks || !db) return;
    let known: number | undefined;
    const connection = new Promise<IDBDatabase>((resolve, reject) => {
      const open = db.open('tradingfew.coordination', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('revisions');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
      open.onblocked = () => reject(new Error('Revision store blocked.'));
    }).catch(() => null);

    type Write = (advanced: boolean, revision: number) => boolean;
    const run = (database: IDBDatabase, write?: Write) => new Promise<void>((resolve, reject) => {
      const tx = database.transaction('revisions', write ? 'readwrite' : 'readonly');
      const revisions = tx.objectStore('revisions');
      const read = revisions.get(STORAGE_KEY);
      let revision: number;
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => {
        known = revision;
        resolve();
      };
      read.onsuccess = () => {
        const current = read.result ?? 0;
        revision = known ?? current;
        if (!write) return;
        try {
          if (write(current !== known, current)) {
            revision = current + 1;
            revisions.put(revision, STORAGE_KEY);
          }
        } catch {
          tx.abort();
        }
      };
    });
    // Queue the initial read before this tab can submit a save. Handle opening
    // failures even when the user has not yet edited the layout.
    const ready = locks.request(STORAGE_KEY, async () => {
      const database = await connection;
      if (database) await run(database);
      return database;
    }).catch(() => null);
    return async (write: Write) => {
      const database = await ready;
      if (!database) throw new Error('Revision store unavailable.');
      await locks.request(STORAGE_KEY, () => run(database, write));
    };
  } catch {
    // Browser policy can block storage APIs. The caller keeps export available.
  }
}
