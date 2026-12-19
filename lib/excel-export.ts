import { dateBucket, isDate, numeric, type Cell, type Dataset, type FieldType } from "./data-engine";
import type { Cell as ExcelCell, Row } from "write-excel-file/browser";

/** Excel retains only 15 significant decimal digits. Keep identifiers and higher-precision literals as text. */
export function excelCell(value: Cell, type?: FieldType): ExcelCell {
  if (value === null || value === "") return null;
  const raw = String(value);
  if (raw.length > 32767) throw new Error("存在超过 Excel 单元格 32,767 字符限制的内容，请使用 CSV 导出。");
  if (type === "date" && isDate(value) && /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(raw)) {
    const day = dateBucket(raw, "day");
    if (day >= "1900-03-01") return { type: Date, value: new Date(day + "T00:00:00Z"), format: "yyyy-mm-dd" };
  }
  if (type === "number" || (type === undefined && typeof value === "number")) {
    const number = numeric(value);
    const digits = raw.replace(/^[+-]/, "").split(/[eE]/)[0].replace(/[^\d]/g, "").replace(/^0+/, "").replace(/0+$/, "");
    const leadingZero = /^[-+]?0\d/.test(raw.trim());
    if (number !== null && digits.length <= 15 && !leadingZero) return { type: Number, value: number };
  }
  // An explicit string type also prevents user-controlled text from becoming a formula.
  return { type: String, value: raw };
}

export function excelRows(columns: string[], rows: Cell[][], types?: Record<string, FieldType>): Row[] {
  return [
    columns.map(column => ({ type: String, value: column, fontWeight: "bold", color: "#FFFFFF", backgroundColor: "#176B57" })),
    ...rows.map(row => columns.map((column, index) => excelCell(row[index] ?? null, types?.[column]))),
  ];
}

export function datasetExcelRows(dataset: Dataset, types: Record<string, FieldType> = dataset.types ?? {}): Row[] {
  return excelRows(dataset.columns, dataset.rows.map(row => dataset.columns.map(column => row[column] ?? null)), types);
}

export async function workbookBlob(sheets: { sheet: string; data: Row[] }[]) {
  const { default: write } = await import("write-excel-file/browser");
  return write(sheets).toBlob();
}
