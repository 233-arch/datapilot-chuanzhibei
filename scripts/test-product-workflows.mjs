import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { transpileModule, ScriptTarget, ModuleKind } from "typescript";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
const output = path.resolve("work/product-tests"); mkdirSync(output, { recursive: true });
const compiled = new Set();
function compile(name) {
  if (compiled.has(name)) return; compiled.add(name);
  const code = transpileModule(readFileSync(`lib/${name}.ts`, "utf8"), { compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ES2022 } }).outputText.replace(/from (["'])\.\/([^"']+)\1/g, (_,q,dep) => { compile(dep); return `from "./${dep}.mjs"`; });
  writeFileSync(path.join(output, name + ".mjs"), code);
}
for (const name of ["workspace-backup", "local-store", "analysis-templates", "context-actions", "report-bundle", "report-trace", "report-proof", "reconcile-archive", "batch-reuse"]) compile(name);
const use = name => import(pathToFileURL(path.join(output, name + ".mjs")));
const [e, s, backup, draft, templates, context, reports, kit, local, dashboard, sqlReport] = await Promise.all(["data-engine", "workspace-snapshot", "workspace-backup", "report-draft", "analysis-templates", "context-actions", "report-bundle", "workspace-kit", "local-store", "dashboard", "sql-report"].map(use));
const archives = await use("reconcile-archive");
globalThis.indexedDB = new IDBFactory(); globalThis.IDBKeyRange = IDBKeyRange;
const dataset = e.parseCSV("日期,场所,金额\n2026-01-01,食堂,10\n2026-01-02,便利店,20\n2026-02-01,食堂,30", "工作流测试.csv"), profile = e.profileDataset(dataset);
const base = s.restoreSnapshot({ dataset }, profile);
const item = reports.collectReportAnalyses(base.plan, [], [])[0];
base.reportDraft = { ...draft.emptyDraft(), title: "期末报告 <script>bad()</script>", omitted: [], order: [item.key], notes: { [item.key]: { finding: "观察 <b>60</b>", evidence: "原始3条", recommendation: "核验后行动" } } };
base.tools.rules = [{ id: "required", kind: "required", field: "金额" }];
base.entries = [{ id: "entry", question: "金额合计", plan: base.plan, mode: "demo", retrieved: [], result: e.executePlan(dataset, profile, base.plan) }];
let passed = 0;
async function test(name, run) { await run(); passed++; console.log("PASS " + name); }
async function transaction(mode, run) { const db = await new Promise((resolve,reject) => { const req = indexedDB.open("datapilot-local-v1",1); req.onupgradeneeded=()=>req.result.createObjectStore("workspace"); req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error); }); try { return await new Promise((resolve,reject)=> { const tx=db.transaction("workspace",mode); const result=run(tx.objectStore("workspace"),tx); tx.oncomplete=()=>resolve(result); tx.onabort=tx.onerror=()=>reject(tx.error || new Error("aborted")); }); } finally { db.close(); } }
async function raw(key) { let value; await transaction("readonly", store => { const req=store.get(key); req.onsuccess=()=>{value=req.result;}; }); return value; }
await test("Backup roundtrip keeps draft, notes, rules and computed results while excluding credentials", async () => {
  const text=await backup.createBackup({...base, apiKey:"DO-NOT-SAVE", visitorModel:{key:"DO-NOT-SAVE"}});
  assert.ok(!text.includes("DO-NOT-SAVE"));
  const result=await backup.inspectBackup(text); assert.deepEqual(result.snapshot.reportDraft,base.reportDraft); assert.deepEqual(result.snapshot.tools.rules,base.tools.rules);
  assert.equal(result.snapshot.entries[0].result.points.reduce((a,p)=>a+p.value,0),60);
  const imported=backup.importedSnapshot(result.snapshot); assert.notEqual(imported.dataset.id,dataset.id); assert.equal(imported.tools.datasetId,imported.dataset.id); assert.equal(imported.journey.datasetId,imported.dataset.id); assert.equal(draft.datasetMarker(imported.dataset),draft.datasetMarker(dataset));
});
await test("Corrupt and unsupported backups are rejected before restore",async()=> {
  const good=JSON.parse(await backup.createBackup(base));
  await assert.rejects(()=>backup.inspectBackup("bad json"),/JSON/);
  await assert.rejects(()=>backup.inspectBackup(JSON.stringify({...good,version:99})),/版本/);
  good.workspace.dataset.rows[0].金额=900; await assert.rejects(()=>backup.inspectBackup(JSON.stringify(good)),/校验/);
});
const chart = { id: "chart", label: "食堂收入", width: "wide", kind: "chart", plan: {
  ...base.plan, chart: "bar", groupBy: "场所", metric: "金额", aggregate: "sum",
  filters: [{ field: "场所", operator: "eq", value: "食堂" }],
} };
const metric = { id: "metric", label: "客流", width: "half", kind: "metric", field: "", aggregate: "count" };
await test("Chart trace reconstructs the displayed period result, preserves source positions and omits unrelated values", async () => {
  const trace = await use("report-trace");
  const imported = e.parseCSV("日期,地区,金额,内部说明,来源文件,来源位置\n2026-01-01,华南,4,私有,A.xlsx,明细第4行\n2026-03-04,华北,35,私有,A.xlsx,明细第5行\n2026-02-01,华南,55,私有,A.xlsx,明细第6行\n2026-03-05,华北,55,私有,B.xlsx,明细第4行\n2026-03-06,华北,无效,私有,B.xlsx,明细第5行\n2026-04-01,华北,18,私有,B.xlsx,明细第6行");
  imported.batchSourceColumns = ["来源文件", "来源位置"];
  imported.types = { 金额: "number", 日期: "date" };
  const fields = e.profileDataset(imported);
  const plan = { ...e.defaultPlan(fields), groupBy: "日期", metric: "金额", aggregate: "sum", sort: "desc", timeGrain: "month", limit: 1, filters: [{ field: "地区", operator: "eq", value: "华北" }] };
  assert.deepEqual(trace.chartSourceSlice(imported, fields, plan).sourceRows, [2, 4, 5, 6]);
  const csv = trace.chartVerificationCsv(imported, fields, plan, "test-marker", "test-chart");
  const data = e.parseCSV(csv);
  assert.doesNotMatch(csv, /私有|内部说明|华南|华北/u);
  assert.deepEqual(data.rows.map(row => [row.原表记录序号, row.计算分组, row.参与计算, row.计算用数值, row.图表展示分组]),
    [["2", "2026-03", "是", "35", "是"], ["4", "2026-03", "是", "55", "是"], ["5", "2026-03", "否", null, "是"], ["6", "2026-04", "是", "18", "否"]]);
  assert.deepEqual(data.rows.map(row => row["来源 · 来源位置"]), ["明细第5行", "明细第4行", "明细第5行", "明细第6行"]);
  const values = data.rows.filter(row => row.图表展示分组 === "是" && row.参与计算 === "是");
  assert.equal(values.reduce((sum, row) => sum + Number(row.计算用数值), 0), e.executePlan(imported, fields, plan).points[0].value);
  const counted = e.parseCSV(trace.chartVerificationCsv(imported, fields, { ...plan, aggregate: "count" }, "test-marker", "test-count"));
  assert.equal(counted.columns.some(column => column.startsWith("指标原值")), false);
  assert.ok(counted.rows.every(row => row.参与计算 === "是" && row.计算用数值 === "1"));
});
await test("Received chart files reproduce selected groups and detect changed inputs, hidden groups and wrong references", async () => {
  const [{ chartVerificationCsv }, { verifyChartProof }] = await Promise.all([use("report-trace"), use("report-proof")]);
  const groupBy = "类别".repeat(50);
  const imported = e.parseCSV(`${groupBy},金额\n=甲,10\n'=甲,3\n=甲,20\n 尾部 ,2\n尾部,无效`, "测试.csv", { preserveWhitespace: true });
  imported.types = { [groupBy]: "text", 金额: "number" };
  const fields = e.profileDataset(imported);
  const plan = { ...e.defaultPlan(fields), title: "<图表 & 汇总>", groupBy, metric: "金额", aggregate: "sum", sort: "desc", limit: 2 };
  function proofFor(plan) {
    return [
      kit.reportHTML(imported, fields, [{ plan }], {}, [],
        { title: "测试报告", version: "test-marker", review: "合成数据", chartReference: () => "test-chart" }),
      chartVerificationCsv(imported, fields, plan, "test-marker", "test-chart"),
    ];
  }
  const [html, csv] = proofFor(plan);
  const baseline = verifyChartProof(html, csv);
  assert.equal(baseline.matches, true);
  assert.deepEqual(baseline.groups.map(row => [row.name, row.actual.value, row.actual.count]), [["=甲", 30, 2], ["'=甲", 3, 1]]);
  assert.deepEqual(baseline.matched, { expected: 5, actual: 5 });
  assert.deepEqual(baseline.valid, { expected: 4, actual: 4 });
  const [header, ...lines] = csv.split(/\r?\n/u);
  const changed = [header, ...lines.reverse().map(line => line.replace(",是,2,合计,否", ",是,50,合计,否"))].join("\n");
  const mismatch = verifyChartProof(html, changed);
  assert.equal(mismatch.matches, false);
  assert.deepEqual(mismatch.groups.filter(row => !row.matches).map(row => [row.name, row.expected?.value, row.actual?.value]),
    [["'=甲", 3, undefined], [" 尾部 ", undefined, 50]]);
  assert.throws(() => verifyChartProof(html, csv.replaceAll("test-chart", "other-chart")), /编号不一致/u);
  assert.throws(() => verifyChartProof("<!doctype html>", csv), /新版导出/u);
  for (const aggregate of ["count", "mean", "min", "max"]) {
    assert.equal(verifyChartProof(...proofFor({ ...plan, aggregate })).matches, true);
  }
});
await test("Dashboard layout and independent chart settings survive backup and older projects get an empty board", async () => {
  const board = { title: "校园消费分析", cards: dashboard.moveDashboardCard([chart, metric], "metric", "chart") };
  const value = { ...base, tab: "dashboard", tools: { ...base.tools, dashboard: board } };
  const restored = (await backup.inspectBackup(await backup.createBackup(value))).snapshot;
  assert.equal(restored.tab, "dashboard");
  assert.deepEqual(restored.tools.dashboard, board);
  const legacy = { ...base.tools };
  delete legacy.dashboard;
  assert.deepEqual(s.restoreSnapshot({ ...base, tools: legacy }, profile).tools.dashboard, dashboard.emptyDashboard());
  const wrong = { ...metric, id: "bad", aggregate: "sum", field: "场所" };
  const cleaned = dashboard.restoreDashboard({ title: "原布局", cards: [wrong, chart, chart] }, profile);
  assert.deepEqual(cleaned.cards.map(card => card.id), ["chart"]);
  assert.equal(cleaned.cards[0].width, "wide");
});
await test("A new batch recalculates compatible dashboard cards and reports renamed or retyped fields", () => {
  const previous = e.profileDataset(e.parseCSV("月份,地区,金额,利润,渠道\n2026-01-01,华北,1,1,线上"));
  const nextData = e.parseCSV("金额,地区,月份,利润\n18,华南,2026-02-01,未知\n27,华北,2026-02-02,待定");
  const next = e.profileDataset(nextData);
  const source = { title: "月度经营看板", cards: [
    { ...chart, label: "一月华北", plan: { ...base.plan, groupBy: "地区", metric: "金额", aggregate: "sum", filters: [{ field: "地区", operator: "eq", value: "华北" }] } },
    { id: "count", kind: "metric", field: "", label: "记录数", width: "half", aggregate: "count" },
    { id: "profit", kind: "metric", field: "利润", label: "利润合计", width: "half", aggregate: "sum" },
    { ...chart, id: "channel", label: "按渠道汇总", plan: { ...base.plan, groupBy: "渠道", metric: "金额", aggregate: "sum" } },
  ] };
  const reuse = dashboard.previewDashboardReuse(source, previous, next);
  assert.equal(reuse.board.title, source.title);
  assert.deepEqual(reuse.board.cards.map(card => card.id), ["chart", "count"]);
  assert.equal(reuse.board.cards[0].width, "wide");
  assert.equal(reuse.resetCardFilters, 1);
  assert.equal(reuse.board.cards[0].label, "按地区 · 金额合计");
  assert.deepEqual(reuse.rejected.map(card => card.reason), ["「利润」类型已变化", "缺少「渠道」"]);
  assert.equal(dashboard.measureDashboardCard(reuse.board.cards[0], nextData, next).result.points.reduce((sum, point) => sum + point.value, 0), 45);
  assert.equal(source.cards[0].plan.filters[0].value, "华北");
});
await test("Explicit batch field mapping recovers all referencing cards and guards duplicate targets and wrong types", () => {
  const previous = e.profileDataset(e.parseCSV("地区,销售额,利润\n华北,20,10"));
  previous.fields.find(field => field.name === "销售额").aliases = ["实收金额"];
  const nextData = e.parseCSV("城市,实收金额,利润\n北京,35,7\n广州,55,11");
  const next = e.profileDataset(nextData);
  const board = { title: "月度经营", cards: [
    { ...chart, label: "销售趋势", plan: { ...base.plan, groupBy: "地区", metric: "销售额", aggregate: "sum", filters: [{ field: "地区", operator: "eq", value: "华北" }] } },
    { id: "sales", label: "平均销售额", kind: "metric", width: "half", field: "销售额", aggregate: "mean" },
    { id: "profit", label: "利润合计", kind: "metric", width: "half", field: "利润", aggregate: "sum" },
  ] };
  const initial = dashboard.previewDashboardReuse(board, previous, next);
  assert.deepEqual(initial.board.cards.map(card => card.id), ["profit"]);
  const suggested = initial.fields.find(field => field.source === "销售额");
  assert.equal(suggested.suggestion, "实收金额");
  assert.equal(suggested.target, "");
  const mapped = dashboard.previewDashboardReuse(board, previous, next, { 地区: "城市", 销售额: "实收金额" });
  assert.equal(mapped.rejected.length, 0);
  assert.deepEqual(mapped.board.cards.map(card => card.id), ["chart", "sales", "profit"]);
  assert.equal(mapped.board.cards[0].plan.groupBy, "城市");
  assert.equal(mapped.board.cards[0].plan.metric, "实收金额");
  assert.equal(mapped.board.cards[0].plan.filters, undefined);
  assert.equal(dashboard.measureDashboardCard(mapped.board.cards[1], nextData, next).value, 45);
  assert.equal(board.cards[1].field, "销售额");
  const collision = dashboard.previewDashboardReuse(board, previous, next, { 销售额: "利润" });
  assert.match(collision.rejected[1].reason, /已对应多个原字段/u);
  assert.equal(collision.board.cards.length, 0);
  const wrongType = dashboard.previewDashboardReuse(board, previous, next, { 销售额: "城市" });
  assert.equal(wrongType.fields.find(field => field.source === "销售额").target, "");
  assert.equal(wrongType.board.cards.some(card => card.id === "sales"), false);
});
await test("Batch rule reuse shares rename mapping, checks malformed same-name values, and preserves old rule definitions", async () => {
  const { previewBatchReuse } = await use("batch-reuse");
  const { evaluateRule } = await use("business-rules");
  const previous = e.profileDataset(e.parseCSV("订单编号,金额,费用,地区\nD1,50,10,华北"));
  const dataset = e.parseCSV("流水号,实收金额,费用\nN1,5,待补\n,-1,未知");
  const next = e.profileDataset(dataset);
  const rules = [
    { id: "amount", field: "金额", kind: "range", min: 0 },
    { id: "id", field: "订单编号", kind: "required" },
    { id: "fees", field: "费用", kind: "range", min: 0 },
    { id: "area", field: "地区", kind: "allowed", values: ["华北"] },
  ];
  const board = { title: "经营质量", cards: [{ id: "amount", kind: "metric", field: "金额", label: "金额合计", aggregate: "sum", width: "half" }] };
  const preview = previewBatchReuse(board, rules, previous, next, { 订单编号: "流水号", 金额: "实收金额" });
  assert.equal(preview.board.cards[0].field, "实收金额");
  assert.deepEqual(preview.rules.map(rule => rule.field), ["实收金额", "流水号", "费用"]);
  assert.deepEqual(preview.rejectedRules.map(rule => rule.id), ["area"]);
  assert.deepEqual(preview.rules.map(rule => evaluateRule(dataset, rule, 0).failed), [1, 1, 2]);
  assert.deepEqual(rules.map(rule => rule.field), ["金额", "订单编号", "费用", "地区"]);
  const rulesOnly = previewBatchReuse({ title: "空看板", cards: [] }, rules, previous, next, { 订单编号: "流水号", 金额: "实收金额" });
  assert.deepEqual(rulesOnly.rules, preview.rules);
});
await test("Dashboard linked scope intersects saved-card filters and exports the same results without changing saved plans", () => {
  const filters = [{ field: "场所", operator: "eq", value: "便利店" }];
  const current = e.filterDataset(dataset, filters, profile);
  const board = { title: "校园看板", cards: [chart, metric] };
  const selection = { field: "日期", operator: "bucket", value: "2026-01" };
  const scope = dashboard.dashboardScope(current, profile, selection);
  const chartResult = dashboard.measureDashboardCard(chart, scope, profile);
  const metricResult = dashboard.measureDashboardCard(metric, scope, profile);
  assert.deepEqual(chartResult.result.points, []);
  assert.equal(metricResult.value, 1);
  assert.equal(chart.plan.filters[0].value, "食堂");
  assert.equal(dashboard.measureDashboardCard(chart, dataset, profile).result.points[0].value, 40);
  const report = dashboard.dashboardMarkdown(board, scope, profile, filters, selection);
  assert.match(report, /工作区筛选 场所 eq 便利店\n本次联动 日期 bucket 2026-01/u);
  assert.match(report, /食堂收入[\s\S]+有效 0 条[\s\S]+记录数 · 1 条/u);
});
const sqlResult = { columns: ["记录数", "合计"], rows: [["2", 40]], truncated: false, clippedCells: false };
const sqlInput = { title: "食堂未舍入收入", datasetMarker: draft.datasetMarker(dataset), version: "v1.5.4",
  filters: [{ field: "场所", operator: "eq", value: "食堂" }], inputRows: 2, trace: null,
  query: 'SELECT COUNT(*) AS "记录数", SUM("金额") AS "合计" FROM dataset', result: sqlResult };
await test("SQL report evidence preserves the saved scope and result signature through project migration", async () => {
  const entry = await sqlReport.captureSqlEvidence(sqlInput);
  const value = { ...base, reportDraft: { ...draft.emptyDraft(), sqlEvidence: [entry] } };
  const checked = (await backup.inspectBackup(await backup.createBackup(value))).snapshot;
  const imported = backup.importedSnapshot(checked);
  assert.deepEqual(imported.reportDraft.sqlEvidence, [entry]);
  assert.ok(sqlReport.sqlEvidenceIsCurrent(entry, draft.datasetMarker(imported.dataset), profile));
  assert.equal(entry.digest, await sqlReport.sqlResultDigest(sqlResult));
  const changed = { ...sqlResult, rows: [["2", 41]] };
  assert.notEqual(entry.digest, await sqlReport.sqlResultDigest(changed));
  assert.match(sqlReport.sqlEvidenceScope(entry), /输入范围 2 条 · 场所 等于 食堂/u);
});
await test("SQL report evidence cannot be treated as current after dataset or field changes", async () => {
  const entry = await sqlReport.captureSqlEvidence(sqlInput);
  assert.equal(sqlReport.sqlEvidenceIsCurrent(entry, "another-version", profile), false);
  const invalid = { ...entry, filters: [{ field: "不存在", operator: "eq", value: "食堂" }] };
  assert.equal(sqlReport.sqlEvidenceIsCurrent(invalid, entry.datasetMarker, profile), false);
  const corrupted = { ...entry, query: "DELETE FROM dataset" };
  const invalidShape = { ...entry, rows: [[20]], resultRows: 9 };
  assert.deepEqual(sqlReport.restoreSqlEvidence([corrupted, invalidShape]), []);
});
await test("SQL-only HTML and Markdown report the same query, scope, results, and digest", async () => {
  const entry = await sqlReport.captureSqlEvidence({ ...sqlInput, title: "收入 <script>alert(1)</script>" });
  const html = kit.reportHTML(dataset, profile, [], {}, [], undefined, [entry]);
  const md = reports.markdownReport(dataset, profile, [], {}, [], undefined, [entry]);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
  assert.doesNotMatch(html, /<script>/u);
  assert.match(html, /<td>2<\/td><td>40<\/td>/u);
  assert.match(md, /    SELECT COUNT\(\*\).*FROM dataset/u);
  assert.match(md, /\| 2 \| 40 \|/u);
  for (const artifact of [html, md]) {
    assert.ok(artifact.includes("场所 等于 食堂"));
    assert.ok(artifact.includes(entry.digest));
  }
  const multiline = await sqlReport.captureSqlEvidence({ ...sqlInput, query: "SELECT 'line1\r<tag>' FROM dataset" });
  assert.match(sqlReport.sqlEvidenceMarkdown([multiline]), /    SELECT 'line1\n    <tag>' FROM dataset/u);
});
await test("SQL evidence previews remain bounded and disclose both result and preview omissions", async () => {
  const result = { columns: Array.from({ length: 13 }, (_, i) => "列" + i),
    rows: Array.from({ length: 200 }, () => Array(13).fill("中".repeat(510))), truncated: true, clippedCells: false };
  const entry = await sqlReport.captureSqlEvidence({ ...sqlInput, result });
  assert.equal(entry.rows.length, 20);
  assert.equal(entry.columns.length, 12);
  assert.equal(entry.rows[0][0].length, 501);
  assert.match(sqlReport.sqlEvidenceWindow(entry), /至少返回 201 行.*前 20 行、12 列.*超长值/u);
  assert.equal(entry.digest, await sqlReport.sqlResultDigest(result));
});
await test("Report order and selection survive snapshot restore; notes and title escape HTML and Markdown",()=> {
  const second={...base.plan,title:"场所比较",groupBy:"场所"}; const all=reports.collectReportAnalyses(base.plan,[{plan:second}],[]);
  const d={...base.reportDraft, order:[all[1].key,all[0].key],omitted:[all[0].key]};
  const restored=s.restoreSnapshot({...base,reportDraft:d},profile); const list=draft.draftAnalyses(reports.selectReportAnalyses(draft.orderReportItems(all,restored.reportDraft.order),restored.reportDraft.omitted),restored.reportDraft);
  assert.equal(list.length,1);assert.equal(list[0].plan.title,second.title);
  const annotated=draft.draftAnalyses([item],base.reportDraft), meta={title:base.reportDraft.title,version:draft.datasetMarker(dataset),review:"待人工核验"};
  const html=kit.reportHTML(dataset,profile,annotated,{},[],meta), md=reports.markdownReport(dataset,profile,annotated,{},[],meta);
  assert.ok(html.includes("&lt;script&gt;")); assert.ok(!html.includes("<script>bad")); assert.ok(html.includes("核验后行动")); assert.ok(md.includes("&#60;script&#62;")); assert.ok(md.includes("原始3条"));
});
await test("Change markers detect changed data and remain stable across imported IDs",()=> {
  assert.notEqual(draft.datasetMarker(dataset),draft.datasetMarker({...dataset,rows:[...dataset.rows,{日期:"2026-03-01",场所:"食堂",金额:5}]}));
  assert.equal(draft.datasetMarker(dataset),draft.datasetMarker({...dataset,id:"different"}));
});
await test("Templates require typed mappings, compute exact sums and do not mutate data",()=> {
  for(const id of ["campus","retail"]) { const map=templates.suggestMapping(id,profile), result=templates.buildTemplate(id,map,dataset,profile); assert.equal(result.plans.length,3); assert.equal(result.rules.length,3); result.plans.forEach(plan=>assert.equal(e.executePlan(dataset,profile,plan).points.reduce((sum,p)=>sum+p.value,0),60)); }
  assert.throws(()=>templates.buildTemplate("campus",{date:"金额",amount:"金额",category:"场所"},dataset,profile),/日期/);
  assert.equal(dataset.rows[0].金额,"10");
});
await test("Negative or zero category totals fall back from pie to bar",()=> {
  const negative={...dataset,rows:dataset.rows.map(r=>({...r,金额:-10}))}, p=e.profileDataset(negative);
  const t=templates.buildTemplate("campus",templates.suggestMapping("campus",p),negative,p); assert.equal(t.plans[2].chart,"bar"); assert.equal(t.warnings.length,1);
});
await test("Context actions match page intent and omit unsupported trends",()=> {
  assert.ok(context.contextActions("quality",profile,base.plan).some(a=>a.kind==="audit"));
  assert.ok(context.contextActions("reports",profile,base.plan).some(a=>a.id==="report-check"));
  const p=e.profileDataset(e.parseCSV("场所\n食堂\n便利店")); assert.ok(!context.contextActions("charts",p,e.defaultPlan(p)).some(a=>a.id==="trend"));
});
await test("Legacy IndexedDB workspaces migrate without data loss",async()=> {
  await transaction("readwrite",store=>store.put(base,"current"));
  const value=await local.readWorkspace(); assert.equal(value.dataset.rows.length,3); await local.writeWorkspace(value);
  assert.equal((await raw("current")).format,2); assert.equal((await local.readWorkspace()).reportDraft.title,base.reportDraft.title);
});
await test("Configuration-only saves do not rewrite large dataset payload",async()=> {
  let payloadWrites=0;const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,key){if(String(key).startsWith("data:"))payloadWrites++;return put.call(this,value,key);};
  try { await local.writeWorkspace({...base,tab:"quality"});await local.writeWorkspace({...base,tab:"charts"});assert.equal(payloadWrites,0); } finally {IDBObjectStore.prototype.put=put;}
});
await test("Concurrent saves stay ordered, with newest configuration retained",async()=> {
  await Promise.all([local.writeWorkspace({...base,tab:"quality"}),local.writeWorkspace({...base,tab:"preview"}),local.writeWorkspace({...base,tab:"lab"})]); assert.equal((await local.readWorkspace()).tab,"lab");
});
await test("Transaction abort retains last saved current project and library",async()=> {
  const before=await local.readWorkspace(), put=IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put=function(value,key){const req=put.call(this,value,key);if(key==="current")this.transaction.abort();return req;};
  try { await assert.rejects(()=>local.saveLibraryWorkspace(base,{...base,tab:"quality"})); } finally { IDBObjectStore.prototype.put=put; }
  assert.deepEqual(await local.readWorkspace(),before); assert.equal((await local.listLibrary()).length,0);
});
await test("Separate tabs cannot silently overwrite a newer revision",async()=> {
  const other=await import(pathToFileURL(path.join(output,"local-store.mjs")).href+"?other-tab");
  await other.readWorkspace(); await local.writeWorkspace({...base,tab:"quality"});
  await assert.rejects(()=>other.writeWorkspace({...base,tab:"lab"}),/另一个标签页/);
  assert.equal((await local.readWorkspace()).tab,"quality");
  await other.readWorkspace();await other.writeWorkspace({...base,tab:"preview"});await local.readWorkspace();
});
await test("Library switching and GC preserve payloads still used by saved projects",async()=> {
  const next=s.restoreSnapshot({dataset:e.parseCSV("分类,数值\nA,8","next.csv")},e.profileDataset(e.parseCSV("分类,数值\nA,8","next.csv")));
  await local.saveLibraryWorkspace(base,next); await local.writeWorkspace(next);
  assert.equal((await local.readLibraryWorkspace(base.dataset.id)).dataset.rows.length,3);
  assert.equal((await local.readWorkspace()).dataset.name,"next.csv");
  await local.deleteLibraryWorkspace(base.dataset.id); assert.equal(await local.readLibraryWorkspace(base.dataset.id),null); assert.equal((await local.readWorkspace()).dataset.rows.length,1);
});
await test("Quota failures leave previous revision and payload intact",async()=> {
  const before=await local.readWorkspace(), put=IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put=function(value,key){if(key==="current")throw new DOMException("Test quota exhausted","QuotaExceededError");return put.call(this,value,key);};
  try { await assert.rejects(()=>local.writeWorkspace(base),error=>error.name==="QuotaExceededError"); } finally { IDBObjectStore.prototype.put=put; }
  assert.deepEqual(await local.readWorkspace(),before);
});
await test("Payload allocation quota failures abort without partial metadata",async()=> {
  const before=await local.readWorkspace(), put=IDBObjectStore.prototype.put;
  const fresh=s.restoreSnapshot({dataset:{...base.dataset,id:"fresh-quota-payload"}},profile);
  IDBObjectStore.prototype.put=function(value,key){if(String(key).startsWith("data:"))throw new DOMException("Test payload quota","QuotaExceededError");return put.call(this,value,key);};
  try { await assert.rejects(()=>local.writeWorkspace(fresh),error=>error.name==="QuotaExceededError"); } finally { IDBObjectStore.prototype.put=put; }
  assert.deepEqual(await local.readWorkspace(),before);
});
await test("Reconciliation archives preserve independent snapshots across library saves and remove only the chosen package", async () => {
  const details = { name: "报销复验", hasRevision: true, noteCount: 2 };
  const signal = new AbortController().signal;
  const [first, second] = await Promise.all([
    archives.saveReconcileArchive(new Blob(["初次快照"], { type: "application/json" }), details, signal),
    archives.saveReconcileArchive(new Blob(["再次快照"], { type: "application/json" }), details, signal),
  ]);
  assert.notEqual(first.id, second.id);
  await local.writeWorkspace({ ...base, tab: "quality" });
  const items = await archives.listReconcileArchives();
  assert.deepEqual(new Set(items.map(item => item.id)), new Set([first.id, second.id]));
  assert.ok(items.every(item => item.hasRevision && item.noteCount === 2 && !("file" in item)));
  assert.equal(await (await archives.readReconcileArchive(first.id)).text(), "初次快照");
  await archives.deleteReconcileArchive(first.id);
  await assert.rejects(archives.readReconcileArchive(first.id), /已移除/);
  assert.equal(await (await archives.readReconcileArchive(second.id)).text(), "再次快照");
  assert.deepEqual(await archives.listReconcileArchives(), [second]);
  assert.equal((await local.readWorkspace()).tab, "quality");
});
await test("Updating a legacy reconciliation archive keeps its identity and accepts only one concurrent writer", async () => {
  const legacy = { id: "legacy-review", name: "旧版档案", savedAt: "2026-01-01T00:00:00.000Z", hasRevision: false, noteCount: 0 };
  await transaction("readwrite", store => {
    store.put(legacy, `reconcile-archive-meta:${legacy.id}`);
    store.put(new Blob(["旧版"]), `reconcile-archive-file:${legacy.id}`);
  });
  const opened = await archives.openReconcileArchive(legacy.id);
  assert.deepEqual(opened.entry, legacy);
  assert.equal(await opened.file.text(), "旧版");
  const signal = new AbortController().signal;
  const updates = await Promise.allSettled(["第一次更新", "第二次更新"].map(text =>
    archives.updateReconcileArchive(new Blob([text]), { hasRevision: true, noteCount: 1 }, opened.entry, signal)));
  const winner = updates.findIndex(update => update.status === "fulfilled");
  assert.ok(winner >= 0);
  assert.equal(updates[1 - winner].status, "rejected");
  assert.match(updates[1 - winner].reason.message, /另一标签页已更新/);
  const latest = await archives.openReconcileArchive(legacy.id);
  assert.equal(latest.entry.id, legacy.id);
  assert.equal(latest.entry.name, legacy.name);
  assert.ok(latest.entry.version);
  assert.equal(latest.entry.hasRevision, true);
  assert.equal(await latest.file.text(), ["第一次更新", "第二次更新"][winner]);
  assert.equal((await archives.listReconcileArchives()).filter(entry => entry.id === legacy.id).length, 1);
  await archives.deleteReconcileArchive(legacy.id);
  await assert.rejects(archives.updateReconcileArchive(new Blob(["恢复已删除"]), { hasRevision: false, noteCount: 0 }, latest.entry, signal), /原档案已移除/);
  await assert.rejects(archives.openReconcileArchive(legacy.id), /已移除/);
});
await test("A failed archive update rolls back both the portable file and its metadata", async () => {
  const signal = new AbortController().signal;
  const original = await archives.saveReconcileArchive(new Blob(["原始档案"]), { name: "更新失败测试", hasRevision: false, noteCount: 0 }, signal);
  const put = IDBObjectStore.prototype.put;
  try {
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === `reconcile-archive-meta:${original.id}`) throw new DOMException("Test archive quota", "QuotaExceededError");
      return put.call(this, value, key);
    };
    await assert.rejects(archives.updateReconcileArchive(new Blob(["未提交"]), { hasRevision: true, noteCount: 5 }, original, signal), /本机空间不足/);
  } finally {
    IDBObjectStore.prototype.put = put;
  }
  const stored = await archives.openReconcileArchive(original.id);
  assert.deepEqual(stored.entry, original);
  assert.equal(await stored.file.text(), "原始档案");
  await archives.deleteReconcileArchive(original.id);
});
await test("Quota failures and cancellation leave no partial reconciliation archive", async () => {
  async function keys() {
    let result;
    await transaction("readonly", store => {
      const request = store.getAllKeys(IDBKeyRange.bound("reconcile-archive-", "reconcile-archive-\uffff"));
      request.onsuccess = () => { result = request.result; };
    });
    return result;
  }
  const previous = await keys();
  const file = new Blob(["待保存"]);
  const details = { name: "取消或超额", hasRevision: false, noteCount: 0 };
  const add = IDBObjectStore.prototype.add;
  try {
    IDBObjectStore.prototype.add = function (value, key) {
      if (String(key).startsWith("reconcile-archive-meta:")) throw new DOMException("Test archive quota", "QuotaExceededError");
      return add.call(this, value, key);
    };
    await assert.rejects(archives.saveReconcileArchive(file, details, new AbortController().signal), /本机空间不足/);
    const cancellation = new AbortController();
    IDBObjectStore.prototype.add = function (value, key) {
      const request = add.call(this, value, key);
      if (String(key).startsWith("reconcile-archive-file:")) cancellation.abort();
      return request;
    };
    await assert.rejects(archives.saveReconcileArchive(file, details, cancellation.signal), error => error.name === "AbortError");
  } finally {
    IDBObjectStore.prototype.add = add;
  }
  assert.deepEqual(await keys(), previous);
});
await test("Missing payload blocks recovery rather than opening empty data",async()=> {
  const current=await raw("current"); await transaction("readwrite",store=>store.delete(current.datasetKey));
  await assert.rejects(()=>local.readWorkspace(),/不完整/);
});
console.log(`${passed} product workflow tests passed.`);
