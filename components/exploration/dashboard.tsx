"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown, ArrowUp, BarChart3, Download, Filter, GripVertical, Maximize2,
  Pencil, Plus, RotateCcw, X,
} from "lucide-react";
import { DataChart } from "./data-chart";
import type { EvidenceSelection } from "./evidence";
import {
  type Dataset, type FilterClause, type Plan, type Profile,
  filtersForPlan, formatNumber, groupFilter, validateFilters,
} from "@/lib/data-engine";
import { evidenceRows, type PinnedInsight } from "@/lib/exploration";
import {
  type DashboardCard, type DashboardState, DASHBOARD_CARD_LIMIT,
  dashboardAggregates, dashboardMarkdown, dashboardScope,
  emptyDashboard, measureDashboardCard, moveDashboardCard, restoreDashboard,
} from "@/lib/dashboard";

function chartCard(plan: Plan, label = plan.title, width: DashboardCard["width"] = "half"): DashboardCard {
  return { id: crypto.randomUUID(), kind: "chart", label: label.slice(0, 100), width, plan };
}

export function Dashboard({ board, onChange, current, activePlan, profile, filters, pins, onInspect, onExport }: {
  board: DashboardState;
  onChange: (board: DashboardState) => void;
  current: Dataset;
  activePlan: Plan;
  profile: Profile;
  filters: FilterClause[];
  pins: PinnedInsight[];
  onInspect: (selection: EvidenceSelection) => void;
  onExport: (name: string, text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [cardDraft, setCardDraft] = useState<DashboardCard | null>(null);
  const [selection, setSelection] = useState<FilterClause | null>(null);
  const [undo, setUndo] = useState<DashboardState | null>(null);
  const dragSource = useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [presenting, setPresenting] = useState(false);
  const presentation = useRef<HTMLDialogElement>(null);
  const cardEditor = useRef<HTMLFormElement>(null);
  const editingId = cardDraft?.id;
  useEffect(() => { if (editingId) cardEditor.current?.querySelector("input")?.focus(); }, [editingId]);
  const cards = board.cards;
  const title = board.title.trim() || emptyDashboard().title;
  const numericFields = profile.fields.filter(field => field.type === "number");
  const scope = useMemo(() => dashboardScope(current, profile, selection), [current, profile, selection]);
  const readings = useMemo(() => cards.map(card => measureDashboardCard(card, scope, profile)), [cards, scope, profile]);

  function commit(next: DashboardState, message: string) {
    setUndo(board);
    setStatus(message);
    setError("");
    onChange(next);
  }

  function move(from: string, to: string) {
    const arranged = moveDashboardCard(cards, from, to);
    if (arranged === cards) return;
    const name = arranged.find(card => card.id === from)?.label;
    commit({ ...board, cards: arranged }, `${name}已移到第 ${arranged.findIndex(card => card.id === from) + 1} 位。`);
  }

  function saveCard(draft: DashboardCard) {
    const existing = cards.some(card => card.id === draft.id);
    const proposed = existing ? cards.map(card => card.id === draft.id ? draft : card) : [...cards, draft];
    const next = restoreDashboard({ ...board, cards: proposed }, profile);
    if (next.cards.length !== proposed.length) {
      setError("请填写卡片名称，并选择当前数据中的有效字段。");
      return;
    }
    commit(next, existing ? "卡片已更新。" : "卡片已添加。");
    setCardDraft(null);
  }

  function addStarterBoard() {
    const metrics: DashboardCard[] = [{ kind: "metric", id: crypto.randomUUID(), label: "记录总数", width: "half", field: "", aggregate: "count" }];
    const value = numericFields[0];
    if (value) metrics.push({ kind: "metric", id: crypto.randomUUID(), label: `${value.name}合计`.slice(0, 100),
      width: "half", field: value.name, aggregate: "sum" });
    const date = profile.fields.find(field => field.type === "date");
    const group = profile.fields.find(field => field.type === "text" && field.unique > 1 && field.unique <= 30);
    const trailing = [
      ...(date ? [chartCard({ ...activePlan, groupBy: date.name, chart: "line", sort: "natural", timeGrain: "month" }, `按${date.name}查看月度趋势`, "wide")] : []),
      ...(group ? [chartCard({ ...activePlan, groupBy: group.name, chart: "bar", sort: "desc" }, `按${group.name}比较`)] : []),
    ];
    const next = restoreDashboard({ ...board, cards: [...metrics, ...(trailing.length ? trailing : [chartCard(activePlan)])] }, profile);
    commit(next, "已按当前数据生成仪表盘。");
  }

  function showEvidence(source: EvidenceSelection) {
    if (presentation.current?.open) presentation.current.close();
    onInspect(source);
  }

  function selectGroup(plan: Plan, name: string) {
    try {
      const next = groupFilter(plan, name, profile);
      validateFilters([next], profile.fields);
      setSelection(next);
      setError("");
      setStatus(`仪表盘已筛选 ${plan.groupBy} · ${name}`);
    } catch {
      setError("这一分组的标签超出筛选长度限制，仍可查看来源。");
    }
  }

  function clearSelection() {
    setSelection(null);
    setStatus("已清除仪表盘联动筛选。");
    setError("");
  }

  function renderCards(editable: boolean, inPresentation = false) {
    return <div className="dashboard-grid">
      {cards.map((card, index) => {
        const reading = readings[index];
        const labelId = `dashboard-${inPresentation ? "presentation-" : ""}${card.id}`;
        return <article key={card.id} aria-labelledby={labelId} data-dashboard-card={card.kind}
          className={`dashboard-card ${card.width === "wide" ? "dashboard-card-wide" : ""} ${dropTarget === card.id && editable ? "dashboard-drop-target" : ""}`}
          onDragOver={editable ? event => {
            if (!dragSource.current || dragSource.current === card.id) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setDropTarget(card.id);
          } : undefined}
          onDrop={editable ? event => {
            const from = dragSource.current;
            if (!from) return;
            event.preventDefault();
            move(from, card.id);
            dragSource.current = null;
            setDropTarget(null);
          } : undefined}>
          <header className="dashboard-card-heading">
            <div><h3 id={labelId}>{card.label}</h3>
              {reading.kind === "chart" && <p>{reading.plan.groupBy} · {reading.plan.aggregate === "count" ? dashboardAggregates.count : reading.plan.metric + dashboardAggregates[reading.plan.aggregate]}</p>}
            </div>
            {editable && <div className="dashboard-card-actions" aria-label={`编辑 ${card.label}`}>
              <span className="dashboard-grip" title="拖动调整卡片顺序" aria-hidden="true" draggable onDragStart={event => {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", card.id);
                dragSource.current = card.id;
              }} onDragEnd={() => { dragSource.current = null; setDropTarget(null); }}><GripVertical size={19} /></span>
              <button type="button" className="icon-button" aria-label={`上移 ${card.label}`} disabled={index === 0} onClick={() => move(card.id, cards[index - 1].id)}><ArrowUp size={18} /></button>
              <button type="button" className="icon-button" aria-label={`下移 ${card.label}`} disabled={index === cards.length - 1} onClick={() => move(card.id, cards[index + 1].id)}><ArrowDown size={18} /></button>
              <button type="button" className="icon-button" aria-label={`设置 ${card.label}`} onClick={() => setCardDraft(card)}><Pencil size={16} /></button>
              <button type="button" className="icon-button" aria-label={`移除 ${card.label}`} onClick={() => commit({ ...board, cards: cards.filter(item => item.id !== card.id) }, "卡片已移除。")}><X size={18} /></button>
            </div>}
          </header>
          {reading.kind === "metric" && card.kind === "metric" && <div className="dashboard-metric">
            <strong>{reading.value === null ? "无可计算结果" : formatNumber(reading.value)}{reading.value !== null && reading.unit && <small>{reading.unit}</small>}</strong>
            <p>{card.aggregate === "count" ? "当前范围" : `${card.field} · ${dashboardAggregates[card.aggregate]}`} · 有效 {reading.valid.toLocaleString()} 条</p>
            <button className="text-button" type="button" disabled={!reading.valid} onClick={() => showEvidence({
              title: `${card.label} · 指标来源`,
              dataset: { ...scope, rows: reading.rows },
              description: "此处展示实际参与该指标计算的原始记录。",
            })}>核对来源</button>
          </div>}
          {reading.kind === "chart" && <DataChart small={card.width === "half"} plan={reading.plan} result={reading.result}
            onPointClick={name => showEvidence({
              title: `${reading.plan.groupBy} · ${name} · 仪表盘来源`,
              dataset: evidenceRows(scope, profile, reading.plan, name),
              plan: reading.plan,
            })}
            onSelectFilter={name => selectGroup(reading.plan, name)} />}
          {reading.kind === "chart" && !!filtersForPlan(reading.plan).length && <p className="dashboard-card-scope">
            卡片筛选 {filtersForPlan(reading.plan).map(({ field, operator, value }) => `${field} ${operator} ${value || "空值"}`).join(" · ")}
          </p>}
        </article>;
      })}
    </div>;
  }

  function renderScope(alwaysShow = false) {
    if (!selection && !alwaysShow) return null;
    return <div className="dashboard-scope">
      <span><Filter size={15} /> {scope.rows.length.toLocaleString()} 条记录{filters.length > 0 && ` · 工作区筛选 ${filters.length} 项`}</span>
      {selection && <button className="button subtle" type="button" aria-label={`清除仪表盘联动 ${selection.field} · ${selection.value || "空值"}`} onClick={clearSelection}>{selection.field} · {selection.value || "空值"} <X size={15} /></button>}
    </div>;
  }

  return <section className="dashboard" aria-label="我的仪表盘">
    <header className="dashboard-heading">
      {(title !== emptyDashboard().title || selection) && <div>{title !== emptyDashboard().title && <h2>{title}</h2>}{renderScope()}</div>}
      <div className="dashboard-actions">
        {!!cards.length && <>
          <button className="button subtle" onClick={() => onExport("DataPilot_仪表盘.md", dashboardMarkdown({ ...board, title }, scope, profile, filters, selection))}><Download size={16} />导出当前结果</button>
          <button className="button subtle" onClick={() => { setPresenting(true); presentation.current?.showModal(); }}><Maximize2 size={16} />演示模式</button>
        </>}
        <button className="button primary" aria-pressed={editing} onClick={() => { setEditing(!editing); setCardDraft(null); setError(""); }}>
          <Pencil size={16} />{editing ? "完成编辑" : "编辑仪表盘"}
        </button>
      </div>
    </header>
    {editing && <div className="dashboard-editor">
      <label className="intelligence-label">仪表盘名称
        <input value={board.title} maxLength={100} onChange={event => onChange({ ...board, title: event.target.value })}
          onBlur={() => onChange({ ...board, title })} />
      </label>
      <div className="dashboard-actions">
        {cards.length < DASHBOARD_CARD_LIMIT && <>
          <button className="button secondary" onClick={() => setCardDraft(chartCard(activePlan))}><Plus size={16} />添加当前图表</button>
          <button className="button secondary" onClick={() => setCardDraft({ id: crypto.randomUUID(), kind: "metric", label: "记录总数", field: "", aggregate: "count", width: "half" })}><Plus size={16} />添加指标卡</button>
          {!!pins.length && <label className="dashboard-select-label">从收藏添加
            <select value="" onChange={event => {
              const pin = pins.find(item => item.id === event.target.value);
              if (pin) setCardDraft(chartCard(pin.plan, pin.name || pin.plan.title));
            }}><option value="" disabled>选择收藏图表</option>{pins.map(pin => <option value={pin.id} key={pin.id}>{pin.name || pin.plan.title}</option>)}</select>
          </label>}
        </>}
        {undo && <button className="button subtle" onClick={() => { onChange({ ...undo, title }); setUndo(null); setCardDraft(null); setStatus("已撤销上一次卡片操作。"); }}>
          <RotateCcw size={16} />撤销卡片操作
        </button>}
      </div>
      <p className="diagnostic-note">{cards.length}/{DASHBOARD_CARD_LIMIT} 张卡片 · 拖动手柄或使用上下按钮调整顺序。布局随数据集保存在本机。</p>
    </div>}
    {editing && cardDraft && <form ref={cardEditor} className="dashboard-card-editor" aria-label="卡片设置" onSubmit={event => { event.preventDefault(); saveCard(cardDraft); }}>
      <label>卡片名称<input value={cardDraft.label} maxLength={100} required onChange={event => setCardDraft({ ...cardDraft, label: event.target.value })} /></label>
      <label>卡片宽度<select value={cardDraft.width} onChange={event => setCardDraft({ ...cardDraft, width: event.target.value === "wide" ? "wide" : "half" })}>
        <option value="half">半宽</option><option value="wide">通栏</option>
      </select></label>
      {cardDraft.kind === "chart" ? <>
        <label>图表形式<select value={cardDraft.plan.chart} onChange={event => setCardDraft({ ...cardDraft, plan: { ...cardDraft.plan, chart: event.target.value as Plan["chart"] } })}>
          <option value="bar">柱状图</option><option value="line">折线图</option><option value="pie" disabled={!["sum", "count"].includes(cardDraft.plan.aggregate)}>环形图</option>
        </select></label>
        <label>分组字段<select value={cardDraft.plan.groupBy} onChange={event => setCardDraft({ ...cardDraft, plan: { ...cardDraft.plan, groupBy: event.target.value } })}>
          {profile.fields.map(field => <option key={field.name}>{field.name}</option>)}
        </select></label>
        <label>汇总方式<select value={cardDraft.plan.aggregate} onChange={event => {
          const aggregate = event.target.value as Plan["aggregate"];
          const metric = aggregate === "count" ? "" : cardDraft.plan.metric || numericFields[0]?.name || "";
          const chart = cardDraft.plan.chart === "pie" && !["sum", "count"].includes(aggregate) ? "bar" : cardDraft.plan.chart;
          setCardDraft({ ...cardDraft, plan: { ...cardDraft.plan, aggregate, metric, chart } });
        }}>
          {Object.entries(dashboardAggregates).map(([key, label]) => <option key={key} value={key} disabled={key !== "count" && !numericFields.length}>{label}</option>)}
        </select></label>
        {cardDraft.plan.aggregate !== "count" && <label>指标字段<select value={cardDraft.plan.metric}
          onChange={event => setCardDraft({ ...cardDraft, plan: { ...cardDraft.plan, metric: event.target.value } })}>
          {numericFields.map(field => <option key={field.name}>{field.name}</option>)}
        </select></label>}
      </> : <>
        <label>汇总方式<select value={cardDraft.aggregate} onChange={event => {
          const aggregate = event.target.value as typeof cardDraft.aggregate;
          setCardDraft({ ...cardDraft, aggregate, field: aggregate === "count" ? "" : cardDraft.field || numericFields[0]?.name || "" });
        }}>
          <option value="count">记录数</option><option value="sum" disabled={!numericFields.length}>合计</option><option value="mean" disabled={!numericFields.length}>平均值</option>
        </select></label>
        {cardDraft.aggregate !== "count" && <label>指标字段<select value={cardDraft.field} onChange={event => setCardDraft({ ...cardDraft, field: event.target.value })}>
          {numericFields.map(field => <option key={field.name}>{field.name}</option>)}
        </select></label>}
      </>}
      <div className="dashboard-actions"><button className="button primary" type="submit">保存卡片</button><button className="button subtle" type="button" onClick={() => setCardDraft(null)}>取消编辑卡片</button></div>
    </form>}
    {status && <p className="dashboard-feedback" role="status">{status}</p>}
    {error && <p className="diagnostic-warning" role="alert">{error}</p>}
    {cards.length ? renderCards(editing) : <div className="dashboard-empty">
      <BarChart3 size={27} /><h3>创建你的第一个仪表盘</h3>
      <p>用当前数据生成趋势、对比和指标卡，也可以从收藏的分析开始编排。</p>
      <button className="button primary" onClick={addStarterBoard}>从当前数据创建</button>
    </div>}
    <dialog ref={presentation} className="dashboard-presentation" aria-labelledby="dashboard-presentation-title" onClose={() => setPresenting(false)}>
      {presenting && <>
        <header className="dashboard-heading"><div><h2 id="dashboard-presentation-title">{title}</h2>{renderScope(true)}</div>
          <button className="button subtle" autoFocus onClick={() => presentation.current?.close()}><X size={18} />退出演示</button></header>
        {renderCards(false, true)}
      </>}
    </dialog>
  </section>;
}
