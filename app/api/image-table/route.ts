import { acquireAssistant } from "@/lib/assistant-guard";
import { IMAGE_BODY_LIMIT, validateImageDataUrl } from "@/lib/image-table";
import { extractImageTable, isImageTableProvider } from "@/lib/image-table-model";
import { validateVisitorModel } from "@/lib/visitor-credentials";
import { rejectModelRequest } from "@/lib/model-config";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const fail = (error: string, status: number) => Response.json({ error }, { status, headers });

async function readImage(request: Request) {
  if (Number(request.headers.get("content-length")) > IMAGE_BODY_LIMIT) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > IMAGE_BODY_LIMIT) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: Request) {
  const key = request.headers.get("X-DataPilot-Api-Key");
  if (!key) return rejectModelRequest(request, fail("请为本次图片识别配置个人 API。", 409), IMAGE_BODY_LIMIT);
  const provider = request.headers.get("X-DataPilot-Provider") || "";
  if (!isImageTableProvider(provider)) return rejectModelRequest(request, fail("请选择支持看图的 API 服务。", 400), IMAGE_BODY_LIMIT);
  let config;
  try {
    config = validateVisitorModel({ provider, key, model: request.headers.get("X-DataPilot-Model") || "" });
  } catch {
    return rejectModelRequest(request, fail("请检查图片识别的 API 密钥和模型 ID。", 400), IMAGE_BODY_LIMIT);
  }
  const gate = acquireAssistant(request);
  if (gate.response) return rejectModelRequest(request, gate.response, IMAGE_BODY_LIMIT);
  try {
    let imageDataUrl;
    try {
      const text = await readImage(request);
      if (text === null) return fail("图片超过 3 MB。", 413);
      imageDataUrl = validateImageDataUrl(text);
    } catch {
      return fail("图片格式不正确，请选择 PNG、JPEG 或 WebP。", 400);
    }
    const result = await extractImageTable(config, imageDataUrl, request.signal);
    return result.error ? fail(result.error, 502) : Response.json(result, { headers });
  } catch (error) {
    return fail(error instanceof Error && error.name === "TimeoutError" ? "图片识别超时，请缩小截图后重试。" : "图片识别服务暂不可用，请稍后重试。", 502);
  } finally {
    gate.release();
  }
}
