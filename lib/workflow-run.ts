import {
  type Dataset,
  type Profile,
  type FilterClause,
} from "./data-engine";
import { comparisonSource, type SourcePeriod } from "./diagnostics";
import { type PeriodComparison, type Fact } from "./diagnostics";
import {
  type WorkflowPlan,
  validateWorkflowPlan,
  type SavedMetric,
  metricValue,
} from "./workbench";
import { type Snippet } from "./knowledge";
import { type checkLabels } from "./explainer";
export type WorkflowComparison = {
  dimension: string;
  result: PeriodComparison;
};
export type WorkflowGuide = {
  focus: string[];
  checks: (keyof typeof checkLabels)[];
  latencyMs: number;
  usage: { input: number | null; output: number | null };
};
// Averages are per valid row. Distinct orders or people may span multiple rows.
export function periodBreakdown(total: PeriodComparison) {
  const { previous, current, previousRows: before, currentRows: after } = total;
  const summary = (label: string, base: number | null, now: number | null) => {
    const delta = now === null || base === null ? null : now - base;
    return { label, base, now, delta: delta !== null && Number.isFinite(delta) ? delta : null };
  };
  const rows = [
    summary("合计", before ? previous : null, after ? current : null),
    summary("有效条数", before, after),
    summary("每条均值", before ? previous / before : null, after ? current / after : null),
  ];
  if (before && after) rows[0].delta = total.delta;
  const [sum, count, mean] = rows.map(row => row.delta);
  const direction = (n: number) => n > 0 ? "上升" : n < 0 ? "下降" : "持平";
  const observation = !before || !after ? "缺少记录不代表该期业务量为零。"
    : sum === null || mean === null || count === null ? "差额超出计算范围，暂不判断变化。"
    : `合计${direction(sum)}，有效条数${direction(count)}，每条均值${direction(mean)}。先核对两期覆盖范围，再判断业务变化。`;
  return { rows, observation };
}

// Keep nonzero differences visible even for small measurements.
export function comparisonValue(n: number | null, signed = false) {
  if (n === null || !Number.isFinite(n)) return "—";
  if (n === 0) return "0";
  const value = Math.abs(n) < 0.01 || Math.abs(n) >= 1e12
    ? n.toExponential(2)
    : n.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  return signed && n > 0 ? "+" + value : value;
}

export type AlignmentBaseline = {
  before: number;
  now: number;
  days: number;
  delta: number;
};

export function alignmentNote(original: AlignmentBaseline, total: PeriodComparison) {
  const scope = `原基期 ${original.before} 天、本期 ${original.now} 天，差额 ${comparisonValue(original.delta, true)}。`;
  if (!total.previousRows || !total.currentRows) return scope + "对齐后有效记录不足，无法复算差额。";
  const changed = Math.sign(original.delta) * Math.sign(total.delta) < 0;
  return scope + `两期各取前 ${original.days} 天后，差额 ${comparisonValue(total.delta, true)}。` +
    (changed ? "增减方向随日期范围改变，不能据此单独判断业务好坏。" : "对齐天数不代表两期的数据同样完整。");
}

function breakdownMarkdown(total: PeriodComparison) {
  const { rows, observation } = periodBreakdown(total);
  const { previous, current } = total.coverage;
  return [
    "|口径|基期|本期|变化|", "|---|---:|---:|---:|",
    ...rows.map(row => `|${row.label}|${comparisonValue(row.base)}|${comparisonValue(row.now)}|${comparisonValue(row.delta, true)}|`),
    "", `有效天数 / 日历天数：基期 ${previous.valid}/${previous.calendar} 天，本期 ${current.valid}/${current.calendar} 天。只统计至少有一条有效指标的日期。`,
    "", observation, "", "每条均值 = 周期合计 ÷ 有效条数。差额按未舍入的数值计算，— 表示不适用。",
  ].join("\n");
}

export function workflowOutcome(comparisons: WorkflowComparison[]) {
  const total = comparisons[0]?.result;
  if (!total) return null;
  const comparable = total.currentRows > 0 && total.previousRows > 0;
  const changes = comparable ? comparisons.map(({ dimension, result }) => ({
    dimension,
    increase: result.groups.find(group => group.delta > 0),
    decline: result.groups.find(group => group.delta < 0),
  })) : [];
  return { total, comparable, changes };
}
export function workflowFacts(comparisons: WorkflowComparison[]): Fact[] {
  if (!comparisons.length) return [];
  return [
    ...comparisons[0].result.facts.slice(0, 4),
    ...comparisons.flatMap((c, i) =>
      c.result.facts
        .slice(4, 7)
        .map((f) => ({
          ...f,
          id: `dimension-${i}-${f.id}`,
          title: c.dimension + " · " + f.title,
        })),
    ),
  ];
}
export function workflowSource(
  dataset: Dataset,
  profile: Profile,
  filters: FilterClause[],
  plan: WorkflowPlan,
  dimension: string,
  period: SourcePeriod,
  group?: string,
) {
  validateWorkflowPlan(plan, profile);
  if (!plan.dimensions.includes(dimension))
    throw new Error("来源维度不属于当前计划。");
  return comparisonSource(dataset, profile, { ...plan, dimension, filters }, period, group);
}
const plain = (v: string) => v.replace(/[\r\n|]/g, " ");
const inlineName = (value: string) => plain(value).replace(/[<>]/gu, char => char === "<" ? "&lt;" : "&gt;")
  .replace(/[\\`*_\[\]()]/gu, "\\$&");
export function workflowMarkdown(
  plan: WorkflowPlan,
  filters: FilterClause[],
  quality: Pick<
    Profile,
    "rowCount" | "missing" | "duplicates" | "completeness"
  >,
  comparisons: WorkflowComparison[],
  guide: WorkflowGuide | null,
  snippets: Snippet[],
  metrics: SavedMetric[],
  scope: Dataset,
  baseline?: AlignmentBaseline,
) {
  const facts = workflowFacts(comparisons);
  const evidence = guide ? guide.focus.flatMap(id => {
    const fact = facts.find(candidate => candidate.id === id);
    return fact ? [fact] : [];
  }) : facts;
  const sources = snippets.filter(source => plan.knowledgeIds.includes(source.id));
  const groupConfirmations = plan.groupConfirmations?.map(({ phrase, field, modelField, dictionaryField }) => {
    return [`- 「${inlineName(phrase)}」确认使用「${inlineName(field)}」`,
      ...(modelField ? [`模型建议「${inlineName(modelField)}」`] : []),
      ...(dictionaryField ? [`字段字典匹配「${inlineName(dictionaryField)}」`] : [])].join(" · ");
  });
  const outcome = workflowOutcome(comparisons);
  const coverage = outcome ? `本期有效 ${outcome.total.currentRows} 条，基期有效 ${outcome.total.previousRows} 条。筛选范围内日期无效 ${outcome.total.missingDates} 条，两个周期内指标无效 ${outcome.total.excluded} 条。` : "";
  const calculation = `先应用工作区联动筛选，再按「${inlineName(plan.date)}」划入各周期。「${inlineName(plan.metric)}」有效数值参与求和。各维度分别按组求和，以本期减基期得到分组差额。`;
  const conclusions = outcome?.comparable
    ? outcome.changes.flatMap(({ dimension, increase, decline }) => [
      ...(decline ? [`- ${inlineName(dimension)} · 最大减少 ${inlineName(decline.name)}（${decline.delta}）`] : []),
      ...(increase ? [`- ${inlineName(dimension)} · 最大增加 ${inlineName(increase.name)}（+${increase.delta}）`] : []),
    ]).join("\n")
    : "至少一个周期缺少有效记录，暂不判断变化。";
  return (
    `# ${plain(plan.title)}\n\n指标：${plan.metric}合计；日期：${plan.date}\n本期：${plan.current.start} 至 ${plan.current.end}\n基期：${plan.previous.start} 至 ${plan.previous.end}\n全局筛选：${JSON.stringify(filters)}\n\n## 数据范围核对\n记录 ${quality.rowCount} 条；缺失单元格 ${quality.missing}；完全重复记录 ${quality.duplicates}；完整率 ${comparisonValue(quality.completeness)}%。原始数据未被自动清洗。\n\n` +
    (groupConfirmations?.length ? `## 用户确认的分组字段\n${groupConfirmations.join("\n")}\n\n` : "") +
    (outcome ? `## 变化摘要与计算范围\n${calculation}\n\n${coverage}\n\n${breakdownMarkdown(outcome.total)}\n\n${conclusions || "各分组差额均为零。"}\n\n` : "") +
    (baseline && outcome ? `## 等长周期复算\n${alignmentNote(baseline, outcome.total)}\n\n` : "") +
    comparisons
      .map((c) => {
        const warnings = c.result.warnings.length ? "核查事项：\n" + c.result.warnings.map((w) => "- " + w).join("\n") : "";
        if (!outcome?.comparable) {
          const current = c.result.currentRows ? c.result.current : "无有效记录";
          const previous = c.result.previousRows ? c.result.previous : "无有效记录";
          return `## ${plain(c.dimension)}分解\n本期 ${current}，基期 ${previous}。暂不计算差额与分组贡献。\n\n${warnings}`;
        }
        return `## ${plain(c.dimension)}分解\n本期 ${c.result.current}；基期 ${c.result.previous}；差额 ${c.result.delta}；增长率 ${c.result.growth === null ? "不适用" : comparisonValue(c.result.growth * 100) + "%"}\n\n|分组|基期|本期|差额|\n|---|---:|---:|---:|\n` +
          c.result.groups
            .map(
              (g) => `|${plain(g.name)}|${g.missingPeriod === "previous" ? "无记录" : g.previous}|${g.missingPeriod === "current" ? "无记录" : g.current}|${g.delta}|`,
            )
            .join("\n") +
          "\n\n" + warnings;
      })
      .join("\n\n") +
    (outcome?.comparable ? `\n\n## ${guide ? "AI 选取的计算证据" : "本机计算证据"}\n` +
    evidence.map(fact => `- [${fact.id}] ${plain(fact.title)} ${fact.value === null ? "不适用" : comparisonValue(fact.value)}${fact.unit} · ${plain(fact.detail)}`).join("\n") : "") +
    (sources.length ? "\n\n## 参考的业务定义（用户提供，需核对适用性）\n" + sources
      .map(
        (s) =>
          `- [${s.id}] ${s.title}；版本 ${s.version}；来源 ${s.source}\n  ${s.text}`,
      )
      .join("\n") : "") +
    (metrics.length ? "\n\n## 保存指标（当前完整筛选范围，非上述两个周期）\n" + metrics
      .map((m) => {
        const r = metricValue(scope, m);
        return `- ${m.name}：${r.value === null ? "不适用" : r.value * (m.percent ? 100 : 1) + (m.percent ? "%" : m.unit)}；${m.numerator}合计 / ${m.denominator}${m.kind === "distinct" ? "去重数" : "合计"}；参与 ${r.valid} 条、排除 ${r.excluded} 条。${m.description}`;
      })
      .join("\n") : "") +
    "\n\n分组贡献描述统计变化，不能证明业务因果。没有记录不等于业务为零。相同变化在不同维度的分解不能相加。表中数字来自本机计算。\n"
  );
}
