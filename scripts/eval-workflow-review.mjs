import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { transpileModule, ScriptTarget, ModuleKind } from "typescript";

const build = resolve("work/workflow-review-eval");
const hash = createHash("sha256");
mkdirSync(build, { recursive: true });
for (const module of ["workflow-intent", "workbench", "workflow-run", "data-engine", "diagnostics",
  "knowledge", "knowledge-grounding", "knowledge-values", "knowledge-revisions"]) {
  const source = readFileSync(`lib/${module}.ts`);
  hash.update(source);
  const compiled = transpileModule(source.toString(), {
    compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ES2022 },
  }).outputText.replace(/(["'])\.\/([a-z-]+)\1/g, '"./$2.mjs"');
  writeFileSync(resolve(build, module + ".mjs"), compiled);
}
hash.update(readFileSync(new URL(import.meta.url)));
const use = name => import(pathToFileURL(resolve(build, name + ".mjs")));
const [engine, intent, workbench, diagnostics, workflow, knowledge, grounding] = await Promise.all([
  "data-engine", "workflow-intent", "workbench", "diagnostics", "workflow-run", "knowledge", "knowledge-grounding",
].map(use));

// Independent hand-scored campus scenario. Do not derive expected results from the production calculation.
const csv = `成交日,入账总额,报销金额,校区,活动类别,付款渠道,成交地区
2025-12-03,180,150,龙子湖,讲座,转账,郑州
2025-12-12,100,80,文化路,实践,现金,郑州
2025-12-24,140,110,龙子湖,实践,现金,郑州
2026-01-01,125,110,龙子湖,讲座,转账,郑州
2026-01-08,120,100,文化路,实践,现金,郑州
2026-01-21,85,72,龙子湖,讲座,转账,郑州
2026-01-29,40,38,文化路,实践,转账,郑州
2026-01-31,,12,龙子湖,实践,转账,郑州`;
const dataset = engine.parseCSV(csv, "校园项目合成评测.csv");
const profile = engine.profileDataset(dataset);
const aliases = {
  入账总额: ["流水金额", "账面收入"],
  校区: ["活动地点", "活动在哪个校区办"],
  付款渠道: ["付款方式", "现金和转账方式"],
  活动类别: ["项目门类"],
};
for (const field of profile.fields) if (aliases[field.name]) field.aliases = aliases[field.name];
const current = { start: "2026-01-01", end: "2026-01-31" };
const previous = { start: "2025-12-01", end: "2025-12-31" };
const base = { title: "入账总额 · 周期比较", date: "成交日", metric: "入账总额", dimensions: ["校区"], current, previous, knowledgeIds: [] };
const input = { profile, filters: [], contexts: [{ date: base.date, current, previous }] };
const compare = (plan, dimension) => diagnostics.comparePeriods(dataset, profile, { ...plan, dimension, filters: [] });
const cases = [];
function check(category, label, run) {
  const start = performance.now();
  try {
    const observed = run();
    cases.push({ category, label, result: "passed", milliseconds: +(performance.now() - start).toFixed(3), observed });
  } catch (error) {
    cases.push({ category, label, result: "failed", milliseconds: +(performance.now() - start).toFixed(3), error: error.message });
  }
}

for (const [question, expected] of [
  ["比较本期与基期的入账总额，按校区分解", ["校区"]],
  ["比较最新月份与上月的流水金额，按活动地点拆解", ["校区"]],
  ["对照入账总额，按活动在哪个校区办分组", ["校区"]],
  ["分析账面收入，按现金和转账方式拆解", ["付款渠道"]],
  ["比较入账总额，按项目门类和校区拆解", ["活动类别", "校区"]],
  ["核查入账总额，按现金和转账方式以及校区拆解", ["付款渠道", "校区"]],
  ["比较入账总额，按校区／付款渠道拆解", ["校区", "付款渠道"]],
  ["比较入账总额，按成交地区拆解", ["成交地区"]],
]) check("字段口径", question, () => {
  const plan = intent.localWorkflowPlan({ ...input, question });
  assert.equal(plan.metric, base.metric);
  assert.equal(plan.date, base.date);
  assert.deepEqual(plan.dimensions, expected);
  return plan.dimensions;
});

for (const [expression, start, end, from, to, delta] of [
  ["2026年1月与2025年12月", "2026-01-01", "2026-01-31", "2025-12-01", "2025-12-31", -50],
  ["2025年12月比2026年1月", "2025-12-01", "2025-12-31", "2026-01-01", "2026-01-31", 50],
  ["基期2025年12月、本期2026年1月", "2026-01-01", "2026-01-31", "2025-12-01", "2025-12-31", -50],
  ["2026-01-01至2026-01-08与2025-12-03至2025-12-12", "2026-01-01", "2026-01-08", "2025-12-03", "2025-12-12", -35],
  ["2026年1月21日至29日与2025年12月12日至24日", "2026-01-21", "2026-01-29", "2025-12-12", "2025-12-24", -115],
  ["2024年2月与2024年1月", "2024-02-01", "2024-02-29", "2024-01-01", "2024-01-31", null],
  ["2026年1月31日至31日与2025年12月3日至3日", "2026-01-31", "2026-01-31", "2025-12-03", "2025-12-03", null],
  ["2026/1和2025/12", "2026-01-01", "2026-01-31", "2025-12-01", "2025-12-31", -50],
]) check("周期与核算", expression, () => {
  const plan = intent.localWorkflowPlan({ ...input, question: `比较${expression}的入账总额，按校区拆解` });
  assert.deepEqual([plan.current.start, plan.current.end, plan.previous.start, plan.previous.end], [start, end, from, to]);
  const comparison = { dimension: "校区", result: compare(plan, "校区") };
  const outcome = workflow.workflowOutcome([comparison]);
  assert.equal(outcome.comparable ? outcome.total.delta : null, delta);
  if (delta === null) {
    assert.deepEqual(outcome.changes, []);
    const report = workflow.workflowMarkdown(plan, [], profile, [comparison], null, [], [], dataset);
    assert.doesNotMatch(report, /贡献差额|\[delta\]|\[growth\]/u);
    assert.match(report, /暂不判断变化/u);
  }
  return { actualDelta: delta, currentRows: outcome.total.currentRows, previousRows: outcome.total.previousRows };
});

const leapBase = { ...base, current: { start: "2024-02-03", end: "2024-02-29" }, previous: { start: "2024-01-03", end: "2024-01-29" } };
for (const [label, run] of [
  ["改按付款方式", () => assert.deepEqual(intent.continueWorkflow(base, "改按付款方式", profile).dimensions, ["付款渠道"])],
  ["再加上项目门类", () => assert.deepEqual(intent.continueWorkflow(base, "再加上项目门类", profile).dimensions, ["校区", "活动类别"])],
  ["指标改为报销金额合计", () => assert.equal(compare(intent.continueWorkflow(base, "指标改为报销金额合计", profile), "校区").delta, -8)],
  ["改为同比保留指标并校正闰日", () => {
    const revised = intent.continueWorkflow(leapBase, "改为同比", profile);
    assert.deepEqual(revised.previous, { start: "2023-02-03", end: "2023-02-28" });
    assert.equal(revised.metric, base.metric);
    assert.deepEqual(revised.current, leapBase.current);
  }],
  ["追问指定跨年周期", () => {
    const revised = intent.continueWorkflow(base, "周期改为2026年1月1日至8日与2025年12月3日至12日", profile);
    assert.equal(compare(revised, "校区").delta, -35);
  }],
  ["连续换指标与分组仍保留已选日期", () => {
    const a = intent.continueWorkflow(base, "改看报销金额", profile);
    const b = intent.continueWorkflow(a, "改按项目门类", profile);
    assert.deepEqual([b.metric, b.current, b.dimensions], ["报销金额", current, ["活动类别"]]);
    assert.deepEqual(b.previous, previous);
  }],
  ["跨口径调整清除旧引用", () => {
    assert.deepEqual(intent.continueWorkflow({ ...base, knowledgeIds: ["rule-A"] }, "改看报销金额", profile).knowledgeIds, []);
  }],
  ["保存后仍能恢复上一步口径", () => {
    const plan = intent.continueWorkflow(base, "改按项目门类", profile);
    const saved = JSON.parse(JSON.stringify({ question: "原问题", plan, history: [{ question: "原问题", plan: base }] }));
    assert.deepEqual(workbench.restoreWorkflow(saved, profile).history[0].plan, base);
  }],
]) check("连续追问", label, run);

for (const [question, type, expected] of [
  ["比较2025年2月29日至29日与2025年1月1日至1日的入账总额，按校区拆解", "initial", /日历/u],
  ["比较2026年1月1日至20日与2026年1月12日至31日的入账总额，按校区拆解", "initial", /不重叠/u],
  ["比较入账总额，按校区和活动地点拆解", "initial", /不同/u],
  ["比较入账总额，按校区和车辆归属拆解", "initial", /字段全名/u],
  ["比较入账总额，按校区拆解，只看文化路", "initial", /联动筛选|全局筛选/u],
  ["改按校区，排除异常", "next", /字段全名/u],
  ["改看利润率", "next", /字段全名/u],
  ["只看龙子湖", "next", /联动筛选/u],
]) check("需确认或拒绝", question, () => {
  assert.throws(() => type === "initial" ? intent.localWorkflowPlan({ ...input, question }) :
    intent.continueWorkflow(base, question, profile), expected);
  return { paused: true };
});

const rules = [
  { id: "trip-25", title: "校内活动补贴", version: "2025", source: "合成手册", text: "报名材料提交后须在5个工作日内审核。每次活动交通补贴上限为80元。" },
  { id: "trip-26", title: "校内活动补贴", version: "2026", source: "合成手册", text: "报名材料提交后须在3个工作日内审核。每次活动交通补贴上限为100元。" },
];
const ruleIndex = knowledge.createKnowledgeIndex(rules);
const snippets = ruleIndex.search("活动交通补贴审核").map(knowledge.knowledgeSource);
const older = snippets.find(rule => rule.version === "2025");
const newer = snippets.find(rule => rule.version === "2026");
const claim = (source, index, statement = knowledge.sourceQuotes(source)[index]) => ({ id: source.id, quoteIndex: index, statement });
for (const [label, requested, claims, status, count] of [
  ["新版审核时限引用原文", "answered", [claim(newer, 0)], "answered", 1],
  ["旧版补贴上限引用原文", "answered", [claim(older, 1)], "answered", 1],
  ["对照两版相互冲突的补贴金额", "conflict", [claim(older, 1), claim(newer, 1)], "conflict", 2],
  ["单一版本不能成立为版本冲突", "conflict", [claim(older, 1)], "insufficient", 0],
  ["新版引用中的金额被写成旧版金额", "answered", [claim(newer, 1, "每次活动交通补贴上限为80元。")], "insufficient", 0],
  ["审核日期被写成没有出处的天数", "answered", [claim(newer, 0, "报名材料提交后须在9个工作日内审核。")], "insufficient", 0],
  ["问题无依据且模型返回空声明", "insufficient", [], "insufficient", 0],
  ["引用不存在的原文序号", "answered", [claim(newer, 90, "审核需要3个工作日。")], null, 0],
]) check("引用校验", label, () => {
  const review = () => grounding.reviewKnowledgeSelection({ status: requested, claims }, snippets);
  if (!status) {
    assert.throws(review, /不存在的原文序号/u);
    return { invalidCitationRejected: true };
  }
  const answer = review();
  assert.equal(answer.status, status);
  assert.equal(answer.citations.length, count);
  return { status: answer.status, citations: answer.citations.length, withheld: answer.review.withheld };
});

const categories = [...new Set(cases.map(item => item.category))].map(category => {
  const group = cases.filter(item => item.category === category);
  return { category, passed: group.filter(item => item.result === "passed").length, total: group.length };
});
const failed = cases.filter(item => item.result === "failed");
const suggested = intent.suggestChangeBreakdown({ ...input, question: "为什么流水金额下降？" });
assert.deepEqual(suggested.dimensions, ["校区", "活动类别", "付款渠道"]);
assert.equal(compare(suggested, "校区").delta, -50);
assert.equal(intent.suggestChangeBreakdown({ ...input, question: "为什么今年流水金额下降？" }), null);
const report = { checkedAt: new Date().toISOString(), sourceFingerprint: hash.digest("hex"), fixture: "人工标注合成案例",
  scope: "本机计划解析、周期核算、连续追问和结构化引用核对。没有调用大模型。", total: cases.length,
  passed: cases.length - failed.length, categories, cases };
mkdirSync("outputs", { recursive: true });
writeFileSync("outputs/workflow-review-evaluation.json", JSON.stringify(report, null, 2) + "\n");
console.table(categories);
if (failed.length) {
  for (const row of failed) console.error(`${row.category} · ${row.label}\n${row.error}`);
  process.exitCode = 1;
}
