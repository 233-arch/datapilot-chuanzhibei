import { comparePeriods } from "../lib/diagnostics";
import { datasetDigest } from "./content-digest";
import { datasetMarker } from "./report-draft";
import {
  profileDataset,
  parseCSV,
  parseCSVTable,
  LIMITS,
  toCSV,
  validateImportFileSize,
  type Dataset,
  type Profile,
} from "../lib/data-engine";
import type { QualityIndex } from "./quality-audit";
import {
  checkWorkbookArchive,
  importSheet,
  appendImportSheets,
  parseWorkbookNumber,
  previewImportSheets,
  validateImportFiles,
  type Sheet,
  type ImportOptions,
} from "../lib/import-sheet";

let importSheets: Sheet[] | undefined;
type ImportSource = { file: string; sheets: Sheet[] };
let importBatch: ImportSource[] | undefined;
let importForRulePreview: Dataset | undefined;
type QualityField = Pick<Profile["fields"][number], "name" | "type">;
let quality: { dataset: Dataset; fields: QualityField[]; index?: QualityIndex } | undefined;

async function prepareImportedDataset(dataset: Dataset, previewRules: boolean) {
  importForRulePreview = previewRules ? dataset : undefined;
  const profile = profileDataset(dataset);
  return { dataset, profile, digest: await datasetDigest(dataset), marker: datasetMarker(dataset) };
}

async function readImportFile(name: string, buffer: ArrayBuffer, exact: boolean): Promise<Sheet[]> {
  validateImportFileSize(buffer.byteLength);
  if (!/\.xlsx$/i.test(name)) {
    let text = new TextDecoder().decode(buffer);
    if (text.includes("\uFFFD")) text = new TextDecoder("gb18030").decode(buffer);
    const { columns, rows } = parseCSVTable(text);
    return [{ sheet: "CSV / TSV", data: [columns, ...rows] }];
  }
  checkWorkbookArchive(buffer);
  const read = (await import("read-excel-file/universal")).default;
  // The library declares date cells as typeof Date but returns Date instances.
  const sheets = (await read(buffer, { trim: !exact, parseNumber: exact ? value => value : parseWorkbookNumber })) as unknown as Sheet[];
  let cells = 0;
  for (const sheet of sheets) {
    if (sheet.data.length > LIMITS.rows + 25) throw new Error("工作表超过20,000行，请拆分文件。");
    for (const row of sheet.data) {
      cells += row.length;
      if (row.length > LIMITS.columns || cells > 2000000) throw new Error("工作簿展开后过大，请拆分工作表。");
    }
  }
  return sheets;
}

self.onmessage = async (event: MessageEvent) => {
  const { id, type, payload } = event.data;
  try {
    if (type === "import-preview") {
      importForRulePreview = undefined;
      importSheets = await readImportFile(payload.name, payload.buffer, payload.purpose === "reconcile");
      self.postMessage({ id, result: previewImportSheets(importSheets) });
      return;
    }
    if (type === "import-batch-preview") {
      const files = payload.files as File[];
      validateImportFiles(files);
      importBatch = undefined;
      importForRulePreview = undefined;
      const sources: ImportSource[] = [];
      let cells = 0;
      for (const file of files) {
        try {
          const sheets = await readImportFile(file.name, await file.arrayBuffer(), false);
          for (const sheet of sheets) for (const row of sheet.data) {
            cells += row.length;
            if (cells > 2000000) throw new Error("所选文件展开后的单元格过多，请分批导入。");
          }
          sources.push({ file: file.name, sheets });
        } catch (error) {
          throw new Error(`「${file.name}」${error instanceof Error ? error.message : "无法解析。"}`);
        }
      }
      importBatch = sources;
      self.postMessage({ id, result: sources.map(source => previewImportSheets(source.sheets)) });
      return;
    }
    if (type === "import-batch-confirm") {
      if (!importBatch || !Array.isArray(payload.choices) || payload.choices.length !== importBatch.length) throw new Error("请为每份文件确认工作表。");
      const sources = importBatch.map(({ file, sheets }, index) => {
        const choice = payload.choices[index];
        const sheet = sheets[choice.sheet];
        if (!sheet) throw new Error(`「${file}」没有选中的工作表。`);
        return { file, sheet, header: choice.header };
      });
      const dataset = appendImportSheets(sources, payload.options.types, payload.options.keepInvalid === true);
      self.postMessage({ id, result: await prepareImportedDataset(dataset, payload.previewRules === true) });
      return;
    }
    if (type === "import-confirm" || type === "reconcile-import-confirm") {
      const sheet = importSheets?.[payload.sheetIndex];
      if (!sheet) throw new Error("导入会话没有这份工作表，请重新选择文件。");
      if (type === "reconcile-import-confirm") {
        const dataset = importSheet(sheet, payload.name, { header: payload.options.header, types: {}, trackWorksheetRows: true });
        self.postMessage({ id, result: dataset });
        return;
      }
      const dataset = importSheet(sheet, payload.name, payload.options);
      self.postMessage({ id, result: await prepareImportedDataset(dataset, payload.previewRules === true) });
      return;
    }
    if (type === "import-rule-preview") {
      const dataset = importForRulePreview;
      if (!dataset || dataset.id !== payload.datasetId) throw new Error("新表预览已变更，请重新确认工作表。");
      const { evaluateRule, restoreRules } = await import("./business-rules");
      const rules = restoreRules(payload.rules, dataset.columns);
      if (!Array.isArray(payload.rules) || rules.length !== payload.rules.length) throw new Error("部分规则与新表不兼容，请核对字段对应。");
      self.postMessage({ id, result: rules.map(rule => evaluateRule(dataset, rule, 0)) });
      return;
    }
    if (type === "report-chart-trace") {
      const { chartVerificationCsv } = await import("./report-trace");
      const content = chartVerificationCsv(payload.dataset, payload.profile, payload.plan, payload.marker, payload.reference);
      self.postMessage({ id, result: new Blob([content], { type: "text/csv;charset=utf-8" }) });
      return;
    }
    if (type === "report-chart-verify") {
      const { html, csv } = payload as { html: File; csv: File };
      validateImportFileSize(html.size);
      validateImportFileSize(csv.size);
      const { verifyChartProof } = await import("./report-proof");
      const [report, evidence] = await Promise.all([html.text(), csv.text()]);
      self.postMessage({ id, result: verifyChartProof(report, evidence) });
      return;
    }
    if (type === "reconcile-review-create" || type === "reconcile-review-open") {
      const { createReconcileReview, inspectReconcileReview } = await import("./reconcile-review");
      const result = type === "reconcile-review-create" ? await createReconcileReview(payload) : await inspectReconcileReview(payload);
      self.postMessage({ id, result });
      return;
    }
    if (type === "reconcile-export") {
      const { reconciliationCsv } = await import("./reconcile");
      const result = reconciliationCsv(payload.report, payload.left, payload.right, payload.plan, payload.notes, payload.indexes);
      self.postMessage({ id, result });
      return;
    }
    if (type === "reconcile-report-html") {
      const { reconciliationReportHtml } = await import("./reconcile-report");
      const result = new Blob([reconciliationReportHtml(payload)], { type: "text/html;charset=utf-8" });
      self.postMessage({ id, result });
      return;
    }
    if (type === "reconcile-follow-up" || type === "reconcile-follow-up-export") {
      const { verifyReplacement, followUpCsv } = await import("./reconcile-follow-up");
      if (type === "reconcile-follow-up-export") {
        self.postMessage({ id, result: followUpCsv(payload.left, payload.right, payload.result, payload.plan, payload.indexes) });
        return;
      }
      let updated = payload.updated;
      if (!updated) {
        const buffer = await payload.file.arrayBuffer();
        validateImportFileSize(buffer.byteLength);
        let text = new TextDecoder().decode(buffer);
        if (text.includes("\uFFFD")) text = new TextDecoder("gb18030").decode(buffer);
        updated = parseCSV(text, payload.file.name, { preserveWhitespace: true });
      }
      self.postMessage({ id, result: verifyReplacement(payload.left, payload.prior, payload.plan, updated) });
      return;
    }
    if (type === "reconcile-rank-pairs") {
      const { rankReconcileCandidates } = await import("./reconcile");
      const result = rankReconcileCandidates(payload.left, payload.right, payload.fields);
      self.postMessage({ id, result });
      return;
    }
    if (type === "reconcile" || type === "reconcile-suggest") {
      const { reconcileTables, suggestReconcileKeys } = await import("./reconcile");
      const result = type === "reconcile"
        ? reconcileTables(payload.left, payload.right, payload.plan)
        : suggestReconcileKeys(payload.left, payload.right);
      self.postMessage({ id, result });
      return;
    }
    if (type === "comparison") {
      const result = comparePeriods(
        payload.dataset,
        payload.profile,
        payload.input,
      );
      self.postMessage({ id, result });
      return;
    }
    if (type === "profile") {
      self.postMessage({ id, result: profileDataset(payload) });
      return;
    }
    if (type === "quality-correct") {
      const { applyQualityCorrections } = await import("./quality-audit");
      const dataset = applyQualityCorrections(payload.dataset, payload.profile, payload.changes);
      self.postMessage({ id, result: await prepareImportedDataset(dataset, false) });
      return;
    }
    if (type === "quality-open") {
      const { metadata, fields, storageKey } = payload as {
        metadata: Omit<Dataset, "rows">; fields: QualityField[]; storageKey?: string;
      };
      let stored: Dataset | undefined;
      if (storageKey) {
        const { readDatasetPayload } = await import("./local-store");
        stored = await readDatasetPayload(storageKey).catch(() => undefined);
      }
      const reusable = stored?.id === metadata.id ? stored : undefined;
      quality = { dataset: reusable ?? { ...metadata, rows: [] }, fields };
      self.postMessage({ id, result: Boolean(reusable) });
      return;
    }
    if (type === "quality-add-rows") {
      if (!quality || quality.index) throw new Error("质检会话已结束，请重新加载。");
      quality.dataset.rows.push(...(payload as Dataset["rows"]));
      self.postMessage({ id, result: null });
      return;
    }
    if (type === "quality-index") {
      if (!quality) throw new Error("质检会话已结束，请重新加载。");
      if (payload) {
        quality.index = payload as QualityIndex;
        self.postMessage({ id, result: null });
        return;
      }
      const { indexQuality } = await import("./quality-audit");
      quality.index = indexQuality(quality.dataset, quality.fields);
      self.postMessage({ id, result: quality.index });
      return;
    }
    if (type === "quality-export") {
      if (!quality?.index) throw new Error("质检会话已结束，请重新加载。");
      const { exportQualityIndex } = await import("./quality-audit");
      const data = exportQualityIndex(quality.dataset, quality.index, payload);
      self.postMessage({ id, result: { name: data.name, file: new Blob([toCSV(data)], { type: "text/csv;charset=utf-8" }) } });
      return;
    }
    if (type === "csv") {
      const result = parseCSV(payload.text, payload.name, { preserveWhitespace: payload.preserveWhitespace === true });
      self.postMessage({
        id,
        result: { dataset: result, profile: profileDataset(result) },
      });
      return;
    }
    if (type === "sheet") {
      const result = importSheet(
        payload.sheet as Sheet,
        payload.name,
        payload.options as ImportOptions,
      );
      self.postMessage({
        id,
        result: { dataset: result, profile: profileDataset(result) },
      });
      return;
    }
    throw new Error("不支持的后台计算任务。");
  } catch (error) {
    self.postMessage({
      id,
      error: error instanceof Error ? error.message : "后台计算失败",
    });
  }
};
