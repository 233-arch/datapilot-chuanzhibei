import { toCSV, type Cell, type Dataset } from "./data-engine";
import { csvEvidence, reconcileFieldValue, reconcileRowNumbers, reconcileTables, reconciliationLabels, worksheetRowLabel, type ReconcileItem, type ReconcilePlan, type ReconcileReport } from "./reconcile";

export const followUpLabels = {
  resolved: "已修正",
  persistent: "仍需核对",
  new: "新增问题",
  absent: "新版未见",
  ambiguous: "需单独核对",
} as const;
export type FollowUpStatus = keyof typeof followUpLabels;
export type FollowUpItem = {
  key: ReconcileItem["key"];
  before: ReconcileItem[];
  after: ReconcileItem[];
  status: FollowUpStatus;
};
export type FollowUpResult = { updated: Dataset; items: FollowUpItem[]; counts: Record<FollowUpStatus, number> };

// A worker returns cloned records. Match the full key, never the original row position or object identity.
export function indexRevisions(result: FollowUpResult | undefined) {
  const byKey = new Map<string, FollowUpItem>();
  for (const item of result?.items ?? []) {
    if (item.key && item.before.length === 1 && item.after.length === 1 && item.status !== "ambiguous") {
      byKey.set(JSON.stringify(item.key), item);
    }
  }
  return (original: ReconcileItem | null | undefined) => original?.key ? byKey.get(JSON.stringify(original.key)) : undefined;
}

function collectRuns(before: ReconcileReport, after: ReconcileReport) {
  const byKey = new Map<string, Omit<FollowUpItem, "status">>();
  for (const [side, report] of [["before", before], ["after", after]] as const) {
    for (const [index, item] of report.items.entries()) {
      // The baseline itself is frozen. Missing keys in the replacement table cannot be linked across editions.
      const key = item.key ? `key:${JSON.stringify(item.key)}` :
        item.leftRows.length ? `baseline:${item.leftRows[0]}` : `${side}:${index}`;
      const entry = byKey.get(key) ?? { key: item.key, before: [], after: [] };
      entry[side].push(item);
      byKey.set(key, entry);
    }
  }
  return byKey.values();
}

function hasAmbiguousRows(items: ReconcileItem[]) {
  return items.length > 1 || items.some(item => item.status === "duplicate" || !!item.pairing);
}

export function verifyReplacement(left: Dataset, prior: ReconcileReport, plan: ReconcilePlan, updated: Dataset): FollowUpResult {
  const missingColumns = [...new Set([...plan.keys, ...plan.fields].map(field => field.right))]
    .filter(column => !updated.columns.includes(column));
  if (missingColumns.length) throw new Error(`新版缺少原规则使用的字段「${missingColumns.join("、")}」。请核对表头。`);
  // Manual assignments refer to the original row numbers and must never be applied to a new file.
  const after = reconcileTables(left, updated, { ...plan, manualPairs: undefined });
  const counts: FollowUpResult["counts"] = { resolved: 0, persistent: 0, new: 0, absent: 0, ambiguous: 0 };
  const items: FollowUpItem[] = [];
  for (const group of collectRuns(prior, after)) {
    const beforeItem = group.before[0], afterItem = group.after[0];
    let status: FollowUpStatus;
    if (!group.key || hasAmbiguousRows(group.before) || hasAmbiguousRows(group.after)) status = "ambiguous";
    else if (!afterItem) status = "absent";
    else if (afterItem.status === "same") {
      if (!beforeItem || beforeItem.status === "same") continue;
      status = "resolved";
    } else status = beforeItem && beforeItem.status !== "same" ? "persistent" : "new";
    counts[status]++;
    items.push({ ...group, status });
  }
  return { updated, items, counts };
}

export function followUpRunLabel(items: ReconcileItem[]) {
  if (!items.length) return "无此匹配键";
  return [...new Set(items.map(item => reconciliationLabels[item.status]))].join("、");
}

export function followUpSourceRows(item: FollowUpItem) {
  return {
    baseline: [...new Set([...item.before, ...item.after].flatMap(entry => entry.leftRows))],
    initial: item.before.flatMap(entry => entry.rightRows),
    revision: item.after.flatMap(entry => entry.rightRows),
  };
}

export function followUpFieldValues(item: FollowUpItem, left: Dataset, right: Dataset, result: FollowUpResult, plan: ReconcilePlan) {
  const before = item.before.length === 1 ? item.before[0] : undefined;
  const after = item.after.length === 1 ? item.after[0] : undefined;
  return plan.fields.map((field, index) => ({
    label: `${field.left} ↔ ${field.right}`,
    base: reconcileFieldValue(left, before, "left", field.left, index) ?? reconcileFieldValue(left, after, "left", field.left, index),
    before: reconcileFieldValue(right, before, "right", field.right, index),
    after: reconcileFieldValue(result.updated, after, "right", field.right, index),
    beforeDelta: before?.fields[index]?.delta ?? null,
    afterDelta: after?.fields[index]?.delta ?? null,
  }));
}

export function followUpCsv(left: Dataset, right: Dataset, result: FollowUpResult, plan: ReconcilePlan, indexes?: readonly number[]) {
  const terms = plan.mode === "sum" ? ["基准合计", "原对照合计", "新版对照合计"] : ["基准值", "原对照值", "新版对照值"];
  const comparisonNames = plan.fields.flatMap((_, index) =>
    ["比较字段", ...terms, "原差额", "新版差额"].map(label => label + (index + 1)));
  const columns = ["复验结论", ...plan.keys.map((_, index) => `键${index + 1}`), "原判定", "新版判定", "基准行", "原对照行", "新版对照行",
    ...(left.worksheet ? ["基准工作表行"] : []), ...(right.worksheet ? ["原对照工作表行"] : []), ...(result.updated.worksheet ? ["新版工作表行"] : []), ...comparisonNames];
  const rows = (indexes ?? result.items.map((_, index) => index)).map(index => {
    const item = result.items[index];
    if (!item) throw new Error("导出范围包含已失效的复验记录，请重新选择筛选条件。");
    const sources = followUpSourceRows(item);
    const row: Record<string, Cell> = {
      复验结论: followUpLabels[item.status],
      原判定: followUpRunLabel(item.before),
      新版判定: followUpRunLabel(item.after),
      基准行: reconcileRowNumbers(sources.baseline),
      原对照行: reconcileRowNumbers(sources.initial),
      新版对照行: reconcileRowNumbers(sources.revision),
    };
    if (left.worksheet) row.基准工作表行 = csvEvidence(worksheetRowLabel(left, sources.baseline));
    if (right.worksheet) row.原对照工作表行 = csvEvidence(worksheetRowLabel(right, sources.initial));
    if (result.updated.worksheet) row.新版工作表行 = csvEvidence(worksheetRowLabel(result.updated, sources.revision));
    plan.keys.forEach((_, index) => { row[`键${index + 1}`] = csvEvidence(item.key?.[index] ?? null); });
    followUpFieldValues(item, left, right, result, plan).forEach((field, index) => {
      [csvEvidence(field.label), csvEvidence(field.base), csvEvidence(field.before), csvEvidence(field.after), field.beforeDelta, field.afterDelta]
        .forEach((value, column) => { row[comparisonNames[index * 6 + column]] = value; });
    });
    return row;
  });
  return toCSV({ id: "reconciliation-follow-up", name: "对账复验.csv", columns, rows, source: "upload", createdAt: "" });
}
