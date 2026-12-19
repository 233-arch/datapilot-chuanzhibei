import { chartGroup, chartInput, executePlan, filtersForPlan, matchesFilters, toCSV, validatePlan, type Dataset, type Plan, type Profile } from "./data-engine";
import { dashboardAggregates } from "./dashboard";

export function chartSourceSlice(dataset: Dataset, profile: Profile, plan: Plan) {
  validatePlan(plan, profile);
  const filters = filtersForPlan(plan);
  const rows: Dataset["rows"] = [];
  const sourceRows: number[] = [];
  dataset.rows.forEach((row, index) => {
    if (!matchesFilters(row, filters)) return;
    rows.push(row);
    sourceRows.push(index + 1);
  });
  return { dataset: { ...dataset, rows }, sourceRows };
}

/** Export the chart's entire filtered input with the same bucket and value used by the chart. */
export function chartVerificationCsv(dataset: Dataset, profile: Profile, plan: Plan, marker: string, reference: string): string {
  const result = executePlan(dataset, profile, plan);
  const shown = new Set(result.points.map(point => point.name));
  const { dataset: input, sourceRows } = chartSourceSlice(dataset, profile, plan);
  const date = profile.fields.find(field => field.name === plan.groupBy)?.type === "date";
  const dimension = `分组原值 · ${plan.groupBy}`;
  const metric = plan.aggregate === "count" ? null : `指标原值 · ${plan.metric}`;
  const origins = (dataset.batchSourceColumns ?? []).map(name => ({ name, label: `来源 · ${name}` }));
  const columns = ["数据标记", "图表核验编号", "原表记录序号", dimension, "计算分组", "分组核验值", ...(metric ? [metric] : []),
    "参与计算", "计算用数值", "汇总方式", "图表展示分组", ...origins.map(({ label }) => label)];
  const rows = input.rows.map((row, index) => {
    const group = chartGroup(row, plan, date);
    const value = chartInput(row, plan);
    return {
      数据标记: marker,
      图表核验编号: reference,
      原表记录序号: sourceRows[index],
      [dimension]: row[plan.groupBy],
      计算分组: group,
      分组核验值: JSON.stringify(group),
      ...(metric ? { [metric]: row[plan.metric] } : {}),
      参与计算: value === null ? "否" : "是",
      计算用数值: value,
      汇总方式: dashboardAggregates[plan.aggregate],
      图表展示分组: shown.has(group) ? "是" : "否",
      ...Object.fromEntries(origins.map(({ name, label }) => [label, row[name]])),
    };
  });
  return toCSV({ ...dataset, columns, rows });
}
