import { IMAGE_TABLE_COLUMNS, IMAGE_TABLE_ROWS, LOCAL_OCR_CELL_LIMIT } from "./image-table";
import type { ImageGridCell } from "./image-table-grid";

export type ManualImageGrid = { x: number[]; y: number[] };
export const MANUAL_GRID_MIN_CELL = { x: 20, y: 16 };

export function imageOcrRasterSize(width: number, height: number) {
  const scale = Math.min(1, 2000 / width, 2000 / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function equalDividers(start: number, end: number, cells: number) {
  return Array.from({ length: cells + 1 }, (_, index) => start + (end - start) * index / cells);
}

export function manualImageCells(grid: ManualImageGrid, size: { width: number; height: number }): ImageGridCell[][] {
  const columns = grid.x.length - 1, rows = grid.y.length - 1;
  if (columns < 1 || rows < 2 || columns > IMAGE_TABLE_COLUMNS || rows - 1 > IMAGE_TABLE_ROWS || columns * rows > LOCAL_OCR_CELL_LIMIT)
    throw new Error(`手工划分最多支持 ${LOCAL_OCR_CELL_LIMIT} 格，包含表头。`);
  function convert(dividers: number[], pixels: number, minimum: number) {
    const points = dividers.map(value => Math.round(value * pixels));
    if (dividers.some(value => !Number.isFinite(value) || value < 0 || value > 1) ||
      points.some((point, index) => index > 0 && point - points[index - 1] < minimum))
      throw new Error("格线过近或超出图片。请拉开相邻格线，或减少行列。");
    return points;
  }
  const x = convert(grid.x, size.width, MANUAL_GRID_MIN_CELL.x);
  const y = convert(grid.y, size.height, MANUAL_GRID_MIN_CELL.y);
  return y.slice(0, -1).map((top, row) => x.slice(0, -1).map((left, column) => ({
    left, right: x[column + 1], top, bottom: y[row + 1],
  })));
}
