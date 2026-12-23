"use client";
import { useState } from "react";
import {
  Download,
  Filter,
  Search,
  FileSearch,
  ShieldCheck,
} from "lucide-react";
import { type Dataset, type Plan, numeric } from "@/lib/data-engine";
export type EvidenceSelection = {
  title: string;
  dataset: Dataset;
  plan?: Plan;
  group?: string;
  sourceRow?: number;
  sourceRows?: number[];
  description?: string;
  reportTrace?: { source: Dataset; marker: string };
};
export function EvidenceView({
  selection,
  onExport,
  onFilter,
  dimensions = [],
  onDrill,
}: {
  selection: EvidenceSelection;
  onExport: (dataset: Dataset) => void | Promise<void>;
  onFilter?: () => void;
  dimensions?: string[];
  onDrill?: (field: string) => void;
}) {
  const [search, setSearch] = useState(""),
    [page, setPage] = useState(1);
  const [nextDimension, setNextDimension] = useState(dimensions[0] || "");
  const [exporting, setExporting] = useState(false);
  const dataset = selection.dataset;
  const rows = dataset.rows.flatMap((row, index) =>
      !search ||
      dataset.columns.some((c) =>
        String(row[c] ?? "")
          .toLowerCase()
          .includes(search.toLowerCase()),
      ) ? [{ row, index }] : [],
  );
  const plan = selection.plan;
  const valid = plan
    ? dataset.rows.filter(
        (r) => plan.aggregate === "count" || numeric(r[plan.metric]) !== null,
      ).length
    : dataset.rows.length;
  async function exportRows() {
    if (exporting) return;
    setExporting(true);
    try {
      const numbers = selection.sourceRows;
      if (numbers && !selection.reportTrace) {
        let label = "原表记录序号";
        for (let suffix = 2; dataset.columns.includes(label); suffix++) label = "原表记录序号 " + suffix;
        await onExport({ ...dataset, columns: [label, ...dataset.columns],
          rows: rows.map(({ row, index }) => ({ ...row, [label]: numbers[index] })) });
      } else {
        await onExport({ ...dataset, rows: rows.map(({ row }) => row) });
      }
    }
    finally { setExporting(false); }
  }
  return (
    <div className="evidence-view">
      <div className="evidence-summary">
        <span>
          <FileSearch size={16} />
          <strong>{dataset.rows.length.toLocaleString()}</strong> 条来源记录
        </span>
        {plan && <span>
          <ShieldCheck size={15} />
          {valid.toLocaleString()} 条参与指标计算
        </span>}
      </div>
      <p className="evidence-caption">
        {selection.description || "这里展示当前筛选和图表分组对应的原始记录，包含被排除的缺失指标，方便核对口径。"}
      </p>
      {selection.sourceRows && !selection.reportTrace && <p className="evidence-caption">
        序号对应当前数据集筛选前的记录顺序。导出保留序号，仅包含搜索匹配的记录。
      </p>}
      {selection.reportTrace && <p className="evidence-caption">复算明细按图表的筛选范围导出，包含分组、指标原值、原表记录序号和计算状态。{selection.reportTrace.source.batchSourceColumns && "合并数据还会带上来源文件和位置。"}</p>}
      <div className="evidence-toolbar">
        <div className="search-box">
          <Search size={14} />
          <input
            aria-label="搜索来源明细"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="在来源明细中搜索…"
          />
        </div>
        <div>
          {onFilter && (
            <button className="button primary" onClick={onFilter}>
              <Filter size={13} />
              联动筛选此分组
            </button>
          )}
          <button
            className="button subtle"
            disabled={exporting || (selection.reportTrace ? !dataset.rows.length : !rows.length)}
            onClick={() => void exportRows()}
          >
            <Download size={13} />
            {exporting ? "正在生成…" : selection.reportTrace ? "导出全部图表复算明细" : search ? `导出匹配的 ${rows.length} 条` : "导出明细"}
          </button>
        </div>
      </div>
      {onDrill && dimensions.length > 0 && (
        <div className="evidence-drill">
          <label>
            保留此分组，继续探索
            <select
              aria-label="继续分析维度"
              value={nextDimension}
              onChange={(e) => setNextDimension(e.target.value)}
            >
              {dimensions.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
          <button
            className="button primary"
            onClick={() => onDrill(nextDimension)}
          >
            按此维度继续分析
          </button>
          <p>保留已有筛选、指标与聚合方式；只改变分组维度，并重新计算结果。</p>
        </div>
      )}
      <div className="table-overflow">
        <table className="data-table">
          <thead>
            <tr>
              <th>{selection.sourceRows ? "原表序号" : "#"}</th>
              {dataset.columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice((page - 1) * 8, page * 8).map(({ row, index }) => (
              <tr key={index}>
                <td>{selection.sourceRow ?? selection.sourceRows?.[index] ?? index + 1}</td>
                {dataset.columns.map((c) => (
                  <td key={c} className={row[c] === null ? "missing-cell" : ""}>
                    {row[c] === null ? <span>空值</span> : String(row[c])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <div className="table-empty">没有匹配记录</div>}
      </div>
      <div className="pagination">
        <span>共 {rows.length} 条来源记录</span>
        <div>
          <button
            className="button subtle"
            disabled={page <= 1}
            onClick={() => setPage((v) => v - 1)}
          >
            上一页
          </button>
          <span>
            {page} / {Math.max(1, Math.ceil(rows.length / 8))}
          </span>
          <button
            className="button subtle"
            disabled={page >= Math.ceil(rows.length / 8)}
            onClick={() => setPage((v) => v + 1)}
          >
            下一页
          </button>
        </div>
      </div>
    </div>
  );
}
