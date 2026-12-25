"use client";
import { followUpFieldValues, followUpLabels, indexRevisions } from "@/lib/reconcile-follow-up";

import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useRef, useState, type Ref } from "react";
import { ArchiveRestore, ArrowDownToLine, ChevronLeft, ChevronRight, CircleCheck, LoaderCircle, Plus, ScanLine, Search, Trash2, X } from "lucide-react";
import { backgroundTask } from "@/lib/background";
import { FILE_SIZE_LABEL, validateImportFileSize, type Cell, type Dataset } from "@/lib/data-engine";
import { readLibraryWorkspace } from "@/lib/local-store";
import { validateStoredDataset, type LibraryItem } from "@/lib/workspace-snapshot";
import { demoReconcilePolicies, makeReceiptReconcileExample, makeReconcileDemo, MAX_COMPARE_FIELDS, previewReconcilePair, readMonetaryTolerance, RECEIPT_LEDGER_ID, reconciliationFieldLabel, reconciliationLabels, reconciliationMarkdown, reconciliationTable, type CompareField, type FieldPair, type KeySuggestion, type ManualReconcilePair, type PairCandidateRanking, type ReconcileItem, type ReconcilePlan, type ReconcileReport, type ReconcileStatus } from "@/lib/reconcile";
import { carryReconcileNotes, reconcileNoteLabels, REVIEW_NOTE_LENGTH, type ReconcileNote } from "@/lib/reconcile";
import type { ConfirmedImage } from "@/lib/image-table-evidence";
import type { KnowledgeDocument } from "@/lib/knowledge";
import type { ReconcileReview } from "@/lib/reconcile-review";
import type { FollowUpResult } from "@/lib/reconcile-follow-up";
import { openReconcileArchive, RECONCILE_ARCHIVE_NAME_LIMIT, saveReconcileArchive, updateReconcileArchive, type ReconcileArchive } from "@/lib/reconcile-archive";
import { exportReconcileRuleTemplate } from "@/lib/reconcile-rule-template";
import { SourceRecord } from "./reconcile-source-record";
import { findReconcilePolicies, ReconcilePolicyCitation, ReconcilePolicyPicker } from "./reconcile-policy";
import { FollowUpFields, ReconcileFollowUp } from "./reconcile-follow-up";
import { ReconcileArchives } from "./reconcile-archives";
import { ReconcileRuleTemplate } from "./reconcile-rule-template";
import { ReconcileOrderControl } from "./reconcile-order-control";
import { orderByReconcileDifference } from "@/lib/reconcile-order";

const LazyImportWizard = lazy(() => import("./import-wizard").then(module => ({ default: module.ImportWizard })));

const emptyPair = (): FieldPair => ({ left: "", right: "" });
const emptyField = (): CompareField => ({ ...emptyPair(), kind: "text", tolerance: "0" });
const emptyPlan = (): ReconcilePlan => ({ keys: [emptyPair()], fields: [emptyField()], trimKeys: false });
const PAGE_SIZE = 12;
type ResultFilter = "issues" | "all" | "paired" | "unrecorded" | "waiting" | "checked" | ReconcileStatus;

function Columns({ label, dataset, value, onChange }: { label: string; dataset: Dataset; value: string; onChange: (value: string) => void }) {
  return <label>{label}<select value={value} onChange={event => onChange(event.target.value)}>
    <option value="">选择字段</option>{dataset.columns.map(column => <option key={column}>{column}</option>)}
  </select></label>;
}

function show(value: Cell) { return value === null || value === "" ? "（空白）" : String(value); }

function PairCandidates({ ranking, fields, selected, disabled, onChoose }: {
  ranking: PairCandidateRanking | "error" | null;
  fields: CompareField[];
  selected: number | null;
  disabled: boolean;
  onChoose: (row: number) => void;
}) {
  let message = "正在比较本组的对照记录…";
  if (ranking === "error") message = "暂时无法排列候选，可以翻阅原始记录并手工选择。";
  else if (ranking) {
    if (!ranking.supported) message = "没有足够的字段线索，请查看本组原始记录。";
    else if (ranking.tiedFirst > 1) message = `有 ${ranking.tiedFirst} 条记录并列第一，请结合原始记录判断。`;
    else if (!ranking.candidates[0].exactText) message = "首条候选仅有数值线索，请仔细核对。";
    else message = ranking.candidates[0].fields.every(field => field.status === "same")
      ? "首条候选的字段均一致或在容差内。"
      : "首条候选仍有差异或无法核对的字段。";
    if (ranking.supported > ranking.candidates.length) message += ` 共找到 ${ranking.supported} 条候选，显示前 ${ranking.candidates.length} 条。`;
  }
  return <div className="reconcile-candidates">
    <h5>对照表候选</h5>
    <p role="status">{message}</p>
    {!!ranking && ranking !== "error" && ranking.candidates.length > 0 && <>
      <p>依次比较文本一致、数值一致和容差内的字段数。文本全部不符的记录可在原始记录里查看。</p>
      <ul>{ranking.candidates.map(candidate => {
        const matches = candidate.fields.flatMap((result, i) => result.status === "same" ? [`${fields[i].right} ${reconciliationFieldLabel(result)}`] : []);
        const differences = candidate.fields.filter(result => result.status === "different").length;
        const missing = candidate.fields.filter(result => result.status === "unverified").length;
        return <li key={candidate.row}>
          <div><strong>对照表第 {candidate.row + 1} 条</strong>
            <p>{[...matches, differences ? `${differences} 项有差异` : "", missing ? `${missing} 项无法核对` : ""].filter(Boolean).join(" · ")}</p>
          </div>
          <button className="button subtle" type="button" aria-pressed={selected === candidate.row} disabled={disabled}
            onClick={() => onChoose(candidate.row)}>{selected === candidate.row ? `已选第 ${candidate.row + 1} 条` : `核对第 ${candidate.row + 1} 条`}</button>
        </li>;
      })}</ul>
    </>}
  </div>;
}

function EvidenceRecords({ item, left, right, photo, plan, busy, revised, onConfirm }: {
  item: ReconcileItem; left: Dataset; right: Dataset; photo?: ConfirmedImage;
  plan: ReconcilePlan; busy: boolean; revised?: boolean; onConfirm?: (pair: ManualReconcilePair) => void;
}) {
  const [leftRow, setLeft] = useState<number | null>(null);
  const [rightRow, setRight] = useState<number | null>(null);
  const [rightJump, setRightJump] = useState<{ row: number }>();
  const [ranking, setRanking] = useState<PairCandidateRanking | "error" | null>(null);
  const mayPair = !!onConfirm && item.status === "duplicate" && !!item.leftRows.length && !!item.rightRows.length;
  useEffect(() => {
    if (!mayPair || leftRow === null) return;
    const controller = new AbortController();
    const candidates = item.rightRows.map(row => ({
      row,
      record: Object.fromEntries(plan.fields.map(field => [field.right, right.rows[row][field.right]])),
    }));
    void backgroundTask<PairCandidateRanking>("reconcile-rank-pairs", { left: left.rows[leftRow], right: candidates, fields: plan.fields }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setRanking(result); })
      .catch(() => { if (!controller.signal.aborted) setRanking("error"); });
    return () => controller.abort();
  }, [item.rightRows, left.rows, leftRow, mayPair, plan.fields, right.rows]);
  const preview = mayPair && leftRow !== null && rightRow !== null ? previewReconcilePair(left.rows[leftRow], right.rows[rightRow], plan.fields) : [];
  return <>
    <div className="reconcile-sources">
      <SourceRecord title="基准表" dataset={left} rows={item.leftRows} image={photo} choose={mayPair ? { row: leftRow, disabled: busy, select: row => {
        setLeft(row);
        setRanking(null);
        if (leftRow !== null) setRight(null);
      } } : undefined} />
      <SourceRecord title={revised ? "新版对照表" : "对照表"} dataset={right} rows={item.rightRows} jump={rightJump} choose={mayPair ? { row: rightRow, disabled: busy, select: setRight } : undefined} />
    </div>
    {mayPair && onConfirm && <section className="reconcile-manual-pair" aria-label="手工配对">
      <h4>确认两条记录的对应关系</h4>
      <p role="status">{leftRow === null ? "基准表未选择" : `基准表第 ${leftRow + 1} 条`} ↔ {rightRow === null ? "对照表未选择" : `对照表第 ${rightRow + 1} 条`}</p>
      {leftRow !== null && <PairCandidates ranking={ranking} fields={plan.fields} selected={rightRow} disabled={busy}
        onChoose={row => { setRight(row); setRightJump({ row }); }} />}
      {preview.length > 0 && <ul className="reconcile-differences">{preview.map((field, i) => <li key={i}>
        <strong>{plan.fields[i].left} ↔ {plan.fields[i].right}</strong>
        <span>{reconciliationFieldLabel(field)}{field.delta !== undefined ? ` · 差额 ${field.delta}` : ""}</span>
        <p className="reconcile-pair-values">{show(left.rows[leftRow!][plan.fields[i].left])} ↔ {show(right.rows[rightRow!][plan.fields[i].right])}</p>
      </li>)}</ul>}
      <button className="button subtle" disabled={busy || leftRow === null || rightRow === null}
        onClick={() => { if (leftRow !== null && rightRow !== null) onConfirm({ leftRow, rightRow }); }}>确认配对并重算</button>
    </section>}
  </>;
}

function formatKey(item: ReconcileItem) {
  if (!item.key) return "缺少匹配键";
  return item.key.length === 1 ? item.key[0] : item.key.map(value => JSON.stringify(value)).join(" / ");
}

function describeDelta(delta: string) {
  if (/^-?0(?:\.0+)?$/u.test(delta)) return "基准值与对照值相同";
  return `对照值比基准值${delta.startsWith("-") ? "少" : "多"} ${delta.replace(/^-/, "")}（对照值 − 基准值）`;
}
const itemLabel = (item: ReconcileItem) => item.pairing === "remaining" ? "剩余记录待核对" : reconciliationLabels[item.status];
function toFile(name: string, content: string | Blob, type: string) {
  const url = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type ArchiveCheckpoint = {
  entry: ReconcileArchive; revision: number; notes: ReconcileNote[]; revisedTableId?: string; hasPhoto: boolean;
};
type SavedArchive = { revision: number; name: string; updated: boolean };

function ReviewDownload({ hasPhoto, preservePhoto, revisionName, includeRevision, onIncludeRevision, busy, noteCount, draftCount, detailsRef, defaultName, archiveName: currentArchiveName, canUpdateArchive, saved, error, onSave, onUpdateArchive }: {
  hasPhoto: boolean; preservePhoto: boolean; busy: boolean; noteCount: number; draftCount: number; detailsRef: Ref<HTMLDetailsElement>;
  revisionName?: string; includeRevision: boolean; onIncludeRevision: (include: boolean) => void;
  defaultName: string; archiveName?: string; canUpdateArchive: boolean; saved: SavedArchive | null; error: string;
  onSave: (withPhoto: boolean, archiveName?: string) => void;
  onUpdateArchive: () => void;
}) {
  const [withPhoto, setWithPhoto] = useState(preservePhoto);
  const [archiveName, setArchiveName] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const localButton = useRef<HTMLButtonElement>(null);
  const savedMessage = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!saved) return;
    setArchiveName(null);
    if (saved.updated) savedMessage.current?.focus();
    else localButton.current?.focus();
  }, [saved]);
  return <details ref={detailsRef} className="reconcile-review-tools">
    <summary>导出对账复核包</summary>
    <p>文件包含两张完整表、字段映射和已采用的制度条款。{noteCount ? `同时带上 ${noteCount} 项人工复核记录。` : ""}打开后会校验文件并重新计算。</p>
    {hasPhoto && <label className="reconcile-check"><input type="checkbox" disabled={busy} checked={withPhoto} onChange={event => setWithPhoto(event.target.checked)} />同时附上基准原图和单元格位置</label>}
    {revisionName && <label className="reconcile-check">
      <input type="checkbox" disabled={busy} checked={includeRevision} onChange={event => onIncludeRevision(event.target.checked)} />
      <span>同时附上新版对照表和复验指纹 · {revisionName}</span>
    </label>}
    {currentArchiveName && <p>本机档案「{currentArchiveName}」。更新时保存已记录的复核说明、现有原图和当前新版复验。</p>}
    {draftCount > 0 && <p>还有 {draftCount.toLocaleString()} 项复核草稿。可先在证据区保存说明，再写入档案或复核包。</p>}
    <div className="reconcile-actions">
      <button type="button" className="button subtle" disabled={busy} onClick={() => onSave(hasPhoto && withPhoto)}><ArrowDownToLine size={16} />下载复核包</button>
      {currentArchiveName && <button type="button" className="button primary" disabled={busy || !canUpdateArchive} onClick={onUpdateArchive}>更新当前档案</button>}
      <button ref={localButton} type="button" className="button subtle" disabled={busy} aria-expanded={archiveName !== null}
        onClick={() => {
          if (archiveName !== null) { setArchiveName(null); return; }
          setArchiveName(defaultName.slice(0, RECONCILE_ARCHIVE_NAME_LIMIT));
          requestAnimationFrame(() => nameInput.current?.focus());
        }}>{currentArchiveName ? "另存为新档案" : "保存到本机档案"}</button>
    </div>
    {archiveName !== null && <form className="reconcile-archive-form" onSubmit={event => {
      event.preventDefault();
      if (!busy && archiveName.trim()) onSave(hasPhoto && withPhoto, archiveName);
    }}>
      <label>档案名称<input ref={nameInput} value={archiveName} disabled={busy} required maxLength={RECONCILE_ARCHIVE_NAME_LIMIT}
        onChange={event => setArchiveName(event.currentTarget.value)} /></label>
      <div className="reconcile-actions">
        <button type="submit" className="button primary" disabled={busy || !archiveName.trim()}>保存新档案</button>
      </div>
    </form>}
    {error && <p className="diagnostic-warning" role="alert">{error}</p>}
    {saved && <p ref={savedMessage} tabIndex={-1} role="status" className="reconcile-archive-saved">{saved.updated ? "已更新" : "已保存"}「{saved.name}」。可从本机对账档案继续。</p>}
  </details>;
}

type ReviewNoteDraft = { status: ReconcileNote["status"] | ""; text: string };

function ReviewNoteEditor({ entry, draft, busy, hasNext, onDraft, onChange, onOpenExport }: {
  entry?: ReconcileNote;
  draft?: ReviewNoteDraft;
  busy: boolean;
  hasNext: boolean;
  onDraft: (draft: ReviewNoteDraft | null) => void;
  onChange: (value: Omit<ReconcileNote, "index"> | null, advance?: boolean) => void;
  onOpenExport: () => void;
}) {
  const { status, text } = draft ?? entry ?? { status: "", text: "" };
  const note = status && text.trim() ? { status, text: text.trim() } : null;
  const changed = status !== (entry?.status ?? "") || text !== (entry?.text ?? "");
  const canSave = note && (note.status !== entry?.status || note.text !== entry?.text);
  function update(next: ReviewNoteDraft) {
    onDraft(next.status !== (entry?.status ?? "") || next.text !== (entry?.text ?? "") ? next : null);
  }
  return <fieldset className="reconcile-note-editor" disabled={busy}>
    <legend>记录人工复核</legend>
    <label>处理状态<select aria-label="处理状态" value={status} onChange={event => update({ status: event.target.value as ReviewNoteDraft["status"], text })}>
      <option value="">选择状态</option>
      {Object.entries(reconcileNoteLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    <label>复核说明<textarea aria-label="复核说明" value={text} maxLength={REVIEW_NOTE_LENGTH} rows={2} onChange={event => update({ status, text: event.target.value })}
      placeholder="写明核对结果，或需要补哪份凭证" /></label>
    <div className="reconcile-actions">
      <button type="button" className="button subtle" disabled={!canSave} onClick={() => { if (note) onChange(note); }}>保存复核记录</button>
      {hasNext && canSave && <button type="button" className="button primary" onClick={() => onChange(note, true)}>保存并查看下一项</button>}
      {changed && <button type="button" className="text-button" onClick={() => onDraft(null)}>撤销本次编辑</button>}
      {entry && !changed && <button type="button" className="text-button" onClick={() => onChange(null)}>清除记录</button>}
      {entry && !changed && <>
        <span className="reconcile-note-saved" role="status"><CircleCheck size={15} />已记录</span>
        <button type="button" className="text-button" onClick={onOpenExport}>前往导出复核包</button>
      </>}
    </div>
  </fieldset>;
}

export function Reconciliation({ dataset, library, documents, onReadPhoto, receiptDemo }: {
  dataset: Dataset;
  library: LibraryItem[];
  documents: KnowledgeDocument[];
  onReadPhoto: (accept: (data: Dataset, image: ConfirmedImage) => void) => void;
  receiptDemo: boolean;
}) {
  const [demo, setDemo] = useState<ReturnType<typeof makeReconcileDemo> | null>(null);
  const [baselineFile, setBaselineFile] = useState<Dataset | null>(null);
  const [baselineImage, setBaselineImage] = useState<ConfirmedImage | null>(null);
  const [reference, setReference] = useState<Dataset | null>(null);
  const [workbook, setWorkbook] = useState<{ file: File; sourceLabel: string; accept: (data: Dataset) => void } | null>(null);
  const [copyId, setCopyId] = useState("");
  const [editablePlan, setPlan] = useState<ReconcilePlan>(emptyPlan);
  const [suggestions, setSuggestions] = useState<KeySuggestion[]>([]);
  const [liveReport, setReport] = useState<ReconcileReport | null>(null);
  const [resultRevision, setResultRevision] = useState(0);
  const [review, setReview] = useState<(ReconcileReview & { fileName: string; sample: boolean }) | null>(null);
  const [archiveRevision, setArchiveRevision] = useState(0);
  const [savedArchive, setSavedArchive] = useState<SavedArchive | null>(null);
  const [archiveCheckpoint, setArchiveCheckpoint] = useState<ArchiveCheckpoint | null>(null);
  const [archiveError, setArchiveError] = useState("");
  const [compared, setCompared] = useState<{ base: ReconcileReport; result: FollowUpResult; include: boolean } | null>(null);
  const [liveNotes, setLiveNotes] = useState<ReconcileNote[]>([]);
  const [reviewNotes, setReviewNotes] = useState<ReconcileNote[]>([]);
  const [noteDrafts, setNoteDrafts] = useState<{ report: ReconcileReport; entries: Map<number, ReviewNoteDraft> } | null>(null);
  const [selected, setSelected] = useState<ReconcileItem | null>(null);
  const [lastEvidencePosition, setLastEvidencePosition] = useState(0);
  const [filter, setFilter] = useState<ResultFilter>("issues");
  const [sortField, setSortField] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<"read" | "compute" | "export" | "open-review" | "save-review" | null>(null);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const reviewInput = useRef<HTMLInputElement>(null);
  const fileSide = useRef<"left" | "right">("right");
  const active = useRef<AbortController | null>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const evidenceHeading = useRef<HTMLHeadingElement>(null);
  const evidenceTrigger = useRef<HTMLButtonElement>(null);
  const resultFilter = useRef<HTMLSelectElement>(null);
  const reviewDownload = useRef<HTMLDetailsElement>(null);
  const left = review?.left ?? demo?.left ?? baselineFile ?? dataset;
  const right = review?.right ?? demo?.right ?? reference;
  const plan = review?.plan ?? editablePlan;
  const summing = plan.mode === "sum";
  const report = review?.report ?? liveReport;
  const activeComparison = compared?.base === report ? compared : null;
  const sampleIssue = review?.sample ? review.report.items.find(item => item.key?.length === 1 && item.key[0] === "002") : undefined;
  const notes = review ? reviewNotes : liveNotes;
  const revisionPanel = useRef<HTMLDetailsElement>(null);
  const notesByIndex = useMemo(() => new Map(notes.map(note => [note.index, note])), [notes]);
  const selectedIndex = report && selected ? report.items.indexOf(selected) : -1;
  const drafts = noteDrafts?.report === report ? noteDrafts.entries : undefined;
  const sampleNote = sampleIssue && review && notesByIndex.get(review.report.items.indexOf(sampleIssue));
  const revisionFor = useMemo(() => indexRevisions(activeComparison?.result), [activeComparison?.result]);
  const selectedRevision = revisionFor(selected);
  const sampleRevision = revisionFor(sampleIssue);
  const sampleAmount = sampleRevision && activeComparison && right
    ? followUpFieldValues(sampleRevision, left, right, activeComparison.result, plan)[0] : undefined;
  const photo = review ? review.image : demo ? undefined : baselineImage ?? undefined;
  const archive = archiveCheckpoint?.revision === resultRevision ? archiveCheckpoint : null;
  const canUpdateArchive = !!archive && (archive.notes !== notes || archive.revisedTableId !== activeComparison?.result.updated.id || !!photo && !archive.hasPhoto);
  const isSample = !!demo || !!baselineImage?.sample && right?.id === RECEIPT_LEDGER_ID;
  const policyOptions = useMemo(() => findReconcilePolicies(isSample ? demoReconcilePolicies : documents), [isSample, documents]);
  const policyAvailable = (policy: CompareField["policy"]) => !policy || policyOptions.some(({ policy: current }) =>
    current.id === policy.id && current.quoteIndex === policy.quoteIndex && current.quote === policy.quote);
  const stalePolicy = !review && plan.fields.some(field => !policyAvailable(field.policy));
  const startReceiptDemo = useEffectEvent(() => openReview());

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (demo || baselineFile) return;
    active.current?.abort();
    setReport(null); setSelected(null); setLiveNotes([]); setNoteDrafts(null);
    setPlan(previous => previous.manualPairs?.length ? { ...previous, manualPairs: undefined } : previous);
  }, [dataset, baselineFile, demo]);
  useEffect(() => {
    setSuggestions([]);
    if (!right || review) return;
    const controller = new AbortController();
    void backgroundTask<KeySuggestion[]>("reconcile-suggest", { left, right }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setSuggestions(result); }).catch(() => undefined);
    return () => controller.abort();
  }, [left, right, review]);
  useEffect(() => {
    if (review) reviewHeading.current?.focus();
    else if (report) resultsHeading.current?.focus();
  }, [report, review]);
  useEffect(() => { if (selected) evidenceHeading.current?.focus(); }, [selected]);
  useEffect(() => {
    if (!receiptDemo) return;
    const timer = window.setTimeout(() => startReceiptDemo(), 0);
    return () => window.clearTimeout(timer);
  }, [receiptDemo]);

  function resetResultView() { setSelected(null); setNoteDrafts(null); setArchiveCheckpoint(null); setArchiveError(""); setFilter("issues"); setSortField(null); setQuery(""); setPage(1); }
  function resetResult() { setReport(null); setCompared(null); setLiveNotes([]); resetResultView(); setError(""); }
  function editPlan(next: ReconcilePlan) {
    resetResult();
    const changedKeys = next.mode !== editablePlan.mode || next.trimKeys !== editablePlan.trimKeys || JSON.stringify(next.keys) !== JSON.stringify(editablePlan.keys);
    setPlan(changedKeys ? { ...next, manualPairs: undefined } : next);
  }
  function showResults(next: ResultFilter) { setFilter(next); setPage(1); setSelected(null); }
  function switchDemo() {
    resetResult();
    if (demo) {
      setDemo(null);
      const samplePlan = baselineFile && reference?.id === RECEIPT_LEDGER_ID ? makeReceiptReconcileExample(baselineFile).plan : null;
      setPlan(samplePlan ?? emptyPlan());
    }
    else { const example = makeReconcileDemo(); setDemo(example); setPlan(example.plan); }
  }
  async function task<T>(mode: NonNullable<typeof busy>, run: (signal: AbortSignal) => Promise<T>, apply: (value: T) => void, onError = setError) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(mode);
    setError("");
    try {
      const result = await run(controller.signal);
      if (!controller.signal.aborted) apply(result);
    } catch (error) {
      if (!controller.signal.aborted) onError(error instanceof Error ? error.message : "操作失败，请稍后重试。");
    } finally {
      if (active.current === controller) { active.current = null; setBusy(null); }
    }
  }
  function readCopy(id: string) {
    if (active.current) return;
    if (!id) { setReference(null); setCopyId(""); editPlan(emptyPlan()); return; }
    void task("read", async () => {
      const copy = await readLibraryWorkspace(id);
      if (!copy) throw new Error("数据集副本已移除，请重新选择对照表。");
      const data = validateStoredDataset(copy.dataset);
      if (data.id !== id || data.id === left.id) throw new Error("这份副本不能作为独立的对照表。");
      return data;
    }, data => { setReference(data); setCopyId(id); editPlan(emptyPlan()); });
  }
  function chooseFile(side: "left" | "right") {
    fileSide.current = side;
    input.current?.click();
  }
  function acceptSource(data: Dataset, side: "left" | "right") {
    if (side === "left") {
      setBaselineFile(data);
      setBaselineImage(null);
      if (reference?.id === RECEIPT_LEDGER_ID) { setReference(null); setCopyId(""); }
    }
    else { setReference(data); setCopyId(""); }
    editPlan(emptyPlan());
  }
  function readFile(file: File, side: "left" | "right") {
    if (/\.xlsx$/iu.test(file.name)) {
      setWorkbook({ file, sourceLabel: side === "left" ? "基准表" : "对照表", accept: data => acceptSource(data, side) });
      return;
    }
    void task("read", async signal => {
      validateImportFileSize(file.size);
      if (!/\.(csv|tsv)$/i.test(file.name)) throw new Error("请选择 XLSX、CSV 或 TSV 文件。");
      let text = await file.text();
      if (text.includes("\uFFFD")) text = new TextDecoder("gb18030").decode(await file.arrayBuffer());
      const { dataset: data } = await backgroundTask<{ dataset: Dataset }>("csv", { text, name: file.name, preserveWhitespace: true }, signal);
      return { ...data, id: `reconcile-${crypto.randomUUID()}` };
    }, data => acceptSource(data, side));
  }
  function run() {
    if (!right || active.current || stalePolicy) return;
    void task("compute", signal => backgroundTask<ReconcileReport>("reconcile", { left, right, plan }, signal), value => {
      setLiveNotes(previous => liveReport ? carryReconcileNotes(previous, liveReport, value) : []);
      resetResultView();
      setReport(value);
      setCompared(null);
      setResultRevision(version => version + 1);
    });
  }

  function changePair(pair: ManualReconcilePair, confirm: boolean) {
    if (!right || active.current || stalePolicy || review || summing) return;
    const matches = (existing: ManualReconcilePair) => existing.leftRow === pair.leftRow && existing.rightRow === pair.rightRow;
    const pairs = editablePlan.manualPairs ?? [];
    const manualPairs = confirm ? [...pairs, pair] : pairs.filter(existing => !matches(existing));
    const next = { ...editablePlan, manualPairs: manualPairs.length ? manualPairs : undefined };
    void task("compute", signal => backgroundTask<ReconcileReport>("reconcile", { left, right, plan: next }, signal), value => {
      setLiveNotes(previous => liveReport ? carryReconcileNotes(previous, liveReport, value) : []);
      setPlan(next); setReport(value); setFilter("all"); setPage(1); setNoteDrafts(null); setArchiveCheckpoint(null); setArchiveError("");
      setCompared(null);
      setResultRevision(version => version + 1);
      setSelected(value.items.find(item => item.leftRows.includes(pair.leftRow) && item.rightRows.includes(pair.rightRow)) ?? null);
    });
  }

  function loadReview(fileName: string, read: (signal: AbortSignal) => Promise<{ file: Blob; entry?: ReconcileArchive }>, sample = false) {
    void task("open-review", async signal => {
      try {
        const { file, entry } = await read(signal);
        return { entry, value: await backgroundTask<ReconcileReview>("reconcile-review-open", file, signal) };
      } catch (error) {
        throw new Error(`无法打开「${fileName}」。${error instanceof Error ? error.message : "请重新选择复核包。"}`);
      }
    }, ({ entry, value }) => {
      resetResultView();
      setSavedArchive(null);
      setReviewNotes(value.notes);
      setCompared(value.followUp ? { base: value.report, result: value.followUp, include: true } : null);
      setReview({ ...value, fileName: entry?.name ?? fileName, sample });
      if (entry) setArchiveCheckpoint({ entry, notes: value.notes, hasPhoto: !!value.image, revisedTableId: value.followUp?.updated.id, revision: resultRevision + 1 });
      setResultRevision(version => version + 1);
    });
  }

  function openReview(file?: File) {
    if (file) { loadReview(file.name, async () => ({ file })); return; }
    loadReview("校园票据复核 · 合成样例", async signal => {
      const response = await fetch("/receipt-review-example.json", { signal });
      if (!response.ok) throw new Error("暂时无法载入内置样例，请稍后重试。");
      return { file: await response.blob() };
    }, true);
  }

  function openArchive(entry: ReconcileArchive) {
    loadReview(entry.name, signal => openReconcileArchive(entry.id, signal));
  }

  function saveReview(withPhoto: boolean, target?: string | ReconcileArchive) {
    if (!right || !report || active.current) return;
    const update = typeof target === "object";
    const followUp = activeComparison?.include || update ? activeComparison?.result : undefined;
    const image = withPhoto || update ? photo : undefined;
    setArchiveError("");
    if (target) setSavedArchive(null);
    void task("save-review", async signal => {
      const blob = await backgroundTask<Blob>("reconcile-review-create", {
        left, right, plan, report, notes, followUp, image,
      }, signal);
      if (!target) return blob;
      const summary = { hasRevision: !!followUp, noteCount: notes.length };
      return update ? updateReconcileArchive(blob, summary, target, signal) : saveReconcileArchive(blob, { ...summary, name: target }, signal);
    }, value => {
      if (value instanceof Blob) toFile(`DataPilot_对账复核包${followUp ? "_含新版" : ""}.datapilot-reconcile.json`, value, "application/json");
      else {
        setSavedArchive({ revision: resultRevision, name: value.name, updated: update });
        setArchiveCheckpoint({ revision: resultRevision, entry: value, notes, hasPhoto: !!image, revisedTableId: followUp?.updated.id });
        setArchiveRevision(previous => previous + 1);
      }
    }, setArchiveError);
  }

  function includeRevision(include: boolean) {
    setCompared(current => current && current.base === report ? { ...current, include } : current);
  }

  const filtered = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    const matches = (report?.items ?? []).flatMap((item, index) => {
      const note = notesByIndex.get(index);
      const matchesFilter = filter === "all" || filter === item.status ||
        (filter === "issues" && item.status !== "same") || (filter === "paired" && item.leftRows.length > 0 && item.rightRows.length > 0 && item.fields.length > 0) ||
        (filter === "unrecorded" && item.status !== "same" && !note) || filter === note?.status;
      return matchesFilter && (!search || formatKey(item).toLocaleLowerCase().includes(search)) ? [{ item, index }] : [];
    });
    return sortField === null ? matches : orderByReconcileDifference(matches, ({ item }) => item.fields[sortField]?.delta);
  }, [report, notesByIndex, filter, query, sortField]);
  const selectedPosition = selected ? filtered.findIndex(entry => entry.index === selectedIndex) : -1;
  const previousPosition = (selectedPosition >= 0 ? selectedPosition : lastEvidencePosition) - 1;
  const nextPosition = selectedPosition >= 0 ? selectedPosition + 1 : lastEvidencePosition;
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = selectedPosition >= 0 ? Math.floor(selectedPosition / PAGE_SIZE) + 1 : Math.min(page, pages);
  const shown = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const waitingNotes = notes.filter(note => note.status === "waiting").length;
  const checkedNotes = notes.length - waitingNotes;
  const unrecorded = report ? report.items.length - report.counts.same - notes.length : 0;
  const invalidSumFields = summing && plan.fields.some(field => field.kind !== "number" || !!field.policy);
  const canRun = !!right && !invalidSumFields && [...plan.keys, ...plan.fields].every(pair => pair.left && pair.right);
  const matchLabel = summing ? "已匹配编号" : "一对一配对";

  function exportResults(indexes?: readonly number[]) {
    if (!right || !report) return;
    void task("export", signal => backgroundTask<string>("reconcile-export", { left, right, plan, report, notes, indexes }, signal),
      csv => toFile(indexes ? "数据对账_筛选结果.csv" : "数据对账_全部结果.csv", csv, "text/csv;charset=utf-8"));
  }

  function exportExcel() {
    if (!right || !report) return;
    void task("export", async signal => {
      const { datasetExcelRows, excelRows, workbookBlob } = await import("@/lib/excel-export");
      if (signal.aborted) throw new Error("已取消导出");
      const detail = reconciliationTable(report, left, right, plan, notes);
      return workbookBlob([
        { sheet: "核验汇总", data: excelRows(["项目", "结果"], [
          ["基准表", left.name], ["对照表", right.name],
          ["匹配方式", summing ? "按编号汇总" : "逐笔核对"],
          ...Object.entries(reconciliationLabels).map(([key, label]): [string, number] => [label, report.counts[key as ReconcileStatus]]),
          ["人工已复核", checkedNotes], ["待补材料", waitingNotes], ["未记录", unrecorded],
        ]) },
        { sheet: "差异与通过明细", data: datasetExcelRows(detail) },
        { sheet: "基准原表", data: datasetExcelRows(left) },
        { sheet: "对照原表", data: datasetExcelRows(right) },
      ]);
    }, file => toFile("DataPilot_对账核验.xlsx", file, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"));
  }

  function showSampleEvidence(trigger: HTMLButtonElement) {
    if (!sampleIssue) return;
    setFilter("issues"); setQuery("002"); setPage(1);
    evidenceTrigger.current = trigger;
    setLastEvidencePosition(0);
    setSelected(sampleIssue);
    if (selected === sampleIssue) evidenceHeading.current?.focus();
  }

  function selectEvidence(position: number, trigger: HTMLButtonElement | null = null) {
    const target = filtered[position];
    if (!target) return;
    evidenceTrigger.current = trigger;
    setLastEvidencePosition(position);
    setPage(Math.floor(position / PAGE_SIZE) + 1);
    setSelected(target.item);
  }

  function closeEvidence() {
    setPage(currentPage);
    setSelected(null);
    const trigger = evidenceTrigger.current;
    const target = trigger?.isConnected ? trigger : document.getElementById(`reconcile-evidence-trigger-${selectedIndex}`) ?? resultFilter.current;
    target?.focus();
  }

  function editNoteDraft(draft: ReviewNoteDraft | null) {
    if (!report || selectedIndex < 0) return;
    setNoteDrafts(current => {
      const entries = new Map(current?.report === report ? current.entries : []);
      if (draft) entries.set(selectedIndex, draft);
      else entries.delete(selectedIndex);
      return entries.size ? { report, entries } : null;
    });
  }

  function recordNote(entry: Omit<ReconcileNote, "index"> | null, advance = false) {
    if (!selected || selected.status === "same" || selectedIndex < 0 || active.current) return;
    if (selectedPosition >= 0) setLastEvidencePosition(selectedPosition);
    const update = review ? setReviewNotes : setLiveNotes;
    update(current => {
      const remaining = current.filter(note => note.index !== selectedIndex);
      return entry ? [...remaining, { ...entry, index: selectedIndex }] : remaining;
    });
    editNoteDraft(null);
    if (advance) selectEvidence(nextPosition);
  }

  function openReviewExport() {
    const details = reviewDownload.current;
    if (!details) return;
    details.open = true;
    details.querySelector("summary")?.focus();
  }

  function downloadRules() {
    try {
      toFile("数问_对账规则模板.json", exportReconcileRuleTemplate(plan), "application/json");
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "规则模板导出失败。");
    }
  }

  function restoreCurrentBaseline() {
    if (reference?.id === dataset.id || reference?.id === RECEIPT_LEDGER_ID) { setReference(null); setCopyId(""); }
    setBaselineFile(null);
    setBaselineImage(null);
    editPlan(emptyPlan());
  }

  function acceptPhoto(data: Dataset, image: ConfirmedImage) {
    setBaselineFile(data);
    setBaselineImage(image);
    if (image.sample) {
      const { ledger, plan: samplePlan } = makeReceiptReconcileExample(data);
      setReference(ledger);
      setCopyId("");
      editPlan(samplePlan ?? emptyPlan());
    } else {
      if (reference?.id === RECEIPT_LEDGER_ID) { setReference(null); setCopyId(""); }
      editPlan(emptyPlan());
    }
  }

  if (receiptDemo && !review) return <div className="reconciliation">
    <section className="reconcile-panel" aria-labelledby="receipt-demo-title">
      <div className="reconcile-heading">
        <div><h2 id="receipt-demo-title">校园票据复核</h2><p>合成票据、登记表和制度条款</p></div>
        <a className="button subtle" href="#/overview">返回首页</a>
      </div>
      {error ? <><p className="diagnostic-warning" role="alert">{error}</p><button type="button" className="button primary" onClick={() => openReview()}>重新载入样例</button></> :
        <p className="reconcile-status" role="status">正在校验和复算样例…</p>}
    </section>
  </div>;

  return <div className="reconciliation">
    {workbook && <Suspense fallback={<div className="reconcile-status" role="status">正在打开工作表预览…</div>}>
      <LazyImportWizard file={workbook.file} purpose="reconcile" sourceLabel={workbook.sourceLabel}
        onImport={data => { workbook.accept(data); setWorkbook(null); }} onClose={() => setWorkbook(null)} />
    </Suspense>}
    <section className="reconcile-panel" aria-labelledby="reconcile-sources-title">
      <div className="reconcile-heading"><div><h2 id="reconcile-sources-title" ref={reviewHeading} tabIndex={-1}>{review ? "对账复核" : "选择两份数据"}</h2>
        <p>{review ? review.fileName : "按编号匹配记录，再核对金额、状态或其他字段。"}</p></div>
        <div className="reconcile-actions">
          {!review && <button className="button subtle" disabled={!!busy} onClick={() => openReview()}>试用票据复核</button>}
          {!receiptDemo && <button className="button subtle" disabled={!!busy} onClick={() => reviewInput.current?.click()}><ArchiveRestore size={16} />打开复核包</button>}
          {receiptDemo ? <a className="button subtle" href="#/overview">返回首页</a> : review ? <button className="button subtle" disabled={!!busy} onClick={() => { resetResultView(); setError(""); setReview(null); setReviewNotes([]); setCompared(null); setSavedArchive(null); }}>退出复核</button> :
            <button className="button subtle" disabled={!!busy} onClick={switchDemo}>{demo ? "返回自己的数据" : "试用合成对账样例"}</button>}
        </div>
      </div>
      {!receiptDemo && <><input ref={reviewInput} type="file" hidden aria-label="选择对账复核包" accept=".json" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = ""; if (file) openReview(file);
      }} />
      <ReconcileArchives refresh={archiveRevision} busy={!!busy} onOpen={openArchive} /></>}
      {review && <p className="reconcile-review-status" role="status"><CircleCheck size={18} />文件校验通过，已用包内数据和规则复算。{review.followUp && "已恢复新版对照表和复验证据。"}{!review.sample && `保存于 ${new Date(archive?.entry.savedAt ?? review.createdAt).toLocaleString("zh-CN")}。`}</p>}
      {sampleIssue && <section className="dp-case" aria-label="票据 002 核验进度">
        <div className="reconcile-example">
        <div><h3>核查票据 002 的金额差额</h3>
          <p>{sampleAmount ? `登记金额 ${show(sampleAmount.before)} → ${show(sampleAmount.after)} · 新版差额 ${sampleAmount.afterDelta ?? "待核对"}` :
            "用合成票据和登记表练习。打开原始记录，核对原图与 2026 版制度，再填写复核说明。"}</p></div>
        <button type="button" className="button primary" disabled={!!busy}
          onClick={event => showSampleEvidence(event.currentTarget)}>查看票据 002 <ChevronRight size={16} /></button>
      </div>
        <ol>
          <li><strong>01　原始证据</strong><span>票据 002 · 金额差异</span></li>
          <li><strong>02　人工复核</strong><span>{sampleNote ? reconcileNoteLabels[sampleNote.status] : "待填写复核说明"}</span></li>
          <li><strong>03　新版复验</strong><button type="button" className="text-button" onClick={() => {
            const panel = revisionPanel.current;
            if (!panel) return;
            panel.open = true;
            panel.querySelector("summary")?.focus({ preventScroll: true });
            panel.scrollIntoView({block: "center"});
          }}>{sampleRevision ? followUpLabels[sampleRevision.status] + " · 查看结果" : activeComparison ? "查看新版核验结果" : "打开修正表复验"} <ChevronRight size={15}/></button></li>
        </ol>
      </section>}
      <div className="reconcile-sources">
        <div><span>基准表{!review && !demo && !baselineFile && " · 当前数据集"}</span><strong>{left.name}</strong><small>{left.rows.length.toLocaleString()} 条记录 · {left.columns.length} 个字段</small>
          {!review && !demo && <div className="reconcile-actions"><button className="button subtle" disabled={!!busy} onClick={() => chooseFile("left")}>选择基准表</button>
            <button className="button subtle" disabled={!!busy} onClick={() => onReadPhoto(acceptPhoto)}><ScanLine size={16} />从图片读取基准表</button>
            {baselineFile && <button className="text-button" disabled={!!busy} onClick={restoreCurrentBaseline}>使用当前数据集</button>}</div>}
          {photo && <small>已校对截图。差异证据可回查图片。</small>}
        </div>
        <div><span>对照表</span>{right ? <><strong>{right.name}</strong><small>{right.rows.length.toLocaleString()} 条记录 · {right.columns.length} 个字段</small></> : <strong>尚未选择</strong>}
          {!review && !demo && <div className="reconcile-source-picker"><label>从本机数据集库选择<select value={copyId} disabled={!!busy} onChange={event => readCopy(event.target.value)}>
            <option value="">选择已保存的数据集</option>{library.filter(item => item.id !== left.id).map(item => <option key={item.id} value={item.id}>{item.name} · {item.rows} 条</option>)}
          </select></label><button className="button subtle" disabled={!!busy} onClick={() => chooseFile("right")}>选择对照表</button></div>}
        </div>
      </div>
      {!review && !demo && right?.id === RECEIPT_LEDGER_ID && <p className="reconcile-hint">已载入合成票据与报账登记表。确认票据编号、登记编号与金额口径后开始对账。</p>}
      {!review && !demo && <input ref={input} type="file" hidden aria-label="选择对账文件" accept=".csv,.tsv,.xlsx" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = ""; if (file) readFile(file, fileSide.current);
      }} />}
      {review ? <details className="reconcile-review-tools">
        <summary>查看复算口径</summary>
        {summing && <p>对账方式 · 按编号汇总核对</p>}
        <p>匹配键 {plan.keys.map(pair => `${pair.left} ↔ ${pair.right}`).join("、")} · {plan.trimKeys ? "忽略前后空格" : "保留原样"}</p>
        <ul>
          {plan.fields.map((field, index) => {
            const limit = field.policy ? readMonetaryTolerance(field.policy.quote) : null;
            return <li key={index}><strong>{field.left} ↔ {field.right}</strong> · {limit ? `绝对差额 ${limit.inclusive ? "≤" : "<"} ${limit.value} ${limit.unit}` :
              field.kind === "number" ? `数值容差 ${field.tolerance}` : "文本逐字比较"}{field.policy && <ReconcilePolicyCitation policy={field.policy} />}</li>;
          })}
        </ul>
        <p>文件 SHA-256 <code>{review.checksum}</code></p>
        <button type="button" className="button subtle" disabled={!!busy} onClick={downloadRules}><ArrowDownToLine size={16} />下载规则模板</button>
      </details> : <p className="reconcile-hint">支持 XLSX、CSV 和 TSV，每张表最多 20,000 条，单个文件 ≤ {FILE_SIZE_LABEL}。Excel 可选择工作表和表头行。</p>}
    </section>

    {right && !review && <section className="reconcile-panel" aria-labelledby="reconcile-plan-title">
      <div className="reconcile-heading"><div><h2 id="reconcile-plan-title">确认匹配规则</h2><p>先确认哪些字段标识同一条业务，再选择要比较的字段。</p></div></div>
      <ReconcileRuleTemplate key={`${left.id}:${right.id}`} left={left} right={right} policies={policyOptions.map(option => option.policy)}
        busy={!!busy} canExport={canRun && !stalePolicy} hasResult={!!liveReport} onDownload={downloadRules} onApply={editPlan} />
      <label className="reconcile-mode">对账方式<select aria-label="对账方式" disabled={!!busy} value={summing ? "sum" : "rows"}
        onChange={event => {
          const sum = event.currentTarget.value === "sum";
          editPlan({ ...plan, mode: sum ? "sum" : undefined,
            fields: plan.fields.map(field => sum && !field.left && !field.right ? { ...field, kind: "number" } : field) });
        }}>
        <option value="rows">逐笔核对</option><option value="sum">按编号汇总核对</option>
      </select></label>
      {summing && <p className="reconcile-hint">同一编号的数值分别求和，再核对两侧合计。任何一笔为空或无法解析时，相应合计须人工核对。</p>}
      {!!plan.manualPairs?.length && <p className="reconcile-hint">当前有 {plan.manualPairs.length} 对手工配对。更改匹配键时需重新确认这些对应关系。</p>}
      {!!suggestions.length && <div className="reconcile-suggestions">
        <strong>建议匹配字段</strong>{suggestions.map(suggestion => <button key={JSON.stringify([suggestion.left, suggestion.right])} className="button subtle" disabled={!!busy} onClick={() => editPlan({ ...plan, keys: [{ left: suggestion.left, right: suggestion.right }], trimKeys: false })}>
          <span>{suggestion.left} ↔ {suggestion.right}</span><small>{[
            suggestion.document ? "单据编号" : "",
            suggestion.grouped ? `${suggestion.grouped.toLocaleString()} 组含多条明细` : "",
            suggestion.paired ? `${suggestion.paired.toLocaleString()} 组一对一` : "",
          ].filter(Boolean).join(" · ")}</small>
        </button>)}<p>数量基于两表共有的编号。{summing ? "同一编号的明细在结果中保留原始行号。" : "含多条明细的分组在结果中逐条核对。"}</p>
      </div>}
      <fieldset className="reconcile-rules" disabled={!!busy}><legend>匹配键</legend>
        {plan.keys.map((pair, index) => <div className="reconcile-rule-row" key={index}>
          <Columns label={`基准键 ${index + 1}`} dataset={left} value={pair.left} onChange={value => editPlan({ ...plan, keys: plan.keys.map((p, i) => i === index ? { ...p, left: value } : p) })} />
          <Columns label={`对照键 ${index + 1}`} dataset={right} value={pair.right} onChange={value => editPlan({ ...plan, keys: plan.keys.map((p, i) => i === index ? { ...p, right: value } : p) })} />
          {plan.keys.length > 1 && <button className="icon-button" aria-label={`移除匹配键 ${index + 1}`} onClick={() => editPlan({ ...plan, keys: plan.keys.filter((_, i) => i !== index) })}><Trash2 size={16} /></button>}
        </div>)}
        <div className="reconcile-actions">{plan.keys.length < 2 && <button className="text-button" onClick={() => editPlan({ ...plan, keys: [...plan.keys, emptyPair()] })}><Plus size={14} />添加第二个键</button>}
          <label className="reconcile-check"><input type="checkbox" checked={plan.trimKeys} onChange={event => editPlan({ ...plan, trimKeys: event.target.checked })} />忽略键的前后空格</label>
        </div>
      </fieldset>
      <fieldset className="reconcile-rules" disabled={!!busy}><legend>待核对字段</legend>
        {plan.fields.map((field, index) => {
          const update = (patch: Partial<CompareField>) => editPlan({ ...plan, fields: plan.fields.map((entry, i) => i === index ? { ...entry, ...patch } : entry) });
          const citedTolerance = field.policy ? readMonetaryTolerance(field.policy.quote) : null;
          return <div className="reconcile-rule-row reconcile-field-row" key={index}>
            <Columns label={`基准字段 ${index + 1}`} dataset={left} value={field.left} onChange={value => update({ left: value, policy: undefined })} />
            <Columns label={`对照字段 ${index + 1}`} dataset={right} value={field.right} onChange={value => update({ right: value, policy: undefined })} />
            <label>比较方式<select aria-label={`字段 ${index + 1} 的比较方式`} value={field.kind} onChange={event => update({ kind: event.target.value === "number" ? "number" : "text", policy: undefined })}>
              <option value="text" disabled={summing}>文本</option><option value="number">数值</option>
            </select></label>
            {field.kind === "number" && <label>绝对容差{citedTolerance ? <output className="reconcile-policy-value">{citedTolerance.inclusive ? "≤" : "<"} {citedTolerance.value} {citedTolerance.unit}</output> :
              <input aria-label={`字段 ${index + 1} 的数值容差`} inputMode="decimal" maxLength={30} value={field.tolerance} onChange={event => update({ tolerance: event.target.value })} />}</label>}
            {plan.fields.length > 1 && <button className="icon-button" aria-label={`移除待核对字段 ${index + 1}`} onClick={() => editPlan({ ...plan, fields: plan.fields.filter((_, i) => i !== index) })}><Trash2 size={16} /></button>}
            {!summing && field.kind === "number" && field.left && field.right && <ReconcilePolicyPicker
              key={JSON.stringify([left.id, right.id, field.left, field.right])} fieldNumber={index + 1}
              options={policyOptions} policy={field.policy} available={policyAvailable(field.policy)}
              onApply={policy => update({ policy })} />}
            {summing && field.policy && <button type="button" className="text-button reconcile-result-policy" onClick={() => update({ policy: undefined, tolerance: "0" })}>改用汇总容差</button>}
          </div>;
        })}
        {plan.fields.length < MAX_COMPARE_FIELDS && <button className="text-button" onClick={() => editPlan({ ...plan, fields: [...plan.fields, { ...emptyField(), kind: summing ? "number" : "text" }] })}><Plus size={14} />添加待核对字段</button>}
      </fieldset>
      {invalidSumFields && <p className="diagnostic-warning" role="status">汇总核对请将比较字段设为数值，并填写适用于合计的手工容差。</p>}
      {stalePolicy && !summing && <p className="diagnostic-warning" role="status">制度引用已失效，请更新后再对账。</p>}
      <div className="reconcile-ending"><p>{summing ? "汇总前请确认两侧单位一致。" : "匹配键保留前导零。重复编号可在结果中手工配对。数值字段须使用相同单位。"}</p><button className="button primary" disabled={!!busy || !canRun || stalePolicy} onClick={run}>开始对账</button></div>
    </section>}
    {busy && <div className="reconcile-status" role="status"><LoaderCircle size={18} className="spin" />{{
      read: "正在读取本机表格…", export: "正在生成对账文件…", compute: "正在匹配记录并比较字段…",
      "open-review": "正在检验文件并复算…", "save-review": "正在保存证据并生成复核包…",
    }[busy]}
      <button className="text-button" onClick={() => active.current?.abort()}>取消</button></div>}
    {error && <p className="diagnostic-warning" role="alert">{error}</p>}

    {report && right && !stalePolicy && <section className="reconcile-panel" aria-labelledby="reconcile-results-title">
        <div className="reconcile-heading"><div><h2 ref={resultsHeading} tabIndex={-1} id="reconcile-results-title">对账结果</h2><p>{summing ? "按编号比较两表合计。缺少编号的原始记录单独列出。" : "结果按匹配键汇总。没有完整匹配键的记录单独列出。"}</p></div>
        <div className="reconcile-actions">
          <button type="button" className="button subtle" disabled={!!busy} onClick={() => void task("export", signal => backgroundTask<Blob>("reconcile-report-html", {
            left, right, plan, report, notes, followUp: activeComparison?.result,
          }, signal), file => toFile("数问_对账核验报告.html", file, "text/html;charset=utf-8"))}><ArrowDownToLine size={16} />下载核验报告</button>
          <button className="button subtle" disabled={!!busy} onClick={() => toFile("数据对账摘要.md", reconciliationMarkdown(report, left, right, plan, notes), "text/markdown;charset=utf-8")}><ArrowDownToLine size={16} />下载摘要</button>
          <button className="button subtle" disabled={!!busy} onClick={() => exportResults()}><ArrowDownToLine size={16} />导出全部 CSV</button><button className="button subtle" disabled={!!busy} onClick={exportExcel}><ArrowDownToLine size={16} />导出 Excel</button></div>
      </div>
      <ReviewDownload key={review?.checksum ?? left.id} hasPhoto={!!photo} preservePhoto={!!review?.image}
        revisionName={activeComparison?.result.updated.name} includeRevision={!!activeComparison?.include} onIncludeRevision={includeRevision}
        busy={!!busy} noteCount={notes.length} draftCount={drafts?.size ?? 0} detailsRef={reviewDownload}
        defaultName={review?.fileName ?? `${left.name} ↔ ${right.name}`}
        archiveName={archive?.entry.name} canUpdateArchive={canUpdateArchive} error={archiveError}
        saved={savedArchive?.revision === resultRevision ? savedArchive : null} onSave={saveReview}
        onUpdateArchive={() => { if (archive) saveReview(true, archive.entry); }} />
      <div className="reconcile-metrics">{([
        { id: "paired", label: matchLabel, count: report.pairedCount },
        { id: "same", label: "通过核对", count: report.counts.same },
        { id: "issues", label: "需人工核对", count: report.items.length - report.counts.same },
      ] as const).map(metric => <button key={metric.id} type="button" aria-pressed={filter === metric.id} onClick={() => showResults(metric.id)}>
        <span>{metric.label}</span><strong>{metric.count.toLocaleString()}</strong>
      </button>)}</div>
      <ReconcileFollowUp panelRef={revisionPanel} key={`${review?.checksum ?? "live"}:${resultRevision}`} left={left} right={right} plan={plan} prior={report}
        preview={sampleAmount && sampleRevision && <div className="reconcile-revision-preview" role="status">
          <strong>票据 002 · {followUpLabels[sampleRevision.status]}</strong>
          <span>登记金额 {show(sampleAmount.before)} → <b>{show(sampleAmount.after)}</b></span>
          {sampleAmount.afterDelta !== null && <span>差额 {sampleAmount.beforeDelta} → <b>{sampleAmount.afterDelta}</b></span>}
          <button type="button" className="text-button" onClick={event => showSampleEvidence(event.currentTarget)}>查看前后对比 <ChevronRight size={16} /></button>
        </div>}
        photo={photo} sample={!!review?.sample} disabled={!!busy} result={activeComparison?.result ?? null} restored={!!review?.followUp}
        onWorkbook={(file, accept) => setWorkbook({ file, sourceLabel: "新版对照表", accept })}
        onCompared={result => setCompared(current => ({ base: report, result, include: current?.base === report && current.include }))}
        onHandoff={() => { includeRevision(true); openReviewExport(); }}
        onExport={(csv, scoped) => toFile(scoped ? "数据对账_筛选复验结果.csv" : "数据对账_复验结果.csv", csv, "text/csv;charset=utf-8")} />
      <section className="reconcile-review-work" aria-label="人工复核进度">
        <div><strong>人工复核进度</strong><span>{checkedNotes.toLocaleString()} / {(report.items.length - report.counts.same).toLocaleString()} 项已复核</span></div>
        <progress max={Math.max(1, report.items.length - report.counts.same)} value={report.items.length === report.counts.same ? 1 : checkedNotes} aria-label="人工已复核比例" />
        <div className="reconcile-review-actions">
          <button type="button" className="button subtle" disabled={!!busy || !unrecorded} onClick={() => showResults("unrecorded")}>未记录 {unrecorded.toLocaleString()}</button>
          <button type="button" className="button subtle" disabled={!!busy || !waitingNotes} onClick={() => showResults("waiting")}>待补材料 {waitingNotes.toLocaleString()}</button>
          <button type="button" className="button subtle" disabled={!!busy || !checkedNotes} onClick={() => showResults("checked")}>已复核 {checkedNotes.toLocaleString()}</button>
        </div>
      </section>
      {activeComparison && <p className="reconcile-hint reconcile-order-hint">筛选、排序和本表 CSV 沿用初版记录。已匹配的新版结果会同步显示在详情中。</p>}
      <div className="reconcile-filter"><label>查看结果<select ref={resultFilter} value={filter} onChange={event => showResults(event.target.value as ResultFilter)}>
        <option value="issues">需人工核对</option><option value="all">全部结果</option><option value="paired">{matchLabel}</option>
        {(unrecorded > 0 || filter === "unrecorded") && <option value="unrecorded">未记录复核（{unrecorded}）</option>}
        {(waitingNotes > 0 || filter === "waiting") && <option value="waiting">待补材料（{waitingNotes}）</option>}
        {(checkedNotes > 0 || filter === "checked") && <option value="checked">已复核（{checkedNotes}）</option>}
        {Object.entries(reconciliationLabels).filter(([key]) => !summing || key !== "duplicate").map(([key, value]) => <option key={key} value={key}>{value}（{report.counts[key as ReconcileStatus]}）</option>)}
      </select></label><label><span>查找匹配键</span><span className="reconcile-search"><Search size={16} /><input value={query} onChange={event => { setQuery(event.target.value); setPage(1); setSelected(null); }} placeholder="如 002" /></span></label>
        <ReconcileOrderControl label="初版排序" fields={plan.fields} value={sortField} onChange={field => { setSortField(field); setPage(1); setSelected(null); }} />
      </div>
      {sortField !== null && <p className="reconcile-hint reconcile-order-hint">按所选字段的差额幅度排序，无法计算差额的记录置于末尾。</p>}
      {!shown.length ? <p className="reconcile-hint" role="status">当前筛选下没有记录。</p> : <div className="reconcile-table-wrap" role="region" tabIndex={0} aria-label="对账结果表"><table>
        <thead><tr><th scope="col">匹配键</th><th scope="col">结果</th><th scope="col">基准记录</th><th scope="col">{activeComparison ? "初版对照记录" : "对照记录"}</th>{sortField !== null && <th scope="col">{activeComparison ? "初版差额" : "所选差额"}</th>}<th scope="col">证据</th></tr></thead>
        <tbody>{shown.map(({ item, index }, position) => {
          const revision = revisionFor(item);
          return <tr key={JSON.stringify([item.leftRows[0], item.rightRows[0]])}>
          <td>{formatKey(item)}</td><td>{revision ? <>
            <span className={`reconcile-badge ${revision.status === "resolved" ? "okay" : "review"}`}>{followUpLabels[revision.status]}</span>
            <span className="reconcile-initial-label">初版 · {itemLabel(item)}</span>
          </> : <span className={`reconcile-badge ${item.status === "same" ? "okay" : "review"}`}>{itemLabel(item)}</span>}
            {item.pairing === "manual" && <span className="reconcile-manual-tag">手工配对</span>}
            {notesByIndex.has(index) && <span className="reconcile-manual-tag">{reconcileNoteLabels[notesByIndex.get(index)!.status]}</span>}
            {drafts?.has(index) && <span className="reconcile-manual-tag reconcile-draft-tag">未保存的说明</span>}</td>
          <td>{item.leftRows.length === 1 ? `第 ${item.leftRows[0] + 1} 条` : `${item.leftRows.length} 条`}</td><td>{item.rightRows.length === 1 ? `第 ${item.rightRows[0] + 1} 条` : `${item.rightRows.length} 条`}</td>
          {sortField !== null && <td className="reconcile-delta-col">{item.fields[sortField]?.delta ?? "—"}</td>}
          <td><button className="text-button" id={`reconcile-evidence-trigger-${index}`} aria-label={`查看 ${formatKey(item)} 的对账证据${item.pairing === "manual" ? ` · 手工配对 基准第 ${item.leftRows[0] + 1} 条` : ""}`} aria-expanded={selected === item} onClick={event => selectEvidence((currentPage - 1) * PAGE_SIZE + position, event.currentTarget)}>{revision ? "查看前后对比" : "查看原始记录"}</button></td>
        </tr>;})}</tbody>
      </table></div>}
      <div className="reconcile-pages"><span>共 {filtered.length.toLocaleString()} 项 · 第 {currentPage} / {pages} 页</span><div className="reconcile-actions">
        {pages > 1 && <><button className="button subtle" disabled={currentPage === 1} onClick={() => { setPage(currentPage - 1); setSelected(null); }}>上一页</button><button className="button subtle" disabled={currentPage >= pages} onClick={() => { setPage(currentPage + 1); setSelected(null); }}>下一页</button></>}
        {filtered.length > 0 && (filtered.length !== report.items.length || sortField !== null) && <button type="button" className="button subtle" disabled={!!busy}
          onClick={() => exportResults(filtered.map(entry => entry.index))}><ArrowDownToLine size={16} />导出筛选结果 CSV</button>}
      </div></div>
      {selected && <div className="reconcile-evidence" role="region" aria-labelledby="reconcile-evidence-title" key={JSON.stringify([selected.leftRows[0], selected.rightRows[0], selected.status, selected.pairing])}>
        <div className="reconcile-heading"><div><h3 ref={evidenceHeading} tabIndex={-1} id="reconcile-evidence-title">{formatKey(selected)} · {selectedRevision ? followUpLabels[selectedRevision.status] : "原始记录"}</h3>
          {selectedRevision ? <p>初版{itemLabel(selected)} → 新版{itemLabel(selectedRevision.after[0])}</p> :
            <p>{itemLabel(selected)}{selected.pairing === "manual" ? " · 手工配对" : selected.status === "duplicate" ? "，请核对对应的原始记录。" : ""}</p>}</div>
          <div className="reconcile-actions">{!review && selected.pairing === "manual" && <button className="button subtle" disabled={!!busy}
            onClick={() => changePair({ leftRow: selected.leftRows[0], rightRow: selected.rightRows[0] }, false)}>撤销手工配对</button>}
            <button className="icon-button" aria-label="关闭对账证据" onClick={closeEvidence}><X size={18} /></button>
          </div>
        </div>
        {(filtered[previousPosition] || filtered[nextPosition]) && <nav className="reconcile-evidence-queue" aria-label="连续核对">
          <span>{selectedPosition >= 0 ? `当前第 ${selectedPosition + 1} / ${filtered.length} 项` : "此项已离开当前筛选"}</span>
          <div className="reconcile-actions">
            <button type="button" className="button subtle" disabled={!!busy || !filtered[previousPosition]} onClick={() => selectEvidence(previousPosition)}><ChevronLeft size={16} />上一项</button>
            <button type="button" className="button subtle" disabled={!!busy || !filtered[nextPosition]} onClick={() => selectEvidence(nextPosition)}>下一项<ChevronRight size={16} /></button>
          </div>
        </nav>}
        {selectedRevision && activeComparison ? <>
          <FollowUpFields item={selectedRevision} result={activeComparison.result} left={left} right={right} plan={plan} />
          <EvidenceRecords key={activeComparison.result.updated.id} item={selectedRevision.after[0]} left={left}
            right={activeComparison.result.updated} photo={photo} plan={plan} busy={!!busy} revised />
          <details className="reconcile-follow-up-sources">
            <summary>查看初版对照记录</summary>
            <SourceRecord title="初版对照表" dataset={right} rows={selected.rightRows} />
          </details>
        </> : <>
        {!!selected.fields.length && <ul className="reconcile-differences">{selected.fields.map((field, i) => {
          const policy = plan.fields[i].policy;
          return <li key={i}>
            <strong>{plan.fields[i].left} ↔ {plan.fields[i].right}</strong><span>{field.status === "same" && <CircleCheck size={15} />}{reconciliationFieldLabel(field)}{field.delta !== undefined ? ` · 差额 ${field.delta}` : ""}</span>
            {field.delta !== undefined && <p className="reconcile-pair-values">{describeDelta(field.delta)}</p>}
            {field.totals && <p className="reconcile-pair-values">基准合计 {field.totals.left ?? "—"} · 对照合计 {field.totals.right ?? "—"}
              {!!(field.totals.invalidLeft || field.totals.invalidRight) && ` · 无效记录 ${field.totals.invalidLeft} 条基准 / ${field.totals.invalidRight} 条对照`}</p>}
            {policy && <details className="reconcile-result-policy"><summary>查看判定依据 · {policy.version} 版</summary><ReconcilePolicyCitation policy={policy} /></details>}
          </li>;
        })}</ul>}
        <EvidenceRecords item={selected} left={left} right={right} photo={photo} plan={plan} busy={!!busy}
          onConfirm={review || summing ? undefined : pair => changePair(pair, true)} />
        </>}
        {selected.status !== "same" && selectedIndex >= 0 && <ReviewNoteEditor entry={notesByIndex.get(selectedIndex)} draft={drafts?.get(selectedIndex)} busy={!!busy}
          hasNext={!!filtered[nextPosition]} onDraft={editNoteDraft} onChange={recordNote} onOpenExport={openReviewExport} />}
      </div>}
    </section>}
  </div>;
}
