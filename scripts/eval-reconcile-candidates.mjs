import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { transpileModule, ScriptTarget, ModuleKind } from "typescript";

const scratch = path.resolve("work/reconcile-candidate-evaluation");
mkdirSync(scratch, { recursive: true });
for (const name of ["data-engine", "reconcile"]) {
  const source = readFileSync(`lib/${name}.ts`, "utf8");
  const { outputText } = transpileModule(source, {
    compilerOptions: { target: ScriptTarget.ES2020, module: ModuleKind.ES2022 },
  });
  writeFileSync(path.join(scratch, `${name}.mjs`), outputText.replace('from "./data-engine"', 'from "./data-engine.mjs"'));
}
const load = name => import(pathToFileURL(path.join(scratch, `${name}.mjs`)).href);
const { parseCSV } = await load("data-engine");
const { rankReconcileCandidates, reconcileTables, suggestReconcileKeys } = await load("reconcile");

const filename = "scripts/fixtures/uci-online-retail-sample.csv";
const sample = readFileSync(filename, "utf8");
const left = parseCSV(sample, "UCI Online Retail", { preserveWhitespace: true });
const plan = {
  keys: [{ left: "InvoiceNo", right: "InvoiceNo" }],
  fields: [
    { left: "StockCode", right: "StockCode", kind: "text", tolerance: "0" },
    { left: "Quantity", right: "Quantity", kind: "number", tolerance: "0" },
    { left: "UnitPrice", right: "UnitPrice", kind: "number", tolerance: "0.01" },
  ],
  trimKeys: false,
};

function shuffle(records) {
  let state = 352;
  for (let i = records.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [records[i], records[j]] = [records[j], records[i]];
  }
  return records;
}

function createReference(perturbed) {
  const rows = [];
  for (const [origin, source] of left.rows.entries()) {
    if (perturbed && origin % 31 === 30) continue;
    const record = { ...source };
    if (perturbed && origin % 19 === 0) record.UnitPrice = (Number(record.UnitPrice) + 0.01).toFixed(4);
    if (perturbed && origin % 23 === 22) record.Quantity = String(Number(record.Quantity) + 1);
    if (perturbed && origin % 43 === 42) record.StockCode = null;
    rows.push({ origin, record });
    if (perturbed && origin % 67 === 66) rows.push({ origin: null, record: { ...record } });
    if (perturbed && origin % 71 === 70) rows.push({ origin: null, record: { ...record, StockCode: "SIMULATED" } });
  }
  return shuffle(rows);
}

function evaluate(reference) {
  const right = { ...left, id: "simulated-reference", rows: reference.map(entry => entry.record) };
  const report = reconcileTables(left, right, plan);
  const keySuggestions = suggestReconcileKeys(left, right);
  assert.equal(keySuggestions[0]?.left, "InvoiceNo");
  assert.equal(keySuggestions[0]?.grouped, report.items.length);
  const originals = new Set(reference.map(entry => entry.origin));
  const metrics = {
    invoices: report.items.length, referenceRows: right.rows.length, withKnownCounterpart: 0, removed: 0,
    sourceOrderTop1: 0, uniqueStockCodeCorrect: 0, top1Correct: 0, top3Correct: 0,
    tiedFirst: 0, uniqueFirstCorrect: 0, uniqueFirstWrongWithCounterpart: 0,
    uniqueFirstWithoutCounterpart: 0, noCandidatesWithoutCounterpart: 0,
    automaticallyPaired: report.pairedCount,
  };
  let example;
  let tieExample;
  for (const item of report.items) {
    assert.equal(item.status, "duplicate");
    const candidates = item.rightRows.map(row => ({ row, record: right.rows[row] }));
    for (const row of item.leftRows) {
      const record = left.rows[row];
      const ranking = rankReconcileCandidates(record, candidates, plan.fields);
      const known = originals.has(row);
      const matchedOrigin = ranking.candidates[0] && reference[ranking.candidates[0].row].origin;
      if (ranking.tiedFirst > 1) {
        metrics.tiedFirst++;
        tieExample ??= { invoice: record.InvoiceNo, leftRecord: row + 1, tiedFirst: ranking.tiedFirst };
      }
      if (!known) {
        metrics.removed++;
        if (ranking.tiedFirst === 1) metrics.uniqueFirstWithoutCounterpart++;
        if (ranking.supported === 0) metrics.noCandidatesWithoutCounterpart++;
        continue;
      }
      metrics.withKnownCounterpart++;
      if (reference[item.rightRows[0]].origin === row) metrics.sourceOrderTop1++;
      const matchingStock = candidates.filter(candidate => candidate.record.StockCode === record.StockCode);
      if (matchingStock.length === 1 && reference[matchingStock[0].row].origin === row) metrics.uniqueStockCodeCorrect++;
      if (matchedOrigin === row) metrics.top1Correct++;
      if (ranking.candidates.some(candidate => reference[candidate.row].origin === row)) metrics.top3Correct++;
      if (ranking.tiedFirst !== 1) continue;
      if (matchedOrigin !== row) { metrics.uniqueFirstWrongWithCounterpart++; continue; }
      metrics.uniqueFirstCorrect++;
      const first = ranking.candidates[0];
      if (first.withinTolerance) example ??= {
        invoice: record.InvoiceNo, leftRecord: row + 1, rightRecord: first.row + 1,
        before: record.UnitPrice, after: right.rows[first.row].UnitPrice, delta: first.fields[2].delta,
      };
    }
  }
  return { metrics, keySuggestions, example, tieExample };
}

const perturbedReference = createReference(true);
const shuffled = evaluate(createReference(false));
const perturbed = evaluate(perturbedReference);
assert.equal(shuffled.metrics.automaticallyPaired + perturbed.metrics.automaticallyPaired, 0);
assert.ok(perturbed.metrics.removed > 0 && perturbed.tieExample);
assert.ok(perturbed.metrics.top3Correct > perturbed.metrics.sourceOrderTop1);

const output = {
  checkedAt: new Date().toISOString(),
  source: {
    credit: "Daqing Chen (2015), Online Retail, UCI Machine Learning Repository, CC BY 4.0",
    doi: "https://doi.org/10.24432/C5BW33",
    originalArchiveSha256: "f5385cbb54bbebf7196389109c6b0621faab0c304e3702548165e71c84aede8b",
    sampleSha256: createHash("sha256").update(sample.replace(/\r\n/g, "\n")).digest("hex"),
    selection: "First 40 contiguous invoices with 3–100 complete product lines; InvoiceNo, StockCode, Quantity, UnitPrice only.",
  },
  scope: "Public transaction records on the baseline side. Shuffled and perturbed references are simulations with retained row identities as ground truth. No user timing or production accuracy measured.",
  baselineRows: left.rows.length, shuffled, perturbed,
};
mkdirSync("outputs", { recursive: true });
writeFileSync("outputs/retail-candidate-evaluation.json", `${JSON.stringify(output, null, 2)}\n`);
// These source columns contain numbers and product IDs only. Preserve blank and signed values for re-import.
const referenceText = [left.columns.join(","), ...perturbedReference.map(({ record }) => left.columns.map(column => record[column] ?? "").join(","))].join("\n");
writeFileSync("outputs/UCI_零售对照_模拟.csv", `${referenceText}\n`);
console.log(JSON.stringify({ shuffled, perturbed }, null, 2));
