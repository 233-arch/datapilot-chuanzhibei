import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { documents, questions } from "./fixtures/knowledge-retrieval.mjs";

const baselineRef = "2a38e3a01d51579688127ba87989bc1fc30d74c1";
const out = resolve("work/knowledge-retrieval-eval");
mkdirSync(out, { recursive: true });
const current = readFileSync("lib/knowledge.ts", "utf8");
const hash = value => createHash("sha256").update(value).digest("hex");
async function load(name, source) {
  const target = resolve(out, `${name}.mjs`);
  writeFileSync(target, transpileModule(source, {
    compilerOptions: { module: ModuleKind.ES2022, target: ScriptTarget.ES2022 },
  }).outputText);
  return import(pathToFileURL(target));
}

const knowledge = await load("current", current);
const index = knowledge.createKnowledgeIndex(documents);
const strategies = {
  firstFourWithoutSearch: () => knowledge.splitDocuments(documents).slice(0, 4),
  current: question => index.search(question),
};
if (!process.argv.includes("--current-only")) {
  const source = execFileSync("git", ["show", `${baselineRef}:lib/knowledge.ts`], { encoding: "utf8" });
  const baseline = await load("baseline", source);
  strategies.submittedVersion = question => baseline.retrieveKnowledge(question, documents);
}

const answered = questions.filter(q => q.expected.length);
const unsupported = questions.length - answered.length;
const round = value => Number(value.toFixed(4));
const matches = (excerpt, expected) => excerpt.documentId === expected.doc && excerpt.text.includes(expected.text);
const results = Object.fromEntries(Object.entries(strategies).map(([name, search]) => {
  const cases = questions.map(question => {
    const excerpts = search(question.query);
    const first = excerpts.findIndex(excerpt => question.expected.some(expected => matches(excerpt, expected)));
    return {
      id: question.id,
      correctPassages: question.expected.filter(expected => excerpts.some(excerpt => matches(excerpt, expected))).length,
      expectedPassages: question.expected.length,
      firstRelevantRank: first === -1 ? null : first + 1,
      returned: excerpts.length,
      relevant: excerpts.filter(excerpt => question.expected.some(expected => matches(excerpt, expected))).length,
      contextCharacters: excerpts.reduce((sum, excerpt) => sum + excerpt.text.length, 0),
      results: excerpts.map(excerpt => ({ doc: excerpt.documentId, version: excerpt.version, index: excerpt.index })),
    };
  });
  const withGold = cases.filter(c => c.expectedPassages);
  const noGold = cases.filter(c => !c.expectedPassages);
  const sum = (list, pick) => list.reduce((total, item) => total + pick(item), 0);
  return [name, { metrics: {
    top1Correct: withGold.filter(c => c.firstRelevantRank === 1).length,
    allGoldInTop4: withGold.filter(c => c.correctPassages === c.expectedPassages).length,
    recallAt4: round(sum(withGold, c => c.correctPassages) / sum(withGold, c => c.expectedPassages)),
    meanReciprocalRank: round(sum(withGold, c => c.firstRelevantRank === null ? 0 : 1 / c.firstRelevantRank) / withGold.length),
    microPrecisionOfReturnedPassages: round(sum(withGold, c => c.relevant) / (sum(withGold, c => c.returned) || 1)),
    unsupportedCorrectlyAbstained: noGold.filter(c => !c.returned).length,
    meanContextCharacters: round(sum(withGold, c => c.contextCharacters) / withGold.length),
  }, cases }];
}));

const report = {
  evaluatedAt: new Date().toISOString(),
  version: "knowledge-retrieval-fixture-1",
  population: { documents: documents.length, answerable: answered.length, unsupported },
  baselineRef: strategies.submittedVersion ? baselineRef : null,
  fixtureSha256: hash(readFileSync("scripts/fixtures/knowledge-retrieval.mjs")),
  retrievalSourceSha256: hash(current),
  scope: "Synthetic, manually tagged passage retrieval benchmark. No LLM, no third-party request, no answer accuracy claim.",
  results,
};

if (process.argv.includes("--live")) {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const key = process.env.DATA_MODEL_API_KEY?.trim();
  const model = process.env.DATA_MODEL_NAME?.trim() || "deepseek-flash";
  const target = new URL(process.env.DATA_MODEL_URL || "https://api.deepseek.com");
  const permittedUrl = target.origin === "https://api.deepseek.com" && !target.username && !target.password && !target.search && !target.hash && ["/", "/v1", "/v1/"].includes(target.pathname);
  if (!permittedUrl || !key || !strategies.submittedVersion) throw new Error("Live comparison needs a locally configured DeepSeek key and the old Git revision.");
  const port = Number(process.env.DATAPILOT_RETRIEVAL_EVAL_PORT || 5173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid local preview port.");
  const endpoint = `http://127.0.0.1:${port}/api/knowledge`;
  const cases = [];
  paired: for (const id of ["invoice", "decimal", "compare-versions"]) {
    const q = questions.find(question => question.id === id);
    for (const strategy of ["submittedVersion", "current"]) {
      const snippets = strategies[strategy](q.query).map(knowledge.knowledgeSource);
      const response = await fetch(endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(52000),
        headers: {
          "Content-Type": "application/json",
          "X-DataPilot-Provider": "deepseek",
          "X-DataPilot-Api-Key": key,
          "X-DataPilot-Model": model,
        },
        body: JSON.stringify({ question: q.query, snippets }),
      });
      if (!response.ok) {
        cases.push({ id, strategy, httpStatus: response.status, passed: false });
        if ([402, 429].includes(response.status)) break paired;
        continue;
      }
      const answer = await response.json();
      const validated = knowledge.validateKnowledgeAnswer({ status: answer.status, answer: answer.answer, citations: answer.citations }, snippets);
      const quotedExpected = q.expected.filter(expected => validated.citations.some(citation =>
        snippets.find(snippet => snippet.id === citation.id)?.documentId === expected.doc && citation.quote.includes(expected.text),
      )).length;
      const expectedStatus = q.expected.length > 1 ? "conflict" : "answered";
      cases.push({ id, strategy, status: validated.status, expectedStatus, quotedExpected, expectedQuotes: q.expected.length,
        passed: validated.status === expectedStatus && quotedExpected === q.expected.length, usage: answer.usage, latencyMs: answer.latencyMs });
    }
  }
  report.live = {
    provider: "deepseek", model, cases, skipped: 6 - cases.length,
    scope: "Up to six calls via the local application with identical model and answer rules. The benchmark checks status and gold quote selection, not all claims in the generated prose.",
  };
  if (cases.length !== 6 || cases.some(result => !result.passed)) process.exitCode = 1;
  console.table(cases.map(({ usage, ...result }) => ({ ...result, inputTokens: usage?.input ?? null, outputTokens: usage?.output ?? null })));
}
mkdirSync("outputs", { recursive: true });
const filename = report.live ? "knowledge-retrieval-live-evaluation.json" : "knowledge-retrieval-evaluation.json";
writeFileSync(resolve("outputs", filename), JSON.stringify(report, null, 2) + "\n");
console.table(Object.fromEntries(Object.entries(results).map(([name, result]) => [name, result.metrics])));
const misses = results.current.cases.filter(c => c.expectedPassages ? c.correctPassages < c.expectedPassages : c.returned > 0);
for (const miss of misses) console.log("REVIEW", miss.id, miss.results.map(r => r.doc + ":" + r.index).join(", "));
