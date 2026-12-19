import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, createReadStream, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";

const model = "public/semantic-model/bge-small-zh-v1.5";
const modelChecksums = {
  "config.json": "d4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f",
  "tokenizer.json": "48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26",
  "tokenizer_config.json": "e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a",
  "onnx/model_int8.onnx": "b9837c19ce154ff0726d398ee77abbc03a7faf0476c6f93016c84e531be7ebb5",
};

async function fileSha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function prepareSemanticAssets(root = process.cwd()) {
  for (const [name, expected] of Object.entries(modelChecksums)) {
    if (await fileSha256(resolve(root, model, name)) !== expected) throw new Error(`Unexpected local embedding model file: ${name}`);
  }
  const target = resolve(root, "public/semantic-runtime");
  mkdirSync(target, { recursive: true });
  const assets = {
    "transformers.min.js": "node_modules/@huggingface/transformers/dist/transformers.min.js",
    "TRANSFORMERS-LICENSE.txt": "node_modules/@huggingface/transformers/LICENSE",
    "ort-wasm-simd-threaded.mjs": "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
    "ort-wasm-simd-threaded.wasm": "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
  };
  for (const [name, path] of Object.entries(assets)) {
    const from = resolve(root, path);
    const to = resolve(target, name);
    const cached = statSync(to, { throwIfNoEntry: false });
    if (cached?.size === statSync(from).size && await fileSha256(from) === await fileSha256(to)) continue;
    const temporary = `${to}.${randomUUID()}.tmp`;
    try {
      copyFileSync(from, temporary);
      renameSync(temporary, to);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}
