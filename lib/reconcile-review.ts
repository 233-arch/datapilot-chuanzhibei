import { z } from "zod";
import { sha256 } from "./content-digest";
import { LIMITS, type Cell, type Dataset } from "./data-engine";
import { IMAGE_BYTES_LIMIT, IMAGE_TABLE_COLUMNS, IMAGE_TABLE_ROWS, validateImageDataUrl } from "./image-table";
import type { ConfirmedImage } from "./image-table-evidence";
import { REVIEW_NOTE_LENGTH, reconcileTables, type ReconcileNote, type ReconcilePlan, type ReconcileReport } from "./reconcile";
import { verifyReplacement, type FollowUpResult } from "./reconcile-follow-up";
import { reconcilePlanSchema } from "./reconcile-schema";

export const RECONCILE_REVIEW_BYTES = 75 * 1024 * 1024;
const FORMAT = "datapilot-reconciliation";
const BASE_VERSION = 1;
const NOTE_VERSION = 2;
const FOLLOW_UP_VERSION = 3;
const SUM_VERSION = 4;
const ALGORITHM = "exact-decimal-v1";
const encoder = new TextEncoder();
const digest = (value: unknown) => sha256(encoder.encode(JSON.stringify(value)));
const maxError = "复核包超过 75 MB。可减少记录，或取消附上原图或新版对照表。";
const shapeError = "复核包的表格、字段或引用不完整，无法复算。";

type PackedTable = { id: string; name: string; columns: string[]; rows: Cell[][]; worksheet?: Dataset["worksheet"] };

function validWorksheet(source: Dataset["worksheet"], rowCount: number) {
  if (source === undefined) return true;
  if (!source || typeof source.name !== "string" || !source.name.trim() || source.name.length > 255 ||
    !Number.isInteger(source.headerRow) || source.headerRow < 1 || source.headerRow > LIMITS.rows + 25 ||
    !Array.isArray(source.rowNumbers) || source.rowNumbers.length !== rowCount) return false;
  return source.rowNumbers.every((row, index, rows) => Number.isInteger(row) && row <= LIMITS.rows + 25 &&
    row > (index ? rows[index - 1] : source.headerRow));
}

function validTable(table: unknown): table is PackedTable {
  if (!table || typeof table !== "object") return false;
  const { id, name, columns, rows, worksheet } = table as PackedTable;
  return typeof id === "string" && !!id && typeof name === "string" &&
    Array.isArray(columns) && columns.length > 0 && columns.length <= LIMITS.columns &&
    new Set(columns).size === columns.length &&
    columns.every(column => typeof column === "string" && !!column && !["__proto__", "constructor", "prototype"].includes(column)) &&
    Array.isArray(rows) && rows.length <= LIMITS.rows && validWorksheet(worksheet, rows.length) && rows.every(row =>
      Array.isArray(row) && row.length === columns.length &&
      row.every(cell => cell === null || typeof cell === "string" || Number.isFinite(cell)));
}

function packTable({ id, name, columns, rows, worksheet }: Dataset): PackedTable {
  return { id, name, columns, rows: rows.map(row => columns.map(column => row[column] ?? null)), ...(worksheet ? { worksheet } : {}) };
}

function unpackTable(table: PackedTable, createdAt: string): Dataset {
  const { id, name, columns, rows, worksheet } = table;
  return { id, name, columns, source: "upload", createdAt, rows: rows.map(values => Object.fromEntries(columns.map((column, i) => [column, values[i]]))), ...(worksheet ? { worksheet } : {}) };
}

const hashSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const region = z.object({
  x: z.number().min(0).max(1), y: z.number().min(0).max(1),
  width: z.number().gt(0).max(1), height: z.number().gt(0).max(1),
}).refine(value => value.x + value.width <= 1 + 1e-8 && value.y + value.height <= 1 + 1e-8);
const reviewNotesSchema = z.array(z.object({
  index: z.number().int().nonnegative().max(LIMITS.rows * 2 - 1),
  status: z.enum(["checked", "waiting"]),
  text: z.string().trim().min(1).max(REVIEW_NOTE_LENGTH),
}).strict()).min(1).max(LIMITS.rows * 2);
const bodySchema = z.object({
  createdAt: z.string().datetime(),
  algorithm: z.literal(ALGORITHM),
  left: z.custom<PackedTable>(validTable),
  right: z.custom<PackedTable>(validTable),
  plan: reconcilePlanSchema,
  resultHash: hashSchema,
  notes: reviewNotesSchema.optional(),
  revision: z.object({ table: z.custom<PackedTable>(validTable), resultHash: hashSchema }).optional(),
  photo: z.object({
    name: z.string().min(1).max(255),
    dataUrl: z.string(),
    cells: z.array(z.array(region).max(IMAGE_TABLE_COLUMNS)).max(IMAGE_TABLE_ROWS),
  }).optional(),
});

export type ReconcileReview = {
  createdAt: string;
  checksum: string;
  left: Dataset;
  right: Dataset;
  plan: ReconcilePlan;
  report: ReconcileReport;
  notes: ReconcileNote[];
  image?: ConfirmedImage;
  followUp?: FollowUpResult;
};

function followUpDigest({ counts, items }: FollowUpResult) {
  return digest({ counts, items });
}

function validateReviewNotes(notes: ReconcileNote[] | undefined, report: ReconcileReport) {
  if (!notes) return;
  const indexes = new Set<number>();
  for (const note of notes) {
    const item = report.items[note.index];
    if (!item || item.status === "same" || indexes.has(note.index)) throw new Error("人工复核记录与对账结果不对应。");
    indexes.add(note.index);
  }
}

async function packPhoto(image: ConfirmedImage) {
  if (!image.file.size || image.file.size > IMAGE_BYTES_LIMIT) throw new Error("原图需为 3 MB 以内的 PNG、JPEG 或 WebP。");
  const bytes = new Uint8Array(await image.file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 16384)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return { name: image.file.name, dataUrl: validateImageDataUrl(`data:${image.file.type};base64,${btoa(binary)}`), cells: image.cells };
}

function validPhotoCoverage(left: PackedTable, cells: ConfirmedImage["cells"]) {
  return left.columns.length <= IMAGE_TABLE_COLUMNS && cells.length === left.rows.length &&
    cells.every(row => row.length === 0 || row.length === left.columns.length);
}

async function unpackPhoto(photo: NonNullable<z.infer<typeof bodySchema>["photo"]>, left: PackedTable): Promise<ConfirmedImage> {
  if (!validPhotoCoverage(left, photo.cells)) throw new Error("复核包的原图位置与基准表不对应。");
  const url = validateImageDataUrl(photo.dataUrl);
  const comma = url.indexOf(",");
  const bytes = Uint8Array.from(atob(url.slice(comma + 1)), character => character.charCodeAt(0));
  const file = new File([bytes], photo.name, { type: url.slice(5, url.indexOf(";")) });
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file).catch(() => { throw new Error("复核包的原图无法打开。"); });
    const pixels = bitmap.width * bitmap.height;
    bitmap.close();
    if (!pixels || pixels > 24_000_000) throw new Error("复核包的原图尺寸过大。可重新生成仅含表格的文件。");
  }
  return { file, sample: false, cells: photo.cells };
}

export async function createReconcileReview(
  { left, right, plan, report, image, notes, followUp }: Omit<ReconcileReview, "createdAt" | "checksum" | "notes"> & { notes?: ReconcileNote[] },
): Promise<Blob> {
  const revision = followUp ? { table: packTable(followUp.updated), resultHash: await followUpDigest(followUp) } : undefined;
  const body = bodySchema.safeParse({
    createdAt: new Date().toISOString(), algorithm: ALGORITHM,
    left: packTable(left), right: packTable(right), plan,
    resultHash: await digest(report), notes: notes?.length ? notes : undefined, revision, photo: image ? await packPhoto(image) : undefined,
  });
  if (!body.success) throw new Error(shapeError);
  validateReviewNotes(body.data.notes, report);
  if (body.data.photo && !validPhotoCoverage(body.data.left, body.data.photo.cells)) throw new Error("原图位置与基准表不对应。");
  const bytes = encoder.encode(JSON.stringify(body.data));
  if (bytes.byteLength >= RECONCILE_REVIEW_BYTES) throw new Error(maxError);
  const checksum = await sha256(bytes);
  const version = body.data.plan.mode === "sum" ? SUM_VERSION : body.data.revision ? FOLLOW_UP_VERSION : body.data.notes ? NOTE_VERSION : BASE_VERSION;
  const envelope = JSON.stringify({ format: FORMAT, version, checksum });
  const blob = new Blob([envelope.slice(0, -1) + ',"body":', bytes, "}"], { type: "application/json" });
  if (blob.size > RECONCILE_REVIEW_BYTES) throw new Error(maxError);
  return blob;
}

export async function inspectReconcileReview(file: Blob): Promise<ReconcileReview> {
  if (file.size > RECONCILE_REVIEW_BYTES) throw new Error(maxError);
  let envelope;
  try { envelope = JSON.parse(await file.text()); }
  catch { throw new Error("无法读取复核包，请选择有效的对账 JSON 文件。"); }
  if (envelope?.format !== FORMAT) throw new Error("请选择 DataPilot 导出的对账复核包。");
  if (![BASE_VERSION, NOTE_VERSION, FOLLOW_UP_VERSION, SUM_VERSION].includes(envelope.version)) throw new Error("该对账复核包版本暂不支持。");
  if (!hashSchema.safeParse(envelope.checksum).success || await digest(envelope.body) !== envelope.checksum)
    throw new Error("文件校验失败，复核包内容可能已损坏或被修改。");
  const parsed = bodySchema.safeParse(envelope.body);
  if (!parsed.success) throw new Error(shapeError);
  const { left: packedLeft, right: packedRight, createdAt, plan, resultHash, photo, notes, revision } = parsed.data;
  const sumVersion = envelope.version === SUM_VERSION;
  if (sumVersion !== (plan.mode === "sum")) throw new Error("复核包版本与对账方式不一致。");
  if (!sumVersion) {
    if (!!revision !== (envelope.version === FOLLOW_UP_VERSION)) throw new Error("复核包版本与新版对照表不一致。");
    if (envelope.version !== FOLLOW_UP_VERSION && !!notes !== (envelope.version === NOTE_VERSION))
      throw new Error("复核包版本与人工复核记录不一致。");
  }
  const left = unpackTable(packedLeft, createdAt), right = unpackTable(packedRight, createdAt);
  const report = reconcileTables(left, right, plan);
  if (await digest(report) !== resultHash) throw new Error("本机复算结果与文件中的结果指纹不一致。");
  validateReviewNotes(notes, report);
  const followUp = revision ? verifyReplacement(left, report, plan, unpackTable(revision.table, createdAt)) : undefined;
  if (revision && followUp && await followUpDigest(followUp) !== revision.resultHash)
    throw new Error("本机复验结果与文件中的新版结果指纹不一致。");
  const image = photo ? await unpackPhoto(photo, packedLeft) : undefined;
  return { createdAt, checksum: envelope.checksum, left, right, plan, report, image, notes: notes ?? [], followUp };
}
