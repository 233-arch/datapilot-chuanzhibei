import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { createWorker, OEM, PSM } from "tesseract.js";
import sharp from "sharp";
import { prepareOcrAssets } from "./prepare-ocr-assets.mjs";

const sample = readFileSync("public/image-table-sample.png");
const expected = [
  ["票据编号", "地点", "金额", "人次"],
  ["001", "东区自习室", "450.00", "12"],
  ["002", "西区实验室", "320.50", "9"],
  ["003", "中心报告厅", "610.00", "18"],
];
const inventory = readFileSync("scripts/fixtures/ocr-inventory.png");
const inventoryExpected = [
  ["SKU", "Units", "Unit cost", "Batch"],
  ["AB-401", "12", "8.50", "2026-11-04"],
  ["AB-402", "5", null, "2026-11-06"],
  ["AB-403", "103", "12.00", "2026-11-09"],
];
prepareOcrAssets();
const scratch = resolve("work/local-ocr-evaluation");
mkdirSync(scratch, { recursive: true });
const sourceHash = createHash("sha256");
for (const name of ["image-table", "image-table-grid", "image-table-alignment", "image-table-manual", "image-table-evidence", "data-engine", "import-sheet", "reconcile"]) {
  const source = readFileSync(`lib/${name}.ts`, "utf8");
  sourceHash.update(source);
  const result = transpileModule(source, {
    compilerOptions: { module: ModuleKind.ES2022, target: ScriptTarget.ES2022 },
  });
  writeFileSync(resolve(scratch, `${name}.mjs`), result.outputText.replace(/(["'])\.\/([a-z-]+)\1/g, '"./$2.mjs"'));
}
const load = name => import(pathToFileURL(resolve(scratch, `${name}.mjs`)));
const [gridModule, imageEvidence, dataEngine, sheetImporter, reconciliation] = await Promise.all(
  ["image-table-grid", "image-table-evidence", "data-engine", "import-sheet", "reconcile"].map(load),
);
const { LOCAL_OCR_LANGUAGES, LOCAL_OCR_RETRY_LANGUAGE, readImageGrid, recognizeCells } = gridModule;
const { readAlignedTable } = await load("image-table-alignment");
const { manualImageCells } = await load("image-table-manual");

async function grayscale(png) {
  const { data, info } = await sharp(png).flatten({ background: "white" }).toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixels = new Uint8Array(info.width * info.height);
  for (let i = 0; i < pixels.length; i++) {
    const offset = i * info.channels;
    pixels[i] = (77 * data[offset] + 150 * data[offset + 1] + 29 * data[offset + 2]) >> 8;
  }
  return { width: info.width, height: info.height, pixels };
}

async function withoutRulers(png) {
  const raster = await grayscale(png);
  const grid = readImageGrid(raster);
  if (!Array.isArray(grid)) throw new Error("Expected a ruled fixture before removing the lines.");
  const pixels = Buffer.alloc(raster.pixels.length, 255);
  for (const { left, right, top, bottom } of grid.flat()) {
    for (let y = top + 5; y < bottom - 5; y++) {
      for (let x = left + 5; x < right - 5; x++) {
        const index = y * raster.width + x;
        const tone = raster.pixels[index];
        pixels[index] = tone >= 150 ? 255 : tone;
      }
    }
  }
  return sharp(pixels, { raw: { width: raster.width, height: raster.height, channels: 1 } }).png().toBuffer();
}

const borderlessReceipt = await withoutRulers(sample);
const borderlessInventory = await withoutRulers(inventory);
const rightAlignedInventory = readFileSync("scripts/fixtures/ocr-aligned-inventory.png");
const paragraph = readFileSync("scripts/fixtures/ocr-non-table.png");
const borderlessJpeg = await sharp(borderlessReceipt).resize({ width: 840 }).jpeg({ quality: 82 }).toBuffer();
const referenceRaster = await grayscale(sample);
const referenceGrid = readImageGrid(referenceRaster);
if (!Array.isArray(referenceGrid)) throw new Error("The receipt fixture must have its original grid.");
const caption = await sharp(paragraph).metadata();
const receiptOffset = { left: 32, top: caption.height + 10 };
const mixedSize = { width: Math.max(caption.width, referenceRaster.width + 64), height: receiptOffset.top + referenceRaster.height + 28 };
const mixedReceipt = await sharp({ create: { ...mixedSize, channels: 3, background: "white" } }).composite([
  { input: paragraph, left: 0, top: 0 }, { input: borderlessReceipt, ...receiptOffset },
]).png().toBuffer();
const manualGrid = {
  x: [...referenceGrid[0].map(cell => cell.left), referenceGrid[0].at(-1).right].map(x => (x + receiptOffset.left) / mixedSize.width),
  y: [...referenceGrid.map(row => row[0].top), referenceGrid.at(-1)[0].bottom].map(y => (y + receiptOffset.top) / mixedSize.height),
};
const variants = [
  ["original", sample, expected],
  ["resized-jpeg", await sharp(sample).resize({ width: 840 }).jpeg({ quality: 82 }).toBuffer(), expected],
  ["dark-theme", await sharp(sample).negate({ alpha: false }).png().toBuffer(), expected],
  ["inventory-with-blank", inventory, inventoryExpected],
  ["borderless-receipt", borderlessReceipt, expected, "alignment"],
  ["borderless-inventory-with-blank", borderlessInventory, inventoryExpected, "alignment"],
  ["borderless-receipt-jpeg", borderlessJpeg, expected, "alignment"],
  ["right-aligned-inventory", rightAlignedInventory, inventoryExpected, "alignment"],
  ["receipt-with-explanatory-text", mixedReceipt, expected, "manual", manualGrid],
];
const start = performance.now();
const worker = await createWorker(LOCAL_OCR_LANGUAGES, OEM.LSTM_ONLY, {
  langPath: resolve("public/ocr-runtime"), cachePath: scratch, cacheMethod: "none",
  errorHandler: () => undefined,
});
const initializationMs = Math.round(performance.now() - start);
const cases = [];
const receiptFlows = {};
let paragraphRejected = false;
let mixedRejectedByAuto = false;
try {
  const setParameters = () => worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE, user_defined_dpi: "300" });
  async function readWordPositions(png) {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: "300" });
    const { data } = await worker.recognize(png, {}, { blocks: true });
    await setParameters();
    return data.blocks?.flatMap(block => block.paragraphs.flatMap(p => p.lines.flatMap(line => line.words))) ?? [];
  }
  await setParameters();
  for (const [name, png, gold, expectedMethod = "grid", manual] of variants) {
    const raster = await grayscale(png);
    const started = performance.now();
    let grid = readImageGrid(raster);
    const method = manual ? "manual" : grid ? "grid" : "alignment";
    if (manual) {
      mixedRejectedByAuto = !grid && !readAlignedTable(raster, await readWordPositions(png));
      grid = manualImageCells(manual, raster);
    } else if (!grid) {
      grid = readAlignedTable(raster, await readWordPositions(png));
    }
    if (!grid || grid === "too_large") { cases.push({ name, method, expectedMethod, detected: grid ?? "none", exactCells: 0, expectedCells: 16 }); continue; }
    const recognize = async bitmap => {
      const result = await worker.recognize(Buffer.from(bitmap));
      return { text: result.data.text, confidence: result.data.confidence };
    };
    let retryReady = false;
    const table = await recognizeCells(raster, grid, recognize, AbortSignal.timeout(45000), () => {}, async bitmap => {
      if (!retryReady) {
        await worker.reinitialize(LOCAL_OCR_RETRY_LANGUAGE, OEM.LSTM_ONLY);
        await setParameters();
        retryReady = true;
      }
      return recognize(bitmap);
    });
    const actual = [table.headers, ...table.rows];
    const exactCells = gold.reduce((count, row, i) => count + row.filter((cell, j) => actual[i]?.[j] === cell).length, 0);
    cases.push({
      name, method, expectedMethod, rows: table.rows.length, columns: table.headers.length,
      exactCells, expectedCells: 16, uncertain: table.uncertain.length,
      elapsedMs: Math.round(performance.now() - started),
      differences: gold.flatMap((row, i) => row.flatMap((cell, j) => cell === actual[i]?.[j] ? [] : [{ row: i, column: j + 1, expected: cell, actual: actual[i]?.[j] ?? null }])),
    });
    if ((name === "original" || name === "borderless-receipt" || manual) && exactCells === 16) {
      const { sheet, name: importedName, options } = imageEvidence.imageSheetPayload(table, "校园票据.png", "local", ["text", "", "", ""]);
      const data = sheetImporter.importSheet(sheet, importedName, options);
      const profile = dataEngine.profileDataset(data);
      const plan = { ...dataEngine.defaultPlan(profile), groupBy: "地点", metric: "金额", aggregate: "sum", filters: [] };
      const analysis = dataEngine.executePlan(data, profile, plan);
      const { ledger, plan: mapping } = reconciliation.makeReceiptReconcileExample(data);
      const report = reconciliation.reconcileTables(data, ledger, mapping);
      const discrepancy = report.items.find(item => item.key?.[0] === "002");
      const csv = dataEngine.parseCSV(reconciliation.reconciliationCsv(report, data, ledger, mapping));
      receiptFlows[name] = {
        amount: analysis.points.reduce((sum, point) => sum + point.value, 0),
        analyzedRows: analysis.validRows,
        matched: report.pairedCount,
        passed: report.counts.same,
        needsReview: report.items.length - report.counts.same,
        difference: discrepancy?.fields[0]?.delta,
        photoRecord: discrepancy?.leftRows[0] + 1,
        exportedRows: csv.rows.length,
      };
    }
    if (retryReady) {
      await worker.reinitialize(LOCAL_OCR_LANGUAGES, OEM.LSTM_ONLY);
      await setParameters();
    }
  }
  const paragraphRaster = await grayscale(paragraph);
  const paragraphWords = await readWordPositions(paragraph);
  paragraphRejected = paragraphWords.length > 8 && !readImageGrid(paragraphRaster) && !readAlignedTable(paragraphRaster, paragraphWords);
} finally { await worker.terminate(); }

const receiptFlow = receiptFlows.original ?? null;
const report = { checkedAt: new Date().toISOString(), mode: "local-tesseract", initializationMs, sourceSha256: sourceHash.digest("hex"),
  receiptImageSha256: createHash("sha256").update(sample).digest("hex"), inventoryImageSha256: createHash("sha256").update(inventory).digest("hex"),
  cases, receiptFlow, borderlessReceiptFlow: receiptFlows["borderless-receipt"] ?? null, paragraphRejected,
  manualCase: { mixedRejectedByAuto, grid: manualGrid, receiptFlow: receiptFlows["receipt-with-explanatory-text"] ?? null },
  scope: "Synthetic table variants, a paragraph rejection case, and a mixed screenshot with a manually marked area. No external model request." };
mkdirSync("outputs", { recursive: true });
writeFileSync("outputs/local-ocr-evaluation.json", JSON.stringify(report, null, 2) + "\n");
writeFileSync("outputs/无边框票据_合成验证.png", borderlessReceipt);
writeFileSync("outputs/带说明的票据_手工划分.png", mixedReceipt);
console.table(cases.map(({ differences, ...summary }) => summary));
for (const { name, differences } of cases) if (differences?.length) console.log(name, differences);
if (receiptFlow) console.table([receiptFlow]);
const flowPassed = flow => flow?.amount === 1380.50 && flow.analyzedRows === 3 && flow.matched === 2 &&
  flow.passed === 1 && flow.needsReview === 3 && flow.difference === "-20" &&
  flow.photoRecord === 2 && flow.exportedRows === 4;
if (!paragraphRejected || !mixedRejectedByAuto || !flowPassed(receiptFlow) || !flowPassed(receiptFlows["borderless-receipt"]) ||
  !flowPassed(receiptFlows["receipt-with-explanatory-text"]) ||
  cases.some(result => result.method !== result.expectedMethod || result.exactCells !== result.expectedCells || result.rows !== 3 || result.columns !== 4)) process.exitCode = 1;
