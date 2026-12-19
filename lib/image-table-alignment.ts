import { IMAGE_TABLE_COLUMNS, IMAGE_TABLE_ROWS, LOCAL_OCR_CELL_LIMIT } from "./image-table";
import type { ImageGridCell } from "./image-table-grid";

type WordBox = { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } };
type Run = { left: number; right: number; text: string };

const centerY = ({ bbox }: WordBox) => (bbox.y0 + bbox.y1) / 2;

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function splitRuns(words: WordBox[], gap: number): Run[] {
  const runs: Run[] = [];
  for (const { text, bbox } of [...words].sort((a, b) => a.bbox.x0 - b.bbox.x0)) {
    const current = runs.at(-1);
    if (current && bbox.x0 - current.right < gap) {
      current.right = Math.max(current.right, bbox.x1);
      current.text += ` ${text}`;
    } else runs.push({ left: bbox.x0, right: bbox.x1, text });
  }
  return runs;
}

/** Infer cell boundaries from shared whitespace between aligned text runs. */
export function readAlignedTable(image: { width: number; height: number }, words: WordBox[]): ImageGridCell[][] | "too_large" | null {
  const tokens = words.filter(({ text, confidence, bbox }) =>
    Number.isFinite(confidence) && confidence >= 12 && /[\p{L}\p{N}]/u.test(text) &&
    bbox.x0 >= 0 && bbox.y0 >= 0 && bbox.x1 <= image.width && bbox.y1 <= image.height &&
    bbox.x1 > bbox.x0 && bbox.y1 > bbox.y0);
  if (tokens.length < 6 || tokens.length > 1600) return null;
  const height = median(tokens.map(({ bbox }) => bbox.y1 - bbox.y0));
  const bands: { center: number; words: WordBox[] }[] = [];
  for (const token of [...tokens].sort((a, b) => centerY(a) - centerY(b))) {
    const center = centerY(token);
    const band = bands.at(-1);
    if (band && center - band.center <= Math.max(4, height * 0.52)) {
      band.center = (band.center * band.words.length + center) / (band.words.length + 1);
      band.words.push(token);
    } else bands.push({ center, words: [token] });
  }
  if (bands.length < 3) return null;
  const rows = bands.map(({ center, words }) => ({
    center,
    top: Math.min(...words.map(word => word.bbox.y0)),
    bottom: Math.max(...words.map(word => word.bbox.y1)),
    runs: splitRuns(words, Math.max(14, height * 0.84)),
  }));
  const columns = rows[0].runs.length;
  const complete = rows.filter(row => row.runs.length === columns);
  if (columns < 2 || complete.length < 3 || complete.length < rows.length * 0.55 ||
    rows.some(row => row.runs.length > columns || row.bottom - row.top > height * 2.1)) return null;
  if (rows[0].runs.filter(run => /\p{L}/u.test(run.text)).length < Math.ceil(columns / 2)) return null;
  if (columns === 2 && !rows.slice(1).some(row => row.runs.some(run => /\d/u.test(run.text)))) return null;
  const spacing = median(rows.slice(1).map((row, i) => row.center - rows[i].center));
  const x = [Math.max(0, Math.min(...tokens.map(word => word.bbox.x0)) - 10)];
  for (let c = 1; c < columns; c++) {
    const near = Math.max(...complete.map(row => row.runs[c - 1].right));
    const far = Math.min(...complete.map(row => row.runs[c].left));
    if (far - near < Math.max(12, height * 0.45)) return null;
    x.push(Math.floor((near + far) / 2));
  }
  x.push(Math.min(image.width, Math.max(...tokens.map(word => word.bbox.x1)) + 10));
  // A shorter row can have blanks, but still needs to fit the same column boundaries.
  for (const row of rows) {
    const slots = row.runs.map(run => x.findIndex((edge, i) => run.left >= edge + 5 && run.right <= x[i + 1] - 5));
    if (slots.includes(-1) || new Set(slots).size !== slots.length) return null;
  }
  const y = [Math.max(0, rows[0].top - 10)];
  for (let r = 1; r < rows.length; r++) {
    const above = rows[r - 1], below = rows[r];
    if (below.top - above.bottom < 10 || below.center - above.center > spacing * 1.85) return null;
    y.push(Math.floor((above.bottom + below.top) / 2));
  }
  y.push(Math.min(image.height, rows.at(-1)!.bottom + 10));
  if (rows[0].top < y[0] + 5 || rows.at(-1)!.bottom > y.at(-1)! - 5) return null;
  if (columns > IMAGE_TABLE_COLUMNS || rows.length - 1 > IMAGE_TABLE_ROWS || columns * rows.length > LOCAL_OCR_CELL_LIMIT) return "too_large";
  return rows.map((_, row) => x.slice(0, -1).map((left, column) => ({ left, right: x[column + 1], top: y[row], bottom: y[row + 1] })));
}
