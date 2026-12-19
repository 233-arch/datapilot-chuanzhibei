"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Download, FileSearch, X } from "lucide-react";
import type { Cell, Dataset, Profile, QualityChange } from "@/lib/data-engine";
import {
  exportQualityCorrections, issueLabels, readQualityIndex, validateQualityValue,
  QUALITY_CELL_LIMIT, QUALITY_CORRECTION_LIMIT, QUALITY_EXPORT_LIMIT, QUALITY_PAGE_SIZE, type IssueKind, type QualityIssue,
} from "@/lib/quality-audit";
import { useQualityIndex } from "./use-quality-index";

const cellKey = (issue: { row: number; field: string }) => JSON.stringify([issue.row, issue.field]);
const cellText = (value: Cell) => value === null || value === "" ? "空值" : String(value);

export function QualityAudit({ dataset, profile, onExport, onCorrect }: {
  dataset: Dataset; profile: Profile; onExport: (data: Dataset | { name: string; file: Blob }) => void; onCorrect: (changes: QualityChange[]) => Promise<void>;
}) {
  const [kind, setKind] = useState<IssueKind | "">("");
  const [field, setField] = useState("");
  const [record, setRecord] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<QualityIssue | null>(null);
  const [status, setStatus] = useState("");
  const [input, setInput] = useState("");
  const [changes, setChanges] = useState<QualityChange[]>([]);
  const [saveError, setSaveError] = useState("");
  const [editError, setEditError] = useState("");
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const recordPanel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (selected) recordPanel.current?.focus(); }, [selected]);
  const query = useMemo(() => ({ kind: kind || undefined, field: field || undefined, row: record ? Number(record) : undefined }), [kind, field, record]);
  const { index, error, retry, exportIssues: exportCurrentIssues } = useQualityIndex(dataset, profile.fields);
  const audit = useMemo(() => index && readQualityIndex(dataset, index, query, QUALITY_PAGE_SIZE, page * QUALITY_PAGE_SIZE),
    [dataset, index, query, page]);
  const pages = Math.max(1, Math.ceil((audit?.total ?? 0) / QUALITY_PAGE_SIZE));
  const counts = index?.counts ?? { missing: profile.missing, duplicate: profile.duplicates,
    invalid: profile.fields.filter(item => !dataset.batchSourceColumns?.includes(item.name)).reduce((sum, item) => sum + item.invalid, 0) };
  const row = selected ? dataset.rows[selected.row - 1] : null;
  const revision = dataset.qualityRevision;
  const goToPage = (next: number) => { setPage(next); setSelected(null); };
  const reset = () => { goToPage(0); setStatus(""); };

  function selectIssue(issue: QualityIssue, button: HTMLButtonElement) {
    trigger.current = button;
    setSelected(issue);
    setInput(changes.find(change => cellKey(change) === cellKey(issue))?.after ?? "");
    setEditError("");
  }

  function stageChange() {
    if (!selected || selected.kind === "duplicate") return;
    const key = cellKey(selected);
    if (changes.length >= QUALITY_CORRECTION_LIMIT && !changes.some(change => cellKey(change) === key)) {
      setEditError(`一次最多暂存 ${QUALITY_CORRECTION_LIMIT} 项，请先保存已确认的修正。`);
      return;
    }
    try {
      const after = validateQualityValue(input, profile.fields.find(item => item.name === selected.field)?.type);
      setChanges(previous => [...previous.filter(change => cellKey(change) !== key), { row: selected.row, field: selected.field, before: selected.value, after }]);
      setSelected(null);
      setSaveError("");
      setStatus(`已暂存第 ${selected.row} 条「${selected.field}」的修正`);
      trigger.current?.focus();
    } catch (err) { setEditError((err as Error).message); }
  }

  async function saveChanges() {
    if (!changes.length || saving) return;
    setSaving(true);
    setSaveError("");
    try { await onCorrect(changes); }
    catch (err) { setSaveError(err instanceof Error ? err.message : "保存修正版失败，请重试。"); }
    finally { setSaving(false); }
  }

  async function exportIssues() {
    if (!audit || exporting) return;
    setExporting(true);
    try {
      const file = await exportCurrentIssues(query);
      onExport(file);
      setStatus(`已生成 ${audit.total.toLocaleString()} 项问题清单，请查看浏览器下载。`);
    } catch (error) {
      if ((error as Error).name !== "AbortError") setStatus(error instanceof Error ? error.message : "导出失败，请缩小范围重试。");
    } finally { setExporting(false); }
  }

  function changeKind(next: IssueKind | "") {
    setKind(next);
    if (next === "duplicate") setField("");
    reset();
  }

  return <section className="quality-audit chart-card" aria-labelledby="quality-audit-title">
    <header className="card-heading">
      <div><h3 id="quality-audit-title" tabIndex={-1}><FileSearch size={20} />问题记录定位</h3>
        <p>从 1 开始按完整数据集编号。可核对整行，也可为缺失值或类型异常填写已确认的新值。</p></div>
      <button className="button subtle" disabled={exporting || !audit?.total || audit.total > QUALITY_EXPORT_LIMIT} onClick={() => void exportIssues()}>
        <Download size={16} />{exporting ? "正在生成清单…" : "导出问题清单"}
      </button>
    </header>
    {revision && <details className="quality-changes">
      <summary>已应用 {revision.changes.length} 项修正</summary>
      <p>原数据集 · {revision.sourceName}</p>
      <ChangeTable changes={revision.changes} />
      <button className="button subtle" onClick={() => onExport(exportQualityCorrections(dataset))}>
        <Download size={16} />导出修改清单
      </button>
    </details>}
    {!!changes.length && <section className="quality-changes" aria-labelledby="quality-changes-title">
      <h4 id="quality-changes-title">待保存 {changes.length} 项修正</h4>
      <p>保存后生成独立副本。原数据与分析记录保存在「我的数据集」。</p>
      <ChangeTable changes={changes} onRemove={saving ? undefined : key => {
        setChanges(previous => previous.filter(change => cellKey(change) !== key));
        setSaveError("");
      }} />
      <button className="button primary" disabled={saving} onClick={() => void saveChanges()}>{saving ? "正在保存…" : "保存为修正版"}</button>
      {saveError && <p role="alert" className="quality-change-error">{saveError}</p>}
    </section>}
    <div className="quality-audit-stats">{(["missing", "invalid", "duplicate"] as const).map(key =>
      <button key={key} aria-pressed={kind === key} onClick={() => changeKind(kind === key ? "" : key)}>
        <span>{issueLabels[key]}</span><strong>{counts[key].toLocaleString()}</strong><small>{key === "duplicate" ? "条多余记录" : "个单元格"}</small>
      </button>)}</div>
    <div className="quality-audit-toolbar">
      <label>问题类型<select value={kind} onChange={e => changeKind(e.target.value as IssueKind | "")}>
        <option value="">全部类型</option>{Object.entries(issueLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>检查字段<select value={field} disabled={kind === "duplicate"} onChange={e => { setField(e.target.value); reset(); }}>
        <option value="">全部字段（含重复记录）</option>{profile.fields.filter(f => !dataset.batchSourceColumns?.includes(f.name)).map(f => <option key={f.name}>{f.name}</option>)}
      </select></label>
      <label>记录序号<input type="number" min={1} max={dataset.rows.length} step={1} value={record}
        onChange={e => { setRecord(e.target.value); reset(); }} placeholder="全部记录" /></label>
      {audit && <span>{audit.total.toLocaleString()} 项问题 · 涉及 {audit.affectedRows.toLocaleString()} 条记录</span>}
    </div>
    {!audit && (error ? <div className="quality-audit-notice">
      <p role="alert">{error}</p><button className="button subtle" onClick={retry}>重新检查</button>
    </div> : <p className="quality-audit-notice" role="status">正在后台扫描问题记录…</p>)}
    {audit && (audit.total > 0 ? <>
      <div className="table-overflow" role="region" aria-label="质量问题列表，可横向滚动" tabIndex={0}>
        <table className="data-table">
          <thead><tr><th scope="col">记录</th><th scope="col">类型 / 字段</th><th scope="col">原始值</th><th scope="col">核对建议</th><th scope="col">操作</th></tr></thead>
          <tbody>{audit.samples.map(issue => <tr key={cellKey(issue)}>
            <td>#{issue.row}</td><td><span className={`quality-issue-tag ${issue.kind}`}>{issueLabels[issue.kind]}</span><strong>{issue.field || "整行"}</strong></td>
            <td><span className="quality-issue-value" title={String(issue.value ?? "")}>{issue.kind === "duplicate" ? "整行相同" : cellText(issue.value)}</span></td>
            <td>{issue.detail}</td><td><button className="text-button" disabled={saving} onClick={event => selectIssue(issue, event.currentTarget)}
              aria-label={`查看第 ${issue.row} 条完整记录${issue.field ? ` · ${issue.field}` : ""}`}>{changes.some(change => cellKey(change) === cellKey(issue)) ? "已暂存" : "查看记录"}</button></td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="quality-audit-footer">
        <span>{`第 ${(page * QUALITY_PAGE_SIZE + 1).toLocaleString()}–${(page * QUALITY_PAGE_SIZE + audit.samples.length).toLocaleString()} 项，共 ${audit.total.toLocaleString()} 项`}</span>
        {pages > 1 && <nav aria-label="问题列表分页">
          <button className="icon-button" aria-label="问题首页" disabled={page === 0} onClick={() => goToPage(0)}><ChevronsLeft size={18} /></button>
          <button className="icon-button" aria-label="问题上一页" disabled={page === 0} onClick={() => goToPage(page - 1)}><ChevronLeft size={18} /></button>
          <span>{page + 1} / {pages}</span>
          <button className="icon-button" aria-label="问题下一页" disabled={page + 1 >= pages} onClick={() => goToPage(page + 1)}><ChevronRight size={18} /></button>
          <button className="icon-button" aria-label="问题末页" disabled={page + 1 >= pages} onClick={() => goToPage(pages - 1)}><ChevronsRight size={18} /></button>
        </nav>}
      </div>
    </> : <div className="quality-audit-empty"><CheckCircle2 size={26} /><strong>{kind || field || record ? "当前条件下没有问题记录" : "本次规则检查未发现问题"}</strong><p>类型检查根据当前字段类型判断。</p></div>)}
    {audit && audit.total > QUALITY_EXPORT_LIMIT && <p className="quality-audit-notice">单次导出最多 50,000 项问题，请按字段或类型缩小范围后分批导出。</p>}
    {row && selected && <div ref={recordPanel} tabIndex={-1} className="quality-record" role="region" aria-label={`第 ${selected.row} 条完整记录`}>
      <header><strong>第 {selected.row} 条完整记录</strong><button className="icon-button" aria-label="关闭完整记录" onClick={() => { setSelected(null); trigger.current?.focus(); }}><X size={18} /></button></header>
      <dl>{dataset.columns.map(column => <div key={column}><dt>{column}</dt><dd>{cellText(row[column])}</dd></div>)}</dl>
      {selected.kind !== "duplicate" && <form className="quality-editor" onSubmit={event => { event.preventDefault(); stageChange(); }}>
        <label>修正「{selected.field}」<input value={input} maxLength={QUALITY_CELL_LIMIT} disabled={saving}
          onChange={event => { setInput(event.target.value); setEditError(""); }} placeholder="填写已核实的值" /></label>
        <button className="button subtle" disabled={saving || !input.trim()} type="submit">暂存修正</button>
        {editError && <p role="alert" className="quality-change-error">{editError}</p>}
      </form>}
    </div>}
    {status && <p className="quality-audit-notice" role="status">{status}</p>}
  </section>;
}

function ChangeTable({ changes, onRemove }: { changes: QualityChange[]; onRemove?: (key: string) => void }) {
  return <div className="table-overflow" role="region" aria-label="修改清单，可横向滚动" tabIndex={0}>
    <table className="data-table">
      <thead><tr><th scope="col">记录</th><th scope="col">字段</th><th scope="col">原值</th><th scope="col">修正值</th>{onRemove && <th scope="col">操作</th>}</tr></thead>
      <tbody>{changes.map(change => <tr key={cellKey(change)}><td>#{change.row}</td><td>{change.field}</td>
        <td className="quality-change-value">{cellText(change.before)}</td><td className="quality-change-value">{change.after}</td>
        {onRemove && <td><button className="text-button" onClick={() => onRemove(cellKey(change))}
          aria-label={`移除第 ${change.row} 条「${change.field}」的修正`}>移除</button></td>}
      </tr>)}</tbody>
    </table>
  </div>;
}
