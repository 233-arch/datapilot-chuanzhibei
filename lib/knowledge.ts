import { z } from "zod";
export const knowledgeDocumentSchema = z
  .object({
    id: z.string().min(1).max(60),
    title: z.string().trim().min(1).max(100),
    text: z.string().trim().min(10).max(24000),
    version: z.string().trim().min(1).max(40),
    source: z.string().trim().min(1).max(180),
  })
  .strict();
export type KnowledgeDocument = z.infer<typeof knowledgeDocumentSchema>;
export const snippetSchema = z
  .object({
    id: z.string().min(1).max(80),
    documentId: z.string().min(1).max(60),
    title: z.string().min(1).max(100),
    text: z.string().min(1).max(900),
    version: z.string().min(1).max(40),
    source: z.string().min(1).max(180),
    index: z.number().int().min(1).max(12000),
    section: z.string().max(100).optional(),
  })
  .strict();
export type Snippet = z.infer<typeof snippetSchema>;
export type KnowledgeHit = Snippet & {
  score: number;
  coverage: number;
  section: string;
  matchingTerms: string[];
};
export function validateDocuments(value: unknown): KnowledgeDocument[] {
  const docs = z.array(knowledgeDocumentSchema).max(8).parse(value);
  if (
    new Set(docs.map((d) => d.id)).size !== docs.length ||
    docs.reduce((n, d) => n + d.text.length, 0) > 96000
  )
    throw new Error("文档编号重复或知识库超过96,000字符。");
  return docs;
}
type SectionSnippet = { snippet: Snippet; section: string };

// References are scoped to a chunking version and original content so a saved
// plan cannot quietly cite a different passage after the handbook changes.
function passageFingerprint(value: string) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

function sectionSnippets(docs: KnowledgeDocument[]): SectionSnippet[] {
  return validateDocuments(docs).flatMap(doc => {
    let section = "";
    const chunks: SectionSnippet[] = [];
    const markdownHeading = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/u;
    function add(text: string) {
      const index = chunks.length + 1;
      const token = passageFingerprint(JSON.stringify([doc.title, doc.version, doc.source, section, text]));
      chunks.push({ section, snippet: {
        id: `${doc.id}:p2:${index}:${token}`,
        documentId: doc.id, title: doc.title, version: doc.version, source: doc.source, text, index,
        ...(section ? { section } : {}),
      } });
    }
    for (const paragraph of doc.text.replace(/\r\n?/g, "\n").split(/\n[^\S\n]*\n/u)) {
      let content = "";
      const lines = paragraph.trim().split("\n");
      // The shipped TXT handbooks use a short first line as a heading.
      for (const [index, line] of lines.entries()) {
        const heading = markdownHeading.exec(line);
        if (heading) {
          if (content.trim()) add(content.trim());
          content = "";
          section = heading[1].slice(0, 100);
          continue;
        }
        if (index === 0 && lines.length > 1 && /^[\p{L}\p{N}（）() /·-]{2,44}$/u.test(line)) section = line;
        content += (content ? "\n" : "") + line;
        while (content.length > 700) {
          const front = content.slice(0, 700);
          const boundaries = [...front.matchAll(/[。！？!?\n]|\.(?=\s)/gu)];
          const end = (boundaries.at(-1)?.index ?? 0) + 1;
          let cut = end >= 440 ? end : 700;
          if (/[\uD800-\uDBFF]/u.test(content[cut - 1])) cut--;
          if (content.slice(0, cut).trim()) add(content.slice(0, cut).trim());
          content = content.slice(cut);
        }
      }
      if (content.trim()) add(content.trim());
    }
    return chunks;
  });
}

export function splitDocuments(docs: KnowledgeDocument[]): Snippet[] {
  return sectionSnippets(docs).map(({ snippet }) => snippet);
}
const stop = new Set([
  "什么",
  "怎么",
  "如何",
  "是否",
  "一下",
  "请问",
  "我们",
  "这个",
  "那个",
  "为什么",
  "可以",
  "哪些",
  "the",
  "is",
  "and",
  "what",
  "how",
]);
const versionComparisonPrompt = /^(?:这两份|这两版|这些|两份|两个|新旧)?(?:规则|版本|制度|规定|条款)(?:之间)?(?:有冲突吗|是否冲突|是否一致|有什么区别|有何不同)$/u;
function normalized(text: string) {
  return text.normalize("NFKC").toLowerCase();
}

export function terms(text: string, hanWidth = 2) {
  const result: string[] = [];
  for (const part of normalized(text).match(/[a-z][a-z0-9_]+|\d+(?:\.\d+)?|[\u3400-\u9fff]+/g) || []) {
    if (/^[\u3400-\u9fff]+$/.test(part)) {
      for (let i = 0; i <= part.length - hanWidth; i++) {
        const term = part.slice(i, i + hanWidth);
        if (!stop.has(term)) result.push(term);
      }
    } else if (!stop.has(part)) result.push(part);
  }
  return result;
}

function counts(tokens: string[]) {
  const bag = new Map<string, number>();
  for (const token of tokens) bag.set(token, (bag.get(token) ?? 0) + 1);
  return bag;
}

function matchedPhrases(query: string, words: string[]) {
  const matches = new Set(words);
  const fragments: string[] = [];
  for (const part of query.match(/[a-z][a-z0-9_]+|\d+(?:\.\d+)?|[\u3400-\u9fff]+/g) ?? []) {
    if (!/^[\u3400-\u9fff]+$/u.test(part)) {
      if (matches.has(part)) fragments.push(part);
      continue;
    }
    let start = -1;
    for (let i = 0; i < part.length; i++) {
      if (matches.has(part.slice(i, i + 2))) {
        if (start < 0) start = i;
      } else if (start >= 0) {
        fragments.push(part.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return [...new Set(fragments)].slice(0, 6).map(fragment => fragment.length > 32 ? `${fragment.slice(0, 32)}…` : fragment);
}

/** Build once per document revision. All tokenization and ranking stay in the browser. */
export function createKnowledgeIndex(documents: KnowledgeDocument[]) {
  const entries = sectionSnippets(documents).map(entry => {
    const { snippet, section } = entry;
    const body = terms(snippet.text);
    const heading = new Set(terms(section));
    const title = new Set(terms(snippet.title));
    const frequencies = counts(body);
    const phrase = new Set(terms(`${section} ${snippet.text}`, 3).filter(word => /^[\u3400-\u9fff]{3}$/u.test(word)));
    return { ...entry, frequencies, heading, title, phrase, length: body.length };
  });
  const averageLength = entries.reduce((sum, entry) => sum + entry.length, 0) / entries.length || 1;
  const df = counts(entries.flatMap(entry => [...new Set([...entry.frequencies.keys(), ...entry.heading, ...entry.title])]));
  return {
    search(question: string, { limit = 4, documentId }: { limit?: number; documentId?: string } = {}): KnowledgeHit[] {
      const clauses = normalized(question).split(/[。！？!?\n]+/u).map(clause => clause.trim()).filter(Boolean);
      const topics = clauses.filter(clause => !versionComparisonPrompt.test(clause));
      const cleanQuery = (topics.length ? topics : clauses).join(" ").replace(/请问|能不能|是不是|怎么办|什么时候|是多少|是什么|怎么样|可以吗|该不该/gu, " ");
      const query = [...new Set(terms(cleanQuery))];
      const trigrams = [...new Set(terms(cleanQuery, 3).filter(word => /^[\u3400-\u9fff]{3}$/u.test(word)))];
      if (!query.length || !entries.length) return [];
      const idf = (word: string) => {
        const frequency = df.get(word) ?? 0;
        return Math.log1p((entries.length - frequency + 0.5) / (frequency + 0.5));
      };
      const weighted = query.map(word => ({ word, weight: idf(word) }));
      const totalWeight = weighted.reduce((sum, term) => sum + term.weight, 0);
      const hits: KnowledgeHit[] = [];
      for (const entry of entries) {
        if (documentId && entry.snippet.documentId !== documentId) continue;
        const lengthNorm = 1.2 * (0.25 + 0.75 * entry.length / averageLength);
        let relevance = 0, matchedWeight = 0;
        const matchingTerms: string[] = [];
        for (const { word, weight } of weighted) {
          const frequency = entry.frequencies.get(word) ?? 0;
          const fromHeading = entry.heading.has(word);
          const fromTitle = entry.title.has(word);
          if (!frequency && !fromHeading && !fromTitle) continue;
          relevance += weight * (frequency * 2.2 / (frequency + lengthNorm) + (fromHeading ? 0.5 : 0) + (fromTitle ? 0.16 : 0));
          if (frequency || fromHeading) {
            matchingTerms.push(word);
            matchedWeight += weight;
          }
        }
        const phrases = trigrams.filter(term => entry.phrase.has(term));
        const coverage = matchedWeight / totalWeight;
        const singlePreciseToken = matchingTerms.length === 1 && (query.length === 1 || (query.length <= 3 && /^[a-z][a-z0-9_]{2,}$/u.test(matchingTerms[0])));
        if ((!singlePreciseToken && matchingTerms.length < 2) || coverage < 0.09) continue;
        const score = relevance / totalWeight + 0.18 * Math.min(3, phrases.length) / 3;
        hits.push({ ...entry.snippet, section: entry.section, matchingTerms: matchedPhrases(cleanQuery, matchingTerms), coverage, score });
      }
      hits.sort((a, b) => b.score - a.score || a.documentId.localeCompare(b.documentId) || a.index - b.index);
      return hits.filter(hit => hit.score >= hits[0].score * 0.32).slice(0, Math.min(4, Math.max(1, limit)));
    },
  };
}

export function retrieveKnowledge(question: string, documents: KnowledgeDocument[], limit = 4): KnowledgeHit[] {
  return createKnowledgeIndex(documents).search(question, { limit });
}

/** Keep retrieval metadata in the UI; send only the agreed source fields to the model. */
export function knowledgeSource(hit: KnowledgeHit): Snippet {
  const { id, documentId, title, text, version, source, index, section } = hit;
  return { id, documentId, title, text, version, source, index, ...(section ? { section } : {}) };
}
export function sourceQuotes(snippet: Snippet): string[] {
  const result: string[] = [];
  for (const paragraph of snippet.text.split(/(?<=[。！？!?])|(?<=\.)\s+|\n+/u)) {
    const part = paragraph.trim();
    for (let i = 0; i < part.length; i += 300) {
      const quote = part.slice(i, i + 300).trim();
      if (quote.length >= 4) result.push(quote);
    }
  }
  return result;
}

export function sourceQuoteSpan(snippet: Snippet, quoteIndex: number) {
  const quotes = sourceQuotes(snippet);
  if (!Number.isInteger(quoteIndex) || quoteIndex < 0 || quoteIndex >= quotes.length) return null;
  let next = 0;
  for (const [index, quote] of quotes.entries()) {
    const start = snippet.text.indexOf(quote, next);
    if (start < 0) return null;
    next = start + quote.length;
    if (index === quoteIndex) return { start, end: next };
  }
  return null;
}
export const knowledgeAnswerSchema = z
  .object({
    status: z.enum(["answered", "insufficient", "conflict"]),
    answer: z.string().trim().min(1).max(1203),
    citations: z
      .array(
        z
          .object({
            id: z.string().min(1).max(80),
            quote: z.string().min(4).max(350),
            quoteIndex: z.number().int().nonnegative().optional(),
          })
          .strict(),
      )
      .max(4),
  })
  .strict();
export function validateKnowledgeAnswer(value: unknown, snippets: Snippet[]) {
  const a = knowledgeAnswerSchema.parse(value);
  if (a.status === "answered" && !a.citations.length)
    throw new Error("回答缺少引用。");
  if (a.status === "conflict" && new Set(a.citations.map((c) => c.id)).size < 2)
    throw new Error("冲突回答需至少两处依据。");
  const ids = new Set<string>();
  for (const c of a.citations) {
    const s = snippets.find((s) => s.id === c.id);
    const reference = JSON.stringify([c.id, c.quote]);
    if (
      !s ||
      ids.has(reference) ||
      !s.text.includes(c.quote) ||
      (c.quoteIndex !== undefined && sourceQuotes(s)[c.quoteIndex] !== c.quote)
    )
      throw new Error("模型引用不属于检索原文或引用重复。");
    ids.add(reference);
  }
  return a;
}
export const starterKnowledge: KnowledgeDocument[] = [
  {
    id: "demo-definitions",
    title: "课程示例：指标与核查规则",
    version: "2026-10-25",
    source: "DataPilot 教学示例，需按实际业务修改",
    text: "利润率定义\n本示例的总体利润率为有效完整记录的利润合计除以销售额合计，再乘以100%。不使用每行利润率的算术平均。利润或销售额缺失的记录成对排除，销售额分母为零时不计算。\n\n客单价定义\n本示例的客单价为有效记录的销售额合计除以订单编号的去重数量。同一订单有多行时，金额按行合计，订单按标识去重。订单标识缺失或金额缺失的记录不参与计算。订单编号应按文本导入，保留前导零。\n\n周期变化与原因核查\n周期增减等于本期合计减去基期合计。每个分组的增减贡献也采用同样的差额，两期分组贡献的合计等于总体增减。分组贡献只描述统计变化，不能证明业务因果。两个周期天数、数据缺失、极端记录、退款和口径变动均需核查。\n\n退款处理\n当前教学数据没有退款标记，无法判断是否应剔除退款。实际收入是否扣除退款须依据团队提供的正式业务定义，并确认表中存在对应字段。缺少依据时应回答无法确定。",
  },
  {
    id: "demo-reimbursement-2025",
    title: "校园活动报销口径 · 教学样例",
    version: "2025",
    source: "人工编写的合成业务手册",
    text: "## 报销到账\n财务审核通过后 10 个工作日内安排汇款，进入收款人已登记的账户，节假日顺延。\n\n## 票据要求\n报销提供原始电子发票及付款凭证。发票号码按文本保存，保留前导零。",
  },
  {
    id: "demo-reimbursement-2026",
    title: "校园活动报销口径 · 教学样例",
    version: "2026",
    source: "人工编写的合成业务手册",
    text: "## 报销到账\n财务审核通过后 7 个工作日内安排汇款，进入收款人已登记的账户，节假日顺延。\n\n## 票据要求\n报销提供原始电子发票及付款凭证。原始电子发票允许归档为 PDF。",
  },
];
