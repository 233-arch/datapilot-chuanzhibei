import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { transpileModule, ScriptTarget, ModuleKind } from "typescript";

const output = path.resolve("work/reconcile-tests");
mkdirSync(output, { recursive: true });
for (const name of ["data-engine", "import-sheet", "reconcile", "reconcile-follow-up", "image-table", "content-digest", "reconcile-schema", "reconcile-review", "reconcile-report", "report-markup", "reconcile-rule-template", "reconcile-order"]) {
  const source = readFileSync(`lib/${name}.ts`, "utf8");
  const { outputText } = transpileModule(source, {
    compilerOptions: { target: ScriptTarget.ES2017, module: ModuleKind.ES2022 },
  });
  writeFileSync(path.join(output, `${name}.mjs`), outputText.replace(/from ["']\.\/([a-z-]+)["']/g, 'from "./$1.mjs"'));
}
const load = name => import(pathToFileURL(path.join(output, `${name}.mjs`)).href);
const { parseCSV } = await load("data-engine");
const { importSheet } = await load("import-sheet");
const { makeReconcileDemo, reconcileTables, previewReconcilePair, rankReconcileCandidates, suggestReconcileKeys, reconciliationCsv, reconciliationMarkdown, readMonetaryTolerance, carryReconcileNotes } = await load("reconcile");
const { createReconcileReview, inspectReconcileReview } = await load("reconcile-review");
const { verifyReplacement, followUpFieldValues, followUpCsv, indexRevisions } = await load("reconcile-follow-up");
const { reconciliationReportHtml } = await load("reconcile-report");
const { exportReconcileRuleTemplate, readReconcileRuleTemplate, resolveReconcileRuleTemplate } = await load("reconcile-rule-template");
const { orderByReconcileDifference } = await load("reconcile-order");

function createPair(left, right, column = "金额") {
  const original = text => parseCSV(text, "测试.csv", { preserveWhitespace: true });
  return {
    left: { ...original(left), id: "test-left" },
    right: { ...original(right), id: "test-right" },
    plan: {
      keys: [{ left: "编号", right: "编号" }],
      fields: [{ left: column, right: column, kind: "number", tolerance: "0" }],
      trimKeys: false,
    },
  };
}

test("all seven statuses account for every original row, without mutating the source", () => {
  const { left, right, plan } = makeReconcileDemo();
  const before = JSON.stringify([left, right]);
  const report = reconcileTables(left, right, plan);
  assert.deepEqual(Object.values(report.counts), [1, 1, 1, 1, 1, 1, 1]);
  assert.equal(report.pairedCount, 3);
  const different = report.items.find(item => item.key?.[0] === "002");
  assert.deepEqual(different.fields, [{ status: "different", delta: "-5" }, { status: "same" }]);
  for (const [side, source] of [["leftRows", left], ["rightRows", right]]) {
    assert.deepEqual(report.items.flatMap(item => item[side]).sort((a, b) => a - b), source.rows.map((_, i) => i));
  }
  assert.equal(JSON.stringify([left, right]), before);
});

test("decimal tolerance includes its exact boundary and rejects blanks or invalid numbers", () => {
  const { left, right, plan } = createPair(
    "编号,金额\na,0.1\nb,0.100\nc,坏数据\nd,1.23\ne,1e-7\nf,0",
    "编号,金额\na,0.3\nb,0.30001\nc,1\nd,\ne,4e-7\nf,-0.2",
  );
  plan.fields[0].tolerance = "0.2";
  const report = reconcileTables(left, right, plan);
  assert.deepEqual(report.items.map(item => item.fields[0]), [
    { status: "same", delta: "0.2" }, { status: "different", delta: "0.20001" },
    { status: "unverified" }, { status: "unverified" }, { status: "same", delta: "0.0000003" }, { status: "same", delta: "-0.2" },
  ]);
  assert.equal(parseCSV(reconciliationCsv(report, left, right, plan)).rows[0].字段结果1, "容差内");
});

test("leading zeroes and whitespace remain meaningful unless whitespace trimming is selected", () => {
  const { left, right, plan } = createPair("编号,金额\n001,9\n A ,2", "编号,金额\n1,9\nA,2");
  const exact = reconcileTables(left, right, plan);
  assert.equal(exact.pairedCount, 0);
  assert.equal(exact.items.find(item => item.leftRows[0] === 1).key[0], " A ");
  const trimmed = reconcileTables(left, right, { ...plan, trimKeys: true });
  assert.equal(trimmed.counts.same, 1);
  assert.equal(trimmed.counts.leftOnly, 1);
  assert.equal(trimmed.counts.rightOnly, 1);
  assert.equal(parseCSV("编号,金额\n A ,2").rows[0].编号, "A");
});

test("composite keys distinguish separators inside values and export each key as its own column", () => {
  const { left, right, plan } = createPair("编号,门店,金额\nA / B,C,13\nA,B / C,39", "编号,门店,金额\nA,B / C,39\nA / B,C,13");
  plan.keys.push({ left: "门店", right: "门店" });
  const report = reconcileTables(left, right, plan);
  assert.deepEqual(report.items.map(item => item.rightRows), [[1], [0]]);
  const exported = parseCSV(reconciliationCsv(report, left, right, plan));
  assert.deepEqual(exported.rows.map(row => [row["键1 编号 ↔ 编号"], row["键2 门店 ↔ 门店"]]), [["A / B", "C"], ["A", "B / C"]]);
});

test("duplicate rows on both sides never produce a Cartesian match", () => {
  const { left, right, plan } = createPair("编号,金额\nD,1\nD,2\nD,3", "编号,金额\nD,3\nD,1");
  const report = reconcileTables(left, right, plan);
  assert.equal(report.pairedCount, 0);
  assert.deepEqual(report.items, [{ key: ["D"], status: "duplicate", leftRows: [0, 1, 2], rightRows: [0, 1], fields: [] }]);
  const [row] = parseCSV(reconciliationCsv(report, left, right, plan)).rows;
  assert.equal(row.基准记录序号, "1、2、3");
  assert.equal(row.对照记录序号, "1、2");
});

test("manual pairing checks only the chosen records and keeps a final unconfirmed candidate separate", () => {
  const { left, right, plan } = createPair(
    "编号,金额\n004,35.00\n004,45.00\n005,7.15", "编号,金额\n004,45.00\n004,34.95\n005,7.15",
  );
  const original = JSON.stringify([left, right]);
  const selected = { leftRow: 0, rightRow: 1 };
  const initial = reconcileTables(left, right, plan);
  assert.equal(initial.pairedCount, 1);
  assert.equal(initial.items[0].status, "duplicate");
  const selectedPlan = { ...plan, manualPairs: [selected] };
  const first = reconcileTables(left, right, selectedPlan);
  assert.equal(first.pairedCount, 2);
  assert.deepEqual(first.items[0].fields, previewReconcilePair(left.rows[0], right.rows[1], plan.fields));
  assert.deepEqual(first.items[0], { key: ["004"], leftRows: [0], rightRows: [1], status: "different", fields: [{ delta: "-0.05", status: "different" }], pairing: "manual" });
  assert.deepEqual(first.items[1], { key: ["004"], leftRows: [1], rightRows: [0], status: "duplicate", fields: [], pairing: "remaining" });
  const csv = parseCSV(reconciliationCsv(first, left, right, selectedPlan));
  assert.deepEqual(csv.rows.map(row => row.配对方式), ["手工确认", "待配对", "自动配对"]);
  assert.equal(csv.rows[0].基准记录序号, "1");
  assert.equal(csv.rows[0].对照记录序号, "2");
  assert.match(reconciliationMarkdown(first, left, right, selectedPlan), /其中 1 项由使用者确认/u);
  const second = reconcileTables(left, right, { ...selectedPlan, manualPairs: [selected, { leftRow: 1, rightRow: 0 }] });
  assert.equal(second.pairedCount, 3);
  assert.equal(second.counts.duplicate, 0);
  assert.deepEqual(reconcileTables(left, right, { ...selectedPlan, manualPairs: [] }), initial);
  assert.equal(JSON.stringify([left, right]), original);
});

test("manual pairing rejects repeated use, unrelated keys, unique keys and invalid row numbers", () => {
  const { left, right, plan } = createPair("编号,金额\nD,1\nD,2\nE,3", "编号,金额\nD,2\nD,1\nE,3");
  const pair = { leftRow: 0, rightRow: 1 };
  const run = manualPairs => reconcileTables(left, right, { ...plan, manualPairs });
  assert.throws(() => run([pair, { leftRow: 0, rightRow: 0 }]), /只能手工配对一次/);
  assert.throws(() => run([pair, { leftRow: 1, rightRow: 1 }]), /只能手工配对一次/);
  assert.throws(() => run([{ leftRow: 0, rightRow: 2 }]), /同一组重复编号/);
  assert.throws(() => run([{ leftRow: 2, rightRow: 2 }]), /同一组重复编号/);
  assert.throws(() => run([{ leftRow: -1, rightRow: 0 }]), /记录已失效/);
  assert.throws(() => run([{ leftRow: 0, rightRow: 0.5 }]), /记录已失效/);
});

test("suggestions distinguish one-to-one and grouped overlap without folding leading zeroes", () => {
  const left = parseCSV("订单编号,金额\nA,2\nA,2\nB,2\n001,3");
  const right = parseCSV("order_id,金额\nA,2\nB,7\n1,3");
  assert.deepEqual(suggestReconcileKeys(left, right), [{ left: "订单编号", right: "order_id", paired: 1, grouped: 1, leftDistinct: 3, rightDistinct: 3, document: true }]);
});

test("invoice aliases suggest document grouping even when only stock codes match one to one", () => {
  const left = parseCSV("InvoiceNo,StockCode,金额\n001,A,2\n001,B,3\n002,C,5\n002,D,1");
  const right = parseCSV("发票号码,StockCode,金额\n002,D,1\n001,B,3\n001,A,2\n002,C,5");
  const suggestions = suggestReconcileKeys(left, right);
  assert.deepEqual(suggestions[0], { left: "InvoiceNo", right: "发票号码", paired: 0, grouped: 2, leftDistinct: 2, rightDistinct: 2, document: true });
  assert.equal(suggestions[1].left, "StockCode");
  assert.equal(suggestions[1].paired, 4);
  assert.ok(suggestions.every(suggestion => suggestion.left !== "金额"));
});

test("rejects invalid mappings and invalid tolerances before comparison", () => {
  const { left, right, plan } = makeReconcileDemo();
  assert.throws(() => reconcileTables(left, left, plan), /不同/);
  assert.throws(() => reconcileTables(left, right, { ...plan, keys: [...plan.keys, ...plan.keys] }), /不重复/);
  assert.throws(() => reconcileTables(left, right, { ...plan, fields: [{ ...plan.fields[0], right: "未知字段" }] }), /待核对字段/);
  for (const tolerance of ["-0.01", "", "abc", "Infinity", "1%"])
    assert.throws(() => reconcileTables(left, right, { ...plan, fields: [{ ...plan.fields[0], tolerance }] }), /非负数字/);
});

test("CSV includes matches, protects spreadsheet values and reports signed numeric differences", () => {
  const { left, right, plan } = makeReconcileDemo();
  left.rows[1].活动 = "  =SUM(3+5)";
  const report = reconcileTables(left, right, plan);
  const data = parseCSV(reconciliationCsv(report, left, right, plan));
  assert.equal(data.rows.length, 7);
  assert.equal(data.rows[0]["键1 报名编号 ↔ 报名编号"], "'001");
  assert.equal(data.rows[1]["基准值2 活动"], "'  =SUM(3+5)");
  assert.equal(data.rows[1]["差额1（对照−基准）"], "-5");
  assert.match(reconciliationMarkdown(report, left, right, plan), /数值容差 0\.01，差额为对照值减基准值/);
});

test("policy extraction requires one explicit currency amount and absolute-difference limit", () => {
  assert.deepEqual(readMonetaryTolerance("单笔金额差额的绝对值不得超过 １，０００．２０ 元。"), { value: "1000.2", unit: "元", inclusive: true });
  assert.deepEqual(readMonetaryTolerance("金额绝对差额须小于 0.05 美元。"), { value: "0.05", unit: "美元", inclusive: false });
  for (const quote of [
    "单笔金额不得超过 5 元。", "绝对差额不超过 5%。", "绝对差额不超过 5。",
    "金额差额绝对值不超过 5 元（仅第一季度）。", "不得采用绝对差额不超过 5 元的规则。",
    "绝对差额不超过 5 元，但高风险订单除外。", "绝对差额不超过 -5 元。",
  ]) assert.equal(readMonetaryTolerance(quote), null, quote);
});

test("an applied policy changes the exact boundary and leaves evidence in both exports", () => {
  const { left, right, plan } = makeReconcileDemo();
  const original = JSON.stringify([left, right]);
  const policy = {
    id: "test-policy-2026", index: 3, quoteIndex: 0, title: "校园活动对账（合成）",
    version: "2026", section: "金额核查", source: "测试制度", quote: "金额差额绝对值不超过 5 元。",
  };
  const case002 = report => report.items.find(item => item.key?.[0] === "002");
  const manual = reconcileTables(left, right, plan);
  assert.equal(case002(manual).status, "different");
  plan.fields[0].policy = policy;
  const cited = reconcileTables(left, right, plan);
  assert.deepEqual(case002(cited).fields[0], { status: "same", delta: "-5" });
  assert.equal(cited.counts.duplicate, manual.counts.duplicate);
  const csv = parseCSV(reconciliationCsv(cited, left, right, plan));
  const exported = csv.rows.find(row => row["键1 报名编号 ↔ 报名编号"] === "'002");
  assert.match(exported.制度依据1, /≤ 5 元.*2026 版.*金额核查.*第 3 段/);
  assert.match(reconciliationMarkdown(cited, left, right, plan), /原文「金额差额绝对值不超过 5 元。」/);
  plan.fields[0].policy = { ...policy, quote: "金额差额绝对值小于 5 元。" };
  assert.equal(case002(reconcileTables(left, right, plan)).status, "different");
  plan.fields[0].policy = { ...policy, quote: "报销金额不超过 100 元。" };
  assert.throws(() => reconcileTables(left, right, plan), /重新选择原文/);
  delete plan.fields[0].policy;
  assert.deepEqual(reconcileTables(left, right, plan), manual);
  assert.equal(JSON.stringify([left, right]), original);
});

test("review bundle roundtrips parsed cells, policy provenance and the exact report without storing the report", async () => {
  const { left, right, plan } = makeReconcileDemo();
  plan.manualPairs = [{ leftRow: 4, rightRow: 2 }];
  plan.fields[0].policy = { id: "policy-p2-test", title: "合成政策", version: "2026", source: "测试", index: 1, quoteIndex: 0, quote: "金额差额绝对值不超过 5 元。" };
  const report = reconcileTables(left, right, plan);
  const bundle = await createReconcileReview({ left, right, plan, report, credentials: { key: "not-serialized" }, image: undefined });
  const exported = JSON.parse(await bundle.text());
  assert.equal(exported.format, "datapilot-reconciliation");
  assert.equal(exported.version, 1);
  assert.equal(exported.body.photo, undefined);
  assert.equal(exported.body.report, undefined);
  assert.equal(JSON.stringify(exported).includes("not-serialized"), false);
  const result = await inspectReconcileReview(bundle);
  assert.deepEqual(result.report, report);
  assert.deepEqual(result.notes, []);
  assert.equal(result.report.items.find(item => item.pairing === "manual").leftRows[0], 4);
  assert.deepEqual(result.left.rows, left.rows);
  assert.deepEqual(result.plan, plan);
  assert.match(result.checksum, /^[a-f0-9]{64}$/);
});

test("review rejects altered data, misreported results and invalid schemas even when rehashed", async () => {
  const { left, right, plan } = makeReconcileDemo();
  const blob = await createReconcileReview({ left, right, plan, report: reconcileTables(left, right, plan) });
  const raw = await blob.text();
  const parse = () => JSON.parse(raw);
  const file = value => new Blob([JSON.stringify(value)]);
  const reseal = value => ({ ...value, checksum: createHash("sha256").update(JSON.stringify(value.body)).digest("hex") });
  await assert.rejects(inspectReconcileReview(file({ ...parse(), version: 3 })), /版本/);
  await assert.rejects(inspectReconcileReview(file({ ...parse(), version: 5 })), /版本暂不支持/);
  await assert.rejects(inspectReconcileReview(file({ ...parse(), version: 2 })), /版本与人工复核记录不一致/);
  const changed = parse();
  changed.body.left.rows[0][1] = "80.01";
  await assert.rejects(inspectReconcileReview(file(changed)), /文件校验失败/);
  await assert.rejects(inspectReconcileReview(file(reseal(changed))), /复算结果/);
  const malformed = parse();
  malformed.body.left.rows[0].pop();
  await assert.rejects(inspectReconcileReview(file(reseal(malformed))), /表格、字段或引用不完整/);
});

test("review notes travel with the recomputed findings and cannot annotate other rows", async () => {
  const { left, right, plan } = makeReconcileDemo();
  const report = reconcileTables(left, right, plan);
  const index = report.items.findIndex(item => item.key?.[0] === "002");
  const notes = [{ index, status: "waiting", text: "=来源回单待补" }];
  const pack = await createReconcileReview({ left, right, plan, report, notes });
  const envelope = JSON.parse(await pack.text());
  assert.equal(envelope.version, 2);
  assert.deepEqual((await inspectReconcileReview(pack)).notes, notes);
  assert.deepEqual((await inspectReconcileReview(pack)).report, report);

  const csv = parseCSV(reconciliationCsv(report, left, right, plan, notes));
  assert.equal(csv.rows[index].人工复核状态, "待补材料");
  assert.equal(csv.rows[index].人工复核说明, "'=来源回单待补");
  assert.equal(csv.rows[index].结果, "字段有差异");
  assert.match(reconciliationMarkdown(report, left, right, plan, notes), /待补材料 1 项/);

  const same = report.items.findIndex(item => item.status === "same");
  await assert.rejects(createReconcileReview({ left, right, plan, report, notes: [{ ...notes[0], index: same }] }), /与对账结果不对应/);
  await assert.rejects(createReconcileReview({ left, right, plan, report, notes: [...notes, ...notes] }), /与对账结果不对应/);
  envelope.body.notes[0].index = 39999;
  await assert.rejects(inspectReconcileReview(new Blob([JSON.stringify(envelope)])), /文件校验失败/);
  envelope.checksum = createHash("sha256").update(JSON.stringify(envelope.body)).digest("hex");
  await assert.rejects(inspectReconcileReview(new Blob([JSON.stringify(envelope)])), /与对账结果不对应/);
});

test("notes follow the same findings when result indexes move and drop when paired rows change", () => {
  const { left, right, plan } = makeReconcileDemo();
  const before = reconcileTables(left, right, plan);
  const different = before.items.findIndex(item => item.key?.[0] === "002");
  const duplicate = before.items.findIndex(item => item.status === "duplicate");
  const notes = [{ index: different, status: "waiting", text: "补到账回单" }, { index: duplicate, status: "checked", text: "核对重复报名" }];
  const reordered = { ...before, items: [...before.items].reverse() };
  assert.deepEqual(carryReconcileNotes(notes, before, reordered).map(note => reordered.items[note.index].key[0]).sort(), ["002", "004"]);
  const paired = reconcileTables(left, right, { ...plan, manualPairs: [{ leftRow: 4, rightRow: 2 }] });
  const kept = carryReconcileNotes(notes, before, paired);
  assert.deepEqual(kept, [{ ...notes[0], index: paired.items.findIndex(item => item.key?.[0] === "002") }]);
});

test("review can include original photo bytes and validated cell locations", async () => {
  const { left, right, plan } = createPair("编号,金额\n002,320.50", "编号,金额\n002,300.50");
  const png = readFileSync("public/image-table-sample.png");
  const photo = new File([png], "票据.png", { type: "image/png" });
  const cells = [[{ x: 0.1, y: 0.1, width: 0.2, height: 0.1 }, { x: 0.4, y: 0.1, width: 0.2, height: 0.1 }]];
  const report = reconcileTables(left, right, plan);
  const bundle = await createReconcileReview({ left, right, plan, report, image: { file: photo, sample: true, cells } });
  const result = await inspectReconcileReview(bundle);
  assert.deepEqual(result.image.cells, cells);
  assert.deepEqual(Buffer.from(await result.image.file.arrayBuffer()), png);
  assert.equal(result.report.items[0].fields[0].delta, "-20");
  const broken = JSON.parse(await bundle.text());
  broken.body.photo.cells = [];
  broken.checksum = createHash("sha256").update(JSON.stringify(broken.body)).digest("hex");
  await assert.rejects(inspectReconcileReview(new Blob([JSON.stringify(broken)])), /原图位置/);
});

test("the built-in receipt walkthrough opens with the original synthetic receipt and recomputes its focal issue", async () => {
  const packageBytes = readFileSync("public/receipt-review-example.json");
  const review = await inspectReconcileReview(new Blob([packageBytes]));
  const issue = review.report.items.find(item => item.key?.[0] === "002");
  assert.equal(issue.status, "different");
  assert.equal(issue.fields[0].delta, "-20");
  assert.equal(review.left.rows[issue.leftRows[0]].金额, "320.50");
  assert.equal(review.right.rows[issue.rightRows[0]].登记金额, "300.50");
  assert.equal(readMonetaryTolerance(review.plan.fields[0].policy.quote).value, "5");
  assert.equal(review.plan.fields[0].policy.version, "2026");
  assert.deepEqual(Buffer.from(await review.image.file.arrayBuffer()), readFileSync("public/image-table-sample.png"));
});

test("receipt evidence follows the replacement key and preserves the original amount", async () => {
  const { left, right, plan, report } = await inspectReconcileReview(new File([readFileSync("public/receipt-review-example.json")], "复核.json"));
  const original = report.items.find(item => item.key?.[0] === "002");
  const lookup = text => structuredClone(verifyReplacement(left, report, plan, parseCSV("登记编号,登记金额\n" + text)));
  const result = lookup("002,320.50\n001,450");
  const match = indexRevisions(result)(original);
  assert.equal(match.status, "resolved");
  assert.deepEqual(match.after[0].rightRows, [0]);
  assert.deepEqual(followUpFieldValues(match, left, right, result, plan)[0], {
    label: "金额 ↔ 登记金额", base: "320.50", before: "300.50", after: "320.50", beforeDelta: "-20", afterDelta: "0",
  });
  assert.equal(indexRevisions(lookup("002,310.50"))(original).after[0].fields[0].delta, "-10");
  assert.equal(indexRevisions(lookup("002,320.50\n002,300.50"))(original), undefined);
  assert.equal(indexRevisions(lookup("001,450"))(original).after[0].status, "leftOnly");
  assert.equal(original.fields[0].delta, "-20");
});

test("follow-up distinguishes resolved, persistent, new and vanished keys with the original rules", () => {
  const { left, right, plan } = createPair(
    "编号,金额\n001,10.00\n002,20\n003,30\n004,45\n004,55",
    "编号,金额\n001,9.00\n002,20\n004,45\n007,9",
  );
  plan.manualPairs = [{ leftRow: 3, rightRow: 2 }];
  const prior = reconcileTables(left, right, plan);
  const updated = parseCSV("编号,金额\n008,2\n004,45\n002,21\n001,10.00", "新版.csv");
  const before = JSON.stringify([left, right, plan, prior]);
  const followUp = verifyReplacement(left, prior, plan, updated);
  assert.deepEqual(followUp.counts, { resolved: 1, persistent: 1, new: 2, absent: 1, ambiguous: 1 });
  const resolved = followUp.items.find(item => item.key[0] === "001");
  assert.deepEqual(followUpFieldValues(resolved, left, right, followUp, plan), [{
    label: "金额 ↔ 金额", base: "10.00", before: "9.00", after: "10.00", beforeDelta: "-1", afterDelta: "0",
  }]);
  const csv = parseCSV(followUpCsv(left, right, followUp, plan));
  const csvRecord = csv.rows.find(row => row.键1 === "'001");
  assert.equal(csvRecord.复验结论, "已修正");
  assert.equal(csvRecord.原对照行, "1");
  assert.equal(csvRecord.新版对照行, "4");
  assert.equal(JSON.stringify([left, right, plan, prior]), before);
});

test("follow-up preserves version-specific missing rows and requires the original replacement columns", () => {
  const { left, right, plan } = createPair("编号,金额\n,3\n002,5", "编号,金额\n,4\n002,5");
  const prior = reconcileTables(left, right, plan);
  const updated = parseCSV("编号,金额\n,4\n002,5");
  const outcome = verifyReplacement(left, prior, plan, updated);
  assert.deepEqual(outcome.counts, { resolved: 0, persistent: 0, new: 0, absent: 0, ambiguous: 3 });
  assert.equal(outcome.items.filter(item => item.before.length && item.after.length).length, 1);
  assert.throws(() => verifyReplacement(left, prior, plan, parseCSV("编号,新金额\n002,5")), /缺少原规则使用的字段「金额」/);
});

test("revision handoff rebuilds both reports, preserves notes and exports the exact same evidence", async () => {
  const { left, right, plan } = createPair("编号,金额\n001,10\n002,20", "编号,金额\n001,8\n002,20");
  const report = reconcileTables(left, right, plan);
  const revised = parseCSV("编号,金额\n002,19\n001,10", "报销修订版.csv");
  const followUp = verifyReplacement(left, report, plan, revised);
  const notes = [{ index: 0, status: "checked", text: "已和回单核对" }];
  const archive = await createReconcileReview({ left, right, plan, report, followUp, notes });
  const raw = JSON.parse(await archive.text());
  assert.equal(raw.version, 3);
  assert.deepEqual(Object.keys(raw.body.revision), ["table", "resultHash"]);
  assert.match(raw.body.revision.resultHash, /^[a-f0-9]{64}$/);
  const replay = await inspectReconcileReview(archive);
  assert.deepEqual(replay.report, report);
  assert.deepEqual(replay.notes, notes);
  assert.deepEqual(replay.followUp.updated.rows, revised.rows.map(row => ({ ...row })));
  assert.equal(replay.followUp.updated.name, revised.name);
  assert.equal(followUpCsv(replay.left, replay.right, replay.followUp, replay.plan), followUpCsv(left, right, followUp, plan));
  const originalOnly = await createReconcileReview({ left, right, plan, report, notes });
  assert.equal(JSON.parse(await originalOnly.text()).version, 2);
  assert.equal((await inspectReconcileReview(originalOnly)).followUp, undefined);
});

test("revision handoff rejects a different revised result and incompatible version data", async () => {
  const { left, right, plan } = createPair("编号,金额\n001,10", "编号,金额\n001,8");
  const report = reconcileTables(left, right, plan);
  const followUp = verifyReplacement(left, report, plan, parseCSV("编号,金额\n001,10", "新版.csv"));
  const archive = await createReconcileReview({ left, right, plan, report, followUp });
  const raw = JSON.parse(await archive.text());
  assert.equal((await inspectReconcileReview(archive)).followUp.counts.resolved, 1);
  const seal = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const file = value => new Blob([JSON.stringify(value)]);
  await assert.rejects(inspectReconcileReview(file({ ...raw, version: 1 })), /版本与新版对照表不一致/);

  raw.body.revision.table.rows[0][1] = "9";
  await assert.rejects(inspectReconcileReview(file(raw)), /文件校验失败/);
  raw.checksum = seal(raw.body);
  await assert.rejects(inspectReconcileReview(file(raw)), /本机复验结果与文件中的新版结果指纹不一致/);
});

test("matches 20,000 rows on each side in independent source order", () => {
  const { left, right, plan } = createPair("编号,金额\n1,1", "编号,金额\n1,1");
  left.rows = Array.from({ length: 20_000 }, (_, i) => ({ 编号: `ID${i}`, 金额: `${i}.25` }));
  right.rows = [...left.rows].reverse();
  const report = reconcileTables(left, right, plan);
  assert.equal(report.counts.same, 20_000);
  assert.deepEqual(report.items[0].rightRows, [19_999]);
  right.rows.push(right.rows[0]);
  assert.throws(() => reconcileTables(left, right, plan), /20,000/);
});

test("offline reconciliation report includes policy, notes, exact differences and each table's record positions", () => {
  const { left, right, plan } = createPair("编号,金额,内部备注\n001,320.50,关闭的内部字段\n002,450.00,忽略", "编号,金额\n002,450.00\n001,300.50");
  plan.fields[0].policy = { id: "policy-review-html", title: "报销细则", version: "2026", section: "活动经费", source: "校内制度", index: 2, quoteIndex: 0, quote: "金额差额绝对值不超过 5 元。" };
  const report = reconcileTables(left, right, plan);
  const noteIndex = report.items.findIndex(item => item.key?.[0] === "001");
  const notes = [{ index: noteIndex, status: "checked", text: "复核意见 <金额> & 回单" }];
  const followUp = verifyReplacement(left, report, plan, parseCSV("编号,金额\n001,320.50\n002,450.00", "新版<台账>.csv"));
  const html = reconciliationReportHtml({ left, right, plan, report, notes, followUp });
  assert.match(html, /id="initial"[\s\S]*<summary>001 <span[^>]+>字段有差异/u);
  assert.match(html, /id="revision"[\s\S]*<summary>001 <span[^>]+>已修正/u);
  assert.match(html, /<dt>基准行<\/dt><dd>1<\/dd>[\s\S]*<dt>初版对照行<\/dt><dd>2<\/dd>[\s\S]*<dt>新版对照行<\/dt><dd>1<\/dd>/u);
  const revisedFieldValues = [...html.split('id="revision"')[1].matchAll(/class="cell-value">([^<]*)<\/span>/gu)].map(match => match[1]);
  assert.deepEqual(revisedFieldValues, ["320.50", "300.50", "320.50", "-20", "0"]);
  assert.match(html, /2026 版 · 活动经费 · 第 2 段第 1 句[\s\S]*金额差额绝对值不超过 5 元。/u);
  assert.match(html, /已复核 · 复核意见 &lt;金额&gt; &amp; 回单/u);
  assert.ok(html.includes("新版&lt;台账&gt;.csv"));
  assert.doesNotMatch(html, /<台账>|关闭的内部字段|<script|https?:\/\//u);
});

test("offline report omits an unrun revision and reports a completed empty revision distinctly", () => {
  const { left, right, plan } = createPair("编号,金额\n001,100", "编号,金额\n001,100");
  const report = reconcileTables(left, right, plan);
  const initial = { left, right, plan, report, notes: [] };
  const before = reconciliationReportHtml(initial);
  assert.match(before, /当前没有待核验的明细/u);
  assert.doesNotMatch(before, /id="revision"/u);
  const after = reconciliationReportHtml({ ...initial, followUp: verifyReplacement(left, report, plan, parseCSV("编号,金额\n001,100", "新版.csv")) });
  assert.match(after, /id="revision"[\s\S]*暂无需要追踪的记录/u);
  assert.match(after, /Content-Security-Policy[^>]+default-src 'none'/u);
});

test("offline evidence links distinguish separately paired rows and omit unrendered earlier records", () => {
  const { left, right, plan } = createPair("编号,金额\nDUP,10\nDUP,20\nA,2\nNEW,3", "编号,金额\nDUP,9\nDUP,20\nA,1\nNEW,3");
  plan.manualPairs = [{ leftRow: 0, rightRow: 0 }];
  const report = reconcileTables(left, right, plan);
  const revised = parseCSV("编号,金额\nDUP,10\nDUP,20\nA,2\nNEW,5", "新版.csv");
  const followUp = structuredClone(verifyReplacement(left, report, plan, revised));
  const html = reconciliationReportHtml({ left, right, plan, report, notes: [], followUp });
  const ids = [...html.matchAll(/\bid="([^"]+)"/gu)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, target] of html.matchAll(/href="#([^"]+)"/gu)) assert.ok(ids.includes(target), target);
  assert.match(html, /href="#initial-group-different">字段有差异<\/a>/u);
  assert.match(html, /href="#revision-group-ambiguous">需单独核对<\/a>/u);
  const duplicateId = `revision-evidence-${followUp.items.findIndex(item => item.key?.[0] === "DUP") + 1}`;
  const newId = `revision-evidence-${followUp.items.findIndex(item => item.key?.[0] === "NEW") + 1}`;
  const evidence = id => html.split(`id="${id}"`)[1].split("</details>")[0];
  const duplicateIds = report.items.flatMap((item, index) => item.key?.[0] === "DUP" ? [`initial-evidence-${index + 1}`] : []);
  assert.equal(duplicateIds.length, 2);
  const duplicateLinks = [...evidence(duplicateId).matchAll(/href="#(initial-evidence-\d+)"/gu)].map(match => match[1]);
  assert.deepEqual(duplicateLinks, duplicateIds);
  for (const id of duplicateIds) assert.ok(evidence(id).includes(`href="#${duplicateId}"`));
  assert.match(evidence(duplicateId), /基准第 1 条[\s\S]*基准第 2 条/u);
  assert.doesNotMatch(evidence(newId), /查看初版证据/u);
});

test("workbook evidence distinguishes original sheet rows from record numbers and survives handoff", async () => {
  const { plan } = createPair("编号,金额\n0007,12", "编号,金额\n0007,11");
  const left = importSheet({ sheet: "申报明细", data: [["活动"], ["编号", "金额"], [], ["0007", "9007199254740993.01"]] }, "基准", { header: 1, types: {}, trackWorksheetRows: true });
  const right = importSheet({ sheet: "初版流水", data: [["编号", "金额"], ["0007", "9007199254740993.00"]] }, "原对照", { header: 0, types: {}, trackWorksheetRows: true });
  const revised = importSheet({ sheet: "修订流水", data: [["编号", "金额"], [], [], ["0007", "9007199254740993.01"]] }, "新版", { header: 0, types: {}, trackWorksheetRows: true });
  const report = reconcileTables(left, right, plan);
  assert.equal(report.items[0].fields[0].delta, "-0.01");
  const followUp = verifyReplacement(left, report, plan, revised);
  const envelope = await createReconcileReview({ left, right, plan, report, followUp });
  const replayed = await inspectReconcileReview(envelope);
  assert.deepEqual(replayed.left.worksheet, { name: "申报明细", headerRow: 2, rowNumbers: [4] });
  assert.deepEqual(replayed.followUp.updated.worksheet, { name: "修订流水", headerRow: 1, rowNumbers: [4] });
  const [record] = parseCSV(followUpCsv(replayed.left, replayed.right, replayed.followUp, plan)).rows;
  assert.equal(record.基准行, "1");
  assert.equal(record.基准工作表行, "申报明细 · 第 4 行");
  assert.equal(record.原对照工作表行, "初版流水 · 第 2 行");
  assert.equal(record.新版工作表行, "修订流水 · 第 4 行");
  assert.match(reconciliationReportHtml({ ...replayed, followUp: replayed.followUp }), /申报明细 · 第 4 行/u);
  const broken = { ...left, worksheet: { ...left.worksheet, rowNumbers: [2] } };
  await assert.rejects(createReconcileReview({ left: broken, right, plan, report }), /表格、字段或引用不完整/u);
});

test("rule templates carry row-independent settings and can be applied to a different batch", async () => {
  const original = createPair("编号,金额\n001,10", "编号,金额\n001,10").plan;
  const raw = exportReconcileRuleTemplate({ ...original, trimKeys: true, manualPairs: [{ leftRow: 3, rightRow: 4 }], rows: ["上一批的值"] });
  assert.doesNotMatch(raw, /manualPairs|上一批的值|leftRow|rightRow/);
  const rules = await readReconcileRuleTemplate(new Blob([raw]));
  const nextLeft = parseCSV("报销编号,金额\nR-001,23");
  const nextRight = parseCSV("付款编号,实付\n R-001 ,22.99");
  await assert.rejects(async () => resolveReconcileRuleTemplate(rules, nextLeft, nextRight, []), /匹配字段/);
  const adjusted = { ...rules, keys: [{ left: "报销编号", right: "付款编号" }], fields: [{ ...rules.fields[0], right: "实付", tolerance: "0.01" }] };
  const loaded = resolveReconcileRuleTemplate({ ...adjusted, manualPairs: [{ leftRow: 15, rightRow: 0 }] }, nextLeft, nextRight, []);
  assert.equal(loaded.manualPairs, undefined);
  assert.equal(reconcileTables(nextLeft, { ...nextRight, id: "other-batch" }, loaded).counts.same, 1);
  const invalid = { ...adjusted, fields: [{ ...adjusted.fields[0], tolerance: "-0.01" }] };
  assert.throws(() => resolveReconcileRuleTemplate(invalid, nextLeft, nextRight, []), /非负数字/);
  await assert.rejects(readReconcileRuleTemplate(new Blob([raw.replace('"version": 1', '"version": 2')])), /版本不受支持/);
  await assert.rejects(readReconcileRuleTemplate(new Blob(["x".repeat(65537)])), /64 KB/);
});

test("portable policy references rebind to the identical passage and reject changed documents", async () => {
  const { left, right, plan } = createPair("编号,金额\n001,10", "编号,金额\n001,9");
  const cited = { id: "old-local:p2:1:abc", title: "报销细则", version: "2026", source: "活动手册", index: 1, quoteIndex: 0, quote: "金额差额绝对值小于 1 元。" };
  plan.fields[0].policy = cited;
  const rules = await readReconcileRuleTemplate(new Blob([exportReconcileRuleTemplate(plan)]));
  assert.throws(() => resolveReconcileRuleTemplate(rules, left, right, []), /缺少模板引用的条款/);
  assert.throws(() => resolveReconcileRuleTemplate(rules, left, right, [{ ...cited, id: "new-local:p2:1:def" }]), /缺少模板引用的条款/);
  assert.throws(() => resolveReconcileRuleTemplate(rules, left, right, [{ ...cited, id: "new-local:p2:1:abc", version: "2027" }]), /缺少模板引用的条款/);
  const current = { ...cited, id: "new-local:p2:1:abc" };
  const restored = resolveReconcileRuleTemplate(rules, left, right, [current]);
  assert.deepEqual(restored.fields[0].policy, current);
  assert.equal(reconcileTables(left, right, restored).counts.different, 1);
});

test("grouped amount reconciliation handles split payments, negative corrections and invalid source values", () => {
  const { left, right, plan } = createPair(
    "编号,金额\n001,9007199254740993.01\n002,1.25\n002,1.25\n003,12\n003,\n004,2\n004,3\n006,10\n006,-2",
    "编号,金额\n001,9007199254740992.00\n001,1.00\n002,1.00\n002,1.20\n003,12\n005,20\n005,1\n006,8.00",
  );
  plan.mode = "sum";
  plan.fields[0].tolerance = "0.01";
  const report = reconcileTables(left, right, plan);
  const item = code => report.items.find(entry => entry.key?.[0] === code);
  assert.deepEqual(report.counts, { different: 1, leftOnly: 1, rightOnly: 1, duplicate: 0, missing: 0, unverified: 1, same: 2 });
  assert.equal(report.pairedCount, 4);
  assert.deepEqual(item("001").rightRows, [0, 1]);
  assert.deepEqual(item("001").fields[0], { status: "same", delta: "-0.01", totals: { left: "9007199254740993.01", right: "9007199254740993", invalidLeft: 0, invalidRight: 0 } });
  assert.equal(item("002").fields[0].delta, "-0.3");
  assert.deepEqual(item("003").fields[0], { status: "unverified", totals: { left: null, right: "12", invalidLeft: 1, invalidRight: 0 } });
  assert.equal(item("004").fields[0].totals.left, "5");
  assert.equal(item("005").fields[0].totals.right, "21");
  assert.equal(item("006").fields[0].delta, "0");
  for (const [side, dataset] of [["leftRows", left], ["rightRows", right]]) {
    assert.deepEqual(report.items.flatMap(entry => entry[side]).sort((a, b) => a - b), dataset.rows.map((_, index) => index));
  }
  const csv = parseCSV(reconciliationCsv(report, left, right, plan)).rows;
  assert.equal(csv[0]["基准合计1 金额"], "9007199254740993.01");
  assert.equal(csv[2].基准无法汇总记录数1, "1");
  assert.equal(csv[2]["基准合计1 金额"], null);
  assert.throws(() => reconcileTables(left, right, { ...plan, manualPairs: [{ leftRow: 0, rightRow: 0 }] }), /手工配对/);
  assert.throws(() => reconcileTables(left, right, { ...plan, fields: [{ ...plan.fields[0], kind: "text" }] }), /合计的手工容差/);
});

test("grouped amount comparisons preserve exact totals beyond any one input cell", () => {
  const largest = "9".repeat(40), prior = "9".repeat(39) + "8";
  const { left, right, plan } = createPair(`编号,金额\nA,${largest}\nA,${largest}`, `编号,金额\nA,${largest}\nA,${prior}`);
  const result = reconcileTables(left, right, { ...plan, mode: "sum" });
  const field = result.items[0].fields[0];
  assert.equal(field.totals.left, (BigInt(largest) * 2n).toString());
  assert.equal(field.totals.right, (BigInt(largest) * 2n - 1n).toString());
  assert.equal(field.delta, "-1");
});

test("difference sorting compares exact magnitudes, preserves tied order and puts unavailable values last", () => {
  const entries = [
    ["unknown-first", undefined], ["small", "-0.001"], ["tied-first", "-42.01"],
    ["below-double-precision", "9007199254740993.01"], ["zero", "0"], ["tied-second", "42.01"],
    ["largest-double-precision", "-9007199254740993.02"], ["largest", "9".repeat(300)], ["unknown-last", undefined],
  ];
  const ordered = orderByReconcileDifference(entries, entry => entry[1]);
  assert.deepEqual(ordered.map(entry => entry[0]), ["largest", "largest-double-precision", "below-double-precision", "tied-first", "tied-second", "small", "zero", "unknown-first", "unknown-last"]);
  assert.equal(entries[0][0], "unknown-first");
});

test("scoped exports use the supplied order while retaining original row evidence and review notes", () => {
  const { left, right, plan } = createPair("编号,金额\nA,25\nB,60\nC,10", "编号,金额\nB,61\nC,15\nA,30");
  const report = reconcileTables(left, right, plan);
  const notes = [{ index: 0, status: "waiting", text: "A 待补回单" }, { index: 2, status: "checked", text: "C 已对照" }];
  const full = parseCSV(reconciliationCsv(report, left, right, plan, notes));
  const scoped = parseCSV(reconciliationCsv(report, left, right, plan, notes, [2, 0]));
  assert.deepEqual(scoped.columns, full.columns);
  assert.deepEqual(scoped.rows, [full.rows[2], full.rows[0]]);
  assert.deepEqual(scoped.rows.map(row => [row.对照记录序号, row.人工复核说明]), [["2", "C 已对照"], ["3", "A 待补回单"]]);
  assert.throws(() => reconciliationCsv(report, left, right, plan, notes, [99]), /已失效/);
  const newer = parseCSV("编号,金额\nA,26\nB,65\nC,10", "修订版.csv");
  const revision = verifyReplacement(left, report, plan, newer);
  const revisedFull = parseCSV(followUpCsv(left, right, revision, plan));
  const revisedScope = parseCSV(followUpCsv(left, right, revision, plan, [1, 0]));
  assert.deepEqual(revisedScope.rows, [revisedFull.rows[1], revisedFull.rows[0]]);
  assert.deepEqual(revisedScope.rows.map(row => [row.键1, row.新版对照行, row.新版差额1]), [["B", "2", "5"], ["A", "1", "1"]]);
});

test("grouped rule templates, revised amounts and review handoffs retain the group mode", async () => {
  const { left, right, plan } = createPair("编号,金额\n001,90\n001,10", "编号,金额\n001,40\n001,59");
  plan.mode = "sum";
  const report = reconcileTables(left, right, plan);
  const revised = parseCSV("编号,金额\n001,20\n001,20\n001,60", "新版.csv");
  const followUp = verifyReplacement(left, report, plan, revised);
  assert.equal(followUp.counts.resolved, 1);
  assert.deepEqual(followUpFieldValues(followUp.items[0], left, right, followUp, plan), [{
    label: "金额 ↔ 金额", base: "100", before: "99", after: "100", beforeDelta: "-1", afterDelta: "0",
  }]);
  const rulesFile = exportReconcileRuleTemplate(plan);
  assert.equal(JSON.parse(rulesFile).version, 2);
  const rules = resolveReconcileRuleTemplate(await readReconcileRuleTemplate(new Blob([rulesFile])), left, right, []);
  assert.equal(rules.mode, "sum");
  const archive = await createReconcileReview({ left, right, plan, report, followUp });
  const contents = JSON.parse(await archive.text());
  assert.equal(contents.version, 4);
  const replay = await inspectReconcileReview(archive);
  assert.equal(replay.plan.mode, "sum");
  assert.deepEqual(replay.followUp.items, followUp.items);
  const csv = parseCSV(followUpCsv(replay.left, replay.right, replay.followUp, replay.plan)).rows[0];
  assert.equal(csv.新版对照合计1, "100");
  assert.equal(csv.新版对照行, "1、2、3");
  assert.match(reconciliationReportHtml(replay), /按编号汇总核对[\s\S]*新版合计/u);
  await assert.rejects(inspectReconcileReview(new Blob([JSON.stringify({ ...contents, version: 3 })])), /版本与对账方式不一致/u);
  const initial = await inspectReconcileReview(await createReconcileReview({ left, right, plan, report }));
  assert.equal(initial.plan.mode, "sum");
  assert.equal(initial.followUp, undefined);
});

test("candidate ranking prefers exact text, then exact numbers, and exposes the actual decimal difference", () => {
  const { left, right, plan } = createPair(
    "编号,商品,金额\na,001,1.00",
    "编号,商品,金额\na,1,1.00\na,001,0.95\na,001,1.00\na,,1.00",
  );
  plan.fields[0].tolerance = "0.05";
  plan.fields.push({ left: "商品", right: "商品", kind: "text", tolerance: "0" });
  const ranked = rankReconcileCandidates(left.rows[0], right.rows.map((record, row) => ({ record, row })), plan.fields);
  assert.deepEqual(ranked.candidates.map(candidate => candidate.row), [2, 1, 3]);
  assert.deepEqual(ranked.candidates[1].fields[0], { status: "same", delta: "-0.05" });
  assert.equal(ranked.supported, 3);
  assert.equal(ranked.tiedFirst, 1);
});

test("the shortlist counts all tied rows and leaves assignments untouched", () => {
  const { left, right, plan } = createPair("编号,金额\na,1", "编号,金额\na,1\na,1\na,1\na,1");
  const rows = right.rows.map((record, row) => ({ record, row })).reverse();
  const ranked = rankReconcileCandidates(left.rows[0], rows, plan.fields);
  assert.equal(ranked.tiedFirst, 4);
  assert.deepEqual(ranked.candidates.map(candidate => candidate.row), [0, 1, 2]);
  assert.equal(reconcileTables(left, right, plan).pairedCount, 0);
  assert.equal(plan.manualPairs, undefined);
});

test("blank, invalid and outside-tolerance cells do not count as candidate evidence", () => {
  const { left, right, plan } = createPair("编号,金额\na,1", "编号,金额\na,\na,无效\na,1.01");
  assert.deepEqual(rankReconcileCandidates(left.rows[0], right.rows.map((record, row) => ({ record, row })), plan.fields), {
    candidates: [], supported: 0, tiedFirst: 0,
  });
});
