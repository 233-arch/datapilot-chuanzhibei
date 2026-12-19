"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ScanLine } from "lucide-react";
import type { Dataset } from "@/lib/data-engine";
import type { ConfirmedImage } from "@/lib/image-table-evidence";
import { worksheetRowLabel } from "@/lib/reconcile";
import { PhotoCellEvidence } from "./photo-cell-evidence";

export function SourceRecord({ title, dataset, rows, image, choose, jump }: {
  title: string; dataset: Dataset; rows: number[]; image?: ConfirmedImage; jump?: { row: number };
  choose?: { row: number | null; disabled: boolean; select: (index: number) => void };
}) {
  const [cursor, setCursor] = useState(0);
  const [photoColumn, setPhotoColumn] = useState<number | null>(null);
  const [photoUrl, setPhotoUrl] = useState("");
  const [photo, setPhoto] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!jump) return;
    const position = rows.indexOf(jump.row);
    if (position >= 0) setCursor(position);
  }, [jump, rows]);
  useEffect(() => {
    if (!image) return;
    const url = URL.createObjectURL(image.file);
    setPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);
  const record = dataset.rows[rows[cursor]];
  const worksheetRow = record ? worksheetRowLabel(dataset, [rows[cursor]]) : "";
  const cells = image?.cells[rows[cursor]];
  const region = photoColumn === null ? undefined : cells?.[photoColumn];
  return <section className="reconcile-source" aria-label={`${title}记录`}>
    <h4>{title}</h4><p>{dataset.name}</p>
    {!record ? <p>没有匹配的原始记录。</p> : <>
      <div className="reconcile-source-nav"><strong>第 {rows[cursor] + 1} 条{image ? "校对记录" : "原始记录"}</strong>
        {rows.length > 1 && <div className="reconcile-actions" aria-label={`${title}记录翻页`}>
          <button className="icon-button" aria-label={`${title}上一条`} disabled={!cursor} onClick={() => { setCursor(cursor - 1); setPhotoColumn(null); }}><ChevronLeft size={17} /></button>
          <span>{cursor + 1} / {rows.length}</span>
          <button className="icon-button" aria-label={`${title}下一条`} disabled={cursor >= rows.length - 1} onClick={() => { setCursor(cursor + 1); setPhotoColumn(null); }}><ChevronRight size={17} /></button>
        </div>}
      </div>
      {worksheetRow && <p>工作表 {worksheetRow}</p>}
      {rows.length > 12 && <label className="reconcile-source-jump">本组记录位置
        <input key={cursor} aria-label={`${title}本组记录位置`} type="number" inputMode="numeric" min={1} max={rows.length} defaultValue={cursor + 1}
          onBlur={event => {
            const position = event.currentTarget.valueAsNumber;
            if (!Number.isInteger(position) || position < 1 || position > rows.length) {
              event.currentTarget.value = String(cursor + 1);
              return;
            }
            setCursor(position - 1); setPhotoColumn(null);
          }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />
      </label>}
      {choose && <button className="button subtle reconcile-source-choose" disabled={choose.disabled || choose.row === rows[cursor]}
        onClick={() => choose.select(rows[cursor])}>{choose.row === rows[cursor] ? `已选${title}第 ${rows[cursor] + 1} 条` : `选中${title}第 ${rows[cursor] + 1} 条`}</button>}
      {!!photoUrl && <details className="reconcile-photo"><summary>查看完整基准图片</summary>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={photoUrl} alt="本次对账使用的基准表截图" onLoad={event => setPhoto(event.currentTarget)} />
      </details>}
      <dl>{dataset.columns.map((column, index) => <div key={column}><dt>{column}</dt><dd>
        <span>{record[column] === null || record[column] === "" ? "（空白）" : String(record[column])}</span>
        {!!cells?.[index] && <button className="text-button" aria-label={`查看原图中的${column}`} aria-pressed={photoColumn === index}
          onClick={() => setPhotoColumn(photoColumn === index ? null : index)}><ScanLine size={15} />原图</button>}
      </dd>{photoColumn === index && region && photo && <dd className="reconcile-record-crop">
        <PhotoCellEvidence image={photo} region={region} label={`第 ${rows[cursor] + 1} 条记录 · ${column}`} />
      </dd>}</div>)}</dl>
    </>}
  </section>;
}
