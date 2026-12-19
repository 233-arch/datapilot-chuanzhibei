import { z } from "zod";
import { csvCellText, executePlan, LIMITS, numeric, parseCSVTable, profileDataset, type Dataset } from "./data-engine";
import { dashboardAggregates } from "./dashboard";
import { CHART_VERIFICATION_META } from "./report-markup";

const rowCount = z.number().int().min(0).max(LIMITS.rows);
const proofSchema = z.object({
  reference: z.string().min(1).max(100), title: z.string(),
  aggregate: z.enum(["count", "sum", "mean", "min", "max"]),
  sort: z.enum(["asc", "desc", "natural"]), limit: z.number().int().min(1).max(30),
  matchedRows: rowCount, validRows: rowCount,
  points: z.array(z.object({ name: z.string(), value: z.number().finite(), count: rowCount })).max(30),
}).refine(chart => chart.validRows <= chart.matchedRows && new Set(chart.points.map(point => point.name)).size === chart.points.length);
export type ChartProof = z.infer<typeof proofSchema>;
const manifestSchema = z.object({ version: z.literal(1), marker: z.string().min(1).max(100), charts: z.array(proofSchema).min(1).max(30) })
  .refine(manifest => new Set(manifest.charts.map(chart => chart.reference)).size === manifest.charts.length);

function readManifest(html: string) {
  const tag = new RegExp(`<meta name="${CHART_VERIFICATION_META}" content="([^"<>]+)">`, "gu");
  const [match, duplicate] = html.matchAll(tag);
  if (!match) throw new Error("这份 HTML 没有图表核验信息，请使用新版导出的分析报告。");
  try {
    if (duplicate) throw new Error("重复标记");
    return manifestSchema.parse(JSON.parse(decodeURIComponent(match[1])));
  } catch { throw new Error("HTML 中的图表核验信息不完整，请重新导出报告。"); }
}

export function verifyChartProof(html: string, csv: string) {
  const manifest = readManifest(html);
  const { columns, rows } = parseCSVTable(csv, { preserveWhitespace: true, delimiter: ",", columnNameLimit: 120 });
  function column(name: string) {
    const index = columns.indexOf(name);
    if (index < 0) throw new Error(`CSV 缺少「${name}」列，请使用图表复算明细。`);
    return index;
  }
  const marker = column("数据标记"), reference = column("图表核验编号"), rowNumber = column("原表记录序号");
  const group = column("计算分组"), exactGroup = column("分组核验值"), included = column("参与计算");
  const value = column("计算用数值"), aggregate = column("汇总方式"), visible = column("图表展示分组");
  const chart = manifest.charts.find(item => item.reference === rows[0][reference]);
  if (!chart || rows[0][marker] !== manifest.marker) throw new Error("HTML 和 CSV 的数据标记或图表核验编号不一致。");
  const seen = new Set<number>();
  const expected = new Map(chart.points.map(point => [point.name, point]));
  const input = rows.map(row => {
    if (row[marker] !== manifest.marker || row[reference] !== chart.reference || row[aggregate] !== dashboardAggregates[chart.aggregate]) {
      throw new Error("CSV 混入了其他图表的记录或汇总方式已改变。");
    }
    const number = Number(row[rowNumber]);
    if (!Number.isInteger(number) || number < 1 || number > LIMITS.rows || seen.has(number)) throw new Error("CSV 的原表记录序号无效或重复。");
    seen.add(number);
    let key: string;
    try { key = z.string().parse(JSON.parse(row[exactGroup] ?? "null")); }
    catch { throw new Error(`原表第 ${number} 条记录的分组核验值无效。`); }
    const label = csvCellText(key);
    if (row[group] !== (label.trim() ? label : null)) throw new Error(`原表第 ${number} 条记录的分组与核验值不一致。`);
    const contributes = row[included] === "是";
    const amount = numeric(row[value]);
    if ((!contributes && row[included] !== "否") || contributes !== (amount !== null) ||
      (!contributes && row[value] !== null) || (chart.aggregate === "count" && amount !== 1)) {
      throw new Error(`原表第 ${number} 条记录的计算值或参与状态无效。`);
    }
    if (row[visible] !== (expected.has(key) ? "是" : "否")) throw new Error(`原表第 ${number} 条记录的展示标记与报告不一致。`);
    return { number, key, amount };
  });

  const evidence: Dataset = { id: "chart-proof", name: "复算明细", source: "upload", createdAt: "", columns: ["分组", "数值"],
    types: { 分组: "text", 数值: "number" }, rows: input.sort((a, b) => a.number - b.number)
      .map(({ key, amount }) => ({ 分组: key, 数值: amount })) };
  // Reuse the product's numeric rules and replay in the original order, even when the CSV was sorted.
  const replay = executePlan(evidence, profileDataset(evidence), { title: chart.title, chart: "bar", groupBy: "分组", metric: "数值",
    aggregate: chart.aggregate, timeGrain: "month", sort: chart.sort, limit: chart.limit });
  const actual = new Map(replay.points.map(point => [point.name, point]));
  const groups = [...new Set([...expected.keys(), ...actual.keys()])].map(name => {
    const report = expected.get(name), computed = actual.get(name);
    return { name, expected: report ?? null, actual: computed ?? null,
      matches: !!report && !!computed && report.count === computed.count && report.value === computed.value };
  });
  return { title: chart.title, marker: manifest.marker, reference: chart.reference, groups,
    matched: { expected: chart.matchedRows, actual: replay.matchedRows }, valid: { expected: chart.validRows, actual: replay.validRows },
    matches: chart.matchedRows === replay.matchedRows && chart.validRows === replay.validRows && groups.every(item => item.matches) };
}

export type ChartProofResult = ReturnType<typeof verifyChartProof>;
