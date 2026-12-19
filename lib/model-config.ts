import { MODEL_PROVIDERS, validateVisitorModel } from "./visitor-credentials";
import type { ModelSettings } from "./model-tool";

/** Request-scoped BYOK only. Never fall back to a deployment owner's credentials. */
export function modelConfig(request?: Request): ModelSettings {
  const key = request?.headers.get("X-DataPilot-Api-Key");
  if (!key) return {};
  const config = validateVisitorModel({
    key,
    provider: request!.headers.get("X-DataPilot-Provider") || "deepseek",
    model: request!.headers.get("X-DataPilot-Model") || "deepseek-flash",
  });
  return { key: config.key, model: config.model, url: MODEL_PROVIDERS[config.provider].url };
}
export function requestModelConfig(request: Request) {
  try { return { config: modelConfig(request), response: undefined }; }
  catch {
    return { config: {} as ModelSettings, response: Response.json(
      { ok: false, error: "API 配置无效，请在工作空间设置中重新填写。", message: "API 配置无效，请在工作空间设置中重新填写。" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    ) };
  }
}

export async function rejectModelRequest(request: Request, response: Response, byteLimit = 100000): Promise<Response> {
  const length = Number(request.headers.get("content-length"));
  const body = request.body;
  if (!body || request.bodyUsed || body.locked || !Number.isInteger(length) || length <= 0 || length > byteLimit) return response;

  // Finishing bounded bodies keeps the connection usable after an early rejection.
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  const deadline = setTimeout(cancel, 1000);
  try {
    let size = 0;
    while (size <= byteLimit) {
      const chunk = await reader.read();
      if (chunk.done) return response;
      size += chunk.value.byteLength;
    }
    cancel();
  } catch {
    // A disconnected sender cannot change the response the route selected.
  } finally {
    clearTimeout(deadline);
    reader.releaseLock();
  }
  return response;
}
