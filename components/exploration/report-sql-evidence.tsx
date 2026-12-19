"use client";

import { ArrowDown, ArrowUp, Code2, Eye, RotateCcw, X } from "lucide-react";
import { sqlEvidenceScope, sqlEvidenceWindow, type SqlEvidence } from "@/lib/sql-report";

export function SqlEvidenceTable({ item }: { item: SqlEvidence }) {
  if (!item.rows.length) return <p className="product-hint">查询没有返回记录。</p>;
  return <div className="sql-table-scroll" role="region" aria-label="保存的 SQL 结果，可横向滚动" tabIndex={0}>
    <table><thead><tr>{item.columns.map((column, i) => <th key={i} scope="col">{column}</th>)}</tr></thead>
      <tbody>{item.rows.map((row, i) => <tr key={i}>{row.map((value, j) => <td key={j}>{value === null ? <em>NULL</em> : value}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}

export function ReportSqlEvidence({ items, valid, onChange, onReplay, onInput }: {
  items: SqlEvidence[];
  valid: SqlEvidence[];
  onChange: (items: SqlEvidence[]) => void;
  onReplay: (item: SqlEvidence) => void;
  onInput: (item: SqlEvidence) => void;
}) {
  if (!items.length) return null;
  const ids = new Set(valid.map(item => item.id));
  const patch = (id: string, update: Partial<Pick<SqlEvidence, "included" | "title">>) =>
    onChange(items.map(item => item.id === id ? { ...item, ...update } : item));
  const move = (index: number, offset: number) => {
    const arranged = [...items];
    [arranged[index], arranged[index + offset]] = [arranged[index + offset], arranged[index]];
    onChange(arranged);
  };
  return <section className="report-composition" aria-labelledby="report-sql-title">
    <header><div><h2 id="report-sql-title">SQL 查询证据 <span>{valid.filter(item => item.included).length} / {items.length}</span></h2>
      <p>保留执行时的数据范围和结果窗口。在报告中打开记录后，可按原范围复算。</p>
    </div></header>
    <div className="report-insight-list">{items.map((item, i) => {
      const current = ids.has(item.id);
      const checked = current && item.included;
      return <article key={item.id} className={`report-insight${checked ? " included" : ""}`}>
        <label className="report-checkbox"><input type="checkbox" checked={checked} disabled={!current}
          aria-label={`纳入报告：${item.title}`} onChange={() => patch(item.id, { included: !item.included })} /><Code2 size={18} /></label>
        <div className="report-insight-body">
          <div className="report-insight-tags"><span>SQL 查询记录</span><span>DuckDB {item.version}</span></div>
          <h3>{item.title}</h3>
          <p>{sqlEvidenceScope(item)}</p>
          <p>{sqlEvidenceWindow(item)}</p>
          {!current && <p className="diagnostic-warning">当前数据已变化。这项记录可查看，需在对应数据上重新查询后再加入报告。</p>}
          <details className="sql-fields">
            <summary>查看语句与保存结果</summary>
            <pre className="sql-executed">{item.query}</pre>
            <SqlEvidenceTable item={item} />
            <details className="sql-evidence-digest">
              <summary>查看结果校验值</summary>
              <code aria-label="结果窗口 SHA-256">{item.digest}</code>
            </details>
          </details>
          <div className="report-insight-actions">
            <button type="button" disabled={!current} onClick={() => onReplay(item)}>打开复算<RotateCcw size={15} /></button>
            <button type="button" disabled={!current} onClick={() => onInput(item)}>核对输入表<Eye size={15} /></button>
          </div>
          <details className="sql-fields">
            <summary>整理查询章节</summary>
            <form className="report-sql-rename" key={item.title} onSubmit={event => {
              event.preventDefault();
              const title = String(new FormData(event.currentTarget).get("title") ?? "").trim();
              if (title) patch(item.id, { title });
            }}>
              <label className="product-field">章节名称<input name="title" defaultValue={item.title} required maxLength={100} /></label>
              <button className="button subtle">保存名称</button>
            </form>
            <div className="report-insight-actions">
              <button type="button" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={15} />上移</button>
              <button type="button" disabled={i === items.length - 1} onClick={() => move(i, 1)}><ArrowDown size={15} />下移</button>
              <button type="button" onClick={() => onChange(items.filter(other => other.id !== item.id))}><X size={15} />移除查询证据</button>
            </div>
          </details>
        </div>
      </article>;
    })}</div>
  </section>;
}
