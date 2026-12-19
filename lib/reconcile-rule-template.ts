import { z } from "zod";
import type { Dataset } from "./data-engine";
import { policyReference, prepareReconcileRules, type ReconcilePolicy, type ReconcileRules } from "./reconcile";
import { reconcileRulesSchema } from "./reconcile-schema";

const MAX_BYTES = 64 * 1024;
const format = "datapilot-reconciliation-rules";
const templateSchema = z.object({
  format: z.literal(format),
  version: z.union([z.literal(1), z.literal(2)]),
  rules: reconcileRulesSchema.strict(),
}).strict().refine(value => (value.version === 2) === (value.rules.mode === "sum"));

export function exportReconcileRuleTemplate(rules: ReconcileRules) {
  const result = templateSchema.safeParse({ format, version: rules.mode === "sum" ? 2 : 1, rules: {
    keys: rules.keys, fields: rules.fields, trimKeys: rules.trimKeys, ...(rules.mode ? { mode: rules.mode } : {}),
  } });
  if (!result.success) throw new Error("请完整设置匹配字段和比较规则后再下载模板。");
  const normalized = result.data.rules;
  const pairs = [...normalized.keys, ...normalized.fields];
  prepareReconcileRules({ columns: pairs.map(pair => pair.left) }, { columns: pairs.map(pair => pair.right) }, normalized);
  const json = JSON.stringify(result.data, null, 2);
  if (new TextEncoder().encode(json).byteLength > MAX_BYTES) throw new Error("对账规则模板超过 64 KB。");
  return json;
}

export async function readReconcileRuleTemplate(file: Blob): Promise<ReconcileRules> {
  if (file.size > MAX_BYTES) throw new Error("对账规则模板超过 64 KB。");
  let data: unknown;
  try { data = JSON.parse(await file.text()); }
  catch { throw new Error("无法读取 JSON，请选择有效的对账规则模板。"); }
  const result = templateSchema.safeParse(data);
  if (!result.success) throw new Error("对账规则模板的内容或版本不受支持。");
  return result.data.rules;
}

function samePassage(reference: ReconcilePolicy, current: ReconcilePolicy) {
  // A reimported document has a new local ID. The passage suffix still binds its full text.
  const signature = /:p\d+:\d+:[a-z0-9]+$/u;
  const prior = reference.id.match(signature)?.[0];
  const sameId = reference.id === current.id || (prior !== undefined && prior === current.id.match(signature)?.[0]);
  return sameId && reference.title === current.title && reference.version === current.version && reference.source === current.source &&
    (reference.section ?? "") === (current.section ?? "") && reference.index === current.index &&
    reference.quoteIndex === current.quoteIndex && reference.quote === current.quote;
}

export function resolveReconcileRuleTemplate(rules: ReconcileRules, left: Pick<Dataset, "columns">, right: Pick<Dataset, "columns">,
  policies: ReconcilePolicy[]): ReconcileRules {
  const fields = rules.fields.map(field => {
    const reference = field.policy;
    if (!reference) return field;
    const policy = policies.find(current => samePassage(reference, current));
    if (!policy) throw new Error(`本机知识库缺少模板引用的条款「${policyReference(reference)}」。请加载对应原文后重试。`);
    return { ...field, policy };
  });
  const resolved = { keys: rules.keys, fields, trimKeys: rules.trimKeys, ...(rules.mode ? { mode: rules.mode } : {}) };
  prepareReconcileRules(left, right, resolved);
  return resolved;
}
