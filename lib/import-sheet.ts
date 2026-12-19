import type { Dataset, FieldType } from "./data-engine";
import { exceedsNumericPrecision, hasLeadingZero, numeric, LIMITS, FILE_SIZE_LABEL, validateImportFileSize } from "./data-engine";
export type ImportCell = string | number | boolean | Date | null;
export type Sheet = { sheet: string; data: ImportCell[][] };
export const IMPORT_HEADER_CHOICES = 20;
export const IMPORT_PREVIEW_ROWS = 5;
export const IMPORT_BATCH_LIMIT = 8;
export type SheetPreview = { sheet: string; rowCount: number; data: ImportCell[][] };
export function previewImportSheets(sheets: Sheet[]): SheetPreview[] {
  return sheets.map(({ sheet, data }) => ({
    sheet,
    rowCount: data.length,
    data: data.slice(0, IMPORT_HEADER_CHOICES + IMPORT_PREVIEW_ROWS).map(row => row.map(cell => {
      if (typeof cell !== "string" || cell.length <= 120) return cell;
      const value = cell.trim();
      return value.length <= 120 ? value : `${value.slice(0, 119)}…`;
    })),
  }));
}
export type ImportOptions = {
  header: number;
  types: Record<string, FieldType | "auto">;
  trackWorksheetRows?: boolean;
  keepInvalid?: boolean;
};

export function validateImportFiles(files: { name: string; size: number }[]) {
  if (!files.length || files.length > IMPORT_BATCH_LIMIT) throw new Error(`请选择 1–${IMPORT_BATCH_LIMIT} 个文件。`);
  let bytes = 0;
  for (const file of files) {
    validateImportFileSize(file.size);
    if (!/\.(csv|tsv|xlsx)$/iu.test(file.name)) throw new Error(`「${file.name}」格式不支持。请选择 CSV、TSV 或 XLSX。`);
    bytes += file.size;
  }
  if (bytes > LIMITS.bytes) throw new Error(`所选文件合计超过 ${FILE_SIZE_LABEL}，请分批导入。`);
}
function cellValue(value: ImportCell): string | number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date)
    return Number.isFinite(value.getTime())
      ? value.toISOString().slice(0, 10)
      : null;
  if (typeof value === "boolean") return String(value);
  return typeof value === "number" && !Number.isFinite(value) ? null : value;
}
export function parseWorkbookNumber(value: string): string | number {
  return hasLeadingZero(value) ? value : numeric(value) ?? value;
}
export function importSheet(
  sheet: Sheet,
  name: string,
  options: ImportOptions,
): Dataset {
  if (
    !Number.isInteger(options.header) ||
    options.header < 0 ||
    options.header >= sheet.data.length
  )
    throw new Error("请选择有效的表头行。");
  const raw = sheet.data[options.header];
  let width = raw.length;
  while (width && String(raw[width - 1] ?? "").trim() === "") width--;
  if (!width || width > LIMITS.columns)
    throw new Error("表头为空或字段数超过80列。");
  const columns = raw
    .slice(0, width)
    .map((v) => String(cellValue(v) ?? "").trim());
  if (
    columns.some(
      (c) =>
        !c ||
        c.length > 100 ||
        ["__proto__", "prototype", "constructor"].includes(c),
    ) ||
    new Set(columns).size !== columns.length
  )
    throw new Error(
      "表头需非空且唯一，不超过100字；请处理合并单元格和重复列名。",
    );
  const rows: Dataset["rows"] = [];
  const rowNumbers: number[] = [];
  for (const [index, line] of sheet.data.slice(options.header + 1).entries()) {
    if (line.every((v) => v === null || v === undefined || v === "")) continue;
    if (
      line.slice(width).some((v) => v !== null && v !== undefined && v !== "")
    )
      throw new Error(
        "第" +
          (index + options.header + 2) +
          "行存在无表头数据，请修正表头位置。",
      );
    const row: Dataset["rows"][number] = {};
    columns.forEach((c, i) => {
      let v = cellValue(line[i] ?? null),
        type = options.types[c];
      if (v !== null && v !== "") {
        if (type === "number") {
          const percent =
            typeof v === "string" && /^[-+]?\d+(\.\d+)?%$/.test(v.trim());
          const raw = percent ? String(v).trim().slice(0, -1) + "e-2" : v;
          const n = numeric(raw);
          if (n === null && !options.keepInvalid) {
            const label = `第${index + options.header + 2}行“${c}”`;
            if (exceedsNumericPrecision(raw)) throw new Error(`${label}超出安全数值精度，请选择文本保留原值。`);
            throw new Error(`${label}无法转为数值，请选择文本或修正数据。`);
          }
          if (n !== null) v = n;
        }
        if (type === "date") {
          const s = String(v).replace(/\//g, "-");
          const d = new Date(s);
          const valid = /^\d{4}-\d{1,2}-\d{1,2}$/.test(s) &&
            Number.isFinite(d.getTime()) &&
            d.toISOString().slice(0, 10) ===
              s
                .split("-")
                .map((part, index) => (index ? part.padStart(2, "0") : part))
                .join("-");
          if (!valid && !options.keepInvalid)
            throw new Error(
              "第" +
                (index + options.header + 2) +
                "行“" +
                c +
                "”无法转为日期。",
            );
          if (valid) v = d.toISOString().slice(0, 10);
        }
        if (type === "text") v = String(v);
      }
      row[c] = v;
    });
    rows.push(row);
    if (options.trackWorksheetRows) rowNumbers.push(options.header + index + 2);
    if (rows.length > LIMITS.rows)
      throw new Error("最多支持20,000行，请拆分文件。");
  }
  if (!rows.length) throw new Error("表头之后没有数据。");
  const dataset: Dataset = {
    id: crypto.randomUUID(),
    name,
    columns,
    rows,
    types: Object.fromEntries(
      Object.entries(options.types).filter(([, v]) => v !== "auto"),
    ) as Record<string, FieldType>,
    source: "upload",
    createdAt: new Date().toISOString(),
    ...(options.trackWorksheetRows ? { worksheet: { name: sheet.sheet, headerRow: options.header + 1, rowNumbers } } : {}),
  };
  if (new TextEncoder().encode(JSON.stringify(rows)).length > 30 * 1024 * 1024)
    throw new Error("展开后的数据过大，请拆分工作表。");
  return dataset;
}

export function appendImportSheets(sources: { file: string; sheet: Sheet; header: number }[], types: ImportOptions["types"], keepInvalid = false): Dataset {
  if (sources.length < 2 || sources.length > IMPORT_BATCH_LIMIT) throw new Error("请选择有效的一批文件进行合并。");
  const rows: Dataset["rows"] = [];
  let columns: string[] = [];
  const names = new Map<string, number>();
  for (const { file } of sources) names.set(file, (names.get(file) ?? 0) + 1);
  const origin: Dataset["batchSourceColumns"] = ["来源文件", "来源位置"];
  for (const [index, { file, sheet, header }] of sources.entries()) {
    const excel = /\.xlsx$/iu.test(file);
    try {
      const part = importSheet(sheet, file, { header, types, trackWorksheetRows: excel, keepInvalid });
      if (!index) {
        columns = part.columns;
        if (columns.length + origin.length > LIMITS.columns) throw new Error("合并需添加两列来源信息，原表最多支持 78 列。");
        origin.forEach((label, i) => {
          let name = label;
          let suffix = 2;
          while (columns.includes(name)) name = `${label} ${suffix++}`;
          origin[i] = name;
        });
      } else {
        const missing = columns.filter(name => !part.columns.includes(name));
        const extra = part.columns.filter(name => !columns.includes(name));
        if (missing.length || extra.length) {
          const differences = [missing.length ? `缺少 ${missing.join("、")}` : "", extra.length ? `多出 ${extra.join("、")}` : ""].filter(Boolean);
          throw new Error(`表头与首份文件不一致。${differences.join("；")}。请检查工作表和表头位置。`);
        }
      }
      if (rows.length + part.rows.length > LIMITS.rows) throw new Error("合并结果超过 20,000 行，请分批导入。");
      const fileLabel = (names.get(file) ?? 0) > 1 ? `${file}（文件 ${index + 1}）` : file;
      part.rows.forEach((row, rowIndex) => {
        const record = Object.fromEntries(columns.map(name => [name, row[name]]));
        record[origin[0]] = fileLabel;
        record[origin[1]] = part.worksheet ? `${part.worksheet.name} · 第 ${part.worksheet.rowNumbers[rowIndex]} 行` : `第 ${rowIndex + 1} 条记录`;
        rows.push(record);
      });
    } catch (error) {
      throw new Error(`「${file}」${error instanceof Error ? error.message : "无法读取工作表。"}`);
    }
  }
  if (new TextEncoder().encode(JSON.stringify(rows)).length > 30 * 1024 * 1024) throw new Error("合并后的数据过大，请分批导入。");
  const declarations: Dataset["types"] = { [origin[0]]: "text", [origin[1]]: "text" };
  for (const column of columns) {
    const type = types[column];
    if (type && type !== "auto") declarations[column] = type;
  }
  const firstName = sources[0].file.replace(/\.[^.]+$/u, "").slice(0, 160);
  return { id: crypto.randomUUID(), name: `合并 · ${firstName} 等 ${sources.length} 份`, source: "upload", createdAt: new Date().toISOString(),
    columns: [...columns, ...origin], rows, types: declarations, batchSourceColumns: origin };
}

/** Reject oversized ZIP expansion before reading workbook XML. */
export function checkWorkbookArchive(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  let end = -1;
  for (
    let offset = view.byteLength - 22;
    offset >= Math.max(0, view.byteLength - 65557);
    offset--
  ) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      end = offset;
      break;
    }
  }
  if (end < 0) throw new Error("不是有效的XLSX工作簿。");
  const entries = view.getUint16(end + 10, true),
    offset = view.getUint32(end + 16, true);
  if (entries > 1500 || entries === 65535)
    throw new Error("工作簿文件过多，请精简后重试。");
  let cursor = offset,
    total = 0;
  for (let n = 0; n < entries; n++) {
    if (
      cursor + 46 > view.byteLength ||
      view.getUint32(cursor, true) !== 0x02014b50
    )
      throw new Error("工作簿目录损坏。");
    const bytes = view.getUint32(cursor + 24, true);
    total += bytes;
    if (bytes === 0xffffffff || total > 64 * 1024 * 1024)
      throw new Error("工作簿展开内容超过64 MB，请拆分文件。");
    cursor +=
      46 +
      view.getUint16(cursor + 28, true) +
      view.getUint16(cursor + 30, true) +
      view.getUint16(cursor + 32, true);
  }
}
