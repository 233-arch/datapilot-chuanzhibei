import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";

const folder = resolve("work/sql-tests");
mkdirSync(folder, { recursive: true });
for (const module of ["data-engine", "sql-analysis"]) {
  const source = readFileSync(`lib/${module}.ts`, "utf8");
  const code = transpileModule(source, { compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ES2022 } })
    .outputText.replace(/(["'])\.\/data-engine\1/u, '"./data-engine.mjs"');
  writeFileSync(resolve(folder, `${module}.mjs`), code);
}
const use = module => import(pathToFileURL(resolve(folder, `${module}.mjs`)));
const [engine, sql] = await Promise.all([use("data-engine"), use("sql-analysis")]);
const test = (label, run) => { run(); console.log(`PASS ${label}`); };
const data = engine.parseCSV("日期,地区,金额\n2026-01-01,甲,30\n2026-01-25,乙,8\n2026-01-27,甲,\n2026-02-01,甲,25", "合成测试");
const profile = engine.profileDataset(data);
const fields = sql.sqlFields(profile);

test("SQL parser preserves SELECT, CTE, quoted delimiters and line comments", () => {
  assert.equal(sql.readOnlySql("-- 参考\nSELECT ';' AS \"set\", 'a''b' FROM dataset; -- trailing"),
    "-- 参考\nSELECT ';' AS \"set\", 'a''b' FROM dataset");
  assert.equal(sql.readOnlySql("WITH t AS (SELECT * FROM dataset) SELECT * FROM t"),
    "WITH t AS (SELECT * FROM dataset) SELECT * FROM t");
});
test("SQL gate refuses non-query operations and batches", () => {
  assert.throws(() => sql.readOnlySql("DROP TABLE dataset"), /SELECT/u);
  assert.throws(() => sql.readOnlySql("SELECT * FROM dataset; SELECT * FROM dataset"), /一次/u);
  assert.throws(() => sql.readOnlySql("SELECT 'unterminated"), /引号/u);
  assert.throws(() => sql.readOnlySql("SELECT " + "1".repeat(12001)), /12,000/u);
});
test("SQL aliases stay unique across reserved names, case variants and original suffixes", () => {
  const input = { fields: ["a", "A", "_source_row", "A_2", '名"称'].map(name => ({ name, type: "text" })) };
  assert.deepEqual(sql.sqlFields(input).map(field => field.column), ["a", "A_2", "_source_row_2", "A_2_2", '名"称']);
  assert.equal(sql.quoteSqlName('名"称'), '"名""称"');
});
test("Chart SQL states both aggregation and its valid-row denominator with calendar grouping", () => {
  const sample = sql.groupedSql(fields, { ...engine.defaultPlan(profile), groupBy: "日期", metric: "金额", timeGrain: "month", aggregate: "mean" });
  assert.match(sample.query, /DATE_TRUNC\('month', "日期"\)::DATE AS "分组", AVG\("金额"\).*COUNT\("金额"\)/u);
  assert.match(sample.query, /HAVING COUNT\("金额"\) > 0/u);
  assert.equal(sample.trace.metric.field, "金额");
});
test("SQL group evidence intersects filters, preserves missing metrics and follows exact date buckets", () => {
  const trace = { field: fields[0], grain: "month", metric: fields[2] };
  const selected = sql.sqlGroupRows(data, [{ field: "地区", operator: "eq", value: "甲" }], trace, "2026-01-01");
  assert.equal(selected.rows.length, 2);
  assert.deepEqual(selected.rows.map(row => row.金额), ["30", null]);
  assert.equal(sql.sqlDate("2026-02-29"), null);
});
test("SQL preserves decimal scale and precision through conversion", () => {
  assert.equal(sql.sqlDecimal("-125", 3), "-0.125");
  assert.equal(sql.sqlDecimal("900719925474099313", 2), "9007199254740993.13");
  assert.equal(sql.sqlDecimal("0", 2), "0.00");
});
test("SQL CSV keeps exact integer strings and neutralizes spreadsheet formulas", () => {
  const csv = sql.sqlResultCSV({ columns: ["精确值", "说明"], rows: [["9007199254740993", "=A1"], [0, null]], truncated: false, clippedCells: false });
  assert.match(csv, /^\uFEFF精确值,说明\r\n9007199254740993,'=A1\r\n0,$/u);
});
