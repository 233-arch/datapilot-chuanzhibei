"use client";

import { useEffect, useRef, useState } from "react";
import { ImagePlus, LoaderCircle, ScanLine } from "lucide-react";
import { backgroundTask } from "@/lib/background";
import type { Dataset, FieldType, Profile } from "@/lib/data-engine";
import { IMAGE_ACCEPT, IMAGE_BYTES_LIMIT, IMAGE_TABLE_COLUMNS, IMAGE_TABLE_ROWS, LOCAL_OCR_CELL_LIMIT, imageTableSchema, validateImageDataUrl, type ImageTable } from "@/lib/image-table";
import { credentialHeaders, MODEL_PROVIDERS, validateVisitorModel } from "@/lib/visitor-credentials";
import { useVisitorModel } from "@/lib/visitor-model";
import { imageSheetPayload, mapImageEvidence, type ConfirmedImage, type ImageCellRegion } from "@/lib/image-table-evidence";
import { equalDividers, imageOcrRasterSize, MANUAL_GRID_MIN_CELL, type ManualImageGrid } from "@/lib/image-table-manual";
import { ImageGridEditor } from "./image-grid-editor";
import { PhotoCellEvidence } from "./photo-cell-evidence";

function fileDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("无法读取图片，请重新选择。"));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

export function ImageImport({ onImport, destination = "analysis" }: {
  onImport: (data: Dataset, profile: Profile, image: ConfirmedImage) => Promise<void>;
  destination?: "analysis" | "reconcile";
}) {
  const configured = useVisitorModel();
  const existing = configured && configured.provider !== "deepseek" ? configured : null;
  const [provider, setProvider] = useState<"openai" | "dashscope">(existing?.provider === "openai" ? "openai" : "dashscope");
  const [model, setModel] = useState(existing?.model || "qwen3-vl-plus");
  const [key, setKey] = useState(existing?.key || "");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [previewOk, setPreviewOk] = useState(false);
  const [previewDimensions, setPreviewDimensions] = useState({ width: 0, height: 0 });
  const [manualGrid, setManualGrid] = useState<ManualImageGrid | null>(null);
  const [draft, setDraft] = useState<ImageTable | null>(null);
  const [regions, setRegions] = useState<ImageCellRegion[][]>([]);
  const [focusedCell, setFocusedCell] = useState<{ row: number; column: number } | null>(null);
  const [types, setTypes] = useState<(FieldType | "")[]>([]);
  const [sample, setSample] = useState(false);
  const [mode, setMode] = useState<"local" | "cloud">("local");
  const [localLayout, setLocalLayout] = useState<"grid" | "alignment" | "manual">("grid");
  const [progress, setProgress] = useState("");
  const [latency, setLatency] = useState<number | null>(null);
  const [shared, setShared] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState<"sample" | "recognize" | "import" | null>(null);
  const [error, setError] = useState("");
  const filePicker = useRef<HTMLInputElement>(null);
  const photo = useRef<HTMLImageElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const active = useRef<AbortController | null>(null);
  const readyForReview = !!draft;
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!file) { setPreview(""); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  useEffect(() => {
    if (readyForReview) resultHeading.current?.focus();
  }, [readyForReview]);

  function selectFile(next: File, isSample = false) {
    setFile(null);
    setPreview("");
    setPreviewOk(false);
    setPreviewDimensions({ width: 0, height: 0 });
    setManualGrid(null);
    setDraft(null);
    setRegions([]);
    setFocusedCell(null);
    setShared(false);
    setReviewed(false);
    setSample(false);
    setLatency(null);
    if (!next.size || next.size > IMAGE_BYTES_LIMIT || !IMAGE_ACCEPT.split(",").includes(next.type)) {
      setError("请选择 3 MB 以内的 PNG、JPEG 或 WebP 图片。");
      return;
    }
    setError("");
    setSample(isSample);
    setFile(next);
  }

  function toggleManualGrid() {
    if (manualGrid) { setManualGrid(null); setError(""); return; }
    if (!previewDimensions.width || !previewDimensions.height) return;
    const size = imageOcrRasterSize(previewDimensions.width, previewDimensions.height);
    if (size.width < MANUAL_GRID_MIN_CELL.x || size.height < MANUAL_GRID_MIN_CELL.y * 2) {
      setError("图片尺寸过小，无法标记表头和数据行。");
      return;
    }
    setManualGrid({
      x: equalDividers(0, 1, Math.min(4, Math.floor(size.width / MANUAL_GRID_MIN_CELL.x))),
      y: equalDividers(0, 1, Math.min(4, Math.floor(size.height / MANUAL_GRID_MIN_CELL.y))),
    });
    setError("");
  }

  function showDraft(table: ImageTable, cells: ImageCellRegion[][] = []) {
    setTypes(table.headers.map((_, column) => table.rows.some(row => /^0\d+$/.test(row[column] ?? "")) ? "text" : ""));
    setReviewed(false);
    setRegions(cells);
    const firstUncertain = table.uncertain[0];
    setFocusedCell(cells.length > 0 && firstUncertain ? { row: firstUncertain.row, column: firstUncertain.column - 1 } : null);
    setDraft(table);
  }

  async function recognize() {
    if (!file || !previewOk || (mode === "cloud" && !shared) || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy("recognize");
    setError("");
    setDraft(null);
    setLatency(null);
    setProgress(mode === "local" ? "正在读取图片…" : "正在识别表头与单元格…");
    try {
      if (mode === "local") {
        if (!photo.current) throw new Error("未找到图片预览，请重新选择截图。");
        const image = photo.current;
        const { readTableLocally } = await import("@/lib/image-table-browser-ocr");
        controller.signal.throwIfAborted();
        const result = await readTableLocally(image, controller.signal, setProgress, manualGrid ?? undefined);
        if (!controller.signal.aborted) {
          setLatency(result.latencyMs);
          setLocalLayout(result.method);
          showDraft(result.table, result.regions);
        }
        return;
      }
      const config = validateVisitorModel({ provider, model, key });
      const image = validateImageDataUrl(await fileDataUrl(file));
      const response = await fetch("/api/image-table", {
        method: "POST",
        headers: { ...credentialHeaders(config), "Content-Type": "text/plain" },
        body: image,
        signal: controller.signal,
      });
      const result = await response.json() as { error?: unknown; table?: unknown; latencyMs?: unknown };
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "图片识别失败，请重试。");
      const table = imageTableSchema.parse(result.table);
      if (table.status !== "table") throw new Error(table.status === "too_large" ? "表格超出识别范围，请裁剪为更小的区域。" : "未找到清晰的单张表格，请重新截图并保留表头。");
      if (!controller.signal.aborted) {
        setLatency(typeof result.latencyMs === "number" ? result.latencyMs : null);
        showDraft(table);
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "图片识别失败，请重试。");
    } finally {
      active.current = null;
      setBusy(null);
    }
  }

  function edit(row: number, column: number, value: string) {
    setReviewed(false);
    setError("");
    setDraft(previous => previous && ({
      ...previous,
      headers: row === 0 ? previous.headers.map((item, index) => index === column ? value : item) : previous.headers,
      rows: row > 0 ? previous.rows.map((line, index) => index === row - 1 ? line.map((item, cell) => cell === column ? value || null : item) : line) : previous.rows,
      uncertain: previous.uncertain.filter(mark => mark.row !== row || mark.column !== column + 1),
    }));
  }

  async function apply() {
    if (!file || !draft || !reviewed || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy("import");
    setError("");
    try {
      const payload = imageSheetPayload(draft, file.name, mode, types);
      const result = await backgroundTask<{ dataset: Dataset; profile: Profile }>("sheet", payload, controller.signal);
      if (!controller.signal.aborted) await onImport(result.dataset, result.profile, { file, sample, cells: mapImageEvidence(draft.rows, regions) });
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "无法导入该表格。");
    } finally {
      active.current = null;
      setBusy(null);
    }
  }

  async function loadSample() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy("sample");
    setError("");
    try {
      const response = await fetch("/image-table-sample.png", { signal: controller.signal });
      if (!response.ok) throw new Error("样例截图暂时不可用，请重新选择图片。");
      const blob = await response.blob();
      if (!controller.signal.aborted) {
        selectFile(new File([blob], "校园活动票据_合成样例.png", { type: "image/png" }), true);
        setMode("local");
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "无法加载样例截图。");
    } finally {
      active.current = null;
      setBusy(null);
    }
  }

  const marks = new Set(draft?.uncertain.map(cell => `${cell.row}:${cell.column}`));
  const focusedRegion = focusedCell ? regions[focusedCell.row]?.[focusedCell.column] : undefined;
  const cellLabel = (row: number, column: number) => `${row ? `第 ${row} 行` : "表头"}第 ${column + 1} 列`;
  const draftInput = (row: number, column: number, value: string | null, limit: number) => {
    const needsReview = marks.has(`${row}:${column + 1}`);
    return <input
      aria-label={`${cellLabel(row, column)}${needsReview ? "，待核对" : ""}`}
      aria-describedby={focusedRegion && focusedCell?.row === row && focusedCell?.column === column ? "image-cell-evidence" : undefined}
      className={needsReview ? "image-table-uncertain" : undefined}
      value={value ?? ""} maxLength={limit} disabled={!!busy}
      placeholder={needsReview ? "待核对" : undefined}
      onFocus={() => setFocusedCell({ row, column })}
      onChange={event => edit(row, column, event.target.value)}
    />;
  };

  const manualPreview = !draft && mode === "local" && manualGrid && previewDimensions.width > 0;
  /* eslint-disable-next-line @next/next/no-img-element */
  const originalPreview = preview && <img ref={photo} src={preview} alt="待识别的表格截图" onLoad={event => {
    setPreviewDimensions({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight });
    setPreviewOk(true);
  }} onError={() => { setPreviewOk(false); setError("图片无法预览，请重新选择。"); }} />;

  return <div className="image-import-content">
    <div className="kit-buttons">
      <button className="button primary" disabled={!!busy} onClick={() => filePicker.current?.click()}><ImagePlus size={17} />选择截图</button>
      <button className="button subtle" disabled={!!busy} onClick={() => void loadSample()}>{busy === "sample" ? "加载中…" : "加载样例截图"}</button>
      <a className="text-button" href="/image-table-sample.png" download="校园活动票据_合成测试.png">下载样例截图</a>
      <input type="file" hidden ref={filePicker} accept={IMAGE_ACCEPT} tabIndex={-1} aria-label="选择表格图片" onChange={event => {
        const next = event.target.files?.[0];
        if (next) selectFile(next);
        event.target.value = "";
      }} />
    </div>
    <p className="image-import-hint">PNG、JPEG 或 WebP，最多 3 MB。请裁剪到单张表格，保留表头和完整数据行，最多 {IMAGE_TABLE_ROWS} 行 × {IMAGE_TABLE_COLUMNS} 列。</p>
    {file && <div className={draft ? "image-import-review" : "image-import-review image-import-setup"}>
      <figure className="image-import-source">
        <figcaption>{sample ? "合成票据截图" : file.name}</figcaption>
        {manualPreview ? <ImageGridEditor grid={manualGrid} source={previewDimensions} disabled={!!busy} onChange={setManualGrid}>{originalPreview}</ImageGridEditor> : originalPreview}
      </figure>
      {!draft && <div className="image-model-config">
        <fieldset className="image-recognition-modes" disabled={!!busy}>
          <legend>识别方式</legend>
          <label><input type="radio" name="image-recognition-mode" checked={mode === "local"} onChange={() => { setMode("local"); setShared(false); setError(""); }} />本机识别</label>
          <label><input type="radio" name="image-recognition-mode" checked={mode === "cloud"} onChange={() => { setMode("cloud"); setError(""); }} />云端视觉模型</label>
        </fieldset>
        {mode === "local" && <p className="image-import-hint">无需密钥。支持有网格，以及表头和文字对齐的无边框表格，最多 {LOCAL_OCR_CELL_LIMIT} 格（含表头）。首次会从本站加载识别模型。</p>}
        {mode === "cloud" && <>
        <div className="visitor-api-fields">
          <label>视觉服务<select value={provider} disabled={!!busy} onChange={event => {
            const next = event.target.value === "openai" ? "openai" : "dashscope";
            setProvider(next); setModel(existing?.provider === next ? existing.model : next === "dashscope" ? "qwen3-vl-plus" : "");
            setKey(existing?.provider === next ? existing.key : ""); setShared(false);
          }}><option value="dashscope">阿里云百炼（中国内地）</option><option value="openai">OpenAI</option></select></label>
          <label>视觉模型 ID<input disabled={!!busy} value={model} maxLength={100} onChange={event => setModel(event.target.value)} placeholder="填写支持图片和 JSON 输出的模型 ID" /></label>
          <label className="visitor-api-key">个人 API Key<input disabled={!!busy} autoComplete="off" type="password" spellCheck={false} value={key} maxLength={4096} onChange={event => setKey(event.target.value)} /></label>
        </div>
        <label className="image-import-check"><input type="checkbox" checked={shared} disabled={!!busy} onChange={event => setShared(event.target.checked)} />允许将当前整张图片发送给 {MODEL_PROVIDERS[provider].label} 识别。请求使用个人额度。</label>
        </>}
        <div className="kit-buttons">
          <button className="button primary" disabled={!!busy || !previewOk || (mode === "cloud" && (!shared || !model.trim() || !key.trim()))} onClick={() => void recognize()}>{busy === "recognize" ? <LoaderCircle size={17} className="spin" /> : <ScanLine size={17} />}{mode === "cloud" ? "云端识别表格" : manualGrid ? "识别标记区域" : "本机识别表格"}</button>
          {mode === "local" && previewOk && <button className="button subtle" disabled={!!busy} onClick={toggleManualGrid}>{manualGrid ? "恢复自动识别" : "手工标记行列"}</button>}
          {busy === "recognize" && <button className="button subtle" onClick={() => active.current?.abort()}>取消识别</button>}
        </div>
        {busy === "recognize" && <p role="status">{progress}</p>}
      </div>}
      {draft && <div className="image-review-panel">
        <h3 tabIndex={-1} ref={resultHeading}>对照原图校对</h3>
        <p className="image-import-hint">{mode === "cloud" ? "云端模型识别" : localLayout === "manual" ? "本机 OCR · 按手工格线" : localLayout === "alignment" ? "本机 OCR · 按文字对齐定位" : "本机 OCR"} · {draft.rows.length} 行 × {draft.headers.length} 列{latency === null ? "" : ` · ${(latency / 1000).toFixed(1)} 秒`}</p>
        {mode === "local" && localLayout === "alignment" && <p className="image-import-hint">请核对文字是否落在正确的列。点击单元格可查看对应的原图区域。</p>}
        <p className="image-import-hint">{draft.uncertain.length ? `有 ${draft.uncertain.length} 处标为待核对，保留空白会按缺失值导入。` : "请逐格核对，模型也可能读错未标记的内容。"}</p>
        {!!regions.length && (focusedRegion && focusedCell ? <PhotoCellEvidence id="image-cell-evidence" image={photo.current} region={focusedRegion} label={cellLabel(focusedCell.row, focusedCell.column)} /> :
          <div className="image-cell-evidence"><p className="image-import-hint">选中单元格即可查看对应的原图局部。</p></div>)}
        <div className="diagnostic-table image-table-grid" tabIndex={0} aria-label="可编辑的转录表格">
          <table>
            <thead><tr><th scope="col">行</th>{draft.headers.map((value, column) => <th scope="col" key={column}>
              {draftInput(0, column, value, 100)}
              <select aria-label={`第 ${column + 1} 列类型`} disabled={!!busy} value={types[column] ?? ""} onChange={event => {
                setReviewed(false);
                setError("");
                const value = event.target.value as FieldType | "";
                setTypes(old => old.map((type, index) => index === column ? value : type));
              }}><option value="">自动识别</option><option value="text">文本</option><option value="number">数值</option><option value="date">日期</option></select>
            </th>)}</tr></thead>
            <tbody>{draft.rows.map((line, index) => <tr key={index}><th scope="row">{index + 1}</th>{line.map((value, column) => <td key={column}>{draftInput(index + 1, column, value, 160)}</td>)}</tr>)}</tbody>
          </table>
        </div>
        <label className="image-import-check"><input type="checkbox" checked={reviewed} disabled={!!busy} onChange={event => setReviewed(event.target.checked)} />我已核对原图、表头和内容，确认导入这份转录表。</label>
        <button className="button primary" disabled={!!busy || !reviewed} onClick={() => void apply()}>{busy === "import" ? "正在导入…" : destination === "reconcile" ? "用作对账基准表" : "确认导入分析"}</button>
        <button className="text-button" disabled={!!busy} onClick={() => { setDraft(null); setShared(false); setError(""); }}>{localLayout === "manual" && mode === "local" ? "调整行列" : "返回识别设置"}</button>
      </div>}
    </div>}
    {error && <p className="diagnostic-warning" role="alert">{error}</p>}
  </div>;
}
