import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  FileText,
  LoaderCircle,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  type KnowledgeDocument,
  type Snippet,
  createKnowledgeIndex,
  knowledgeSource,
  sourceQuoteSpan,
  splitDocuments,
  starterKnowledge,
  validateDocuments,
} from "@/lib/knowledge";
import { reviewStatementAgainstSource, validateGroundedKnowledgeResponse } from "@/lib/knowledge-grounding";
import { extractKnowledgeValues } from "@/lib/knowledge-values";
import { compareKnowledgeRevisions, knowledgeRevisionLabels, knowledgeRevisionMarkdown, reviewRefundRule } from "@/lib/knowledge-revisions";
import { filterLiteralKnowledgeHits, MAX_SEMANTIC_PASSAGES, MAX_SEMANTIC_QUESTION, splitKnowledgeQuestion } from "@/lib/knowledge-semantic";
import { useVisitorModel, visitorModelHeaders } from "@/lib/visitor-model";
import { ApiAccessNotice } from "./visitor-api";
import { useSemanticSearch } from "./use-semantic-search";
type Answer = ReturnType<typeof validateGroundedKnowledgeResponse> & {
  mode: "model" | "local";
  completionFormat?: "tool" | "json" | null;
  usage?: { input: number | null; output: number | null };
  latencyMs?: number | null;
};
type QuestionReview = { answer?: Answer | null; approvedIds?: string[] };
const refundMessages = {
  supported: "本机找到了对应条款。请按原文保留退款状态与适用范围。",
  conflict: "不同版本对同一范围的处理方向相反。请确认应使用的版本。",
  "scope-mismatch": "已找到相关条款，但它没有覆盖提问中的退款范围。",
  multiple: "检索范围内有多条相关规定。请对照适用范围和来源。",
};

function sourcePage(source: string) {
  try {
    const url = new URL(source);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function SourceStatementCheck({ source }: { source: Snippet }) {
  const [statement, setStatement] = useState("");
  const [result, setResult] = useState<ReturnType<typeof reviewStatementAgainstSource> | null>(null);
  return <details className="knowledge-statement-check">
    <summary>核对一句话</summary>
    <form onSubmit={event => { event.preventDefault(); if (statement.trim()) setResult(reviewStatementAgainstSource(statement, source)); }}>
      <label className="intelligence-label">要核对的陈述
        <textarea rows={2} value={statement} maxLength={280} placeholder="例如：2026版在7个工作日内安排汇款。"
          onChange={event => { setStatement(event.target.value); setResult(null); }} />
      </label>
      <p className="diagnostic-note">本机对照这份原文中的数值、单位、时间范围、日期与版本。</p>
      <button className="button subtle" disabled={!statement.trim()} type="submit">核对陈述</button>
    </form>
    {result && <div className="knowledge-statement-result" role="status">
      {result.status === "matched" && <><strong>已在同一处原文找到对应要素。</strong><blockquote>{result.quote}</blockquote></>}
      {result.status === "contradiction" && <><strong>这句话的规则方向与该版原文相反。</strong><blockquote>{result.quote}</blockquote></>}
      {result.status === "no-quantities" && <p>这句话没有可自动核对的数值、日期或版本。请查看原文语义。</p>}
      {result.status === "mismatch" && <><strong>未找到能对应整句数值与版本的原文。</strong>{!!result.missing.length && <p>待核对 {result.missing.join("、")}</p>}</>}
    </div>}
  </details>;
}

export function KnowledgePanel({
  practice = false,
  documents,
  onChange,
  onExport,
}: {
  practice?: boolean;
  documents: KnowledgeDocument[];
  onChange: (documents: KnowledgeDocument[]) => void;
  onExport: (name: string, text: string) => void;
}) {
  const configuredModel = useVisitorModel();
  const visitorModel = !practice && configuredModel;
  const [editing, setEditing] = useState(false),
    [title, setTitle] = useState(""),
    [version, setVersion] = useState("1.0"),
    [source, setSource] = useState(""),
    [text, setText] = useState("");
  const [question, setQuestion] = useState(practice ? "学校已经批完垫付的支出了，钱一般多久能打到卡上？" : ""),
    [documentId, setDocumentId] = useState(""),
    [questionIndex, setQuestionIndex] = useState(0),
    [questionReviews, setQuestionReviews] = useState<Record<number, QuestionReview>>({}),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [selected, setSelected] = useState<Snippet | null>(null);
  const [selectedQuoteIndex, setSelectedQuoteIndex] = useState<number | undefined>();
  const semantic = useSemanticSearch();
  const resetSemantic = semantic.reset;
  const controller = useRef<AbortController | null>(null),
    file = useRef<HTMLInputElement>(null);
  const sourcePanel = useRef<HTMLDivElement>(null);
  const sourceTrigger = useRef<HTMLElement | null>(null);
  const index = useMemo(() => createKnowledgeIndex(documents), [documents]);
  const scope = documents.some(doc => doc.id === documentId) ? documentId : "";
  const parts = useMemo(() => splitKnowledgeQuestion(question), [question]);
  const keywordResults = useMemo(() => parts.map(part => filterLiteralKnowledgeHits(part, index.search(part, { documentId: scope }))), [parts, index, scope]);
  const focusedQuestion = parts[questionIndex] || "";
  const hits = keywordResults[questionIndex] ?? [];
  const semanticMatches = semantic.results?.[questionIndex]?.matches ?? null;
  const { answer, approvedIds = [] } = questionReviews[questionIndex] ?? {};
  const passages = useMemo(() => splitDocuments(documents.filter(doc => !scope || doc.id === scope)), [documents, scope]);
  const refundReview = useMemo(() => reviewRefundRule(focusedQuestion, passages), [focusedQuestion, passages]);
  const alternatives = useMemo(() => semanticMatches?.flatMap(match => {
    const passage = passages.find(item => item.id === match.id);
    return passage && !hits.some(hit => hit.id === match.id) ? [passage] : [];
  }) ?? [], [semanticMatches, passages, hits]);
  const sources = [...hits, ...alternatives];
  const revisionChanges = useMemo(() => {
    if (!focusedQuestion || scope || (!hits.length && !alternatives.length)) return [];
    const retrieved = [...hits, ...alternatives];
    const titleKey = (item: Snippet) => item.title.normalize("NFKC").trim().toLowerCase();
    const matchedTitles = new Set(retrieved.map(titleKey));
    const retrievedIds = new Set(retrieved.map(item => item.id));
    return compareKnowledgeRevisions(focusedQuestion, passages.filter(item => matchedTitles.has(titleKey(item))), retrievedIds);
  }, [focusedQuestion, hits, alternatives, passages, scope]);
  const hasMultipleVersions = sources.some(hit => sources.some(other => other.title === hit.title && other.version !== hit.version));
  const forModel = [...alternatives.filter(passage => approvedIds.includes(passage.id)), ...hits.map(knowledgeSource)].slice(0, 4);
  const sourceValues = selected ? [...new Set(extractKnowledgeValues(selected.text).map(value => value.text))].slice(0, 10) : [];
  const sourceUrl = selected ? sourcePage(selected.source) : null;
  const selectedSpan = selected && selectedQuoteIndex !== undefined ? sourceQuoteSpan(selected, selectedQuoteIndex) : null;
  const comparesVersions = forModel.some(hit => forModel.some(other => other.title === hit.title && other.version !== hit.version));
  const starterAdditions = starterKnowledge.filter(starter => !documents.some(doc => doc.id === starter.id));
  const signature = JSON.stringify(documents);
  useEffect(() => {
    controller.current?.abort();
    setBusy(false);
    setSelected(null);
    setError("");
    setQuestionReviews({});
    resetSemantic();
    return () => controller.current?.abort();
  }, [signature, visitorModel, scope, resetSemantic]);
  useEffect(() => { if (selected) sourcePanel.current?.focus(); }, [selected]);

  function openSource(passage: Snippet, trigger: HTMLElement, quoteIndex?: number) {
    sourceTrigger.current = trigger;
    setSelectedQuoteIndex(quoteIndex);
    if (selected?.id === passage.id) sourcePanel.current?.focus();
    else setSelected(passage);
  }
  function changeQuestion(value: string) {
    controller.current?.abort();
    setBusy(false);
    setSelected(null);
    setError("");
    setQuestionIndex(0);
    setQuestionReviews({});
    resetSemantic();
    setQuestion(value);
  }
  function selectQuestion(index: number) {
    if (index === questionIndex) return;
    controller.current?.abort();
    controller.current = null;
    setBusy(false);
    setSelected(null);
    setError("");
    setQuestionIndex(index);
  }
  function updateReview(patch: QuestionReview) {
    setQuestionReviews(previous => ({ ...previous, [questionIndex]: { ...previous[questionIndex], ...patch } }));
  }
  function save() {
    try {
      onChange(
        validateDocuments([
          ...documents,
          { id: crypto.randomUUID(), title, text, source, version },
        ]),
      );
      setTitle("");
      setSource("");
      setText("");
      setEditing(false);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "文档格式不正确。");
    }
  }
  function exportRefundReview() {
    if (!refundReview) return;
    const plain = (s: string) => s.replace(/[<>&]/gu, char => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[char]!);
    const lines = ["# 退款条款核对", "", `问题 ${plain(focusedQuestion)}`, "", refundMessages[refundReview.status]];
    for (const { source, quote, quoteIndex } of refundReview.evidence) {
      lines.push("", `## ${plain(source.title)} · ${plain(source.version)}`,
        `来源 ${plain(source.source)} · 第 ${source.index} 段第 ${quoteIndex + 1} 句`, "",
        `> ${plain(quote).replaceAll("\n", "\n> ")}`, "", `引用编号 ${plain(source.id)}`);
    }
    onExport("DataPilot_退款条款核对.md", lines.join("\n") + "\n");
  }
  async function ask() {
    if (!forModel.length || !focusedQuestion) return;
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    setBusy(true);
    setError("");
    updateReview({ answer: null });
    try {
      const snippets = forModel;
      const r = await fetch("/api/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...visitorModelHeaders() },
        body: JSON.stringify({ question: focusedQuestion, snippets }),
        signal: c.signal,
      });
      const a = (await r.json()) as Answer & { error?: string };
      if (!r.ok) throw new Error(a.error || "知识回答暂不可用。");
      const validated = validateGroundedKnowledgeResponse(
        { status: a.status, answer: a.answer, citations: a.citations, review: a.review },
        snippets,
      );
      if (validated.review.claims.some(claim => claim.statement !== claim.quote))
        throw new Error("回答和所选原文不一致，请打开出处核对。");
      if (!c.signal.aborted && controller.current === c)
        updateReview({ answer: { ...validated, mode: a.mode, completionFormat: a.completionFormat, usage: a.usage, latencyMs: a.latencyMs } });
    } catch (e) {
      if (!c.signal.aborted && controller.current === c)
        setError(e instanceof Error ? e.message : "回答失败。");
    } finally {
      if (controller.current === c) setBusy(false);
    }
  }
  return (
    <section className="diagnostic-panel knowledge-panel">
      <div className="diagnostic-heading">
        <div>
          <span className="eyebrow">KNOWLEDGE & SOURCES</span>
          <h2>让指标有据可查</h2>
          <p>
            {practice ? "仅使用本机检索。样例条款用于教学，请以实际制度为准。" : "导入业务定义，用检索片段辅助问答和分析计划。文档保存在当前浏览器。"}
          </p>
        </div>
        <BookOpen size={25} />
      </div>
      {!practice && <div className="intelligence-actions">
        <button className="button" onClick={() => setEditing((v) => !v)}>
          <Plus size={14} />
          {editing ? "收起编辑" : "添加业务文档"}
        </button>
        {!!starterAdditions.length && (
          <button
            className="button subtle"
            disabled={documents.length + starterAdditions.length > 8}
            onClick={() => {
              try {
                onChange(
                  validateDocuments([...documents, ...starterAdditions]),
                );
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            载入教学示例
          </button>
        )}
        <span className="diagnostic-note">
          {documents.length}/8 份文档 · 支持 TXT / Markdown
        </span>
      </div>}
      {editing && (
        <div className="knowledge-editor">
          <input
            type="file"
            accept=".txt,.md,text/plain,text/markdown"
            ref={file}
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                if (f.size > 128000 || !/\.(txt|md)$/i.test(f.name))
                  throw new Error("请选择128 KB以内的TXT或Markdown文件。");
                const content = await f.text();
                if (content.length > 24000)
                  throw new Error("单份文档最多24,000字符，请分段整理。");
                setText(content);
                setTitle(f.name.slice(0, 100));
                setSource(f.name.slice(0, 180));
                setError("");
              } catch (e) {
                setError((e as Error).message);
              } finally {
                if (file.current) file.current.value = "";
              }
            }}
          />
          <button className="text-button" onClick={() => file.current?.click()}>
            从本机选择文本文件
          </button>
          <div className="diagnostic-controls">
            <label>
              文档标题
              <input
                maxLength={100}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label>
              版本
              <input
                maxLength={40}
                value={version}
                onChange={(e) => setVersion(e.target.value)}
              />
            </label>
            <label>
              来源说明
              <input
                placeholder="如：2026年社团经费管理办法"
                maxLength={180}
                value={source}
                onChange={(e) => setSource(e.target.value)}
              />
            </label>
          </div>
          <label className="intelligence-label">
            文档正文
            <textarea
              rows={7}
              maxLength={24000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="粘贴有权使用的指标定义、统计口径或业务规则。"
            />
          </label>
          <p className="diagnostic-note">
            仅保存你有权使用的内容。模型问答时会发送检索命中的最多4段原文；文档内容不会作为应用操作指令执行。
          </p>
          <button
            className="button"
            disabled={
              !title.trim() ||
              text.trim().length < 10 ||
              !source.trim() ||
              !version.trim()
            }
            onClick={save}
          >
            保存文档
          </button>
        </div>
      )}
      <div className="knowledge-documents">
        {documents.map((d) => (
          <article key={d.id}>
            <FileText size={16} />
            <div>
              <strong>{d.title}</strong>
              <small>
                版本 {d.version} · {d.text.length.toLocaleString()} 字符 ·{" "}
                {d.source}
              </small>
            </div>
            {!practice && <button
              className="icon-button"
              aria-label={"删除文档" + d.title}
              onClick={() => onChange(documents.filter((v) => v.id !== d.id))}
            >
              <Trash2 size={14} />
            </button>}
          </article>
        ))}
      </div>
      {!documents.length && (
        <p className="empty-note">
          先添加一份业务定义，或载入明确标注的教学示例。
        </p>
      )}
      <div className="knowledge-query">
        {!!documents.length && <label className="intelligence-label knowledge-scope">
          检索范围
          <select value={scope} onChange={event => {
            controller.current?.abort();
            setDocumentId(event.target.value);
          }}>
            <option value="">全部文档及版本</option>
            {documents.map(doc => <option key={doc.id} value={doc.id}>{doc.title} · {doc.version} · {doc.source}</option>)}
          </select>
        </label>}
        <label className="intelligence-label">
          询问业务口径
          <input
            value={question}
            maxLength={2000}
            onChange={(e) => changeQuestion(e.target.value)}
            placeholder="如：利润率该如何计算？退款是否计入收入？"
          />
        </label>
        {documents.some(doc => doc.id === "demo-reimbursement-2026") && <button className="text-button knowledge-question-example" onClick={() => changeQuestion("学校已经批完垫付的支出了，钱一般多久能打到卡上？")}>试问报销款多久到账</button>}
        {parts.length > 1 && <div className="knowledge-questions" role="group" aria-label="分问查看依据">
          <div className="knowledge-questions-heading"><strong>逐问找依据</strong><span>选择一问，查看它的原文。</span></div>
          <ol>{parts.map((part, index) => {
            const count = new Set([
              ...keywordResults[index].map(hit => hit.id), ...(semantic.results?.[index]?.matches.map(hit => hit.id) ?? []),
            ]).size;
            const status = count ? `${count} 段候选` : semantic.results ? "依据不足" : "待语义检索";
            return <li key={index}><button type="button" aria-pressed={index === questionIndex} onClick={() => selectQuestion(index)}>
              <span>{part}</span><small>{status}</small>
            </button></li>;
          })}</ol>
        </div>}
        <div className="intelligence-actions">
          {passages.length > 0 && passages.length <= MAX_SEMANTIC_PASSAGES && !semantic.progress && (
            <button className="button subtle" disabled={busy || !question.trim() || question.length > MAX_SEMANTIC_QUESTION} onClick={() => {
              setQuestionReviews({});
              setSelected(null);
              setError("");
              void semantic.search({ kind: "knowledge", question, passages });
            }}><Search size={15} />{parts.length > 1 ? "逐问查找原文" : "按语义查找原文"}</button>
          )}
          {semantic.progress && <button className="button subtle" onClick={resetSemantic}>取消语义检索</button>}
          {visitorModel && !refundReview && (
            <button
              className="button"
              disabled={busy || !!semantic.progress || !forModel.length || !focusedQuestion}
              onClick={ask}
            >
              {busy ? (
                <LoaderCircle size={14} className="spin" />
              ) : (
                <Search size={14} />
          )}
            {parts.length > 1 ? "回答选中的问题" : comparesVersions ? "对照版本并生成有引用的回答" : "生成有引用的回答"}
          </button>
        )}
          {busy && (
            <button
              className="button subtle"
              onClick={() => {
                controller.current?.abort();
                setBusy(false);
              }}
            >
              取消
            </button>
          )}
        </div>
        <p className="diagnostic-note">用问号或分号分隔独立问题，可以逐问查看依据。语义检索在浏览器内运行。</p>
        {passages.length > MAX_SEMANTIC_PASSAGES && <p className="diagnostic-note">本机语义检索每次最多处理 {MAX_SEMANTIC_PASSAGES} 段原文，可缩小检索范围。</p>}
        {question.length > MAX_SEMANTIC_QUESTION && <p className="diagnostic-note">语义检索支持 {MAX_SEMANTIC_QUESTION} 字以内的问题，可拆成几个单独问题。</p>}
        {semantic.progress && <p className="diagnostic-note" role="status"><LoaderCircle className="spin" size={15} />{semantic.progress}</p>}
        {semantic.error && <p className="diagnostic-warning" role="alert">{semantic.error}</p>}
        {!practice && <ApiAccessNotice />}
      </div>
      {refundReview && (
        <section className="knowledge-answer knowledge-refund-review" aria-labelledby="knowledge-refund-title">
          <header className="diagnostic-heading">
            <h3 id="knowledge-refund-title">退款条款核对</h3>
            <button className="button subtle" type="button" onClick={exportRefundReview}>导出核对记录</button>
          </header>
          <p role="status">{refundMessages[refundReview.status]}</p>
          {refundReview.evidence.map(({ source, quote, quoteIndex }) => (
            <article className="knowledge-claim" key={JSON.stringify([source.id, quoteIndex])}>
              <blockquote>
                <p>{quote}</p>
                <button className="text-button" onClick={event => openSource(source, event.currentTarget, quoteIndex)}>
                  {source.title} · 版本 {source.version} · 第 {source.index} 段
                </button>
              </blockquote>
            </article>
          ))}
        </section>
      )}
      {focusedQuestion && !refundReview && !sources.length && !semantic.progress && (
        <p className="diagnostic-warning" role="status">
          {semanticMatches ? "现有文档中没有足够相关的片段，无法确认。" : "暂未找到匹配词，可尝试本机语义检索或补充业务文档。"}
        </p>
      )}
      {error && (
        <p className="diagnostic-warning" role="alert">
          {error}
        </p>
      )}
      {revisionChanges.length > 0 && <section className="knowledge-revisions" aria-label="版本原文对照">
        <div className="diagnostic-heading">
          <div><h3>版本原文对照</h3><p>并排核对同名文档中的条款和适用条件。</p></div>
          <button className="button subtle" onClick={() => onExport("业务规则版本对照.md", knowledgeRevisionMarkdown(focusedQuestion, revisionChanges))}>导出版本对照</button>
        </div>
        {revisionChanges.map(({ kind, before, after, overlap }) => <details className="knowledge-revision" key={JSON.stringify([kind, before.source.id, before.quoteIndex, after.source.id, after.quoteIndex])} open={revisionChanges.length <= 2}>
          <summary><strong>{knowledgeRevisionLabels[kind]}</strong><span>{before.source.section || before.source.title}</span></summary>
          {overlap && <p className="diagnostic-note">共同适用范围为{overlap}。</p>}
          <div className="knowledge-revision-pair">
            {[before, after].map(item => <article key={`${item.source.id}/${item.quoteIndex}`}>
              <div><strong>版本 {item.source.version}</strong><span>{item.fact.label}</span></div>
              <small>{item.source.source}</small>
              <blockquote>{item.quote}</blockquote>
              <button className="text-button" onClick={event => openSource(item.source, event.currentTarget, item.quoteIndex)}>查看 {item.source.version} 版原文 · 第 {item.source.index} 段</button>
            </article>)}
          </div>
        </details>)}
      </section>}
      {answer && (
        <div className="knowledge-answer" aria-live="polite">
          <span className="eyebrow">
            {answer.status === "conflict"
              ? "不同版本的规定需要对照"
              : answer.status === "insufficient"
                ? "依据不足"
                : answer.mode === "local" ? "本机核对的原文依据" : "AI选出的原文依据"}
          </span>
          {!!answer.review.withheld && <p className="diagnostic-note">有 {answer.review.withheld} 处依据未通过核对。</p>}
          {!answer.review.claims.length && <p>{answer.answer}</p>}
          {answer.review.claims.map(claim => {
            const source = sources.find(passage => passage.id === claim.id);
            return <article className="knowledge-claim" key={JSON.stringify([claim.id, claim.quoteIndex, claim.statement])}>
              <blockquote>
                <p>{claim.quote}</p>
                {source && <button className="text-button" onClick={event => openSource(source, event.currentTarget, claim.quoteIndex)}>{source.title} · 版本 {source.version} · 第 {source.index} 段</button>}
              </blockquote>
            </article>;
          })}
          {answer.mode === "local"
            ? <small>{answer.status === "conflict" ? "本机找到了同一事项在不同版本中的对应条款。" :
              answer.status === "insufficient" ? "本机检查发现原文依据不足。" : "请结合原文中的适用条件核对。"}</small>
            : <small>{answer.completionFormat === "json" && "结构化重试成功 · "}耗时 {answer.latencyMs ?? "—"} ms · tokens {answer.usage?.input ?? "—"} / {answer.usage?.output ?? "—"}。请结合上下文和适用条件核对原文。</small>}
        </div>
      )}
      {!!hits.length && (
        <details className="retrieved-details" open>
          <summary>本机检索 · {hits.length} 段原文</summary>
          {hits.map((h) => (
            <button
              key={h.id}
              className="retrieved-snippet"
              onClick={event => openSource(h, event.currentTarget)}
            >
              <strong>
                {h.section || h.title}
              </strong>
              <small>
                {h.title} · 版本 {h.version} · 第 {h.index} 段
              </small>
              <span>{h.text.length > 160 ? `${h.text.slice(0, 160)}…` : h.text}</span>
              <small className="knowledge-match">匹配词 {h.matchingTerms.join(" · ")}</small>
            </button>
          ))}
        </details>
      )}
      {hasMultipleVersions && !revisionChanges.length && <p className="diagnostic-warning" role="status">检索命中同一文档的多个版本。请对照原文，或在检索范围中选择适用版本。</p>}
      {!!alternatives.length && <details className="retrieved-details semantic-results" open>
        <summary>本机语义候选 · {alternatives.length} 段原文</summary>
        <p className="diagnostic-note">涉及明确期限、金额或计算口径的问题会优先匹配包含对应信息的原文。请打开片段，核对适用条件。</p>
        {alternatives.map(passage => <button key={passage.id} className="retrieved-snippet" onClick={event => openSource(passage, event.currentTarget)}>
          <strong>{passage.section || passage.title}</strong>
          <small>{passage.title} · 版本 {passage.version} · 第 {passage.index} 段</small>
          <span>{passage.text.length > 160 ? `${passage.text.slice(0, 160)}…` : passage.text}</span>
        </button>)}
      </details>}
      {!!semanticMatches?.length && !alternatives.length && <p className="diagnostic-note" role="status">已完成语义检索，命中的片段已列在关键词结果中。</p>}
      {semanticMatches?.length === 0 && !!hits.length && <p className="diagnostic-note" role="status">语义检索未发现足够相近的原文。请核对关键词片段是否适用于当前问题。</p>}
      {selected && (
        <div
          ref={sourcePanel}
          tabIndex={-1}
          className="knowledge-source"
          role="region"
          aria-label="知识引用原文"
        >
          <div className="diagnostic-heading">
            <h3>
              {selected.title} · 第{selected.index}段
            </h3>
            <button
              className="icon-button"
              aria-label="关闭引用原文"
              onClick={() => { setSelected(null); sourceTrigger.current?.focus(); }}
            >
              <X size={15} />
            </button>
          </div>
          <small>
            来源 {sourceUrl ? <a href={sourceUrl} target="_blank" rel="noreferrer">打开发布页面</a> : selected.source} · 版本 {selected.version} · [{selected.id}]
          </small>
          {selectedSpan && <small>已定位第 {(selectedQuoteIndex ?? 0) + 1} 句</small>}
          <p>{selectedSpan ? <>
            {selected.text.slice(0, selectedSpan.start)}<mark>{selected.text.slice(selectedSpan.start, selectedSpan.end)}</mark>{selected.text.slice(selectedSpan.end)}
          </> : selected.text}</p>
          {!!sourceValues.length && <div className="knowledge-source-values"><strong>原文中的数值、时间与版本</strong><ul>
            {sourceValues.map(value => <li key={value}>{value}</li>)}
          </ul></div>}
          <SourceStatementCheck key={selected.id} source={selected} />
          {visitorModel && alternatives.some(passage => passage.id === selected.id) && <label className="knowledge-approve">
            <input type="checkbox" checked={approvedIds.includes(selected.id)} onChange={event => {
              controller.current?.abort();
              setBusy(false);
              updateReview({ answer: null, approvedIds: event.target.checked ? [...approvedIds, selected.id] : approvedIds.filter(id => id !== selected.id) });
            }} />本段原文适用于当前问题，加入本次 AI 问答
          </label>}
        </div>
      )}
    </section>
  );
}
