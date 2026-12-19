import type { Dataset } from "./data-engine";
import { followUpFieldValues, followUpLabels, followUpRunLabel, followUpSourceRows, type FollowUpItem, type FollowUpResult } from "./reconcile-follow-up";
import { policyReference, readMonetaryTolerance, reconcileFieldValue, reconcileNoteLabels, reconcileRowNumbers, reconciliationFieldLabel, reconciliationLabels, worksheetRowLabel, type CompareField, type ReconcileItem, type ReconcileNote, type ReconcilePlan, type ReconcileReport } from "./reconcile";
import { escapeHtml as text } from "./report-markup";

type AuditInput = {
  left: Dataset;
  right: Dataset;
  plan: ReconcilePlan;
  report: ReconcileReport;
  notes: ReconcileNote[];
  followUp?: FollowUpResult;
};
type InitialFinding = { id: string; index: number; item: ReconcileItem };
type RevisedFinding = { id: string; item: FollowUpItem; previous: InitialFinding[] };

const styles = `
  :root{color-scheme:light;--ink:#162c29;--muted:#4c6661;--line:#d6e2db;--accent:#0c6154;--soft:#edf6f1}
  *{box-sizing:border-box}html{scroll-padding-block-start:18px}body{margin:0;background:#f3f7f4;color:var(--ink);font:16px/1.65 system-ui,'Microsoft YaHei',sans-serif;overflow-wrap:anywhere}
  main{max-width:1140px;padding:clamp(12px,3.6vw,44px);margin:auto}header,main>section{margin:0 0 18px;padding:clamp(16px,3vw,32px);background:#fff;border:1px solid var(--line);border-radius:16px;min-width:0}
  h1,h2,p,dl,blockquote{margin:0}h1{font-size:clamp(29px,5vw,46px);line-height:1.15;margin-block:6px 14px}h2{font-size:24px;line-height:1.3;margin-bottom:12px}p+p{margin-top:8px}
  .product{font-size:14px;font-weight:700;color:var(--accent)}.muted,.row-links dt,footer{color:var(--muted)}.muted{margin-block:8px 14px}.section-links{display:flex;gap:8px;flex-wrap:wrap;margin-top:18px}.section-links a{display:inline-block;padding:5px 12px;border-radius:8px;background:var(--soft);color:var(--accent);font-weight:650}
  .facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:10px;margin:14px 0 18px}.facts>div{padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--soft)}.facts dt{color:var(--muted);font-size:14px;font-weight:630}.facts dd{margin:2px 0 0;font-size:24px;line-height:1.3;font-weight:710;font-variant-numeric:tabular-nums}.facts dd.file{font-size:16px;white-space:pre-wrap}.facts .file small{display:block;margin-top:4px;font-size:14px;color:var(--muted);font-weight:500}
  .facts a,.evidence-links a{color:var(--accent);text-underline-offset:3px}.finding-group{margin-top:18px;scroll-margin-block-start:8px}.finding-group h3{margin:0;font-size:17px}.finding-group:target h3,details:has(.finding-body:target)>summary{background:var(--soft);border-radius:6px;box-shadow:inset 3px 0 var(--accent);padding-inline-start:12px}.evidence-links{display:flex;flex-wrap:wrap;gap:6px 16px;margin-top:10px;font-size:14px}.finding-body{scroll-margin-block-start:8px}
  .rules{padding-left:20px}.rules li{margin-bottom:8px}.citation,.note{margin-top:8px;padding:10px 12px;background:var(--soft);border-left:3px solid var(--accent);white-space:pre-wrap}
  details{border:1px solid var(--line);border-radius:9px;background:white;margin-top:8px}summary{cursor:pointer;padding:9px 12px;color:var(--accent);font-weight:660}summary:focus-visible,a:focus-visible,.comparison-table:focus-visible{outline:2px solid #176c9b;outline-offset:3px}.finding-body{padding:0 12px 12px}.finding-state{display:inline-block;margin-inline-start:7px;padding:1px 7px;border-radius:5px;background:#fff0d8;color:#76470e;font-size:14px}.finding-state.resolved{background:#dff3e8;color:#115744}.finding-state.neutral{background:#e9edf0;color:#354d61}
  .row-links{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,145px),1fr));gap:7px;margin:9px 0}.row-links>div{min-width:0;padding:7px 9px;border-radius:7px;background:#f4f7f5}.row-links dt{font-size:14px;font-weight:630}.row-links dd{margin:0;font-variant-numeric:tabular-nums}.row-links small{display:block;color:var(--muted);font-size:14px}.comparison-table{overflow-x:auto;margin-top:10px}table{width:100%;border-collapse:collapse;min-width:420px}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top;white-space:pre-wrap}thead th{background:var(--soft)}.cell-value{font-variant-numeric:tabular-nums}.cell-label{display:none}footer{padding-bottom:24px;font-size:14px}
  @media screen and (max-width:590px){table,tbody{display:block;min-width:0}thead{position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip-path:inset(50%)}tbody tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));margin-bottom:8px;border:1px solid var(--line);border-radius:7px}tbody th{grid-column:1/-1;background:var(--soft)}tbody td{min-width:0}.cell-label{display:block;color:var(--muted);font-size:14px;font-weight:620}}
  @media print{body{background:white}main{max-width:none;padding:0}header,main>section{padding:14px;border-radius:0}details{break-inside:avoid}.section-links{display:none}.comparison-table{overflow:visible}table{min-width:0}}
`;

function stats(values: ReadonlyArray<readonly [string, number, string?]>) {
  return `<dl class="facts">${values.map(([label, count, target]) => `<div><dt>${target ? `<a href="#${target}">${label}</a>` : label}</dt><dd>${count.toLocaleString("zh-CN")}</dd></div>`).join("")}</dl>`;
}

function fileFacts(sources: ReadonlyArray<readonly [string, Dataset]>) {
  return `<dl class="facts">${sources.map(([label, dataset]) => `<div><dt>${label}</dt><dd class="file">${text(dataset.name)}<small>${dataset.rows.length.toLocaleString("zh-CN")} 条记录</small></dd></div>`).join("")}</dl>`;
}

function fieldRule(field: CompareField) {
  const caption = `<strong>${text(field.left)} ↔ ${text(field.right)}</strong>`;
  const limit = field.policy && readMonetaryTolerance(field.policy.quote);
  if (field.policy && limit) {
    return `<li>${caption} · 绝对差额 ${limit.inclusive ? "≤" : "&lt;"} ${text(limit.value)} ${text(limit.unit)}<blockquote class="citation">${text(policyReference(field.policy))} · ${text(field.policy.source)}<br>${text(field.policy.quote)}</blockquote></li>`;
  }
  return `<li>${caption} · ${field.kind === "number" ? `绝对差额 ≤ ${text(field.tolerance)}` : "按文本逐字核对"}</li>`;
}

const cell = (value: unknown) => value === null || value === undefined || value === "" ? "—" : text(value);
const keyText = (key: ReconcileItem["key"]) => key?.length ? text(key.length === 1 ? key[0] : key.map(value => JSON.stringify(value)).join(" / ")) : "缺少匹配键";

function sourcesHtml(sources: ReadonlyArray<readonly [string, Dataset, number[]]>) {
  return `<dl class="row-links">${sources.map(([label, dataset, rows]) => {
    const location = worksheetRowLabel(dataset, rows);
    return `<div><dt>${label}</dt><dd>${reconcileRowNumbers(rows) || "无记录"}</dd>${location ? `<dd><small>${text(location)}</small></dd>` : ""}</div>`;
  }).join("")}</dl>`;
}

function fieldTable(label: string, headers: string[], rows: unknown[][]) {
  if (!rows.length) return "";
  return `<div class="comparison-table" role="region" aria-label="${label}" tabindex="0"><table role="table"><thead role="rowgroup"><tr role="row">${headers.map(header => `<th scope="col">${header}</th>`).join("")}</tr></thead><tbody role="rowgroup">${rows.map(([field, ...values]) => `<tr role="row"><th scope="row">${cell(field)}</th>${values.map((value, i) => `<td role="cell"><span class="cell-label" aria-hidden="true">${headers[i + 1]}</span><span class="cell-value">${cell(value)}</span></td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

function findingIdentity(item: ReconcileItem) {
  return JSON.stringify([item.key, item.leftRows, item.rightRows, item.status, item.pairing]);
}

function groupFindings<T extends { item: { status: string } }>(findings: T[]) {
  const groups = new Map<string, T[]>();
  for (const finding of findings) {
    const status = finding.item.status;
    const group = groups.get(status);
    if (group) group.push(finding);
    else groups.set(status, [finding]);
  }
  return groups;
}

function findingSections<T>(phase: string, labels: Record<string, string>, groups: ReadonlyMap<string, T[]>, render: (finding: T) => string) {
  return Object.entries(labels).map(([status, label]) => {
    const findings = groups.get(status);
    if (!findings?.length) return "";
    return `<section class="finding-group" id="${phase}-group-${status}"><h3>${label} · ${findings.length.toLocaleString("zh-CN")} 项证据</h3>${findings.map(render).join("")}</section>`;
  }).join("");
}

function initialEvidence(input: AuditInput, groups: ReadonlyMap<string, InitialFinding[]>, revisedLinks: ReadonlyMap<string, string>) {
  const { plan, left, right, notes } = input;
  const summing = plan.mode === "sum";
  const headers = ["比对字段", summing ? "基准合计" : "基准值", summing ? "初版合计" : "初版值", "差额", "判定"];
  const noteMap = new Map(notes.map(note => [note.index, note]));
  return findingSections("initial", reconciliationLabels, groups, ({ id, item, index }) => {
    const note = noteMap.get(index);
    const revisedLink = revisedLinks.get(id);
    const label = item.pairing === "remaining" ? "剩余记录待核对" : reconciliationLabels[item.status];
    const rows = item.fields.map((field, i) => {
      const column = plan.fields[i];
      const totals = field.totals;
      const invalid = totals && (totals.invalidLeft || totals.invalidRight) ?
        ` · 无效记录 ${totals.invalidLeft} 条基准 / ${totals.invalidRight} 条对照` : "";
      return [`${column.left} ↔ ${column.right}`, reconcileFieldValue(left, item, "left", column.left, i),
        reconcileFieldValue(right, item, "right", column.right, i), field.delta, reconciliationFieldLabel(field) + invalid];
    });
    return `<details class="finding"><summary>${keyText(item.key)} <span class="finding-state${item.status === "same" ? " resolved" : ""}">${label}</span>${item.pairing === "manual" ? " · 手工配对" : ""}</summary>
      <div class="finding-body" id="${id}" tabindex="-1">${sourcesHtml([["基准行", left, item.leftRows], ["初版对照行", right, item.rightRows]])}
      ${fieldTable("初版字段比对", headers, rows)}
      ${note ? `<p class="note">${reconcileNoteLabels[note.status]} · ${text(note.text)}</p>` : ""}
      ${revisedLink ? `<nav class="evidence-links" aria-label="关联证据"><a href="#${revisedLink}">查看新版复验证据</a></nav>` : ""}</div></details>`;
  });
}

function revisedEvidence(input: AuditInput, followUp: FollowUpResult, groups: ReadonlyMap<string, RevisedFinding[]>) {
  const headers = ["比对字段", ...(input.plan.mode === "sum" ? ["基准合计", "初版合计", "新版合计"] : ["基准值", "初版值", "新版值"]), "初版差额", "新版差额"];
  return findingSections("revision", followUpLabels, groups, ({ id, item, previous }) => {
    const sources = followUpSourceRows(item);
    const tone = item.status === "resolved" ? " resolved" : item.status === "ambiguous" || item.status === "absent" ? " neutral" : "";
    const fields = item.status === "ambiguous" ? [] : followUpFieldValues(item, input.left, input.right, followUp, input.plan);
    return `<details class="finding"><summary>${keyText(item.key)} <span class="finding-state${tone}">${followUpLabels[item.status]}</span></summary>
      <div class="finding-body" id="${id}" tabindex="-1"><p>${followUpRunLabel(item.before)} → ${followUpRunLabel(item.after)}</p>
      ${sourcesHtml([["基准行", input.left, sources.baseline], ["初版对照行", input.right, sources.initial], ["新版对照行", followUp.updated, sources.revision]])}
      ${fieldTable("新版字段比对", headers, fields.map(field => [field.label, field.base, field.before, field.after, field.beforeDelta, field.afterDelta]))}
      ${previous.length ? `<nav class="evidence-links" aria-label="关联证据">${previous.map(finding => {
        const { leftRows, rightRows } = finding.item;
        const position = leftRows.length ? `基准第 ${leftRows[0] + 1} 条` : `初版对照第 ${rightRows[0] + 1} 条`;
        return `<a href="#${finding.id}">查看初版证据${previous.length > 1 ? ` · ${position}` : ""}</a>`;
      }).join("")}</nav>` : ""}</div></details>`;
  });
}

export function reconciliationReportHtml(input: AuditInput) {
  const { left, right, plan, report, notes, followUp } = input;
  const summing = plan.mode === "sum";
  const title = followUp ? "对账与复验核验报告" : "对账核验报告";
  const fileSources: [string, Dataset][] = [["基准表", left], ["初版对照表", right]];
  if (followUp) fileSources.push(["新版对照表", followUp.updated]);
  const initial = report.items.flatMap((item, index) => {
    const split = summing && (item.leftRows.length > 1 || item.rightRows.length > 1);
    return item.status === "same" && item.pairing !== "manual" && !split ? [] : [{ id: `initial-evidence-${index + 1}`, item, index }];
  });
  const initialGroups = groupFindings(initial);
  const initialByIdentity = new Map(initial.map(finding => [findingIdentity(finding.item), finding]));
  const revisedLinks = new Map<string, string>();
  const revised = followUp?.items.map((item, index) => {
    const id = `revision-evidence-${index + 1}`;
    const previous = item.before.flatMap(before => {
      const finding = initialByIdentity.get(findingIdentity(before));
      if (!finding) return [];
      revisedLinks.set(finding.id, id);
      return [finding];
    });
    return { id, item, previous };
  }) ?? [];
  const revisedGroups = groupFindings(revised);
  const initialStats = Object.entries(reconciliationLabels).filter(([key]) => !summing || key !== "duplicate")
    .map(([key, label]) => [label, report.counts[key as keyof typeof report.counts], initialGroups.has(key) ? `initial-group-${key}` : undefined] as const);
  const revisionStats = Object.entries(followUpLabels).map(([key, label]) =>
    [label, followUp?.counts[key as keyof FollowUpResult["counts"]] ?? 0, revisedGroups.has(key) ? `revision-group-${key}` : undefined] as const);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <title>${title} · 数问 DataPilot</title><style>${styles}</style></head><body><main>
    <header><p class="product">数问 DataPilot</p><h1>${title}</h1><p>生成于 ${text(new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }))}（北京时间）</p>
    <nav class="section-links" aria-label="报告目录"><a href="#sources">数据与口径</a><a href="#initial">初版对账</a>${followUp ? '<a href="#revision">新版复验</a>' : ""}</nav></header>
    <section id="sources"><h2>数据与口径</h2>${fileFacts(fileSources)}
    <p>${summing ? "按编号汇总核对。" : ""}匹配字段 ${plan.keys.map(pair => `${text(pair.left)} ↔ ${text(pair.right)}`).join(" · ")}。${plan.trimKeys ? "去除匹配键前后空白。" : "保留匹配键的原始字符。"}</p>
    <ul class="rules">${plan.fields.map(fieldRule).join("")}</ul>
    <p class="muted">金额差额为对照值减基准值。记录序号从各表第一条数据起算。直接导入的 Excel 记录同时标出工作表原始行号。</p></section>
    <section id="initial"><h2>初版对账</h2><p>${summing ? "已匹配编号" : "一对一核对"} ${report.pairedCount.toLocaleString("zh-CN")} 项${notes.length ? ` · ${notes.length.toLocaleString("zh-CN")} 项人工复核记录` : ""}</p>${stats(initialStats)}
    <p class="muted">${summing ? "明细包含异常编号和多笔汇总项。" : "明细包含异常记录和手工配对项。"}可点击概况中的判定跳到对应明细，也可用浏览器查找编号。</p>
    ${initialEvidence(input, initialGroups, revisedLinks) || "<p>当前没有待核验的明细。</p>"}</section>
    ${followUp ? `<section id="revision"><h2>新版复验</h2><p>用初版匹配规则复算新版对照表。</p>${stats(revisionStats)}
    <p class="muted">${summing ? "沿用原汇总规则比较两版合计，缺键记录需单独核对。" : "重复编号、缺键及原手工配对项需单独核对。"}原表记录序号按各自的文件列出。</p>
    ${revisedEvidence(input, followUp, revisedGroups) || "<p>新旧两次均通过核对，暂无需要追踪的记录。</p>"}</section>` : ""}
    <footer>报告包含匹配编号、比对字段和人工复核说明。完整数据与可复算规则可通过对账复核包交接。</footer>
    </main></body></html>`;
}
