import { useEffect, useRef, useState } from "react";
import { openBackgroundSession } from "@/lib/background";
import type { Dataset, Profile } from "@/lib/data-engine";
import { knownDatasetKey } from "@/lib/local-store";
import type { QualityIndex, QualityQuery } from "@/lib/quality-audit";

type Session = ReturnType<typeof openBackgroundSession>;
type CachedIndex = { fields: Profile["fields"]; index: QualityIndex };
const indexes = new WeakMap<Dataset, CachedIndex>();

function cachedIndex(dataset: Dataset, fields: CachedIndex["fields"]) {
  const cached = indexes.get(dataset);
  return cached?.fields === fields ? cached.index : undefined;
}

export function useQualityIndex(dataset: Dataset, fields: CachedIndex["fields"]) {
  const [, refresh] = useState(0);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const connect = useRef<(() => Promise<Session>) | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    let session: Session | undefined;
    let opening: Promise<Session> | undefined;
    setError("");

    async function prepare() {
      const storageKey = await knownDatasetKey(dataset)?.catch(() => undefined);
      if (abort.signal.aborted) throw new DOMException("已取消", "AbortError");
      session = openBackgroundSession();
      const { rows, ...metadata } = dataset;
      const reused = await session.request<boolean>("quality-open", {
        metadata, fields: fields.map(({ name, type }) => ({ name, type })), storageKey,
      }, abort.signal);
      if (!reused) {
        // Limit individual serialization tasks when a recent edit isn't in IndexedDB yet.
        const batchSize = 500;
        for (let offset = 0; offset < rows.length; offset += batchSize) {
          await session.request("quality-add-rows", rows.slice(offset, offset + batchSize), abort.signal);
        }
      }
      const index = cachedIndex(dataset, fields);
      if (index) await session.request("quality-index", index, abort.signal);
      else {
        const computed = await session.request<QualityIndex>("quality-index", null, abort.signal);
        if (!abort.signal.aborted) {
          indexes.set(dataset, { fields, index: computed });
          refresh(previous => previous + 1);
        }
      }
      return session;
    }

    function start() {
      if (!opening || session?.closed) opening = prepare().catch(err => {
        session?.close();
        opening = undefined;
        throw err;
      });
      return opening;
    }
    connect.current = start;
    if (!cachedIndex(dataset, fields)) void start().catch(err => {
      if (!abort.signal.aborted) setError(err instanceof Error ? err.message : "质检计算失败，请重试。");
    });
    return () => {
      connect.current = null;
      abort.abort();
      session?.close();
    };
  }, [dataset, fields, attempt]);

  async function exportIssues(query: QualityQuery) {
    if (!connect.current) throw new Error("正在准备质检，请稍后重试。");
    const session = await connect.current();
    return session.request<{ name: string; file: Blob }>("quality-export", query);
  }

  return { index: cachedIndex(dataset, fields), error, retry: () => setAttempt(previous => previous + 1), exportIssues };
}
