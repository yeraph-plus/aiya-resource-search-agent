// IndexedDB persistence for chat history. Everything stays in this browser; there is no cloud sync.
// The store holds whole conversation records keyed by id and sorted by updatedAt at read time.
// Histories are kept per identity space: a main-site user's conversations live in their own database, so a
// different visitor on the same browser does not see them in the list (local storage, not a security boundary).
export type StoredConversation = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  cursor: string | null;
  labels: { mediaType: string | null; task: string | null };
  messages: unknown[];
};

const DB_PREFIX = 'resource-search-agent-history', DB_VERSION = 1, STORE = 'conversations';
export const LOCAL_SPACE = 'local';

// Space names are opaque identifiers built here; never a raw display name.
export function historySpace(site: { identity: { userId: number } | null } | null | undefined): string {
  return site?.identity ? `site-${site.identity.userId}` : LOCAL_SPACE;
}
const validSpace = (space: string) => space === LOCAL_SPACE || /^site-\d{1,10}$/.test(space);

function open(space: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(`${DB_PREFIX}${space === LOCAL_SPACE ? '' : '-' + space}`, DB_VERSION);
    request.onupgradeneeded = () => { const db = request.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('indexeddb unavailable'));
    request.onblocked = () => reject(new Error('indexeddb blocked'));
  });
}

async function withStore<T>(space: string, mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const db = await open(space);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode), store = tx.objectStore(STORE);
      const request = fn(store);
      tx.oncomplete = () => resolve((request as IDBRequest<T> | undefined)?.result as T);
      tx.onerror = () => reject(tx.error ?? new Error('indexeddb write failed'));
      tx.onabort = () => reject(tx.error ?? new Error('indexeddb transaction aborted'));
    });
  } finally { db.close(); }
}

export type History = {
  list(): Promise<StoredConversation[]>;
  put(conversation: StoredConversation): Promise<void>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
};
export function historyFor(space: string): History {
  if (!validSpace(space)) throw new Error('invalid history space');
  return {
    async list() {
      const all = await withStore<StoredConversation[]>(space, 'readonly', store => store.getAll() as IDBRequest<StoredConversation[]>);
      return (all ?? []).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    put(conversation: StoredConversation) { return withStore<void>(space, 'readwrite', store => { store.put(conversation); }); },
    remove(id: string) { return withStore<void>(space, 'readwrite', store => { store.delete(id); }); },
    clear() { return withStore<void>(space, 'readwrite', store => { store.clear(); }); },
  };
}
