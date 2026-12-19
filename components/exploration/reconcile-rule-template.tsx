"use client";

import { useRef, useState } from "react";
import { readMonetaryTolerance, type FieldPair, type ReconcilePolicy, type ReconcileRules } from "@/lib/reconcile";
import type { Dataset } from "@/lib/data-engine";
import { readReconcileRuleTemplate, resolveReconcileRuleTemplate } from "@/lib/reconcile-rule-template";
import { ReconcilePolicyCitation } from "./reconcile-policy";

type Draft = { name: string; original: ReconcileRules; rules: ReconcileRules };

function FieldChoice({ original, value, columns, label, side, onChange }: {
  original: string;
  value: string;
  columns: string[];
  label: string;
  side: string;
  onChange: (value: string) => void;
}) {
  return <div className="rule-template-field">
    {columns.includes(original) ? <p>{side} · <strong>{original}</strong></p> : <label>
      <span>{side}缺少「{original}」</span>
      <select aria-label={`${label}的${side}字段`} value={value} onChange={event => onChange(event.currentTarget.value)}>
        <option value="">选择对应字段</option>
        {columns.map(column => <option key={column}>{column}</option>)}
      </select>
    </label>}
  </div>;
}

export function ReconcileRuleTemplate({ left, right, policies, busy, canExport, hasResult, onDownload, onApply }: {
  left: Dataset;
  right: Dataset;
  policies: ReconcilePolicy[];
  busy: boolean;
  canExport: boolean;
  hasResult: boolean;
  onDownload: () => void;
  onApply: (value: ReconcileRules) => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [reading, setReading] = useState(false);
  const [approved, setApproved] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const disabled = busy || reading;
  const citations = draft?.rules.fields.some(field => !!field.policy);
  let resolved: ReconcileRules | null = null;
  let validation = "";
  if (draft) {
    const incomplete = [...draft.rules.keys, ...draft.rules.fields].some(pair => !pair.left || !pair.right);
    if (incomplete) validation = "请为缺失字段选择对应列。";
    else {
      try { resolved = resolveReconcileRuleTemplate(draft.rules, left, right, policies); }
      catch (cause) { validation = cause instanceof Error ? cause.message : "请检查当前字段和规则。"; }
    }
  }

  async function preview(file: File) {
    setReading(true);
    setError("");
    setNotice("");
    try {
      const original = await readReconcileRuleTemplate(file);
      function align<T extends FieldPair>(pair: T) {
        return { ...pair, left: left.columns.includes(pair.left) ? pair.left : "", right: right.columns.includes(pair.right) ? pair.right : "" };
      }
      setDraft({ name: file.name, original, rules: { ...original, keys: original.keys.map(align), fields: original.fields.map(align) } });
      setApproved(false);
    } catch (cause) {
      setDraft(null);
      setError(cause instanceof Error ? cause.message : "规则模板读取失败。");
    } finally {
      setReading(false);
    }
  }

  function remap(kind: "keys" | "fields", index: number, side: "left" | "right", value: string) {
    setDraft(current => {
      if (!current) return current;
      function replace<T extends FieldPair>(pairs: T[]) {
        return pairs.map((pair, i) => i === index ? { ...pair, [side]: value } : pair);
      }
      const rules = kind === "keys" ? { ...current.rules, keys: replace(current.rules.keys) } :
        { ...current.rules, fields: replace(current.rules.fields) };
      return { ...current, rules };
    });
    setApproved(false);
  }

  return <details className="reconcile-review-tools rule-template-panel">
    <summary>复用对账规则</summary>
    <p>模板记录匹配字段、比较方式、容差和引用条款。适用于下一批表格。</p>
    <div className="reconcile-actions">
      <button type="button" className="button subtle" disabled={disabled || !canExport} onClick={onDownload}>下载规则模板</button>
      <button type="button" className="button subtle" disabled={disabled} onClick={() => input.current?.click()}>打开规则模板</button>
      <input ref={input} type="file" hidden accept=".json,application/json" aria-label="选择规则模板" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void preview(file);
      }} />
    </div>
    {reading && <p role="status">正在读取规则模板…</p>}
    {error && <p className="diagnostic-warning" role="alert">{error}</p>}
    {notice && <p className="rule-template-notice" role="status">{notice}</p>}
    {draft && !reading && <section className="rule-template-preview" aria-label="规则模板预览">
      <h3>{draft.name}</h3>
      <p>对账方式 · {draft.rules.mode === "sum" ? "按编号汇总核对" : "逐笔核对"}</p>
      <p>{draft.rules.trimKeys ? "匹配时忽略编号前后空白" : "匹配时保留编号原始字符"}</p>
      {(["keys", "fields"] as const).map(kind => draft.rules[kind].map((pair, index) => {
        const label = `${kind === "keys" ? "匹配键" : "核对字段"} ${index + 1}`;
        const original = draft.original[kind][index];
        const field = kind === "fields" ? draft.rules.fields[index] : null;
        const tolerance = field?.policy && readMonetaryTolerance(field.policy.quote);
        return <fieldset className="rule-template-mapping" key={`${kind}:${index}`} disabled={disabled}>
          <legend>{label}</legend>
          <FieldChoice original={original.left} value={pair.left} columns={left.columns} label={label} side="基准表" onChange={value => remap(kind, index, "left", value)} />
          <FieldChoice original={original.right} value={pair.right} columns={right.columns} label={label} side="对照表" onChange={value => remap(kind, index, "right", value)} />
          {field && <div className="rule-template-method">
            <p>{field.kind === "text" ? "按文本逐字核对" : `绝对差额 ${tolerance && !tolerance.inclusive ? "<" : "≤"} ${tolerance?.value ?? field.tolerance}${tolerance ? ` ${tolerance.unit}` : ""}`}</p>
            {field.policy && <ReconcilePolicyCitation policy={field.policy} />}
          </div>}
        </fieldset>;
      }))}
      {validation && <p className="diagnostic-warning" role="status">{validation}</p>}
      {hasResult && <p>应用模板会替换当前规则并清空本次结果。需要保留的结果可先存为复核包。</p>}
      {citations && resolved && <label className="reconcile-check">
        <input type="checkbox" checked={approved} disabled={disabled} onChange={event => setApproved(event.currentTarget.checked)} />
        我已核对条款版本、适用条件及两列的金额单位。
      </label>}
      <div className="reconcile-actions">
        <button type="button" className="button primary" disabled={disabled || !resolved || !!citations && !approved} onClick={() => {
          if (!resolved) return;
          onApply(resolved);
          setDraft(null);
          setNotice("模板已应用。核对字段后，点「开始对账」重新计算。");
        }}>应用规则模板</button>
        <button type="button" className="text-button" disabled={disabled} onClick={() => setDraft(null)}>取消预览</button>
      </div>
    </section>}
  </details>;
}
