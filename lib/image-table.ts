import { z } from "zod";

export const IMAGE_BYTES_LIMIT = 3 * 1024 * 1024;
export const IMAGE_BODY_LIMIT = Math.ceil(IMAGE_BYTES_LIMIT / 3) * 4 + 128;
export const IMAGE_TABLE_ROWS = 24;
export const IMAGE_TABLE_COLUMNS = 12;
export const LOCAL_OCR_CELL_LIMIT = 96;
export const IMAGE_ACCEPT = "image/png,image/jpeg,image/webp";

export const imageTableSchema = z.object({
  status: z.enum(["table", "no_table", "too_large"]),
  headers: z.array(z.string().max(100)).max(IMAGE_TABLE_COLUMNS),
  rows: z.array(z.array(z.string().max(160).nullable()).max(IMAGE_TABLE_COLUMNS)).max(IMAGE_TABLE_ROWS),
  uncertain: z.array(z.object({ row: z.number().int().min(0).max(IMAGE_TABLE_ROWS), column: z.number().int().min(1).max(IMAGE_TABLE_COLUMNS) })).max((IMAGE_TABLE_ROWS + 1) * IMAGE_TABLE_COLUMNS),
}).superRefine((table, ctx) => {
  const invalid = (message: string) => ctx.addIssue({ code: "custom", message });
  if (table.status !== "table") {
    if (table.headers.length || table.rows.length || table.uncertain.length) invalid("失败状态不能包含表格。");
    return;
  }
  if (!table.headers.length || !table.rows.length || table.rows.some(row => row.length !== table.headers.length)) {
    invalid("识别出的表格列数不一致。");
  }
  const marks = new Set<string>();
  for (const { row, column } of table.uncertain) {
    const key = `${row}:${column}`;
    if (row > table.rows.length || column > table.headers.length || marks.has(key)) invalid("待核对位置不在表格内或重复。");
    marks.add(key);
    const value = row === 0 ? table.headers[column - 1] : table.rows[row - 1]?.[column - 1];
    if (value != null && value !== "") invalid("待核对的单元格须留空。");
  }
});

export type ImageTable = z.infer<typeof imageTableSchema>;

export function validateImageDataUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > IMAGE_BODY_LIMIT) throw new Error("图片超过 3 MB 或格式无效。");
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[0].length !== value.length || match[2].length < 16 || match[2].length % 4) {
    throw new Error("请选择有效的 PNG、JPEG 或 WebP 本机图片。");
  }
  const [, kind, encoded] = match;
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  if (encoded.length * 3 / 4 - padding > IMAGE_BYTES_LIMIT) throw new Error("图片超过 3 MB。");
  const signature = atob(encoded.slice(0, 16));
  const valid = kind === "png" ? signature.startsWith("\x89PNG\r\n\x1a\n")
    : kind === "jpeg" ? signature.startsWith("\xff\xd8\xff")
      : signature.startsWith("RIFF") && signature.slice(8, 12) === "WEBP";
  if (!valid) throw new Error("图片内容与文件格式不符。");
  return value;
}
