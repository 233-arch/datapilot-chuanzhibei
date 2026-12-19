"use client";

import { useEffect, useRef, useState } from "react";
import { CircleAlert, CircleCheck, FileCheck } from "lucide-react";
import { backgroundTask } from "@/lib/background";
import type { ChartProofResult } from "@/lib/report-proof";

function pointText(point: { value: number; count: number } | null) {
  if (!point) return "未展示";
  return `${point.value.toLocaleString("zh-CN", { maximumSignificantDigits: 17 })}（${point.count.toLocaleString("zh-CN")} 条）`;
}

export function ReportProofReview() {
  const [html, setHtml] = useState<File>();
  const [csv, setCsv] = useState<File>();
  const [result, setResult] = useState<ChartProofResult>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);

  function chooseFile(setFile: (file?: File) => void, file?: File) {
    setFile(file);
    setResult(undefined);
    setError("");
  }

  async function verify() {
    if (!html || !csv || job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setBusy(true);
    setResult(undefined);
    setError("");
    try {
      setResult(await backgroundTask<ChartProofResult>("report-chart-verify", { html, csv }, controller.signal));
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "未能核验，请重新选择文件。");
    } finally {
      job.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="report-proof kit-view">
    <div className="report-proof-files">
      <label>HTML 分析报告<input type="file" accept=".html,.htm,text/html" disabled={busy}
        onChange={event => chooseFile(setHtml, event.currentTarget.files?.[0])} /></label>
      <label>图表复算明细 CSV<input type="file" accept=".csv,text/csv" disabled={busy}
        onChange={event => chooseFile(setCsv, event.currentTarget.files?.[0])} /></label>
    </div>
    <div className="report-proof-controls">
      <button className="button primary" disabled={!html || !csv || busy} onClick={() => void verify()}>
        <FileCheck size={17} />{busy ? "正在复算…" : "开始复算核验"}
      </button>
      <p>在本机读取两份文件，按数据标记和图表编号配对。</p>
    </div>
    {error && <p className="report-proof-error" role="alert">{error}</p>}
    {result && <section className="report-proof-result" aria-label="核验结果">
      <div className="report-proof-summary" role="status" data-match={result.matches}>
        {result.matches ? <CircleCheck size={22} /> : <CircleAlert size={22} />}
        <div><h3>{result.matches ? "复算结果一致" : "发现复算差异"}</h3>
          <p>{result.title} · 图表编号 {result.reference}</p></div>
      </div>
      <dl className="report-proof-counts">
        <div><dt>匹配记录</dt><dd data-match={result.matched.expected === result.matched.actual}>
          报告 {result.matched.expected.toLocaleString("zh-CN")} 条 · 复算 {result.matched.actual.toLocaleString("zh-CN")} 条
        </dd></div>
        <div><dt>参与计算</dt><dd data-match={result.valid.expected === result.valid.actual}>
          报告 {result.valid.expected.toLocaleString("zh-CN")} 条 · 复算 {result.valid.actual.toLocaleString("zh-CN")} 条
        </dd></div>
      </dl>
      {result.groups.length > 0 && <div className="table-overflow" tabIndex={0} role="region" aria-label="分组复算对照表">
        <table className="data-table">
          <thead><tr><th scope="col">分组</th><th scope="col">报告值</th><th scope="col">复算值</th><th scope="col">结果</th></tr></thead>
          <tbody>{result.groups.map(group => <tr key={group.name} data-match={group.matches}>
            <td>{group.name.trim() ? group.name : "空白分组"}</td><td>{pointText(group.expected)}</td>
            <td>{pointText(group.actual)}</td><td>{group.matches ? "一致" : "有差异"}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>}
  </div>;
}
