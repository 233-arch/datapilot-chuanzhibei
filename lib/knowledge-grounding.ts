import { z } from "zod";
import { knowledgeAnswerSchema, sourceQuotes, validateKnowledgeAnswer, type Snippet } from "./knowledge";
import { extractKnowledgeValues, matchesKnowledgeValues } from "./knowledge-values";
import { contradictsKnowledgeRule } from "./knowledge-revisions";

const claimSchema = z.object({
  statement: z.string().trim().min(1).max(300),
  id: z.string().min(1).max(80),
  quoteIndex: z.number().int().nonnegative(),
}).strict();

export const knowledgeSelectionSchema = z.object({
  status: z.enum(["answered", "insufficient", "conflict"]),
  claims: z.array(claimSchema).max(4),
}).strict();

export function reviewStatementAgainstSource(statement: string, source: Snippet) {
  const quotes = sourceQuotes(source);
  const contradiction = quotes.find(quote => contradictsKnowledgeRule(statement, quote));
  if (contradiction) return { status: "contradiction" as const, quote: contradiction };
  const values = extractKnowledgeValues(statement);
  if (!values.length) return { status: "no-quantities" as const };
  const quote = quotes.find(quote => matchesKnowledgeValues(values, quote, source.version));
  if (quote) return { status: "matched" as const, quote };
  return {
    status: "mismatch" as const,
    missing: [...new Set(values.filter(value => !quotes.some(quote => matchesKnowledgeValues([value], quote, source.version))).map(value => value.text))],
  };
}

export function reviewKnowledgeSelection(value: unknown, snippets: Snippet[]) {
  const selection = knowledgeSelectionSchema.parse(value);
  const claims: (z.infer<typeof claimSchema> & { quote: string; valuesChecked: number })[] = [];
  const sourcesById = new Map(snippets.map(snippet => [snippet.id, snippet]));
  let withheld = 0;
  for (const claim of selection.claims) {
    const source = sourcesById.get(claim.id);
    const quote = source && sourceQuotes(source)[claim.quoteIndex];
    if (!source || !quote) throw new Error("模型选择了不存在的原文序号。");
    const quantities = extractKnowledgeValues(claim.statement);
    const unsupportedSummary = claim.statement !== quote && (contradictsKnowledgeRule(claim.statement, quote) ||
      !matchesKnowledgeValues(quantities, quote, source.version));
    if (selection.status === "insufficient" || unsupportedSummary) {
      withheld++;
      continue;
    }
    if (claims.some(item => item.statement === claim.statement && item.id === source.id && item.quoteIndex === claim.quoteIndex)) continue;
    claims.push({ ...claim, quote, valuesChecked: quantities.length });
  }

  let status = claims.length ? selection.status : "insufficient" as const;
  const versions = new Set(claims.map(claim => {
    const source = sourcesById.get(claim.id)!;
    return JSON.stringify([source.documentId, source.version]);
  }));
  if (status === "conflict" && versions.size < 2) {
    status = "insufficient";
    withheld += claims.length;
    claims.length = 0;
  }

  const citations = [...new Map(claims.map(({ id, quote, quoteIndex }) => [JSON.stringify([id, quote]), { id, quote, quoteIndex }])).values()];
  const answer = claims.length ? claims.map(claim => claim.statement).join("\n") : "现有原文无法支持可核对的回答，请查看相关出处或补充资料。";
  return { ...validateKnowledgeAnswer({ status, answer, citations }, snippets), review: { claims, withheld } };
}

const groundedResponseSchema = knowledgeAnswerSchema.extend({
  review: z.object({
    claims: z.array(claimSchema.extend({ quote: z.string().min(4).max(350), valuesChecked: z.number().int().nonnegative() })).max(4),
    withheld: z.number().int().min(0).max(4),
  }).strict(),
});

export function validateGroundedKnowledgeResponse(input: unknown, snippets: Snippet[]) {
  const parsed = groundedResponseSchema.parse(input);
  const expected = reviewKnowledgeSelection({
    status: parsed.status,
    claims: parsed.review.claims.map(({ statement, id, quoteIndex }) => ({ statement, id, quoteIndex })),
  }, snippets);
  const sameCitations = parsed.citations.length === expected.citations.length && parsed.citations.every((citation, i) => {
    const reference = expected.citations[i];
    return citation.id === reference.id && citation.quote === reference.quote && citation.quoteIndex === reference.quoteIndex;
  });
  const sameClaims = parsed.review.claims.length === expected.review.claims.length && parsed.review.claims.every((claim, i) => {
    const reference = expected.review.claims[i];
    return claim.quote === reference.quote && claim.valuesChecked === reference.valuesChecked;
  });
  if (expected.status !== parsed.status || expected.answer !== parsed.answer || !sameCitations || !sameClaims || parsed.review.claims.length + parsed.review.withheld > 4) {
    throw new Error("回答内容与可核对原文不一致。");
  }
  return { ...expected, review: { ...expected.review, withheld: parsed.review.withheld } };
}
