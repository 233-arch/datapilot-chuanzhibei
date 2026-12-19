/// <reference types="vite/client" />
import AnalysisWorker from "./analysis.worker?worker";

export function openBackgroundSession(createWorker: () => Worker = () => new AnalysisWorker()) {
  let worker: Worker;
  try {
    worker = createWorker();
  } catch {
    throw new Error("浏览器无法启动后台计算，请检查浏览器设置后重试。");
  }
  let closed = false;
  let cancelPending: (() => void) | undefined;
  function close() {
    if (closed) return;
    closed = true;
    worker.terminate();
    cancelPending?.();
  }
  function request<T>(type: string, payload: unknown, signal?: AbortSignal, transfer: Transferable[] = []): Promise<T> {
    if (closed || signal?.aborted) return Promise.reject(new DOMException("已取消", "AbortError"));
    if (cancelPending) return Promise.reject(new Error("后台计算尚未完成，请稍后重试。"));
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => failWorker(new Error("后台计算超时，请精简文件后重试。")), 60000);
      function finish(error?: Error, result?: T) {
        clearTimeout(timer);
        signal?.removeEventListener("abort", close);
        cancelPending = undefined;
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        error ? reject(error) : resolve(result as T);
      }
      function failWorker(error: Error) {
        finish(error);
        close();
      }
      cancelPending = () => finish(new DOMException("已取消", "AbortError"));
      worker.onmessage = event => {
        if (event.data.id === id) finish(event.data.error ? new Error(event.data.error) : undefined, event.data.result);
      };
      worker.onerror = () => failWorker(new Error("后台计算失败，请检查文件后重试。"));
      worker.onmessageerror = () => failWorker(new Error("浏览器无法接收后台计算结果，请重新选择文件。"));
      signal?.addEventListener("abort", close, { once: true });
      try {
        worker.postMessage({ id, type, payload }, transfer);
      } catch (error) {
        failWorker(error instanceof Error ? error : new Error("无法将数据发送到后台计算。"));
      }
    });
  }
  return { request, close, get closed() { return closed; } };
}

export async function backgroundTask<T>(type: string, payload: unknown, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new DOMException("已取消", "AbortError");
  const session = openBackgroundSession();
  try {
    return await session.request<T>(type, payload, signal);
  } finally {
    session.close();
  }
}
