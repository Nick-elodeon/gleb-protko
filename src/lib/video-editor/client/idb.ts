"use client";
/** Local storage of the footage and the music track (IndexedDB): they never go to the server. */
const DB = "gp-video-editor", STORE = "blobs";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const r = fn(db.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } finally { db.close(); }
}

export const sourceKey = (projectId: string) => `src:${projectId}`;
export const musicKey = (projectId: string) => `mus:${projectId}`;

export async function putFile(key: string, file: File): Promise<boolean> {
  try { await tx("readwrite", (s) => s.put(file, key)); return true; } catch { return false; }
}
export async function getFile(key: string): Promise<File | null> {
  try { const f = await tx<unknown>("readonly", (s) => s.get(key)); return f instanceof File ? f : null; } catch { return null; }
}
export async function deleteFile(key: string): Promise<void> {
  try { await tx("readwrite", (s) => s.delete(key)); } catch { /* nothing to delete */ }
}
