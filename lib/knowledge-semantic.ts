import type { Snippet } from "./knowledge";

export const SEMANTIC_MODEL = "bge-small-zh-v1.5";
export const MAX_SEMANTIC_PASSAGES = 256;
export const MAX_SEMANTIC_QUESTION = 480;
export const MAX_QUESTION_PARTS = 4;
export type SemanticMatch = { id: string; similarity: number };
export type SemanticPart = { question: string; matches: SemanticMatch[] };
export type SemanticColumn = { id: string; description?: string; aliases?: string[] };
export type SemanticRequest =
  | { kind: "knowledge"; question: string; passages: Snippet[] }
  | { kind: "fields"; phrases: string[]; columns: SemanticColumn[] };

export function semanticColumnText({ id, description, aliases }: SemanticColumn) {
  return [id, description, ...aliases ?? []].filter(Boolean).join("\n");
}

export function splitKnowledgeQuestion(question: string): string[] {
  const full = question.trim();
  if (!full) return [];
  // Keep conditions, decimals, version labels and URL query strings inside their original question.
  if (/https?:\/\/[^\s]*[?;]/iu.test(full)) return [full];
  const parts = (full.match(/[^?？;；\r\n]+[?？]?/gu) ?? []).map(part => part.trim()).filter(Boolean);
  const isQuestion = (part: string) => part.length >= 4 &&
    (/[?？]$/u.test(part) || /多少|多久|多长|几点|什么|怎么|如何|是否|能否|哪里|哪[个种天些一]|可不可以|能不能|吗$/u.test(part));
  const refersBack = parts.slice(1).some(part => /^(?:它|这条|这一项|那这|上述|有没有限制[?？]?$|可以吗[?？]?$)/u.test(part));
  return parts.length > 1 && parts.length <= MAX_QUESTION_PARTS && !refersBack && parts.every(isQuestion) ? parts : [full];
}

export function semanticQuestion(question: string) {
  return `为这个句子生成表示以用于检索相关文章：${question.trim().normalize("NFKC")}`;
}

export function semanticPassage(passage: Snippet) {
  return [passage.title, passage.section, passage.text].filter(Boolean).join("\n");
}

type AnswerShape = "phone" | "clock" | "duration" | "length" | "money" | "count" | "formula" | "role";

function answerShape(question: string): AnswerShape | undefined {
  const text = question.normalize("NFKC");
  if (/(?:电话号码|手机号|联系电话).{0,8}(?:是多少|是什么|后[几一二三四五六七八九十\d]位)|电话.{0,12}(?:哪个|什么)(?:具体)?号码/u.test(text)) return "phone";
  if (/(?:几|多少)(?:厘米|毫米|公里|米)(?![饭粉线])|哪(?:一)?条边.{0,8}(?:长|尺寸|大小)/u.test(text)) return "length";
  // A stated measurement or distance threshold also needs a literal measurement in the evidence.
  if (/(?:距离|长度|尺寸|直径|半径|超出|超过|以内|以外|以上|以下)/u.test(text) && valuePatterns.length.test(text)) return "length";
  // A per-order average asks for a definition, not a literal price in a handbook.
  if (/(?:每笔|每单|平均每).{0,12}(?:交易|订单|购买|消费).{0,12}(?:多少钱|均价|平均)/u.test(text)) return "formula";
  if (/多少(?:钱|块钱|元)|(?:费用|收费|赔偿|押金|罚款|补助|金额).{0,4}多少块/u.test(text)) return "money";
  if (/(?:几|多少)\s*(?:次|人次)/u.test(text)) return "count";
  if (/怎么算|怎么量化|怎么计算|如何计算|计算方式|计算方法/u.test(text)) return "formula";
  if (/几点|几时|什么时间.{0,8}(?:开门|关门|闭馆|开馆|截止)|什么时候.{0,8}之前/u.test(text)) return "clock";
  if (/多久|多长时间|几天|多少(?:个)?(?:工作日|自然日|天|小时|分(?:钟)?|秒|个月|年)|几(?:个)?(?:工作日|自然日|小时|分钟|秒|个月|年)/u.test(text)) return "duration";
  if (/(?:由|找|交给|让|问)(?:谁|哪位)|谁(?:来|负责|审批|核对|确认|处理)/u.test(text)) return "role";
}

const numeral = "[0-9零〇一二两三四五六七八九十百千万亿]+(?:[.点][0-9零〇一二两三四五六七八九]+)?";
const valuePatterns: Record<AnswerShape, RegExp> = {
  phone: /(?:电话|手机|热线|拨打)(?:号码)?[：:\s-]*(?:为|是)?\s*(?:1[3-9]\d{9}|0\d{2,3}[ -]?\d{7,8}|400[ -]?\d{3}[ -]?\d{4})(?!\d)/u,
  clock: new RegExp(`(?<![\\d:])(?:[01]?\\d|2[0-3]):[0-5]\\d(?!\\d)|(?:早上|上午|中午|下午|傍晚|晚上|凌晨|次日)\\s*${numeral}\\s*[点时]`, "u"),
  duration: new RegExp(`(?<![0-9])${numeral}\\s*(?:个\\s*)?(?:工作日|自然日|天|小时|分钟|秒|个月|年(?!度|版|[0-9一二三四五六七八九十]+月))|当日|当天|次日|下一工作日`, "u"),
  length: new RegExp(`${numeral}\\s*(?:公里|厘米|毫米|千米|米|km|cm|mm|m)(?![A-Za-z])`, "iu"),
  money: new RegExp(`${numeral}\\s*(?:[千万亿]?元|美元|块钱)|(?:人民币|[¥$])\\s*${numeral}|免费|免收|无需付费|不收费`, "u"),
  count: new RegExp(`${numeral}\\s*(?:人次|次)`, "u"),
  formula: /分子.{0,40}分母|分母.{0,40}分子|(?:合计|时间|金额|人次|人数|数量|订单|收入|利润|销售额|本期|基期).{0,6}(?:减去?|除以|乘以|加上)|算术平均|去重数量/u,
  role: /(?:由|交给)[^。！？\n，；]{2,14}?(?:负责|确认|审批|批准|复核|提交|分配|预约|核对|记录|登记|保管)/u,
};

// Explicit document/platform constraints apply to both literal and vector searches.
function matchesSubject(question: string, passage: Snippet) {
  const required = question.normalize("NFKC").match(/微信小程序|支付宝|微信公众号|增值税(?:专用|普通)?发票|电子发票|纸质发票|身份证(?:号码)?|统一社会信用代码/gu);
  if (!required) return true;
  const text = semanticPassage(passage).normalize("NFKC");
  return required.every(term => text.includes(term));
}
const chargeSubjects = [/押金|保证金/u, /违约金|滞纳金|罚款/u, /手续费|服务费/u];

export function matchesCalculationEvidence(question: string, text: string) {
  return answerShape(question) === "formula" && valuePatterns.formula.test(text.normalize("NFKC"));
}

function typedEvidence<T extends Snippet>(question: string, passages: T[], shape: AnswerShape): T[] {
  const subjects = shape === "duration" || shape === "money" ? chargeSubjects.filter(subject => subject.test(question)) : [];
  return passages.filter(passage => {
    const body = passage.text.normalize("NFKC");
    return valuePatterns[shape].test(body) && subjects.every(subject => subject.test(body));
  });
}

export function filterLiteralKnowledgeHits<T extends Snippet>(question: string, hits: T[]): T[] {
  const shape = answerShape(question);
  const scoped = hits.filter(hit => matchesSubject(question, hit));
  return shape === "money" || shape === "phone" || shape === "length" ? typedEvidence(question, scoped, shape) : scoped;
}

export function rankSemanticPassages(passages: readonly { id: string }[], vectors: number[][], query: number[]): SemanticMatch[] {
  if (!query.length || query.some(value => !Number.isFinite(value)) || vectors.length !== passages.length) throw new Error("本机语义向量格式不正确。");
  return passages.map(({ id }, index) => {
    const vector = vectors[index];
    if (vector.length !== query.length) throw new Error("本机语义向量维度不一致。");
    let score = 0;
    for (let i = 0; i < query.length; i++) score += query[i] * vector[i];
    if (!Number.isFinite(score)) throw new Error("本机语义向量格式不正确。");
    return { id, similarity: Math.min(1, Math.max(-1, score)) };
  }).sort((a, b) => b.similarity - a.similarity || (a.id < b.id ? -1 : 1));
}

export function semanticFieldCandidate(plain: SemanticMatch[], prompted: SemanticMatch[]): SemanticMatch[] {
  const [direct, directAlternative] = plain;
  const [retrieved, retrievalAlternative] = prompted;
  // The two encodings must agree and both distinguish the top option from the rest.
  // The scores rank candidates and are not probabilities.
  const margin = 0.07;
  if (!direct || !retrieved || !directAlternative || !retrievalAlternative ||
      direct.id !== retrieved.id || direct.similarity < 0.55 || retrieved.similarity < 0.53 ||
      direct.similarity - directAlternative.similarity < margin ||
      retrieved.similarity - retrievalAlternative.similarity < margin) return [];
  return [direct];
}

export function semanticCandidates(ranking: SemanticMatch[], question: string, passages: Snippet[], plainRanking: SemanticMatch[] = []) {
  const shape = answerShape(question);
  const byId = new Map(passages.filter(p => matchesSubject(question, p)).map(p => [p.id, p]));
  const lexical = lexicalSupport(question);
  let candidates: SemanticMatch[];
  if (shape) {
    const compatible = new Set(typedEvidence(question, passages, shape).map(passage => passage.id));
    const matching = ranking.filter(hit => compatible.has(hit.id));
    const best = matching[0]?.similarity ?? 0;
    const floor = Math.max(shape === "clock" ? 0.45 : 0.55, (ranking[0]?.similarity ?? 0) - 0.08, best - 0.065);
    candidates = matching.filter(({ similarity }) => similarity >= floor).slice(0, 4);
  } else {
    const best = ranking[0]?.similarity ?? 0;
    candidates = ranking.filter(({ similarity }) => similarity >= 0.6 && similarity >= best - 0.08).slice(0, 4);
  }
  // Rerank close candidates without promoting a weak, unrelated passage past the gate.
  candidates = candidates.filter(hit => byId.has(hit.id));
  if (candidates.length) {
    const score = (hit: SemanticMatch) => hit.similarity + 0.04 * lexical(byId.get(hit.id)!);
    return candidates.sort((a,b) => score(b) - score(a));
  }

  // Recover a narrowly ranked candidate when both query encodings independently agree.
  // The result stays a reviewable semantic candidate, requiring user approval before generation.
  const [prompted, promptedNext] = ranking;
  const [plain, plainNext] = plainRanking;
  if (!prompted || !plain || !promptedNext || !plainNext || prompted.id !== plain.id) return [];
  const passage = byId.get(prompted.id);
  if (!passage || (shape && !typedEvidence(question, [passage], shape).length)) return [];
  const margin = Math.min(prompted.similarity - promptedNext.similarity, plain.similarity - plainNext.similarity);
  const strong = prompted.similarity >= 0.55 && plain.similarity >= 0.57 && margin >= 0.01;
  // Only relax the threshold if there is independently verifiable matching evidence.
  const unit = question.match(/(?:几|多少)(?:个)?(工作日|自然日|小时|分钟|秒|个月|年)/u)?.[1];
  const unitMatch = shape === "duration" && unit && new RegExp(numeral + "\\s*(?:个)?\\s*" + unit, "u").test(passage.text);
  const support = (shape === "role" && margin >= 0.04) || unitMatch || (shape === "formula" && lexical(passage) > 0);
  const backed = support && margin >= 0.02 && prompted.similarity >= 0.52 && plain.similarity >= 0.54;
  return strong || backed ? [prompted] : [];
}

// Exact adjacent terms preserve short identifiers and title cues that embeddings can blur.
function lexicalSupport(question: string) {
  const tokens = (s: string) => new Set(Array.from(s.normalize("NFKC").toLowerCase()
    .matchAll(/(?=([一-鿿a-z0-9]{2}))/gu), match => match[1]));
  const terms = tokens(question);
  return (passage: Snippet) => {
    if (!terms.size) return 0;
    const source = tokens(semanticPassage(passage));
    let count = 0;
    for (const term of terms) if (source.has(term)) count++;
    return count / terms.size;
  };
}
