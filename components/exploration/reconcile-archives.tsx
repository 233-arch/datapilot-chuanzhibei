"use client";

import { useEffect, useRef, useState } from "react";
import { deleteReconcileArchive, listReconcileArchives, type ReconcileArchive } from "@/lib/reconcile-archive";

export function ReconcileArchives({ refresh, busy, onOpen }: {
  refresh: number;
  busy: boolean;
  onOpen: (entry: ReconcileArchive) => void;
}) {
  const [entries, setEntries] = useState<ReconcileArchive[] | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [opened, setOpened] = useState(false);
  const summary = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!opened) return;
    let current = true;
    listReconcileArchives().then(value => {
      if (current) { setEntries(value); setError(""); }
    }).catch(() => {
      if (current) setError("无法读取本机对账档案。可检查浏览器存储设置，或打开已下载的复核包。");
    });
    return () => { current = false; };
  }, [refresh, opened]);

  async function remove(entry: ReconcileArchive) {
    setRemoving(true);
    setError("");
    setNotice("");
    try {
      await deleteReconcileArchive(entry.id);
      setEntries(current => current?.filter(item => item.id !== entry.id) ?? []);
      setPending(null);
      setNotice(`已移除「${entry.name}」。`);
      summary.current?.focus();
    } catch {
      setError("移除本机档案失败，可以重试。");
    } finally {
      setRemoving(false);
    }
  }

  return <details className="reconcile-review-tools reconcile-archives" onToggle={event => setOpened(event.currentTarget.open)}>
    <summary ref={summary}>本机对账档案{entries && <span className="reconcile-archive-count"> {entries.length} 份</span>}</summary>
    <p>档案保存在当前浏览器。完成对账后，可在复核包面板保存本机档案。</p>
    {error && <p className="diagnostic-warning" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {entries === null && !error && <p role="status">正在载入档案…</p>}
    {entries?.length === 0 && <p>当前浏览器还没有对账档案。</p>}
    {!!entries?.length && <ul className="reconcile-archive-list">
      {entries.map(entry => <li key={entry.id}>
        <div className="reconcile-archive-row">
          <div><strong>{entry.name}</strong><p>
            <time dateTime={entry.savedAt}>{new Date(entry.savedAt).toLocaleString("zh-CN")}</time>
            {entry.hasRevision ? " · 含新版复验" : " · 初版对账"}{entry.noteCount > 0 && ` · ${entry.noteCount} 项人工复核`}
          </p></div>
          <div className="reconcile-actions">
            <button type="button" className="button subtle" disabled={busy || removing} aria-label={`打开档案 ${entry.name}`} onClick={() => onOpen(entry)}>打开档案</button>
            <button type="button" className="text-button" disabled={busy || removing} aria-label={`移除档案 ${entry.name}`} onClick={() => setPending(entry.id)}>移除</button>
          </div>
        </div>
        {pending === entry.id && <div className="reconcile-archive-confirm" role="group" aria-label={`确认移除档案 ${entry.name}`}>
          <p>从当前浏览器移除此档案？</p>
          <div className="reconcile-actions">
            <button type="button" className="button subtle" disabled={busy || removing} onClick={() => void remove(entry)}>确认移除</button>
            <button type="button" className="text-button" disabled={removing} onClick={() => setPending(null)}>取消</button>
          </div>
        </div>}
      </li>)}
    </ul>}
  </details>;
}
