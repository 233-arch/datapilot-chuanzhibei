"use client";

import { useMemo } from "react";
import { ArrowRight, ChartNoAxesCombined, ShieldCheck, Sparkles, TrendingDown, TrendingUp } from "lucide-react";
import { filterDataset, formatNumber, type Dataset, type FilterClause, type Profile } from "@/lib/data-engine";
import { comparePeriods, periodDefaults, type ComparisonInput } from "@/lib/diagnostics";

export function ActiveInsights({ dataset, profile, filters, onQuality, onDiagnostic }: {
  dataset: Dataset;
  profile: Profile;
  filters: FilterClause[];
  onQuality: () => void;
  onDiagnostic: (comparison: ComparisonInput) => void;
}) {
  const invalid = profile.fields.reduce((count, field) => count + field.invalid, 0);
  const trend = useMemo(() => {
    const date = profile.fields.find(field => field.type === "date");
    const metric = profile.fields.find(field => field.type === "number" && /销售额|收入|金额|利润|sales|revenue|amount/i.test(field.name));
    const dimension = profile.fields.find(field => field.type === "text" && field.unique > 1 && field.unique <= 50);
    if (!date || !metric || !dimension || !dataset.rows.length) return null;
    const scope = filterDataset(dataset, filters, profile);
    const comparison = { date: date.name, metric: metric.name, dimension: dimension.name, ...periodDefaults(scope, date.name), filters };
    try {
      const result = comparePeriods(dataset, profile, comparison);
      if (!result.currentRows || !result.previousRows || !Number.isFinite(result.delta)) return null;
      return { comparison, result };
    } catch {
      return null;
    }
  }, [dataset, profile, filters]);

  if (!dataset.rows.length) return null;
  const issueCount = profile.missing + profile.duplicates + invalid;
  const leading = trend?.result.groups.find(group => group.delta !== 0);
  const delta = trend?.result.delta ?? 0;
  return <section className="active-insights" aria-labelledby="active-insights-title">
    <div className="active-insights-heading"><span className="active-insights-icon"><Sparkles size={22} /></span><div>
      <h2 id="active-insights-title">智能数据发现</h2><p>随数据更新自动计算 · 本机分析，无需 API</p>
    </div></div>
    <div className="active-insights-grid">
      <button type="button" className="insight-card" onClick={onQuality}>
        <span className="insight-label"><ShieldCheck size={18} />数据健康 <span>全表</span></span>
        <strong>{issueCount ? "发现待核对问题" : "未发现基础质量问题"}</strong>
        <small>{profile.missing.toLocaleString()} 个空值 · {profile.duplicates.toLocaleString()} 条重复 · {invalid.toLocaleString()} 个无效值</small>
        <span className="insight-link">核对原始记录 <ArrowRight size={16} /></span>
      </button>
      {trend && <button type="button" className="insight-card" onClick={() => onDiagnostic(trend.comparison)}>
        <span className="insight-label">{delta < 0 ? <TrendingDown size={18} /> : <TrendingUp size={18} />}周期变化 <span>{filters.length ? "当前筛选" : "全表"}</span></span>
        <strong className={delta < 0 ? "insight-decrease" : ""}>{trend.comparison.metric} {delta > 0 ? "+" : ""}{formatNumber(delta)}</strong>
        <small>{trend.comparison.previous.start} 至 {trend.comparison.previous.end} 与 {trend.comparison.current.start} 至 {trend.comparison.current.end} · {trend.result.previousRows}/{trend.result.currentRows} 条有效记录</small>
        {!!trend.result.warnings.length && <small className="insight-caution">覆盖范围或指标存在核对提示</small>}
        <span className="insight-link">查看周期对比 <ArrowRight size={16} /></span>
      </button>}
      {trend && leading && <button type="button" className="insight-card" onClick={() => onDiagnostic(trend.comparison)}>
        <span className="insight-label"><ChartNoAxesCombined size={18} />变化较大的分组</span>
        <strong>{leading.name} <span className={leading.delta < 0 ? "insight-decrease" : ""}>{leading.delta > 0 ? "+" : ""}{formatNumber(leading.delta)}</span></strong>
        <small>按{trend.comparison.dimension}分解同一周期的{trend.comparison.metric}差额，实际业务原因需进一步核对。</small>
        <span className="insight-link">查看分组贡献 <ArrowRight size={16} /></span>
      </button>}
    </div>
  </section>;
}
