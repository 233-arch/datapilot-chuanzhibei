/** Deterministic, browser-side analytics. Model output never runs as code or SQL. */
export type Cell = string | number | null;
export type DataRow = Record<string, Cell>;
export type FieldType = "number" | "date" | "text";
export type QualityChange = { row: number; field: string; before: Cell; after: string };
export type QualityRevision = { sourceName: string; changes: QualityChange[] };
export type Field = {
  name: string;
  description?: string;
  aliases?: string[];
  unit?: string;
  type: FieldType;
  typeReason?: "leading-zero" | "precision";
  missing: number;
  invalid: number;
  unique: number;
  min?: number;
  max?: number;
  mean?: number;
  topValues: { value: string; count: number }[];
};
export type Dataset = {
  id: string;
  name: string;
  columns: string[];
  rows: DataRow[];
  source: "demo" | "upload";
  createdAt: string;
  types?: Record<string, FieldType>;
  worksheet?: { name: string; headerRow: number; rowNumbers: number[] };
  batchSourceColumns?: [file: string, position: string];
  qualityRevision?: QualityRevision;
};
export type Profile = {
  rowCount: number;
  columnCount: number;
  missing: number;
  duplicates: number;
  completeness: number;
  quality: number;
  fields: Field[];
};
export type FilterClause = {
  field: string;
  operator: "eq" | "contains" | "gte" | "lte" | "missing" | "bucket" | "group";
  value: string;
};
export type Plan = {
  title: string;
  chart: "bar" | "line" | "pie";
  groupBy: string;
  metric: string;
  aggregate: "sum" | "mean" | "count" | "max" | "min";
  timeGrain: "day" | "month";
  sort: "asc" | "desc" | "natural";
  limit: number;
  filter?: {
    field: string;
    operator: "eq" | "contains" | "gte" | "lte";
    value: string;
  };
  filters?: FilterClause[];
};
export type AnalysisResult = {
  points: { name: string; value: number; count: number }[];
  matchedRows: number;
  validRows: number;
  excluded: number;
  summary: string;
  sql: string;
  unit: string;
};
const badFields = new Set(["__proto__", "constructor", "prototype"]);
export const LIMITS = { bytes: 25 * 1024 * 1024, rows: 20000, columns: 80 };
export const FILE_SIZE_LABEL = `${LIMITS.bytes / (1024 * 1024)} MB`;
export function validateImportFileSize(bytes: number) {
  if (bytes > LIMITS.bytes)
    throw new Error(`文件超过 ${FILE_SIZE_LABEL}，请拆分后重试。`);
}
const decimalSyntax = /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/u;
const decimalText = (value: string) => value.trim().replace(/[¥￥$]/g, "");
export const hasLeadingZero = (value: string) => /^\s*0\d+\s*$/u.test(value);

function decimalKey(value: string) {
  const [mantissa, exponent = "0"] = value.split(/[eE]/u);
  const [whole, fraction = ""] = mantissa.replace(/^[+-]/u, "").split(".");
  const digits = (whole + fraction).replace(/^0+/u, "");
  if (!digits) return "0";
  const significant = digits.replace(/0+$/u, "");
  const power = Number(exponent) - fraction.length + digits.length - significant.length;
  return `${mantissa.startsWith("-") ? "-" : ""}${significant}e${power}`;
}

function parseNumericCell(value: Cell): number | "precision" | null {
  if (value === null || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Number.isInteger(value) && !Number.isSafeInteger(value) ? "precision" : value;
  }
  const raw = decimalText(value);
  if (!decimalSyntax.test(raw)) return null;
  const notation = raw.replace(/,/g, "");
  const parsed = Number(notation);
  if (!Number.isFinite(parsed) || (Number.isInteger(parsed) && !Number.isSafeInteger(parsed))) return "precision";
  // Common short decimal cells already round trip. Inspect long literals and the subnormal range.
  if ((notation.length > 15 || (Math.abs(parsed) < 1e-308 && /e/i.test(notation))) &&
    decimalKey(notation) !== decimalKey(String(parsed))) return "precision";
  return parsed;
}

export const exceedsNumericPrecision = (value: Cell) => parseNumericCell(value) === "precision";

export function numeric(value: Cell): number | null {
  const parsed = parseNumericCell(value);
  return parsed === "precision" ? null : parsed;
}
export function isDate(v: Cell): boolean {
  if (typeof v !== "string") return false;
  const m = v.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) {
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return (
      d.getUTCFullYear() === Number(m[1]) &&
      d.getUTCMonth() === Number(m[2]) - 1 &&
      d.getUTCDate() === Number(m[3])
    );
  }
  // Date.parse normalizes impossible ISO calendar dates in some runtimes.
  const iso = v.match(/^(\d{4}-\d{2}-\d{2})T/);
  return Boolean(iso && isDate(iso[1]) && Number.isFinite(Date.parse(v)));
}
export function dateBucket(v: string, grain: "day" | "month"): string {
  if (!isDate(v)) return "日期无效";
  const m = v.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m)
    return `${m[1]}-${m[2].padStart(2, "0")}${grain === "day" ? "-" + m[3].padStart(2, "0") : ""}`;
  const d = new Date(v);
  return Number.isFinite(d.getTime())
    ? d.toISOString().slice(0, grain === "month" ? 7 : 10)
    : v;
}
export function parseCSVTable(input: string, options?: { preserveWhitespace?: boolean; delimiter?: "," | "\t" | ";"; columnNameLimit?: number }): { columns: string[]; rows: (string | null)[][] } {
  validateImportFileSize(new TextEncoder().encode(input).length);
  const text = input.replace(/^\uFEFF/, "");
  const lineEnd = text.search(/[\r\n]/u);
  const first = lineEnd < 0 ? text : text.slice(0, lineEnd);
  const delimiter = options?.delimiter ?? ["\t", ";", ","]
    .map((d) => ({ d, count: first.split(d).length }))
    .sort((a, b) => b.count - a.count)[0].d;
  const grid: string[][] = [];
  let row: string[] = [],
    value = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (quoted || value === "") quoted = !quoted;
      else throw new Error("CSV 引号格式不正确，请将含引号的单元格完整包裹。");
    } else if (c === delimiter && !quoted) {
      row.push(value);
      value = "";
    } else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(value);
      if (row.some((x) => x.trim() !== "")) grid.push(row);
      row = [];
      value = "";
    } else value += c;
    if (grid.length > LIMITS.rows + 1)
      throw new Error("最多支持 20,000 行，请拆分文件。");
  }
  if (quoted) throw new Error("CSV 存在未闭合的引号。");
  row.push(value);
  if (row.some((x) => x.trim() !== "")) grid.push(row);
  if (grid.length < 2) throw new Error("请上传包含表头和至少一行数据的 CSV。");
  const columns = grid[0].map((x, i) => x.trim() || `列${i + 1}`);
  if (columns.length > LIMITS.columns) throw new Error("最多支持 80 个字段。");
  if (new Set(columns).size !== columns.length)
    throw new Error("存在重名字段，请先为每列设置唯一名称。");
  const columnNameLimit = options?.columnNameLimit ?? 100;
  if (columns.some((x) => badFields.has(x) || x.length > columnNameLimit))
    throw new Error(`字段名称不合法或超过 ${columnNameLimit} 个字符。`);
  const rows = grid.slice(1).map((cells, index) => {
    if (cells.length !== columns.length)
      throw new Error(
        `第 ${index + 2} 行有 ${cells.length} 列，表头为 ${columns.length} 列，请检查分隔符。`,
      );
    return cells.map(original => {
      const trimmed = original.trim();
      return trimmed === "" ? null : options?.preserveWhitespace ? original : trimmed;
    });
  });
  if (rows.length > LIMITS.rows) throw new Error("最多支持 20,000 行。");
  return { columns, rows };
}
export function parseCSV(input: string, filename = "我的数据.csv", options?: { preserveWhitespace?: boolean }): Dataset {
  const { columns, rows } = parseCSVTable(input, options);
  return {
    id: `upload-${Date.now()}`,
    name: filename,
    columns,
    rows: rows.map(cells => {
      const row: DataRow = Object.create(null);
      columns.forEach((name, index) => { row[name] = cells[index]; });
      return row;
    }),
    source: "upload",
    createdAt: new Date().toISOString(),
  };
}
export function dataColumns(dataset: Dataset): string[] {
  const sources = dataset.batchSourceColumns;
  return sources ? dataset.columns.filter(column => !sources.includes(column)) : dataset.columns;
}
export function profileDataset(dataset: Dataset): Profile {
  let missing = 0;
  const seen = new Set<string>();
  let duplicates = 0;
  const comparedColumns = dataColumns(dataset);
  const sourceColumns = new Set(dataset.batchSourceColumns);
  for (const row of dataset.rows) {
    const key = JSON.stringify(comparedColumns.map((c) => row[c]));
    if (seen.has(key)) duplicates++;
    seen.add(key);
  }
  const fields: Field[] = dataset.columns.map((name) => {
    const declared = dataset.types?.[name];
    const inspectNumbers = declared !== "date" && declared !== "text";
    const inspectDates = declared !== "number" && declared !== "text";
    const counts = new Map<string, number>();
    let present = 0, numbers = 0, dates = 0, sum = 0, min = Infinity, max = -Infinity;
    let typeReason: Field["typeReason"];
    for (const row of dataset.rows) {
      const value = row[name];
      if (value === null || value === "") continue;
      present++;
      const key = String(value);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      const number = inspectNumbers ? parseNumericCell(value) : null;
      if (!declared && number === "precision") typeReason = "precision";
      if (!declared && !typeReason && typeof value === "string" && hasLeadingZero(value)) typeReason = "leading-zero";
      if (typeof number === "number") {
        numbers++;
        sum += number;
        min = Math.min(min, number);
        max = Math.max(max, number);
      } else if (inspectDates && isDate(value)) dates++;
    }
    const type: FieldType = declared || (!typeReason && present && dates / present >= 0.9 ? "date"
      : !typeReason && present && numbers / present >= 0.8 ? "number" : "text");
    const topValues: Field["topValues"] = [];
    for (const [value, count] of counts) {
      const index = topValues.findIndex(item => item.count < count);
      const position = index < 0 ? topValues.length : index;
      if (position >= 5) continue;
      topValues.splice(position, 0, { value, count });
      if (topValues.length > 5) topValues.pop();
    }
    const field: Field = {
      name,
      type,
      ...(typeReason ? { typeReason } : {}),
      missing: dataset.rows.length - present,
      invalid: type === "number" ? present - numbers : type === "date" ? present - dates : 0,
      unique: counts.size,
      topValues,
    };
    if (!sourceColumns.has(name)) missing += field.missing;
    if (type === "number" && numbers) {
      field.min = min;
      field.max = max;
      field.mean = sum / numbers;
    }
    return field;
  });
  const completeness = dataset.rows.length
    ? 100 * (1 - missing / (dataset.rows.length * comparedColumns.length))
    : 100;
  return {
    rowCount: dataset.rows.length,
    columnCount: dataset.columns.length,
    missing,
    duplicates,
    completeness,
    quality: Math.max(
      0,
      completeness - (20 * duplicates) / Math.max(1, dataset.rows.length),
    ),
    fields,
  };
}
export function makeDemo(): Dataset {
  let seed = 20261021;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const rows: DataRow[] = [];
  const regions = ["华东", "华南", "华北", "西南", "华中"];
  const categories = [
    "数码配件",
    "家居生活",
    "服装鞋包",
    "美妆个护",
    "食品饮料",
  ];
  for (let i = 0; i < 1248; i++) {
    const day = Math.floor(i / 7) % 178;
    const date = new Date(Date.UTC(2026, 3, 1 + day));
    const month = date.getUTCMonth() - 3;
    const region = regions[Math.floor(random() * regions.length)];
    const cat = categories[Math.floor(random() * categories.length)];
    const sales = Math.round(
      (180 + random() * 2200) *
        (1 + month * 0.085) *
        (region === "华东" ? 1.2 : 1),
    );
    rows.push({
      日期: date.toISOString().slice(0, 10),
      订单编号: `DP${String(i + 1).padStart(6, "0")}`,
      地区: region,
      产品类别: cat,
      渠道: ["线上商城", "线下门店", "社交电商"][Math.floor(random() * 3)],
      销售额: sales,
      利润: Math.round(sales * (0.12 + random() * 0.22)),
      订单量: 1 + Math.floor(random() * 4),
      客户类型: random() > 0.43 ? "回头客" : "新客户",
    });
  }
  [88, 240, 507, 1003].forEach((i) => {
    rows[i]["地区"] = null;
  });
  rows[322]["销售额"] = null;
  rows[701]["利润"] = null;
  rows.push({ ...rows[44] }, { ...rows[102] }, { ...rows[660] });
  return {
    id: "demo-retail",
    name: "零售经营数据_2026.csv",
    columns: Object.keys(rows[0]),
    rows,
    source: "demo",
    createdAt: "2026-10-21T00:00:00Z",
  };
}
export const DEFAULT_GROUP_LIMIT = 12;

export function requestedGroupLimit(question: string) {
  const text = question.normalize("NFKC");
  const match = /(?:\btop[ -]*|[前后]\s*|(?:展示|显示|列出)\s*)(\d+|[一二两三四五六七八九十]+)/iu.exec(text);
  if (!match || /^\s*(?:个)?(?:月|年|日|天|周|小时|分钟|季度)/u.test(text.slice(match.index + match[0].length))) return undefined;
  const value = match[1].replaceAll("两", "二");
  if (/^\d+$/.test(value)) return Math.max(1, Math.min(30, Number(value)));
  if (!/^(?:[一二三四五六七八九]|[一二三四五六七八九]?十[一二三四五六七八九]?)$/u.test(value)) return undefined;
  const digit = (part: string) => part ? "一二三四五六七八九".indexOf(part) + 1 : 0;
  const [tens, units] = value.split("十");
  return Math.min(30, units === undefined ? digit(tens) : (digit(tens) || 1) * 10 + digit(units));
}

export function defaultPlan(profile: Profile): Plan {
  const metric =
    profile.fields.find(
      (f) =>
        f.type === "number" && /销售|金额|revenue|sales|amount/i.test(f.name),
    ) || profile.fields.find((f) => f.type === "number");
  const group =
    profile.fields.find((f) => f.type === "date") ||
    profile.fields.find((f) => f.type === "text" && f.unique < 50) ||
    profile.fields[0];
  return {
    title: metric
      ? `${metric.name}${group?.type === "date" ? "月度趋势" : "分组分析"}`
      : "数据分布",
    chart: group?.type === "date" ? "line" : "bar",
    groupBy: group?.name || "",
    metric: metric?.name || "",
    aggregate: metric ? "sum" : "count",
    timeGrain: "month",
    sort: group?.type === "date" ? "natural" : "desc",
    limit: DEFAULT_GROUP_LIMIT,
  };
}
/** Limited offline intent recognition; explicitly identified as demo, never a model. */
export function demoPlan(
  question: string,
  profile: Profile,
  previous?: Plan,
): Plan {
  const p = { ...(previous || defaultPlan(profile)) };
  const q = question.toLowerCase();
  const matched = profile.fields.filter((f) =>
    [f.name, ...(f.aliases || [])].some((name) =>
      q.includes(name.toLowerCase()),
    ),
  );
  const dimension = matched.find((f) => f.type !== "number");
  const metric = matched.find((f) => f.type === "number");
  if (dimension) p.groupBy = dimension.name;
  if (metric) p.metric = metric.name;
  if (/平均|均值|average|mean/.test(q)) p.aggregate = "mean";
  else if (/最大|最高值|max/.test(q)) p.aggregate = "max";
  else if (/最小|最低值|min/.test(q)) p.aggregate = "min";
  else if (/记录数|多少条|计数|count/.test(q)) {
    p.aggregate = "count";
    p.metric = "";
  }
  if (/趋势|月份|每月|月度|时间/.test(q)) {
    const date = profile.fields.find((f) => f.type === "date");
    if (date) p.groupBy = date.name;
    p.chart = "line";
    p.sort = "natural";
  } else if (/占比|比例|饼图/.test(q)) {
    p.chart = "pie";
    p.sort = "desc";
    if (!dimension) {
      const d = profile.fields.find((f) => f.type === "text" && f.unique < 30);
      if (d) p.groupBy = d.name;
    }
  } else if (dimension) {
    p.chart = "bar";
    p.sort = "desc";
  }
  if (/每天|每日|按日/.test(q)) p.timeGrain = "day";
  if (/升序|从低到高|最少/.test(q)) p.sort = "asc";
  p.limit = requestedGroupLimit(q) ?? p.limit;
  for (const f of profile.fields.filter((x) => x.type === "text")) {
    const v = f.topValues.find((v) => q.includes(v.value.toLowerCase()));
    if (v) {
      p.filter = { field: f.name, operator: "eq", value: v.value };
      break;
    }
  }
  p.title = `${p.groupBy} · ${p.aggregate === "count" ? "记录数" : p.metric}${p.aggregate === "mean" ? "均值" : ""}${p.chart === "line" ? "趋势" : p.chart === "pie" ? "占比" : "对比"}`;
  return p;
}
export function matchesFilters(row: DataRow, filters: FilterClause[]): boolean {
  return filters.every((filter) => {
    const value = row[filter.field];
    const text = String(value ?? "");
    if (filter.operator === "missing") return value === null || value === "";
    if (filter.operator === "group")
      return String(value ?? "未填写") === filter.value;
    if (filter.operator === "bucket")
      return value === null
        ? filter.value === "未填写"
        : dateBucket(
            text,
            /^\d{4}-\d{2}$/.test(filter.value) ? "month" : "day",
          ) === filter.value;
    if (filter.operator === "eq") return text === filter.value;
    if (filter.operator === "contains")
      return text.toLowerCase().includes(filter.value.toLowerCase());
    const n = numeric(value),
      target = numeric(filter.value);
    if (n !== null && target !== null)
      return filter.operator === "gte" ? n >= target : n <= target;
    if (isDate(value) && isDate(filter.value)) {
      const a = dateBucket(text, "day"),
        b = dateBucket(filter.value, "day");
      return filter.operator === "gte" ? a >= b : a <= b;
    }
    return false;
  });
}
export function validateFilters(
  filters: FilterClause[],
  fields: Pick<Field, "name" | "type">[],
): void {
  if (!Array.isArray(filters) || filters.length > 8)
    throw new Error("最多支持 8 个联动筛选条件。");
  for (const filter of filters) {
    if (
      !fields.some((f) => f.name === filter.field) ||
      !["eq", "contains", "gte", "lte", "missing", "bucket", "group"].includes(
        filter.operator,
      ) ||
      typeof filter.value !== "string" ||
      filter.value.length > 200
    )
      throw new Error("筛选条件不合法。");
    if (filter.operator === 'missing' && filter.value !== '')
      throw new Error('缺失筛选只能查找空值，不能表示“非空”条件。');
    if (
      filter.operator === "bucket" &&
      !fields.some((f) => f.name === filter.field && f.type === "date")
    )
      throw new Error("时间分桶筛选只能用于日期字段。");
    if (filter.operator === "gte" || filter.operator === "lte") {
      const field = fields.find(f => f.name === filter.field)!;
      if ((field.type === "number" && numeric(filter.value) === null) ||
          (field.type === "date" && !isDate(filter.value)) || field.type === "text")
        throw new Error("范围筛选需要有效的数值或日期。");
    }
  }
}
export function mergeFilters(...lists: FilterClause[][]): FilterClause[] {
  const map = new Map<string, FilterClause>();
  for (const filter of lists.flat())
    map.set(`${filter.field}\u0000${filter.operator}`, { ...filter });
  return [...map.values()];
}
export function filtersForPlan(plan: Plan): FilterClause[] {
  return mergeFilters(plan.filters || [], plan.filter ? [plan.filter] : []);
}
export function filterDataset(
  dataset: Dataset,
  filters: FilterClause[],
  profile?: Pick<Profile, 'fields'>,
): Dataset {
  if(Array.isArray(filters) && filters.length===0)return dataset;
  const fields = profile?.fields || profileDataset(dataset).fields;
  validateFilters(filters, fields);
  return filters.length
    ? {
        ...dataset,
        rows: dataset.rows.filter((row) => matchesFilters(row, filters)),
      }
    : dataset;
}
export function groupFilter(
  plan: Plan,
  name: string,
  profile: Profile,
): FilterClause {
  return {
    field: plan.groupBy,
    operator:
      profile.fields.find((f) => f.name === plan.groupBy)?.type === "date"
        ? "bucket"
        : "group",
    value: name,
  };
}
export function validatePlan(plan: Plan, profile: Profile): void {
  if (!profile.fields.some((f) => f.name === plan.groupBy))
    throw new Error("分析维度不在当前数据集中。");
  if (
    plan.aggregate !== "count" &&
    !profile.fields.some((f) => f.name === plan.metric && f.type === "number")
  )
    throw new Error("分析指标必须是当前数据集的数值字段。");
  if (
    !["bar", "line", "pie"].includes(plan.chart) ||
    !["sum", "mean", "count", "max", "min"].includes(plan.aggregate) ||
    !["day", "month"].includes(plan.timeGrain) ||
    !["asc", "desc", "natural"].includes(plan.sort) ||
    !Number.isInteger(plan.limit) ||
    plan.limit < 1 ||
    plan.limit > 30
  )
    throw new Error("分析计划不合法。");
  if (
    plan.filter &&
    (!profile.fields.some((f) => f.name === plan.filter!.field) ||
      !["eq", "contains", "gte", "lte"].includes(plan.filter.operator))
  )
    throw new Error("筛选条件不合法。");
  validateFilters(filtersForPlan(plan), profile.fields);
}
export function chartGroup(row: DataRow, plan: Plan, isDateGroup: boolean): string {
  const value = row[plan.groupBy];
  if (isDateGroup && value !== null) return dateBucket(String(value), plan.timeGrain);
  return String(value ?? "未填写");
}
export function chartInput(row: DataRow, plan: Plan): number | null {
  return plan.aggregate === "count" ? 1 : numeric(row[plan.metric]);
}
export function executePlan(
  dataset: Dataset,
  profile: Profile,
  plan: Plan,
): AnalysisResult {
  validatePlan(plan, profile);
  const groups = new Map<
    string,
    { sum: number; count: number; min: number; max: number }
  >();
  let matchedRows = 0,
    validRows = 0;
  const date = profile.fields.find((f) => f.name === plan.groupBy)?.type === "date";
  const filters = filtersForPlan(plan);
  for (const row of dataset.rows) {
    if (!matchesFilters(row, filters)) continue;
    matchedRows++;
    const n = chartInput(row, plan);
    if (n === null) continue;
    const key = chartGroup(row, plan, date);
    validRows++;
    const old = groups.get(key) || {
      sum: 0,
      count: 0,
      min: Infinity,
      max: -Infinity,
    };
    old.sum += n;
    old.count++;
    old.min = Math.min(old.min, n);
    old.max = Math.max(old.max, n);
    groups.set(key, old);
  }
  let points = [...groups].map(([name, v]) => ({
    name,
    value:
      plan.aggregate === "mean"
        ? v.sum / v.count
        : plan.aggregate === "max"
          ? v.max
          : plan.aggregate === "min"
            ? v.min
            : v.sum,
    count: v.count,
  }));
  const totalGroups = points.length;
  const highest = [...points].sort((a, b) => b.value - a.value)[0];
  points.sort((a, b) =>
    plan.sort === "natural"
      ? a.name.localeCompare(b.name)
      : plan.sort === "asc"
        ? a.value - b.value
        : b.value - a.value,
  );
  points = points.slice(0, plan.limit);
  const aggregateName = {
    sum: "合计",
    mean: "平均值",
    count: "记录数",
    max: "最大值",
    min: "最小值",
  }[plan.aggregate];
  const summary = !highest
    ? "当前筛选条件下没有可用数据。"
    : `共分析 ${matchedRows.toLocaleString("zh-CN")} 条记录，${validRows.toLocaleString("zh-CN")} 条参与计算。按${plan.groupBy}分组后，${highest.name}的${plan.aggregate === "count" ? "记录数" : plan.metric + aggregateName}最高，为 ${formatNumber(highest.value)}${totalGroups > points.length ? `。当前展示 ${totalGroups} 组中的 ${points.length} 组` : ""}。${matchedRows > validRows ? `已排除 ${matchedRows - validRows} 条指标缺失或无效的记录。` : ""}`;
  const quote = (s: string) => '"' + s.replace(/"/g, '""') + '"';
  const literal = (s: string) => "'" + s.replace(/'/g, "''") + "'";
  const groupExpr =
    date && plan.timeGrain === "month"
      ? `SUBSTR(${quote(plan.groupBy)}, 1, 7)`
      : quote(plan.groupBy);
  const expr =
    plan.aggregate === "count"
      ? "COUNT(*)"
      : `${plan.aggregate === "mean" ? "AVG" : plan.aggregate.toUpperCase()}(${quote(plan.metric)})`;
  const where = filters.length
    ? `\nWHERE ${filters.map((f) => (f.operator === "missing" ? `${quote(f.field)} IS NULL` : `${f.operator === "bucket" ? `DATE_BUCKET(${quote(f.field)})` : f.operator === "group" ? `COALESCE(${quote(f.field)}, '未填写')` : quote(f.field)} ${f.operator === "contains" ? "LIKE" : f.operator === "gte" ? ">=" : f.operator === "lte" ? "<=" : "="} ${literal(f.operator === "contains" ? "%" + f.value + "%" : f.value)}`)).join("\n  AND ")}`
    : "";
  return {
    points,
    matchedRows,
    validRows,
    excluded: matchedRows - validRows,
    summary,
    sql: `-- 分析口径示意；实际计算由受限聚合引擎执行\nSELECT ${groupExpr} AS dimension, ${expr} AS value\nFROM current_dataset${where}\nGROUP BY ${groupExpr}\nORDER BY ${plan.sort === "natural" ? "dimension ASC" : `value ${plan.sort.toUpperCase()}`}\nLIMIT ${plan.limit};`,
    unit:
      plan.aggregate === "count"
        ? "条"
        : profile.fields.find((f) => f.name === plan.metric)?.unit ||
          (/额|金额|销售|利润|收入/.test(plan.metric) ? "元" : ""),
  };
}
export function formatNumber(n: number, compact = false): string {
  if (n !== 0 && Math.abs(n) < 0.005) return n.toExponential(2);
  if (compact && Math.abs(n) >= 10000)
    return `${(n / 10000).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}万`;
  return n.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
}
export function csvCellText(value: Cell) {
  const text = String(value ?? "");
  return /^[=+@\-\t\r]/.test(text) && !decimalSyntax.test(decimalText(text)) ? "'" + text : text;
}
export function toCSV(dataset: Dataset): string {
  const escape = (v: Cell) => {
    const safe = csvCellText(v);
    return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
  };
  return (
    "\uFEFF" +
    [
      dataset.columns.map(escape).join(","),
      ...dataset.rows.map((r) =>
        dataset.columns.map((c) => escape(r[c])).join(","),
      ),
    ].join("\r\n")
  );
}
export function cleanDataset(
  dataset: Dataset,
  options: { deduplicate: boolean; trim: boolean; fillMissing: boolean },
): Dataset {
  const types = Object.fromEntries(profileDataset(dataset).fields.map(field => [field.name, field.type]));
  const seen = new Set<string>();
  const rows: DataRow[] = [];
  const comparedColumns = dataColumns(dataset);
  const sourceColumns = new Set(dataset.batchSourceColumns);
  for (const original of dataset.rows) {
    const row: DataRow = Object.create(null);
    dataset.columns.forEach((c) => {
      const value = original[c];
      if (sourceColumns.has(c)) { row[c] = value; return; }
      row[c] = options.trim && typeof value === "string" ? value.trim() : value;
      if (options.fillMissing && types[c] === "text" && (row[c] === null || row[c] === ""))
        row[c] = "未填写";
    });
    const key = JSON.stringify(comparedColumns.map((c) => row[c]));
    if (options.deduplicate && seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }
  const { qualityRevision: _qualityRevision, ...source } = dataset;
  return { ...source, id: `clean-${Date.now()}`, types, rows };
}
export function reportMarkdown(
  dataset: Dataset,
  profile: Profile,
  analyses: { plan: Plan; result: AnalysisResult; note?: string; mode?: string }[],
): string {
  const safe = (value: unknown) => String(value ?? "").replace(/[&<>|`\\\[\]#*]/g, c => `&#${c.charCodeAt(0)};`).replace(/[\r\n]/g, " ");
  const filterLabels = { eq: "等于", contains: "包含", gte: "不小于 / 起始", lte: "不大于 / 截止", missing: "为空", bucket: "时间分组", group: "图表分组" };
  const sections = analyses.map(({ plan, result, note, mode }, i) => {
    // A longer fence prevents field names containing backticks from closing the code block.
    const fence = "`".repeat(Math.max(3, ...(result.sql.match(/`+/g) || []).map(run => run.length + 1)));
    const scope = filtersForPlan(plan).map(f => `${f.field} ${filterLabels[f.operator]} ${f.value ?? ""}`).join(" 且 ") || "全部记录";
    return `### ${i + 1}. ${safe(plan.title)}\n\n${mode === "model" ? "模型规划" : mode === "demo" ? "本地规则" : "用户选择口径"} · 本地计算\n\n${safe(result.summary)}\n\n${note ? `> ${safe(note)}\n\n` : ""}筛选范围：${safe(scope)}\n\n匹配 ${result.matchedRows} 条 / 有效 ${result.validRows} 条 / 排除 ${result.excluded} 条 · 单位：${safe(result.unit || "未指定")}\n\n| ${safe(plan.groupBy)} | ${safe(plan.aggregate === "count" ? "记录数" : plan.metric)} | 有效记录 |\n| --- | ---: | ---: |\n${result.points.map(p => `| ${safe(p.name)} | ${p.value.toFixed(2)} | ${p.count} |`).join("\n")}\n\n${fence}sql\n${result.sql}\n${fence}\n`;
  }).join("\n");
  const revision = dataset.qualityRevision;
  const revisionLine = revision ? `- 数据修正版源自「${safe(revision.sourceName)}」，本次修正 ${revision.changes.length} 个单元格。\n` : "";
  return `# ${safe(dataset.name)} · 数据分析报告\n\n生成时间：${new Date().toISOString()}\n\n## 数据概况\n\n- 数据来源：${dataset.source === "demo" ? "内置合成演示数据" : "用户上传数据"}\n${revisionLine}- 记录数：${profile.rowCount}\n- 字段数：${profile.columnCount}\n- 缺失单元格：${profile.missing}\n- 重复记录：${profile.duplicates}\n- 完整率：${profile.completeness.toFixed(2)}%\n\n## 分析结果\n\n${sections}\n## 口径与限制\n\n- 计算结果由确定性聚合引擎生成，非模型估算。\n- 指标缺失和非法数值不参与数值聚合；分组字段缺失显示为“未填写”。\n- 保留原始重复记录，除非用户主动执行清洗。\n- 图表与表格仅包含当前 Top N；每项分析保留自己的筛选条件。\n- 趋势仅描述关联，不推断因果；导出前请核对业务口径。\n`;
}
