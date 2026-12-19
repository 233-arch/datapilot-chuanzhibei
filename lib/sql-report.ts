import { z } from "zod";
import { validateFilters, type FilterClause, type Profile } from "./data-engine";
import { sha256 } from "./content-digest";
import { readOnlySql, SQL_RESULT_LIMIT, sqlFields, type SqlResult, type SqlTrace } from "./sql-analysis";

export const SQL_EVIDENCE_LIMIT = 8;
const PREVIEW_ROWS = 20;
const PREVIEW_COLUMNS = 12;
const PREVIEW_CELL_LENGTH = 500;

const fieldSchema = z.object({ field: z.string().min(1).max(100), column: z.string().min(1).max(120),
  type: z.enum(["number", "date", "text"]) }).strict();
const traceSchema = z.object({ field: fieldSchema, metric: fieldSchema.optional(), grain: z.enum(["day", "month"]) }).strict();
const filterSchema = z.object({
  field: z.string().min(1).max(100), operator: z.enum(["eq", "contains", "gte", "lte", "missing", "bucket", "group"]),
  value: z.string().max(200),
}).strict();
const evidenceSchema = z.object({
  id: z.string().uuid(), title: z.string().trim().min(1).max(100), included: z.boolean(),
  capturedAt: z.string().datetime(), datasetMarker: z.string().min(1).max(100), version: z.string().min(1).max(80),
  query: z.string().min(1).max(12000), filters: z.array(filterSchema).max(8), inputRows: z.number().int().min(0).max(20000),
  trace: traceSchema.nullable(),
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
  resultRows: z.number().int().min(0).max(SQL_RESULT_LIMIT), resultColumns: z.number().int().min(1).max(100),
  truncated: z.boolean(), clippedCells: z.boolean(), previewClippedCells: z.boolean(),
  columns: z.array(z.string().max(PREVIEW_CELL_LENGTH + 1)).min(1).max(PREVIEW_COLUMNS),
  rows: z.array(z.array(z.union([z.number().finite(), z.string().max(PREVIEW_CELL_LENGTH + 1), z.null()])).max(PREVIEW_COLUMNS)).max(PREVIEW_ROWS),
}).strict().refine(item =>
  item.columns.length === Math.min(item.resultColumns, PREVIEW_COLUMNS) &&
  item.rows.length === Math.min(item.resultRows, PREVIEW_ROWS) &&
  item.rows.every(row => row.length === item.columns.length) &&
  (!item.truncated || item.resultRows === SQL_RESULT_LIMIT));
export type SqlEvidence = z.infer<typeof evidenceSchema>;

export function restoreSqlEvidence(value: unknown): SqlEvidence[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  return value.slice(0, SQL_EVIDENCE_LIMIT).flatMap(candidate => {
    const parsed = evidenceSchema.safeParse(candidate);
    if (!parsed.success || ids.has(parsed.data.id)) return [];
    try { readOnlySql(parsed.data.query); } catch { return []; }
    ids.add(parsed.data.id);
    return [parsed.data];
  });
}

export const sqlResultDigest = (result: SqlResult) =>
  sha256(new TextEncoder().encode(JSON.stringify([result.columns, result.rows, result.truncated, result.clippedCells])));

export async function captureSqlEvidence(input: {
  title: string; datasetMarker: string; version: string; query: string; filters: FilterClause[];
  inputRows: number; trace: SqlTrace | null; result: SqlResult;
}): Promise<SqlEvidence> {
  const { result, ...rest } = input;
  readOnlySql(rest.query);
  let previewClippedCells = false;
  const clip = (value: string) => {
    if (value.length <= PREVIEW_CELL_LENGTH) return value;
    previewClippedCells = true;
    return value.slice(0, PREVIEW_CELL_LENGTH) + "…";
  };
  const columns = result.columns.slice(0, PREVIEW_COLUMNS).map(clip);
  const rows = result.rows.slice(0, PREVIEW_ROWS).map(row =>
    row.slice(0, PREVIEW_COLUMNS).map(value => typeof value === "string" ? clip(value) : value));
  return evidenceSchema.parse({
    ...rest, id: crypto.randomUUID(), included: true, capturedAt: new Date().toISOString(), digest: await sqlResultDigest(result),
    resultRows: result.rows.length, resultColumns: result.columns.length, truncated: result.truncated,
    clippedCells: result.clippedCells, previewClippedCells, columns, rows,
  });
}

export function sqlEvidenceIsCurrent(item: SqlEvidence, marker: string, profile: Profile) {
  if (item.datasetMarker !== marker) return false;
  try { validateFilters(item.filters, profile.fields); } catch { return false; }
  if (!item.trace) return true;
  const fields = sqlFields(profile);
  const known = ({ field, column, type }: SqlTrace["field"]) =>
    fields.some(candidate => candidate.field === field && candidate.column === column && candidate.type === type);
  return known(item.trace.field) && (!item.trace.metric || (item.trace.metric.type === "number" && known(item.trace.metric)));
}

const operatorNames: Record<FilterClause["operator"], string> = {
  eq: "等于", contains: "包含", gte: "不小于", lte: "不大于", missing: "为空", bucket: "时间分组", group: "分组",
};
export function sqlEvidenceScope(item: SqlEvidence) {
  const filters = item.filters.map(({ field, operator, value }) => [field, operatorNames[operator], value].filter(Boolean).join(" "));
  return `输入范围 ${item.inputRows.toLocaleString("zh-CN")} 条 · ${filters.join(" 且 ") || "全部记录"}`;
}
export function sqlEvidenceWindow(item: SqlEvidence) {
  const returned = item.truncated ? `查询至少返回 ${SQL_RESULT_LIMIT + 1} 行` : `查询返回 ${item.resultRows} 行`;
  const limits = item.rows.length < item.resultRows || item.columns.length < item.resultColumns ? ` · 报告保留前 ${item.rows.length} 行、${item.columns.length} 列` : "";
  const clipped = item.clippedCells || item.previewClippedCells ? " · 超长值已缩短" : "";
  return returned + limits + clipped;
}

const md = (value: unknown) => String(value ?? "NULL").replace(/[\r\n]/gu, " ")
  .replace(/[&<>|\x60\\\[\]#*_]/gu, c => `&#${c.charCodeAt(0)};`);
export function sqlEvidenceMarkdown(items: SqlEvidence[]) {
  return items.map(item => [
    `## ${md(item.title)}`, "", "SQL 查询记录 · DuckDB " + md(item.version), "",
    md(sqlEvidenceScope(item)), "", md(sqlEvidenceWindow(item)), "",
    `数据标记 ${md(item.datasetMarker)} · 保存时间 ${md(item.capturedAt)}（UTC）`, "",
    "执行语句", "", ...item.query.split(/\r\n?|\n/u).map(line => "    " + line), "",
    `| ${item.columns.map(md).join(" | ")} |`,
    `| ${item.columns.map(() => "---").join(" | ")} |`,
    ...item.rows.map(row => `| ${row.map(md).join(" | ")} |`), "",
    `查询结果窗口 SHA-256 ${item.digest}`, "",
  ].join("\n")).join("\n");
}

export function sqlEvidenceHtml(items: SqlEvidence[], e: (value: unknown) => string) {
  return items.map(item => {
    const table = item.rows.length ? `<div class="sql-export-table" style="overflow-x:auto"><table><thead><tr>${item.columns.map(column => `<th>${e(column)}</th>`).join("")}</tr></thead>
      <tbody>${item.rows.map(row => `<tr>${row.map(value => `<td>${e(value ?? "NULL")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : "";
    return `<section class="sql-export"><p class="eyebrow">SQL 查询记录 · DuckDB ${e(item.version)}</p><h2>${e(item.title)}</h2>
      <p class="scope">${e(sqlEvidenceScope(item))}<br>${e(sqlEvidenceWindow(item))}<br>数据标记 ${e(item.datasetMarker)} · 保存时间 ${e(item.capturedAt)}（UTC）</p>
      <details open><summary>查看执行 SQL</summary><pre>${e(item.query)}</pre></details>${table}
      <p class="hint">查询结果窗口 SHA-256 <code>${e(item.digest)}</code></p></section>`;
  }).join("");
}
