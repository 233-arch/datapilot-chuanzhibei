import type { Worker as OcrWorker } from "tesseract.js";
import { LOCAL_OCR_LANGUAGES, LOCAL_OCR_RETRY_LANGUAGE, cellBitmap, readImageGrid, recognizeCells, type GrayImage } from "./image-table-grid";
import { readAlignedTable } from "./image-table-alignment";
import { imageOcrRasterSize, manualImageCells, type ManualImageGrid } from "./image-table-manual";
import type { ImageCellRegion } from "./image-table-evidence";

type Runtime = typeof import("tesseract.js");
const ASSETS = "/ocr-runtime/";
let loading: Promise<Runtime> | null = null;

function loadRuntime(): Promise<Runtime> {
  if (loading) return loading;
  loading = new Promise<Runtime>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${ASSETS}tesseract.min.js`;
    script.async = true;
    function failed() {
      script.remove();
      reject(new Error("本机识别组件加载失败，请刷新后重试。"));
    }
    script.onload = () => {
      const runtime = (window as Window & { Tesseract?: Runtime }).Tesseract;
      if (runtime?.createWorker) resolve(runtime);
      else failed();
    };
    script.onerror = failed;
    document.head.appendChild(script);
  }).catch(error => { loading = null; throw error; });
  return loading;
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

function rasterize(photo: HTMLImageElement): { raster: GrayImage; canvas: HTMLCanvasElement } {
  const { naturalWidth: sourceWidth, naturalHeight: sourceHeight } = photo;
  if (!sourceWidth || !sourceHeight || sourceWidth * sourceHeight > 24_000_000) throw new Error("图片尺寸过大，请先裁剪到表格区域。");
  const { width, height } = imageOcrRasterSize(sourceWidth, sourceHeight);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("浏览器无法读取图片像素。");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(photo, 0, 0, width, height);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const pixels = new Uint8Array(width * height);
  for (let index = 0; index < pixels.length; index++) {
    const offset = index * 4;
    pixels[index] = (77 * rgba[offset] + 150 * rgba[offset + 1] + 29 * rgba[offset + 2]) >> 8;
  }
  return { raster: { width, height, pixels }, canvas };
}

export async function readTableLocally(photo: HTMLImageElement, signal: AbortSignal, onProgress: (text: string) => void, manual?: ManualImageGrid) {
  const started = performance.now();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(65000)]);
  onProgress(manual ? "正在准备所选区域和格线…" : "正在查找表格网格…");
  const { raster, canvas } = rasterize(photo);
  let grid = manual ? manualImageCells(manual, raster) : readImageGrid(raster);
  if (grid === "too_large") throw new Error("表格超出本机识别范围，请裁成较小的单张表格。");
  const method = manual ? "manual" as const : grid ? "grid" as const : "alignment" as const;
  onProgress("正在加载中英文识别模型…");
  let worker: OcrWorker | null = null;
  const terminate = () => { if (worker) void worker.terminate().catch(() => undefined); worker = null; };
  deadline.addEventListener("abort", terminate, { once: true });
  try {
    const runtime = await abortable(loadRuntime(), deadline);
    const base = new URL(ASSETS, window.location.origin).href;
    const pending = runtime.createWorker(LOCAL_OCR_LANGUAGES, runtime.OEM.LSTM_ONLY, {
      workerPath: base + "worker.min.js", corePath: base, langPath: base,
      cachePath: "datapilot-ocr-v7", workerBlobURL: false,
      errorHandler: () => undefined,
    }).then(created => {
      worker = created;
      if (deadline.aborted) terminate();
      return created;
    });
    const loaded = await abortable(pending, deadline);
    if (!grid) {
      onProgress("正在定位没有边框的文字行列…");
      await abortable(loaded.setParameters({ tessedit_pageseg_mode: runtime.PSM.SPARSE_TEXT, user_defined_dpi: "300" }), deadline);
      const { data } = await abortable(loaded.recognize(canvas, {}, { blocks: true }), deadline);
      const words = data.blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines.flatMap(line => line.words))) ?? [];
      grid = readAlignedTable(raster, words);
      if (grid === "too_large") throw new Error("表格超出本机识别范围，请裁成较小的单张表格。");
      if (!grid) throw new Error("无法确定表格的行列。可以手工标记表格，或重新裁剪截图。");
    }
    if (!grid.some(row => row.some(cell => cellBitmap(raster, cell)))) throw new Error("表格里没有足够清晰的文字。");
    const setParameters = () => abortable(loaded.setParameters({ tessedit_pageseg_mode: runtime.PSM.SINGLE_LINE, user_defined_dpi: "300" }), deadline);
    await setParameters();
    const recognize = async (bitmap: Uint8Array<ArrayBuffer>) => {
      const { data } = await abortable(loaded.recognize(new Blob([bitmap], { type: "image/bmp" })), deadline);
      return { text: data.text, confidence: data.confidence };
    };
    let retryReady = false;
    const table = await recognizeCells(raster, grid, recognize, deadline,
      (done, total) => onProgress(`本机识别 ${done} / ${total} 格`), async bitmap => {
        if (!retryReady) {
          onProgress("正在复查低置信度单元格…");
          await abortable(loaded.reinitialize(LOCAL_OCR_RETRY_LANGUAGE, runtime.OEM.LSTM_ONLY), deadline);
          await setParameters();
          retryReady = true;
        }
        return recognize(bitmap);
      });
    const regions: ImageCellRegion[][] = grid.map(row => row.map(cell => ({
      x: cell.left / raster.width,
      y: cell.top / raster.height,
      width: (cell.right - cell.left) / raster.width,
      height: (cell.bottom - cell.top) / raster.height,
    })));
    return { table, regions, method, latencyMs: Math.round(performance.now() - started) };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (deadline.aborted) throw new Error("本机识别超时，请裁剪为更小的表格。");
    throw error instanceof Error ? error : new Error("本机识别失败，请检查图片格式或改用云端识别。");
  } finally {
    deadline.removeEventListener("abort", terminate);
    terminate();
  }
}
