import { useEffect, useRef, useState } from "react";
import { LoaderCircle, ArrowRight, X } from "lucide-react";
import { openBackgroundSession } from "@/lib/background";
import { rememberDatasetDigest } from "@/lib/local-store";
import { rememberDatasetMarker } from "@/lib/report-draft";
import { batchRuleLabel, type BatchConfiguration, type previewBatchReuse } from "@/lib/batch-reuse";
import type { RuleResult } from "@/lib/business-rules";
import {
  type Dataset,
  type Profile,
  type FieldType,
  validateImportFileSize,
} from "@/lib/data-engine";
import {
  type SheetPreview,
  type ImportOptions,
  type ImportCell,
  IMPORT_HEADER_CHOICES,
  IMPORT_PREVIEW_ROWS,
} from "@/lib/import-sheet";
function shown(v: ImportCell) {
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "");
}
type PreparedImport = { dataset: Dataset; profile: Profile; digest: string; marker: string };
type BatchReuse = ReturnType<typeof previewBatchReuse>;
type ReuseMapping = Record<string, string>;
const fieldTypeLabels = { number: "数值", date: "日期", text: "文本" } as const;
export function ImportWizard({
  file,
  files,
  onImport,
  onClose,
  purpose,
  sourceLabel,
  previewBatch,
  reuseEntryLabel,
}: {
  file: File;
  onClose: () => void;
} & ({ purpose?: "workspace"; files?: File[]; sourceLabel?: never; previewBatch?: (profile: Profile, mapping?: ReuseMapping) => BatchReuse; reuseEntryLabel?: string; onImport: (dataset: Dataset, profile: Profile, configuration?: BatchConfiguration, reviewInvalid?: boolean) => void | Promise<void> } |
  { purpose: "reconcile"; files?: never; sourceLabel: string; previewBatch?: never; reuseEntryLabel?: never; onImport: (dataset: Dataset) => void | Promise<void> })) {
  const [sources, setSources] = useState<SheetPreview[][]>([]),
    [sourceIndex, setSourceIndex] = useState(0),
    [choices, setChoices] = useState<{ sheet: number; header: number }[]>([]),
    [types, setTypes] = useState<ImportOptions["types"]>({}),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(""),
    [phase, setPhase] = useState("正在后台解析文件…");
  const [reuse, setReuse] = useState<{ prepared: PreparedImport; preview: BatchReuse; mapping: ReuseMapping } | null>(null);
  const [keepInvalid, setKeepInvalid] = useState(false);
  const [ruleResults, setRuleResults] = useState<RuleResult[] | null>(null);
  const [checkingRules, setCheckingRules] = useState(false);
  const [mappingOpen, setMappingOpen] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const session = useRef<ReturnType<typeof openBackgroundSession> | null>(null);
  const committing = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  const reuseHeading = useRef<HTMLHeadingElement>(null);
  const reuseButton = useRef<HTMLButtonElement>(null);
  const combining = !!files && files.length > 1;
  const sheets = sources[sourceIndex] ?? [];
  const { sheet, header } = choices[sourceIndex] ?? { sheet: 0, header: 0 };
  const currentFile = files?.[sourceIndex] ?? file;
  const preparedReuse = reuse?.prepared;
  useEffect(() => { if (preparedReuse && !busy) reuseHeading.current?.focus(); }, [preparedReuse, busy]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    container.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => previous?.focus();
  }, []);
  function keyboard(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      if (committing.current) return;
      abort.current?.abort();
      onClose();
    }
    if (event.key === "Tab") {
      const targets = Array.from(
        container.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]),select,input,[tabindex="0"]',
        ) || [],
      ).filter((el) => el.getClientRects().length);
      const first = targets[0],
        last = targets[targets.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    abort.current = controller;
    let reading: ReturnType<typeof openBackgroundSession> | undefined;
    setBusy(true);
    setError("");
    setSources([]);
    setReuse(null);
    setRuleResults(null);
    setCheckingRules(false);
    setSourceIndex(0);
    setChoices([]);
    setTypes({});
    setPhase("正在后台解析文件…");
    (async () => {
      reading = openBackgroundSession();
      session.current = reading;
      let result: SheetPreview[][];
      if (files && files.length > 1) {
        result = await reading.request<SheetPreview[][]>("import-batch-preview", { files }, controller.signal);
      } else {
        validateImportFileSize(file.size);
        const buffer = await file.arrayBuffer();
        controller.signal.throwIfAborted();
        result = [await reading.request<SheetPreview[]>("import-preview", { name: file.name, buffer, purpose }, controller.signal, [buffer])];
      }
      if (!controller.signal.aborted) {
        setSources(result);
        setChoices(result.map(() => ({ sheet: 0, header: 0 })));
      }
    })()
      .catch((e) => {
        reading?.close();
        if (e.name !== "AbortError") setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => {
      controller.abort();
      reading?.close();
      if (session.current === reading) session.current = null;
    };
  }, [file, files, purpose]);
  function chooseTable(nextSheet: number, nextHeader: number) {
    setChoices(current => current.map((choice, index) => index === sourceIndex ? { sheet: nextSheet, header: nextHeader } : choice));
    if (!combining) setTypes({});
    setError("");
  }
  async function saveWorkspace(result: PreparedImport, configuration?: BatchConfiguration) {
    if (purpose === "reconcile") return;
    committing.current = true;
    setPhase("正在保留当前工作并完成导入…");
    rememberDatasetDigest(result.dataset, result.digest);
    rememberDatasetMarker(result.dataset, result.marker);
    await onImport(result.dataset, result.profile, configuration, keepInvalid && result.profile.fields.some(field => field.invalid > 0));
  }
  async function confirm(withReuse = false) {
    const importing = session.current;
    if (!sheets[sheet] || !importing || importing.closed) return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setPhase(purpose === "reconcile" ? "正在校验对账工作表…" : "正在后台校验字段与生成数据概况…");
    setError("");
    try {
      const request = {
        sheetIndex: sheet,
        name: currentFile.name.replace(/\.[^.]+$/, "") + " · " + sheets[sheet].sheet,
        options: { header, types, keepInvalid },
        previewRules: withReuse,
        choices,
      };
      if (purpose === "reconcile") {
        const dataset = await importing.request<Dataset>("reconcile-import-confirm", request, controller.signal);
        committing.current = true;
        setPhase("正在载入对账工作表…");
        await onImport(dataset);
        return;
      }
      const result = await importing.request<PreparedImport>(
        combining ? "import-batch-confirm" : "import-confirm",
        request,
        controller.signal,
      );
      if (withReuse && previewBatch) {
        const preview = previewBatch(result.profile);
        setRuleResults(null);
        setMappingOpen(preview.fields.some(field => !!field.reason && field.options.length > 0));
        setReuse({ prepared: result, preview, mapping: {} });
      }
      else await saveWorkspace(result);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
      if (importing.closed && !controller.signal.aborted) setSources([]);
    } finally {
      committing.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  function mapBatchField(source: string, target: string) {
    if (!reuse || !previewBatch || checkingRules) return;
    const mapping = { ...reuse.mapping, [source]: target };
    setRuleResults(null);
    setError("");
    setReuse({ ...reuse, mapping, preview: previewBatch(reuse.prepared.profile, mapping) });
  }
  async function checkIncomingRules() {
    const worker = session.current;
    if (!reuse || !worker || checkingRules || !reuse.preview.rules.length) return;
    const controller = new AbortController();
    abort.current = controller;
    setCheckingRules(true);
    setRuleResults(null);
    setError("");
    try {
      const results = await worker.request<RuleResult[]>("import-rule-preview", { datasetId: reuse.prepared.dataset.id, rules: reuse.preview.rules }, controller.signal);
      if (!controller.signal.aborted) setRuleResults(results);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法检查新表，请重试。");
    } finally { if (!controller.signal.aborted) setCheckingRules(false); }
  }
  async function commitReuse(useConfiguration: boolean) {
    if (!reuse || committing.current || checkingRules) return;
    setBusy(true);
    setError("");
    try { await saveWorkspace(reuse.prepared, useConfiguration ? { board: reuse.preview.board, rules: reuse.preview.rules } : undefined); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "导入失败，请重试。"); }
    finally { committing.current = false; setBusy(false); }
  }
  const selected = sheets[sheet],
    columns = (selected?.data[header] || []).map(shown),
    body = selected?.data.slice(header + 1, header + 1 + IMPORT_PREVIEW_ROWS) || [];
  const hasDashboard = !!(reuse?.preview.board.cards.length || reuse?.preview.rejected.length);
  const hasRules = !!(reuse?.preview.rules.length || reuse?.preview.rejectedRules.length);
  return (
    <div
      className="import-wizard"
      ref={container}
      onKeyDown={keyboard}
      role="dialog"
      aria-modal="true"
      aria-label="数据导入向导"
    >
      <div className="import-wizard-card">
        <div className="diagnostic-heading">
          <div>
            {purpose !== "reconcile" && <span className="eyebrow">IMPORT & VERIFY</span>}
            <h2>{purpose === "reconcile" ? `选择${sourceLabel}工作表` : combining ? "合并多份数据" : "确认数据，再开始探索"}</h2>
            <p>{combining ? `已选 ${files.length} 份文件` : file.name} · 文件在本机浏览器中解析</p>
          </div>
          <button
            className="icon-button"
            aria-label="关闭导入向导"
            onClick={() => {
              if (committing.current) return;
              abort.current?.abort();
              onClose();
            }}
          >
            <X size={20} />
          </button>
        </div>
        {busy && (
          <div className="import-progress" role="status">
            <LoaderCircle size={24} className="spin" />
            <p>{phase}</p>
            <button
              className="button subtle"
              onClick={() => {
                if (committing.current) return;
                abort.current?.abort();
                onClose();
              }}
            >
              取消导入
            </button>
          </div>
        )}
        {error && (
          <p className="diagnostic-warning" role="alert">
            {error}
          </p>
        )}
        {!busy && reuse && <section className="import-dashboard-preview" aria-labelledby="import-dashboard-title">
          <h3 ref={reuseHeading} id="import-dashboard-title" tabIndex={-1}>{hasDashboard ? `复用「${reuse.preview.board.title}」` : "复用业务规则"}</h3>
          <p>在 {reuse.prepared.dataset.rows.length.toLocaleString()} 条新数据上重新计算。上一份工作会保存在「我的数据集」。</p>
          {!!reuse.preview.fields.length && <details className="import-dashboard-mapping" open={mappingOpen} onToggle={event => setMappingOpen(event.currentTarget.open)}>
            <summary>核对字段对应</summary>
            <p>给改名的字段选择新表中含义和单位一致的列。对应关系会应用到{hasDashboard && hasRules ? "相关卡片和业务规则" : hasRules ? "相关业务规则" : "相关卡片"}。</p>
            <div className="import-dashboard-fields">
              {reuse.preview.fields.map(field => <div key={field.source}>
                <label><strong>{field.source}</strong>{field.type && <span> · {fieldTypeLabels[field.type]}</span>}
                  {field.options.length > 0 && <select aria-label={`为${field.source}选择新表字段`} value={field.target} disabled={checkingRules}
                    onChange={event => mapBatchField(field.source, event.currentTarget.value)}>
                    <option value="">选择新表字段</option>
                    {field.options.map(option => <option key={option} value={option} disabled={option !== field.target && reuse.preview.fields.some(other => other.source !== field.source && other.target === option)}>{option}</option>)}
                  </select>}
                </label>
                {field.suggestion && <button className="text-button" type="button" disabled={checkingRules} onClick={() => { if (field.suggestion) mapBatchField(field.source, field.suggestion); }}>使用建议「{field.suggestion}」</button>}
                {!field.options.length && <p>新表可用字段需为{field.type ? fieldTypeLabels[field.type] : "原有"}类型。</p>}
              </div>)}
            </div>
          </details>}
          {hasDashboard && <div className="import-dashboard-groups">
            <div><h4 aria-live="polite">可复用 {reuse.preview.board.cards.length} 张卡片</h4>
              {reuse.preview.board.cards.length ? <ul>{reuse.preview.board.cards.map(card => <li key={card.id}>{card.label}</li>)}</ul> : <p>可先返回调整表头或字段类型。</p>}
            </div>
            {reuse.preview.rejected.length > 0 && <div><h4>需重配 {reuse.preview.rejected.length} 张卡片</h4>
              <ul>{reuse.preview.rejected.map((card, index) => <li key={index}><strong>{card.label}</strong> · {card.reason}</li>)}</ul>
            </div>}
          </div>}
          {hasRules && <section className="import-rule-preview" aria-labelledby="import-rule-title">
            <h4 id="import-rule-title">新表质检</h4>
            {reuse.preview.rules.length > 0 && <>
              {!ruleResults && <ul>{reuse.preview.rules.map(rule => <li key={rule.id}>{batchRuleLabel(rule)}</li>)}</ul>}
              <button type="button" className="button subtle" disabled={checkingRules} onClick={() => void checkIncomingRules()}>运行新表质检</button>
            </>}
            {reuse.preview.rejectedRules.length > 0 && <div><strong>需重配 {reuse.preview.rejectedRules.length} 条规则</strong>
              <ul>{reuse.preview.rejectedRules.map(rule => <li key={rule.id}>{rule.label} · {rule.reason}</li>)}</ul>
            </div>}
            {checkingRules && <p role="status">正在检查新表的全部记录…</p>}
            {ruleResults && <div className="import-rule-results" role="status">
              <strong>已检查全部 {reuse.prepared.dataset.rows.length.toLocaleString()} 条新记录</strong>
              <ul>{ruleResults.map(({ rule, checked, failed, skipped }) => <li key={rule.id}>{batchRuleLabel(rule)} · 已检查 {checked.toLocaleString()} · 违规 {failed.toLocaleString()} · 跳过空值 {skipped.toLocaleString()}</li>)}</ul>
            </div>}
          </section>}
          <p>新数据从全部记录开始。{reuse.preview.resetCardFilters > 0 && `已为 ${reuse.preview.resetCardFilters} 张卡片去除旧筛选，并按新汇总口径命名。`}</p>
          <div className="import-dashboard-actions">
            <button type="button" className="button subtle" disabled={checkingRules} onClick={() => { setReuse(null); setError(""); requestAnimationFrame(() => reuseButton.current?.focus()); }}>返回检查字段</button>
            <button type="button" className="button subtle" disabled={checkingRules} onClick={() => void commitReuse(false)}>仅导入新数据</button>
            <button type="button" className="button primary" disabled={checkingRules || !(reuse.preview.board.cards.length || reuse.preview.rules.length)} onClick={() => void commitReuse(true)}>{reuse.preview.rules.length ? "导入并查看质量检查" : "导入并复用仪表盘"}</button>
          </div>
        </section>}
        {!busy && selected && !reuse && (
          <>
            <div className="diagnostic-controls">
              {combining && <label>来源文件<select aria-label="合并来源文件" value={sourceIndex} onChange={event => { setSourceIndex(Number(event.currentTarget.value)); setError(""); }}>
                {files.map((item, index) => <option key={index} value={index}>{index + 1}. {item.name}</option>)}
              </select></label>}
              <label>
                工作表
                <select
                  value={sheet}
                  onChange={(e) => chooseTable(Number(e.target.value), 0)}
                >
                  {sheets.map((s, i) => (
                    <option key={i} value={i}>
                      {s.sheet} · {Math.max(0, s.rowCount - 1)} 行
                    </option>
                  ))}
                </select>
              </label>
              <label>
                表头位置
                <select
                  value={header}
                  onChange={(e) => chooseTable(sheet, Number(e.target.value))}
                >
                  {selected.data.slice(0, IMPORT_HEADER_CHOICES).map((row, i) => (
                    <option key={i} value={i}>
                      第 {i + 1} 行 ·{" "}
                      {row.slice(0, 3).map(shown).join(" / ").slice(0, 65)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="diagnostic-table import-table">
              <table>
                <thead>
                  <tr>
                    {columns.map((c, i) => (
                      <th key={i}>
                        {c || "（空表头）"}
                        {purpose !== "reconcile" && <select
                          aria-label={"字段" + (c || String(i + 1)) + "的类型"}
                          value={types[c] || "auto"}
                          onChange={(e) =>
                            setTypes({
                              ...types,
                              [c]: e.target.value as FieldType | "auto",
                            })
                          }
                        >
                          <option value="auto">自动识别</option>
                          <option value="number">数值</option>
                          <option value="date">日期</option>
                          <option value="text">文本</option>
                        </select>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {body.map((row, i) => (
                    <tr key={i}>
                      {columns.map((_, j) => (
                        <td key={j}>{shown(row[j] ?? null).slice(0, 120)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {purpose !== "reconcile" && Object.values(types).some(type => type === "number" || type === "date") &&
              <label className="import-keep-invalid">
                <input type="checkbox" checked={keepInvalid} onChange={event => setKeepInvalid(event.target.checked)} />
                <span>保留类型异常，导入后修正</span>
              </label>}
            <p className="diagnostic-note">
              {purpose === "reconcile" ? "预览前五行。对账保留文本空格和底层数值。以文本保存带前导零的编号。公式取工作簿已保存的结果。" :
                combining ? "可逐份选择工作表和表头。字段按名称对齐，类型设置应用到整批文件。合并后会追加来源文件和位置两列。" :
                "预览前五行。自动识别会用文本保留带前导零的编号和超出安全精度的值。Excel 日期按单元格格式读取，公式使用已保存的结果。"}
            </p>
            <div className="diagnostic-heading">
              <small>{purpose === "reconcile" ? "空白行会跳过，证据会保留工作表的原始行号。" : "导入前自动保留当前工作，可在“我的数据集”恢复；保存失败时不切换数据。"}</small>
              {previewBatch && reuseEntryLabel && <button ref={reuseButton} type="button" className="button subtle" onClick={() => void confirm(true)}>{reuseEntryLabel}</button>}
              <button className="button primary" onClick={() => void confirm()}>
                {purpose === "reconcile" ? "使用此工作表" : combining ? "合并并导入" : "确认导入"} <ArrowRight size={14} />
              </button>
            </div>
          </>
        )}
        {!busy && !selected && (
          <button className="button subtle" onClick={onClose}>
            返回重新选择文件
          </button>
        )}
      </div>
    </div>
  );
}
