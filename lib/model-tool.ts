export type ModelSettings = { key?: string; url?: string; model?: string };
type ModelUsage = { prompt_tokens?: number; completion_tokens?: number };
type ModelCompletion = {
  choices?: {
    finish_reason?: string;
    message?: {
      content?: string;
      refusal?: string | null;
      tool_calls?: { function?: { name: string; arguments: string } }[];
    };
  }[];
  usage?: ModelUsage;
};
type StructuredFallback = { prompt: string; maxTokens: number; input?: unknown; toolMaxTokens?: number };

export class ModelProviderError extends Error {
  constructor(readonly status: number) {
    super(status === 402 ? "模型服务账户余额不足。"
      : status === 401 || status === 403 ? "模型服务认证失败或访问未获授权，请检查 API 配置。"
        : status === 429 ? "模型服务额度或频率受限，请稍后重试。"
          : "模型服务暂不可用，请稍后重试。");
    this.name = "ModelProviderError";
  }
}

export function modelProviderResponse(error: unknown, localAccess: string): Response | null {
  if (!(error instanceof ModelProviderError)) return null;
  const status = error.status === 402 || error.status === 429 ? error.status : 502;
  return Response.json({ error: `${error.message}${localAccess}` }, { status, headers: { "Cache-Control": "no-store" } });
}
export async function modelTool(
  config: ModelSettings,
  name: string,
  description: string,
  parameters: unknown,
  system: string,
  input: unknown,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
  fallback?: StructuredFallback,
) {
  if (!config.key) throw new Error("真实模型未配置，请先在设置中验证连接。");
  const base = (config.url || "https://api.deepseek.com").replace(/\/$/, ""),
    url = new URL(base);
  if (
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      )) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("模型服务必须使用有效的 HTTPS 地址，本机回环允许 HTTP。");
  const started = performance.now();
  const deadline = AbortSignal.timeout(45000);
  const transport = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const userContent = JSON.stringify(input);
  const options = {
    method: "POST",
    redirect: "manual" as const,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + config.key,
    },
    signal: transport,
  };
  const complete = async (prompt: string, output: Record<string, unknown>, content = userContent) => {
    const response = await fetcher(base + "/chat/completions", {
      ...options,
      body: JSON.stringify({
        model: config.model || "deepseek-flash",
        temperature: 0,
        ...(url.hostname === "api.deepseek.com" ? { thinking: { type: "disabled" } } : {}),
        messages: [
          { role: "system", content: prompt },
          { role: "user", content },
        ],
        max_tokens: 1800,
        ...output,
      }),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new ModelProviderError(response.status);
    }
    const body = (await response.json().catch(() => {
      transport.throwIfAborted();
      throw new Error("模型服务返回的响应格式不正确，请稍后重试。");
    })) as ModelCompletion;
    return { choice: body?.choices?.length === 1 ? body.choices[0] : undefined, usage: body?.usage };
  };
  const first = await complete(system, {
    tools: [{ type: "function", function: { name, description, parameters } }],
    tool_choice: { type: "function", function: { name } },
    ...(fallback?.toolMaxTokens === undefined ? {} : { max_tokens: fallback.toolMaxTokens }),
  });
  const firstMessage = first.choice?.message;
  const noCalls = (calls: unknown) => calls === undefined || calls === null || (Array.isArray(calls) && calls.length === 0);
  const unstructured = first.choice?.finish_reason === "stop" &&
    noCalls(firstMessage?.tool_calls) &&
    typeof firstMessage?.content === "string" && !!firstMessage.content.trim();
  const retry = fallback && !firstMessage?.refusal && (first.choice?.finish_reason === "length" || unstructured);
  if (retry) transport.throwIfAborted();
  const settled = retry
    ? await complete(fallback.prompt, { response_format: { type: "json_object" }, max_tokens: fallback.maxTokens },
      fallback.input === undefined ? userContent : JSON.stringify(fallback.input))
    : first;
  const choice = settled.choice;
  if (choice?.message?.refusal || choice?.finish_reason === "content_filter")
    throw new Error("模型服务未完成回复，请调整问题后重试。");
  if (choice?.finish_reason === "length") throw new Error("模型的结构化结果被截断，请缩短问题后重试。");
  const calls = choice?.message?.tool_calls;
  let content: unknown;
  if (retry) {
    if (choice?.finish_reason !== "stop" || !noCalls(calls))
      throw new Error("模型未返回完整的 JSON 结果，请重试。");
    content = choice.message?.content;
  } else {
    if (!Array.isArray(calls) || calls.length !== 1 || calls[0]?.function?.name !== name)
      throw new Error("模型须返回一次指定的工具调用，请换一种问法后重试。");
    content = calls[0].function.arguments;
  }
  let value: unknown;
  try {
    if (typeof content !== "string") throw new Error();
    value = JSON.parse(content);
  } catch {
    throw new Error(retry ? "模型返回的 JSON 格式不正确，请重试。" : "模型返回的工具参数格式不正确，请重试。");
  }
  const tokens = (key: keyof ModelUsage) => {
    const amount = settled.usage?.[key];
    const prior = retry ? first.usage?.[key] : 0;
    return typeof amount === "number" && Number.isInteger(amount) && amount >= 0 &&
      typeof prior === "number" && Number.isInteger(prior) && prior >= 0 ? amount + prior : null;
  };
  return {
    value,
    mode: "model" as const,
    completionFormat: retry ? "json" as const : "tool" as const,
    latencyMs: Math.round(performance.now() - started),
    usage: {
      input: tokens("prompt_tokens"),
      output: tokens("completion_tokens"),
    },
  };
}
