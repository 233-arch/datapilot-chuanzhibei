"use client";

import { useEffect, useRef } from "react";
import type { ImageCellRegion } from "@/lib/image-table-evidence";

export function PhotoCellEvidence({ image, region, label, id }: { image: HTMLImageElement | null; region: ImageCellRegion; label: string; id?: string }) {
  const preview = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!image?.naturalWidth || !image.naturalHeight || !preview.current) return;
    const ctx = preview.current.getContext("2d");
    if (!ctx) return;
    const { naturalWidth, naturalHeight } = image;
    const sx = region.x * naturalWidth, sy = region.y * naturalHeight;
    const sw = region.width * naturalWidth, sh = region.height * naturalHeight;
    const scale = Math.min(340 / sw, 108 / sh);
    const width = Math.round(sw * scale), height = Math.round(sh * scale);
    ctx.fillStyle = "#f4f7f5";
    ctx.fillRect(0, 0, 360, 128);
    ctx.drawImage(image, sx, sy, sw, sh, (360 - width) / 2, (128 - height) / 2, width, height);
  }, [image, region]);
  return <div className="image-cell-evidence" id={id} role="region" aria-label={`${label}的原图`}>
    <div><strong>原图局部</strong><span>{label}</span></div>
    <canvas ref={preview} width={360} height={128} role="img" aria-label={`${label}的原图裁切`} />
  </div>;
}
