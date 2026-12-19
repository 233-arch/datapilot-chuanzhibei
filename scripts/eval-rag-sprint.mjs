import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { documents } from "./fixtures/knowledge-retrieval.mjs";
import { paraphrases } from "./fixtures/knowledge-paraphrases.mjs";
import { holdoutDocuments, holdoutQuestions } from "./fixtures/knowledge-semantic-holdout.mjs";

// Run eval:semantic and eval:intelligence first to prepare the current retrieval report and modules.
const retrieval = JSON.parse(readFileSync("outputs/semantic-knowledge-evaluation.json", "utf8"));
const hash = data => createHash("sha256").update(data).digest("hex");
if (retrieval.retrievalSourceSha256 !== hash(readFileSync("lib/knowledge-semantic.ts"))) throw new Error("Refresh the semantic evaluation first.");
const knowledge = await import(pathToFileURL(resolve("work/intelligence-eval/knowledge.mjs")));
const { filterLiteralKnowledgeHits } = await import(pathToFileURL(resolve("work/intelligence-eval/knowledge-semantic.mjs")));
const { answerKnowledge } = await import(pathToFileURL(resolve("work/intelligence-eval/knowledge-model.mjs")));
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const config = { key: process.env.DATA_MODEL_API_KEY?.trim(), url: process.env.DATA_MODEL_URL, model: process.env.DATA_MODEL_NAME };
if (!config.key) throw new Error("Configure the model API before running the live comparison.");
const trials = [
  [documents, paraphrases.find(q => q.id === "claim-documents")],
  [holdoutDocuments, holdoutQuestions.find(q => q.id === "order-stock")],
  [holdoutDocuments, holdoutQuestions.find(q => q.id === "transfer-counting")],
  [documents, paraphrases.find(q => q.id === "invoice-platform")],
];
const cases = [];
for (const [docs, question] of trials) {
  const passages = knowledge.splitDocuments(docs);
  const result = retrieval.cases.find(item => item.id === question.id);
  const keywords = filterLiteralKnowledgeHits(question.query, knowledge.createKnowledgeIndex(docs).search(question.query));
  // Simulate reviewing and approving the semantic candidates in the UI.
  const alternatives = result.candidates.map(candidate => passages.find(p => p.id === candidate.id))
    .filter(p => p && !keywords.some(hit => hit.id === p.id));
  const retrieved = [...alternatives, ...keywords].slice(0, 4);
  for (const [strategy, sources] of [["fixed-first-four", passages.slice(0, 4)], ["retrieved", retrieved]]) {
    const snippets = sources.map(knowledge.knowledgeSource);
    let providerRequests = 0;
    const start = performance.now();
    try {
      const answer = snippets.length ? await answerKnowledge({ question: question.query, snippets }, config, undefined, (...args) => {
        providerRequests++;
        return fetch(...args);
      }) : { status: "insufficient", citations: [], mode: "local" };
      const goldenQuotes = question.expected.filter(gold => answer.citations.some(citation =>
        snippets.find(item => item.id === citation.id)?.documentId === gold.doc && citation.quote.includes(gold.text))).length;
      const expectedStatus = question.expected.length ? "answered" : "insufficient";
      cases.push({ id: question.id, strategy, status: answer.status, expectedStatus, goldenQuotes, expectedQuotes: question.expected.length,
        passed: answer.status === expectedStatus && goldenQuotes === question.expected.length,
        snippets: snippets.length, providerRequests, mode: answer.mode, latencyMs: Math.round(performance.now() - start) });
    } catch {
      cases.push({ id: question.id, strategy, passed: false, providerRequests, error: "模型调用或输出校验失败" });
    }
  }
}
const report = {
  checkedAt: new Date().toISOString(), model: config.model,
  retrievalSourceSha256: retrieval.retrievalSourceSha256,
  scope: "Four synthetic questions selected for a regression demonstration. Same answer engine and model; compare fixed context against retrieved context. Gold quote and expected status only. No independent blind test.",
  cases,
};
writeFileSync("outputs/rag-sprint-live.json", JSON.stringify(report, null, 2) + "\n");
console.table(cases);
if (cases.some(item => item.strategy === "retrieved" && !item.passed)) process.exitCode = 1;
