import { validateFilters, type FilterClause, type Profile } from "./data-engine";
import { validDay, type Period } from "./diagnostics";
import { validateWorkflowPlan, type WorkflowPlan } from "./workbench";
import { terms } from "./knowledge";

type WorkflowContext = { date: string; current: Period; previous: Period };
type WorkflowInput = { question: string; profile: Profile; filters: FilterClause[]; contexts: WorkflowContext[] };
type WorkflowScope = Partial<Pick<WorkflowPlan, "date" | "metric" | "dimensions" | "current" | "previous">>;
type Field = Profile["fields"][number];

export class WorkflowIntentError extends Error {}

const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase();
const names = (field: Field) => [field.name, ...(field.aliases ?? [])].map(normalize).filter(Boolean);
const dimensionTerms = [
  ["地区", "区域", "地域", "销售地区", "销售区域", "成交地区", "成交区域", "交易地区", "交易区域", "region"],
  ["品类", "产品类别", "商品类别", "产品种类", "商品种类", "产品分类", "商品分类", "category", "product_category"],
  ["渠道", "销售渠道", "成交渠道", "交易渠道", "购买渠道", "channel", "sales_channel"],
  ["结算工具", "支付方式", "付款方式"],
  ["库存点", "仓库", "库存地点"],
  ["归口", "经费归口", "费用承担部门"],
  ["经办", "经办人", "实际经办人"],
  ["审核人", "审批人", "批准人"],
  ["获款方", "收款方", "收款人"],
  ["核算类别", "会计科目", "费用科目"],
];
const dimensionPhrases: ReadonlyArray<readonly [number, RegExp]> = [
  [0, /^(?:卖到|销往)(?:哪|什么)(?:个)?(?:地方|地区|区域)$/u],
  [1, /^(?:卖的|销售的)?(?:东西|商品|产品)(?:属于|是)(?:哪|什么)(?:一)?(?:种|类)(?:类别)?$/u],
  [2, /^(?:买家|顾客|客户|用户)?(?:是)?(?:从|通过|经由)(?:哪(?:里|个途径|种方式)|什么(?:方式|途径))(?:买(?:的)?|购买|下单)$/u],
  [3, /^(?:买家|顾客|客户|用户|对方)?(?:是)?(?:用|通过)?(?:怎么|什么)(?:方式)?(?:付钱|付账|付款|支付|付的钱)$/u],
  [4, /^(?:货|货物|商品|库存)(?:都)?(?:放|存放|存)(?:在)?(?:哪|哪里|什么地方)$/u],
  [5, /^(?:这笔钱|这笔费用|费用|经费)(?:由)?(?:谁|哪个部门)(?:来)?(?:承担|负责承担)$/u],
  [6, /^(?:到底)?(?:是)?(?:哪个人|谁)(?:去|来|实际)?(?:办|经办|办理)(?:的)?$/u],
  [7, /^(?:是谁|谁|哪个人)(?:同意|批准|审核)(?:给钱|付款|报销)$/u],
  [8, /^(?:钱|款项|报销款)(?:最终|最后)?(?:打给|付给|转给)(?:谁|哪个人|哪个单位)$/u],
  [9, /^(?:记到|计入|归入)(?:哪(?:本|个|一项)?|什么)(?:费用账|科目|费用科目)$/u],
];
const groupSeparator = /\s*(?:、|以及|和|与|及|\/)\s*/u;
const leadingGroupSeparator = /^\s*(?:、|以及|和|与|及|\/)\s*/u;

function splitGroupNames(phrase: string, fields: Field[]) {
  const fieldNames = [...new Set(fields.flatMap(names))].sort((a, b) => b.length - a.length);
  const parts: string[] = [];
  let remaining = phrase.normalize("NFKC").trim();
  while (remaining) {
    const lower = remaining.toLowerCase();
    // A known name can itself contain a list separator such as “和” or “/”.
    const known = fieldNames.find(name => lower.startsWith(name) &&
      (name.length === remaining.length || leadingGroupSeparator.test(remaining.slice(name.length))));
    const end = known?.length ?? remaining.search(groupSeparator);
    if (end < 0) {
      parts.push(remaining);
      break;
    }
    parts.push(remaining.slice(0, end).trim());
    const tail = remaining.slice(end);
    remaining = tail.replace(leadingGroupSeparator, "");
    if (tail && !remaining) parts.push("");
  }
  return parts;
}

function mentionedFields(question: string, fields: Field[]) {
  const matches = fields.flatMap(field => names(field).flatMap(name => {
    const at = question.indexOf(name);
    if (at < 0) return [];
    const end = at + name.length;
    if (/^[a-z0-9_]+$/i.test(name) && /[a-z0-9_]/i.test(question[at - 1] ?? "")) return [];
    if (/^[a-z0-9_]+$/i.test(name) && /[a-z0-9_]/i.test(question[end] ?? "")) return [];
    return [{ field, at, end }];
  }));
  return [...new Set(matches.filter(match => !matches.some(other => other.at <= match.at && other.end >= match.end &&
    other.end - other.at > match.end - match.at)).map(match => match.field))];
}

export function workflowDimensionBindings(question: string, fields: Field[]) {
  const phrase = /(?:按照|按)\s*([^,，。!?！？;；\n]+?)(?=\s*(?:拆解|分解|分组|对比|分析|统计|[,，。!?！？;；\n]|$))/u.exec(question)?.[1];
  return phrase ? bindDimensionPhrase(phrase, fields) : [];
}

function bindDimensionPhrase(phrase: string, fields: Field[]) {
  const complete = fields.filter(field => names(field).includes(normalize(phrase)));
  if (complete.length) return [{ phrase: phrase.trim(), fields: complete.map(field => field.name), byTerm: false }];
  return splitGroupNames(phrase, fields).map((part) => {
    const text = normalize(part);
    const exact = fields.filter(field => names(field).includes(text));
    const matchedPhrase = dimensionPhrases.find(([, pattern]) => pattern.test(text));
    const family = dimensionTerms.find(terms => terms.includes(text)) ?? (matchedPhrase ? dimensionTerms[matchedPhrase[0]] : undefined);
    const byTerm = exact.length === 0 && !!family;
    const matched = byTerm ? fields.filter(field => family.includes(normalize(field.name))) : exact;
    return { phrase: part.trim(), fields: matched.map(field => field.name), byTerm };
  });
}

export function workflowDimensionHints(groups: string[], fields: Field[]) {
  return groups.flatMap(phrase => {
    const query = new Set(terms(phrase));
    const ranked = fields.map(field => {
      const dictionary = [field.name, field.description, ...(field.aliases ?? [])].filter(Boolean).join(" ");
      const matched = [...new Set(terms(dictionary))].filter(term => query.has(term));
      return { field: field.name, matched };
    }).sort((a, b) => b.matched.length - a.matched.length);
    const best = ranked[0];
    return best && best.matched.length >= 2 && best.matched.length > (ranked[1]?.matched.length ?? 0)
      ? [{ phrase, ...best }]
      : [];
  });
}

function explicitDimensions(question: string, fields: Field[], leaveUnresolved = false) {
  const bindings = workflowDimensionBindings(question, fields);
  return dimensionsFromBindings(bindings, leaveUnresolved);
}

function dimensionsFromBindings(bindings: ReturnType<typeof bindDimensionPhrase>, leaveUnresolved = false) {
  if (!bindings.length) return;
  if (bindings.every(binding => binding.fields.length === 1)) {
    const dimensions = [...new Set(bindings.map(binding => binding.fields[0]))];
    if (dimensions.length !== bindings.length)
      throw new WorkflowIntentError("分组需要对应不同的实际字段。");
    if (dimensions.length > 3) throw new WorkflowIntentError("请选择最多三个分解维度。");
    return dimensions;
  }
  if (!leaveUnresolved && (bindings.some(binding => binding.fields.length > 1) || (bindings.length > 1 && bindings.some(binding => binding.fields.length))))
    throw new WorkflowIntentError("有分解维度未对应到唯一字段，请使用字段全名。");
}

type CalendarPoint = { year: number; month: number; day?: number; before: string };
const calendarToken = /(?:(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?|(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?|(\d{1,2})\s*[日号])/gu;
const monthDate = (year: number, month: number) => `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
const dayDate = (year: number, month: number, day: number) => `${monthDate(year, month)}-${String(day).padStart(2, "0")}`;

function monthEnd(year: number, month: number) {
  const date = new Date(`${monthDate(year, month)}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return date.toISOString().slice(0, 10);
}

function explicitPeriods(question: string, context?: WorkflowContext) {
  let year = Number(context?.current.end.slice(0, 4)), month = 0, end = 0;
  const points: CalendarPoint[] = [];
  for (const match of question.matchAll(calendarToken)) {
    const [, yearCn, monthCn, dayCn, yearIso, monthIso, dayIso, dayOnly] = match;
    const before = question.slice(end, match.index).trim();
    end = match.index + match[0].length;
    const yearToken = yearCn ?? yearIso;
    const monthToken = monthCn ?? monthIso;
    const dayToken = dayCn ?? dayIso ?? dayOnly;
    if (yearToken) year = Number(yearToken);
    if (monthToken) month = Number(monthToken);
    const day = dayToken === undefined ? undefined : Number(dayToken);
    if (!monthToken && !month) return;
    if (!month || month > 12 || (day !== undefined && (day < 1 || day > 31)))
      throw new WorkflowIntentError("问题里的日期无效，请检查月份和日期。");
    if (!year) return;
    if (!validDay(dayDate(year, month, day ?? 1))) throw new WorkflowIntentError("问题里的日期无效，请核对日历。");
    points.push({ year, month, day, before });
  }
  const range = /^(?:至|到|[-–—~～])$/u;
  const comparison = /^(?:和|及|与|、|对比|相比(?:于)?|比较|比|较|[,，、:]?\s*(?:本期|基期|上期)[:：]?)$/u;
  const at = (date: CalendarPoint) => dayDate(date.year, date.month, date.day ?? 1);
  const monthPeriod = (date: CalendarPoint): Period => ({ start: at(date), end: monthEnd(date.year, date.month) });
  let current: Period, previous: Period;
  if (points.length === 2 && points.every(point => point.day === undefined) && comparison.test(points[1].before)) {
    [current, previous] = points.map(monthPeriod);
  } else if (points.length === 4 && points.every(point => point.day !== undefined) &&
    range.test(points[1].before) && comparison.test(points[2].before) && range.test(points[3].before)) {
    current = { start: at(points[0]), end: at(points[1]) };
    previous = { start: at(points[2]), end: at(points[3]) };
  } else return;
  const secondStart = points[points.length / 2];
  if (/本期/u.test(secondStart.before) || /(?:基期|上期)[:：]?$/u.test(points[0].before)) [current, previous] = [previous, current];
  if (current.start > current.end || previous.start > previous.end || (current.start <= previous.end && previous.start <= current.end))
    throw new WorkflowIntentError("两个周期应各自有效且不重叠，请重新指定起止日。");
  return { current, previous };
}

export function resolveWorkflowScope({ question, profile, filters, contexts }: WorkflowInput, { leaveUnresolvedDimensions = false } = {}): WorkflowScope {
  const text = normalize(question);
  validateFilters(filters, profile.fields);
  if (/预测|回归|相关系数|证明.*因果|执行代码|任意sql|利润率|客单价|比率|占比|均值|平均/u.test(text))
    throw new WorkflowIntentError("周期诊断支持合计指标。比率、客单价与平均值可在业务诊断或单步分析中核算。");
  const requestedFilters = [...text.matchAll(/(只看|仅看|仅限|排除|剔除)\s*([^,，。;；!?！？\n]+)/gu)];
  if (requestedFilters.some(([, action, value]) => action === "排除" || action === "剔除" ||
    !filters.some(filter => filter.operator === "eq" && normalize(filter.value) === normalize(value))))
    throw new WorkflowIntentError("分析范围请先在工作台的全局筛选中设置，生成计划时可写「保留当前筛选」。");
  if (contexts.some(context => profile.fields.find(field => field.name === context.date)?.type !== "date"))
    throw new WorkflowIntentError("日期上下文与字段不匹配。");
  const mentioned = mentionedFields(text, profile.fields);
  const metricFields = mentioned.filter(field => field.type === "number");
  if (metricFields.length > 1) throw new WorkflowIntentError("一次周期诊断核对一个合计指标，请明确要比较的字段。");
  const dateFields = mentioned.filter(field => field.type === "date");
  const context = dateFields.length === 1 ? contexts.find(item => item.date === dateFields[0].name) : dateFields.length === 0 && contexts.length === 1 ? contexts[0] : undefined;
  const date = dateFields.length === 1 ? dateFields[0].name : context?.date;
  const dimensions = explicitDimensions(text, profile.fields.filter(field => field.type === "text"), leaveUnresolvedDimensions);
  const datedScope = explicitPeriods(text, context);
  const otherPeriod = /\d{4}\s*[-/年]|\d{1,2}\s*[月日号]|今年|去年|上年|明年|下月|季度|同比|同期|本周|上周|上旬|中旬|下旬|过去|近\s*\d+/u.test(text);
  const periods = datedScope ?? (!otherPeriod && context ? { current: context.current, previous: context.previous } : undefined);
  return {
    ...(date ? { date } : {}),
    ...(metricFields[0] ? { metric: metricFields[0].name } : {}),
    ...(dimensions ? { dimensions } : {}),
    ...periods,
  };
}

export function localDimensionDraft(input: WorkflowInput): WorkflowPlan | null {
  const { date, metric, current, previous, dimensions } = resolveWorkflowScope(input, { leaveUnresolvedDimensions: true });
  if (!date || !metric || !current || !previous || dimensions) return null;
  if (!input.profile.fields.some(field => field.type === "text")) return null;
  return { title: workflowTitle(metric), date, metric, current, previous, dimensions: [], knowledgeIds: [] };
}

export function suggestChangeBreakdown(input: WorkflowInput): WorkflowPlan | null {
  const question = normalize(input.question).replace(/[。!?！？]+$/u, "").trim();
  const metricPhrase = /^(?:为什么|为何)?\s*(?:最新月份(?:与上月相比)?的?)?\s*([^，。!?！？;；\n]+?)\s*(?:为什么|为何)?\s*(?:下降|减少|下滑|增加|增长|上涨|变动|变化)(?:了)?$/u.exec(question)?.[1]?.trim();
  if (!metricPhrase || /本月|这个月|今年|去年/u.test(metricPhrase)) return null;
  const fields = input.profile.fields.filter(field => field.type === "number");
  const matching = fields.filter(field => names(field).includes(metricPhrase) || names(field).includes(metricPhrase.replace(/\s*合计$/u, "")));
  if (matching.length !== 1 || input.contexts.length !== 1) return null;
  const scope = resolveWorkflowScope(input);
  if (!scope.current || !scope.previous || !scope.date || scope.metric !== matching[0].name) return null;
  // Prefer columns that split the table into a usable number of groups, and skip row identifiers.
  const dimensions = input.profile.fields.filter(field =>
    field.type === "text" && field.unique >= 2 && field.unique <= 30 &&
    field.missing * 2 <= input.profile.rowCount &&
    !/(?:编号|单号|流水号|序号|标识|(?:^|_)id$)/iu.test(field.name),
  ).slice(0, 3).map(field => field.name);
  if (!dimensions.length) return null;
  return validateWorkflowPlan({ ...scope, dimensions, title: workflowTitle(matching[0].name), knowledgeIds: [] }, input.profile);
}

export function localWorkflowPlan(input: WorkflowInput): WorkflowPlan {
  const scope = resolveWorkflowScope(input);
  const missing = [!scope.date && "日期字段", !scope.metric && "合计指标", !scope.dimensions && "分解维度", !scope.current && "本期与基期"].filter(Boolean);
  if (missing.length) throw new WorkflowIntentError(`请补充${missing.join("、")}。可输入「比较最新月份和上月的销售额，按地区和渠道拆解」。`);
  return validateWorkflowPlan({ ...scope, title: workflowTitle(scope.metric!), knowledgeIds: [] }, input.profile);
}

export function workflowTitle(metric: string) {
  return `${metric.slice(0, 90)} · 周期比较`;
}

function priorYearDay(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  const last = Number(monthEnd(year - 1, month).slice(-2));
  return dayDate(year - 1, month, Math.min(day, last));
}

// Inclusive calendar ranges, kept in UTC to avoid timezone and DST shifts.
export function alignmentWindow(plan: Pick<WorkflowPlan, "current" | "previous">) {
  const day = 86_400_000;
  const length = (period: WorkflowPlan["current"]) =>
    (Date.parse(period.end) - Date.parse(period.start)) / day + 1;
  const before = length(plan.previous);
  const now = length(plan.current);
  const days = Math.min(before, now);
  if (!Number.isInteger(days) || days < 1 || before === now) return null;
  const trim = ({ start }: WorkflowPlan["current"]) => ({
    start,
    end: new Date(Date.parse(start) + (days - 1) * day).toISOString().slice(0, 10),
  });
  return { before, now, days, previous: trim(plan.previous), current: trim(plan.current) };
}

export function continueWorkflow(previous: WorkflowPlan, instruction: string, profile: Profile): WorkflowPlan {
  const plan = validateWorkflowPlan(previous, profile);
  const text = normalize(instruction).replace(/[。!?！？]+$/u, "").trim();
  const groupCommand = /^(改按|换成按|再加上|加上)\s*(.+)$/u.exec(text);
  const metricCommand = /^(?:指标换成|指标改为|改看)\s*(.+)$/u.exec(text);
  const periodCommand = /^(?:周期改为|比较周期改为)\s*(.+)$/u.exec(text);
  if (groupCommand) {
    const phrase = groupCommand[2].replace(/\s*(?:分解|拆解|分组)$/u, "").trim();
    const fields = profile.fields.filter(field => field.type === "text");
    const dimensions = dimensionsFromBindings(bindDimensionPhrase(phrase, fields));
    if (!dimensions)
      throw new WorkflowIntentError("请填写分组字段全名，也可在计划里直接勾选。");
    plan.dimensions = groupCommand[1].endsWith("按") ? dimensions : [...new Set([...plan.dimensions, ...dimensions])];
    if (plan.dimensions.length > 3) throw new WorkflowIntentError("请选择最多三个分解维度。");
    delete plan.groupConfirmations;
  } else if (metricCommand) {
    const fieldName = metricCommand[1].replace(/\s*合计$/u, "").trim();
    const fields = profile.fields.filter(field => field.type === "number");
    const exact = fields.find(field => normalize(field.name) === normalize(metricCommand[1])) ??
      fields.find(field => normalize(field.name) === fieldName);
    const matches = fields.filter(field => names(field).includes(fieldName));
    const next = exact ?? (matches.length === 1 ? matches[0] : undefined);
    if (!next) throw new WorkflowIntentError("请填写唯一的合计指标字段全名。");
    plan.metric = next.name;
  } else if (/^(?:(?:和|与)去年同期(?:比较|对比)?|改为同比|比较去年同期)$/u.test(text)) {
    plan.previous = { start: priorYearDay(plan.current.start), end: priorYearDay(plan.current.end) };
  } else if (/^(?:对齐天数|按相同天数比较|对齐周期天数)$/u.test(text)) {
    const aligned = alignmentWindow(plan);
    if (!aligned) throw new WorkflowIntentError("两个周期已经等长，无需调整。");
    plan.previous = aligned.previous;
    plan.current = aligned.current;
  } else if (periodCommand) {
    const expression = periodCommand[1];
    if (!/^[\d年月日号\s\/\-至到–—~～和及与、对比相于较本期基上:,，：]+$/u.test(expression) ||
        !/^(?:本期\s*[:：]?\s*|基期\s*[:：]?\s*|上期\s*[:：]?\s*)?\d{4}\s*[-/年]/u.test(expression) ||
        !/[月日号\d]$/u.test(expression))
      throw new WorkflowIntentError("请填写两段完整日期，或填写「改为同比」。");
    const periods = explicitPeriods(expression);
    if (!periods) throw new WorkflowIntentError("请填写两段完整日期，或填写「改为同比」。");
    Object.assign(plan, periods);
  } else if (/只看|仅限|筛选|排除|剔除|过滤/u.test(text)) {
    throw new WorkflowIntentError("请在工作台的联动筛选中修改记录范围，再执行当前计划。");
  } else {
    throw new WorkflowIntentError("可输入「改按地区」「改看利润」或「改为同比」，也可直接编辑计划。");
  }
  if (plan.metric === previous.metric && plan.dimensions.join("\0") === previous.dimensions.join("\0") &&
      JSON.stringify([plan.current, plan.previous]) === JSON.stringify([previous.current, previous.previous]))
    throw new WorkflowIntentError("当前计划已使用这个口径。");
  plan.title = workflowTitle(plan.metric);
  plan.knowledgeIds = [];
  return validateWorkflowPlan(plan, profile);
}
