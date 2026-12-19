import { useCallback, useEffect, useRef, useState } from "react";
import type { SemanticPart, SemanticRequest } from "@/lib/knowledge-semantic";
import SemanticWorker from "@/lib/knowledge-semantic.worker?worker";

type Reply = { id: string; progress?: string; error?: string; diagnostic?: string; result?: SemanticPart[] };

export function useSemanticSearch() {
  const worker = useRef<Worker | null>(null);
  const active = useRef<AbortController | null>(null);
  const [results, setResults] = useState<SemanticPart[] | null>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");

  const reset = useCallback(() => {
    if (active.current) {
      active.current.abort();
      active.current = null;
      worker.current?.terminate();
      worker.current = null;
    }
    setResults(null);
    setProgress("");
    setError("");
  }, []);

  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
    worker.current?.terminate();
    worker.current = null;
  }, []);

  async function search(request: SemanticRequest) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setResults(null);
    setProgress("正在准备本机语义检索…");
    setError("");
    try {
      const current = worker.current ??= new SemanticWorker();
      const id = crypto.randomUUID();
      const result = await new Promise<SemanticPart[]>((resolve, reject) => {
        const timeout = setTimeout(() => finish(new Error(request.kind === "fields"
          ? "字段推荐超时，可直接选择字段。"
          : "本机语义检索超时，可选定一份文档后重试。")), 90000);
        function finish(failure?: Error, data: SemanticPart[] = []) {
          clearTimeout(timeout);
          current.removeEventListener("message", receive);
          current.removeEventListener("error", crash);
          controller.signal.removeEventListener("abort", abort);
          if (failure) reject(failure);
          else resolve(data);
        }
        function receive(event: MessageEvent<Reply>) {
          const message = event.data;
          if (message.id !== id) return;
          if (message.diagnostic) console.warn("Local semantic model:", message.diagnostic);
          if (message.progress) setProgress(message.progress);
          else if (message.error) finish(new Error(message.error));
          else finish(undefined, message.result);
        }
        const abort = () => finish(new DOMException("已取消", "AbortError"));
        const crash = () => finish(new Error("浏览器无法运行本机语义模型。"));
        current.addEventListener("message", receive);
        current.addEventListener("error", crash);
        controller.signal.addEventListener("abort", abort, { once: true });
        try { current.postMessage({ id, ...request }); }
        catch { crash(); }
      });
      if (!controller.signal.aborted) setResults(result);
    } catch (cause) {
      if (!controller.signal.aborted) {
        worker.current?.terminate();
        worker.current = null;
        setError(cause instanceof Error ? cause.message : "本机语义检索未完成。");
      }
    } finally {
      if (active.current === controller) { active.current = null; setProgress(""); }
    }
  }

  return { results, progress, error, search, reset };
}
