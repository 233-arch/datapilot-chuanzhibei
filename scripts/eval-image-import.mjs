import { readFile } from "node:fs/promises";

// This intentionally makes one paid-capable model request, and only for the bundled synthetic image.
const key = process.env.DATAPILOT_VISION_EVAL_KEY;
if (!key) {
  console.error("Set DATAPILOT_VISION_EVAL_KEY in your shell to explicitly enable a live synthetic-image evaluation.");
  process.exit(1);
}
const provider = process.env.DATAPILOT_VISION_EVAL_PROVIDER || "dashscope";
const model = process.env.DATAPILOT_VISION_EVAL_MODEL || (provider === "dashscope" ? "qwen3-vl-plus" : "");
const port = Number(process.env.DATAPILOT_VISION_EVAL_PORT || 5173);
if (!Number.isInteger(port) || port < 1 || port > 65535 || !["dashscope", "openai"].includes(provider) || !model) {
  console.error("Choose an allowed provider, a vision model ID and the local preview port.");
  process.exit(1);
}

const expected = [
  ["票据编号", "地点", "金额", "人次"],
  ["001", "东区自习室", "450.00", "12"],
  ["002", "西区实验室", "320.50", "9"],
  ["003", "中心报告厅", "610.00", "18"],
];
try {
  const png = await readFile(new URL("../public/image-table-sample.png", import.meta.url));
  const response = await fetch(`http://127.0.0.1:${port}/api/image-table`, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "text/plain",
      "X-DataPilot-Provider": provider,
      "X-DataPilot-Api-Key": key,
      "X-DataPilot-Model": model,
    },
    body: `data:image/png;base64,${png.toString("base64")}`,
    signal: AbortSignal.timeout(70000),
  });
  if (!response.ok) throw new Error(`Local recognition endpoint returned HTTP ${response.status}.`);
  const { table, latencyMs } = await response.json();
  const rows = table.status === "table" ? [table.headers, ...table.rows] : [];
  const shapeMatches = rows.length === expected.length && rows.every((row, index) => row.length === expected[index].length);
  const correctCells = expected.reduce((total, row, index) => total + row.filter((cell, column) => rows[index]?.[column] === cell).length, 0);
  const total = rows.length === expected.length && rows.slice(1).every(row => /^\d+\.\d{2}$/.test(row[2]))
    ? rows.slice(1).reduce((cents, row) => cents + Number(row[2].replace(".", "")), 0)
    : null;
  const exact = shapeMatches && correctCells === 16;
  console.log(JSON.stringify({ fixture: "synthetic-campus-receipts", provider, model, shapeMatches, exactCells: correctCells, expectedCells: 16, exact, amountCents: total, expectedAmountCents: 138050, latencyMs }, null, 2));
  if (!exact) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : "Live evaluation did not complete.");
  process.exitCode = 1;
}
