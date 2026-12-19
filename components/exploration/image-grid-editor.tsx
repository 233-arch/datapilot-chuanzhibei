"use client";

import { useState, type PointerEvent, type ReactNode } from "react";
import { IMAGE_TABLE_COLUMNS, IMAGE_TABLE_ROWS, LOCAL_OCR_CELL_LIMIT } from "@/lib/image-table";
import { equalDividers, imageOcrRasterSize, MANUAL_GRID_MIN_CELL, type ManualImageGrid } from "@/lib/image-table-manual";

type Axis = keyof ManualImageGrid;
const boundaryLabel = (axis: Axis, index: number, last: number) => axis === "x" ?
  index === 0 ? "左边界" : index === last ? "右边界" : `第 ${index} 列右侧` :
  index === 0 ? "上边界" : index === last ? "下边界" : index === 1 ? "表头下沿" : `第 ${index - 1} 行下沿`;
const percent = (value: number) => `${value * 100}%`;

export function ImageGridEditor({ grid, source, disabled, onChange, children }: {
  grid: ManualImageGrid;
  source: { width: number; height: number };
  disabled: boolean;
  onChange: (grid: ManualImageGrid) => void;
  children: ReactNode;
}) {
  const [line, setLine] = useState<{ axis: Axis; index: number }>({ axis: "y", index: 0 });
  const { width, height } = imageOcrRasterSize(source.width, source.height);
  const columns = grid.x.length - 1, rows = grid.y.length - 1;
  const xStart = grid.x[0], xEnd = grid.x[columns];
  const yStart = grid.y[0], yEnd = grid.y[rows];
  const dimension = { x: width, y: height };
  const gap = (axis: Axis) => MANUAL_GRID_MIN_CELL[axis] / dimension[axis];
  const marks = grid[line.axis];
  const active = Math.min(line.index, marks.length - 1);
  const last = marks.length - 1;
  const span = marks[last] - marks[0];
  const minimumSpan = span * gap(line.axis) / Math.min(...marks.slice(1).map((mark, i) => mark - marks[i]));
  const before = active === 0 ? 0 : active === last ? marks[0] + minimumSpan : marks[active - 1] + gap(line.axis);
  const after = active === last ? 1 : active === 0 ? marks[last] - minimumSpan : marks[active + 1] - gap(line.axis);
  const maxColumns = Math.min(IMAGE_TABLE_COLUMNS, Math.floor(LOCAL_OCR_CELL_LIMIT / rows), Math.floor((xEnd - xStart) / gap("x") + 1e-7));
  const maxRows = Math.min(IMAGE_TABLE_ROWS, Math.floor(LOCAL_OCR_CELL_LIMIT / columns) - 1, Math.floor((yEnd - yStart) / gap("y") + 1e-7) - 1);

  function move(value: number) {
    if (disabled || !Number.isFinite(value)) return;
    const position = Math.max(before, Math.min(after, value));
    const outer = active === 0 || active === last;
    const start = active === 0 ? position : marks[0];
    const end = active === last ? position : marks[last];
    const updated = outer ? marks.map(mark => start + (mark - marks[0]) / span * (end - start)) :
      marks.map((mark, i) => i === active ? position : mark);
    onChange({ ...grid, [line.axis]: updated });
  }
  function movePointer(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    move(line.axis === "x" ? (event.clientX - rect.left) / rect.width : (event.clientY - rect.top) / rect.height);
  }
  function resize(axis: Axis, cells: number) {
    const marks = grid[axis];
    onChange({ ...grid, [axis]: equalDividers(marks[0], marks.at(-1)!, cells) });
    if (line.axis === axis) setLine({ axis, index: Math.min(active, cells) });
  }

  return <>
    <div className="image-grid-target" style={{ maxWidth: `min(100%, ${440 * source.width / source.height}px)` }}
      onPointerDown={event => {
        if (disabled || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        movePointer(event);
      }} onPointerMove={event => { if (!disabled && event.currentTarget.hasPointerCapture(event.pointerId)) movePointer(event); }}>
      {children}
      <div className="image-grid-overlay" aria-hidden="true">
        <div className="image-grid-area" style={{ left: percent(xStart), width: percent(xEnd - xStart), top: percent(yStart), height: percent(yEnd - yStart) }} />
        {grid.x.map((mark, index) => <span key={`x${index}`} className={`image-grid-line vertical${line.axis === "x" && active === index ? " active" : ""}`}
          style={{ left: percent(mark), top: percent(yStart), height: percent(yEnd - yStart) }} />)}
        {grid.y.map((mark, index) => <span key={`y${index}`} className={`image-grid-line horizontal${line.axis === "y" && active === index ? " active" : ""}`}
          style={{ top: percent(mark), left: percent(xStart), width: percent(xEnd - xStart) }} />)}
      </div>
    </div>
    <fieldset className="image-grid-controls" disabled={disabled}>
      <legend>调整表格行列</legend>
      <label>数据行数<select value={rows - 1} onChange={event => resize("y", Number(event.target.value) + 1)}>
        {Array.from({ length: Math.max(rows - 1, maxRows) }, (_, index) => <option key={index}>{index + 1}</option>)}
      </select></label>
      <label>列数<select value={columns} onChange={event => resize("x", Number(event.target.value))}>
        {Array.from({ length: Math.max(columns, maxColumns) }, (_, index) => <option key={index}>{index + 1}</option>)}
      </select></label>
      <label>要移动的格线<select value={`${line.axis}:${active}`} onChange={event => {
        const [axis, index] = event.target.value.split(":");
        setLine({ axis: axis as Axis, index: Number(index) });
      }}>
        {(["y", "x"] as const).map(axis => <optgroup key={axis} label={axis === "x" ? "列方向" : "行方向"}>
          {grid[axis].map((_, index) => <option key={index} value={`${axis}:${index}`}>{boundaryLabel(axis, index, grid[axis].length - 1)}</option>)}
        </optgroup>)}
      </select></label>
      <label>格线位置（%）
        <input key={`${line.axis}:${active}:${marks[active]}`} type="number" step="0.1" min="0" max="100"
          defaultValue={Number((marks[active] * 100).toFixed(2))}
          onBlur={event => {
            const value = event.currentTarget.valueAsNumber;
            if (Number.isFinite(value)) move(value / 100);
            event.currentTarget.value = Number((marks[active] * 100).toFixed(2)).toString();
          }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />
      </label>
      <p className="image-import-hint">先框住一张表，再调整内部格线。选择格线后可在图上点击、拖动，或输入百分比。第一行为表头。</p>
    </fieldset>
  </>;
}
