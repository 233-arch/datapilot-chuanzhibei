import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";

const label = process.argv.find(arg => arg.startsWith("--label="))?.slice(8) || "current";
const compare = process.argv.find(arg => arg.startsWith("--compare="))?.slice(10);
if (![label, ...(compare ? [compare] : [])].every(name => /^[a-z0-9-]{1,40}$/.test(name))) throw new Error("Use ASCII build labels.");
const dir = resolve("dist/client");
const manifestBytes = readFileSync(resolve(dir, ".vite/manifest.json"));
const manifest = JSON.parse(manifestBytes);
const initialRoots = ["virtual:vinext-app-browser-entry", "app/page.tsx"];

function closure(roots) {
  const seen = new Set();
  const files = new Set();
  function add(key) {
    if (seen.has(key)) return;
    const entry = manifest[key];
    if (!entry) throw new Error(`Missing manifest entry: ${key}`);
    seen.add(key);
    if (/\.m?js$/.test(entry.file)) files.add(entry.file);
    for (const dependency of entry.imports ?? []) add(dependency);
  }
  roots.forEach(add);
  return [...files].sort();
}

function describe(paths) {
  const files = paths.map(file => {
    const bytes = readFileSync(resolve(dir, file));
    return {
      file, bytes: bytes.length, gzipBytes: gzipSync(bytes, { level: 6 }).length,
      includesRecharts: bytes.includes("recharts-wrapper"),
      includesOcrEntry: bytes.includes("/ocr-runtime/"),
      includesSemanticEntry: bytes.includes("/semantic-runtime/") || bytes.includes("/semantic-model/"),
    };
  });
  return {
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    gzipBytes: files.reduce((sum, file) => sum + file.gzipBytes, 0),
    files,
  };
}

const initialPaths = closure(initialRoots);
const chartEntry = "components/exploration/data-chart.tsx";
const chartPaths = manifest[chartEntry] ? closure([chartEntry]).filter(file => !initialPaths.includes(file)) : [];
const dashboardEntry = "components/exploration/dashboard.tsx";
const dashboardPaths = manifest[dashboardEntry] ? closure([dashboardEntry]).filter(file => !initialPaths.includes(file)) : [];
const sqlEntry = "components/exploration/sql-workbench.tsx";
const sqlRuntimeEntry = "lib/sql-runtime.ts";
const sqlPaths = manifest[sqlEntry] ? closure([sqlEntry]).filter(file => !initialPaths.includes(file)) : [];
const result = {
  label,
  manifestSha256: createHash("sha256").update(manifestBytes).digest("hex"),
  measuredAt: new Date().toISOString(),
  method: "Vite manifest static JavaScript imports for home hydration. Gzip level 6 is an estimated size, not browser network timing. Dynamic feature imports are measured separately.",
  homepage: describe(initialPaths),
  chartOnDemand: describe(chartPaths),
  dashboardOnDemand: describe(dashboardPaths),
  sqlPageOnDemand: describe(sqlPaths),
};
if (compare) {
  const baseline = JSON.parse(readFileSync(`outputs/web-entry-${compare}.json`, "utf8"));
  const reduction = (before, after) => Number(((before - after) / before * 100).toFixed(2));
  result.comparison = {
    baseline: baseline.label,
    baselineManifestSha256: baseline.manifestSha256,
    beforeBytes: baseline.homepage.bytes,
    afterBytes: result.homepage.bytes,
    bytesReducedPercent: reduction(baseline.homepage.bytes, result.homepage.bytes),
    beforeGzipBytes: baseline.homepage.gzipBytes,
    afterGzipBytes: result.homepage.gzipBytes,
    gzipReducedPercent: reduction(baseline.homepage.gzipBytes, result.homepage.gzipBytes),
  };
  console.log(result.comparison);
}
mkdirSync("outputs", { recursive: true });
writeFileSync(`outputs/web-entry-${label}.json`, JSON.stringify(result, null, 2) + "\n");
console.table(Object.fromEntries(["homepage", "chartOnDemand", "dashboardOnDemand", "sqlPageOnDemand"].map(name => {
  const entry = result[name];
  return [name, { bytes: entry.bytes, gzipBytes: entry.gzipBytes, files: entry.files.length, recharts: entry.files.some(file => file.includesRecharts), ocrEntry: entry.files.some(file => file.includesOcrEntry), semanticEntry: entry.files.some(file => file.includesSemanticEntry) }];
})));
if (process.argv.includes("--assert-split") && (
  result.homepage.files.some(file => file.includesRecharts || file.includesOcrEntry || file.includesSemanticEntry) ||
  !result.chartOnDemand.files.some(file => file.includesRecharts) ||
  !manifest[dashboardEntry] || initialPaths.includes(manifest[dashboardEntry].file) ||
  !result.dashboardOnDemand.files.some(file => file.includesRecharts) ||
  !manifest[sqlEntry] || initialPaths.includes(manifest[sqlEntry].file) ||
  !manifest[sqlRuntimeEntry] || [...initialPaths, ...sqlPaths].includes(manifest[sqlRuntimeEntry].file)
)) {
  console.error("Home must defer charts, dashboard rendering, and inference assets until their respective features open.");
  process.exitCode = 1;
}
