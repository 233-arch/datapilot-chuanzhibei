import type { PeriodSource } from "@/lib/diagnostics";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  Check,
  CircleHelp,
  LoaderCircle,
  Play,
  Sparkles,
  Square,
} from "lucide-react";
import {
  type Dataset,
  type Profile,
  type FilterClause,
  filterDataset,
} from "@/lib/data-engine";
import {
  type PeriodComparison,
  type Fact,
  periodDefaults,
} from "@/lib/diagnostics";
import {
  type WorkflowPlan,
  type WorkflowState,
  type SavedMetric,
  validateWorkflowPlan,
  workflowScopeKey,
} from "@/lib/workbench";
import {
  type KnowledgeDocument,
  type Snippet,
  createKnowledgeIndex,
  knowledgeSource,
} from "@/lib/knowledge";
import {
  type WorkflowComparison,
  type WorkflowGuide,
  workflowFacts,
  workflowSource,
  comparisonValue,
  periodBreakdown,
  type AlignmentBaseline,
  alignmentNote,
  workflowMarkdown,
  workflowOutcome,
} from "@/lib/workflow-run";
import { validateGuide, checkLabels } from "@/lib/explainer";
import { alignmentWindow, continueWorkflow, localDimensionDraft, localWorkflowPlan, suggestChangeBreakdown, workflowDimensionBindings, workflowDimensionHints, WorkflowIntentError } from "@/lib/workflow-intent";
import { type FieldAlias } from "@/lib/workspace-kit";
import { backgroundTask } from "@/lib/background";
import { useVisitorModel, visitorModelHeaders } from "@/lib/visitor-model";
import { useSemanticSearch } from "./use-semantic-search";
type Run = {
  key: string;
  quality: Profile;
  comparisons: WorkflowComparison[];
  facts: Fact[];
  guide: WorkflowGuide | null;
  guideError: string;
  timing: { profile: number; comparisons: number[]; guide?: number };
};
type PlanningInfo = { mode: "local"; suggested?: boolean } | {
  mode: "model";
  completionFormat?: "tool" | "json" | null;
  latencyMs: number;
  usage: { input: number | null; output: number | null };
  resolved: string[];
};
type GroupReview = {
  draft: WorkflowPlan;
  origin: PlanningInfo;
  groups: { phrase: string; fixedField?: string; modelField?: string; dictionaryField?: string; matches?: string[]; canRemember: boolean }[];
  canSuggest: boolean;
  selections: string[];
  remember: boolean[];
};
export function WorkflowPanel({
  practice = false,
  dataset,
  profile,
  filters,
  state,
  onChange,
  onRememberAliases,
  documents,
  metrics,
  onInspect,
  onExport,
  onOpenDiagnostic,
}: {
  dataset: Dataset;
  profile: Profile;
  filters: FilterClause[];
  state: WorkflowState;
  onChange: (s: WorkflowState) => void;
  practice?: boolean;
  onRememberAliases?: (additions: FieldAlias[]) => void;
  documents: KnowledgeDocument[];
  metrics: SavedMetric[];
  onInspect: (source: PeriodSource, title: string, description: string) => void;
  onExport: (name: string, text: string) => void;
  onOpenDiagnostic?: (plan: WorkflowPlan) => void;
}) {
  const configuredModel = useVisitorModel();
  const visitorModel = !practice && configuredModel;
  const semantic = useSemanticSearch();
  const resetSemantic = semantic.reset;
  const [busy, setBusy] = useState(false),
    [stage, setStage] = useState(-1),
    [error, setError] = useState(""),
    [run, setRun] = useState<Run | null>(null);
  const [planningInfo, setPlanningInfo] = useState<PlanningInfo | null>(null);
  const [groupReview, setGroupReview] = useState<GroupReview | null>(null);
  const [modelPlanFailed, setModelPlanFailed] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [followUpFeedback, setFollowUpFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const [alignmentSource, setAlignmentSource] = useState<{ key: string; baseline: AlignmentBaseline } | null>(null);
  const planHeading = useRef<HTMLHeadingElement>(null);
  const controller = useRef<AbortController | null>(null);
  const groupReviewPanel = useRef<HTMLElement | null>(null);
  const reviewing = groupReview !== null;
  useEffect(() => {
    const panel = groupReviewPanel.current;
    if (!reviewing || !panel) return;
    panel.scrollIntoView({ block: "center" });
    panel.focus({ preventScroll: true });
  }, [reviewing]);
  const dims = profile.fields.filter((f) => f.type === "text"),
    nums = profile.fields.filter((f) => f.type === "number"),
    dates = profile.fields.filter((f) => f.type === "date");
  const contexts = useMemo(
    () =>
      profile.fields
        .filter((f) => f.type === "date")
        .slice(0, 4)
        .map((f) => ({ date: f.name, ...periodDefaults(dataset, f.name) })),
    [dataset, profile],
  );
  const knowledgeIndex = useMemo(() => createKnowledgeIndex(documents), [documents]);
  const snippets = useMemo(() => knowledgeIndex.search(state.question).map(knowledgeSource), [state.question, knowledgeIndex]);
  const missingReferences = state.plan?.knowledgeIds.some(id => !snippets.some(source => source.id === id)) ?? false;
  const basis = JSON.stringify({
    dataset: dataset.id,
    fields: profile.fields.map((f) => [
      f.name,
      f.type,
      f.description,
      f.aliases,
      f.unit,
    ]),
    filters,
    documents,
  });
  useEffect(() => {
    controller.current?.abort();
    setBusy(false);
    setStage(-1);
    setRun(null);
    setAlignmentSource(null);
    setError("");
    setModelPlanFailed(false);
    setGroupReview(null);
    resetSemantic();
    return () => controller.current?.abort();
  }, [basis, visitorModel, resetSemantic]);
  const canPlan = !!dates.length && !!nums.length && !!dims.length;
  const scope = useMemo(
    () => filterDataset(dataset, filters, profile),
    [dataset, filters, profile],
  );
  function reset(keepAlignment = false) {
    if (!keepAlignment) setAlignmentSource(null);
    controller.current?.abort();
    setBusy(false);
    setStage(-1);
    setError("");
    setRun(null);
    setModelPlanFailed(false);
    setGroupReview(null);
    resetSemantic();
  }
  function editPlan(p: WorkflowPlan) {
    reset();
    setFollowUpFeedback(null);
    setPlanningInfo(null);
    const changedGroups = p.groupConfirmations?.some((item, i) => item.field !== p.dimensions[i]) ||
      (p.groupConfirmations && p.groupConfirmations.length !== p.dimensions.length);
    onChange({ ...state, plan: changedGroups ? { ...p, groupConfirmations: undefined } : p });
  }
  function followUp(text: string) {
    if (!state.plan) return;
    try {
      const plan = continueWorkflow(state.plan, text, profile);
      reset();
      if (alignment && outcome?.comparable &&
          plan.current.start === alignment.current.start && plan.current.end === alignment.current.end &&
          plan.previous.start === alignment.previous.start && plan.previous.end === alignment.previous.end) {
        const { before, now, days } = alignment;
        setAlignmentSource({ key: workflowScopeKey(dataset.id, profile, filters, plan),
          baseline: { before, now, days, delta: outcome.total.delta } });
      }
      setPlanningInfo({ mode: "local" });
      setInstruction("");
      setFollowUpFeedback({ text: `已更新分析口径，保留联动筛选。${state.plan.knowledgeIds.length ? "请按新口径重新核对业务引用。" : ""}确认后再计算。` });
      onChange({
        question: state.question,
        plan,
        history: [...(state.history ?? []), { question: state.question, plan: state.plan }].slice(-5),
      });
      planHeading.current?.focus();
    } catch (error) {
      setFollowUpFeedback({ text: (error as Error).message, error: true });
    }
  }
  function restorePreviousPlan() {
    const entry = state.history?.at(-1);
    if (!entry) return;
    reset();
    setPlanningInfo(null);
    setInstruction("");
    setFollowUpFeedback({ text: "已恢复上一步口径，可重新计算。" });
    onChange({ ...entry, history: state.history?.slice(0, -1) });
    planHeading.current?.focus();
  }
  function reviewGroups(draft: WorkflowPlan, origin: PlanningInfo) {
    const bindings = workflowDimensionBindings(state.question, dims);
    if (origin.mode === "model" && bindings.length !== draft.dimensions.length) return false;
    if (bindings.length > 3) throw new Error("请选择最多三个分解维度。");
    const proposedGroups = bindings.length ? bindings : [{ phrase: "分解维度", fields: [], byTerm: false }];
    const hints = workflowDimensionHints(proposedGroups.map(group => group.phrase), dims);
    const groups = proposedGroups.map(({ phrase, fields }, i) => {
      const hint = hints.find(item => item.phrase === phrase);
      return {
        phrase,
        fixedField: fields.length === 1 ? fields[0] : undefined,
        modelField: origin.mode === "model" && fields.length !== 1 ? draft.dimensions[i] : undefined,
        dictionaryField: hint?.field,
        matches: hint?.matched,
        canRemember: bindings.length > 0 && phrase.length > 0 && phrase.length <= 40 && fields.length !== 1,
      };
    });
    const selections = groups.map(({ fixedField, modelField, dictionaryField }) => {
      if (fixedField) return fixedField;
      return modelField && dictionaryField === modelField ? modelField : "";
    });
    if (origin.mode === "model" && selections.every(value => value) && selections.every((value, i) => value === draft.dimensions[i])) return false;
    setGroupReview({ draft, origin, groups, canSuggest: bindings.length > 0 && dims.length > 1, selections, remember: groups.map(() => false) });
    onChange({ ...state, plan: null });
    return true;
  }
  function selectGroup(index: number, field: string) {
    setGroupReview(current => current && {
      ...current,
      selections: current.selections.map((value, i) => i === index ? field : value),
      remember: current.remember.map((value, i) => i === index ? false : value),
    });
    setError("");
  }
  function confirmGroups() {
    if (!groupReview) return;
    try {
      const { draft, origin, groups, selections, remember } = groupReview;
      const plan = validateWorkflowPlan({
        ...draft,
        dimensions: selections,
        groupConfirmations: groups.map(({ phrase, modelField, dictionaryField }, i) => ({
          phrase, field: selections[i], ...(modelField ? { modelField } : {}), ...(dictionaryField ? { dictionaryField } : {}),
        })),
      }, profile, snippets.map(source => source.id));
      const additions = groups.flatMap(({ phrase, canRemember }, i) =>
        canRemember && remember[i] ? [{ field: selections[i], alias: phrase }] : []);
      if (additions.length) onRememberAliases?.(additions);
      reset();
      setPlanningInfo(origin);
      onChange({ ...state, plan });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function stop() {
    controller.current?.abort();
    setBusy(false);
    if (stage === 3 && run) {
      setRun({ ...run, guideError: "已取消证据导读。" });
      setStage(4);
      return;
    }
    setError(stage < 0 ? "已取消计划生成。" : "计算已停止，可重新执行已确认的计划。");
  }
  function active(c: AbortController) {
    return !c.signal.aborted && controller.current === c;
  }
  async function generate(mode: "local" | "model") {
    reset();
    setFollowUpFeedback(null);
    setInstruction("");
    const c = new AbortController();
    controller.current = c;
    setBusy(true);
    setPlanningInfo(null);
    try {
      const input = { question: state.question, profile, filters, contexts };
      const suggested = suggestChangeBreakdown(input);
      if (suggested) {
        onChange({ question: state.question, plan: suggested });
        setPlanningInfo({ mode: "local", suggested: true });
        return;
      }
      if (mode === "local") {
        const draft = localDimensionDraft(input);
        if (draft && reviewGroups(draft, { mode: "local" })) return;
        const plan = localWorkflowPlan(input);
        onChange({ ...state, plan });
        setPlanningInfo({ mode: "local" });
        return;
      }
      if (!snippets.length) {
        try {
          const plan = localWorkflowPlan(input);
          onChange({ ...state, plan });
          setPlanningInfo({ mode: "local" });
          return;
        } catch (error) {
          if (!(error instanceof WorkflowIntentError)) throw error;
        }
      }
      const r = await fetch("/api/workflow", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...visitorModelHeaders() },
        signal: c.signal,
        body: JSON.stringify({
          question: state.question,
          profile: {
            ...profile,
            fields: profile.fields.map((f) => ({ ...f, topValues: [] })),
          },
          filters,
          contexts,
          snippets,
        }),
      });
      const a = (await r.json()) as {
        mode: "local" | "model";
        completionFormat?: "tool" | "json" | null;
        plan: unknown;
        error?: string;
        latencyMs: number;
        usage: { input: number | null; output: number | null };
        resolved?: string[];
      };
      if (!r.ok) throw new Error(a.error || "计划生成失败。");
      const plan = validateWorkflowPlan(
        a.plan,
        profile,
        snippets.map((s) => s.id),
      );
      if (active(c)) {
        const origin: PlanningInfo = a.mode === "local" ? { mode: "local" } : {
          mode: "model", completionFormat: a.completionFormat, latencyMs: a.latencyMs, usage: a.usage, resolved: a.resolved ?? [],
        };
        if (origin.mode === "model" && reviewGroups(plan, origin)) return;
        onChange({ ...state, plan });
        setPlanningInfo(origin);
      }
    } catch (e) {
      if (active(c)) {
        setError((e as Error).message);
        setModelPlanFailed(mode === "model");
      }
    } finally {
      if (controller.current === c) setBusy(false);
    }
  }
  async function guideFor(computed: Run, c: AbortController) {
    const r = await fetch("/api/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...visitorModelHeaders() },
      signal: c.signal,
      body: JSON.stringify({ facts: computed.facts }),
    });
    const a = (await r.json()) as WorkflowGuide & { error?: string };
    if (!r.ok) throw new Error(a.error || "证据导读未完成。");
    const guide = validateGuide(
      { focus: a.focus, checks: a.checks },
      computed.facts,
    );
    return {
      ...guide,
      latencyMs: a.latencyMs,
      usage: a.usage,
    } as WorkflowGuide;
  }
  async function execute() {
    if (!state.plan) return;
    reset(true);
    const c = new AbortController();
    controller.current = c;
    setBusy(true);
    setStage(0);
    try {
      const plan = validateWorkflowPlan(
        state.plan,
        profile,
        snippets.map((s) => s.id),
      );
      const key = workflowScopeKey(dataset.id, profile, filters, plan);
      const started = performance.now();
      const quality = await backgroundTask<Profile>("profile", scope, c.signal);
      if (!active(c)) return;
      const timing: Run["timing"] = { profile: performance.now() - started, comparisons: [] };
      const comparisons: WorkflowComparison[] = [];
      for (let i = 0; i < plan.dimensions.length; i++) {
        setStage(1);
        const stepStart = performance.now();
        const result = await backgroundTask<PeriodComparison>(
          "comparison",
          {
            dataset,
            profile,
            input: { ...plan, dimension: plan.dimensions[i], filters },
          },
          c.signal,
        );
        if (!active(c)) return;
        timing.comparisons.push(performance.now() - stepStart);
        comparisons.push({ dimension: plan.dimensions[i], result });
      }
      setStage(2);
      const computed: Run = {
        timing,
        key,
        quality,
        comparisons,
        facts: workflowFacts(comparisons),
        guide: null,
        guideError: "",
      };
      setRun(computed);
      if (!workflowOutcome(comparisons)?.comparable) {
        setStage(4);
        return;
      }
      if (!visitorModel) {
        setStage(4);
        return;
      }
      setStage(3);
      const guideStart = performance.now();
      try {
        const guide = await guideFor(computed, c);
        if (active(c)) {
          setRun({ ...computed, guide, timing: { ...timing, guide: performance.now() - guideStart } });
          setStage(4);
        }
      } catch (e) {
        if (active(c)) {
          setRun({ ...computed, timing: { ...timing, guide: performance.now() - guideStart }, guideError: (e as Error).message });
          setStage(4);
        }
      }
    } catch (e) {
      if (active(c)) {
        setError((e as Error).message);
        setStage(-1);
      }
    } finally {
      if (controller.current === c) setBusy(false);
    }
  }
  async function retryGuide() {
    if (!run) return;
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    setBusy(true);
    setStage(3);
    const guideStart = performance.now();
    try {
      const guide = await guideFor(run, c);
      if (active(c)) setRun({ ...run, timing: { ...run.timing, guide: performance.now() - guideStart }, guide, guideError: "" });
    } catch (e) {
      if (active(c)) setRun({ ...run, timing: { ...run.timing, guide: performance.now() - guideStart }, guideError: (e as Error).message });
    } finally {
      if (active(c)) {
        setBusy(false);
        setStage(4);
      }
    }
  }
  function showSource(
    dimension: string,
    period: Parameters<typeof workflowSource>[5],
    group?: string,
  ) {
    if (state.plan)
      onInspect(
        workflowSource(
          dataset,
          profile,
          filters,
          state.plan,
          dimension,
          period,
          group,
        ),
        period === "invalidDate" ? "筛选范围内 · 日期无效"
          : period === "invalidMetric" ? "两期内 · 指标无效"
          : `${dimension}${group ? " · " + group : ""} · ${period === "current" ? "本期" : period === "previous" ? "基期" : "两期"}有效记录`,
        period === "invalidDate" ? `「${state.plan.date}」缺失或无效，无法归入周期。这些记录未参与计算。`
          : period === "invalidMetric" ? `日期在两期之内，但「${state.plan.metric}」为空或无效。下列记录未参与合计和均值计算。`
          : `只显示参与「${state.plan.metric}」合计和均值计算的有效记录。搜索仅缩小明细范围，不改变原结果。`,
      );
  }
  function factSource(f: Fact) {
    const index = f.id.match(/^dimension-(\d+)-/),
      dimension = index
        ? run?.comparisons[Number(index[1])]?.dimension
        : state.plan?.dimensions[0];
    if (dimension)
      showSource(
        dimension,
        f.id === "current"
          ? "current"
          : f.id === "previous"
            ? "previous"
            : "both",
        f.group,
      );
  }
  const plan = state.plan;
  const selectedGroups = groupReview?.selections.filter(Boolean) ?? [];
  const duplicateSelection = new Set(selectedGroups).size < selectedGroups.length;
  const termBindings = workflowDimensionBindings(state.question, dims).filter(binding => binding.fields.length === 1 &&
    binding.phrase !== binding.fields[0] && plan?.dimensions.includes(binding.fields[0]));
  let validRun: Run | null = null;
  try {
    if (
      run &&
      plan &&
      run.key === workflowScopeKey(dataset.id, profile, filters, plan)
    )
      validRun = run;
  } catch {
    /* Draft dates and dimensions are validated on confirmation. */
  }
  const outcome = validRun && workflowOutcome(validRun.comparisons);
  const breakdown = outcome && periodBreakdown(outcome.total);
  const baseline = validRun && alignmentSource?.key === validRun.key ? alignmentSource.baseline : undefined;
  const alignment = validRun && plan && alignmentWindow(plan);
  const elapsed = (ms: number) => ms < 1 ? "< 1 ms" : Math.round(ms).toLocaleString() + " ms";
  const guideSkipped = run && (!visitorModel || !workflowOutcome(run.comparisons)?.comparable);
  return (
    <section className="diagnostic-panel workflow-panel">
      <div className="diagnostic-heading">
        <div>
          <h2>多步骤诊断</h2>
          <p>
            确认指标、分组与周期，在本机逐步计算并导出可复核报告。
          </p>
        </div>
        <Sparkles size={25} />
      </div>
      <label className="intelligence-label">
        你想核查什么？
        <textarea
          rows={3}
          value={state.question}
          maxLength={2000}
          disabled={busy}
          onChange={(e) => {
            reset();
            setInstruction("");
            setFollowUpFeedback(null);
            setPlanningInfo(null);
            onChange({ question: e.target.value, plan: null });
          }}
          placeholder="如：为什么销售额下降？也可指定周期和分组"
        />
      </label>
      <div className="intelligence-actions">
        <button className="button" disabled={busy || !canPlan || !state.question.trim()} onClick={() => void generate(visitorModel ? "model" : "local")}>
          {busy && !plan ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={14} />}
          {visitorModel ? "生成分析计划" : "本机生成分析计划"}
        </button>
        {modelPlanFailed && visitorModel && <button className="button subtle" disabled={busy} onClick={() => void generate("local")}>改用本机生成</button>}
        {busy && (
          <button className="button subtle" onClick={stop}>
            <Square size={13} />
            取消任务
          </button>
        )}
      </div>
      <p className="diagnostic-note">
        {visitorModel
          ? "支持合计指标与最多三个分解维度。模型接收字段摘要和相关资料，表格留在本机。"
          : "请写明合计指标和分解维度。未指定时期时，使用数据最新月份和上月。"}
      </p>
      {!canPlan && (
        <p className="diagnostic-warning">
          需要日期、数值和文本分组字段。请导入合适数据，或使用校园消费场景。
        </p>
      )}
      {error && (
        <p role="alert" className="diagnostic-warning">
          {error}
        </p>
      )}
      {groupReview && <section ref={groupReviewPanel} tabIndex={-1} className="workflow-plan workflow-group-review" aria-label="确认分组字段">
        <div className="diagnostic-heading"><div>
          <h3>确认分组字段</h3>
          <p>{groupReview.origin.mode === "model"
            ? "请核对模型选择与字段释义，再选定用于计算的列。"
            : "已识别指标和周期。请为问题中的分组选定实际列。"}</p>
        </div></div>
        <p className="group-review-scope">{groupReview.draft.metric}合计 · 本期 {groupReview.draft.current.start} 至 {groupReview.draft.current.end} · 基期 {groupReview.draft.previous.start} 至 {groupReview.draft.previous.end}</p>
        {groupReview.canSuggest && <div className="group-review-semantic">
          {semantic.progress ? <button type="button" className="button secondary" onClick={resetSemantic}>停止推荐</button>
            : !semantic.results && <button type="button" className="button secondary" onClick={() => void semantic.search({
              kind: "fields",
              phrases: [...new Set(groupReview.groups.filter(group => !group.fixedField).map(group => group.phrase))],
              columns: dims.map(({ name, description, aliases }) => ({ id: name, description, aliases })),
            })}><Sparkles size={16} />{semantic.error ? "重试本机字段推荐" : "按含义推荐字段"}</button>}
          {semantic.progress && <p className="diagnostic-note" role="status">{semantic.progress}</p>}
          {semantic.error && <p className="diagnostic-warning" role="status">{semantic.error}</p>}
          {semantic.results && <p className="diagnostic-note" role="status">{semantic.results.some(result => result.matches.length)
            ? "已按字段名和释义生成本机候选，请核对后选用。"
            : "没有找到足够明确的候选，请直接选择字段。"}</p>}
        </div>}
        <div className="group-review-fields">
          {groupReview.groups.map((group, i) => {
            const modelDescription = dims.find(field => field.name === group.modelField)?.description;
            const dictionaryDescription = dims.find(field => field.name === group.dictionaryField)?.description;
            const suggested = semantic.results?.find(result => result.question === group.phrase)?.matches[0];
            const suggestedField = suggested && dims.find(field => field.name === suggested.id);
            const matchesDictionary = !!suggestedField && suggestedField.name === group.dictionaryField;
            const selected = groupReview.selections[i];
            const selectedDescription = selected !== group.modelField && selected !== group.dictionaryField && selected !== suggestedField?.name
              ? dims.find(field => field.name === selected)?.description : undefined;
            return <div className="group-review-field" key={`${i}-${group.phrase}`}>
              {group.fixedField ? <p>「{group.phrase}」已对应字段 <strong>{group.fixedField}</strong></p> :
                <label className="intelligence-label">
                  为「{group.phrase}」选择字段
                  <select value={selected} onChange={event => selectGroup(i, event.currentTarget.value)}>
                    <option value="">请选择实际字段</option>
                    {dims.map(field => <option key={field.name} value={field.name}>{field.name}</option>)}
                  </select>
                </label>}
              {group.modelField && <p>模型选择 <strong>{group.modelField}</strong>{modelDescription && ` · ${modelDescription}`}</p>}
              {group.dictionaryField && !matchesDictionary && <p>字段字典匹配 <strong>{group.dictionaryField}</strong>{dictionaryDescription && ` · ${dictionaryDescription}`} · 匹配词 {group.matches?.join("、")}</p>}
              {!group.fixedField && suggestedField && <div className="group-semantic-suggestion">
                <p>本机语义候选 <strong>{suggestedField.name}</strong>{suggestedField.description && ` · ${suggestedField.description}`}</p>
                {matchesDictionary && <p className="group-review-definition">字典匹配词 {group.matches?.join("、")}</p>}
                {selected !== suggestedField.name && <button type="button" className="button secondary" onClick={() => selectGroup(i, suggestedField.name)}>选用「{suggestedField.name}」</button>}
              </div>}
              {selectedDescription && <p className="group-review-definition">{selectedDescription}</p>}
              {onRememberAliases && group.canRemember && selected && <label className="group-review-remember">
                <input type="checkbox" checked={groupReview.remember[i]} onChange={event => {
                  const checked = event.currentTarget.checked;
                  setGroupReview(current => current && { ...current, remember: current.remember.map((value, ix) => ix === i ? checked : value) });
                  setError("");
                }} />
                <span>将「{group.phrase}」保存为「{selected}」的别名</span>
              </label>}
            </div>;
          })}
        </div>
        {groupReview.remember.some(Boolean) && <p className="diagnostic-note">别名保存在当前数据集的字段字典，之后可修改或移除。</p>}
        {duplicateSelection && <p className="diagnostic-warning" role="status">每个分组应使用不同的字段。</p>}
        <div className="intelligence-actions">
          <button className="button" disabled={busy || !!duplicateSelection || groupReview.selections.some(value => !value)} onClick={confirmGroups}>确认分组字段</button>
        </div>
      </section>}
      {plan && (
        <div className="workflow-plan">
          <div className="diagnostic-heading">
            <div>
              <h3 ref={planHeading} tabIndex={-1}>确认分析口径</h3>
              <p>
                {plan.title} · 当前全局筛选 {filters.length} 项保持生效
              </p>
            </div>
            <CircleHelp size={18} />
          </div>
          <fieldset disabled={busy} className="workflow-plan-fields">
            <div className="diagnostic-controls">
              <label>
                日期
                <select
                  value={plan.date}
                  onChange={(e) => editPlan({ ...plan, date: e.target.value })}
                >
                  {dates.map((f) => (
                    <option key={f.name}>{f.name}</option>
                  ))}
                </select>
              </label>
              <label>
                合计指标
                <select
                  value={plan.metric}
                  onChange={(e) =>
                    editPlan({ ...plan, metric: e.target.value })
                  }
                >
                  {nums.map((f) => (
                    <option key={f.name}>{f.name}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="workflow-dimensions">
              <span>分解维度（1–3个）</span>
              {dims.map((d) => (
                <label key={d.name}>
                  <input
                    type="checkbox"
                    checked={plan.dimensions.includes(d.name)}
                    disabled={
                      !plan.dimensions.includes(d.name) &&
                      plan.dimensions.length >= 3
                    }
                    onChange={(e) =>
                      editPlan({
                        ...plan,
                        dimensions: e.target.checked
                          ? [...plan.dimensions, d.name]
                          : plan.dimensions.filter((n) => n !== d.name),
                      })
                    }
                  />
                  {d.name}
                </label>
              ))}
            </div>
            {!!termBindings.length && <p className="diagnostic-note">
              {termBindings.map(binding => `「${binding.phrase}」对应「${binding.fields[0]}」`).join("，")}
            </p>}
            <div className="period-grid">
              {(["current", "previous"] as const).map((key) => (
                <div className="workflow-period" key={key}>
                  <strong>{key === "current" ? "本期" : "基期"}</strong>
                  {(["start", "end"] as const).map((edge) => (
                    <label key={edge}>
                      {edge === "start" ? "开始" : "结束"}
                      <input
                        type="date"
                        aria-label={`助手${key === "current" ? "本期" : "基期"}${edge === "start" ? "开始" : "结束"}`}
                        value={plan[key][edge]}
                        onInput={(e) =>
                          editPlan({
                            ...plan,
                            [key]: {
                              ...plan[key],
                              [edge]: e.currentTarget.value,
                            },
                          })
                        }
                        onChange={(e) =>
                          editPlan({
                            ...plan,
                            [key]: { ...plan[key], [edge]: e.target.value },
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
              ))}
            </div>
          </fieldset>
          {plan.groupConfirmations?.length && <p className="diagnostic-note">已确认 {plan.groupConfirmations.map(({ phrase, field }) => `「${phrase}」使用「${field}」`).join("，")}</p>}
          {planningInfo?.mode === "local" && !plan.groupConfirmations && <p className="diagnostic-note">{planningInfo.suggested
            ? "已按数据最新月份和上月、以及可用于分组的字段草拟口径。请核对周期和分组。"
            : "由本机识别字段和周期生成，确认后开始计算。"}</p>}
          {planningInfo?.mode === "model" && (
            <small className="diagnostic-note">
              {planningInfo.resolved.length > 0 && `已识别 ${planningInfo.resolved.length} 项口径 · `}
              {planningInfo.completionFormat === "json" && "结构化重试成功 · "}
              真实模型规划 {planningInfo.latencyMs} ms · tokens{" "}
              {planningInfo.usage?.input ?? "—"} /{" "}
              {planningInfo.usage?.output ?? "—"}
            </small>
          )}
          {missingReferences && <div className="diagnostic-warning" role="status">
            <p>计划的部分来源已失效。重新生成计划，或保留计算口径并移除已经找不到的引用。</p>
            <button className="button subtle" disabled={busy} onClick={() => editPlan({
              ...plan, knowledgeIds: plan.knowledgeIds.filter(id => snippets.some(source => source.id === id)),
            })}>移除失效引用</button>
          </div>}
          {!!plan.knowledgeIds.length && (
            <details>
              <summary>
                计划参考的业务定义（{plan.knowledgeIds.length}）
              </summary>
              {snippets
                .filter((s) => plan.knowledgeIds.includes(s.id))
                .map((s) => (
                  <blockquote key={s.id}>
                    <strong>
                      {s.title} · 版本 {s.version}
                    </strong>
                    <p>{s.text}</p>
                    <small>
                      {s.source} · [{s.id}]
                    </small>
                  </blockquote>
                ))}
            </details>
          )}
          <form className="workflow-follow-up" onSubmit={event => { event.preventDefault(); followUp(instruction); }}>
            <label className="intelligence-label" htmlFor="workflow-instruction">在当前口径上继续问</label>
            <div className="workflow-follow-up-input">
              <input id="workflow-instruction" maxLength={240} disabled={busy} placeholder="例如：改按渠道、改看利润、改为同比"
                value={instruction} onChange={event => { setInstruction(event.target.value); setFollowUpFeedback(null); }} />
              <button className="button secondary" disabled={busy || !instruction.trim()}>预览调整</button>
              {!!state.history?.length && <button type="button" className="button subtle" disabled={busy} onClick={restorePreviousPlan}>返回上一步口径</button>}
            </div>
            {followUpFeedback && <p role={followUpFeedback.error ? "alert" : "status"} className={followUpFeedback.error ? "diagnostic-warning" : "diagnostic-note"}>{followUpFeedback.text}</p>}
          </form>
          <div className="intelligence-actions">
            <button className="button" disabled={busy || missingReferences} onClick={execute}>
              <Play size={14} />
              确认口径并逐步执行
            </button>
            {onOpenDiagnostic && <button
              className="button subtle"
              disabled={busy}
              onClick={() => {
                try {
                  onOpenDiagnostic(validateWorkflowPlan(plan, profile));
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            >
              在业务诊断中调整
            </button>}
          </div>
        </div>
      )}
      {busy && stage < 0 && <p role="status" className="diagnostic-note">正在解析问题并校验可用字段…</p>}
      {stage >= 0 && (
        <ol className="workflow-steps" aria-live="polite">
          {["核对数据范围", "分组比较两期", "整理变化证据", "AI证据导读"].map(
            (label, i) => (
              <li
                key={label}
                className={
                  stage > i && !(i === 3 && (run?.guideError || guideSkipped))
                    ? "done"
                    : stage === i
                      ? "active"
                      : ""
                }
              >
                {stage > i && !(i === 3 && (run?.guideError || guideSkipped)) ? (
                  <Check size={15} />
                ) : stage === i && busy ? (
                  <LoaderCircle className="spin" size={15} />
                ) : (
                  <span>{i + 1}</span>
                )}
                <div>
                  <strong>{label}</strong>
                  <small>
                    {stage === i && !busy ? "已停止" : i === 3 && guideSkipped
                      ? practice ? "样例仅本机计算" : visitorModel ? "有效记录不足，已跳过" : "未接 API · 本机结果可查看"
                      : i === 3 && run?.guideError
                      ? "未完成，可重试"
                      : stage > i
                        ? "已完成"
                        : stage === i && busy
                          ? "正在处理"
                          : "等待执行"}
                  </small>
                </div>
              </li>
            ),
          )}
        </ol>
      )}
      {validRun && (
        <div className="workflow-results">
          <details className="dp-trace">
            <summary>执行记录 · {validRun.comparisons.length} 个维度 · {validRun.facts.length} 条计算依据</summary>
            <p>各步骤为本机实测耗时，模型请求包含网络等待。分组差额用于解释变化，不能单独证明因果。</p>
            <ol>
              <li><div><strong>核对范围 · 本机计算</strong>
                <p>{scope.rows.length.toLocaleString()} 条记录，{filters.length} 项筛选。缺失 {validRun.quality.missing} 个单元格，重复 {validRun.quality.duplicates} 行。</p></div>
                <span>{elapsed(validRun.timing.profile)}</span></li>
              {validRun.comparisons.map(({ dimension, result }, i) => <li key={dimension}>
                <div><strong>{dimension} · {result.groups.length} 组</strong>
                  <p>{plan?.metric}合计，基期 {result.previousRows ? comparisonValue(result.previous) : "无有效记录"}（{result.previousRows} 条），本期 {result.currentRows ? comparisonValue(result.current) : "无有效记录"}（{result.currentRows} 条）。</p></div>
                <span>{elapsed(validRun.timing.comparisons[i])}</span></li>)}
              <li><div><strong>AI 证据导读</strong><p>{stage === 3 ? busy ? "正在请求模型…" : "已取消请求，保留本机结果。" :
                validRun.guide ? "已校验模型返回的证据编号。" : validRun.guideError ? "导读失败，本机计算仍然有效。" :
                !outcome?.comparable ? "有效记录不足，跳过导读。" : "本次仅使用本机计算，未请求导读。"}</p></div>
                {stage !== 3 && validRun.timing.guide !== undefined && <span>{elapsed(validRun.timing.guide)}</span>}</li>
            </ol>
          </details>
          {outcome && breakdown && <section className="workflow-outcome" aria-labelledby="workflow-outcome-title">
            <header>
              <div>
                <h3 id="workflow-outcome-title">变化摘要</h3>
                <p>{outcome.comparable
                  ? `${plan?.metric}合计${outcome.total.delta < 0 ? "减少 " : outcome.total.delta > 0 ? "增加 " : "无变化"}${outcome.total.delta ? comparisonValue(Math.abs(outcome.total.delta)) : ""}`
                  : "至少一个周期缺少有效记录，暂不判断变化"}
                  {outcome.comparable && outcome.total.growth !== null && Number.isFinite(outcome.total.growth * 100) &&
                    <span className="period-growth">（{comparisonValue(outcome.total.growth * 100, true)}%）</span>}</p>
              </div>
              {(outcome.total.currentRows > 0 || outcome.total.previousRows > 0) && <button type="button" className="button secondary" onClick={() => showSource(validRun.comparisons[0].dimension, "both")}>核对两期记录</button>}
            </header>
            <div className="period-review">
              <table aria-label="两期合计、有效条数和每条均值">
                <thead><tr><th scope="col">口径</th>
                  {(["previous", "current"] as const).map(period => {
                    const label = period === "previous" ? "基期" : "本期";
                    const count = period === "previous" ? outcome.total.previousRows : outcome.total.currentRows;
                    return <th key={period} scope="col">{count ? <button type="button"
                      aria-label={`核对${label}有效记录，${count} 条`}
                      onClick={() => showSource(validRun.comparisons[0].dimension, period)}>
                      {label} ↗</button> : label}</th>;
                  })}
                  <th scope="col">变化</th>
                </tr></thead>
                <tbody>{breakdown.rows.map(row => <tr key={row.label}>
                  <th scope="row">{row.label}</th>
                  <td>{comparisonValue(row.base)}</td><td>{comparisonValue(row.now)}</td>
                  <td className={row.delta === null || !row.delta ? "" : row.delta > 0 ? "rise" : "fall"}>
                    {comparisonValue(row.delta, true)}
                  </td>
                </tr>)}
                  <tr>
                    <th scope="row" title="至少有一条有效指标的天数 / 周期日历天数">有效天数</th>
                    {(["previous", "current"] as const).map(period => {
                      const days = outcome.total.coverage[period];
                      return <td key={period}>{days.valid}/{days.calendar}</td>;
                    })}
                    <td>{comparisonValue(outcome.total.coverage.current.valid - outcome.total.coverage.previous.valid, true)}</td>
                  </tr>
                </tbody>
              </table>
              {baseline
                ? <div className="period-alignment" role="status"><div>
                    <strong>等长周期复算</strong><p>{alignmentNote(baseline, outcome.total)}</p>
                  </div></div>
                : <p>{breakdown.observation}</p>}
              {alignment && <div className="period-alignment">
                <div>
                  <strong>基期 {alignment.before} 天，本期 {alignment.now} 天</strong>
                  <p>保留各自的起始日，截取相同天数。请确认新日期后再计算。</p>
                </div>
                <button type="button" disabled={busy} onClick={() => followUp("对齐天数")}>
                  对齐前 {alignment.days} 天
                </button>
              </div>}
              {(outcome.total.missingDates > 0 || outcome.total.excluded > 0) && <div className="period-exceptions">
                {outcome.total.missingDates > 0 && <button type="button" onClick={() => showSource(validRun.comparisons[0].dimension, "invalidDate")}>
                  查看日期无效的 {outcome.total.missingDates} 条记录</button>}
                {outcome.total.excluded > 0 && <button type="button" onClick={() => showSource(validRun.comparisons[0].dimension, "invalidMetric")}>
                  查看两期内指标无效的 {outcome.total.excluded} 条记录</button>}
              </div>}
            </div>
            {plan && <details className="workflow-calculation">
              <summary>查看计算口径</summary>
              <ul>
                <li>先应用工作区的 {filters.length} 项联动筛选。</li>
                <li>按「{plan.date}」划分本期与基期，求和时排除「{plan.metric}」为空或无效的记录。</li>
                <li>有效天数按有至少一条有效指标的日期去重，分母是周期日历天数。变化列比较有效天数。</li>
                <li>每条均值 = 周期合计 ÷ 有效条数。变化按未舍入的本期值减基期值计算，— 表示不适用。</li>
                <li>按 {plan.dimensions.join("、")} 分别计算各组的本期与基期差额，点击分组可核对原始记录。</li>
              </ul>
            </details>}
            {outcome.comparable && <ul className="workflow-outcome-groups">
              {outcome.changes.flatMap(({ dimension, increase, decline }) => [decline, increase].flatMap(group => group ? [
                <li key={`${dimension}-${group.delta < 0 ? "down" : "up"}`}>
                  <button type="button" className="workflow-fact" onClick={() => showSource(dimension, "both", group.name)}>
                    <span>{dimension} · 最大{group.delta < 0 ? "减少" : "增加"}</span>
                    <strong className={group.delta < 0 ? "decline" : "increase"}>{comparisonValue(group.delta, true)}</strong>
                    <span>{group.name} · 查看来源</span>
                  </button>
                </li>,
              ] : []))}
            </ul>}
          </section>}
          <div className="scope-summary">
            当前范围 {validRun.quality.rowCount.toLocaleString()} 条 ·
            缺失单元格 {validRun.quality.missing} · 完全重复{" "}
            {validRun.quality.duplicates}。保留原记录，未自动清洗。
          </div>
          {validRun.comparisons.map((c) => (
            <article className="workflow-comparison" key={c.dimension}>
              <h3>按{c.dimension}拆解</h3>
              {outcome?.comparable && <><div className="diagnostic-table">
                <table>
                  <thead>
                    <tr>
                      <th>分组</th>
                      <th>基期</th>
                      <th>本期</th>
                      <th>贡献差额</th>
                      <th>核对</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.result.groups.slice(0, 8).map((g) => (
                      <tr key={g.name}>
                        <td>{g.name}</td>
                        <td>{g.missingPeriod === "previous" ? "无记录" : comparisonValue(g.previous)}</td>
                        <td>{g.missingPeriod === "current" ? "无记录" : comparisonValue(g.current)}</td>
                        <td className={g.delta < 0 ? "decline" : "increase"}>
                          {comparisonValue(g.delta)}
                        </td>
                        <td>
                          <button
                            className="text-button"
                            onClick={() =>
                              showSource(c.dimension, "both", g.name)
                            }
                          >
                            来源
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <small>
                预览贡献绝对值最大的8组，导出保留全部{c.result.groups.length}
                组。
              </small>
              </>}
              {!!c.result.warnings.length && (
                <details>
                  <summary>核查提醒 {c.result.warnings.length} 项</summary>
                  <ul>
                    {c.result.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </details>
              )}
            </article>
          ))}
          {validRun.guide && (
            <div className="workflow-evidence">
              <h3>AI选择的核查重点</h3>
              {validRun.guide.focus.map((id) => {
                const f = validRun.facts.find((f) => f.id === id);
                return (
                  f && (
                    <button
                      key={id}
                      className="workflow-fact"
                      onClick={() => factSource(f)}
                    >
                      <span>{f.title}</span>
                      <strong>
                        {f.value === null
                          ? "不适用"
                          : comparisonValue(f.value) + f.unit}
                      </strong>
                      <small>{f.detail} · 查看来源</small>
                    </button>
                  )
                );
              })}
              <ul>
                {validRun.guide.checks.map((c) => (
                  <li key={c}>{checkLabels[c]}</li>
                ))}
              </ul>
              <small>
                真实模型导读 {validRun.guide.latencyMs} ms · tokens{" "}
                {validRun.guide.usage?.input ?? "—"} /{" "}
                {validRun.guide.usage?.output ?? "—"}
              </small>
            </div>
          )}
          {validRun.guideError && (
            <p role="status" className="diagnostic-warning">
              {validRun.guideError} 已计算的结果仍可核对和导出。{" "}
              {visitorModel && <button
                className="text-button"
                disabled={busy}
                onClick={retryGuide}
              >
                重试证据导读
              </button>}
            </p>
          )}
          <div className="intelligence-actions">
            <button
              className="button"
              disabled={busy || !plan}
              onClick={() =>
                plan &&
                onExport(
                  "DataPilot_多步骤分析报告.md",
                  workflowMarkdown(
                    plan,
                    filters,
                    validRun.quality,
                    validRun.comparisons,
                    validRun.guide,
                    snippets,
                    metrics,
                    scope,
                    baseline,
                  ),
                )
              }
            >
              <ArrowDownToLine size={14} />
              导出完整分析报告
            </button>
          </div>
          <p className="diagnostic-note">
            每个维度解释的是同一个总体差额，不将不同维度的贡献相加。计划会随工作区保存；刷新后需重新执行，以核对当前数据。
          </p>
        </div>
      )}
    </section>
  );
}
