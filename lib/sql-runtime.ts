/// <reference types="vite/client" />
import { AsyncDuckDB, VoidLogger } from "@duckdb/duckdb-wasm";
import { DataType } from "apache-arrow";
import SqlTableWorker from "./sql-table.worker?worker";
import { openBackgroundSession } from "./background";
import { type Cell, type Dataset, type FilterClause } from "./data-engine";
import { readOnlySql, SQL_RESULT_LIMIT, sqlDecimal, type SqlField, type SqlResult } from "./sql-analysis";

const RUNTIME = "/sql-runtime";
const CELL_LIMIT = 4000;

export function openSqlSession(dataset: Dataset, fields: SqlField[], filters: FilterClause[], onStatus: (text: string) => void) {
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  let worker: Worker | undefined;
  let failed = false;
  async function prepare() {
    onStatus("正在加载本机 SQL 引擎");
    const response = await fetch(`${RUNTIME}/duckdb.wasm.gz`, { signal, credentials: "same-origin" });
    if (!response.ok || !response.body) throw new Error("无法加载本机 SQL 引擎，请刷新后重试。");
    const wasm = await new Response(response.body.pipeThrough(new DecompressionStream("gzip")), {
      headers: { "Content-Type": "application/wasm" },
    }).blob();
    signal.throwIfAborted();
    worker = new Worker(`${RUNTIME}/duckdb.worker.js`);
    const db = new AsyncDuckDB(new VoidLogger(), worker);
    const url = URL.createObjectURL(wasm);
    try {
      await db.instantiate(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    signal.throwIfAborted();
    await db.open({ maximumThreads: 1, opfs: { fileHandling: "manual" }, query: { castBigIntToDouble: false, castDecimalToDouble: false } });
    const conn = await db.connect();
    await conn.query("SET autoinstall_known_extensions = false");
    await conn.query("SET autoload_known_extensions = false");
    await conn.query("SET enable_external_access = false");
    await conn.query("SET memory_limit = '192MB'");
    await conn.query("SET lock_configuration = true");
    onStatus("正在按工作区范围准备数据");
    const conversion = openBackgroundSession(() => new SqlTableWorker());
    try {
      const buffer = await conversion.request<ArrayBuffer>("prepare-sql", { dataset, filters, fields }, signal);
      await conn.insertArrowFromIPCStream(new Uint8Array(buffer), { name: "dataset", create: true });
    } finally {
      conversion.close();
    }
    return { conn, version: await db.getVersion() };
  }

  let ready: ReturnType<typeof prepare> | undefined;
  function close() {
    lifetime.abort();
    worker?.terminate();
  }
  async function query(text: string) {
    const readOnly = readOnlySql(text);
    const scopedQuery = `SELECT * FROM (\n${readOnly}\n) AS "__datapilot_result" LIMIT ${SQL_RESULT_LIMIT + 1}`;
    const validation = async () => {
      ready ??= prepare().catch(error => {
        failed = true;
        worker?.terminate();
        throw error;
      });
      const { conn, version } = await ready;
      signal.throwIfAborted();
      onStatus("正在本机执行查询");
      const names = await conn.getTableNames(scopedQuery);
      if (!names.length || names.some(name => name.toLowerCase() !== "dataset"))
        throw new Error("请使用当前数据表 dataset。");
      const start = performance.now();
      const table = await conn.query(scopedQuery);
      const elapsedMs = Math.round(performance.now() - start);
      if (table.numCols > 100) throw new Error("结果超过 100 列，请只选择需要的字段。");
      const vectors = table.schema.fields.map((field, index) => ({ field, vector: table.getChildAt(index)! }));
      let clippedCells = false;
      const rows: Cell[][] = [];
      for (let index = 0; index < Math.min(table.numRows, SQL_RESULT_LIMIT); index++) {
        rows.push(vectors.map(({ field, vector }): Cell => {
          const value: unknown = vector.get(index);
          if (value === null || value === undefined) return null;
          if (typeof value === "number" && (DataType.isDate(field.type) || DataType.isTimestamp(field.type))) {
            const date = new Date(value);
            return Number.isFinite(date.valueOf()) ? (DataType.isDate(field.type) ? date.toISOString().slice(0, 10) : date.toISOString()) : String(value);
          }
          if (typeof value === "number" && Number.isFinite(value)) return value;
          const text = DataType.isDecimal(field.type) ? sqlDecimal(String(value), field.type.scale) : String(value);
          if (text.length > CELL_LIMIT) {
            clippedCells = true;
            return text.slice(0, CELL_LIMIT) + "…";
          }
          return text;
        }));
      }
      const result: SqlResult = { columns: table.schema.fields.map(field => field.name), rows,
        truncated: table.numRows > SQL_RESULT_LIMIT, clippedCells };
      return { result, elapsedMs, version };
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      signal.throwIfAborted();
      const deadline = new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        timer = setTimeout(() => { reject(new Error("SQL 执行超时，请缩小数据范围或简化查询。")); close(); }, 60000);
      });
      return await Promise.race([validation(), deadline]);
    } finally {
      clearTimeout(timer);
      if (abort) signal.removeEventListener("abort", abort);
    }
  }
  return { query, close, get closed() { return failed || signal.aborted; } };
}
