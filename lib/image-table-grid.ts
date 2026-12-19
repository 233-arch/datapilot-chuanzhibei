import { IMAGE_TABLE_COLUMNS, IMAGE_TABLE_ROWS, LOCAL_OCR_CELL_LIMIT, imageTableSchema, type ImageTable } from "./image-table";

export type GrayImage = { width: number; height: number; pixels: Uint8Array };
export const LOCAL_OCR_LANGUAGES = "eng+chi_sim";
export const LOCAL_OCR_RETRY_LANGUAGE = "chi_sim";
type Rule = { axis: number; start: number; end: number };
export type ImageGridCell = { left: number; top: number; right: number; bottom: number };

function rules(gray: GrayImage, horizontal: boolean) {
  const { width, height, pixels } = gray;
  const length = horizontal ? width : height;
  const positions = horizontal ? height : width;
  const stride = horizontal ? width : 1;
  const step = horizontal ? 1 : width;
  const result: Rule[] = [];
  const probe = 4;
  const brokenGap = Math.max(5, Math.round(length * 0.012));
  const minimumLength = Math.max(32, length * 0.30);

  for (let axis = probe; axis < positions - probe; axis++) {
    let best: Rule | undefined;
    let start = 0, last = -1, count = 0;
    const base = axis * stride;
    function record() {
      const span = last - start + 1;
      if (span >= minimumLength && count >= span * 0.84 && (!best || span > best.end - best.start)) {
        best = { axis, start, end: last + 1 };
      }
    }
    for (let p = 0; p < length; p++) {
      const address = base + p * step;
      const ink = pixels[address];
      const before = pixels[address - probe * stride];
      const after = pixels[address + probe * stride];
      if (ink <= Math.min(before, after) - 8 || ink >= Math.max(before, after) + 8) {
        if (last < 0 || p - last > brokenGap) {
          if (last >= 0) record();
          start = p;
          count = 0;
        }
        last = p;
        count++;
      }
    }
    if (last >= 0) record();
    if (best) result.push(best);
  }
  return result;
}

function median(numbers: number[]) {
  const ordered = [...numbers].sort((a, b) => a - b);
  return ordered[Math.floor(ordered.length / 2)];
}

// Require a coherent band of strokes with similar endpoints. Reject a separate
// long rule rather than treating two tables or an underline as data rows.
function coherent(lines: Rule[], needed: number) {
  if (lines.length < needed) return [];
  const groups: Rule[][] = [];
  for (const line of lines) {
    const group = groups.at(-1);
    if (group && line.axis - group.at(-1)!.axis <= 4) group.push(line);
    else groups.push([line]);
  }
  const centers = groups.map(group => {
    const longest = group.reduce((best, item) => item.end - item.start > best.end - best.start ? item : best);
    return { ...longest, axis: group[Math.floor(group.length / 2)].axis };
  });
  const start = median(centers.map(line => line.start));
  const end = median(centers.map(line => line.end));
  const tolerance = Math.max(8, (end - start) * 0.055);
  const filtered = centers.filter(line => Math.abs(line.start - start) <= tolerance && Math.abs(line.end - end) <= tolerance);
  return filtered.length >= needed && filtered.length >= centers.length * 0.67 ? filtered : [];
}

function boundaries(values: number[]) {
  const result: number[] = [];
  for (const value of values.sort((a, b) => a - b)) {
    if (!result.length || value - result.at(-1)! > 6) result.push(value);
  }
  return result;
}

export function readImageGrid(image: GrayImage): ImageGridCell[][] | "too_large" | null {
  const horizontal = coherent(rules(image, true), 2);
  const vertical = coherent(rules(image, false), 1);
  if (!horizontal.length || !vertical.length) return null;

  const left = median(horizontal.map(rule => rule.start));
  const right = median(horizontal.map(rule => rule.end));
  const top = median(vertical.map(rule => rule.start));
  const bottom = median(vertical.map(rule => rule.end));
  if (horizontal.some(rule => rule.axis < top - 6 || rule.axis > bottom + 6)
    || vertical.some(rule => rule.axis < left - 6 || rule.axis > right + 6)) return null;
  const xs = boundaries([left, right, ...vertical.map(rule => rule.axis).filter(axis => axis >= left - 6 && axis <= right + 6)]);
  const ys = boundaries([top, bottom, ...horizontal.map(rule => rule.axis).filter(axis => axis >= top - 6 && axis <= bottom + 6)]);
  const columns = xs.length - 1;
  const rows = ys.length - 1;
  if (rows < 2 || columns < 2 || xs.some((x, i) => i > 0 && x - xs[i - 1] < 20) || ys.some((y, i) => i > 0 && y - ys[i - 1] < 16)) return null;
  if (columns > IMAGE_TABLE_COLUMNS || rows - 1 > IMAGE_TABLE_ROWS || columns * rows > LOCAL_OCR_CELL_LIMIT) return "too_large";
  return ys.slice(0, -1).map((y, row) => xs.slice(0, -1).map((x, column) => ({ left: x, top: y, right: xs[column + 1], bottom: ys[row + 1] })));
}

// Work with grayscale BMP so the browser and the reproducibility check send
// the exact same cropped image to the OCR runtime.
export function cellBitmap(image: GrayImage, cell: ImageGridCell): Uint8Array<ArrayBuffer> | null {
  const left = cell.left + 5, top = cell.top + 5;
  const right = cell.right - 5, bottom = cell.bottom - 5;
  const background: number[] = [];
  for (let y = top; y < bottom; y += 5) {
    for (let x = left; x < right; x += 5) background.push(image.pixels[y * image.width + x]);
  }
  if (!background.length) return null;
  const base = median(background);
  const direction = base >= 128 ? 1 : -1;
  const contrast = (x: number, y: number) => (base - image.pixels[y * image.width + x]) * direction;
  let x0 = right, x1 = left, y0 = bottom, y1 = top, ink = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      if (contrast(x, y) < 22) continue;
      x0 = Math.min(x, x0); x1 = Math.max(x, x1);
      y0 = Math.min(y, y0); y1 = Math.max(y, y1);
      ink++;
    }
  }
  if (ink < 7) return null;
  const originalHeight = y1 - y0 + 1;
  const scale = Math.min(3, Math.max(1, Math.ceil(40 / originalHeight)));
  const padding = 12;
  const width = (x1 - x0 + 1) * scale + padding * 2;
  const height = originalHeight * scale + padding * 2;
  const stride = Math.ceil(width * 3 / 4) * 4;
  const buffer = new Uint8Array(54 + stride * height).fill(255);
  const header = new DataView(buffer.buffer);
  buffer.fill(0, 0, 54);
  buffer[0] = 0x42; buffer[1] = 0x4d;
  header.setUint32(2, buffer.length, true);
  header.setUint32(10, 54, true);
  header.setUint32(14, 40, true);
  header.setUint32(18, width, true);
  header.setUint32(22, height, true);
  header.setUint16(26, 1, true);
  header.setUint16(28, 24, true);
  for (let y = padding; y < height - padding; y++) {
    for (let x = padding; x < width - padding; x++) {
      const density = contrast(x0 + Math.floor((x - padding) / scale), y0 + Math.floor((y - padding) / scale));
      const tone = Math.max(0, Math.min(255, 255 - Math.round((density - 8) * 2.8)));
      const offset = 54 + (height - 1 - y) * stride + x * 3;
      buffer[offset] = buffer[offset + 1] = buffer[offset + 2] = tone;
    }
  }
  return buffer;
}

export async function recognizeCells(
  raster: GrayImage,
  grid: ImageGridCell[][],
  recognize: (bitmap: Uint8Array<ArrayBuffer>) => Promise<{ text: string; confidence: number }>,
  signal: AbortSignal,
  progress: (finished: number, total: number) => void,
  retry?: (bitmap: Uint8Array<ArrayBuffer>) => Promise<{ text: string; confidence: number }>,
): Promise<ImageTable> {
  const table: (string | null)[][] = [];
  const uncertain: ImageTable["uncertain"] = [];
  const total = grid.length * grid[0].length;
  const unresolved: { row: number; column: number }[] = [];
  let finished = 0;
  function accepted(ocr: { text: string; confidence: number }, row: number) {
    const text = ocr.text.trim().replace(/\s+/gu, " ").replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu, "");
    return text.length > 0 && text.length <= (row ? 160 : 100) && ocr.confidence >= 57 ? text : null;
  }
  for (const [row, cells] of grid.entries()) {
    const values: (string | null)[] = [];
    for (const [column, cell] of cells.entries()) {
      signal.throwIfAborted();
      const bitmap = cellBitmap(raster, cell);
      let value: string | null = null;
      if (bitmap) {
        value = accepted(await recognize(bitmap), row);
        if (value === null) unresolved.push({ row, column });
      } else if (row === 0) uncertain.push({ row, column: column + 1 });
      values.push(value);
      progress(++finished, total);
    }
    table.push(values);
  }
  for (const [index, { row, column }] of unresolved.entries()) {
    signal.throwIfAborted();
    // A short Chinese-only pass retries only cells
    // the mixed model could not read confidently.
    if (retry && index < 12) {
      const bitmap = cellBitmap(raster, grid[row][column]);
      if (bitmap) table[row][column] = accepted(await retry(bitmap), row);
    }
    if (table[row][column] === null) uncertain.push({ row, column: column + 1 });
  }
  signal.throwIfAborted();
  return imageTableSchema.parse({ status: "table", headers: table[0].map(value => value ?? ""), rows: table.slice(1), uncertain });
}
