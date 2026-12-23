import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { transpileModule, ScriptTarget, ModuleKind } from "typescript";
import { pathToFileURL } from "node:url";
import path from "node:path";
const out = path.resolve("work/intelligence-tests");
mkdirSync(out, { recursive: true });
for (const name of [
  "data-engine",
  "business-rules",
  "diagnostics",
  "workbench",
  "knowledge",
  "knowledge-semantic",
  "knowledge-values",
  "knowledge-revisions",
  "knowledge-grounding",
  "workspace-tools",
  "dashboard",
  "model-tool",
  "agent",
  "workflow-intent",
  "workflow-model",
  "knowledge-model",
  "assistant-guard",
  "workflow-run",
  "explainer",
]) {
  const code = transpileModule(readFileSync(`lib/${name}.ts`, "utf8"), {
    compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ES2022 },
  }).outputText.replace(/(["'])\.\/([a-z-]+)\1/g, '"./$2.mjs"');
  writeFileSync(path.join(out, name + ".mjs"), code);
}
const use = (n) => import(pathToFileURL(path.join(out, n + ".mjs")));
const [grounding, values, intent, revisions] = await Promise.all([use("knowledge-grounding"), use("knowledge-values"), use("workflow-intent"), use("knowledge-revisions")]);
const [e, d, w, k, t, m, wm, km, g, r] = await Promise.all(
  [
    "data-engine",
    "diagnostics",
    "workbench",
    "knowledge",
    "workspace-tools",
    "model-tool",
    "workflow-model",
    "knowledge-model",
    "assistant-guard",
    "workflow-run",
  ].map(use),
);
const dataset = e.parseCSV(readFileSync("docs/samples/innovation.csv", "utf8")),
  profile = e.profileDataset(dataset);
const plan = {
  title: "两期销售额",
  date: "日期",
  metric: "销售额",
  dimensions: ["地区", "产品类别"],
  current: { start: "2026-02-01", end: "2026-02-28" },
  previous: { start: "2026-01-01", end: "2026-01-31" },
  knowledgeIds: [],
};
const saved = {
  id: "margin",
  name: "利润率",
  numerator: "利润",
  denominator: "销售额",
  kind: "ratio",
  percent: true,
  unit: "",
  description: "完整记录合计比率",
};
const docs = [
  {
    id: "margin",
    title: "利润率定义",
    text: "总体利润率使用利润合计除以销售额合计，不平均每行比率。缺失记录成对排除，分母零时不计算。",
    version: "1",
    source: "试验定义",
  },
  {
    id: "order",
    title: "客单价定义",
    text: "客单价使用销售额合计除以订单编号的去重数量，同一订单金额按行合计而编号只计一次。",
    version: "1",
    source: "试验定义",
  },
  {
    id: "refund",
    title: "退款业务规则",
    text: "收入应扣除退款金额，已经成功退款的订单不计入订单数量。退款以实际入账日为准。",
    version: "1",
    source: "试验定义",
  },
];
let count = 0;
async function test(name, fn) {
  await fn();
  count++;
  console.log("PASS " + name);
}
await test("Diagnostic persistence preserves custom periods and ratio fields", () => {
  const state = {
    ...w.defaultDiagnostic(dataset, profile),
    current: plan.current,
    previous: plan.previous,
    numerator: "利润",
    denominator: "销售额",
    percent: false,
  };
  assert.deepEqual(
    w.restoreDiagnostic(JSON.parse(JSON.stringify(state)), dataset, profile),
    state,
  );
});
await test("Dataset changes cannot restore another workspace's metrics or knowledge", () => {
  const old = {
    ...t.defaultTools(dataset, profile),
    metrics: [saved],
    documents: docs,
  };
  const next = { ...dataset, id: "different" };
  assert.deepEqual(
    t.restoreTools(old, next, profile),
    t.defaultTools(next, profile),
  );
});
await test("Legacy workspaces receive valid defaults without inventing user documents", () => {
  const state = t.restoreTools(undefined, dataset, profile);
  assert.equal(state.documents.length, 0);
  assert.equal(state.metrics.length, 0);
  assert.equal(state.diagnostic.date, "日期");
});
await test("Invalid persisted knowledge does not discard valid saved metric definitions", () => {
  const state = t.restoreTools(
    {
      ...t.defaultTools(dataset, profile),
      metrics: [saved],
      documents: [{ execute: "x" }],
    },
    dataset,
    profile,
  );
  assert.deepEqual(state.metrics, [saved]);
  assert.deepEqual(state.documents, []);
});
await test("Metric formulas reject invented and nonnumeric numerator fields", () => {
  for (const numerator of ["不存在", "地区"])
    assert.throws(() => w.validateMetric({ ...saved, numerator }, profile));
  assert.throws(() =>
    w.validateMetric({ ...saved, denominator: "地区" }, profile),
  );
});
await test("Metric names and workspace metric counts are bounded", () => {
  assert.throws(() =>
    w.saveMetric([saved], { ...saved, id: "other" }, profile),
  );
  const full = Array.from({ length: 12 }, (_, i) => ({
    ...saved,
    id: String(i),
    name: "指标" + i,
  }));
  assert.throws(() =>
    w.saveMetric(full, { ...saved, id: "extra", name: "extra" }, profile),
  );
});
await test("Saved formulas recompute on actual scope with paired missing-row semantics", () => {
  assert.equal(w.metricValue(dataset, saved).value, 0.1);
  const scope = e.filterDataset(
    dataset,
    [{ field: "地区", operator: "eq", value: "华东" }],
    profile,
  );
  assert.equal(w.metricValue(scope, saved).numerator, 50);
  assert.equal(w.metricValue(scope, saved).denominator, 500);
});
await test("Workflow plans reject invented fields, numeric dimensions and duplicate dimensions", () => {
  for (const patch of [
    { metric: "未知" },
    { dimensions: ["销售额"] },
    { dimensions: ["地区", "地区"] },
    { dimensions: [] },
  ])
    assert.throws(() => w.validateWorkflowPlan({ ...plan, ...patch }, profile));
});
await test("Workflow plans reject impossible days, reversed periods and overlap", () => {
  for (const current of [
    { start: "2026-02-30", end: "2026-03-01" },
    { start: "2026-03-01", end: "2026-02-01" },
    { start: "2026-01-02", end: "2026-02-28" },
  ])
    assert.throws(() => w.validateWorkflowPlan({ ...plan, current }, profile));
});
await test("Workflow citations and tool permissions cannot be invented", () => {
  assert.throws(() =>
    w.validateWorkflowPlan({ ...plan, knowledgeIds: ["fake"] }, profile, [
      "valid",
    ]),
  );
  assert.throws(() =>
    w.validateWorkflowPlan({ ...plan, execute: "delete" }, profile),
  );
});
await test("Restored workflow keeps a valid plan and refuses corrupt field references", () => {
  assert.deepEqual(w.restoreWorkflow({ question: "对比", plan }, profile), {
    question: "对比",
    plan,
  });
  assert.equal(
    w.restoreWorkflow(
      { question: "对比", plan: { ...plan, date: "unknown" } },
      profile,
    ).plan,
    null,
  );
});
await test("Document splitting bounds chunks and gives reproducible document references", () => {
  const long = { ...docs[0], text: "利润定义。".repeat(1000) };
  const snippets = k.splitDocuments([long]);
  assert.ok(snippets.length > 1);
  assert.ok(snippets.every((s) => s.text.length <= 900));
  assert.equal(new Set(snippets.map((s) => s.id)).size, snippets.length);
  assert.deepEqual(k.splitDocuments([long]), snippets);
});
await test("Section retrieval ranks the relevant definition first", () => {
  for (const [q, id] of [
    ["利润率如何计算", "margin"],
    ["客单价和订单去重", "order"],
    ["退款订单如何处理", "refund"],
  ])
    assert.equal(k.retrieveKnowledge(q, docs)[0]?.documentId, id);
});
await test("Heading index separates topics without adding text to citable passages", () => {
  const handout = { ...docs[0], title: "统计手册", text: "## 利润率（经营收益率）\n\n分子以共同有效记录的利润合计计算。\n\n## 准时送达\n目标为 98.5%。迟到不得视为准时。" };
  const result = k.createKnowledgeIndex([handout]).search("经营收益率");
  assert.equal(result[0].section, "利润率（经营收益率）");
  assert.equal(result[0].text, "分子以共同有效记录的利润合计计算。");
  assert.deepEqual(k.snippetSchema.parse(k.knowledgeSource(result[0])), k.knowledgeSource(result[0]));
  const quotes = k.sourceQuotes(k.splitDocuments([handout])[1]);
  assert.equal(quotes[0], "目标为 98.5%。");
  assert.equal(quotes[1], "迟到不得视为准时。");
  assert.equal(k.createKnowledgeIndex([handout]).search("９８．５％")[0].section, "准时送达");
});
await test("Version scope isolates sources and edited or legacy citations cannot silently resolve", () => {
  const newer = { ...docs[2], id: "refund-v2", version: "2", text: "净收入不扣除退款金额。" };
  const index = k.createKnowledgeIndex([docs[2], newer]);
  assert.equal(index.search("收入是否扣除退款").length, 2);
  assert.equal(index.search("净收入是否扣除退款？这两份规则有冲突吗？").length, 2);
  const scoped = index.search("收入是否扣除退款", { documentId: newer.id });
  assert.equal(scoped.length, 1);
  assert.equal(scoped[0].version, "2");
  assert.notEqual(scoped[0].id, `${newer.id}:1`);
  assert.notEqual(scoped[0].id, k.splitDocuments([{ ...newer, text: "净收入须扣除退款金额。" }])[0].id);
});
await test("No-overlap questions return no context instead of an invented source", () => {
  assert.deepEqual(k.retrieveKnowledge("火星赤道直径多少公里", docs), []);
  assert.deepEqual(k.retrieveKnowledge("利润率", []), []);
});
await test("Version comparison retains exact quotes and retrieves the aligned counterpart", () => {
  const query = "财务审核通过后几个工作日安排汇款？";
  const corpus = k.splitDocuments(k.starterKnowledge);
  const anchor = corpus.find(source => source.version === "2026" && source.section === "报销到账");
  const changes = revisions.compareKnowledgeRevisions(query, corpus, new Set([anchor.id]));
  assert.equal(changes.length, 1);
  const [change] = changes;
  assert.equal(change.kind, "value");
  assert.deepEqual([change.before.fact.label, change.after.fact.label], ["≤10 工作日", "≤7 工作日"]);
  assert.equal(change.after.quote, k.sourceQuotes(anchor)[change.after.quoteIndex]);
  const report = revisions.knowledgeRevisionMarkdown(query, changes);
  assert.ok(report.includes(`> ${change.before.quote}`));
  assert.ok(report.includes(`> ${change.after.quote}`));
  assert.ok(report.includes(change.after.source.id));
  assert.deepEqual(revisions.compareKnowledgeRevisions(query, corpus, new Set(["unrelated"])), []);
});
function compareRules(first, second, versions = ["2025", "2026"]) {
  const snippets = k.splitDocuments([first, second].map((text, index) => ({
    id: `revision-${index}`, title: "收入核查规则", version: versions[index], source: "合成验证样例", text: `## 账户核查\n${text}`,
  })));
  return { snippets, changes: revisions.compareKnowledgeRevisions("核对阈值与退款规则", snippets) };
}
await test("Scope conditions and normalized units avoid false changes, while a strict threshold change is visible", () => {
  const bound = compareRules("金额差额绝对值 <= 0.01元。", "金额差额绝对值小于0.010元。").changes;
  assert.equal(bound.length, 1);
  assert.equal(bound[0].kind, "bound");
  assert.deepEqual([bound[0].before.fact.label, bound[0].after.fact.label], ["≤0.01 元", "<0.01 元"]);
  assert.deepEqual(compareRules("普通账户额度不超过1万元。", "普通账户额度不超过10000元。").changes, []);
  assert.deepEqual(compareRules("企业账户额度不超过1万元。", "个人账户额度不超过2万元。").changes, []);
  assert.deepEqual(compareRules("企业账户额度不超过1万元。", "企业账户额度不超过2万元。", ["v2026", "2026版"]).changes, []);
});
await test("Citations and manual review expose exact rule inversions even without numeric values", () => {
  const { snippets, changes } = compareRules("净收入必须扣除退款金额。", "净收入不应当扣除退款金额。");
  assert.equal(changes[0].kind, "rule");
  const statement = "净收入不应当扣除退款金额。";
  assert.deepEqual(grounding.reviewStatementAgainstSource(statement, snippets[0]), { status: "contradiction", quote: "净收入必须扣除退款金额。" });
  const answer = grounding.reviewKnowledgeSelection({ status: "answered", claims: [{ id: snippets[0].id, quoteIndex: 0, statement }] }, snippets);
  assert.equal(answer.status, "insufficient");
  assert.equal(answer.review.withheld, 1);
  assert.equal(answer.citations.length, 0);
  assert.deepEqual(compareRules("净收入必须扣除企业账户退款金额。", "净收入不应当扣除个人账户退款金额。").changes, []);
});

await test("A universal prohibition overlaps a required successful-refund deduction", () => {
  const before = "本手册中的净收入须扣除已成功退款的款项。";
  const after = "本手册的新版本规定净收入不扣除任何退款金额，已成功退款的订单也完全计入净收入。";
  const { changes, snippets } = compareRules(before, after);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, "rule");
  assert.equal(changes[0].overlap, "已成功退款金额");
  assert.deepEqual([changes[0].before.quote, changes[0].after.quote], [before, after]);
  assert.deepEqual(revisions.compareKnowledgeRevisions("退款失败时两版规则是否相同？", snippets), []);
  assert.deepEqual(compareRules(before, "净收入不扣除全部退款金额。").changes, []);
  assert.deepEqual(compareRules(before, "净收入不扣除任何退款金额，但已成功退款须单独处理。").changes, []);
  assert.deepEqual(compareRules(before, "企业净收入不扣除任何退款金额。").changes, []);
  assert.deepEqual(compareRules(before, "净收入不扣除退款金额。").changes, []);
});

await test("An explicit comparison of a verified pair needs no provider request and cites both originals", async () => {
  const before = "本手册规定营业收入应扣除已成功退款的金额。";
  const after = "营业收入不得扣除任何退款金额。";
  const { snippets } = compareRules(before, after);
  const result = await km.answerKnowledge({ question: "营业收入是否扣除退款？这两版有冲突吗？", snippets }, {}, undefined, () => {
    assert.fail("The approved sources already supply the complete comparison");
  });
  assert.equal(result.mode, "local");
  assert.equal(result.status, "conflict");
  assert.deepEqual(result.citations.map(citation => citation.quote), [before, after]);
});
await test("Knowledge documents reject oversized text, repeated IDs and executable extras", () => {
  assert.throws(() => k.validateDocuments([docs[0], docs[0]]));
  assert.throws(() =>
    k.validateDocuments([{ ...docs[0], text: "a".repeat(24001) }]),
  );
  assert.throws(() => k.validateDocuments([{ ...docs[0], script: "x" }]));
});
await test("Answer citations match exact text and unique source references", () => {
  const snippets = k.splitDocuments(docs),
    c = { id: snippets[0].id, quote: "利润合计除以销售额合计" };
  assert.equal(
    k.validateKnowledgeAnswer(
      { status: "answered", answer: "按合计比率计算。", citations: [c] },
      snippets,
    ).status,
    "answered",
  );
  const quotes = k.sourceQuotes(snippets[0]);
  assert.ok(quotes.length >= 2);
  assert.equal(
    k.validateKnowledgeAnswer(
      {
        status: "answered",
        answer: "test",
        citations: quotes
          .slice(0, 2)
          .map((quote, quoteIndex) => ({
            id: snippets[0].id,
            quote,
            quoteIndex,
          })),
      },
      snippets,
    ).citations.length,
    2,
  );
  for (const citations of [
    [],
    [{ ...c, id: "fake" }],
    [{ ...c, quote: "利润率永远等于百分之十" }],
    [c, c],
  ])
    assert.throws(() =>
      k.validateKnowledgeAnswer(
        { status: "answered", answer: "test", citations },
        snippets,
      ),
    );
});
await test("Conflicting definitions require two sources and cannot silently pick a version", () => {
  const snippets = k.splitDocuments(docs),
    a = {
      status: "conflict",
      answer: "两种定义不一致，需要确认适用版本。",
      citations: [{ id: snippets[0].id, quote: "利润合计除以销售额合计" }],
    };
  assert.throws(() => k.validateKnowledgeAnswer(a, snippets));
});
await test("Knowledge quantities preserve units, dates, signed values and decimal precision", () => {
  const markers = values.extractKnowledgeValues("2026年版，2026-01-02 的费率为 .750％，金额为人民币1.250万元，需三至五个工作日，差额为负两元。");
  assert.deepEqual(markers.map(({kind, value, unit}) => [kind, value, unit]), [
    ["version", "2026", ""], ["date", "2026-01-02", ""], ["quantity", "0.75", "%"],
    ["quantity", "12500", "元"], ["quantity", "3~5", "工作日"], ["quantity", "-2", "元"],
  ]);
  assert.ok(values.matchesKnowledgeValues(markers, "2026年1月2日，费率百分之零点七五，金额¥12,500，3–5工作日，差额-2.0元。", "2026"));
  assert.equal(values.matchesKnowledgeValues(markers, "2026年1月2日，费率0.75%，金额$12,500，3–5工作日，差额-2元。", "2026"), false);
  assert.equal(values.matchesKnowledgeValues(values.extractKnowledgeValues("0.75%"), "费率是 0.75。", "2026"), false);
  assert.equal(values.matchesKnowledgeValues(values.extractKnowledgeValues("3至5天"), "需3个工作日，最多5个工作日。", "2026"), false);
  assert.equal(values.matchesKnowledgeValues(values.extractKnowledgeValues("至少7个工作日"), "7个工作日内到账。", "2026"), false);
  assert.equal(values.matchesKnowledgeValues(values.extractKnowledgeValues("高于0.75%"), "缺失率不得超过0.75%。", "2026"), false);
  assert.ok(values.matchesKnowledgeValues(values.extractKnowledgeValues("最多人民币1.25万元"), "退款金额上限为12,500元。", "2026"));
  assert.ok(values.matchesKnowledgeValues(values.extractKnowledgeValues("第二版为 USD 15"), "需支付15美元。", "2"));
  assert.equal(values.matchesKnowledgeValues(values.extractKnowledgeValues("第一版为 USD 15"), "需支付15美元。", "2"), false);
  const hours = "暑期开放时段为08:00至22:00。";
  assert.deepEqual(values.extractKnowledgeValues(hours).map(({ kind, value }) => [kind, value]), [["clock", "08:00~22:00"]]);
  assert.ok(values.matchesKnowledgeValues(values.extractKnowledgeValues("开放时间为8:00–22:00。"), hours, "2026"));
  assert.equal(values.matchesKnowledgeValues(values.extractKnowledgeValues("开放时间为22:00至08:00。"), hours, "2026"), false);
  assert.ok(values.matchesKnowledgeValues(values.extractKnowledgeValues("闭馆时间为22:00。"), hours, "2026"));
  assert.equal(values.matchesKnowledgeValues(values.extractKnowledgeValues("闭馆时间为08:00。"), hours, "2026"), false);
  assert.ok(values.matchesKnowledgeValues(values.extractKnowledgeValues("８：００开馆。"), hours, "2026"));
  assert.equal(values.matchesKnowledgeValues(values.extractKnowledgeValues("闭馆时间为22:00。"), "停馆时段为08:00至22:00。", "2026"), false);
  assert.equal(values.matchesKnowledgeValues(values.extractKnowledgeValues("18:00后提交。"), "材料应在18:00前提交。", "2026"), false);
});
await test("Version-specific statements cannot borrow a number from a different quote or year", () => {
  const handbook = (id, version, text) => ({ id, title: "活动经费规则", source: "合成手册", version, text });
  const [old, current] = k.splitDocuments([
    handbook("rules-25", "2025", "审核通过后十个工作日内到账。部分项目的材料补交期限为七个工作日。"),
    handbook("rules-26", "2026", "审核通过后七个工作日内到账。"),
  ]);
  const claim = (statement, source, quoteIndex = 0) => ({ statement, id: source.id, quoteIndex });
  const result = grounding.reviewKnowledgeSelection({ status: "answered", claims: [
    claim("2025 版在7个工作日内到账。", old),
    claim("2025 版在7个工作日内到账。", current),
    claim("2026 版在7天内到账。", current),
    claim("2026 版在7个工作日内到账。", current),
  ] }, [old, current]);
  assert.equal(result.status, "answered");
  assert.equal(result.review.withheld, 3);
  assert.deepEqual(result.review.claims.map(item => [item.id, item.valuesChecked]), [[current.id, 2]]);
  assert.equal(grounding.reviewStatementAgainstSource("2025版在7个工作日内到账。", current).status, "mismatch");
  assert.equal(grounding.reviewStatementAgainstSource("2025版在10个工作日内到账。", old).status, "matched");
  assert.equal(grounding.reviewStatementAgainstSource("审批后到账。", old).status, "no-quantities");
  assert.ok(!result.answer.includes("2025"));
  assert.deepEqual(grounding.validateGroundedKnowledgeResponse(result, [old, current]), result);
  assert.throws(() => grounding.validateGroundedKnowledgeResponse({ ...result, answer: "2025版在7天内到账。" }, [old, current]));
  const conflict = grounding.reviewKnowledgeSelection({ status: "conflict", claims: [
    claim("2025 版在10个工作日内到账。", old),
    claim("2026 版在七个工作日内到账。", current),
  ] }, [old, current]);
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.citations.length, 2);
  const oneSided = grounding.reviewKnowledgeSelection({ status: "conflict", claims: [claim("2025版在10个工作日内到账。", old)] }, [old, current]);
  assert.equal(oneSided.status, "insufficient");
  assert.equal(oneSided.review.withheld, 1);
});
await test("Source drill-through preserves filters and both period boundaries", () => {
  const source = r.workflowSource(
    dataset,
    profile,
    [{ field: "地区", operator: "eq", value: "华东" }],
    plan,
    "产品类别",
    "current",
    "配件",
  );
  assert.equal(source.rows.length, 1);
  assert.equal(source.rows[0].销售额, "140");
  assert.equal(dataset.rows.length, 8);
});
await test("Equal calendar previews preserve dates, dimensions, and original plan across leap days", () => {
  const original = { ...plan, previous: { start: "2024-02-28", end: "2024-03-01" },
    current: { start: "2024-03-05", end: "2024-03-06" }, knowledgeIds: ["margin"] };
  const aligned = intent.continueWorkflow(original, "对齐天数", profile);
  const baseline = { before: 31, now: 25, days: 25, delta: -33720 };
  const current = { previousRows: 175, currentRows: 175, delta: 32093 };
  assert.match(r.alignmentNote(baseline, current), /-33,720.*[+]32,093.*方向/);
  assert.doesNotMatch(r.alignmentNote(baseline, { ...current, delta: 0 }), /方向/);
  assert.match(r.alignmentNote(baseline, { ...current, previousRows: 0 }), /不足/);
  assert.equal(aligned.previous.end, "2024-02-29");
  assert.equal(original.previous.end, "2024-03-01");
  assert.deepEqual(aligned.dimensions, original.dimensions);
  assert.deepEqual(aligned.knowledgeIds, []);
  assert.equal(intent.alignmentWindow(aligned), null);
  assert.throws(() => intent.continueWorkflow(aligned, "对齐天数", profile), /已经等长/);
  assert.equal(intent.alignmentWindow({previous: original.current, current: original.previous}).current.end, "2024-02-29");
});
await test("The retail sample changes direction only after equal-window recalculation", () => {
  const data = e.makeDemo(), fields = e.profileDataset(data);
  const original = { ...plan, dimensions: ["地区", "渠道"],
    previous: { start: "2026-08-01", end: "2026-08-31" },
    current: { start: "2026-09-01", end: "2026-09-25" } };
  const compare = input => d.comparePeriods(data, fields, { ...input, dimension: "地区", filters: [] });
  const first = compare(original);
  const aligned = intent.continueWorkflow(original, "对齐天数", fields);
  const next = compare(aligned);
  assert.deepEqual([first.previousRows, first.currentRows, first.delta], [217, 175, -33720]);
  assert.deepEqual([next.previousRows, next.currentRows, next.delta], [175, 175, 32093]);
  const baseline = { ...intent.alignmentWindow(original), delta: first.delta };
  const report = r.workflowMarkdown(aligned, [], fields, [{ dimension: "地区", result: next }], null, [], [], data, baseline);
  assert.ok(report.includes(r.alignmentNote(baseline, next)));
  assert.equal(compare(original).delta, first.delta);
});
await test("Period review reconciles included rows, excluded values and invalid dates under filters", () => {
  const row = (日期, 销售额, 地区 = "华东") => ({ ...dataset.rows[0], 日期, 销售额, 地区 });
  const sample = { ...dataset, rows: [
    row("2026-01-01", "10"), row("2026-01-02", "20"), row("2026-02-01", "25"),
    row("2026-02-02", null), row("2026-01-03", "错误"), row("无日期", "400"),
    row("2026-03-02", null), row("2026-02-02", "500", "华南"), row("无日期", "20", "华南"),
  ] };
  const filters = [{ field: "地区", operator: "eq", value: "华东" }];
  const dimension = "地区";
  const result = d.comparePeriods(sample, profile, { ...plan, dimension, filters });
  const inspect = period => r.workflowSource(sample, profile, filters, plan, dimension, period).rows;
  assert.deepEqual(inspect("both"), sample.rows.slice(0, 3));
  assert.equal(inspect("current").length, result.currentRows);
  assert.equal(inspect("previous").length, result.previousRows);
  assert.equal(inspect("invalidMetric").length, result.excluded);
  assert.equal(inspect("invalidDate").length, result.missingDates);
  assert.deepEqual(inspect("invalidMetric"), sample.rows.slice(3, 5));
  assert.deepEqual(inspect("invalidDate"), [sample.rows[5]]);
  const review = r.periodBreakdown(result);
  assert.deepEqual(review.rows.map(item => item.delta), [-5, -1, 10]);
  const report = r.workflowMarkdown(plan, filters, profile, [{ dimension, result }], null, [], [], sample);
  assert.ok(report.includes(review.observation));
  assert.ok(report.includes("|每条均值|15|25|+10|"));
});
await test("Empty periods do not imply zero averages, and small differences stay visible", () => {
  const result = { current: 0, currentRows: 1, previous: 0, previousRows: 0 };
  const rows = r.periodBreakdown(result).rows;
  assert.equal(rows[0].base, null);
  assert.equal(rows[2].now, 0);
  assert.equal(rows[2].delta, null);
  assert.equal(r.comparisonValue(-0, true), "0");
  assert.equal(r.comparisonValue(null), "—");
  assert.equal(r.comparisonValue(-0.0001, true), "-1.00e-4");
  assert.equal(r.periodBreakdown({ ...result, previousRows: 2, previous: -20 }).rows[2].delta, 10);
});
await test("Multi-dimension facts use distinct references and each reconciles to the same total", () => {
  const comparisons = plan.dimensions.map((dimension) => ({
    dimension,
    result: d.comparePeriods(dataset, profile, {
      ...plan,
      dimension,
      filters: [],
    }),
  }));
  for (const c of comparisons)
    assert.equal(
      c.result.groups.reduce((n, g) => n + g.delta, 0),
      3990,
    );
  const facts = r.workflowFacts(comparisons);
  assert.equal(new Set(facts.map((f) => f.id)).size, facts.length);
  assert.ok(facts.length <= 20);
  const report = r.workflowMarkdown(
    plan,
    [],
    profile,
    comparisons,
    null,
    [],
    [saved],
    dataset,
  );
  assert.ok(report.includes("3990"));
  assert.ok(report.includes("## 本机计算证据\n- [current]"));
  assert.ok(!report.includes("AI 选取的计算证据"));
  assert.ok(!report.includes("参考的业务定义"));
  assert.ok(report.includes("不同维度的分解不能相加"));
  assert.ok(report.includes("利润率"));
});

await test("Local field review preserves periods and filter scope, and only confirmed fields enter the report", () => {
  const input = {
    question: "比较两期销售额，按地区和买家如何下单拆解，保留当前筛选",
    profile,
    filters: [{ field: "地区", operator: "eq", value: "华东" }],
    contexts: [{ date: plan.date, current: plan.current, previous: plan.previous }],
  };
  const draft = intent.localDimensionDraft(input);
  assert.ok(draft);
  assert.deepEqual(draft.dimensions, []);
  assert.equal(draft.metric, "销售额");
  assert.deepEqual([draft.current, draft.previous], [plan.current, plan.previous]);
  assert.throws(() => w.validateWorkflowPlan(draft, profile));
  assert.throws(() => intent.localDimensionDraft({ ...input, question: "比较两期销售额，只看华南，按买家如何下单拆解" }), /全局筛选/);
  const reviewed = w.validateWorkflowPlan({
    ...draft,
    dimensions: ["地区", "渠道"],
    groupConfirmations: [
      { phrase: "地区", field: "地区" },
      { phrase: "买家如何下单 <测试>", field: "渠道", modelField: "产品类别", dictionaryField: "渠道" },
    ],
  }, profile);
  assert.deepEqual(w.restoreWorkflow({ question: input.question, plan: reviewed }, profile).plan, reviewed);
  assert.throws(() => w.validateWorkflowPlan({ ...reviewed, dimensions: ["地区", "产品类别"] }, profile), /分组与当前计划不一致/);
  const comparisons = reviewed.dimensions.map(dimension => ({ dimension,
    result: d.comparePeriods(dataset, profile, { ...reviewed, dimension, filters: input.filters }),
  }));
  assert.ok(comparisons.every(item => item.result.delta === 80));
  const report = r.workflowMarkdown(reviewed, input.filters, profile, comparisons, null, [], [], dataset);
  assert.match(report, /用户确认的分组字段[\s\S]+买家如何下单 &lt;测试&gt;」确认使用「渠道」 · 模型建议「产品类别」/u);
  assert.ok(!report.includes("## 产品类别分解"));
});
await test("Workflow scope fingerprints change with filters, periods and field definitions", () => {
  const key = w.workflowScopeKey(dataset.id, profile, [], plan);
  assert.notEqual(
    key,
    w.workflowScopeKey(
      dataset.id,
      profile,
      [{ field: "地区", operator: "eq", value: "华东" }],
      plan,
    ),
  );
  assert.notEqual(
    key,
    w.workflowScopeKey(
      dataset.id,
      {
        ...profile,
        fields: profile.fields.map((f) => ({ ...f, description: "new" })),
      },
      [],
      plan,
    ),
  );
});
const config = {
  key: "synthetic-not-a-key",
  url: "https://api.deepseek.com",
  model: "deepseek-flash",
};
function toolResponse(name, value) {
  return Response.json({
    choices: [
      {
        message: {
          tool_calls: [
            { function: { name, arguments: JSON.stringify(value) } },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 33, completion_tokens: 22 },
  });
}
await test("Workflow model receives scoped context, forces a validated tool and records actual usage", async () => {
  const input = {
    question: "比较两期销售额，按买家所在位置和货物所属门类拆解",
    profile,
    filters: [],
    contexts: [
      { date: plan.date, current: plan.current, previous: plan.previous },
    ],
    snippets: [],
  };
  let body;
  const result = await wm.createWorkflow(
    input,
    config,
    undefined,
    async (url, init) => {
      body = JSON.parse(init.body);
      return toolResponse("create_diagnostic_workflow", { ...plan, metric: "利润", current: { start: "2026-07-01", end: "2026-07-31" } });
    },
  );
  assert.equal(result.mode, "model");
  assert.deepEqual(result.plan, { ...plan, title: "销售额 · 周期比较" });
  assert.equal(body.thinking.type, "disabled");
  assert.equal(body.tool_choice.function.name, "create_diagnostic_workflow");
  assert.deepEqual(Object.keys(body.tools[0].function.parameters.properties), ["dimensions"]);
  assert.equal(body.tools[0].function.parameters.properties.dimensions.minItems, 2);
  assert.equal(body.tools[0].function.parameters.properties.dimensions.maxItems, 2);
  const sent = JSON.parse(body.messages[1].content);
  assert.equal(sent.resolvedScope.metric, "销售额");
  assert.ok(!Object.hasOwn(sent, "filters") && !Object.hasOwn(sent, "contexts"));
  assert.ok(sent.profile.fields.every(field => !Object.hasOwn(field, "topValues") && !Object.hasOwn(field, "mean")));
  assert.deepEqual(result.resolved.sort(), ["current", "date", "metric", "previous"]);
  assert.equal(result.usage.input, 33);
  await assert.rejects(wm.createWorkflow(input, config, undefined, async () =>
    toolResponse("create_diagnostic_workflow", { dimensions: ["地区", "产品类别", "渠道"] })), /对应问题中的2个分组维度/);
});

await test("A fully resolved workflow without requested evidence makes no provider request", async () => {
  const input = {
    question: "比较两期销售额，按地区和产品类别拆解",
    profile,
    filters: [],
    contexts: [{ date: plan.date, current: plan.current, previous: plan.previous }],
    snippets: [],
  };
  const result = await wm.createWorkflow(input, config, undefined, async () => {
    assert.fail("No unresolved choices need a provider request");
  });
  assert.equal(result.mode, "local");
  assert.deepEqual(result.plan, intent.localWorkflowPlan(input));
  assert.deepEqual(result.usage, { input: null, output: null });
});

await test("A single unresolved grouping accepts only one actual column", async () => {
  const input = {
    question: "比较两期销售额，按买家如何下单拆解",
    profile: { ...profile, fields: profile.fields.map(field => field.name === "渠道" ? { ...field, description: "买家下单的途径" } : field) },
    filters: [],
    contexts: [{ date: plan.date, current: plan.current, previous: plan.previous }],
    snippets: [],
  };
  const result = await wm.createWorkflow(input, config, undefined, async (url, init) => {
    const body = JSON.parse(init.body);
    const properties = body.tools[0].function.parameters.properties;
    assert.deepEqual(Object.keys(properties), ["dimension"]);
    assert.equal(properties.dimension.type, "string");
    assert.equal(properties.dimension.enum[0], "渠道");
    assert.deepEqual(JSON.parse(body.messages[1].content).dimensionHints, [{ phrase: "买家如何下单", field: "渠道", matched: ["买家", "下单"] }]);
    return toolResponse("create_diagnostic_workflow", { dimension: "渠道" });
  });
  assert.deepEqual(result.plan.dimensions, ["渠道"]);
  await assert.rejects(wm.createWorkflow(input, config, undefined, async () =>
    toolResponse("create_diagnostic_workflow", { dimension: "渠道", dimensions: ["渠道", "地区"] })), /单个分组选择一个实际字段/);
  await assert.rejects(wm.createWorkflow(input, config, undefined, async () =>
    toolResponse("create_diagnostic_workflow", { dimension: "渠道", groupConfirmations: [{ phrase: "测试", field: "渠道" }] })), /分组确认需要由用户完成/);
});

await test("Workflow planning locks explicit groups and only asks the provider to fill the remaining slots", async () => {
  const input = {
    question: "比较两期销售额，按买家如何下单和地区拆解",
    profile: { ...profile, fields: profile.fields.map(field => field.name === "渠道" ? { ...field, description: "买家下单的途径" } : field) },
    filters: [],
    contexts: [{ date: plan.date, current: plan.current, previous: plan.previous }],
    snippets: [],
  };
  const result = await wm.createWorkflow(input, config, undefined, async (_url, init) => {
    const body = JSON.parse(init.body);
    const parameters = body.tools[0].function.parameters.properties;
    const sent = JSON.parse(body.messages[1].content);
    assert.deepEqual(Object.keys(parameters), ["dimension"]);
    assert.equal(body.max_tokens, 256);
    assert.ok(parameters.dimension.enum.includes("渠道") && !parameters.dimension.enum.includes("地区"));
    assert.deepEqual(sent.requestedGroups, ["买家如何下单"]);
    assert.deepEqual(sent.fixedDimensions, ["地区"]);
    return toolResponse("create_diagnostic_workflow", { dimension: "渠道" });
  });
  assert.deepEqual(result.plan.dimensions, ["渠道", "地区"]);
  assert.equal(result.plan.metric, plan.metric);
  await assert.rejects(wm.createWorkflow(input, config, undefined, async () =>
    toolResponse("create_diagnostic_workflow", { dimension: "地区" })), /可用字段范围/);
});

await test("A model can only resolve an ambiguous grouping to one of the matching columns", async () => {
  const geo = profile.fields.find(field => field.name === "地区");
  const expanded = { ...profile, fields: [...profile.fields, { ...geo, name: "销售地区" }] };
  const input = {
    question: "比较两期销售额，按成交区域和产品类别拆解",
    profile: expanded, filters: [], snippets: [],
    contexts: [{ date: plan.date, current: plan.current, previous: plan.previous }],
  };
  const proposed = await wm.createWorkflow(input, config, undefined, async (_url, init) => {
    const properties = JSON.parse(init.body).tools[0].function.parameters.properties;
    assert.deepEqual(properties.dimension.enum, ["地区", "销售地区"]);
    return toolResponse("create_diagnostic_workflow", { dimension: "销售地区" });
  });
  assert.deepEqual(proposed.plan.dimensions, ["销售地区", "产品类别"]);
  await assert.rejects(wm.createWorkflow(input, config, undefined, async () =>
    toolResponse("create_diagnostic_workflow", { dimension: "渠道" })), /可用字段范围/);
});

await test("A truncated tool result is retried once as JSON and still preserves scoped workflow fields", async () => {
  const requests = [];
  const result = await wm.createWorkflow({
    question: "比较两期销售额，按买家所在位置和货物所属门类拆解",
    profile,
    filters: [],
    contexts: [{ date: plan.date, current: plan.current, previous: plan.previous }],
    snippets: [],
  }, config, undefined, async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body, signal: init.signal });
    if (body.tools) return Response.json({
      choices: [{ finish_reason: "length", message: { content: "partial response must never be used" } }],
      usage: { prompt_tokens: 33, completion_tokens: 800 },
    });
    return Response.json({
      choices: [{ finish_reason: "stop", message: { content: '{"dimensions":["地区","产品类别"]}' } }],
      usage: { prompt_tokens: 27, completion_tokens: 13 },
    });
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, requests[1].url);
  assert.equal(requests[0].signal, requests[1].signal);
  assert.deepEqual(requests[0].body.messages[1], requests[1].body.messages[1]);
  assert.ok(!JSON.stringify(requests[1].body).includes("partial response"));
  assert.ok(!Object.hasOwn(requests[1].body, "tools"));
  assert.deepEqual(requests[1].body.response_format, { type: "json_object" });
  assert.deepEqual(result.usage, { input: 60, output: 813 });
  assert.equal(result.completionFormat, "json");
  assert.deepEqual(result.plan, { ...plan, title: "销售额 · 周期比较" });
});
await test("Local workflow keeps aliases, leap-day ranges and the existing filter scope", () => {
  const aliased = { ...profile, fields: profile.fields.map(field => field.name === "销售额" ? { ...field, aliases: ["营收"] } : field) };
  const explicit = intent.localWorkflowPlan({
    question: "比较2024年2月1日至29日和1月1日至31日的营收，按地区、渠道拆解，只看华东",
    profile: aliased,
    filters: [{ field: "地区", operator: "eq", value: "华东" }],
    contexts: [{ date: plan.date, current: plan.current, previous: plan.previous }],
  });
  assert.equal(explicit.metric, "销售额");
  assert.deepEqual(explicit.dimensions, ["地区", "渠道"]);
  assert.deepEqual(explicit.current, { start: "2024-02-01", end: "2024-02-29" });
  assert.deepEqual(explicit.previous, { start: "2024-01-01", end: "2024-01-31" });
  assert.deepEqual(explicit.knowledgeIds, []);
});

await test("Common grouping terms resolve against unique real fields and explicit aliases take priority", () => {
  const question = "比较两期销售额，按成交区域和商品种类拆解";
  const scopes = { question, profile, filters: [], contexts: [{ date: plan.date, current: plan.current, previous: plan.previous }] };
  assert.deepEqual(intent.localWorkflowPlan(scopes).dimensions, ["地区", "产品类别"]);
  const fields = [...profile.fields, { ...profile.fields.find(field => field.name === "地区"), name: "销售地区" }];
  assert.throws(() => intent.localWorkflowPlan({ ...scopes, profile: { ...profile, fields } }), /唯一字段/);
  const named = fields.map(field => field.name === "销售地区" ? { ...field, aliases: ["成交区域"] } : field);
  assert.deepEqual(intent.localWorkflowPlan({ ...scopes, profile: { ...profile, fields: named } }).dimensions, ["销售地区", "产品类别"]);
});

await test("A saved grouping alias can include list punctuation and still combine with other fields", () => {
  const aliased = { ...profile, fields: profile.fields.map(field => field.name === "渠道" ? {
    ...field, aliases: ["线上和线下的下单途径", "买家通过什么方式下单"],
  } : field) };
  const input = { profile: aliased, filters: [], contexts: [{ date: plan.date, current: plan.current, previous: plan.previous }] };
  assert.deepEqual(intent.localWorkflowPlan({ ...input, question: "比较两期销售额，按地区和线上和线下的下单途径拆解" }).dimensions, ["地区", "渠道"]);
  assert.deepEqual(intent.localWorkflowPlan({ ...input, question: "比较两期销售额，按线上和线下的下单途径以及地区拆解" }).dimensions, ["渠道", "地区"]);
  assert.deepEqual(intent.localWorkflowPlan({ ...input, question: "比较两期销售额，按买家通过什么方式下单拆解" }).dimensions, ["渠道"]);
});
await test("Workflow requests clarify invalid dates, unknown dimensions and filters before calculation", () => {
  const input = { profile, filters: [], contexts: [{ date: plan.date, current: plan.current, previous: plan.previous }] };
  assert.throws(() => intent.localWorkflowPlan({ ...input, question: "比较2025年2月1日至29日和1月1日至31日的销售额，按地区拆解" }), /日历/);
  assert.throws(() => intent.localWorkflowPlan({ ...input, question: "比较两期销售额，按地区和不存在的城市拆解" }), /字段全名/);
  assert.throws(() => intent.localWorkflowPlan({ ...input, question: "比较两期销售额，只看华南，按地区拆解" }), /全局筛选/);
  assert.throws(() => intent.localWorkflowPlan({ ...input, question: "比较去年同期的销售额，按地区拆解" }), /本期与基期/);
});
await test("Declared period roles override mention order and short months use whole calendar months", () => {
  const input = { profile, filters: [], contexts: [{ date: plan.date, current: plan.current, previous: plan.previous }] };
  const result = intent.localWorkflowPlan({ ...input, question: "比较基期 2024 年 1 月、本期 2 月的销售额，按地区分解" });
  assert.deepEqual(result.current, { start: "2024-02-01", end: "2024-02-29" });
  assert.deepEqual(result.previous, { start: "2024-01-01", end: "2024-01-31" });
});
await test("Unsupported ratios and forecasting are refused before a model request", async () => {
  for (const question of [
    "预测明年销售额",
    "比较两期利润率",
    "客单价为什么下降",
  ]) {
    let called = false;
    await assert.rejects(
      wm.createWorkflow(
        { question, profile, filters: [], contexts: [], snippets: [] },
        config,
        undefined,
        async () => {
          called = true;
        },
      ),
    );
    assert.equal(called, false);
  }
});
await test("Knowledge model selects evidence numbers and preserves original text, citation and phrase order", async () => {
  const snippets = k.splitDocuments(docs).slice(0, 1);
  let body;
  const result = await km.answerKnowledge(
    { question: "利润率如何计算", snippets },
    config,
    undefined,
    async (url, init) => {
      body = JSON.parse(init.body);
      return toolResponse("answer_with_sources", {
        status: "answered",
        references: [1, 1],
      });
    },
  );
  assert.equal(result.mode, "model");
  assert.equal(result.citations.length, 1);
  const sent = JSON.parse(body.messages[1].content).evidence[0];
  assert.equal(result.citations[0].quote, sent.quote);
  assert.equal(result.answer, sent.quote);
  assert.equal(result.citations[0].quote, k.sourceQuotes(snippets[0])[result.citations[0].quoteIndex]);
  assert.equal(result.review.claims.length, 1);
  assert.equal(result.review.withheld, 0);
  const unsupported = await km.answerKnowledge(
    { question: "利润率是否为0.75%", snippets }, config, undefined,
    async () => toolResponse("answer_with_sources", {
      status: "insufficient", references: [1],
    }),
  );
  assert.equal(unsupported.status, "insufficient");
  assert.equal(unsupported.review.withheld, 1);
  assert.equal(unsupported.citations.length, 0);
  assert.ok(
    k
      .sourceQuotes(snippets[0])
      .every((q) => q.length <= 300 && snippets[0].text.includes(q)),
  );
  await assert.rejects(
    km.answerKnowledge(
      { question: "利润率如何计算", snippets },
      config,
      undefined,
      async () =>
        toolResponse("answer_with_sources", {
          status: "answered",
          references: [999],
        }),
    ),
  );
  assert.equal(body.tool_choice.function.name, "answer_with_sources");
  assert.deepEqual(Object.keys(body.tools[0].function.parameters.properties), ["status", "references"]);
  assert.ok(!Object.hasOwn(sent, "id"));
});

await test("Document scope notes and echoed questions do not become answers or trigger a provider request", async () => {
  const [base] = k.splitDocuments(docs);
  const snippets = [{ ...base, text: "本手册仅定义订单去重，不包含纳税申报周期或税务规定。纳税申报周期是什么？" }];
  const result = await km.answerKnowledge({ question: "纳税申报周期是什么？", snippets }, config, undefined, async () => {
    assert.fail("Scope-only material should not leave the application");
  });
  assert.equal(result.mode, "local");
  assert.equal(result.status, "insufficient");
  assert.deepEqual(result.citations, []);
  assert.equal(result.latencyMs, null);
  const scope = await km.answerKnowledge({ question: "这份手册是否包含纳税申报周期？", snippets }, config, undefined,
    async () => toolResponse("answer_with_sources", { status: "answered", references: [1] }));
  assert.equal(scope.mode, "model");
  assert.match(scope.answer, /不包含纳税申报周期/);
});

await test("An ordinary prohibition stays selectable and retains its original sentence index", async () => {
  const [base] = k.splitDocuments(docs);
  const rule = "退款手续费不得计入销售额。";
  const snippets = [{ ...base, text: `手续费如何核算？${rule}` }];
  const result = await km.answerKnowledge({ question: "退款手续费是否计入销售额？", snippets }, config, undefined, async (url, init) => {
    const evidence = JSON.parse(JSON.parse(init.body).messages[1].content).evidence;
    assert.deepEqual(evidence.map(item => item.quote), [rule]);
    return toolResponse("answer_with_sources", { status: "answered", references: [1] });
  });
  assert.deepEqual(result.citations, [{ id: base.id, quote: rule, quoteIndex: 1 }]);
});

const refundFixture = (entries) => k.splitDocuments(entries.map(([id, version, text]) => ({
  id, title: "校内义卖记账办法", version, source: "独立合成手册", text,
})));

await test("Refund answers use the original qualified rule without a model call", async () => {
  const text = "活动收入应当冲减已成功退费的款项。";
  const snippets = refundFixture([["fair-26", "2026", `经办人必须登记流水编号。${text}`]]);
  const checked = revisions.reviewRefundRule("活动收入是否需要冲减退费款项？", snippets);
  assert.equal(checked.status, "supported");
  const result = await km.answerKnowledge({ question: "活动收入是否需要冲减退费款项？", snippets },
    {}, undefined, () => assert.fail("The qualified quote has already been verified"));
  assert.equal(result.mode, "local");
  assert.equal(result.status, "answered");
  assert.deepEqual(result.citations, [{ id: snippets[0].id, quote: text, quoteIndex: 1 }]);
});

await test("A rule for successful refunds supplies no claim for unsuccessful or all refunds", async () => {
  const snippets = refundFixture([["club-26", "2026", "社团义卖收入须扣除已成功退款的金额。"]]);
  for (const qualifier of ["失败", "未成功", "所有"]) {
    const question = `社团义卖收入是否应该扣除${qualifier}退款金额？`;
    const review = revisions.reviewRefundRule(question, snippets);
    assert.equal(review.status, "scope-mismatch");
    assert.equal(review.evidence.length, 1);
    const answer = await km.answerKnowledge({ question, snippets }, {}, undefined,
      () => assert.fail("The same clause cannot be used for another scope"));
    assert.equal(answer.status, "insufficient");
    assert.deepEqual(answer.citations, []);
  }
});

await test("Refund matching retains contradictions and honours an explicit version", async () => {
  const snippets = refundFixture([
    ["stall-24", "2024", "摊位净收入不得扣除任何退款金额。"],
    ["stall-25", "2025", "摊位净收入必须扣除未成功退款的金额。"],
  ]);
  const question = "摊位净收入是否需要扣除未成功退款金额？";
  const refuseCall = () => assert.fail("Matched clauses can be checked locally");
  const answer = await km.answerKnowledge({ question, snippets }, {}, undefined, refuseCall);
  assert.equal(answer.status, "conflict");
  assert.deepEqual(answer.citations.map(item => item.id), snippets.map(source => source.id));
  const selected = await km.answerKnowledge({ question: `2025版 ${question}`, snippets }, {}, undefined, refuseCall);
  assert.equal(selected.status, "answered");
  assert.deepEqual(selected.citations.map(item => item.id), [snippets[1].id]);
  const missing = await km.answerKnowledge({ question: `2026版 ${question}`, snippets }, {}, undefined, refuseCall);
  assert.equal(missing.status, "insufficient");
  assert.deepEqual(missing.citations, []);
});

await test("Similar clauses and unresolved same-version rules never become a single local claim", async () => {
  const question = "展会净收入是否需要扣除退款金额？";
  const snippets = refundFixture([
    ["expo-26", "2026", "展会净收入必须扣除已成功退款的金额。展会净收入不得扣除任何退款金额。"],
    ["expo-other", "2025", "展会营业收入必须扣除已成功退款的金额。"],
  ]);
  assert.equal(revisions.reviewRefundRule(question, snippets).status, "multiple");
  assert.equal(revisions.reviewRefundRule("展会净收入是否需要扣除退款手续费？", snippets), null);
  assert.equal(revisions.reviewRefundRule(question, snippets.slice(1)), null);
  const answer = await km.answerKnowledge({ question, snippets }, {}, undefined,
    () => assert.fail("Do not select a side from inconsistent rules"));
  assert.equal(answer.status, "insufficient");
});

await test("A model never sees other versions in a single-version request", async () => {
  const snippets = refundFixture([
    ["entry-25", "2025", "审批结束后应当将材料归档为PDF。"],
    ["entry-26", "2026", "审批结束后只需要保留纸本。"],
  ]);
  const answer = await km.answerKnowledge({ question: "2025版如何归档审批材料？", snippets }, config, undefined,
    async (_url, init) => {
      const { evidence } = JSON.parse(JSON.parse(init.body).messages[1].content);
      assert.deepEqual(evidence.map(item => item.version), ["2025"]);
      return toolResponse("answer_with_sources", { status: "answered", references: [1] });
    });
  assert.equal(answer.citations[0].id, snippets[0].id);
});

await test("Citation highlighting locates the correct occurrence of repeated source text", () => {
  const [snippet] = refundFixture([["highlight", "2026", "活动材料须归档。 活动材料须归档。\n经办人负责移交。"]]);
  const span = k.sourceQuoteSpan(snippet, 1);
  assert.equal(span.start, snippet.text.lastIndexOf("活动材料须归档。"));
  assert.equal(snippet.text.slice(span.start, span.end), "活动材料须归档。");
  assert.equal(k.sourceQuoteSpan(snippet, 3), null);
});

await test("A selected rule can expose an aligned amendment from another approved version", async () => {
  const [base] = k.splitDocuments(docs);
  const snippets = [
    { ...base, title: "归档规则", version: "1", text: "签署后允许归档为PDF。" },
    { ...base, id: "archive-v2:1", documentId: "archive-v2", title: "归档规则", version: "2", text: "签署后不得归档为PDF。" },
  ];
  const result = await km.answerKnowledge({ question: "签署后能归档为PDF吗？", snippets }, config, undefined,
    async () => toolResponse("answer_with_sources", { status: "answered", references: [1] }));
  assert.equal(result.status, "conflict");
  assert.deepEqual(result.citations.map(citation => citation.quote), snippets.map(source => source.text));
  const single = await km.answerKnowledge({ question: "版本 1 签署后能归档为PDF吗？", snippets }, config, undefined, async () =>
    toolResponse("answer_with_sources", { status: "answered", references: [1] }));
  assert.equal(single.status, "answered");
  assert.deepEqual(single.citations.map(citation => citation.quote), [snippets[0].text]);
});

await test("An explicit comparison with one source or a single selected version stays unanswered", async () => {
  const [base] = k.splitDocuments(docs);
  const snippets = [
    { ...base, title: "课程报名", text: "新生在教务网页提交申请。" },
    { ...base, id: "archived-paper:1", documentId: "archived-paper", title: "旧报名说明", text: "新生应将申请交至学院。" },
  ];
  const question = "这两份规则的报名方式有什么区别？";
  const local = await km.answerKnowledge({ question, snippets: snippets.slice(0, 1) }, config, undefined, async () => {
    assert.fail("One source is insufficient for comparison");
  });
  assert.equal(local.mode, "local");
  assert.equal(local.status, "insufficient");
  const partial = await km.answerKnowledge({ question, snippets }, config, undefined, async () =>
    toolResponse("answer_with_sources", { status: "answered", references: [1] }));
  assert.equal(partial.status, "insufficient");
  assert.deepEqual(partial.citations, []);
});

await test("A directly matched subject narrows unrelated quotes inside the same passage", async () => {
  const [base] = k.splitDocuments(docs);
  const snippet = { ...base, text: "设备借用手续须当天办理。工作室开放时间为每天上午九点。" };
  const result = await km.answerKnowledge({ question: "设备借用手续什么时候办理？", snippets: [snippet] }, config, undefined, async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.tools) return Response.json({ choices: [{ finish_reason: "length" }] });
    const evidence = JSON.parse(body.messages[1].content).evidence;
    assert.deepEqual(evidence.map(item => item.quote), ["设备借用手续须当天办理。"]);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: '{"status":"answered","references":[1]}' } }] });
  });
  assert.match(result.answer, /当天办理/);
});

await test("JSON evidence recovery rejects invented reference numbers and stays bounded", async () => {
  const snippets = k.splitDocuments(docs).slice(0, 1);
  let requests = 0;
  await assert.rejects(km.answerKnowledge({ question: "利润率如何计算？", snippets }, config, undefined, async () => {
    requests++;
    return requests === 1
      ? Response.json({ choices: [{ finish_reason: "stop", message: { content: "Model returned plain text." } }] })
      : Response.json({ choices: [{ finish_reason: "stop", message: { content: '{"status":"answered","references":[999]}' } }] });
  }), /不存在的原文序号/);
  assert.equal(requests, 2);
});

await test("Provider errors, policy refusals and cancellation do not trigger JSON recovery", async () => {
  const fallback = { prompt: "Return JSON.", maxTokens: 256 };
  for (const error of [
    () => new Response(null, { status: 429 }),
    () => Response.json({ choices: [{ finish_reason: "content_filter", message: { content: "filtered" } }] }),
    () => Response.json({ choices: [{ finish_reason: "stop", message: { refusal: "refused", content: "refused" } }] }),
    () => toolResponse("unknown_action", {}),
  ]) {
    let requests = 0;
    await assert.rejects(m.modelTool(config, "only_this_action", "test", {}, "test", {}, undefined, async () => {
      requests++;
      return error();
    }, fallback));
    assert.equal(requests, 1);
  }
  const controller = new AbortController();
  let requests = 0;
  await assert.rejects(m.modelTool(config, "only_this_action", "test", {}, "test", {}, controller.signal, async () => {
    requests++;
    controller.abort();
    return Response.json({ choices: [{ finish_reason: "length" }] });
  }, fallback), { name: "AbortError" });
  assert.equal(requests, 1);
});
await test("Unsafe model endpoints fail before credentials are transmitted", async () => {
  for (const url of [
    "http://evil.example",
    "https://user:pass@api.deepseek.com",
    "file:///tmp/x",
    "https://api.deepseek.com?leak=true",
  ]) {
    let called = false;
    await assert.rejects(
      m.modelTool(
        { ...config, url },
        "x",
        "x",
        {},
        "x",
        {},
        undefined,
        async () => {
          called = true;
        },
      ),
    );
    assert.equal(called, false);
  }
});
await test("Provider balance failures stay actionable and never relay upstream response bodies", async () => {
  let error;
  try {
    await m.modelTool(config, "answer_with_sources", "test", {}, "test", {}, undefined, async () => new Response("untrusted upstream text", { status: 402 }));
  } catch (cause) { error = cause; }
  assert.ok(error instanceof m.ModelProviderError);
  const response = m.modelProviderResponse(error, "本机检索结果可继续查看。");
  assert.equal(response.status, 402);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { error: "模型服务账户余额不足。本机检索结果可继续查看。" });
  assert.equal(m.modelProviderResponse(new Error("secret detail"), ""), null);
});
await test("Cancellation reaches model transport and wrong tool calls cannot pass", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    m.modelTool(
      config,
      "expected",
      "x",
      {},
      "x",
      {},
      controller.signal,
      async (url, init) => {
        assert.equal(init.signal.aborted, true);
        throw new DOMException("cancel", "AbortError");
      },
    ),
  );
  await assert.rejects(
    m.modelTool(config, "expected", "x", {}, "x", {}, undefined, async () =>
      toolResponse("wrong", {}),
    ),
  );
});
await test("Per-isolate gate bounds concurrent requests and releases exactly once", () => {
  const gate = g.createAssistantGate(() => 1000),
    request = new Request("https://site.example/api/workflow");
  const a = gate(request),
    b = gate(request);
  assert.equal(gate(request).response.status, 429);
  a.release();
  a.release();
  const c = gate(request);
  assert.equal(c.response, undefined);
  assert.equal(gate(request).response.status, 429);
  b.release();
  c.release();
});
await test("Rate bounds expire and cross-origin model requests are rejected", () => {
  let now = 1000;
  const gate = g.createAssistantGate(() => now),
    request = new Request("https://site.example/api/workflow");
  for (let i = 0; i < 12; i++) gate(request).release();
  assert.equal(gate(request).response.status, 429);
  now += 60001;
  gate(request).release();
  assert.equal(
    gate(
      new Request("https://site.example/api/workflow", {
        headers: { Origin: "https://other.example" },
      }),
    ).response.status,
    403,
  );
});
await test("Explicit colloquial grouping resolves known business dimensions and preserves ambiguity", () => {
  const fields = [
    {name:"审核人",type:"text"}, {name:"收款人",type:"text"}, {name:"会计科目",type:"text"},
    {name:"渠道",type:"text"}, {name:"销售渠道",type:"text"}, {name:"付款方式",type:"text"},
  ];
  const binds = phrase => intent.workflowDimensionBindings("按"+phrase+"分组",fields)[0].fields;
  assert.deepEqual(binds("谁批准报销"),["审核人"]);
  assert.deepEqual(binds("报销款转给谁"),["收款人"]);
  assert.deepEqual(binds("计入什么科目"),["会计科目"]);
  assert.deepEqual(binds("客户通过什么途径下单"),["渠道","销售渠道"]);
  assert.deepEqual(binds("用户用什么付账"),["付款方式"]);
  assert.deepEqual(binds("负责这笔钱的人"),[]);
});
console.log(`\n${count} meaningful intelligence checks passed.`);
