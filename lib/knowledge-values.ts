type ValueKind = "quantity" | "version" | "date" | "clock";
type Bound = "lte" | "gte" | "lt" | "gt" | "approx";
type ClockRole = "start" | "end" | "active-range";
export type KnowledgeValue = { text: string; kind: ValueKind; value: string; unit: string; bound?: Bound; clockRole?: ClockRole };

const digits: Record<string, string> = { 零: "0", 〇: "0", 一: "1", 二: "2", 两: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9" };
const multiples: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000, 亿: 100000000 };
const units: Record<string, string> = {
  个工作日: "工作日", 工作天: "工作日", 工作日: "工作日", 天: "日", 日: "日",
  小时: "小时", 分钟: "分钟", 秒钟: "秒", 秒: "秒", 个月: "月", 月: "月", 年: "年",
  亿元: "元", 万元: "元", 千元: "元", 元: "元", CNY: "元", RMB: "元", 美元: "美元", USD: "美元", "%": "%", 人次: "人次", 人: "人",
  件: "件", 次: "次", 条: "条", 页: "页", 份: "份", 个: "个", 行: "行", 列: "列",
};
const arabic = "[+−-]?(?:(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?|\\.\\d+)";
const chinese = "负?[零〇一二两三四五六七八九十百千万亿]+(?:点[零〇一二两三四五六七八九]+)?";
const versionName = "(?:\\d+(?:[.-]\\d+){0,3}|[零〇一二两三四五六七八九十百千万亿]+)";
const amount = `(?:${arabic}|${chinese})`;
const unit = Object.keys(units).sort((a, b) => b.length - a.length).join("|");
const clock = "(?:(?:[01]?\\d|2[0-3]):[0-5]\\d|24:00)";
const valuePattern = new RegExp([
  `(?<version>(?:版本\\s*(?:为\\s*)?|\\bv\\s*)${versionName}|(?:第\\s*)?${versionName}\\s*(?:年)?版)`,
  "(?<date>\\d{4}\\s*[-/年]\\s*\\d{1,2}\\s*[-/月]\\s*\\d{1,2}日?)",
  `(?<![\\d:])(?<clockStart>${clock})\\s*(?:至|到|[~–—−-])\\s*(?<clockEnd>${clock})(?![\\d:])`,
  `(?<![\\d:])(?<clock>${clock})(?![\\d:])`,
  `百分之\\s*(?<percent>${amount})`,
  `(?<currency>人民币|RMB|CNY|USD|[¥$])\\s*(?<money>${arabic})(?:\\s*(?<currencyUnit>亿元|万元|千元|元|美元))?`,
  `(?<start>${amount})\\s*(?:至|到|[~～–—-])\\s*(?<end>${amount})\\s*(?<rangeUnit>${unit})`,
  `(?<number>${amount})\\s*(?<unit>${unit})`,
  `(?<![a-z0-9_.])(?<bare>${arabic})(?![a-z0-9_.])`,
].join("|"), "giu");
const prefixBounds: [RegExp, Bound][] = [
  [/(?:不(?:得|可|能)?超过|不高于|不大于|小于(?:或)?等于|至多|最多|上限(?:为|是)?|≤|<=)\s*$/u, "lte"],
  [/(?:不低于|不少于|不小于|大于(?:或)?等于|至少|最低|下限(?:为|是)?|≥|>=)\s*$/u, "gte"],
  [/(?:低于|少于|小于|不足|<)\s*$/u, "lt"],
  [/(?:超过|高于|大于|多于|>)\s*$/u, "gt"],
  [/(?:大约|约为|约)\s*$/u, "approx"],
];
const suffixBounds: [RegExp, Bound][] = [
  [/^\s*(?:以内|之内|及以下|以下|内(?![部容置]))/u, "lte"],
  [/^\s*(?:及以上|以上)/u, "gte"],
  [/^\s*左右/u, "approx"],
];

function quantityBound(text: string, start: number, end: number): Bound | undefined {
  const before = text.slice(Math.max(0, start - 16), start).replace(/(?:人民币|RMB|CNY)\s*$/iu, "");
  const after = text.slice(end, end + 6);
  return prefixBounds.find(([pattern]) => pattern.test(before))?.[1]
    ?? suffixBounds.find(([pattern]) => pattern.test(after))?.[1];
}

function clockRole(text: string, start: number, end: number, range: boolean): ClockRole | undefined {
  const before = text.slice(Math.max(0, start - 20), start).trim();
  const after = text.slice(end, end + 12).trim();
  if (range) return /(?:开放|营业|服务)(?:时间|时段|区间)?(?:为|是|从|：|:)?$/u.test(before) &&
    !/(?:暂停|停止|不|未)开放|休馆|闭馆|停业/u.test(before) ? "active-range" : undefined;
  if (/(?:闭馆|关门|关闭|截止|结束|停止)(?:时间)?(?:为|是|在|：|:)?$/u.test(before) ||
    /^(?:时|即)?(?:闭馆|关门|关闭|截止|结束|停止)/u.test(after)) return "end";
  if (/(?:开馆|开门|开始|启用)(?:时间)?(?:为|是|在|：|:)?$/u.test(before) ||
    /^(?:时|即|起)?(?:开馆|开门|开始|启用)/u.test(after)) return "start";
}

function clockBound(text: string, start: number, end: number): Bound | undefined {
  const before = text.slice(Math.max(0, start - 12), start).trim();
  const after = text.slice(end, end + 5).trim();
  if (/(?:最晚|最迟|不晚于)$/u.test(before)) return "lte";
  if (/(?:最早|不早于)$/u.test(before)) return "gte";
  if (/^(?:之前|以前|前(?!往|置|者|台|期))/u.test(after)) return "lt";
  if (/^(?:之后|以后|后(?!台|者|果|续|期))/u.test(after)) return "gt";
}

function chineseInteger(text: string) {
  const characters = [...text];
  if (characters.every(character => Object.hasOwn(digits, character))) return characters.map(character => digits[character]).join("");
  let total = 0, group = 0, pending: number | null = null;
  for (const character of characters) {
    const factor = multiples[character];
    if (!factor) { pending = Number(digits[character]); continue; }
    if (factor < 10000) group += (pending ?? 1) * factor;
    else { total += (group + (pending ?? 0) || 1) * factor; group = 0; }
    pending = null;
  }
  const result = total + group + (pending ?? 0);
  return Number.isSafeInteger(result) ? String(result) : null;
}

function canonicalNumber(input: string, scale = 0) {
  const negative = /^[-−负]/u.test(input);
  const positive = input.replace(/^[+−负-]/u, "").replace(/,/g, "");
  const [integer, fraction = ""] = positive.split(/[.点]/u);
  const whole = /^\d*$/u.test(integer) ? integer || "0" : chineseInteger(integer);
  if (whole === null) return null;
  const tail = /^\d*$/u.test(fraction) ? fraction : [...fraction].map(character => digits[character]).join("");
  const raw = (whole + tail).padEnd(whole.length + scale, "0");
  const split = whole.length + scale;
  const left = raw.slice(0, split).replace(/^0+(?=\d)/u, "");
  const right = raw.slice(split).replace(/0+$/, "");
  const value = left + (right ? `.${right}` : "");
  return negative && value !== "0" ? `-${value}` : value;
}

export function normalizeKnowledgeVersion(value: string) {
  const clean = value.normalize("NFKC").trim().replace(/^(?:版本\s*(?:为)?|第|v)\s*/iu, "").replace(/\s*(?:年)?版$/u, "");
  return /^[零〇一二两三四五六七八九十百千万亿]+$/u.test(clean) ? chineseInteger(clean) ?? clean : clean;
}

export function extractKnowledgeValues(text: string): KnowledgeValue[] {
  const normalized = text.normalize("NFKC");
  const matches = normalized.matchAll(valuePattern);
  const values: KnowledgeValue[] = [];
  for (const match of matches) {
    const groups = match.groups ?? {};
    const text = match[0];
    if (groups.version) {
      values.push({ text, kind: "version", value: normalizeKnowledgeVersion(groups.version), unit: "" });
    } else if (groups.date) {
      const [year, month, day] = groups.date.match(/\d+/gu) ?? [];
      values.push({ text, kind: "date", value: `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`, unit: "" });
    } else if (groups.clock || groups.clockStart) {
      const endpoints = groups.clock ? [groups.clock] : [groups.clockStart, groups.clockEnd];
      const value = endpoints.map(time => time.padStart(5, "0")).join("~");
      const role = clockRole(normalized, match.index, match.index + text.length, endpoints.length > 1);
      const bound = groups.clock ? clockBound(normalized, match.index, match.index + text.length) : undefined;
      values.push({ text, kind: "clock", value, unit: "", ...(role ? { clockRole: role } : {}), ...(bound ? { bound } : {}) });
    } else {
      const currency = groups.currency?.toUpperCase();
      const selectedUnit = groups.rangeUnit ?? groups.unit?.toUpperCase() ?? groups.currencyUnit ?? (currency === "$" || currency === "USD" ? "美元" : currency ? "元" : groups.percent ? "%" : "");
      const scale = selectedUnit === "万元" ? 4 : selectedUnit === "亿元" ? 8 : selectedUnit === "千元" ? 3 : 0;
      const number = canonicalNumber(groups.start ?? groups.number ?? groups.money ?? groups.percent ?? groups.bare, scale);
      const end = groups.end ? canonicalNumber(groups.end, scale) : undefined;
      const value = number === null || end === null ? text : end === undefined ? number : `${number}~${end}`;
      const bound = quantityBound(normalized, match.index, match.index + text.length);
      values.push({ text, kind: "quantity", value, unit: units[selectedUnit] ?? selectedUnit, ...(bound ? { bound } : {}) });
    }
  }
  return values;
}

function clockMatches(claim: KnowledgeValue, source: KnowledgeValue) {
  if (claim.bound !== source.bound) return false;
  const [start, end] = source.value.split("~");
  if (!end || claim.value.includes("~")) return claim.value === source.value &&
    (!claim.clockRole || claim.clockRole === source.clockRole);
  if (!claim.clockRole) return claim.value === start || claim.value === end;
  if (source.clockRole !== "active-range") return false;
  return claim.value === (claim.clockRole === "start" ? start : end);
}

export function matchesKnowledgeValues(claim: KnowledgeValue[], quote: string, version: string) {
  const original = extractKnowledgeValues(quote);
  return claim.every(value => {
    if (value.kind === "version") return value.value === normalizeKnowledgeVersion(version);
    if (value.kind === "clock") return original.some(source => source.kind === "clock" && clockMatches(value, source));
    return original.some(source => source.kind === value.kind && source.value === value.value && source.bound === value.bound && (!value.unit || source.unit === value.unit));
  });
}
