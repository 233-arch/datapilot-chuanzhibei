import {
  MAX_SEMANTIC_PASSAGES, MAX_SEMANTIC_QUESTION, SEMANTIC_MODEL,
  rankSemanticPassages, semanticCandidates, semanticPassage, semanticQuestion, splitKnowledgeQuestion,
  semanticColumnText, semanticFieldCandidate, type SemanticRequest,
} from "./knowledge-semantic";

let model: Promise<import("@huggingface/transformers").FeatureExtractionPipeline> | null = null;
let cached: { signature: string; vectors: number[][] } | null = null;

function loadModel() {
  if (!model) model = (async () => {
    // A literal public path avoids importing Vite's window-only HMR client in this worker.
    const { AutoModel, AutoTokenizer, FeatureExtractionPipeline, env } = await import(/* @vite-ignore */ `${self.location.origin}/semantic-runtime/transformers.min.js`) as typeof import("@huggingface/transformers");
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    // Transformers.js discovers local tokenizer files only for relative paths.
    env.localModelPath = "/semantic-model/";
    const wasm = env.backends.onnx?.wasm;
    if (!wasm) throw new Error("本机推理运行时不可用。");
    wasm.numThreads = 1;
    wasm.proxy = false;
    wasm.wasmPaths = {
      mjs: new URL("/semantic-runtime/ort-wasm-simd-threaded.mjs", self.location.origin).href,
      wasm: new URL("/semantic-runtime/ort-wasm-simd-threaded.wasm", self.location.origin).href,
    };
    const [encoder, tokenizer] = await Promise.all([
      AutoModel.from_pretrained(SEMANTIC_MODEL, { device: "wasm", dtype: "int8", local_files_only: true }),
      AutoTokenizer.from_pretrained(SEMANTIC_MODEL, { local_files_only: true }),
    ]);
    return new FeatureExtractionPipeline({ task: "feature-extraction", model: encoder, tokenizer });
  })().catch(error => { model = null; throw error; });
  return model;
}

self.onmessage = async (event: MessageEvent<SemanticRequest & { id: string }>) => {
  const request = event.data;
  const { id, kind } = request;
  const fields = kind === "fields";
  const records = fields ? request.columns : request.passages;
  const phrases = fields ? request.phrases : splitKnowledgeQuestion(request.question);
  const maxRecords = fields ? 80 : MAX_SEMANTIC_PASSAGES;
  if (records.length < (fields ? 2 : 1) || records.length > maxRecords || !phrases.length ||
      (fields ? phrases.length > 3 || phrases.some(phrase => !phrase.trim() || phrase.length > MAX_SEMANTIC_QUESTION)
        : request.question.length > MAX_SEMANTIC_QUESTION)) {
    self.postMessage({ id, error: fields ? "请先检查分组短语和可用的文本字段。" : "请先选择有效的文档范围和问题。" });
    return;
  }
  const progress = (message: string) => self.postMessage({ id, progress: message });
  let loadingAssets = true;
  try {
    if (!model) progress("正在加载本机语义模型…");
    const embed = await loadModel();
    loadingAssets = false;
    const documents = fields ? request.columns.map(semanticColumnText) : request.passages.map(semanticPassage);
    const signature = JSON.stringify(documents);
    if (cached?.signature !== signature) {
      const vectors: number[][] = [];
      for (let index = 0; index < documents.length; index += 6) {
        progress(`正在整理${fields ? "字段释义" : "原文"} ${index} / ${documents.length}…`);
        const tensor = await embed(documents.slice(index, index + 6), { pooling: "cls", normalize: true });
        vectors.push(...tensor.tolist() as number[][]);
      }
      cached = { signature, vectors };
    }
    progress(fields ? "正在比较分组短语与字段释义…" : "正在比较问题与原文含义…");
    const queries = phrases.map(semanticQuestion);
    queries.push(...phrases.map(phrase => phrase.trim().normalize("NFKC")));
    const vectors = (await embed(queries, { pooling: "cls", normalize: true })).tolist() as number[][];
    const recordVectors = cached.vectors;
    const result = phrases.map((phrase, index) => {
      const ranking = rankSemanticPassages(records, recordVectors, vectors[index]);
      const matches = fields
        ? semanticFieldCandidate(rankSemanticPassages(records, recordVectors, vectors[index + phrases.length]), ranking)
        : semanticCandidates(ranking, phrase, request.passages, rankSemanticPassages(records, recordVectors, vectors[index + phrases.length]));
      return { question: phrase, matches };
    });
    self.postMessage({ id, result });
  } catch (error) {
    const diagnostic = loadingAssets && error instanceof Error ? error.message.slice(0, 400) : undefined;
    self.postMessage({ id, diagnostic, error: fields ? "本机语义模型无法运行，可直接选择字段。" : "本机语义模型无法运行，请重试或使用关键词检索。" });
  }
};
