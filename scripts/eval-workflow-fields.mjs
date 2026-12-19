import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { env, pipeline } from "@huggingface/transformers";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";

const datasets = [
  {
    columns: [
      ["渠道", "买家下单的途径，记录线上或线下"],
      ["结算工具", "顾客使用的付款手段，例如现金、银行卡、扫码"],
      ["地区", "发生销售的地理区域"],
      ["产品类别", "商品在目录中的分类"],
      ["库存点", "货品存放地点或仓库"],
    ],
    cases: [
      ["买家通过什么方式下单", "渠道"],
      ["顾客是从哪里买的", "渠道"],
      ["怎么付的钱", "结算工具"],
      ["用户用什么付账", "结算工具"],
      ["卖到哪个地方", "地区"],
      ["货都放在哪", "库存点"],
      ["卖的东西属于哪一种", "产品类别"],
      ["打算几点送到", null],
      ["有没有保修", null],
    ],
  },
  {
    columns: [
      ["归口", "承担费用的部门或经费项目"],
      ["经办", "现场实际发起处理事项的工作人员"],
      ["审核人", "核对单据并批准付款的人员"],
      ["获款方", "接收转入款项的单位或个人"],
      ["核算类别", "支出归入的会计科目"],
    ],
    cases: [
      ["这笔钱谁承担", "归口"],
      ["到底是哪个人去办的", "经办"],
      ["谁同意给钱", "审核人"],
      ["钱最后打给谁", "获款方"],
      ["记到哪本费用账", "核算类别"],
      ["对方用了什么支付方式", null],
      ["负责这笔钱的人", null],
    ],
  },
];

const work = resolve("work/workflow-field-eval");
await mkdir(work, { recursive: true });
const modulePath = resolve(work, "semantic.mjs");
const source = await readFile("lib/knowledge-semantic.ts", "utf8");
await writeFile(modulePath, transpileModule(source, {
  compilerOptions: { module: ModuleKind.ES2022, target: ScriptTarget.ES2022 },
}).outputText);
const {
  SEMANTIC_MODEL, semanticColumnText, semanticQuestion, rankSemanticPassages, semanticFieldCandidate,
} = await import(pathToFileURL(modulePath));

env.localModelPath = resolve("public/semantic-model") + sep;
env.allowLocalModels = true;
env.allowRemoteModels = false;
env.useFSCache = false;
const embed = await pipeline("feature-extraction", SEMANTIC_MODEL, {
  dtype: "int8", device: "cpu", session_options: { intraOpNumThreads: 2 },
});
const vectors = async texts => (await embed(texts, { pooling: "cls", normalize: true })).tolist();
const results = [];
for (const { columns, cases } of datasets) {
  const fields = columns.map(([id, description]) => ({ id, description }));
  const fieldVectors = await vectors(fields.map(semanticColumnText));
  const direct = await vectors(cases.map(([phrase]) => phrase));
  const prompted = await vectors(cases.map(([phrase]) => semanticQuestion(phrase)));
  for (const [i, [phrase, expected]] of cases.entries()) {
    const plainRanking = rankSemanticPassages(fields, fieldVectors, direct[i]);
    const promptedRanking = rankSemanticPassages(fields, fieldVectors, prompted[i]);
    const suggestion = semanticFieldCandidate(plainRanking, promptedRanking)[0]?.id ?? null;
    results.push({
      phrase, expected, forcedTop: plainRanking[0].id, suggestion,
      plainRanking: plainRanking.slice(0, 2), promptedRanking: promptedRanking.slice(0, 2),
    });
  }
}
const summary = {
  eligible: results.filter(result => !!result.expected).length,
  correct: results.filter(result => result.suggestion && result.expected === result.suggestion).length,
  incorrect: results.filter(result => result.suggestion && result.suggestion !== result.expected).length,
  unresolvedEligible: results.filter(result => result.expected && !result.suggestion).length,
  declinedAmbiguous: results.filter(result => !result.expected && !result.suggestion).length,
};
await mkdir("outputs", { recursive: true });
await writeFile("outputs/workflow-field-evaluation.json", JSON.stringify({
  checkedAt: new Date().toISOString(), model: SEMANTIC_MODEL, runtime: "ONNX CPU int8",
  scope: "手工构造的分组短语，用于检查候选和拒绝猜测。不能外推为通用准确率。",
  summary, results,
}, null, 2));
assert.equal(summary.incorrect, 0);
assert.ok(summary.correct >= 5);
assert.ok(results.some(result => result.forcedTop !== result.expected && result.suggestion === null));
console.log(`PASS ${summary.correct}/${summary.eligible} expected candidates, ${summary.incorrect} wrong suggestions, ${summary.declinedAmbiguous} ambiguous or absent fields left for review`);
