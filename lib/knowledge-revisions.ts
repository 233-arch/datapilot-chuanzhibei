import { sourceQuotes, terms, type Snippet } from "./knowledge";
import { extractKnowledgeValues, normalizeKnowledgeVersion, type KnowledgeValue } from "./knowledge-values";

type RefundCoverage = "all" | "successful" | "unsuccessful";
type Fact = { frame: string; value: string; label: string; kind: "quantity" | "rule"; bound?: KnowledgeValue["bound"]; coverage?: RefundCoverage; scopeLabel?: string };
type Evidence = { source: Snippet; quote: string; quoteIndex: number; fact: Fact };
export type KnowledgeRevision = { kind: "value" | "bound" | "rule"; before: Evidence; after: Evidence; overlap?: string };
export const knowledgeRevisionLabels = { value: "数值或时间变化", bound: "适用边界变化", rule: "规则方向变化" } as const;

const normalized = (text: string) => text.normalize("NFKC").toLowerCase().trim();
const frameText = (text: string) => normalized(text).replace(/\s+/gu, "").replace(/[。！？!?]+$/u, "");
const boundPrefix = /(?:不(?:得|可|能)?超过|不高于|不大于|小于(?:或)?等于|至多|最多|不低于|不少于|不小于|大于(?:或)?等于|至少|低于|少于|小于|高于|大于|多于|最晚|最迟|最早|不晚于|不早于|[<>]=?|[≤≥])\s*$/u;
const boundSuffix = /^\s*(?:以内|之内|及以下|以下|及以上|以上|内(?![部容置])|之前|以前|之后|以后)/u;
const bounds = { lte: "≤", gte: "≥", lt: "<", gt: ">", approx: "约 " } as const;

function quantityFact(text: string): Fact | null {
  const values = extractKnowledgeValues(text);
  if (values.length !== 1) return null;
  const [value] = values;
  if (!(value.kind === "quantity" && value.unit) && !(value.kind === "clock" && value.clockRole)) return null;
  const at = text.indexOf(value.text);
  if (at < 0) return null;
  let before = text.slice(0, at), after = text.slice(at + value.text.length);
  if (value.bound) {
    before = before.replace(boundPrefix, "");
    after = after.replace(boundSuffix, "");
  }
  const template = frameText(`${before}◇${after}`);
  if (template.length < 5) return null;
  return {
    frame: JSON.stringify([template, value.kind, value.unit, value.clockRole]),
    value: value.value,
    label: `${value.bound ? bounds[value.bound] : ""}${value.value.replace("~", " 至 ")}${value.unit ? ` ${value.unit}` : ""}`,
    kind: "quantity",
    bound: value.bound,
  };
}

function refundCoverage(qualifier?: string): RefundCoverage | undefined {
  if (!qualifier) return;
  if (/^(?:任何|所有|全部)$/u.test(qualifier)) return "all";
  return /^(?:未|尚未|失败)/u.test(qualifier) ? "unsuccessful" : "successful";
}

function refundRule(text: string): Fact | null {
  // Keep the accounting subject and action, and only drop document attribution.
  const directive = frameText(text).replace(/^(?:本|该)(?:评测|示例|文档|手册|制度|规则)(?:(?:中|里)的?|的?(?:新|旧)?(?:版本|规则)?(?:规定|约定)[:：]?)/u, "");
  const [clause, ...extra] = directive.split(/[，,；;]+/u);
  const match = /^([\p{Script=Han}a-z0-9()]{2,32}?)(必须|应当|须|应|不应当|不应|不得|不能|不)(扣除|冲减)(任何|所有|全部|已成功|已经成功|成功|未成功|尚未成功|失败)?(退款|退费|返款|返利)的?(?:金额|款项)$/u.exec(clause);
  if (!match) return null;
  const [, subject, modal, action, amountScope, object] = match;
  const coverage = refundCoverage(amountScope);
  const value = modal.startsWith("不") ? "negative" : "positive";
  if (value === "negative" && (amountScope === "全部" || amountScope === "所有")) return null;
  // A condition, exception or additional obligation must not disappear from a comparison.
  if (extra.length) {
    const restatement = extra[0];
    const repeatsInclusion = object === "退款" && restatement.endsWith(subject) &&
      /^(?:已成功|已经成功)退款的订单也(?:完全|全部|仍然)?计入$/u.test(restatement.slice(0, -subject.length));
    if (extra.length !== 1 || value !== "negative" || coverage !== "all" || !repeatsInclusion) return null;
  }
  return {
    frame: JSON.stringify([subject, action, object]),
    value,
    label: `${modal}${action}${amountScope ?? ""}${object}金额`,
    kind: "rule",
    coverage,
    ...(coverage === "successful" || coverage === "unsuccessful" ? { scopeLabel: `${amountScope}${object}金额` } : {}),
  };
}

type RefundEvidence = Pick<Evidence, "source" | "quote" | "quoteIndex">;
type RefundRuleReview = { status: "supported" | "conflict" | "scope-mismatch" | "multiple"; evidence: RefundEvidence[] };

export function reviewRefundRule(question: string, sources: Snippet[]): RefundRuleReview | null {
  const text = normalized(question).replace(/^(?:请问|想确认)\s*/u, "");
  const match = /^(?:([\d.\-]+)(?:年)?版\s*[，,：:]?\s*)?([\p{Script=Han}a-z0-9()]{2,32}?)(是否(?:应该|需要|必须|应当)?|应不应该|要不要|是否可以)\s*(扣除|冲减)\s*(任何|所有|全部|已成功|已经成功|成功|未成功|尚未成功|失败)?(退款|退费|返款|返利)的?(?:金额|款项)[?？]?$/u.exec(text);
  if (!match) return null;
  const [, version, subject, , action, qualifier, object] = match;
  const frame = JSON.stringify([subject, action, object]);
  const requested = refundCoverage(qualifier);
  const evidence = sources.flatMap(source => {
    if (version && normalizeKnowledgeVersion(source.version) !== normalizeKnowledgeVersion(version)) return [];
    return sourceQuotes(source).flatMap((quote, quoteIndex) => {
      const fact = refundRule(quote);
      return fact?.frame === frame ? [{ source, quote, quoteIndex, fact }] : [];
    });
  });
  if (!evidence.length) return null;
  const applicable = evidence.filter(({ fact }) => !requested || fact.coverage === requested || fact.coverage === "all");
  if (!applicable.length) return { status: "scope-mismatch", evidence: evidence.slice(0, 4) };
  const distinct = [...new Map(applicable.map(item => [JSON.stringify([item.source.documentId, item.quote]), item])).values()];
  for (const [i, first] of distinct.entries()) {
    const conflicting = distinct.slice(i + 1).find(other => changeKind(first.fact, other.fact) === "rule");
    if (conflicting) {
      const separateVersions = first.source.documentId !== conflicting.source.documentId &&
        normalizeKnowledgeVersion(first.source.version) !== normalizeKnowledgeVersion(conflicting.source.version);
      return { status: separateVersions ? "conflict" : "multiple", evidence: [first, conflicting] };
    }
  }
  return { status: distinct.length === 1 ? "supported" : "multiple", evidence: distinct.slice(0, 4) };
}

function ruleFact(text: string): Fact | null {
  const refund = refundRule(text);
  if (refund) return refund;
  // Only compare one explicit instruction. Other conditions stay in the frame.
  const modalRule = /(不得|不能|禁止|不应当|不应|不允许|不可以|不可|不|必须|应当|须|应|允许|可以)\s*(扣除|计入|纳入|收取|提交|提供|归档|保留|开放|接受|使用|发放|报销)/gu;
  const matches = [...text.matchAll(modalRule)];
  if (matches.length !== 1) return null;
  const [match] = matches;
  const prefix = text.slice(0, match.index);
  if (/(?:并非|不能|不得|并不|不必|无须|无需|未|不)\s*$/u.test(prefix)) return null;
  const [, modal, verb] = match;
  const object = text.slice(match.index + match[0].length);
  const template = frameText(`${prefix}◇${verb}${object}`);
  if (template.length < 5) return null;
  return {
    frame: template,
    value: /^(?:不|禁止)/u.test(modal) ? "negative" : "positive",
    label: `${modal}${verb}`,
    kind: "rule",
  };
}

export function contradictsKnowledgeRule(statement: string, quote: string) {
  const claim = ruleFact(normalized(statement)), original = ruleFact(normalized(quote));
  return !!claim && !!original && claim.frame === original.frame && changeKind(claim, original) === "rule";
}

function changeKind(before: Fact, after: Fact): KnowledgeRevision["kind"] | undefined {
  if (before.kind === "rule") {
    const overlappingCoverage = before.coverage === after.coverage || (before.coverage && after.coverage &&
      (before.coverage === "all" || after.coverage === "all"));
    return overlappingCoverage && before.value !== after.value ? "rule" : undefined;
  }
  if (before.value !== after.value) return "value";
  if (before.bound !== after.bound) return "bound";
}

/** Align literal sentence structures, so changed conditions stay visible in the source excerpts. */
export function compareKnowledgeRevisions(question: string, snippets: Snippet[], retrievedIds?: ReadonlySet<string>): KnowledgeRevision[] {
  const unsuccessful = /(?:未(?:成功|完成)|尚未|没有成功|失败|待处理).{0,8}(?:退款|退费|返款|返利)|(?:退款|退费|返款|返利).{0,8}(?:失败|未成功|未完成|待处理|没成功)/u.test(question);
  const groups = new Map<string, Evidence[]>();
  for (const source of snippets) {
    for (const [quoteIndex, quote] of sourceQuotes(source).entries()) {
      const text = normalized(quote);
      for (const fact of [quantityFact(text), ruleFact(text)]) {
        if (!fact) continue;
        const key = JSON.stringify([frameText(source.title), frameText(source.section ?? ""), fact.kind, fact.frame]);
        const evidence = { source, quote, quoteIndex, fact };
        const group = groups.get(key);
        if (group) group.push(evidence);
        else groups.set(key, [evidence]);
      }
    }
  }
  const changes: KnowledgeRevision[] = [];
  for (const group of groups.values()) {
    const versions = new Map<string, Evidence>();
    let ambiguousVersion = false;
    for (const item of group) {
      const version = normalizeKnowledgeVersion(item.source.version);
      const existing = versions.get(version);
      if (existing && changeKind(existing.fact, item.fact)) { ambiguousVersion = true; break; }
      if (!existing) versions.set(version, item);
    }
    if (ambiguousVersion) continue;
    const ordered = [...versions.entries()].sort(([a], [b]) => a.localeCompare(b, "zh-CN", { numeric: true })).map(([, evidence]) => evidence);
    for (const [i, before] of ordered.entries()) {
      for (const after of ordered.slice(i + 1)) {
        if (before.source.documentId === after.source.documentId) continue;
        if (retrievedIds && !retrievedIds.has(before.source.id) && !retrievedIds.has(after.source.id)) continue;
        const kind = changeKind(before.fact, after.fact);
        if (kind) {
          const overlap = before.fact.coverage !== after.fact.coverage ? before.fact.scopeLabel ?? after.fact.scopeLabel : undefined;
          if (overlap && unsuccessful && before.fact.coverage !== "unsuccessful" && after.fact.coverage !== "unsuccessful") continue;
          changes.push({ kind, before, after, ...(overlap ? { overlap } : {}) });
        }
      }
    }
  }
  const questionTerms = new Set(terms(question));
  const relevance = ({ before }: KnowledgeRevision) => [...new Set(terms(`${before.source.title} ${before.source.section ?? ""} ${before.quote}`))]
    .filter(term => questionTerms.has(term)).length;
  return changes.sort((a, b) => relevance(b) - relevance(a)).slice(0, 6);
}

export function knowledgeRevisionMarkdown(question: string, changes: KnowledgeRevision[]) {
  const plain = (text: string) => text.replace(/[\r\n<>]/g, " ");
  const rows = changes.map(({ kind, before, after, overlap }) => [
    `## ${knowledgeRevisionLabels[kind]} · ${plain(before.source.title)}`,
    ...(overlap ? [`共同适用范围 ${plain(overlap)}`] : []),
    ...[before, after].map(item => {
      const { source, quote, quoteIndex, fact } = item;
      return `### 版本 ${plain(source.version)}\n\n${plain(source.source)} · ${source.section ? `${plain(source.section)} · ` : ""}第 ${source.index} 段第 ${quoteIndex + 1} 句\n\n规则要素 ${fact.label}\n\n> ${quote.replaceAll("\n", "\n> ")}\n\n引用编号 ${source.id}`;
    }),
  ].join("\n\n"));
  return ["# 业务规则版本对照", `问题 ${plain(question)}`, ...rows, "请结合生效日期和适用条件选择版本。"].join("\n\n") + "\n";
}
