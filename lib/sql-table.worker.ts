import { DateDay, Float64, Int32, Table, Utf8, tableToIPC, vectorFromArray } from "apache-arrow";
import { matchesFilters, numeric, type Dataset, type FilterClause } from "./data-engine";
import { sqlDate, SQL_ROW_COLUMN, type SqlField } from "./sql-analysis";

self.onmessage = ({ data }: MessageEvent<{ id: string; payload: { dataset: Dataset; filters: FilterClause[]; fields: SqlField[] } }>) => {
  const { id, payload } = data;
  try {
    const { dataset, filters, fields } = payload;
    const indexed = dataset.rows.flatMap((row, index) => matchesFilters(row, filters) ? [{ row, index }] : []);
    const columns = {
      [SQL_ROW_COLUMN]: vectorFromArray(indexed.map(({ index }) => index + 1), new Int32()),
      ...Object.fromEntries(fields.map(({ field, column, type }) => {
        const values = indexed.map(({ row }) => row[field]);
        const vector = type === "number" ? vectorFromArray(values.map(numeric), new Float64()) :
          type === "date" ? vectorFromArray(values.map(sqlDate), new DateDay()) :
            vectorFromArray(values.map(value => value === null ? null : String(value)), new Utf8());
        return [column, vector];
      })),
    };
    const ipc = tableToIPC(new Table(columns), "stream");
    const buffer = ipc.slice().buffer as ArrayBuffer;
    self.postMessage({ id, result: buffer }, { transfer: [buffer] });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : "无法准备本机 SQL 数据。" });
  }
};
