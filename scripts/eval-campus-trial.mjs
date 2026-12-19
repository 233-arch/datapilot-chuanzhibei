import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";

const modules = resolve("work/campus-trial-eval/runtime");
const materials = resolve("outputs/校园对账试用");
const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const pythonOptions = { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" } };
execFileSync(python, ["scripts/test-campus-trial.py"], { ...pythonOptions, stdio: "inherit" });
const organizer = (...args) => execFileSync(python, ["scripts/campus_reconcile_trial.py", ...args], pythonOptions);
organizer("generate", materials);

mkdirSync(modules, { recursive: true });
for (const name of ["data-engine", "reconcile", "reconcile-follow-up", "image-table", "content-digest", "reconcile-schema", "reconcile-review", "reconcile-rule-template"]) {
  const { outputText } = transpileModule(readFileSync(`lib/${name}.ts`, "utf8"), {
    compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ES2022 },
  });
  writeFileSync(join(modules, `${name}.mjs`), outputText.replace(/from ["']\.\/([a-z-]+)["']/g, 'from "./$1.mjs"'));
}
const load = name => import(pathToFileURL(join(modules, `${name}.mjs`)).href);
const { parseCSV } = await load("data-engine");
const { reconcileTables, reconciliationCsv } = await load("reconcile");
const { createReconcileReview, inspectReconcileReview } = await load("reconcile-review");
const { followUpCsv, verifyReplacement } = await load("reconcile-follow-up");
const { exportReconcileRuleTemplate, readReconcileRuleTemplate, resolveReconcileRuleTemplate } = await load("reconcile-rule-template");

const cases = [];
let sharedTemplate;
for (const form of ["A", "B"]) {
  const answer = join(materials, "主持人材料", `${form}_答案.json`);
  const locked = JSON.parse(readFileSync(answer, "utf8"));
  const datasets = new Map();
  for (const [name, expected] of Object.entries(locked.files)) {
    const source = readFileSync(join(materials, "参与者材料", form, name));
    assert.equal(createHash("sha256").update(source).digest("hex"), expected.sha256);
    const dataset = parseCSV(source.toString("utf8"), name, { preserveWhitespace: true });
    assert.equal(dataset.rows.length, expected.rows);
    datasets.set(name, { ...dataset, id: `${form}-${name}` });
  }
  const left = datasets.get("01_报销登记.csv");
  const right = datasets.get("02_付款流水_初版.csv");
  const revised = datasets.get("03_付款流水_修订版.csv");
  const intendedPlan = {
    keys: [{ left: "报销编号", right: "业务编号" }],
    fields: [{ left: "申报金额（元）", right: "实付金额（元）", kind: "number", tolerance: locked.tolerance }],
    trimKeys: false,
  };
  // The same row-independent template is used for both independent batches.
  sharedTemplate ??= exportReconcileRuleTemplate(intendedPlan);
  const plan = resolveReconcileRuleTemplate(await readReconcileRuleTemplate(new Blob([sharedTemplate])), left, right, []);
  assert.equal(exportReconcileRuleTemplate(plan), exportReconcileRuleTemplate(intendedPlan));
  const report = reconcileTables(left, right, plan);
  const replayed = await inspectReconcileReview(await createReconcileReview({ left, right, plan, report }));
  const initial = reconciliationCsv(report, left, right, plan);
  assert.equal(reconciliationCsv(replayed.report, replayed.left, replayed.right, replayed.plan), initial);
  const followUp = verifyReplacement(replayed.left, replayed.report, replayed.plan, revised);
  const initialPath = join(modules, `../${form}-initial.csv`);
  const retestPath = join(modules, `../${form}-retest.csv`);
  writeFileSync(initialPath, initial);
  writeFileSync(retestPath, followUpCsv(replayed.left, replayed.right, followUp, replayed.plan));

  const score = JSON.parse(organizer("score", answer, "--datapilot", initialPath, retestPath));
  for (const [stageName, count] of [["初版", 6], ["复验", 9]]) {
    const stage = score.stages[stageName];
    assert.deepEqual([stage.hits, stage.falsePositivesIncludingWrongLabels, stage.missesIncludingWrongLabels, stage.evidencePass],
      [count, 0, 0, count], JSON.stringify(stage));
  }
  cases.push({ ...score, lockedInputs: locked.files, importedSharedRuleTemplate: true, identicalExportAfterHandoff: true });
  console.log(`PASS campus trial ${form}: 6 initial, 9 retest, 15 exact evidence locators, identical handoff`);
}
writeFileSync(join(materials, "校园对账_通用核验规则模板.json"), sharedTemplate + "\n");
writeFileSync("outputs/campus-trial-engine-evaluation.json", JSON.stringify({
  checkedAt: new Date().toISOString(), scope: "合成材料与对账计算、复验、证据导出自验", humanObservations: false, cases,
}, null, 2) + "\n");
