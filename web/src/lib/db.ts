// IndexedDB persistence for chat history. Everything stays in this browser; there is no cloud sync.
// The store holds whole conversation records keyed by id and sorted by updatedAt at read time.
export type StoredConversation = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  cursor: string | null;
  labels: { mediaType: string | null; task: string | null };
  messages: unknown[];
};

const DB_NAME = 'resource-search-agent-history', DB_VERSION = 1, STORE = 'conversations';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => { const db = request.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('indexeddb unavailable'));
    request.onblocked = () => reject(new Error('indexeddb blocked'));
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const db = await open();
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

export const history = {
  async list(): Promise<StoredConversation[]> {
    const all = await withStore<StoredConversation[]>('readonly', store => store.getAll() as IDBRequest<StoredConversation[]>);
    return (all ?? []).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  put(conversation: StoredConversation) { return withStore<void>('readwrite', store => { store.put(conversation); }); },
  remove(id: string) { return withStore<void>('readwrite', store => { store.delete(id); }); },
  clear() { return withStore<void>('readwrite', store => { store.clear(); }); },
};
