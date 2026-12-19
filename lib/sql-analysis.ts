import { dateBucket, matchesFilters, numeric, toCSV, type Cell, type Dataset, type FilterClause, type Plan, type Profile } from "./data-engine";

export const SQL_RESULT_LIMIT = 200;
export const SQL_ROW_COLUMN = "_source_row";
export type SqlField = { field: string; column: string; type: Profile["fields"][number]["type"] };
export type SqlResult = { columns: string[]; rows: Cell[][]; truncated: boolean; clippedCells: boolean };
export type SqlTrace = { field: SqlField; metric?: SqlField; grain: Plan["timeGrain"] };
export type SqlSample = { query: string; trace: SqlTrace | null };

export const quoteSqlName = (value: string) => '"' + value.replaceAll('"', '""') + '"';

export function sqlFields(profile: Profile): SqlField[] {
  const used = new Set([SQL_ROW_COLUMN]);
  return profile.fields.map(field => {
    let column = field.name;
    let suffix = 2;
    while (used.has(column.toLowerCase())) column = `${field.name}_${suffix++}`;
    used.add(column.toLowerCase());
    return { field: field.name, column, type: field.type };
  });
}

const disallowed = new Set([
  "ALTER", "ATTACH", "CALL", "COPY", "CREATE", "DELETE", "DETACH", "DROP", "EXPORT", "IMPORT", "INSERT",
  "INSTALL", "LOAD", "PRAGMA", "RESET", "SET", "UPDATE", "TRUNCATE", "MERGE", "USE", "VACUUM",
  "BEGIN", "COMMIT", "ROLLBACK", "CHECKPOINT", "SECRET",
]);

export function readOnlySql(value: string) {
  const input = value.trim();
  if (input.length > 12000) throw new Error("单条 SQL 支持最多 12,000 个字符。");
  const tokens = /('[^']*(?:''[^']*)*'|"[^"]*(?:""[^"]*)*"|--[^\r\n]*|\/\*|\*\/|[A-Za-z_][A-Za-z0-9_]*|;|\$|['"]|\s+|[^])/gu;
  let first = "";
  let end = input.length;
  let terminated = false;
  for (const match of input.matchAll(tokens)) {
    const part = match[0];
    if (!part.trim() || part.startsWith("--")) continue;
    if (part === "/*" || part === "*/" || part === "$" || part === '"' || part === "'")
      throw new Error("请使用单条 SELECT 查询、行注释和标准引号。");
    if (terminated) throw new Error("一次只运行一条查询。");
    if (part === ";") {
      end = match.index!;
      terminated = true;
      continue;
    }
    const keyword = part.toUpperCase();
    if (!first) first = keyword;
    if (disallowed.has(keyword)) throw new Error("SQL 工作台仅接受 SELECT 或 WITH 只读查询。字段名可用双引号括起。");
  }
  if (first !== "SELECT" && first !== "WITH")
    throw new Error("请输入 SELECT 或 WITH 查询。");
  return input.slice(0, end);
}

export function groupedSql(fields: SqlField[], plan: Plan): SqlSample | null {
  const field = fields.find(item => item.field === plan.groupBy);
  const metric = fields.find(item => item.field === plan.metric && item.type === "number");
  if (!field || (plan.aggregate !== "count" && !metric)) return null;
  const group = quoteSqlName(field.column);
  const expression = field.type === "date" && plan.timeGrain === "month" ? `DATE_TRUNC('month', ${group})::DATE` : group;
  const aggregate = plan.aggregate === "count" ? "COUNT(*)" :
    `${plan.aggregate === "mean" ? "AVG" : plan.aggregate.toUpperCase()}(${quoteSqlName(metric!.column)})`;
  const count = plan.aggregate === "count" ? "COUNT(*)" : `COUNT(${quoteSqlName(metric!.column)})`;
  const order = plan.sort === "natural" ? "分组 ASC" : `结果 ${plan.sort === "asc" ? "ASC" : "DESC"}, 分组 ASC`;
  return {
    query: `SELECT ${expression} AS "分组", ${aggregate} AS "结果", ${count} AS "有效记录"\nFROM dataset\nGROUP BY 1\n${plan.aggregate !== "count" ? `HAVING ${count} > 0\n` : ""}ORDER BY ${order} NULLS LAST\nLIMIT ${plan.limit};`,
    trace: { field, grain: plan.timeGrain, ...(plan.aggregate !== "count" ? { metric } : {}) },
  };
}

export function sqlDate(value: Cell) {
  const day = dateBucket(String(value ?? ""), "day");
  const parsed = new Date(day + "T00:00:00Z");
  return /^\d{4}-\d{2}-\d{2}$/u.test(day) && Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === day ? parsed : null;
}

export function sqlGroupRows(dataset: Dataset, filters: FilterClause[], trace: SqlTrace, group: Cell): Dataset {
  const { field, grain } = trace;
  return { ...dataset, rows: dataset.rows.filter(row => {
    if (!matchesFilters(row, filters)) return false;
    const raw = row[field.field];
    if (field.type === "date") {
      const day = sqlDate(raw)?.toISOString().slice(0, 10) ?? null;
      return (day && grain === "month" ? day.slice(0, 7) + "-01" : day) === group;
    }
    if (field.type === "number") return numeric(raw) === group;
    return (raw === null ? null : String(raw)) === group;
  }) };
}

export function sqlDecimal(value: string, scale: number) {
  if (!/^-?\d+$/u.test(value) || scale === 0) return value;
  if (scale < 0) return value + "0".repeat(-scale);
  const sign = value.startsWith("-") ? "-" : "";
  const digits = value.replace(/^-/, "").padStart(scale + 1, "0");
  return `${sign}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}
export function sqlResultCSV(result: SqlResult) {
  return toCSV({
    id: "sql-export", name: "SQL 结果", source: "upload", createdAt: "",
    columns: result.columns,
    rows: result.rows.map(row => Object.fromEntries(result.columns.map((column, index) => [column, row[index]]))),
  });
}
