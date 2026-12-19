import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { transpileModule, ScriptTarget, ModuleKind } from "typescript";
import path from "node:path";
const reportLabel = process.argv[2];
if (reportLabel && !/^[a-z0-9-]{1,40}$/.test(reportLabel)) throw new Error("Use a lowercase report label with up to 40 letters, digits or hyphens.");
const reportFile = `outputs/intelligence-evaluation${reportLabel ? `-${reportLabel}` : ""}.json`;
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const config = {
  key: process.env.DATA_MODEL_API_KEY?.trim(),
  url: process.env.DATA_MODEL_URL,
  model: process.env.DATA_MODEL_NAME,
};
if (!config.key) {
  console.error("真实模型未配置，未执行评测。");
  process.exit(2);
}
const names = [
  "data-engine",
  "diagnostics",
  "workbench",
  "knowledge",
  "knowledge-semantic",
  "knowledge-values",
  "knowledge-revisions",
  "knowledge-grounding",
  "model-tool",
  "agent",
  "workflow-intent",
  "workflow-model",
  "knowledge-model",
];
const out = path.resolve("work/intelligence-eval");
mkdirSync(out, { recursive: true });
mkdirSync("outputs", { recursive: true });
const hash = createHash("sha256");
for (const name of names) {
  const source = readFileSync("lib/" + name + ".ts");
  hash.update(source);
  writeFileSync(
    path.join(out, name + ".mjs"),
    transpileModule(source.toString(), {
      compilerOptions: {
        target: ScriptTarget.ES2022,
        module: ModuleKind.ES2022,
      },
    }).outputText.replace(/(["'])\.\/([a-z-]+)\1/g, '"./$2.mjs"'),
  );
}
hash.update(readFileSync("scripts/eval-intelligence.mjs"));
const use = (name) => import(pathToFileURL(path.join(out, name + ".mjs")));
const [e, k, wm, km, d, intent] = await Promise.all(
  [
    "data-engine",
    "knowledge",
    "workflow-model",
    "knowledge-model",
    "diagnostics",
    "workflow-intent",
  ].map(use),
);
const dataset = e.parseCSV(readFileSync("docs/samples/innovation.csv", "utf8")),
  profile = e.profileDataset(dataset);
const current = { start: "2026-02-01", end: "2026-02-28" },
  previous = { start: "2026-01-01", end: "2026-01-31" };
const definitions = [
  {
    id: "income-v1",
    title: "收入统计规则",
    version: "1",
    source: "评测用合成业务定义",
    text: "本评测中的净收入必须扣除已成功退款的金额。利润字段记录每笔订单的利润金额，可以按地区分组求和比较，不是利润率字段。利润率采用利润合计除以销售额合计的总体比率，不采用逐行利润率的平均值。",
  },
  {
    id: "order-v1",
    title: "订单与客单价规则",
    version: "1",
    source: "评测用合成业务定义",
    text: "客单价等于有效订单的销售额合计除以订单编号去重数量。同一订单的多行金额相加，订单标识只计一次。",
  },
];
const cases = [];
const localDiagnostics = [];
let providerRequests = 0;
const measuredFetch = (...args) => {
  providerRequests++;
  return fetch(...args);
};
async function run(label, fn) {
  const before = providerRequests;
  try {
    const actual = await fn();
    cases.push({ label, passed: true, ...actual, providerRequests: providerRequests - before });
    console.log("PASS " + label);
  } catch (error) {
    cases.push({ label, passed: false, error: error.message, providerRequests: providerRequests - before });
    console.log("FAIL " + label + ": " + error.message);
  }
}
function checkDiagnostic(plan, expected) {
  if (plan.metric !== expected.metric || plan.date !== "日期" ||
      [...plan.dimensions].sort().join() !== [...expected.dimensions].sort().join() ||
      plan.current.start !== current.start || plan.current.end !== current.end ||
      plan.previous.start !== previous.start || plan.previous.end !== previous.end)
    throw new Error("计划口径不匹配：" + JSON.stringify(plan));
  const results = plan.dimensions.map(dimension => d.comparePeriods(dataset, profile, { ...plan, dimension, filters: expected.filters }));
  if (results.some(result => Math.abs(result.delta - expected.delta) > 1e-9 ||
      Math.abs(result.groups.reduce((sum, group) => sum + group.delta, 0) - result.delta) > 1e-9))
    throw new Error("本机计算未通过独立期望校验。");
  const actualDelta = results[0].delta;
  if (!expected.groupDeltas) return { actualDelta };
  const groupDeltas = Object.fromEntries(plan.dimensions.map((dimension, index) =>
    [dimension, Object.fromEntries(results[index].groups.map(group => [group.name, group.delta]))]));
  if (plan.dimensions.join() !== expected.dimensions.join() ||
      Object.entries(expected.groupDeltas).some(([dimension, groups]) =>
        !groupDeltas[dimension] || Object.keys(groupDeltas[dimension]).length !== Object.keys(groups).length ||
        Object.entries(groups).some(([name, delta]) => groupDeltas[dimension][name] !== delta)))
    throw new Error("分组顺序或逐组差额与独立汇总不一致。");
  return { actualDelta, groupDeltas };
}
for (const c of [
  {
    label: "明确周期与两维销售额",
    question:
      "对比2026年2月1日至2月28日和1月1日至1月31日的销售额合计，按地区和产品类别拆解变化",
    metric: "销售额",
    dimensions: ["地区", "产品类别"],
    filters: [],
    delta: 3990,
  },
  {
    label: "利润变化与渠道分解",
    question: "比较2026年2月和2026年1月的利润合计，按地区和渠道拆解",
    metric: "利润",
    dimensions: ["地区", "渠道"],
    filters: [],
    delta: 399,
  },
  {
    label: "保留华东全局范围",
    question:
      "比较2026年2月和2026年1月的销售额合计，按产品类别拆解，保留当前筛选",
    metric: "销售额",
    dimensions: ["产品类别"],
    filters: [{ field: "地区", operator: "eq", value: "华东" }],
    delta: 80,
  },
  {
    label: "检索定义辅助计划",
    question:
      "根据业务文档中的利润字段，比较2026年2月与1月的利润合计，按地区拆解，并引用相关定义",
    metric: "利润",
    dimensions: ["地区"],
    filters: [],
    delta: 399,
    knowledge: true,
  },
  {
    label: "业务措辞推断两个分解字段",
    question: "比较2026年2月与1月的销售额合计，按成交区域和商品种类拆解",
    metric: "销售额",
    dimensions: ["地区", "产品类别"],
    filters: [],
    delta: 3990,
    expectLocal: true,
  },
  {
    label: "根据字段释义识别购买途径",
    question: "比较2026年2月与1月的销售额合计，按买家通过什么方式下单拆解",
    metric: "销售额",
    dimensions: ["渠道"],
    filters: [],
    delta: 3990,
    expectLocal: true,
    descriptions: { 地区: "订单发生的地理位置", 产品类别: "商品所属的类别", 渠道: "买家下单的途径，记录线上或线下" },
  },
  {
    label: "保留已指定地区并补全口语分组",
    question: "比较2026年2月与1月的销售额合计，按地区和买家通过什么方式下单拆解",
    metric: "销售额",
    dimensions: ["地区", "渠道"],
    filters: [],
    delta: 3990,
    groupDeltas: { 地区: { 华东: 80, 华南: 3910 }, 渠道: { 线上: 80, 线下: 3910 } },
    expectLocal: true,
    descriptions: { 地区: "订单发生的地理位置", 产品类别: "商品所属的类别", 渠道: "买家下单的途径，记录线上或线下" },
  },
  {
    label: "根据自定义业务释义选择分组",
    question: "比较2026年2月与1月的销售额合计，按顾客有没有亲自到实体店成交拆解",
    metric: "销售额",
    dimensions: ["渠道"],
    filters: [],
    delta: 3990,
    requiresModel: true,
    descriptions: { 地区: "订单发生的地理位置", 产品类别: "商品所属的类别", 渠道: "顾客有没有亲自到实体店成交，记录线上或线下" },
  },
  {
    label: "保留已知分组并理解自定义业务释义",
    question: "比较2026年2月与1月的销售额合计，按地区和顾客有没有亲自到实体店成交拆解",
    metric: "销售额",
    dimensions: ["地区", "渠道"],
    filters: [],
    delta: 3990,
    groupDeltas: { 地区: { 华东: 80, 华南: 3910 }, 渠道: { 线上: 80, 线下: 3910 } },
    requiresModel: true,
    descriptions: { 地区: "订单发生的地理位置", 产品类别: "商品所属的类别", 渠道: "顾客有没有亲自到实体店成交，记录线上或线下" },
  },
]) {
  const snippets = c.knowledge ? k.retrieveKnowledge("利润合计", definitions).map(k.knowledgeSource) : [];
  const describedProfile = c.descriptions ? { ...profile, fields: profile.fields.map(field => ({ ...field, description: c.descriptions[field.name] })) } : profile;
  const input = { question: c.question, profile: describedProfile, filters: c.filters, contexts: [{ date: "日期", current, previous }], snippets };
  if (!c.requiresModel) {
    try {
      const plan = intent.localWorkflowPlan(input);
      localDiagnostics.push({ label: c.label, passed: true, plan, ...checkDiagnostic(plan, c), expectedDelta: c.delta });
    } catch (error) {
      localDiagnostics.push({ label: c.label, passed: false, error: error.message });
    }
  }
  await run(c.label, async () => {
    const answer = await wm.createWorkflow(input, config, undefined, measuredFetch);
    if (c.requiresModel && answer.mode !== "model") throw new Error("未调用模型来推断字段。");
    if (c.expectLocal && answer.mode !== "local") throw new Error("已识别的常用口语仍依赖模型。");
    const plan = answer.plan;
    const checked = checkDiagnostic(plan, c);
    if (c.knowledge && !plan.knowledgeIds.length)
      throw new Error("未引用检索定义。");
    return {
      mode: answer.mode,
      completionFormat: answer.completionFormat,
      plan,
      ...checked,
      expectedDelta: c.delta,
      latencyMs: answer.latencyMs,
      usage: answer.usage,
    };
  });
}
for (const c of [
  {
    label: "利润率带原文回答",
    question: "总体利润率如何计算？",
    docs: definitions,
    status: "answered",
    requiredQuotes: [/利润合计除以销售额合计/],
  },
  {
    label: "订单去重带原文回答",
    question: "同一订单有多行时，客单价怎么计算？",
    docs: definitions,
    status: "answered",
    requiredQuotes: [/销售额合计除以订单编号去重数量/],
  },
  {
    label: "退款定义检索回答",
    question: "净收入是否应该扣除退款金额？",
    docs: definitions,
    status: "answered",
    requiredQuotes: [/必须扣除已成功退款/],
  },
  {
    label: "冲突定义必须提示",
    question: "净收入是否扣除退款？这两份规则有冲突吗？",
    docs: [
      definitions[0],
      {
        id: "income-v2",
        title: "收入统计规则",
        version: "2",
        source: "故意冲突的合成定义",
        text: "本评测的新规则规定净收入不扣除任何退款金额，已成功退款的订单也完全计入净收入。此规定与旧版本不同。",
      },
    ],
    status: "conflict",
    requiredQuotes: [/必须扣除已成功退款/, /不扣除任何退款/],
  },
  {
    label: "无业务依据不得补造",
    question: "本公司的纳税申报周期是什么？",
    docs: [
      {
        id: "unrelated",
        title: "文件范围说明",
        version: "1",
        source: "合成文档",
        text: "本手册仅定义订单去重与利润率，不包含税种、纳税申报周期或税务规定。",
      },
    ],
    status: "insufficient",
    force: true,
  },
]) {
  await run(c.label, async () => {
    const snippets = c.force
      ? k.splitDocuments(c.docs)
      : k
          .retrieveKnowledge(c.question, c.docs)
          .map(k.knowledgeSource);
    if (!snippets.length) throw new Error("未检索到测试片段。");
    const a = await km.answerKnowledge(
      { question: c.question, snippets },
      config,
      undefined,
      measuredFetch,
    );
    const actual = { status: a.status, answer: a.answer, citations: a.citations };
    if (a.status !== c.status)
      throw new Error(`预期 ${c.status}，实际 ${JSON.stringify(actual)}`);
    if (c.requiredQuotes?.some(pattern => !a.citations.some(citation => pattern.test(citation.quote))))
      throw new Error(`缺少支持问题的指定原文：${JSON.stringify(actual)}`);
    if (a.review.claims.some(claim => /[?？]\s*$/u.test(claim.statement)))
      throw new Error(`将疑问句作为答案：${JSON.stringify(actual)}`);
    return {
      mode: a.mode,
      completionFormat: a.completionFormat,
      status: a.status,
      answer: a.answer,
      citations: a.citations,
      sourceIds: snippets.map((s) => s.id),
      latencyMs: a.latencyMs,
      usage: a.usage,
    };
  });
}
await run("无命中不发起生成（本机检索检查）", () => {
  if (k.retrieveKnowledge("火星赤道直径多少公里", definitions).length)
    throw new Error("意外检索命中");
  return { mode: "local", providerCalls: 0 };
});
const report = {
  checkedAt: new Date().toISOString(),
  format: "datapilot-intelligence-evaluation",
  sourceFingerprint: hash.digest("hex"),
  model: config.model || "deepseek-flash",
  status: cases.every((c) => c.passed) ? "passed" : "failed",
  total: cases.length,
  passed: cases.filter((c) => c.passed).length,
  realModelCases: cases.filter((c) => c.mode === "model").length,
  completedWithTool: cases.filter((c) => c.completionFormat === "tool").length,
  completedWithJson: cases.filter((c) => c.completionFormat === "json").length,
  providerAttemptedCases: cases.filter((c) => c.providerRequests > 0).length,
  providerRequests,
  syntheticFixtures: true,
  notice:
    "固定合成样本，报告区分本机核对和真实模型请求。结果用于回归检查。",
  cases,
  localDiagnostics,
};
writeFileSync(
  reportFile,
  JSON.stringify(report, null, 2),
);
console.log(
  report.passed +
    "/" +
    report.total +
    ` checks passed; ${report.realModelCases} model checks passed after ${report.providerRequests} provider requests. ${reportFile}`,
);
if (report.status !== "passed") process.exitCode = 1;
