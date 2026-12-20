import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { env, pipeline } from "@huggingface/transformers";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { documents, questions } from "./fixtures/knowledge-retrieval.mjs";
import { paraphrases } from "./fixtures/knowledge-paraphrases.mjs";
import { holdoutDocuments, holdoutQuestions } from "./fixtures/knowledge-semantic-holdout.mjs";
import { libraryDocuments, libraryQuestions } from "./fixtures/knowledge-public-library.mjs";
import { sprintDocuments, sprintQuestions } from "./fixtures/knowledge-sprint-regression.mjs";

import { campusQuestions, campusDocuments } from "./fixtures/knowledge-campus-review.mjs";

const work = resolve("work/semantic-eval");
await mkdir(work, { recursive: true });
async function compile(name) {
  const source = await readFile(`lib/${name}.ts`, "utf8");
  const file = resolve(work, `${name}.mjs`);
  await writeFile(file, transpileModule(source, { compilerOptions: { module: ModuleKind.ES2022, target: ScriptTarget.ES2022 } }).outputText);
  return import(pathToFileURL(file));
}
const [knowledge, semantic] = await Promise.all([compile("knowledge"), compile("knowledge-semantic")]);
assert.deepEqual(semantic.splitKnowledgeQuestion("适用 2026.2 版；费用是多少元？"), ["适用 2026.2 版；费用是多少元？"]);
assert.deepEqual(semantic.splitKnowledgeQuestion("报销的条件是什么？这条规定何时生效？"), ["报销的条件是什么？这条规定何时生效？"]);
assert.deepEqual(semantic.splitKnowledgeQuestion("金额容差有多少？闭馆时间是几点？"), ["金额容差有多少？", "闭馆时间是几点？"]);
assert.deepEqual(semantic.splitKnowledgeQuestion("参阅 https://example.test/?page=2 这条规定何时生效？"), ["参阅 https://example.test/?page=2 这条规定何时生效？"]);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
env.localModelPath = resolve("public/semantic-model") + sep;
env.allowLocalModels = true;
env.allowRemoteModels = false;
env.useFSCache = false;
const started = performance.now();
const embed = await pipeline("feature-extraction", semantic.SEMANTIC_MODEL, { device: "cpu", dtype: "int8", session_options: { intraOpNumThreads: 2 } });
const initializationMs = Math.round(performance.now() - started);
const inferenceStart = performance.now();
async function vectors(texts) {
  const encoded = [];
  for (let i = 0; i < texts.length; i += 6) {
    const tensor = await embed(texts.slice(i, i + 6), { pooling: "cls", normalize: true });
    encoded.push(...tensor.tolist());
  }
  return encoded;
}

async function evaluate(docs, items, classify) {
  const passages = knowledge.splitDocuments(docs);
  const lexical = knowledge.createKnowledgeIndex(docs);
  const byId = new Map(passages.map(passage => [passage.id, passage]));
  const passageVectors = await vectors(passages.map(semantic.semanticPassage));
  const queryVectors = await vectors(items.map(item => semantic.semanticQuestion(item.query)));
  const plainVectors = await vectors(items.map(item => item.query.trim().normalize("NFKC")));
  return items.map((item, i) => {
    const keyword = semantic.filterLiteralKnowledgeHits(item.query, lexical.search(item.query));
    const ranking = semantic.rankSemanticPassages(passages, passageVectors, queryVectors[i]);
    const baseline = ranking.filter(hit => hit.similarity >= 0.6 && hit.similarity >= ranking[0].similarity - 0.08).slice(0, 4).map(hit => byId.get(hit.id));
    const candidate = semantic.semanticCandidates(ranking, item.query, passages, semantic.rankSemanticPassages(passages, passageVectors, plainVectors[i])).map(hit => byId.get(hit.id));
    const combined = [...new Map([...keyword, ...candidate].map(hit => [hit.id, hit])).values()].slice(0, 4);
    const matches = (list, gold) => list.some(passage => passage.documentId === gold.doc && passage.text.includes(gold.text));
    const score = passages => ({
      top1: item.expected.some(gold => matches(passages.slice(0, 1), gold)),
      allRelevant: !!item.expected.length && item.expected.every(gold => matches(passages, gold)),
      returned: passages.length,
    });
    return {
      id: item.id, kind: classify(i), expected: item.expected.length,
      keyword: score(keyword), baseline: score(baseline), semantic: score(candidate), combined: score(combined),
      candidates: candidate.map(passage => ({
        id: passage.id, document: passage.documentId, section: passage.section,
        relevant: item.expected.some(gold => matches([passage], gold)),
      })),
    };
  });
}

async function evaluateLibraryQuestions() {
  const passages = knowledge.splitDocuments(libraryDocuments);
  const keyword = knowledge.createKnowledgeIndex(libraryDocuments);
  const byId = new Map(passages.map(passage => [passage.id, passage]));
  const passageVectors = await vectors(passages.map(semantic.semanticPassage));
  const queries = libraryQuestions.flatMap(({ parts }) => [parts.map(([query]) => query).join(""), ...parts.map(([query]) => query)]);
  const unique = [...new Set(queries)];
  const encodings = await vectors(unique.map(semantic.semanticQuestion));
  const byQuery = new Map(unique.map((query, i) => [query, encodings[i]]));
  const plainEncodings = await vectors(unique.map(query => query.trim().normalize("NFKC")));
  const plainByQuery = new Map(unique.map((query, i) => [query, plainEncodings[i]]));
  function retrieve(question, useLiteralFilter) {
    const rawKeywordHits = keyword.search(question);
    const keywordHits = useLiteralFilter ? semantic.filterLiteralKnowledgeHits(question, rawKeywordHits) : rawKeywordHits;
    const ranking = semantic.rankSemanticPassages(passages, passageVectors, byQuery.get(question));
    const semanticHits = semantic.semanticCandidates(ranking, question, passages, semantic.rankSemanticPassages(passages, passageVectors, plainByQuery.get(question))).map(hit => byId.get(hit.id));
    return {
      keyword: keywordHits,
      semantic: semanticHits,
      combined: [...new Map([...keywordHits, ...semanticHits].map(hit => [hit.id, hit])).values()],
    };
  }
  return libraryQuestions.map(({ id, parts }) => {
    const question = parts.map(([query]) => query).join("");
    const split = semantic.splitKnowledgeQuestion(question);
    if (JSON.stringify(split) !== JSON.stringify(parts.map(([query]) => query))) throw new Error(`Question segmentation differs for ${id}`);
    const unsplit = retrieve(question, false);
    return { id, parts: parts.map(([query, expected]) => {
      const hits = retrieve(query, true);
      const found = passages => Boolean(expected && passages.some(passage => passage.documentId === expected.doc && passage.section === expected.section));
      return {
        query, expected, before: found(unsplit.combined), after: found(hits.combined),
        candidates: hits.combined.map(hit => ({ document: hit.documentId, section: hit.section })),
        semanticCount: hits.semantic.length,
      };
    }) };
  });
}
let cases;
let libraryCases;
try {
  cases = await evaluate(documents, [...questions, ...paraphrases], i => i < questions.length ? "original" : "paraphrase");
  cases.push(...await evaluate(holdoutDocuments, holdoutQuestions, () => "additional-scenarios"));
  cases.push(...await evaluate(sprintDocuments, sprintQuestions, () => "sprint-regression"));
  cases.push(...await evaluate(campusDocuments, campusQuestions, () => "campus-review"));
  libraryCases = await evaluateLibraryQuestions();
} finally { await embed.dispose(); }

function measures(group) {
  return Object.fromEntries(["keyword", "baseline", "semantic", "combined"].map(method => [method, {
    answerable: group.filter(item => item.expected > 0).length,
    top1: group.filter(item => item[method].top1).length,
    allRelevantIn4: group.filter(item => item[method].allRelevant).length,
    unsupported: group.filter(item => !item.expected).length,
    unsupportedWithCandidates: group.filter(item => !item.expected && item[method].returned).length,
  }]));
}
const allLibraryParts = libraryCases.flatMap(test => test.parts);
const publicLibrary = {
  cases: libraryCases.length,
  parts: allLibraryParts.length,
  answerable: allLibraryParts.filter(part => part.expected).length,
  unsupported: allLibraryParts.filter(part => !part.expected).length,
  foundBefore: allLibraryParts.filter(part => part.before).length,
  foundAfter: allLibraryParts.filter(part => part.after).length,
  allBefore: libraryCases.filter(test => test.parts.some(part => part.expected) && test.parts.every(part => !part.expected || part.before)).length,
  allAfter: libraryCases.filter(test => test.parts.some(part => part.expected) && test.parts.every(part => !part.expected || part.after)).length,
  unsupportedWithCandidates: allLibraryParts.filter(part => !part.expected && part.candidates.length).length,
  sources: libraryDocuments.map(({ title, source, version }) => ({ title, source, version })),
};
const report = {
  checkedAt: new Date().toISOString(), model: semantic.SEMANTIC_MODEL, precision: "int8", backend: "onnx-cpu",
  modelSha256: digest(await readFile(resolve(env.localModelPath, semantic.SEMANTIC_MODEL, "onnx/model_int8.onnx"))),
  fixturesSha256: digest(Buffer.concat(await Promise.all(["knowledge-retrieval", "knowledge-paraphrases", "knowledge-semantic-holdout", "knowledge-public-library", "knowledge-sprint-regression", "knowledge-campus-review"].map(name => readFile(`scripts/fixtures/${name}.mjs`))))),
  campusFixtureSha256: digest(await readFile("scripts/fixtures/knowledge-campus-review.mjs")),
  keywordSourceSha256: digest(await readFile("lib/knowledge.ts")),
  retrievalSourceSha256: digest(await readFile("lib/knowledge-semantic.ts")),
  initializationMs, inferenceMs: Math.round(performance.now() - inferenceStart),
  original: measures(cases.filter(item => item.kind === "original")),
  paraphrases: measures(cases.filter(item => item.kind === "paraphrase")),
  additionalScenarios: measures(cases.filter(item => item.kind === "additional-scenarios")),
  sprintRegression: measures(cases.filter(item => item.kind === "sprint-regression")),
  campusReview: measures(cases.filter(item => item.kind === "campus-review")),
  cases, publicLibrary, libraryCases,
  scope: "Manually labeled synthetic passages and short notes from public library pages. Measures retrieval, not model-generated accuracy. No provider request.",
};
await mkdir("outputs", { recursive: true });
await writeFile("outputs/semantic-knowledge-evaluation.json", `${JSON.stringify(report, null, 2)}\n`);
for (const [group, metrics] of Object.entries({ original: report.original, paraphrases: report.paraphrases, additionalScenarios: report.additionalScenarios, sprintRegression: report.sprintRegression, campusReview: report.campusReview })) {
  console.log(group);
  console.table(metrics);
}
console.table(cases.filter(test => test.baseline.allRelevant !== test.semantic.allRelevant || (!test.expected && test.semantic.returned)).map(test => ({
  id: test.id, expected: test.expected, baseline: test.baseline.allRelevant, semantic: test.semantic.allRelevant,
  candidates: test.candidates.map(item => item.section).join(" / "),
})));
console.log("publicLibrary", JSON.stringify({ ...publicLibrary, sources: undefined }));
console.table(libraryCases.map(test => ({
  id: test.id, before: test.parts.filter(part => part.before).length, after: test.parts.filter(part => part.after).length,
  missing: test.parts.filter(part => part.expected && !part.after).map(part => part.expected.section).join(" / "),
  unsupportedWithCandidates: test.parts.filter(part => !part.expected && part.candidates.length).length,
})));
if (process.argv.includes("--assert") && (
  report.original.keyword.allRelevantIn4 !== report.original.keyword.answerable ||
  report.original.semantic.allRelevantIn4 < 19 ||
  // The int8 CPU kernels on Windows and Linux can rank one borderline paraphrase differently.
  // Require at least 12 on both, retain the complete per-case report, and keep refusal checks strict.
  report.paraphrases.semantic.allRelevantIn4 < 12 ||
  report.additionalScenarios.semantic.allRelevantIn4 < 7 ||
  report.campusReview.combined.allRelevantIn4 < 22 ||
  report.campusReview.combined.unsupportedWithCandidates > 0 ||
  report.sprintRegression.combined.allRelevantIn4 < 6 ||
  report.sprintRegression.combined.unsupportedWithCandidates > 0 ||
  report.additionalScenarios.semantic.unsupportedWithCandidates > 0 ||
  report.original.semantic.unsupportedWithCandidates > 0 ||
  report.paraphrases.semantic.unsupportedWithCandidates > 0 ||
  publicLibrary.foundAfter <= publicLibrary.foundBefore ||
  publicLibrary.unsupportedWithCandidates > 0
)) process.exitCode = 1;
