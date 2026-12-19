import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { transpileModule, ScriptTarget, ModuleKind } from "typescript";
import { pathToFileURL } from "node:url";
import path from "node:path";
const out = path.resolve("work/quality-audit-tests");
mkdirSync(out, { recursive: true });
for (const name of ["data-engine", "quality-audit", "import-sheet"]) {
  const code = transpileModule(readFileSync(`lib/${name}.ts`, "utf8"), { compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ES2022 } }).outputText.replace(/(["'])\.\/([a-z-]+)\1/g, '"./$2.mjs"');
  writeFileSync(path.join(out, `${name}.mjs`), code);
}
const e = await import(pathToFileURL(path.join(out, "data-engine.mjs")));
const q = await import(pathToFileURL(path.join(out, "quality-audit.mjs")));
const importer = await import(pathToFileURL(path.join(out, "import-sheet.mjs")));
let passed = 0;
function test(name, run) { run(); passed++; console.log(`PASS ${name}`); }
const dataset = { id: "qa", name: "质量验收.csv", columns: ["名称", "金额", "日期"], source: "upload", createdAt: "2026-11-10", types: { 名称: "text", 金额: "number", 日期: "date" }, rows: [
  { 名称: "A", 金额: "100", 日期: "2026-01-01" },
  { 名称: " A ", 金额: "100", 日期: "2026-01-01" },
  { 名称: "A", 金额: "100", 日期: "2026-01-01" },
  { 名称: null, 金额: null, 日期: null },
  { 名称: "=SUM(1,2)", 金额: "非法值", 日期: "2026-02-30" },
  { 名称: "B", 金额: " ", 日期: "2026-02-30T10:00:00Z" },
] };
const profile = e.profileDataset(dataset);
test("quality profile and row evidence agree, including impossible date and whitespace numeric", () => {
  const audit = q.auditQuality(dataset, profile);
  assert.deepEqual(audit.counts, { missing: 3, invalid: 4, duplicate: 1 });
  assert.equal(profile.missing, audit.counts.missing);
  assert.equal(profile.fields.reduce((n, f) => n + f.invalid, 0), audit.counts.invalid);
  assert.equal(profile.duplicates, audit.counts.duplicate);
  assert.equal(audit.affectedRows, 4);
  assert.equal(audit.samples.find(i => i.kind === "duplicate").row, 3);
  assert.match(audit.samples.find(i => i.kind === "duplicate").detail, /第 1 条/);
});
test("bounded evidence retains exact totals and field/type filters", () => {
  const audit = q.auditQuality(dataset, profile, { kind: "invalid", field: "日期" }, 1);
  assert.equal(audit.total, 2); assert.equal(audit.affectedRows, 2); assert.equal(audit.samples.length, 1);
  assert.equal(audit.samples[0].row, 5);
  assert.equal(q.auditQuality(dataset, profile, { kind: "duplicate", field: "名称" }).total, 0);
});
test("reused quality index pages keep row and field order, exact counts and complete filtered export", () => {
  const table = { ...dataset, rows: Array.from({ length: 230 }, () => ({ 名称: null, 金额: "待核", 日期: "2026-02-30" })) };
  const index = q.indexQuality(table, e.profileDataset(table).fields);
  const first = q.readQualityIndex(table, index, {}, 4);
  assert.deepEqual(first.samples.map(s => [s.row, s.field, s.kind]),
    [[1, "名称", "missing"], [1, "金额", "invalid"], [1, "日期", "invalid"], [2, "名称", "missing"]]);
  const second = q.readQualityIndex(table, index, {}, 4, 4);
  assert.deepEqual(second.samples.map(s => [s.row, s.field, s.kind]),
    [[2, "金额", "invalid"], [2, "日期", "invalid"], [2, "", "duplicate"], [3, "名称", "missing"]]);
  const tail = q.readQualityIndex(table, index, { kind: "invalid", field: "金额" }, 10, 220);
  assert.equal(tail.total, 230);
  assert.equal(tail.affectedRows, 230);
  assert.deepEqual(tail.samples.map(s => s.row), [221, 222, 223, 224, 225, 226, 227, 228, 229, 230]);
  const exact = q.readQualityIndex(table, index, { row: 230 });
  assert.deepEqual(exact.samples.map(s => s.kind), ["missing", "invalid", "invalid", "duplicate"]);
  assert.equal(q.readQualityIndex(table, index, {}).total, 919);
  assert.deepEqual(q.readQualityIndex(table, index, { field: "缺少列" }).samples, []);
  const exported = q.exportQualityIndex(table, index, { kind: "invalid", field: "金额" });
  assert.equal(exported.rows.length, 230);
  assert.deepEqual(exported.rows.at(-1)?.记录序号, 230);
});
test("export is complete rather than limited to UI samples, with CSV formula escaping", () => {
  const large = { ...dataset, rows: Array.from({ length: 230 }, () => ({ 名称: "=1+1", 金额: "=SUM(1,2)", 日期: "2026-01-01" })) };
  const p = e.profileDataset(large);
  assert.equal(q.auditQuality(large, p, { kind: "invalid" }).samples.length, 200);
  const exported = q.qualityIssueExport(large, p, { kind: "invalid" });
  assert.equal(exported.rows.length, 230);
  assert.equal(exported.rows[229].记录序号, 230);
  assert.equal(e.parseCSV(e.toCSV(exported)).rows[0].原始值, "'=SUM(1,2)");
});
test("large export refuses silent truncation and permits field-scoped batches", () => {
  const large = { ...dataset, rows: Array.from({ length: 20000 }, () => ({ 名称: null, 金额: null, 日期: null })) };
  const p = e.profileDataset(large);
  assert.throws(() => q.qualityIssueExport(large, p, {}), /50,000/);
  assert.equal(q.qualityIssueExport(large, p, { field: "金额" }).rows.length, 20000);
});
test("cleaning preview matches applied engine output and preserves source and types", () => {
  const source = JSON.stringify(dataset);
  const options = { trim: true, deduplicate: true, fillMissing: true };
  const preview = q.previewCleaning(dataset, options);
  assert.equal(preview.removed, 2); assert.equal(preview.trimmed, 2); assert.equal(preview.filled, 1);
  assert.equal(preview.after.rowCount, 4);
  assert.equal(preview.after.missing, 3);
  assert.equal(preview.after.fields.reduce((n, f) => n + f.invalid, 0), 3);
  assert.equal(preview.next.rows[1].名称, "未填写");
  assert.equal(preview.next.rows[1].金额, null); assert.equal(preview.next.rows[1].日期, null);
  assert.deepEqual(preview.next.types, dataset.types);
  assert.deepEqual(preview.next.rows, e.cleanDataset(dataset, options).rows);
  assert.equal(JSON.stringify(dataset), source);
});
test("no-op and empty datasets are stable", () => {
  assert.equal(q.previewCleaning(dataset, { trim: false, deduplicate: false, fillMissing: false }).changed, false);
  const empty = { ...dataset, rows: [] };
  assert.equal(q.auditQuality(empty, e.profileDataset(empty)).total, 0);
  assert.equal(q.previewCleaning(empty, { trim: true, deduplicate: true, fillMissing: true }).changed, false);
});
test("valid leap days and valid ISO offsets remain accepted", () => {
  assert.equal(e.isDate("2024-02-29"), true);
  assert.equal(e.isDate("2024-02-29T23:10:00+08:00"), true);
  assert.equal(e.isDate("2026-02-29"), false);
  assert.equal(e.isDate("2026-02-30T10:00:00Z"), false);
  assert.equal(e.isDate("2026-13-01"), false);
});
test("confirmed corrections recalculate quality and totals while preserving source records and exporting changes", () => {
  const sheet = { sheet: "明细", data: [["金额", "日期"], ["待核", "2026-02-30"], ["10", "2026-02-28"]] };
  const options = { header: 0, types: { 金额: "number", 日期: "date" }, trackWorksheetRows: true };
  assert.throws(() => importer.importSheet(sheet, "原表", options), /无法转为数值/u);
  const kept = importer.importSheet(sheet, "原表", { ...options, keepInvalid: true });
  assert.deepEqual(kept.rows, [{ 金额: "待核", 日期: "2026-02-30" }, { 金额: 10, 日期: "2026-02-28" }]);
  const batch = importer.appendImportSheets([{ file: "第一批.xlsx", sheet, header: 0 }, { file: "第二批.xlsx", sheet, header: 0 }], options.types, true);
  assert.equal(batch.rows[2].金额, "待核");
  assert.equal(batch.rows[2].来源位置, "明细 · 第 2 行");
  assert.deepEqual(q.auditQuality(kept, e.profileDataset(kept)).counts, { missing: 0, invalid: 2, duplicate: 0 });
  assert.match(e.dateBucket("2026-02-30", "month"), /^日期无效$/u);
  assert.match(e.dateBucket("2026-02-30T10:00:00Z", "day"), /^日期无效$/u);
  const imported = { ...dataset, columns: [...dataset.columns, "表", "行"],
    batchSourceColumns: ["表", "行"], rows: dataset.rows.map((row, index) => ({ ...row, 表: "A.xlsx", 行: `明细第${index + 2}行` })) };
  const p = e.profileDataset(imported);
  const original = JSON.stringify(imported);
  const fixes = [
    { row: 5, field: "金额", before: "非法值", after: "120.50" },
    { row: 5, field: "日期", before: "2026-02-30", after: "2026-02-28" },
    { row: 4, field: "名称", before: null, after: "=核实内容" },
  ];
  const next = q.applyQualityCorrections(imported, p, fixes);
  q.validateQualityRevision(next);
  assert.equal(JSON.stringify(imported), original);
  assert.notEqual(next.id, imported.id);
  assert.equal(next.rows[4].金额, "120.50");
  assert.deepEqual(next.qualityRevision.changes, fixes);
  assert.match(e.reportMarkdown(next, e.profileDataset(next), []), /本次修正 3 个单元格/u);
  assert.deepEqual(q.auditQuality(next, e.profileDataset(next)).counts, { missing: 2, invalid: 2, duplicate: 1 });
  const plan = { ...e.defaultPlan(p), groupBy: "名称", metric: "金额", aggregate: "sum" };
  assert.equal(e.executePlan(next, e.profileDataset(next), plan).points.find(point => point.name === "=SUM(1,2)").value, 120.5);
  const csv = e.parseCSV(e.toCSV(q.exportQualityCorrections(next)));
  assert.equal(csv.rows[0].来源位置, "明细第6行");
  assert.equal(csv.rows[2].修正值, "'=核实内容");
  assert.throws(() => q.applyQualityCorrections(imported, p, [{ ...fixes[0], after: "不是金额" }]), /有效数值/u);
  assert.throws(() => q.applyQualityCorrections(imported, p, [{ ...fixes[1], after: "2026-02-29" }]), /有效日期/u);
  assert.throws(() => q.applyQualityCorrections(imported, p, [fixes[0], fixes[0]]), /重复/u);
  assert.throws(() => q.applyQualityCorrections(imported, p, [{ ...fixes[0], field: "表", before: "A.xlsx" }]), /原记录/u);
  assert.throws(() => q.validateQualityRevision({ ...next, rows: imported.rows }), /清单不完整/u);
  const large = { ...dataset, rows: Array.from({ length: 270 }, () => ({ 名称: null, 金额: null, 日期: null })) };
  assert.deepEqual(q.auditQuality(large, e.profileDataset(large), { kind: "missing", row: 270 }).samples.map(item => item.row), [270, 270, 270]);
});
console.log(`${passed} quality audit checks passed.`);
