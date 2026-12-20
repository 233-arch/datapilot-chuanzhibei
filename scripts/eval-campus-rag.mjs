import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { transpileModule, ScriptTarget, ModuleKind } from "typescript";
import path from "node:path";
import { campusDocuments, campusQuestions } from "./fixtures/knowledge-campus-review.mjs";

// Opt-in only. Sends synthetic passages and questions to the configured model.
if (!process.argv.includes("--live")) throw new Error("Pass --live to allow model requests.");
const reportFile = "outputs/campus-rag-live.json";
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
const out = path.resolve("work/campus-live");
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
hash.update(readFileSync("scripts/eval-campus-rag.mjs"));
const use = (name) => import(pathToFileURL(path.join(out, name + ".mjs")));
const [knowledge, semantic, model] = await Promise.all(["knowledge","knowledge-semantic","knowledge-model"].map(use));
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const evaluation = JSON.parse(readFileSync("outputs/semantic-knowledge-evaluation.json","utf8"));
if (evaluation.retrievalSourceSha256 !== digest("lib/knowledge-semantic.ts") ||
    evaluation.campusFixtureSha256 !== digest("scripts/fixtures/knowledge-campus-review.mjs") ||
    evaluation.keywordSourceSha256 !== digest("lib/knowledge.ts")) throw new Error("Run npm run eval:semantic first.");
const passages = knowledge.splitDocuments(campusDocuments);
const index = knowledge.createKnowledgeIndex(campusDocuments);
const strategies = ["fixed", "keyword", "reviewed"];
const cases = [];
let consecutiveErrors = 0;
for (const q of campusQuestions) {
  const result = evaluation.cases.find(c => c.id === q.id);
  if (!result || result.kind !== "campus-review") throw new Error("Missing retrieval case");
  const literal = semantic.filterLiteralKnowledgeHits(q.query, index.search(q.query));
  const extra = result.candidates.map(c => passages.find(p => p.id === c.id)).filter(p => !literal.some(h => h.id === p.id));
  // Same source order as KnowledgePanel when all offered candidates are approved.
  const sources = {fixed: passages.slice(0,4), keyword: literal, reviewed: [...extra,...literal].slice(0,4)};
  for (const strategy of strategies) {
    const snippets = sources[strategy].map(knowledge.knowledgeSource);
    const row = {id:q.id, strategy, expected:q.expected.length, sources:snippets.map(s=>s.id),
      requests:0, input:0, output:0, missingUsage:0, passed:false};
    const start = performance.now();
    try {
      const answer = snippets.length ? await model.answerKnowledge({ question:q.query, snippets }, config, undefined, async (...args) => {
        row.requests++;
        const response = await fetch(...args);
        const usage = (await response.clone().json().catch(()=>null))?.usage;
        if (Number.isFinite(usage?.prompt_tokens) && Number.isFinite(usage?.completion_tokens)) {
          row.input += usage.prompt_tokens; row.output += usage.completion_tokens;
        } else row.missingUsage++;
        return response;
      }) : {status:"insufficient",mode:"local",citations:[]};
      row.status = answer.status;
      row.mode = answer.mode;
      row.citations = answer.citations.map(({id,quote})=>({id,quote}));
      const matches = (c,g) => snippets.some(s=>s.id === c.id && s.documentId === g.doc) && c.quote.includes(g.text);
      row.correctCitations = row.citations.filter(c=>q.expected.some(g=>matches(c,g))).length;
      row.passed = q.expected.length ? answer.status === "answered" && q.expected.every(g=>row.citations.some(c=>matches(c,g))) &&
        row.correctCitations === row.citations.length : answer.status === "insufficient" && !row.citations.length;
      consecutiveErrors = 0;
    } catch (error) {
      row.status = "error";
      row.errorType = error.name;
      consecutiveErrors++;
    }
    row.ms = Math.round(performance.now()-start);
    cases.push(row);
    if (consecutiveErrors >= 3) throw new Error("Three consecutive failures, stopping provider requests.");
  }
  console.log(q.id, cases.slice(-3).map(r=>r.status).join(" "));
  writeFileSync("work/campus-live/partial.json",JSON.stringify(cases));
}
const summary = strategies.map(strategy=>{
  const data = cases.filter(c=>c.strategy===strategy);
  const sum = fn=>data.reduce((s,c)=>s+fn(c),0);
  const input = sum(c=>c.input), output = sum(c=>c.output);
  return {strategy, tested:data.length, passed:data.filter(c=>c.passed).length,
    errors:data.filter(c=>c.status==="error").length,
    supportedPassed:data.filter(c=>c.passed&&c.expected).length,
    unsupportedPassed:data.filter(c=>c.passed&&!c.expected).length,
    citations:sum(c=>c.citations?.length??0),correctCitations:sum(c=>c.correctCitations??0),
    requests:sum(c=>c.requests), missingUsage:sum(c=>c.missingUsage),input,output,
    medianMs:data.map(c=>c.ms).sort((a,b)=>a-b)[Math.floor(data.length/2)],
    estimatedCnyAtDec19Rates:(input*2+output*8)/1000000};
});
console.table(summary);
writeFileSync(reportFile, JSON.stringify({
  checkedAt:new Date().toISOString(),model:config.model,source:hash.digest("hex"),
  fixture:evaluation.campusFixtureSha256,
  scope:"32 synthetic regression questions. Fixed first 4, keyword only, simulated approval of all additional semantic candidates. Empty context refused locally. Exact status and gold quote check. Times exclude retrieval. Price scenario uses Dec 19 rates, not invoiced cost.",
  summary,cases},null,2)+"\n");
