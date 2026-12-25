"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, LoaderCircle } from "lucide-react";
import { backgroundTask } from "@/lib/background";
import { validateImportFileSize, type Cell, type Dataset } from "@/lib/data-engine";
import { followUpFieldValues, followUpLabels, followUpRunLabel, followUpSourceRows, type FollowUpItem, type FollowUpResult, type FollowUpStatus } from "@/lib/reconcile-follow-up";
import type { ConfirmedImage } from "@/lib/image-table-evidence";
import { reconciliationFieldLabel, type ReconcilePlan, type ReconcileReport } from "@/lib/reconcile";
import { orderByReconcileDifference } from "@/lib/reconcile-order";
import { SourceRecord } from "./reconcile-source-record";
import { ReconcileOrderControl } from "./reconcile-order-control";
import { ReconcilePolicyCitation } from "./reconcile-policy";

const SAMPLE = "登记编号,登记金额,备注\n001,450.00,已登记\n002,320.50,已补正\n003,610.00,已登记\n004,90.00,待补凭证\n005,18.00,新增登记\n";
const PAGE_SIZE = 10;
const keyLabel = (item: FollowUpItem) => item.key?.join(" / ") || "缺少匹配键";
const show = (value: Cell) => value === null || value === "" ? "—" : value;
const revisedDifference = (item: FollowUpItem, field: number) =>
  item.status !== "ambiguous" && item.after.length === 1 ? item.after[0].fields[field]?.delta : undefined;

function RowReferences({ label, indexes }: { label: string; indexes: number[] }) {
  if (!indexes.length) return null;
  return <p>{label}第 {indexes.slice(0, 8).map(index => index + 1).join("、")} 条{indexes.length > 8 && `等 ${indexes.length.toLocaleString()} 条`}</p>;
}

export function FollowUpFields({ item, left, right, result, plan }: {
  item: FollowUpItem; left: Dataset; right: Dataset; result: FollowUpResult; plan: ReconcilePlan;
}) {
  const sum = plan.mode === "sum";
  return <ul className="follow-up-fields">{followUpFieldValues(item, left, right, result, plan).map((field, index) => {
    const current = item.after[0]?.fields[index];
    const policy = plan.fields[index].policy;
    return <li key={index}>
      <strong>{field.label}</strong>
      <dl>
        <div><dt>{sum ? "基准合计" : "基准值"}</dt><dd>{show(field.base)}</dd></div>
        <div><dt>{sum ? "原对照合计" : "原对照值"}</dt><dd>{show(field.before)}</dd></div>
        <div className={current?.status === "same" ? "is-verified" : ""}>
          <dt>{sum ? "新版对照合计" : "新版对照值"}</dt><dd>{show(field.after)}</dd>
        </div>
      </dl>
      <div className="follow-up-change">
        {field.beforeDelta !== null && <span>原差额 {field.beforeDelta}</span>}
        {field.beforeDelta !== null && field.afterDelta !== null && <span aria-hidden="true">→</span>}
        {field.afterDelta !== null && <strong>新版差额 {field.afterDelta}</strong>}
        {current && <span className={`reconcile-badge ${current.status === "same" ? "okay" : "review"}`}>{reconciliationFieldLabel(current)}</span>}
      </div>
      {current?.totals && !!(current.totals.invalidLeft || current.totals.invalidRight) &&
        <p>无效记录 {current.totals.invalidLeft} 条基准 / {current.totals.invalidRight} 条新版对照</p>}
      {policy && <details className="reconcile-result-policy"><summary>查看判定依据 · {policy.version} 版</summary><ReconcilePolicyCitation policy={policy} /></details>}
    </li>;
  })}</ul>;
}

export function ReconcileFollowUp({ panelRef, left, right, plan, prior, photo, sample, preview, disabled, result, restored, onWorkbook, onCompared, onHandoff, onExport }: {
  preview?: React.ReactNode;
  panelRef: React.RefObject<HTMLDetailsElement | null>;
  left: Dataset;
  right: Dataset;
  plan: ReconcilePlan;
  prior: ReconcileReport;
  photo?: ConfirmedImage;
  sample: boolean;
  disabled: boolean;
  result: FollowUpResult | null;
  restored: boolean;
  onWorkbook: (file: File, accept: (data: Dataset) => void) => void;
  onCompared: (result: FollowUpResult) => void;
  onHandoff: () => void;
  onExport: (csv: string, scoped: boolean) => void;
}) {
  const [busy, setBusy] = useState<"read" | "export" | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<FollowUpStatus | "all">("all");
  const [sortField, setSortField] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<FollowUpItem | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const evidence = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => { if (result) heading.current?.focus(); }, [result]);
  useEffect(() => { if (selected) evidence.current?.focus(); }, [selected]);

  async function run<T>(mode: NonNullable<typeof busy>, work: (signal: AbortSignal) => Promise<T>, apply: (result: T) => void) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(mode);
    setError("");
    try {
      const updated = await work(controller.signal);
      if (!controller.signal.aborted) apply(updated);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "复验未完成，请重试。");
    } finally {
      if (active.current === controller) { active.current = null; setBusy(null); }
    }
  }

  function exportResults(indexes?: readonly number[]) {
    if (!result) return;
    void run("export", signal => backgroundTask<string>("reconcile-follow-up-export", { left, right, result, plan, indexes }, signal),
      csv => onExport(csv, indexes !== undefined));
  }

  function check(source: File | Dataset) {
    void run("read", signal => {
      if (source instanceof File) {
        validateImportFileSize(source.size);
        if (!/\.(?:csv|tsv)$/iu.test(source.name)) throw new Error("请选择 XLSX、CSV 或 TSV 格式的新版对照表。");
        return backgroundTask<FollowUpResult>("reconcile-follow-up", { left, prior, plan, file: source }, signal);
      }
      return backgroundTask<FollowUpResult>("reconcile-follow-up", { left, prior, plan, updated: source }, signal);
    }, next => {
      onCompared(next); setFilter("all"); setQuery(""); setPage(1); setSelected(null);
    });
  }

  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase();
    const matches = (result?.items ?? []).flatMap((item, index) =>
      (filter === "all" || filter === item.status) && (!terms || keyLabel(item).toLowerCase().includes(terms)) ? [{ item, index }] : []);
    return sortField === null ? matches : orderByReconcileDifference(matches, ({ item }) => revisedDifference(item, sortField));
  }, [result, filter, query, sortField]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const shown = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const sources = selected ? followUpSourceRows(selected) : null;
  const summing = plan.mode === "sum";
  const hasScopedExport = result && filtered.length > 0 && (filtered.length !== result.items.length || sortField !== null);

  return <details ref={panelRef} className="reconcile-review-tools reconcile-follow-up" open={restored || undefined}>
    <summary>核对新版对照表</summary>
    <p>{summing ? "沿用基准表和汇总容差，按编号比对初版与新版合计。缺键记录需单独核对。" : "沿用本次对账的基准表和比较规则。新旧表按匹配键对照，重复键、缺键和手工配对项需单独核对。"}</p>
    <div className="reconcile-actions">
      <button type="button" className="button subtle" disabled={disabled || !!busy} onClick={() => input.current?.click()}>选择新版文件</button>
      {sample && <button type="button" className="button subtle" disabled={disabled || !!busy}
        onClick={() => check(new File([SAMPLE], "校园报账登记表_合成修正版.csv"))}>试用合成修正表</button>}
      <input hidden ref={input} type="file" accept=".csv,.tsv,.xlsx" aria-label="选择新版对照表"
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file && /\.xlsx$/iu.test(file.name)) onWorkbook(file, check);
          else if (file) check(file);
        }} />
    </div>
    {busy && <div className="reconcile-status" role="status">
      <LoaderCircle size={17} className="spin" />{busy === "read" ? "正在复算新版对照表…" : "正在生成复验 CSV…"}
      <button type="button" className="text-button" onClick={() => active.current?.abort()}>取消</button>
    </div>}
    {error && <p className="diagnostic-warning" role="alert">{error}</p>}
    {result && <section className="reconcile-follow-up-results" aria-label="新版对账复验">
      <div className="reconcile-heading"><div>
        <h3 ref={heading} tabIndex={-1}>新版对账复验</h3>
        <p>{result.updated.name} · {result.updated.rows.length.toLocaleString()} 条记录</p>
      </div>
        <div className="reconcile-actions">
          <button type="button" className="button subtle" disabled={disabled || !!busy} onClick={onHandoff}>保存复验交接</button>
          <button type="button" className="button subtle" disabled={disabled || !!busy}
            onClick={() => exportResults()}>
            <ArrowDownToLine size={16} />导出复验 CSV
          </button>
        </div></div>
      {preview}
      {result.items.length ? <>
        <ul className="follow-up-counts" aria-label="复验概况">
          {Object.entries(result.counts).map(([key, count]) => count > 0 && <li key={key}>
            <span>{followUpLabels[key as FollowUpStatus]}</span><strong>{count.toLocaleString()}</strong>
          </li>)}
        </ul>
        <div className="reconcile-filter">
          <label>复验结论<select aria-label="复验结论" value={filter} onChange={event => {
            setFilter(event.currentTarget.value as typeof filter); setPage(1); setSelected(null);
          }}>
            <option value="all">全部待看记录（{result.items.length.toLocaleString()}）</option>
            {Object.keys(followUpLabels).map(key => {
              const status = key as FollowUpStatus;
              return !!result.counts[status] && <option key={key} value={status}>{followUpLabels[status]}（{result.counts[status].toLocaleString()}）</option>;
            })}
          </select></label>
          <label>查找复验匹配键<input aria-label="查找复验匹配键" value={query} onChange={event => {
            setQuery(event.currentTarget.value); setPage(1); setSelected(null);
          }} placeholder="例如 002" /></label>
          <ReconcileOrderControl label="新版排序" fields={plan.fields} value={sortField} onChange={field => { setSortField(field); setPage(1); setSelected(null); }} />
        </div>
        {sortField !== null && <p className="reconcile-hint reconcile-order-hint">按新版所选字段的差额幅度排序，需单独核对或无法计算差额的记录置于末尾。</p>}
        {shown.length > 0 ? <div className="reconcile-table-wrap" role="region" aria-label="复验结果表" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">匹配键</th><th scope="col">复验结论</th><th scope="col">原判定</th><th scope="col">新版判定</th>{sortField !== null && <th scope="col">新版差额</th>}<th scope="col">证据</th></tr></thead>
            <tbody>{shown.map(({ item, index }) => <tr key={index}>
              <td>{keyLabel(item)}</td><td><span className={`reconcile-badge ${item.status === "resolved" ? "okay" : "review"}`}>{followUpLabels[item.status]}</span></td>
              <td>{followUpRunLabel(item.before)}</td><td>{followUpRunLabel(item.after)}</td>
              {sortField !== null && <td className="reconcile-delta-col">{revisedDifference(item, sortField) ?? "—"}</td>}
              <td><button type="button" className="text-button" aria-label={`查看 ${keyLabel(item)} 的复验证据`} aria-expanded={selected === item} onClick={event => {
                trigger.current = event.currentTarget; setSelected(item);
                if (selected === item) evidence.current?.focus();
              }}>查看证据</button></td>
            </tr>)}</tbody>
          </table>
        </div> : <p role="status">当前筛选下没有复验记录。</p>}
        {(pages > 1 || hasScopedExport) && <div className="reconcile-pages">
          <span>第 {page} / {pages} 页 · 共 {filtered.length.toLocaleString()} 项</span>
          <div className="reconcile-actions">
            {pages > 1 && <><button type="button" className="button subtle" disabled={page === 1} onClick={() => { setPage(page - 1); setSelected(null); }}>复验上一页</button>
            <button type="button" className="button subtle" disabled={page === pages} onClick={() => { setPage(page + 1); setSelected(null); }}>复验下一页</button></>}
            {hasScopedExport && <button type="button" className="button subtle" disabled={disabled || !!busy}
              onClick={() => exportResults(filtered.map(entry => entry.index))}><ArrowDownToLine size={16} />导出筛选复验 CSV</button>}
          </div>
        </div>}
        {selected && sources && <div key={result.items.indexOf(selected)} className="reconcile-evidence" role="region" aria-label={`${keyLabel(selected)} 的复验证据`}>
          <div className="reconcile-heading"><div>
            <h4 ref={evidence} tabIndex={-1}>{keyLabel(selected)} · {followUpLabels[selected.status]}</h4>
            <p>{followUpRunLabel(selected.before)} → {followUpRunLabel(selected.after)}</p>
          </div><button type="button" className="text-button" onClick={() => { setSelected(null); trigger.current?.focus(); }}>关闭证据</button></div>
          <RowReferences label="基准表" indexes={sources.baseline} />
          <RowReferences label="原对照表" indexes={sources.initial} />
          <RowReferences label="新版对照表" indexes={sources.revision} />
          {selected.status === "ambiguous" ? <p>请按原始行号核对这些记录。新版从头匹配，手工配对需重新确认。</p>
            : <FollowUpFields item={selected} left={left} right={right} result={result} plan={plan} />}
          <details className="reconcile-follow-up-sources">
            <summary>查看三份原始记录</summary>
            <div className="reconcile-sources">
              <SourceRecord title="基准表" dataset={left} rows={sources.baseline} image={photo} />
              <SourceRecord title="原对照表" dataset={right} rows={sources.initial} />
              <SourceRecord title="新版对照表" dataset={result.updated} rows={sources.revision} />
            </div>
          </details>
        </div>}
      </> : <p role="status">新旧两次均通过核对，暂无需要追踪的记录。</p>}
    </section>}
  </details>;
}
