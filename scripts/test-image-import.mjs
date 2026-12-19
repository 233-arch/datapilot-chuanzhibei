import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";

const out = resolve("work/image-import-tests");
mkdirSync(out, { recursive: true });
const modules = ["image-table", "image-table-model", "image-table-grid", "image-table-alignment", "image-table-manual", "image-table-evidence", "visitor-credentials", "model-config", "assistant-guard", "data-engine", "import-sheet", "reconcile"];
for (const [name, source] of [...modules.map(name => [name, `lib/${name}.ts`]), ["route", "app/api/image-table/route.ts"]]) {
  const output = transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ModuleKind.ES2022, target: ScriptTarget.ES2022 },
  }).outputText.replace(/(["'])(?:\.\/|@\/lib\/)([a-z-]+)\1/g, '"./$2.mjs"');
  writeFileSync(resolve(out, `${name}.mjs`), output);
}
const load = name => import(pathToFileURL(resolve(out, `${name}.mjs`)));
const [{ imageTableSchema, validateImageDataUrl, IMAGE_BODY_LIMIT }, { extractImageTable }, { credentialHeaders }, { POST }, { importSheet }, { defaultPlan, profileDataset, executePlan }] = await Promise.all(
  ["image-table", "image-table-model", "visitor-credentials", "route", "import-sheet", "data-engine"].map(load),
);
const { readImageGrid, recognizeCells } = await load("image-table-grid");
const { readAlignedTable } = await load("image-table-alignment");
const { equalDividers, imageOcrRasterSize, manualImageCells } = await load("image-table-manual");
const { imageSheetPayload, mapImageEvidence } = await load("image-table-evidence");
const { makeReceiptReconcileExample, reconcileTables } = await load("reconcile");
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFJ0AAAAASUVORK5CYII=";
const config = { provider: "dashscope", model: "qwen3-vl-plus", key: "example-image-test-key" };
const draft = { status: "table", headers: ["编号", "金额"], rows: [["001", "450.00"], ["002", null], ["003", "610.00"]], uncertain: [{ row: 2, column: 2 }] };
const reply = (table = draft, finish_reason = "stop") => Response.json({ choices: [{ finish_reason, message: { content: JSON.stringify(table) } }] });
const signal = new AbortController().signal;
const endpoint = "http://localhost:5173/api/image-table";

test("a removed blank row cannot shift the image source of the next imported record", () => {
  const table = { status: "table", headers: ["票据编号", "金额"], rows: [["001", "450"], [null, ""], ["002", "320.50"]], uncertain: [] };
  const inputs = imageSheetPayload(table, "票据.png", "local", ["text", "number"]);
  const receipts = importSheet(inputs.sheet, inputs.name, inputs.options);
  const region = y => ({ x: 0.2, y, width: 0.3, height: 0.1 });
  const cells = mapImageEvidence(table.rows, [[region(0.1)], [region(0.3)], [region(0.5)], [region(0.7)]]);
  assert.deepEqual(receipts.rows.map(row => row.票据编号), ["001", "002"]);
  const { ledger, plan } = makeReceiptReconcileExample(receipts);
  const difference = reconcileTables(receipts, ledger, plan).items.find(item => item.key?.[0] === "002");
  assert.equal(difference.fields[0].delta, "-20");
  assert.deepEqual(cells[difference.leftRows[0]], [region(0.7)]);
  assert.equal(makeReceiptReconcileExample({ ...receipts, columns: ["别名", "金额"] }).plan, null);
  assert.deepEqual(mapImageEvidence(table.rows, []), [[], []]);
});

test("validates local image payloads and rejects URLs, mismatched signatures and oversize data", () => {
  assert.equal(validateImageDataUrl(png), png);
  assert.throws(() => validateImageDataUrl("https://example.invalid/file.png"));
  assert.throws(() => validateImageDataUrl(png.replace("image/png", "image/jpeg")));
  assert.throws(() => validateImageDataUrl(png + "\n"));
  assert.throws(() => validateImageDataUrl(png + "A".repeat(IMAGE_BODY_LIMIT)));
  const large = `data:image/png;base64,iVBORw0KGgoA${"A".repeat(3_500_000)}`;
  assert.equal(validateImageDataUrl(large), large);
});

test("rectangular shape, bounded dimensions and uncertainty coordinates are enforced", () => {
  assert.deepEqual(imageTableSchema.parse(draft), draft);
  for (const change of [
    { rows: [["001"]] }, { rows: Array.from({ length: 25 }, () => ["001", "1"]) },
    { uncertain: [{ row: 4, column: 1 }] }, { uncertain: [{ row: 2, column: 3 }] },
    { uncertain: [{ row: 1, column: 2 }] }, { uncertain: [...draft.uncertain, ...draft.uncertain] },
    { status: "no_table" },
  ]) assert.equal(imageTableSchema.safeParse({ ...draft, ...change }).success, false);
  assert.equal(imageTableSchema.safeParse({ status: "no_table", headers: [], rows: [], uncertain: [] }).success, true);
});

test("vision transport sends only the selected image to the allowlisted provider", async () => {
  const result = await extractImageTable(config, png, signal, async (url, options) => {
    assert.equal(url, "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions");
    assert.equal(options.headers.Authorization, `Bearer ${config.key}`);
    assert.equal(options.redirect, "error");
    const body = JSON.parse(options.body);
    assert.equal(body.model, config.model);
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.equal(body.messages.length, 2);
    assert.deepEqual(body.messages[1].content[1], { type: "image_url", image_url: { url: png } });
    assert.equal(body.tools, undefined);
    return reply();
  });
  assert.deepEqual(result.table, draft);
});

test("rejects truncation, malformed tables and provider errors without echoing upstream bodies", async () => {
  const cases = [reply(draft, "length"), reply({ ...draft, rows: [["short"]] }), new Response("private upstream details", { status: 401 })];
  for (const response of cases) {
    const result = await extractImageTable(config, png, signal, async () => response);
    assert.ok(result.error && !result.error.includes("private upstream details"));
    assert.equal(result.table, undefined);
  }
});

test("API rejects unauthenticated, cross-origin, oversized and non-allowlisted image requests", async () => {
  const request = (headers, body = png) => new Request(endpoint, { method: "POST", headers, body });
  assert.equal((await POST(request({}))).status, 409);
  assert.equal((await POST(request(credentialHeaders({ ...config, provider: "deepseek" })))).status, 400);
  assert.equal((await POST(request({ ...credentialHeaders(config), origin: "https://other.invalid" }))).status, 403);
  assert.equal((await POST(request(credentialHeaders(config), "A".repeat(IMAGE_BODY_LIMIT + 1)))).status, 413);
  assert.equal((await POST(request(credentialHeaders(config), "not an image"))).status, 400);
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => reply();
    const response = await POST(request(credentialHeaders(config)));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual((await response.json()).table, draft);
  } finally { globalThis.fetch = original; }
});

test("shared import engine preserves IDs, excludes unresolved cells and uses corrected values in analysis", () => {
  function importDraft(rows) {
    return importSheet({ sheet: "转录", data: [draft.headers, ...rows] }, "图片转录", { header: 0, types: { 编号: "text" } });
  }
  function sum(rows) {
    const dataset = importDraft(rows);
    const profile = profileDataset(dataset);
    const result = executePlan(dataset, profile, { ...defaultPlan(profile), groupBy: "编号", metric: "金额", aggregate: "sum", chart: "bar" });
    return result.points.reduce((total, point) => total + point.value, 0);
  }
  assert.equal(importDraft(draft.rows).rows[0].编号, "001");
  assert.equal(importDraft(draft.rows).rows[1].金额, null);
  assert.equal(sum(draft.rows), 1060);
  assert.equal(sum([draft.rows[0], ["002", "320.50"], draft.rows[2]]), 1380.5);
});

function syntheticRaster({ width = 260, height = 182, shapes = [] } = {}) {
  const pixels = new Uint8Array(width * height).fill(255);
  for (const [x, y, w, h, tone = 180] of shapes) {
    for (let row = y; row < y + h; row++) pixels.fill(tone, row * width + x, row * width + x + w);
  }
  return { width, height, pixels };
}

function gridRules(x, y, columns, rows, cellWidth, cellHeight) {
  return [
    ...Array.from({ length: rows + 1 }, (_, i) => [x, y + i * cellHeight, columns * cellWidth + 2, 2]),
    ...Array.from({ length: columns + 1 }, (_, i) => [x + i * cellWidth, y, 2, rows * cellHeight + 2]),
  ];
}

test("local OCR stops for missing grids, separate tables and unsupported grid sizes", () => {
  assert.equal(readImageGrid(syntheticRaster()), null);
  const split = syntheticRaster({ height: 340, shapes: [...gridRules(15, 15, 2, 3, 100, 42), ...gridRules(15, 190, 2, 3, 100, 42)] });
  assert.equal(readImageGrid(split), null);
  assert.equal(readImageGrid(syntheticRaster({ width: 460, height: 406, shapes: gridRules(15, 15, 10, 10, 42, 36) })), "too_large");
});

test("borderless alignment retains an interior empty cell and rejects conflicting letter positions", () => {
  const image = { width: 420, height: 210 };
  const word = (text, x, y, width = 45) => ({
    text, confidence: 92, bbox: { x0: x, y0: y, x1: x + width, y1: y + 17 },
  });
  const words = [
    word("编号", 24, 20), word("部门", 140, 20), word("金额", 300, 20),
    word("001", 24, 60), word("甲", 130, 60), word("32.50", 290, 60),
    word("002", 24, 100), word("4.00", 330, 100),
    word("003", 24, 140), word("乙", 150, 140), word("120.50", 280, 140, 62),
  ];
  const grid = readAlignedTable(image, words);
  assert.equal(grid.length, 4);
  assert.equal(grid[2].length, 3);
  assert.ok(grid[2][1].right < 330 && grid[2][1].left > 69);
  assert.equal(readAlignedTable(image, [...words, word("跨越", 180, 100, 130)]), null);
  assert.equal(readAlignedTable(image, words.filter(word => word.bbox.y0 < 100)), null);
});

test("borderless alignment rejects separated text blocks with no common three-row layout", () => {
  const image = { width: 330, height: 360 };
  const words = [20, 56, 92, 210, 246, 282].flatMap((y, i) => [
    { text: i ? "A01" : "编号", confidence: 95, bbox: { x0: 20, x1: 63, y0: y, y1: y + 17 } },
    { text: i ? "50.50" : "金额", confidence: 95, bbox: { x0: 180, x1: 243, y0: y, y1: y + 17 } },
  ]);
  assert.equal(readAlignedTable(image, words), null);
});

test("manual crop keeps positions in the full original raster and rejects unsafe separators", () => {
  const raster = imageOcrRasterSize(4000, 2000);
  assert.deepEqual(raster, { width: 2000, height: 1000 });
  const grid = { x: [.1, .35, .9], y: equalDividers(.32, .84, 3) };
  const cells = manualImageCells(grid, raster);
  assert.deepEqual(cells[0][0], { left: 200, right: 700, top: 320, bottom: 493 });
  assert.deepEqual(cells[2][1], { left: 700, right: 1800, top: 667, bottom: 840 });
  for (const x of [[-.1, .25], [.1, .105], [.5, .25], [0, NaN], [.1, 1.01]]) {
    assert.throws(() => manualImageCells({ ...grid, x }, raster), /格线/);
  }
  assert.throws(() => manualImageCells({ x: equalDividers(0, 1, 12), y: equalDividers(0, 1, 10) }, raster), /最多支持/);
});

test("OCR grid keeps blank cells, flags unreadable text and reports exact cell progress", async () => {
  const raster = syntheticRaster({ shapes: [...gridRules(16, 16, 2, 2, 110, 70), [37, 34, 14, 18, 12], [149, 34, 14, 18, 12], [37, 104, 14, 18, 12]] });
  const grid = readImageGrid(raster);
  assert.equal(grid.length, 2);
  assert.equal(grid[0].length, 2);
  let calls = 0;
  const progress = [];
  const answer = await recognizeCells(raster, grid, async bitmap => {
    assert.equal(String.fromCharCode(bitmap[0], bitmap[1]), "BM");
    calls++;
    return calls < 3 ? { text: calls === 1 ? "编号" : "金额", confidence: 95 } : { text: "unclear", confidence: 25 };
  }, new AbortController().signal, (done, total) => progress.push([done, total]));
  assert.equal(calls, 3);
  assert.deepEqual(answer.headers, ["编号", "金额"]);
  assert.deepEqual(answer.rows, [[null, null]]);
  assert.deepEqual(answer.uncertain, [{ row: 1, column: 1 }]);
  assert.deepEqual(progress.at(-1), [4, 4]);
});

test("canceling local recognition prevents subsequent cell processing", async () => {
  const raster = syntheticRaster({ shapes: [...gridRules(16, 16, 2, 2, 110, 70), [37, 34, 14, 18, 12], [149, 34, 14, 18, 12]] });
  const grid = readImageGrid(raster);
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(recognizeCells(raster, grid, async () => {
    calls++;
    controller.abort();
    return { text: "编号", confidence: 90 };
  }, controller.signal, () => {}), { name: "AbortError" });
  assert.equal(calls, 1);
});
