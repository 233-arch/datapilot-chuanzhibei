import { randomUUID } from "node:crypto";
import { copyFileSync, createReadStream, createWriteStream, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

export async function prepareSqlAssets(root = process.cwd()) {
  const base = resolve(root, "node_modules", "@duckdb/duckdb-wasm");
  const output = resolve(root, "public", "sql-runtime");
  mkdirSync(output, { recursive: true });
  const pkg = JSON.parse(readFileSync(resolve(base, "package.json"), "utf8"));
  const versionFile = resolve(output, "version.json");
  const wasm = resolve(output, "duckdb.wasm.gz");
  const worker = resolve(output, "duckdb.worker.js");
  const arrowNotice = resolve(output, "APACHE-ARROW-NOTICE.txt");
  const version = JSON.stringify({ version: pkg.version });
  if (statSync(versionFile, { throwIfNoEntry: false }) && readFileSync(versionFile, "utf8") === version &&
      statSync(wasm, { throwIfNoEntry: false })?.size && statSync(worker, { throwIfNoEntry: false })?.size &&
      statSync(arrowNotice, { throwIfNoEntry: false })?.size) return;
  const temporary = `${wasm}.${randomUUID()}.tmp`;
  try {
    await pipeline(createReadStream(resolve(base, "dist/duckdb-eh.wasm")), createGzip({ level: 6 }), createWriteStream(temporary));
    renameSync(temporary, wasm);
  } finally {
    rmSync(temporary, { force: true });
  }
  copyFileSync(resolve(base, "dist/duckdb-browser-eh.worker.js"), worker);
  copyFileSync(resolve(root, "node_modules/apache-arrow/LICENSE.txt"), resolve(output, "APACHE-ARROW-LICENSE.txt"));
  copyFileSync(resolve(root, "node_modules/apache-arrow/NOTICE.txt"), arrowNotice);
  writeFileSync(versionFile, version);
}
