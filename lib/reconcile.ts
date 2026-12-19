import { LIMITS, toCSV, type Cell, type DataRow, type Dataset } from "./data-engine";
import type { KnowledgeDocument, Snippet } from "./knowledge";

export type FieldPair = { left: string; right: string };
export type ReconcilePolicy = Pick<Snippet, "id" | "title" | "version" | "source" | "index" | "section"> & { quote: string; quoteIndex: number };
export type CompareField = FieldPair & { kind: "text" | "number"; tolerance: string; policy?: ReconcilePolicy };
export type ManualReconcilePair = { leftRow: number; rightRow: number };
export type ReconcilePlan = { keys: FieldPair[]; fields: CompareField[]; trimKeys: boolean; mode?: "sum"; manualPairs?: ManualReconcilePair[] };
export type ReconcileRules = Pick<ReconcilePlan, "keys" | "fields" | "trimKeys" | "mode">;
export const MAX_COMPARE_FIELDS = 6;
export const reconciliationLabels = {
  different: "字段有差异",
  leftOnly: "仅基准表有",
  rightOnly: "仅对照表有",
  duplicate: "匹配键重复",
  missing: "匹配键缺失",
  unverified: "字段无法核对",
  same: "通过核对",
} as const;
export type ReconcileStatus = keyof typeof reconciliationLabels;
export type FieldResult = {
  status: "same" | "different" | "unverified";
  delta?: string;
  totals?: { left: string | null; right: string | null; invalidLeft: number; invalidRight: number };
};
export function reconciliationFieldLabel(field: FieldResult) {
  if (field.status === "same") return field.delta && field.delta !== "0" ? "容差内" : "一致";
  return field.status === "different" ? "有差异" : "无法核对";
}
export type ReconcileItem = {
  key: string[] | null;
  status: ReconcileStatus;
  leftRows: number[];
  rightRows: number[];
  fields: FieldResult[];
  pairing?: "manual" | "remaining";
};
export type ReconcileReport = {
  items: ReconcileItem[];
  counts: Record<ReconcileStatus, number>;
  leftCount: number;
  rightCount: number;
  pairedCount: number;
};
export const REVIEW_NOTE_LENGTH = 500;
export const reconcileNoteLabels = { checked: "已复核", waiting: "待补材料" } as const;
export type ReconcileNote = { index: number; status: keyof typeof reconcileNoteLabels; text: string };

/** Retain a note only while the same source rows still have the same findings. */
export function carryReconcileNotes(notes: ReconcileNote[], previous: ReconcileReport, next: ReconcileReport): ReconcileNote[] {
  if (!notes.length) return [];
  const identity = (item: ReconcileItem) => JSON.stringify([item.key, item.status, item.leftRows, item.rightRows, item.fields, item.pairing]);
  const byResult = new Map(notes.map(note => [identity(previous.items[note.index]), note]));
  return next.items.flatMap((item, index) => {
    const saved = byResult.get(identity(item));
    return saved ? [{ ...saved, index }] : [];
  });
}

type Decimal = { value: bigint; scale: number };
const zero = BigInt(0);
const ten = BigInt(10);

function decimal(value: Cell): Decimal | null {
  if (value == null) return null;
  const text = String(value).trim();
  if (text.length > 100) return null;
  // No automatic currency or percentage conversion. The selected fields must
  // have a common unit before they are compared.
  const match = /^([+-]?)(\d{1,3}(?:,\d{3})+|\d*)(?:\.(\d+))?(?:[eE]([+-]?\d{1,3}))?$/.exec(text);
  if (!match || (!match[2] && !match[3])) return null;
  const digits = match[2].replace(/,/g, "") + (match[3] ?? "");
  const exponent = Number(match[4] ?? 0);
  if (digits.length > 40 || Math.abs(exponent) > 324) return null;
  const coefficient = match[1] === "-" ? -BigInt(digits) : BigInt(digits);
  const scale = (match[3]?.length ?? 0) - exponent;
  return scale < 0 ? { value: coefficient * ten ** BigInt(-scale), scale: 0 } : { value: coefficient, scale };
}

function scaled(number: Decimal, scale: number) {
  return number.value * ten ** BigInt(scale - number.scale);
}

function formatDecimal(value: bigint, scale: number) {
  if (!scale || value === zero) return value.toString();
  const negative = value < zero;
  const sign = negative ? "-" : "";
  const digits = (negative ? -value : value).toString().padStart(scale + 1, "0");
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return `${sign}${digits.slice(0, -scale)}${fraction ? `.${fraction}` : ""}`;
}

export function readMonetaryTolerance(quote: string) {
  const sentence = quote.normalize("NFKC").trim();
  // Match one complete condition so caveats, ranges and prohibitions remain for manual review.
  const match = /^(?:单笔\s*)?(?:金额(?:差额|差值|差异|差)的?绝对值|金额(?:的)?绝对差额|绝对金额差额|绝对差额)\s*(?:应|须)?\s*(不得超过|不超过|小于等于|小于|≤|<)\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(元|美元)\s*[。.]?$/u.exec(sentence);
  if (!match) return null;
  const [, operator, amount, unit] = match;
  const number = decimal(amount);
  if (!number) return null;
  return {
    value: formatDecimal(number.value, number.scale),
    unit: unit as "元" | "美元",
    inclusive: operator !== "<" && operator !== "小于",
  };
}

export function policyReference(policy: ReconcilePolicy) {
  return `${policy.title} · ${policy.version} 版${policy.section ? ` · ${policy.section}` : ""} · 第 ${policy.index} 段第 ${policy.quoteIndex + 1} 句`;
}

function policyLimit(field: CompareField) {
  const policy = field.policy;
  if (!policy) return null;
  const condition = readMonetaryTolerance(policy.quote);
  if (field.kind !== "number" || !condition) throw new Error("引用的条款无法用作金额容差。请重新选择原文。");
  return condition;
}

function keyOf(row: DataRow, columns: string[], trim: boolean) {
  const parts = columns.map(column => {
    const value = row[column];
    if (value == null || String(value).trim() === "") return null;
    return trim ? String(value).trim() : String(value);
  });
  return parts.every((part): part is string => part !== null) ? parts : null;
}

type ComparisonTolerance = { limit: Decimal; inclusive: boolean };

function compareAmounts(a: Decimal | null, b: Decimal | null, tolerance: ComparisonTolerance): FieldResult {
  if (!a || !b) return { status: "unverified" };
  const scale = Math.max(a.scale, b.scale, tolerance.limit.scale);
  const delta = scaled(b, scale) - scaled(a, scale);
  const absolute = delta < zero ? -delta : delta;
  const limit = scaled(tolerance.limit, scale);
  const passes = tolerance.inclusive ? absolute <= limit : absolute < limit;
  return { status: passes ? "same" : "different", delta: formatDecimal(delta, scale) };
}

function fieldResult(left: Cell, right: Cell, tolerance?: ComparisonTolerance): FieldResult {
  if (left == null || right == null || String(left).trim() === "" || String(right).trim() === "") return { status: "unverified" };
  if (!tolerance) return { status: String(left) === String(right) ? "same" : "different" };
  return compareAmounts(decimal(left), decimal(right), tolerance);
}

type ReconcileColumns = Pick<Dataset, "columns">;

function checkPairs(left: ReconcileColumns, right: ReconcileColumns, pairs: FieldPair[], maximum: number) {
  return Array.isArray(pairs) && pairs.length >= 1 && pairs.length <= maximum && pairs.every(pair =>
    pair && left.columns.includes(pair.left) && right.columns.includes(pair.right),
  ) && new Set(pairs.map(pair => pair.left)).size === pairs.length && new Set(pairs.map(pair => pair.right)).size === pairs.length;
}

function prepareTolerances(fields: CompareField[]) {
  return fields.map(field => {
    const policy = policyLimit(field);
    if (field.kind === "text") return undefined;
    const tolerance = field.kind === "number" ? decimal(policy?.value ?? field.tolerance) : null;
    if (!tolerance || tolerance.value < zero) throw new Error("数值容差须为有效的非负数字。");
    return { limit: tolerance, inclusive: policy?.inclusive ?? true };
  });
}

export function prepareReconcileRules(left: ReconcileColumns, right: ReconcileColumns, rules: ReconcileRules) {
  if (!checkPairs(left, right, rules.keys, 2)) throw new Error("请选择一至两组不重复的匹配字段。");
  if (!checkPairs(left, right, rules.fields, MAX_COMPARE_FIELDS)) throw new Error("请选择一至六组不重复的待核对字段。");
  if (rules.mode === "sum" && rules.fields.some(field => field.kind !== "number" || field.policy))
    throw new Error("汇总核对请将所有比较字段设为数值，并填写适用于合计的手工容差。");
  return prepareTolerances(rules.fields);
}

function compareRecords(left: DataRow, right: DataRow, fields: CompareField[], tolerances: (ComparisonTolerance | undefined)[]) {
  return fields.map((field, i) => fieldResult(left[field.left], right[field.right], tolerances[i]));
}

export function previewReconcilePair(left: DataRow, right: DataRow, fields: CompareField[]) {
  return compareRecords(left, right, fields, prepareTolerances(fields));
}

type PairCandidate = {
  row: number;
  fields: FieldResult[];
  exactText: number;
  exactNumber: number;
  withinTolerance: number;
};

export type PairCandidateRanking = { candidates: PairCandidate[]; supported: number; tiedFirst: number };

function compareCandidates(a: PairCandidate, b: PairCandidate) {
  return b.exactText - a.exactText || b.exactNumber - a.exactNumber || b.withinTolerance - a.withinTolerance;
}

export function rankReconcileCandidates(
  left: DataRow,
  right: { row: number; record: DataRow }[],
  fields: CompareField[],
): PairCandidateRanking {
  const tolerances = prepareTolerances(fields);
  const candidates: PairCandidate[] = [];
  for (const { row, record } of right) {
    const results = compareRecords(left, record, fields, tolerances);
    let exactText = 0, exactNumber = 0, withinTolerance = 0;
    for (const [i, result] of results.entries()) {
      if (result.status !== "same") continue;
      if (fields[i].kind === "text") exactText++;
      else if (result.delta === "0") exactNumber++;
      else withinTolerance++;
    }
    // Equal amounts alone should not suggest a row when all comparable text disagrees.
    if (!exactText && results.some((result, i) => fields[i].kind === "text" && result.status === "different")) continue;
    if (exactText || exactNumber || withinTolerance) {
      candidates.push({ row, fields: results, exactText, exactNumber, withinTolerance });
    }
  }
  candidates.sort((a, b) => compareCandidates(a, b) || a.row - b.row);
  return {
    candidates: candidates.slice(0, 3),
    supported: candidates.length,
    tiedFirst: candidates.filter(candidate => compareCandidates(candidate, candidates[0]) === 0).length,
  };
}

type MatchGroup = { key: string[]; leftRows: number[]; rightRows: number[] };

function sumColumn(dataset: Dataset, indexes: number[], column: string) {
  let total: Decimal = { value: zero, scale: 0 };
  let invalid = 0;
  for (const index of indexes) {
    const value = decimal(dataset.rows[index][column]);
    if (!value) { invalid++; continue; }
    const scale = Math.max(total.scale, value.scale);
    total = { value: scaled(total, scale) + scaled(value, scale), scale };
  }
  return { total: invalid || !indexes.length ? null : total, invalid };
}

function compareGroup(left: Dataset, right: Dataset, group: MatchGroup, fields: CompareField[], tolerances: (ComparisonTolerance | undefined)[]) {
  return fields.map((field, i): FieldResult => {
    const a = sumColumn(left, group.leftRows, field.left), b = sumColumn(right, group.rightRows, field.right);
    const tolerance = tolerances[i];
    if (!tolerance) throw new Error("汇总核对缺少数值容差。");
    return { ...compareAmounts(a.total, b.total, tolerance), totals: {
      left: a.total ? formatDecimal(a.total.value, a.total.scale) : null,
      right: b.total ? formatDecimal(b.total.value, b.total.scale) : null,
      invalidLeft: a.invalid, invalidRight: b.invalid,
    } };
  });
}

function duplicateGroup(group: MatchGroup) {
  return group.leftRows.length > 1 || group.rightRows.length > 1;
}

function groupManualPairs(left: Dataset, right: Dataset, plan: ReconcilePlan, groups: Map<string, MatchGroup>) {
  const manual = new Map<string, ManualReconcilePair[]>();
  const pairs = plan.manualPairs ?? [];
  if (!Array.isArray(pairs) || pairs.length > Math.min(left.rows.length, right.rows.length)) throw new Error("手工配对记录数量无效。");
  const leftKeys = plan.keys.map(pair => pair.left), rightKeys = plan.keys.map(pair => pair.right);
  const usedLeft = new Set<number>(), usedRight = new Set<number>();
  for (const pair of pairs) {
    if (!pair || !Number.isInteger(pair.leftRow) || !Number.isInteger(pair.rightRow) ||
      !left.rows[pair.leftRow] || !right.rows[pair.rightRow]) throw new Error("手工配对记录已失效，请重新选择两侧记录。");
    const leftKey = keyOf(left.rows[pair.leftRow], leftKeys, plan.trimKeys);
    const rightKey = keyOf(right.rows[pair.rightRow], rightKeys, plan.trimKeys);
    const token = JSON.stringify(leftKey);
    const group = groups.get(token);
    if (!leftKey || !rightKey || token !== JSON.stringify(rightKey) || !group || !duplicateGroup(group))
      throw new Error("只能在同一组重复编号内确认配对。");
    if (usedLeft.has(pair.leftRow) || usedRight.has(pair.rightRow)) throw new Error("每条原始记录只能手工配对一次。");
    usedLeft.add(pair.leftRow);
    usedRight.add(pair.rightRow);
    const assigned = manual.get(token);
    if (assigned) assigned.push(pair);
    else manual.set(token, [pair]);
  }
  return manual;
}

export function reconcileTables(left: Dataset, right: Dataset, plan: ReconcilePlan): ReconcileReport {
  if (left.id === right.id) throw new Error("请选择两个不同的数据来源。");
  if (left.rows.length > LIMITS.rows || right.rows.length > LIMITS.rows) throw new Error("每张表最多对账 20,000 条记录。");
  const tolerances = prepareReconcileRules(left, right, plan);
  const summing = plan.mode === "sum";
  if (summing && plan.manualPairs?.length) throw new Error("汇总核对前请清除本批的手工配对。");
  const groups = new Map<string, MatchGroup>();
  const missing: ReconcileItem[] = [];
  for (const side of ["left", "right"] as const) {
    const dataset = side === "left" ? left : right;
    const columns = plan.keys.map(pair => pair[side]);
    for (const [index, row] of dataset.rows.entries()) {
      const key = keyOf(row, columns, plan.trimKeys);
      if (key == null) {
        missing.push({ key: null, status: "missing", leftRows: side === "left" ? [index] : [], rightRows: side === "right" ? [index] : [], fields: [] });
        continue;
      }
      const token = JSON.stringify(key);
      let group = groups.get(token);
      if (!group) { group = { key, leftRows: [], rightRows: [] }; groups.set(token, group); }
      (side === "left" ? group.leftRows : group.rightRows).push(index);
    }
  }
  const counts: ReconcileReport["counts"] = { different: 0, leftOnly: 0, rightOnly: 0, duplicate: 0, missing: missing.length, unverified: 0, same: 0 };
  const items: ReconcileItem[] = [];
  let pairedCount = 0;
  const manual = summing ? null : groupManualPairs(left, right, plan, groups);
  function add(group: MatchGroup, pairing?: ReconcileItem["pairing"]) {
    const { leftRows, rightRows } = group;
    let status: ReconcileStatus;
    let fields = summing ? compareGroup(left, right, group, plan.fields, tolerances) : [];
    if (!summing && (pairing === "remaining" || duplicateGroup(group))) status = "duplicate";
    else if (!rightRows.length) status = "leftOnly";
    else if (!leftRows.length) status = "rightOnly";
    else {
      pairedCount++;
      if (!summing) fields = compareRecords(left.rows[leftRows[0]], right.rows[rightRows[0]], plan.fields, tolerances);
      status = fields.some(field => field.status === "unverified") ? "unverified" : fields.some(field => field.status === "different") ? "different" : "same";
    }
    counts[status]++;
    items.push({ ...group, status, fields, ...(pairing ? { pairing } : {}) });
  }
  for (const [token, group] of groups) {
    const pairs = manual?.get(token);
    if (!pairs) { add(group); continue; }
    const usedLeft = new Set(pairs.map(pair => pair.leftRow)), usedRight = new Set(pairs.map(pair => pair.rightRow));
    for (const pair of pairs) add({ key: group.key, leftRows: [pair.leftRow], rightRows: [pair.rightRow] }, "manual");
    const leftRows = group.leftRows.filter(index => !usedLeft.has(index));
    const rightRows = group.rightRows.filter(index => !usedRight.has(index));
    if (leftRows.length || rightRows.length) add({ key: group.key, leftRows, rightRows }, "remaining");
  }
  return { items: [...items, ...missing], counts, leftCount: left.rows.length, rightCount: right.rows.length, pairedCount };
}

function fieldName(name: string) {
  const normalized = name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  if (/^(?:发票(?:编号|号码|号|id)|invoice(?:id|no|number))$/u.test(normalized)) return "invoiceid";
  return ["订单编号", "订单号", "订单id", "orderid", "orderno", "ordernumber"].includes(normalized) ? "orderid" : normalized;
}

const documentKey = (name: string) => /^(?:(?:订单|发票|票据|凭证|报销单|采购单|交易|支付)(?:编号|单号|号码|流水号|号|id)|(?:order|invoice|receipt|voucher|bill|transaction|payment)(?:id|code|number|no))$/u.test(name);
const likelyKey = (name: string) => documentKey(name) || /(?:编号|单号|标识|编码|流水号|id|code|sku|key)$/u.test(name);
export type KeySuggestion = FieldPair & { paired: number; grouped: number; leftDistinct: number; rightDistinct: number; document: boolean };

export function suggestReconcileKeys(left: Dataset, right: Dataset): KeySuggestion[] {
  function candidates(dataset: Dataset) {
    return dataset.columns.map(column => ({ column, name: fieldName(column) })).filter(({ name }) => likelyKey(name))
      .sort((x, y) => Number(documentKey(y.name)) - Number(documentKey(x.name))).slice(0, 16).map(({ column, name }) => {
      const observed = new Map<string, number>();
      for (const row of dataset.rows) {
        const key = keyOf(row, [column], false)?.[0];
        if (key != null) observed.set(key, (observed.get(key) ?? 0) + 1);
      }
      return { column, name, observed };
    });
  }
  function documentPriority(suggestion: KeySuggestion) {
    return Number(suggestion.document && (suggestion.paired + suggestion.grouped) * 2 >= Math.max(suggestion.leftDistinct, suggestion.rightDistinct));
  }
  const a = candidates(left), b = candidates(right);
  return a.flatMap(x => b.flatMap(y => {
    if (x.name !== y.name) return [];
    const document = documentKey(x.name);
    let paired = 0, grouped = 0;
    for (const [key, count] of x.observed) {
      const other = y.observed.get(key);
      if (other === undefined) continue;
      if (count === 1 && other === 1) paired++;
      else grouped++;
    }
    return paired > 0 || (document && grouped > 0) ? [{
      left: x.column, right: y.column, paired, grouped, leftDistinct: x.observed.size, rightDistinct: y.observed.size, document,
    }] : [];
  })).sort((x, y) => documentPriority(y) - documentPriority(x) || y.paired - x.paired || y.grouped - x.grouped).slice(0, 3);
}

export function makeReconcileDemo(): { left: Dataset; right: Dataset; plan: ReconcilePlan } {
  const date = "2026-12-01T00:00:00.000Z";
  const left: Dataset = {
    id: "reconcile-demo-orders", name: "活动报名台账 · 合成数据", source: "demo", createdAt: date, columns: ["报名编号", "应收金额", "活动"],
    rows: [["001", "120.00", "数据实践营"], ["002", "80.00", "可视化体验课"], ["003", "100.00", "数据实践营"], ["004", "35.00", "报告工作坊"], ["004", "35.00", "报告工作坊"], ["005", "25.00", "数据实践营"], [null, "40.00", "报告工作坊"]]
      .map(([id, amount, event]) => ({ 报名编号: id, 应收金额: amount, 活动: event })),
  };
  const right: Dataset = {
    id: "reconcile-demo-receipts", name: "实收明细 · 合成数据", source: "demo", createdAt: date, columns: ["报名编号", "到账金额", "活动"],
    rows: [["001", "120.00", "数据实践营"], ["002", "75.00", "可视化体验课"], ["004", "35.00", "报告工作坊"], ["005", null, "数据实践营"], ["006", "20.00", "报告工作坊"]]
      .map(([id, amount, event]) => ({ 报名编号: id, 到账金额: amount, 活动: event })),
  };
  return { left, right, plan: { keys: [{ left: "报名编号", right: "报名编号" }], fields: [{ left: "应收金额", right: "到账金额", kind: "number", tolerance: "0.01" }, { left: "活动", right: "活动", kind: "text", tolerance: "0" }], trimKeys: false } };
}

export const RECEIPT_LEDGER_ID = "reconcile-demo-reimbursement-ledger";
export const demoReconcilePolicies: KnowledgeDocument[] = [
  { id: "reconcile-teaching-tolerance-2025", title: "校园活动账目核查（合成示例）", version: "2025", source: "DataPilot 合成演示制度", text: "## 逐笔金额核查\n金额差额绝对值不超过 0.01 元。" },
  { id: "reconcile-teaching-tolerance-2026", title: "校园活动账目核查（合成示例）", version: "2026", source: "DataPilot 合成演示制度", text: "## 逐笔金额核查\n金额差额绝对值不超过 5 元。" },
];

export function makeReceiptReconcileExample(receipts: Dataset): { ledger: Dataset; plan: ReconcilePlan | null } {
  const ledger: Dataset = {
    id: RECEIPT_LEDGER_ID,
    name: "校园报账登记表 · 合成数据",
    source: "demo",
    createdAt: "2026-12-01T00:00:00.000Z",
    columns: ["登记编号", "登记金额", "备注"],
    rows: [
      { 登记编号: "001", 登记金额: "450.00", 备注: "已登记" },
      { 登记编号: "002", 登记金额: "300.50", 备注: "待核对金额" },
      { 登记编号: "004", 登记金额: "90.00", 备注: "待补凭证" },
    ],
  };
  const plan: ReconcilePlan | null = receipts.columns.includes("票据编号") && receipts.columns.includes("金额") ? {
    keys: [{ left: "票据编号", right: "登记编号" }],
    fields: [{ left: "金额", right: "登记金额", kind: "number", tolerance: "0.01" }],
    trimKeys: false,
  } : null;
  return { ledger, plan };
}

export const reconcileRowNumbers = (rows: number[]) => rows.map(index => index + 1).join("、");
export function reconcileFieldValue(dataset: Dataset, item: ReconcileItem | undefined, side: "left" | "right", column: string, index: number): Cell {
  const totals = item?.fields[index]?.totals;
  if (totals) return totals[side];
  const rows = side === "left" ? item?.leftRows : item?.rightRows;
  return rows?.length === 1 ? dataset.rows[rows[0]][column] ?? null : null;
}
export function worksheetRowLabel(dataset: Dataset, indexes: number[]) {
  const sheet = dataset.worksheet;
  if (!sheet || !indexes.length) return "";
  return `${sheet.name} · 第 ${indexes.map(index => sheet.rowNumbers[index]).join("、")} 行`;
}
export function csvEvidence(value: Cell): Cell {
  const text = String(value ?? "");
  return typeof value !== "number" && (/^0\d+$/.test(text) || /^\s*[=+@\-]/u.test(text) && !decimal(text)) ? `'${text}` : value;
}

export function reconciliationTable(report: ReconcileReport, left: Dataset, right: Dataset, plan: ReconcilePlan,
  notes: ReconcileNote[] = [], indexes?: readonly number[], escapeCsv = false): Dataset {
  const evidence = escapeCsv ? csvEvidence : (value: Cell) => value;
  const keys = plan.keys.map((pair, i) => `键${i + 1} ${pair.left} ↔ ${pair.right}`);
  const fields = plan.fields.map((field, i) => ({
    left: `${plan.mode === "sum" ? "基准合计" : "基准值"}${i + 1} ${field.left}`,
    right: `${plan.mode === "sum" ? "对照合计" : "对照值"}${i + 1} ${field.right}`,
    delta: `差额${i + 1}（对照−基准）`,
    status: `字段结果${i + 1}`,
    ...(plan.mode === "sum" ? { invalidLeft: `基准无法汇总记录数${i + 1}`, invalidRight: `对照无法汇总记录数${i + 1}` } : {}),
    ...(field.policy ? { policyColumn: `制度依据${i + 1}` } : {}),
  }));
  const policies = plan.fields.map(field => {
    const limit = policyLimit(field);
    return field.policy && limit ? `绝对差额 ${limit.inclusive ? "≤" : "<"} ${limit.value} ${limit.unit} · ${policyReference(field.policy)}` : null;
  });
  const containsManual = report.items.some(item => item.pairing === "manual");
  const notesByIndex = new Map(notes.map(note => [note.index, note]));
  const columns = ["结果", ...keys, "基准记录序号", "对照记录序号",
    ...(left.worksheet ? ["基准工作表行"] : []), ...(right.worksheet ? ["对照工作表行"] : []), ...(containsManual ? ["配对方式"] : []),
    ...fields.flatMap(field => Object.values(field)), ...(notes.length ? ["人工复核状态", "人工复核说明"] : [])];
  const rows: DataRow[] = (indexes ?? report.items.map((_, index) => index)).map(index => {
    const item = report.items[index];
    if (!item) throw new Error("导出范围包含已失效的对账记录，请重新选择筛选条件。");
    const row: DataRow = { 结果: item.pairing === "remaining" ? "剩余记录待核对" : reconciliationLabels[item.status], 基准记录序号: reconcileRowNumbers(item.leftRows), 对照记录序号: reconcileRowNumbers(item.rightRows) };
    if (left.worksheet) row.基准工作表行 = evidence(worksheetRowLabel(left, item.leftRows));
    if (right.worksheet) row.对照工作表行 = evidence(worksheetRowLabel(right, item.rightRows));
    if (containsManual) row.配对方式 = item.pairing === "manual" ? "手工确认" :
      item.pairing === "remaining" || item.status === "duplicate" ? "待配对" : item.fields.length ? "自动配对" : null;
    for (const [i, column] of keys.entries()) row[column] = evidence(item.key?.[i] ?? null);
    for (const [i, field] of plan.fields.entries()) {
      row[fields[i].left] = evidence(reconcileFieldValue(left, item, "left", field.left, i));
      row[fields[i].right] = evidence(reconcileFieldValue(right, item, "right", field.right, i));
      row[fields[i].delta] = item.fields[i]?.delta ?? null;
      row[fields[i].status] = item.fields[i] ? reconciliationFieldLabel(item.fields[i]) : null;
      const { invalidLeft, invalidRight } = fields[i];
      if (invalidLeft && invalidRight) {
        row[invalidLeft] = item.fields[i]?.totals?.invalidLeft ?? null;
        row[invalidRight] = item.fields[i]?.totals?.invalidRight ?? null;
      }
      const policyColumn = fields[i].policyColumn;
      if (policyColumn) row[policyColumn] = item.fields[i] ? policies[i] : null;
    }
    if (notes.length) {
      const note = notesByIndex.get(index);
      row.人工复核状态 = note ? reconcileNoteLabels[note.status] : item.status === "same" ? null : "未记录";
      row.人工复核说明 = note ? evidence(note.text) : null;
    }
    return row;
  });
  const types: NonNullable<Dataset["types"]> = Object.fromEntries(columns.map(column => [column, "text"]));
  for (const [i, field] of plan.fields.entries()) {
    if (field.kind === "number") {
      types[fields[i].left] = "number";
      types[fields[i].right] = "number";
      types[fields[i].delta] = "number";
    }
  }
  return { id: "reconciliation-export", name: "对账结果.csv", columns, rows, types, source: "upload", createdAt: "" };
}

export function reconciliationCsv(report: ReconcileReport, left: Dataset, right: Dataset, plan: ReconcilePlan,
  notes: ReconcileNote[] = [], indexes?: readonly number[]) {
  return toCSV(reconciliationTable(report, left, right, plan, notes, indexes, true));
}

export function reconciliationMarkdown(report: ReconcileReport, left: Dataset, right: Dataset, plan: ReconcilePlan, notes: ReconcileNote[] = []) {
  const safe = (value: string) => value.replace(/[<>`\\|\r\n\[\]]/g, " ");
  const manualCount = report.items.filter(item => item.pairing === "manual").length;
  return ["# 数据对账摘要", "", `基准表 ${safe(left.name)}，${report.leftCount} 条记录。`, `对照表 ${safe(right.name)}，${report.rightCount} 条记录。`,
    `本次按两张完整表计算。${plan.mode === "sum" ? "已匹配编号" : "一对一匹配"} ${report.pairedCount} 项。${manualCount ? `其中 ${manualCount} 项由使用者确认，原始行号见 CSV。` : ""}`, "", "## 对账口径", "",
    `匹配字段 ${plan.keys.map(pair => `${safe(pair.left)} ↔ ${safe(pair.right)}`).join("，")}。${plan.trimKeys ? "忽略匹配键前后空白。" : "保留匹配键中的非空白原始文本，包括前导零。"}`,
    ...plan.fields.flatMap((field, index) => {
      const label = `- 字段 ${index + 1} ${safe(field.left)} ↔ ${safe(field.right)}。`;
      const limit = policyLimit(field);
      if (field.policy && limit) {
        const policy = field.policy;
        return [`${label}绝对差额 ${limit.inclusive ? "≤" : "<"} ${limit.value} ${limit.unit}，差额为对照值减基准值。`,
          `  - 引用 ${safe(policyReference(policy))} · ${safe(policy.source)}`,
          `  - 原文编号 ${safe(policy.id)}`,
          `  - 原文「${safe(policy.quote)}」`];
      }
      return [`${label}${field.kind === "number" ? `数值容差 ${safe(field.tolerance)}，差额为对照值减基准值。` : "按文本逐字核对。"}`];
    }),
    "", "## 结果", "", ...Object.keys(reconciliationLabels).map(key => `- ${reconciliationLabels[key as ReconcileStatus]} ${report.counts[key as ReconcileStatus]} 项`),
    ...(notes.length ? ["", "## 人工复核进度", "",
      ...Object.entries(reconcileNoteLabels).map(([status, label]) => `- ${label} ${notes.filter(note => note.status === status).length} 项`),
      `- 未记录 ${report.items.length - report.counts.same - notes.length} 项`,
      "", "逐条说明见完整 CSV 或对账复核包。"] : []),
    "", plan.mode === "sum" ? "按同一编号汇总两表的数值。某侧存在空白或非数值时，该字段记为无法核对。CSV 中的记录序号从数据的第一条记录起算。" :
      "同一编号中尚未手工配对的记录按组显示。缺失匹配键按原始记录分别计数。只有配对成功的记录才比较字段。CSV 中的记录序号从数据的第一条记录起算。", ""].join("\n");
}
