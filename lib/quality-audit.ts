import { cleanDataset, dataColumns, exceedsNumericPrecision, isDate, numeric, profileDataset, type Cell, type Dataset, type FieldType, type Profile, type QualityChange } from "./data-engine";

export type IssueKind = "missing" | "invalid" | "duplicate";
export type QualityIssue = { row: number; field: string; kind: IssueKind; value: Cell; detail: string };
export type QualityQuery = { kind?: IssueKind; field?: string; row?: number };
export const issueLabels: Record<IssueKind, string> = { missing: "缺失值", invalid: "类型异常", duplicate: "重复记录" };
export const QUALITY_EXPORT_LIMIT = 50000;
export const QUALITY_CORRECTION_LIMIT = 100;
export const QUALITY_CELL_LIMIT = 1000;
export const QUALITY_PAGE_SIZE = 10;

function invalidCell(value: Cell, type?: FieldType) {
  return (type === "number" && numeric(value) === null) || (type === "date" && !isDate(value));
}

type QualityField = Pick<Profile["fields"][number], "name" | "type">;
export type QualityIndex = ReturnType<typeof indexQuality>;

export function indexQuality(dataset: Dataset, fields: readonly QualityField[]) {
  const counts: Record<IssueKind, number> = { missing: 0, invalid: 0, duplicate: 0 };
  const seen = new Map<string, number>();
  const comparedColumns = dataColumns(dataset);
  const checkedFields = fields.filter(field => comparedColumns.includes(field.name));
  const cells = new Uint8Array(dataset.rows.length * checkedFields.length);
  const originals = new Uint32Array(dataset.rows.length);
  const rowsWithIssues: number[] = [];
  dataset.rows.forEach((row, index) => {
    let hasIssue = false;
    checkedFields.forEach((field, column) => {
      const value = row[field.name] ?? null;
      const code = value === null || value === "" ? 1 : invalidCell(value, field.type) ? 2 : 0;
      if (!code) return;
      cells[index * checkedFields.length + column] = code;
      counts[code === 1 ? "missing" : "invalid"]++;
      hasIssue = true;
    });
    const key = JSON.stringify(comparedColumns.map(column => row[column]));
    const original = seen.get(key);
    if (original !== undefined) {
      originals[index] = original;
      counts.duplicate++;
      hasIssue = true;
    } else seen.set(key, index + 1);
    if (hasIssue) rowsWithIssues.push(index);
  });
  return { fields: checkedFields, cells, originals, rowsWithIssues, counts };
}

/** Count the full selection while resolving values only for the requested page. */
export function readQualityIndex(dataset: Dataset, index: QualityIndex, query: QualityQuery = {}, limit = 200, offset = 0) {
  const { fields, cells, originals, rowsWithIssues, counts } = index;
  const samples: QualityIssue[] = [];
  let total = 0, affectedRows = 0;
  const selectedColumn = query.field ? fields.findIndex(field => field.name === query.field) : -1;
  const firstColumn = query.field ? Math.max(0, selectedColumn) : 0;
  const lastColumn = query.kind === "duplicate" ? 0 : query.field ? selectedColumn + 1 : fields.length;
  const includeDuplicate = !query.field && (!query.kind || query.kind === "duplicate");
  const targetCode = query.kind === "missing" ? 1 : query.kind === "invalid" ? 2 : 0;

  function readRow(rowIndex: number) {
    const previousTotal = total;
    const row = rowIndex + 1;
    for (let column = firstColumn; column < lastColumn; column++) {
      const code = cells[rowIndex * fields.length + column];
      if (!code || (targetCode && code !== targetCode)) continue;
      if (total++ < offset || samples.length >= limit) continue;
      const field = fields[column];
      const value = dataset.rows[rowIndex][field.name] ?? null;
      let detail = "保留空值；请核对原始来源，不自动补零。";
      if (code === 2) {
        detail = field.type === "date" ? "不能解析为有效日期，请核对日期和字段类型。"
          : exceedsNumericPrecision(value) ? "原值超出安全数值精度，已保留原文并从数值聚合中排除。"
          : "不能解析为有限数值，数值聚合会排除此单元格。";
      }
      samples.push({
        row, field: field.name, kind: code === 1 ? "missing" : "invalid", value, detail,
      });
    }
    const original = originals[rowIndex];
    if (includeDuplicate && original) {
      const position = total++;
      if (position >= offset && samples.length < limit) {
        samples.push({ row, field: "", kind: "duplicate", value: null,
          detail: `与第 ${original} 条记录${dataset.batchSourceColumns ? "的业务字段" : ""}完全相同；确认业务含义后再去重。` });
      }
    }
    if (total > previousTotal) affectedRows++;
  }

  if (query.row === undefined) rowsWithIssues.forEach(readRow);
  else if (Number.isInteger(query.row) && query.row >= 1 && query.row <= dataset.rows.length) readRow(query.row - 1);
  return { samples, counts, total, affectedRows };
}

export function auditQuality(dataset: Dataset, profile: Profile, query: QualityQuery = {}, limit = 200) {
  return readQualityIndex(dataset, indexQuality(dataset, profile.fields), query, limit);
}

export function validateQualityValue(value: string, type?: FieldType) {
  const normalized = type === "text" ? value : value.trim();
  if (!normalized.trim()) throw new Error("请输入已确认的正确值。");
  if (normalized.length > QUALITY_CELL_LIMIT) throw new Error(`新值最多 ${QUALITY_CELL_LIMIT} 个字符。`);
  if (type === "number" && exceedsNumericPrecision(normalized)) throw new Error("新值超出安全数值精度，请核对原数据。");
  if (invalidCell(normalized, type)) {
    throw new Error(type === "date" ? "请输入有效日期，例如 2026-12-16。" : "请输入有效数值，例如 120.50。");
  }
  return normalized;
}

export function applyQualityCorrections(dataset: Dataset, profile: Profile, changes: QualityChange[]): Dataset {
  if (!changes.length || changes.length > QUALITY_CORRECTION_LIMIT) throw new Error(`请选择 1 至 ${QUALITY_CORRECTION_LIMIT} 项修正。`);
  const columns = new Set(dataColumns(dataset));
  const types = Object.fromEntries(profile.fields.map(field => [field.name, field.type]));
  const rows = [...dataset.rows];
  const seen = new Set<string>();
  const applied = changes.map(({ row, field, before, after }) => {
    const original = dataset.rows[row - 1];
    const key = JSON.stringify([row, field]);
    if (!Number.isInteger(row) || !original || !columns.has(field) || seen.has(key) || original[field] !== before)
      throw new Error("原记录已变化或修正项重复，请重新打开质量检查。");
    if (before !== null && before !== "" && !invalidCell(before, types[field])) throw new Error("只能修正缺失值或类型异常。");
    const value = validateQualityValue(after, types[field]);
    rows[row - 1] = { ...rows[row - 1], [field]: value };
    seen.add(key);
    return { row, field, before, after: value };
  });
  return {
    ...dataset, id: `quality-${crypto.randomUUID()}`, name: `${dataset.name.replace(/\.(csv|tsv|xlsx)$/iu, "")}_修正版.csv`,
    createdAt: new Date().toISOString(), types, rows,
    qualityRevision: { sourceName: dataset.name, changes: applied },
  };
}

export function validateQualityRevision(dataset: Dataset) {
  const revision = dataset.qualityRevision;
  if (revision === undefined) return;
  const columns = new Set(dataColumns(dataset));
  const seen = new Set<string>();
  if (!revision || typeof revision.sourceName !== "string" || !Array.isArray(revision.changes) ||
    !revision.changes.length || revision.changes.length > QUALITY_CORRECTION_LIMIT ||
    revision.changes.some(change => {
      if (!change || !Number.isInteger(change.row) || !columns.has(change.field) ||
        typeof change.after !== "string" || !change.after.trim() || change.after.length > QUALITY_CELL_LIMIT ||
        dataset.rows[change.row - 1]?.[change.field] !== change.after ||
        (change.before !== null && typeof change.before !== "string" && !Number.isFinite(change.before))) return true;
      const key = JSON.stringify([change.row, change.field]);
      if (seen.has(key)) return true;
      seen.add(key);
      return false;
    })) throw new Error("本机副本的修正清单不完整。");
}

export function exportQualityCorrections(dataset: Dataset): Dataset {
  const revision = dataset.qualityRevision;
  if (!revision) throw new Error("当前数据没有修正清单。");
  const sources = dataset.batchSourceColumns;
  return {
    ...dataset,
    name: `${dataset.name.replace(/\.[^.]+$/u, "")}_修改清单.csv`,
    columns: ["原数据集", "记录序号", "字段", "原值", "修正值", ...(sources ? ["来源文件", "来源位置"] : [])],
    rows: revision.changes.map(({ row, field, before, after }) => ({
      原数据集: revision.sourceName, 记录序号: row, 字段: field, 原值: before, 修正值: after,
      ...(sources ? { 来源文件: dataset.rows[row - 1][sources[0]], 来源位置: dataset.rows[row - 1][sources[1]] } : {}),
    })),
  };
}

/** Export the complete matching issue list, independent of UI evidence/page limits. */
export function qualityIssueExport(dataset: Dataset, profile: Profile, query: QualityQuery): Dataset {
  return exportQualityIndex(dataset, indexQuality(dataset, profile.fields), query);
}

export function exportQualityIndex(dataset: Dataset, index: QualityIndex, query: QualityQuery): Dataset {
  const audit = readQualityIndex(dataset, index, query, QUALITY_EXPORT_LIMIT);
  if (audit.total > QUALITY_EXPORT_LIMIT) throw new Error("问题超过 50,000 项，请选择问题类型和字段后分批导出。");
  const sources = dataset.batchSourceColumns ?? [];
  return { ...dataset, id: `${dataset.id}-quality`, name: `${dataset.name.replace(/\.[^.]+$/, "")}_问题清单.csv`, types: undefined, batchSourceColumns: undefined,
    columns: ["记录序号", "问题类型", "字段", "原始值", "核对建议", ...sources],
    rows: audit.samples.map(issue => ({ 记录序号: issue.row, 问题类型: issueLabels[issue.kind], 字段: issue.field || "整行", 原始值: issue.value, 核对建议: issue.detail,
      ...Object.fromEntries(sources.map(column => [column, dataset.rows[issue.row - 1][column]])) })) };
}

export function previewCleaning(dataset: Dataset, options: Parameters<typeof cleanDataset>[1]) {
  const next = cleanDataset(dataset, options);
  const before = profileDataset(dataset);
  const after = profileDataset(next);
  let trimmed = 0, filled = 0;
  const textFields = new Set(before.fields.filter(field => field.type === "text").map(field => field.name));
  const columns = dataColumns(dataset);
  for (const row of dataset.rows) for (const column of columns) {
    const original = row[column];
    const value = options.trim && typeof original === "string" ? original.trim() : original;
    if (value !== original) trimmed++;
    if (options.fillMissing && textFields.has(column) && (value === null || value === "")) filled++;
  }
  const removed = dataset.rows.length - next.rows.length;
  return { next, before, after, removed, trimmed, filled, changed: Boolean(removed || trimmed || filled) };
}
