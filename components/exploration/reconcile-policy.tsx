"use client";

import { useState } from "react";
import { sourceQuotes, splitDocuments, type KnowledgeDocument } from "@/lib/knowledge";
import { policyReference, readMonetaryTolerance, type ReconcilePolicy } from "@/lib/reconcile";

export function findReconcilePolicies(documents: KnowledgeDocument[]) {
  return splitDocuments(documents).flatMap(passage => sourceQuotes(passage).flatMap((quote, quoteIndex) => {
    const tolerance = readMonetaryTolerance(quote);
    if (!tolerance) return [];
    const { id, title, version, source, index, section, text } = passage;
    return [{ key: `${id}:${quoteIndex}`, policy: { id, title, version, source, index, section, quote, quoteIndex }, tolerance, text }];
  }));
}

type PolicyOption = ReturnType<typeof findReconcilePolicies>[number];

export function ReconcilePolicyCitation({ policy }: { policy: ReconcilePolicy }) {
  return <div className="reconcile-policy-citation">
    <strong>{policyReference(policy)}</strong>
    <small>{policy.source}</small>
    <blockquote>{policy.quote}</blockquote>
  </div>;
}

export function ReconcilePolicyPicker({ options, policy, available, fieldNumber, onApply }: {
  options: PolicyOption[];
  policy?: ReconcilePolicy;
  available: boolean;
  fieldNumber: number;
  onApply: (policy?: ReconcilePolicy) => void;
}) {
  const [choice, setChoice] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const selected = options.find(option => option.key === choice);

  return <details className="reconcile-policy-picker">
    <summary>{policy ? "查看已引用制度" : "引用制度中的金额容差"}</summary>
    {policy && <>
      <ReconcilePolicyCitation policy={policy} />
      {!available && <p role="status">当前文档已没有这条原文。请重新选用现有条款，或移除引用后再计算。</p>}
      <button className="text-button" onClick={() => { setChoice(""); setConfirmed(false); onApply(); }}>移除引用，恢复手工容差</button>
    </>}
    {options.length ? <>
      <label>选择条款<select aria-label={`字段 ${fieldNumber} 的容差条款`} value={selected ? choice : ""} onChange={event => { setChoice(event.target.value); setConfirmed(false); }}>
        <option value="">选择要核对的原文</option>
        {options.map(option => <option key={option.key} value={option.key}>
          {policyReference(option.policy)} · {option.tolerance.inclusive ? "≤" : "<"} {option.tolerance.value} {option.tolerance.unit}
        </option>)}
      </select></label>
      {selected && <>
        <ReconcilePolicyCitation policy={selected.policy} />
        {selected.policy.quote !== selected.text.trim() && <details className="reconcile-policy-context">
          <summary>阅读整段原文</summary><p>{selected.text}</p>
        </details>}
        <label className="reconcile-check"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
          我已核对适用版本和条件，两列的单位均为{selected.tolerance.unit}。
        </label>
        <button className="button subtle" disabled={!confirmed} onClick={() => {
          onApply(selected.policy); setChoice(""); setConfirmed(false);
        }}>应用这条容差</button>
      </>}
    </> : <p>请先在「智能分析」导入制度。可识别类似“金额差额绝对值不超过 0.01 元。”的明确条款。</p>}
  </details>;
}
