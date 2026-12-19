import { z } from "zod";
import {
  type Dataset, type FilterClause, type Plan, type Profile,
  executePlan, filterDataset, filtersForPlan, numeric, validatePlan,
} from "./data-engine";

export const DASHBOARD_CARD_LIMIT = 8;
const cardBase = {
  id: z.string().min(1).max(80),
  label: z.string().trim().min(1).max(100),
  width: z.enum(["half", "wide"]),
};
const cardSchema = z.discriminatedUnion("kind", [
  z.object({ ...cardBase, kind: z.literal("chart"), plan: z.unknown() }).strict(),
  z.object({ ...cardBase, kind: z.literal("metric"), field: z.string().max(100), aggregate: z.enum(["count", "sum", "mean"]) }).strict(),
]);
type RawDashboardCard = z.infer<typeof cardSchema>;
export type DashboardCard = Exclude<RawDashboardCard, { kind: "chart" }> |
  (Extract<RawDashboardCard, { kind: "chart" }> & { plan: Plan });
export type DashboardState = { title: string; cards: DashboardCard[] };
export const emptyDashboard = (): DashboardState => ({ title: "分析仪表盘", cards: [] });

export function restoreDashboard(value: unknown, profile: Profile): DashboardState {
  if (!value || typeof value !== "object") return emptyDashboard();
  const saved = value as Partial<DashboardState>;
  const title = typeof saved.title === "string" && saved.title.trim() ? saved.title.trim().slice(0, 100) : emptyDashboard().title;
  const ids = new Set<string>();
  const cards = (Array.isArray(saved.cards) ? saved.cards.slice(0, DASHBOARD_CARD_LIMIT) : []).flatMap((item): DashboardCard[] => {
    const parsed = cardSchema.safeParse(item);
    if (!parsed.success || ids.has(parsed.data.id)) return [];
    const card = parsed.data;
    if (card.kind === "metric") {
      if (card.aggregate !== "count" && !profile.fields.some(field => field.name === card.field && field.type === "number")) return [];
      ids.add(card.id);
      return [{ ...card, field: card.aggregate === "count" ? "" : card.field }];
    }
    const plan = card.plan as Plan | undefined;
    try {
      if (!plan || typeof plan.title !== "string" || !plan.title.trim() || typeof plan.metric !== "string") return [];
      if (plan.filters !== undefined && !Array.isArray(plan.filters)) return [];
      validatePlan(plan, profile);
      const { title, chart, groupBy, metric, aggregate, timeGrain, sort, limit } = plan;
      const filters = filtersForPlan(plan).map(({ field, operator, value }) => ({ field, operator, value }));
      ids.add(card.id);
      return [{ ...card, plan: { title: title.slice(0, 100), chart, groupBy, metric, aggregate, timeGrain, sort, limit, ...(filters.length ? { filters } : {}) } }];
    } catch {
      return [];
    }
  });
  return { title, cards };
}

export function moveDashboardCard(cards: DashboardCard[], fromId: string, toId: string) {
  const from = cards.findIndex(card => card.id === fromId);
  const to = cards.findIndex(card => card.id === toId);
  if (from < 0 || to < 0 || from === to) return cards;
  const reordered = [...cards];
  const [moved] = reordered.splice(from, 1);
  reordered.splice(to, 0, moved);
  return reordered;
}

export const dashboardAggregates = { count: "记录数", sum: "合计", mean: "平均值", min: "最小值", max: "最大值" } as const;

type FieldMapping = Record<string, string>;

function dashboardCardFields(card: DashboardCard): string[] {
  if (card.kind === "metric") return card.aggregate === "count" ? [] : [card.field];
  return card.plan.aggregate === "count" ? [card.plan.groupBy] : [card.plan.groupBy, card.plan.metric];
}

export function previewDashboardReuse(board: DashboardState, previous: Profile, next: Profile, mapping: FieldMapping = {}, ruleFields: string[] = []) {
  const previousFields = new Map(previous.fields.map(field => [field.name, field]));
  const nextTypes = new Map(next.fields.map(field => [field.name, field.type]));
  const sourceFields = [...new Set([...board.cards.flatMap(dashboardCardFields), ...ruleFields])];
  const selected = new Map(sourceFields.map(source => {
    const target = Object.hasOwn(mapping, source) ? mapping[source] : source;
    const type = previousFields.get(source)?.type;
    return [source, type && nextTypes.get(target) === type ? target : ""] as const;
  }));
  const targetCounts = new Map<string, number>();
  for (const target of selected.values()) if (target) targetCounts.set(target, (targetCounts.get(target) ?? 0) + 1);
  const fieldKey = (name: string) => name.normalize("NFKC").trim().toLowerCase();
  const fields = sourceFields.map(source => {
    const original = previousFields.get(source);
    const target = selected.get(source) ?? "";
    const options = next.fields.filter(field => field.type === original?.type).map(field => field.name);
    const names = new Set([source, ...(original?.aliases ?? [])].map(fieldKey));
    const candidates = target ? [] : options.filter(option => !targetCounts.has(option) && names.has(fieldKey(option)));
    const reason = target ? ((targetCounts.get(target) ?? 0) > 1 ? `「${target}」已对应多个原字段` : "") :
      Object.hasOwn(mapping, source) ? `「${source}」尚未指定兼容字段` : nextTypes.has(source) ? `「${source}」类型已变化` : `缺少「${source}」`;
    return { source, type: original?.type, target, options, reason, suggestion: candidates.length === 1 ? candidates[0] : undefined };
  });
  const fieldsByName = new Map(fields.map(field => [field.source, field]));
  const rejected: { label: string; reason: string }[] = [];
  let resetCardFilters = 0;
  const cards = board.cards.flatMap((card): DashboardCard[] => {
    const mismatches = [...new Set(dashboardCardFields(card))].map(field => fieldsByName.get(field)?.reason).filter(Boolean);
    if (mismatches.length) { rejected.push({ label: card.label, reason: mismatches.join("、") }); return []; }
    if (card.kind === "metric") {
      const field = selected.get(card.field) || card.field;
      return field === card.field ? [card] : [{ ...card, field, label: `${field}${dashboardAggregates[card.aggregate]}`.slice(0, 100) }];
    }
    const groupBy = selected.get(card.plan.groupBy) || card.plan.groupBy;
    const metricField = card.plan.aggregate === "count" ? "" : selected.get(card.plan.metric) || card.plan.metric;
    const hadFilters = filtersForPlan(card.plan).length > 0;
    if (!hadFilters && groupBy === card.plan.groupBy && (card.plan.aggregate === "count" || metricField === card.plan.metric)) return [card];
    if (hadFilters) resetCardFilters++;
    const plan = { ...card.plan, groupBy, metric: metricField, filter: undefined, filters: undefined };
    const metric = plan.aggregate === "count" ? "记录数" : `${plan.metric}${dashboardAggregates[plan.aggregate]}`;
    const label = `按${plan.groupBy} · ${metric}`.slice(0, 100);
    return [{ ...card, label, plan: { ...plan, title: label } }];
  });
  return { board: restoreDashboard({ ...board, cards }, next), rejected, resetCardFilters, fields };
}

export function measureDashboardCard(card: DashboardCard, scope: Dataset, profile: Profile) {
  if (card.kind === "chart") {
    const plan = { ...card.plan, title: card.label };
    return { kind: "chart" as const, plan, result: executePlan(scope, profile, plan) };
  }
  let sum = 0;
  let count = 0;
  const records = card.aggregate === "count";
  const rows = records ? scope.rows : scope.rows.filter(row => {
    const value = numeric(row[card.field]);
    if (value === null) return false;
    count++;
    sum += value;
    return true;
  });
  const value = records ? rows.length : !count || !Number.isFinite(sum) ? null : card.aggregate === "mean" ? sum / count : sum;
  const unit = records ? "条" : profile.fields.find(field => field.name === card.field)?.unit ?? "";
  return { kind: "metric" as const, value, unit, valid: rows.length, rows };
}

export function dashboardScope(current: Dataset, profile: Profile, selection: FilterClause | null) {
  return selection ? filterDataset(current, [selection], profile) : current;
}

const markdownText = (value: string) => value.replace(/[\r\n]/gu, " ").replace(/[&<>|]/gu, char => `&#${char.charCodeAt(0)};`);
export function dashboardMarkdown(
  board: DashboardState,
  scope: Dataset,
  profile: Profile,
  filters: FilterClause[],
  selection: FilterClause | null,
) {
  const listFilter = (items: FilterClause[]) => items.map(({ field, operator, value }) =>
    `${markdownText(field)} ${operator} ${markdownText(value || "空值")}`).join(" · ") || "全部记录";
  const sections = board.cards.map(card => {
    const reading = measureDashboardCard(card, scope, profile);
    const title = `## ${markdownText(card.label)}`;
    if (reading.kind === "metric" && card.kind === "metric") {
      const basis = card.aggregate === "count" ? dashboardAggregates.count : markdownText(card.field) + dashboardAggregates[card.aggregate];
      return [title, "", `${basis} · ${reading.value === null ? "无可计算结果" : reading.value + (reading.unit ? " " + markdownText(reading.unit) : "")} · 有效 ${reading.valid} 条`];
    }
    if (reading.kind !== "chart") return [];
    const { plan, result } = reading;
    return [title, "", `按${markdownText(plan.groupBy)}分组 · ${plan.aggregate === "count" ? dashboardAggregates.count : markdownText(plan.metric) + dashboardAggregates[plan.aggregate]}`,
      `卡片筛选 ${listFilter(filtersForPlan(plan))} · 有效 ${result.validRows} 条 · 展示 ${result.points.length} 组`, "",
      "| 分组 | 结果 | 有效记录 |", "| --- | ---: | ---: |",
      ...result.points.map(point => `| ${markdownText(point.name)} | ${point.value} | ${point.count} |`)];
  });
  return [`# ${markdownText(board.title)}`, "", `数据集 ${markdownText(scope.name)} · 范围 ${scope.rows.length} 条`,
    `工作区筛选 ${listFilter(filters)}`, `本次联动 ${listFilter(selection ? [selection] : [])}`, "",
    ...sections.flatMap(section => [...section, ""])].join("\n");
}
