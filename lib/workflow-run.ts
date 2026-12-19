import {
  type Dataset,
  type Profile,
  type FilterClause,
  filterDataset,
  dateBucket,
} from "./data-engine";
import { validDay } from "./diagnostics";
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
  period: "current" | "previous" | "both",
  group?: string,
) {
  validateWorkflowPlan(plan, profile);
  if (!plan.dimensions.includes(dimension))
    throw new Error("来源维度不属于当前计划。");
  const scope = filterDataset(dataset, filters, profile);
  return {
    ...scope,
    rows: scope.rows.filter((row) => {
      const day = dateBucket(String(row[plan.date] ?? ""), "day");
      if (!validDay(day)) return false;
      const inside = (range: { start: string; end: string }) =>
        day >= range.start && day <= range.end;
      return (
        (period === "both"
          ? inside(plan.current) || inside(plan.previous)
          : inside(plan[period])) &&
        (group === undefined || String(row[dimension] ?? "未填写") === group)
      );
    }),
  };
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
    `# ${plain(plan.title)}\n\n指标：${plan.metric}合计；日期：${plan.date}\n本期：${plan.current.start} 至 ${plan.current.end}\n基期：${plan.previous.start} 至 ${plan.previous.end}\n全局筛选：${JSON.stringify(filters)}\n\n## 数据范围核对\n记录 ${quality.rowCount} 条；缺失单元格 ${quality.missing}；完全重复记录 ${quality.duplicates}；完整率 ${quality.completeness}% 。原始数据未被自动清洗。\n\n` +
    (groupConfirmations?.length ? `## 用户确认的分组字段\n${groupConfirmations.join("\n")}\n\n` : "") +
    (outcome ? `## 变化摘要与计算范围\n${calculation}\n\n${coverage}\n\n${conclusions || "各分组差额均为零。"}\n\n` : "") +
    comparisons
      .map((c) => {
        const warnings = "核查事项：\n" + c.result.warnings.map((w) => "- " + w).join("\n");
        if (!outcome?.comparable) {
          const current = c.result.currentRows ? c.result.current : "无有效记录";
          const previous = c.result.previousRows ? c.result.previous : "无有效记录";
          return `## ${plain(c.dimension)}分解\n本期 ${current}，基期 ${previous}。暂不计算差额与分组贡献。\n\n${warnings}`;
        }
        return `## ${plain(c.dimension)}分解\n本期 ${c.result.current}；基期 ${c.result.previous}；差额 ${c.result.delta}；增长率 ${c.result.growth === null ? "不适用" : c.result.growth * 100 + "%"}\n\n|分组|基期|本期|差额|\n|---|---:|---:|---:|\n` +
          c.result.groups
            .map(
              (g) => `|${plain(g.name)}|${g.previous}|${g.current}|${g.delta}|`,
            )
            .join("\n") +
          "\n\n" + warnings;
      })
      .join("\n\n") +
    (outcome?.comparable ? `\n\n## ${guide ? "AI 选取的计算证据" : "本机计算证据"}\n` +
    evidence.map(fact => `- [${fact.id}] ${plain(fact.title)} ${fact.value ?? "不适用"}${fact.unit} · ${plain(fact.detail)}`).join("\n") : "") +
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
