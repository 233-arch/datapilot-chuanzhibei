import type { CompareField } from "@/lib/reconcile";

export function ReconcileOrderControl({ label, fields, value, onChange }: {
  label: string;
  fields: CompareField[];
  value: number | null;
  onChange: (field: number | null) => void;
}) {
  if (!fields.some(field => field.kind === "number")) return null;
  return <label>{label}<select aria-label={label} value={value ?? ""}
    onChange={event => onChange(event.currentTarget.value === "" ? null : Number(event.currentTarget.value))}>
    <option value="">原结果顺序</option>
    {fields.map((field, index) => field.kind === "number" && <option key={index} value={index}>
      按差额绝对值 · {field.left} ↔ {field.right}
    </option>)}
  </select></label>;
}
