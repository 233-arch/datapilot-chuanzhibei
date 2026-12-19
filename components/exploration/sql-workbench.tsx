"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Download, FilePlus2, FileSearch, LoaderCircle, Play, Square, Table2 } from "lucide-react";
import { type Dataset, type FilterClause, type Plan, type Profile, filterDataset } from "@/lib/data-engine";
import { groupedSql, quoteSqlName, readOnlySql, sqlFields, sqlGroupRows, sqlResultCSV, SQL_RESULT_LIMIT, SQL_ROW_COLUMN, type SqlTrace } from "@/lib/sql-analysis";
import { ExcelExportButton } from "./excel-export";
import type { EvidenceSelection } from "./evidence";
import { captureSqlEvidence, sqlEvidenceScope, sqlResultDigest, type SqlEvidence } from "@/lib/sql-report";

type Engine = ReturnType<typeof import("@/lib/sql-runtime").openSqlSession>;
type Run = Awaited<ReturnType<Engine["query"]>> & { query: string; trace: SqlTrace | null; matchesSaved?: boolean };
const compact = new Intl.NumberFormat("zh-CN");
const detail = `SELECT *\nFROM dataset\nORDER BY "${SQL_ROW_COLUMN}";`;
const pageSize = 15;

export function SqlWorkbench({ dataset, profile, filters, rows, chart, marker, replay, onLeaveReplay, onCapture, onSource, onExport }: {
  dataset: Dataset;
  profile: Profile;
  filters: FilterClause[];
  rows: number;
  chart: Plan;
  marker: string;
  replay: SqlEvidence | null;
  onLeaveReplay: () => void;
  onCapture: (evidence: SqlEvidence) => void;
  onSource: (evidence: EvidenceSelection) => void;
  onExport: (name: string, content: string) => void;
}) {
  const fields = useMemo(() => sqlFields(profile), [profile]);
  const chartSample = useMemo(() => groupedSql(fields, chart), [fields, chart]);
  const [query, setQuery] = useState(replay?.query ?? chartSample?.query ?? detail);
  const [sourceRecipe, setSourceRecipe] = useState(replay ? { query: replay.query, trace: replay.trace } : chartSample);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [run, setRun] = useState<Run | null>(null);
  const [page, setPage] = useState(0);
  const [capturing, setCapturing] = useState(false);
  const captureJob = useRef<AbortController | null>(null);
  const session = useRef<Engine | null>(null);
  const job = useRef<AbortController | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const busy = Boolean(status);

  useEffect(() => {
    setRun(null);
    setError("");
    setStatus("");
    setCapturing(false);
    return () => {
      job.current?.abort();
      captureJob.current?.abort();
      captureJob.current = null;
      session.current?.close();
      session.current = null;
    };
  }, [dataset, fields, filters]);

  async function execute() {
    if (job.current || captureJob.current) return;
    setError("");
    try {
      readOnlySql(query);
    } catch (reason) {
      setError((reason as Error).message);
      return;
    }
    const current = new AbortController();
    job.current = current;
    setStatus("正在准备本机查询");
    const trace = query === sourceRecipe?.query ? sourceRecipe.trace : null;
    try {
      const { openSqlSession } = await import("@/lib/sql-runtime");
      if (current.signal.aborted) return;
      if (!session.current || session.current.closed) {
        const opened = openSqlSession(dataset, fields, filters, text => {
          if (session.current === opened && job.current && !job.current.signal.aborted) setStatus(text);
        });
        session.current = opened;
      }
      const measurement = await session.current.query(query);
      const matchesSaved = replay && query === replay.query ? (await sqlResultDigest(measurement.result)) === replay.digest : undefined;
      if (current.signal.aborted) return;
      setPage(0);
      setRun({ ...measurement, query, trace, matchesSaved });
    } catch (reason) {
      if (!current.signal.aborted) setError((reason as Error).message.slice(0, 700));
      if (job.current === current && session.current?.closed) session.current = null;
    } finally {
      if (job.current === current) {
        job.current = null;
        setStatus("");
      }
    }
  }

  function cancel() {
    job.current?.abort();
    session.current?.close();
    session.current = null;
    job.current = null;
    setStatus("");
  }

  async function capture() {
    if (!run || captureJob.current) return;
    const controller = new AbortController();
    captureJob.current = controller;
    setCapturing(true);
    setError("");
    try {
      const suffix = run.trace?.field.field || run.result.columns.slice(0, 2).join("、");
      const snapshot = await captureSqlEvidence({
        title: `SQL 查询 · ${suffix}`.slice(0, 100), datasetMarker: marker, version: run.version,
        query: run.query, filters, inputRows: rows, trace: run.trace, result: run.result,
      });
      if (!controller.signal.aborted) onCapture(snapshot);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "无法保存这次 SQL 查询。");
    } finally {
      if (captureJob.current === controller) {
        captureJob.current = null;
        if (!controller.signal.aborted) setCapturing(false);
      }
    }
  }

  function insertField(text: string) {
    const node = editor.current;
    if (!node) return;
    const start = node.selectionStart;
    setQuery(query.slice(0, start) + text + query.slice(node.selectionEnd));
    requestAnimationFrame(() => {
      node.focus();
      node.setSelectionRange(start + text.length, start + text.length);
    });
  }

  function openGroup(group: Run["result"]["rows"][number][number], trace: SqlTrace) {
    const source = sqlGroupRows(dataset, filters, trace, group);
    onSource({
      title: `${trace.field.field} · ${group ?? "NULL"} · SQL 来源`,
      dataset: source,
      ...(trace.metric ? { plan: { ...chart, metric: trace.metric.field, aggregate: "sum" as const } } : {}),
      description: trace.metric
        ? `此处包含该分组的原始记录。${trace.metric.field}缺失或无效的记录没有计入汇总。`
        : "此处展示该分组计入查询的原始记录。",
    });
  }

  const pages = Math.ceil((run?.result.rows.length ?? 0) / pageSize);
  return <section className="sql-workbench" aria-label="本机 SQL 查询">
    {replay && <div className="sql-workbench-bar sql-replay">
      <div><strong>复算报告中的查询</strong><p>{replay.title} · {sqlEvidenceScope(replay)}</p></div>
      <button className="button subtle" onClick={onLeaveReplay}>退出复算</button>
    </div>}
    <div className="sql-workbench-bar">
      <p><Table2 size={17} /> <code>dataset</code> · {compact.format(rows)} 条 · {fields.length} 个字段</p>
      <button className="button subtle" onClick={() => onSource({
        title: "SQL 输入范围 · 原始记录", dataset: filterDataset(dataset, filters, profile),
        description: "这里是应用工作区筛选后的 SQL 输入表。自写 SQL 的分组、连接和额外条件请查看执行语句。",
      })}><FileSearch size={16} />核对输入表</button>
    </div>
    <div className="sql-workbench-editor">
      <div className="sql-workbench-actions">
        <button className="button secondary" disabled={busy || !chartSample} onClick={() => {
          if (chartSample) { setSourceRecipe(chartSample); setQuery(chartSample.query); setError(""); }
        }}>使用当前图表口径</button>
        <button className="button subtle" disabled={busy} onClick={() => { setQuery(detail); setSourceRecipe(null); setError(""); }}>查看记录示例</button>
      </div>
      <label className="sql-workbench-label">SQL 查询
        <textarea ref={editor} value={query} onChange={event => setQuery(event.target.value)} rows={8}
          spellCheck={false} disabled={busy} maxLength={12000}
          onKeyDown={event => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); void execute(); }
          }} />
      </label>
      <details className="sql-fields">
        <summary>查看并插入字段</summary>
        <div className="sql-field-list">
          <button className="button subtle" disabled={busy} onClick={() => insertField(quoteSqlName(SQL_ROW_COLUMN))}><code>{SQL_ROW_COLUMN}</code><span>原表记录号</span></button>
          {fields.map(({ field, column, type }) => <button key={column} className="button subtle" disabled={busy} onClick={() => insertField(quoteSqlName(column))}>
            <code>{column}</code><span>{field !== column && `${field} · `}{type === "number" ? "数值" : type === "date" ? "日期" : "文本"}</span>
          </button>)}
        </div>
      </details>
      <div className="sql-workbench-actions">
        <button className="button primary" disabled={busy || capturing || !query.trim()} onClick={() => void execute()}><Play size={16} />运行查询</button>
        {busy && <button className="button subtle" onClick={cancel}><Square size={14} />停止查询</button>}
        <p>{busy ? <span role="status"><LoaderCircle size={16} className="spin" />{status}</span> : "浏览器内运行 · SELECT / WITH · Ctrl+Enter"}</p>
      </div>
      {error && <pre className="diagnostic-warning sql-error" role="alert">{error}</pre>}
    </div>
    {run && <section className="sql-workbench-results" aria-labelledby="sql-results-title">
      <header className="sql-workbench-bar">
        <div><h3 id="sql-results-title">查询结果</h3>
          <p role="status">{run.result.truncated ? `仅显示前 ${SQL_RESULT_LIMIT} 条` : `${run.result.rows.length} 条结果`} · 查询 {run.elapsedMs} ms · DuckDB {run.version}</p>
        </div>
        <div className="sql-workbench-actions">
          <button className="button primary" disabled={busy || capturing} onClick={() => void capture()}><FilePlus2 size={16} />{capturing ? "正在保存证据" : "加入洞察报告"}</button>
          {!!run.result.rows.length && <><button className="button secondary" onClick={() => onExport("DataPilot_SQL查询结果.csv", sqlResultCSV(run.result))}><Download size={16} />导出 CSV</button><ExcelExportButton dataset={() => ({ id: "sql-export", name: "DataPilot_SQL查询结果.xlsx", source: "upload", createdAt: "", columns: run.result.columns, rows: run.result.rows.map(row => Object.fromEntries(run.result.columns.map((column, index) => [column, row[index]]))) })} /></>}
        </div>
      </header>
      {run.matchesSaved !== undefined && <p role="status" className={run.matchesSaved ? "diagnostic-note" : "diagnostic-warning"}>
        {run.matchesSaved ? "本次复算与报告保存的结果窗口一致。" : "本次复算与报告保存的结果窗口不同，请核对排序和计算口径。"}
      </p>}
      {run.query !== query && <p className="diagnostic-note">编辑器内容已改变，当前显示上次运行的结果。</p>}
      {run.result.clippedCells && <p className="diagnostic-warning">超长单元格已缩短，CSV 使用相同展示值。</p>}
      <details className="sql-fields"><summary>本次执行口径</summary>
        <pre className="sql-executed">{run.query}</pre>
        <p className="diagnostic-note">{filters.length ? `执行前应用 ${filters.length} 项工作区筛选` : "执行前使用当前全部记录"}。原表里的无效数值和日期按 NULL 处理。</p>
      </details>
      {run.result.rows.length ? <>
        <div className={`sql-table-scroll${run.result.columns.length + Number(Boolean(run.trace)) <= 4 ? " is-compact" : ""}`} tabIndex={0} role="region" aria-label="SQL 结果表，可横向滚动">
          <table><thead><tr>{run.result.columns.map((column, i) => <th key={i} scope="col">{column}</th>)}{run.trace && <th scope="col">来源</th>}</tr></thead>
            <tbody>{run.result.rows.slice(page * pageSize, (page + 1) * pageSize).map((row, i) =>
              <tr key={i}>{row.map((value, column) => <td key={column}>{value === null ? <em>NULL</em> : value}</td>)}
                {run.trace && <td><button type="button" className="text-button" onClick={() => openGroup(row[0], run.trace!)}>核对来源</button></td>}
              </tr>)}
            </tbody>
          </table>
        </div>
        {pages > 1 && <nav className="sql-workbench-actions" aria-label="查询结果分页">
          <button className="button subtle" disabled={page === 0} onClick={() => setPage(page - 1)}><ArrowLeft size={15} />上一页</button>
          <p>第 {page + 1} / {pages} 页</p>
          <button className="button subtle" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>下一页<ArrowRight size={15} /></button>
        </nav>}
      </> : <p className="diagnostic-note">查询没有返回记录。可以放宽筛选或检查条件。</p>}
    </section>}
  </section>;
}
