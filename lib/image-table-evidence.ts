import type { Cell, FieldType } from "./data-engine";
import type { ImportOptions, Sheet } from "./import-sheet";
import type { ImageTable } from "./image-table";

export type ImageCellRegion = { x: number; y: number; width: number; height: number };
export type ConfirmedImage = {
  file: File;
  sample: boolean;
  cells: ImageCellRegion[][];
};

export function imageSheetPayload(table: ImageTable, fileName: string, mode: "local" | "cloud", types: (FieldType | "")[]) {
  const sheet: Sheet = { sheet: "已核对转录", data: [table.headers, ...table.rows] };
  const options: ImportOptions = {
    header: 0,
    types: Object.fromEntries(table.headers.flatMap((header, index) => types[index] ? [[header.trim(), types[index]]] : [])),
  };
  const name = `${fileName.replace(/\.[^.]+$/, "")} · ${mode === "local" ? "本机 OCR" : "模型转录"}`;
  return { sheet, name, options };
}

export function mapImageEvidence(rows: Cell[][], regions: ImageCellRegion[][]): ImageCellRegion[][] {
  // importSheet removes entirely blank rows; region indices include the header.
  return rows.flatMap((row, index) => row.some(value => value !== null && value !== "") ? [regions[index + 1] ?? []] : []);
}
