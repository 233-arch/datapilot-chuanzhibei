import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { projectRoot } from "./sites-env.mjs";
import { verifyIntelligenceHttp } from "./test-intelligence-http.mjs";

const dist = resolve(projectRoot, "dist");
const client = resolve(dist, "client");
const manifestFile = resolve(client, ".vite/manifest.json");
const config = resolve(dist, "server/wrangler.json");
const digest = content => createHash("sha256").update(content).digest("hex");
const manifestBytes = await readFile(manifestFile).catch(error => {
  if (error.code === "ENOENT") throw new Error("Run npm run build before verifying the production preview.");
  throw error;
});
const manifest = JSON.parse(manifestBytes);
const outputDirectory = resolve(projectRoot, "outputs");
const output = resolve(outputDirectory, "production-review.json");
const build = {
  buildId: (await readFile(resolve(dist, "server/BUILD_ID"), "utf8")).trim(),
  manifestSha256: digest(manifestBytes),
};
await mkdir(outputDirectory, { recursive: true });
const writeReport = report => writeFile(output, `${JSON.stringify({ ...build, ...report }, null, 2)}\n`);
await writeReport({ status: "running", startedAt: new Date().toISOString() });

function featureAsset(entry) {
  const file = manifest[entry]?.file;
  assert.ok(typeof file === "string" && /^_next\/static\/chunks\/[\w.-]+\.js$/.test(file), `Missing client entry: ${entry}`);
  return { file, url: `/${file}` };
}

const assets = [
  featureAsset("virtual:vinext-app-browser-entry"),
  featureAsset("components/exploration/data-chart.tsx"),
  featureAsset("components/exploration/dashboard.tsx"),
  featureAsset("components/exploration/sql-workbench.tsx"),
  featureAsset("lib/sql-runtime.ts"),
  featureAsset("components/exploration/reconciliation.tsx"),
  featureAsset("components/exploration/image-import.tsx"),
  featureAsset("lib/image-table-browser-ocr.ts"),
  ...[
    "image-table-sample.png",
    "receipt-review-example.json",
    "sql-runtime/duckdb.wasm.gz",
    "sql-runtime/duckdb.worker.js",
    "ocr-runtime/tesseract.min.js",
    "ocr-runtime/worker.min.js",
    "ocr-runtime/tesseract-core-lstm.wasm.js",
    "ocr-runtime/tesseract-core-simd-lstm.wasm.js",
    "ocr-runtime/tesseract-core-relaxedsimd-lstm.wasm.js",
    "ocr-runtime/chi_sim.traineddata.gz",
    "ocr-runtime/eng.traineddata.gz",
    "semantic-runtime/transformers.min.js",
    "semantic-runtime/ort-wasm-simd-threaded.mjs",
    "semantic-runtime/ort-wasm-simd-threaded.wasm",
    "semantic-model/bge-small-zh-v1.5/config.json",
    "semantic-model/bge-small-zh-v1.5/tokenizer.json",
    "semantic-model/bge-small-zh-v1.5/tokenizer_config.json",
    "semantic-model/bge-small-zh-v1.5/onnx/model_int8.onnx",
  ].map(file => ({ file, url: `/${file}` })),
];
const semanticWorkers = (await readdir(resolve(client, "_next/static"))).filter(name => /^knowledge-semantic\.worker-[\w-]+\.js$/.test(name));
assert.equal(semanticWorkers.length, 1, "Expected one browser worker for local semantic retrieval.");
const semanticWorker = `_next/static/${semanticWorkers[0]}`;
assets.push({ file: semanticWorker, url: `/${semanticWorker}` });

const { unstable_startWorker } = await import("wrangler");
const worker = await unstable_startWorker({
  config,
  envFiles: [],
  sendMetrics: false,
  dev: {
    server: { hostname: "127.0.0.1", port: 0 },
    remote: false,
    persist: false,
    inspector: false,
    enableContainers: false,
    watch: false,
    logLevel: "error",
  },
});

try {
  const { origin } = await worker.url;
  const request = (relative, init) => fetch(`${origin}${relative}`, { redirect: "error", signal: AbortSignal.timeout(20000), ...init });
  const homeResponse = await request("/");
  assert.equal(homeResponse.status, 200);
  assert.match(homeResponse.headers.get("content-type") || "", /text\/html/i);
  const homeBody = await homeResponse.text();
  assert.match(homeBody, /数问 DataPilot/);
  assert.ok(homeBody.includes(assets[0].url), "The HTML must point to the browser entry from this build.");

  const assetReport = [];
  for (const { file, url } of assets) {
    const response = await request(url);
    assert.equal(response.status, 200, url);
    const content = new Uint8Array(await response.arrayBuffer());
    const sha256 = digest(content);
    assert.equal(sha256, digest(await readFile(resolve(client, file))), `Unexpected contents at ${url}`);
    if (file === "sql-runtime/duckdb.wasm.gz") {
      const upstream = await readFile(resolve(projectRoot, "node_modules/@duckdb/duckdb-wasm/dist/duckdb-eh.wasm"));
      assert.equal(digest(gunzipSync(content)), digest(upstream), "Hosted SQL binary must match the locked dependency.");
    }
    assetReport.push({ path: url, bytes: content.length, sha256 });
  }

  const { stdout } = await promisify(execFile)(process.execPath, [resolve(projectRoot, "scripts/test-http.mjs")], {
    env: { ...process.env, DATAPILOT_TEST_URL: origin },
    timeout: 60000,
  });
  assert.match(stdout, /^PASS HTTP status/m);
  const model = await verifyIntelligenceHttp(origin);
  assert.equal(model.mode, "demo");
  assert.equal(model.realModelChecked, false);
  const sampleImage = `data:image/png;base64,${(await readFile(resolve(client, "image-table-sample.png"))).toString("base64")}`;
  const rejected = [];
  for (const route of ["workflow", "knowledge", "image-table", "model-health", "explain", "workflow", "image-table"]) {
    const image = route === "image-table";
    const response = await request(`/api/${route}`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": image ? "text/plain" : "application/json" },
      body: image ? sampleImage : "{}",
    });
    assert.equal(response.status, 409, `Expected a stable missing-API response from /api/${route}.`);
    const payload = await response.json();
    assert.match(payload.error ?? payload.message, /API/);
    rejected.push({ route, status: response.status });
  }

  const report = {
    status: "passed",
    verifiedAt: new Date().toISOString(),
    environment: "local-built-worker",
    home: { status: homeResponse.status, htmlBytes: Buffer.byteLength(homeBody) },
    assets: assetReport,
    analysisHttp: stdout.trim(),
    model,
    rejectedWithoutKey: rejected,
  };
  await writeReport(report);
  console.log(`PASS built preview, ${assetReport.length} byte-verified assets and local-only routes. Report: ${output}`);
} catch (error) {
  await writeReport({ status: "failed", checkedAt: new Date().toISOString() });
  throw error;
} finally {
  await worker.dispose();
}
