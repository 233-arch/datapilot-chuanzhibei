import { openWorkspaceDatabase } from "./local-store";

const metadataPrefix = "reconcile-archive-meta:";
const metadataKey = (id: string) => metadataPrefix + id;
const payloadKey = (id: string) => `reconcile-archive-file:${id}`;
export const RECONCILE_ARCHIVE_NAME_LIMIT = 100;

export type ReconcileArchive = {
  id: string;
  name: string;
  savedAt: string;
  version?: string;
  hasRevision: boolean;
  noteCount: number;
};
type ArchiveSummary = Pick<ReconcileArchive, "hasRevision" | "noteCount">;

async function access<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore, fail: (error: unknown) => void) => IDBRequest<T> | (() => T), signal?: AbortSignal): Promise<T> {
  const db = await openWorkspaceDatabase();
  try {
    signal?.throwIfAborted();
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("workspace", mode);
      const cancel = () => {
        try { tx.abort(); }
        catch (error) { if (!(error instanceof DOMException) || error.name !== "InvalidStateError") throw error; }
      };
      signal?.addEventListener("abort", cancel, { once: true });
      tx.onabort = () => {
        signal?.removeEventListener("abort", cancel);
        reject(signal?.reason ?? tx.error ?? new Error("本机档案操作未完成，请重试。"));
      };
      const fail = (error: unknown) => {
        cancel();
        reject(signal?.reason ?? error);
      };
      try {
        const result = action(tx.objectStore("workspace"), fail);
        tx.oncomplete = () => {
          signal?.removeEventListener("abort", cancel);
          try { resolve(typeof result === "function" ? result() : result.result); }
          catch (error) { reject(error); }
        };
      } catch (error) {
        fail(error);
      }
    });
  } finally {
    db.close();
  }
}

export async function listReconcileArchives(): Promise<ReconcileArchive[]> {
  const range = IDBKeyRange.bound(metadataPrefix, `${metadataPrefix}\uffff`);
  const entries = await access<ReconcileArchive[]>("readonly", store => store.getAll(range));
  return entries.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || b.id.localeCompare(a.id));
}

export async function openReconcileArchive(id: string, signal?: AbortSignal): Promise<{ file: Blob; entry: ReconcileArchive }> {
  return access("readonly", store => {
    const metadata = store.get(metadataKey(id));
    const payload = store.get(payloadKey(id));
    return () => {
      const entry = metadata.result as ReconcileArchive | undefined;
      const file = payload.result;
      if (entry?.id !== id || !(file instanceof Blob)) throw new Error("本机档案已移除或无法读取。可改用已下载的复核包。");
      return { file, entry };
    };
  }, signal);
}

export async function readReconcileArchive(id: string, signal?: AbortSignal): Promise<Blob> {
  return (await openReconcileArchive(id, signal)).file;
}

function archiveWriteError(error: unknown): never {
  if (error instanceof DOMException && error.name === "QuotaExceededError") {
    throw new Error("浏览器本机空间不足。可以下载复核包，或移除已备份的旧档案后重试。");
  }
  throw error;
}

export async function saveReconcileArchive(file: Blob, details: ArchiveSummary & { name: string }, signal: AbortSignal): Promise<ReconcileArchive> {
  const name = details.name.trim();
  if (!name || name.length > RECONCILE_ARCHIVE_NAME_LIMIT) throw new Error("请填写 100 字以内的档案名称。");
  const id = crypto.randomUUID();
  const entry = { ...details, name, id, savedAt: new Date().toISOString(), version: id };
  try {
    await access("readwrite", store => {
      store.add(file, payloadKey(entry.id));
      return store.add(entry, metadataKey(entry.id));
    }, signal);
  } catch (error) {
    archiveWriteError(error);
  }
  return entry;
}

export async function updateReconcileArchive(file: Blob, summary: ArchiveSummary, expected: ReconcileArchive, signal: AbortSignal): Promise<ReconcileArchive> {
  const entry = { ...expected, ...summary, savedAt: new Date().toISOString(), version: crypto.randomUUID() };
  try {
    await access("readwrite", (store, fail) => {
      const current = store.get(metadataKey(expected.id));
      current.onsuccess = () => {
        const stored = current.result as ReconcileArchive | undefined;
        if (stored?.id !== expected.id) {
          fail(new Error("原档案已移除。可将当前进度另存为新档案。"));
          return;
        }
        if (stored.version !== expected.version || stored.savedAt !== expected.savedAt) {
          fail(new Error("另一标签页已更新此档案。可先另存当前进度，再打开较新的档案。"));
          return;
        }
        try {
          store.put(file, payloadKey(entry.id));
          store.put(entry, metadataKey(entry.id));
        } catch (error) { fail(error); }
      };
      return current;
    }, signal);
  } catch (error) {
    archiveWriteError(error);
  }
  return entry;
}

export async function deleteReconcileArchive(id: string): Promise<void> {
  await access("readwrite", store => {
    store.delete(payloadKey(id));
    return store.delete(metadataKey(id));
  });
}
