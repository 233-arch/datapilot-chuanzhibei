import { describeRule, ruleLabels, validateRule, type BusinessRule } from "./business-rules";
import { previewDashboardReuse, type DashboardState } from "./dashboard";
import type { Profile } from "./data-engine";

export type BatchConfiguration = { board: DashboardState; rules: BusinessRule[] };

export function previewBatchReuse(board: DashboardState, rules: BusinessRule[], previous: Profile, next: Profile, mapping?: Record<string, string>) {
  const dashboard = previewDashboardReuse(board, previous, next, mapping, rules.map(rule => rule.field));
  const fields = new Map(dashboard.fields.map(field => [field.source, field]));
  const columns = next.fields.map(field => field.name);
  const usedTargets = new Set(dashboard.fields.flatMap(field => field.target ? [field.target] : []));
  const rejectedRules: { id: string; label: string; reason: string }[] = [];
  const reusableRules = rules.flatMap(rule => {
    const field = fields.get(rule.field);
    const label = `${rule.field} · ${ruleLabels[rule.kind]}`;
    // Diagnose mistyped values in a same-named column even when charts cannot use it.
    if (!field?.target && !Object.hasOwn(mapping ?? {}, rule.field) && columns.includes(rule.field) && !usedTargets.has(rule.field)) {
      return [validateRule(rule, columns)];
    }
    if (!field?.target || field.reason) {
      rejectedRules.push({ id: rule.id, label, reason: field?.reason || "缺少可用的新字段" });
      return [];
    }
    return [validateRule({ ...rule, field: field.target }, columns)];
  });
  return { ...dashboard, rules: reusableRules, rejectedRules };
}

export function batchRuleLabel(rule: BusinessRule) {
  const condition = rule.kind === "allowed" ? `${rule.values?.length ?? 0} 项` : describeRule(rule);
  return `${rule.field} · ${ruleLabels[rule.kind]}（${condition}）`;
}
