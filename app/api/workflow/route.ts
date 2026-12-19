import { workflowRequestSchema, createWorkflow } from "@/lib/workflow-model";
import { rejectModelRequest, requestModelConfig } from "@/lib/model-config";
import { acquireAssistant } from "@/lib/assistant-guard";
import { modelProviderResponse } from "@/lib/model-tool";
import { WorkflowIntentError } from "@/lib/workflow-intent";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const { config, response: configError } = requestModelConfig(request);
  if (configError) return rejectModelRequest(request, configError);
  if (!config.key)
    return rejectModelRequest(request, Response.json(
      { error: "AI 功能需自行接入 API，请在工作空间设置中配置；仍可使用业务诊断手动分析。" },
      { status: 409, headers: { "Cache-Control": "no-store" } },
    ));
  let input;
  try {
    const text = await request.text();
    if (text.length > 100000)
      return Response.json({ error: "问题与摘要过大。" }, { status: 413 });
    input = workflowRequestSchema.parse(JSON.parse(text));
  } catch {
    return Response.json(
      { error: "问题或字段摘要格式不正确。" },
      { status: 400 },
    );
  }
  const gate = acquireAssistant(request);
  if (gate.response) return gate.response;
  try {
    return Response.json(
      await createWorkflow(input, config, request.signal, fetch),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof WorkflowIntentError) return Response.json({ error: error.message }, { status: 422 });
    const unavailable = modelProviderResponse(error, "仍可手动设置周期并运行本机分析。");
    if (unavailable) return unavailable;
    return Response.json(
      {
        error:
          error instanceof Error && error.name === "TimeoutError"
            ? "模型规划超时，请重试。"
            : "未能生成有效周期计划，请明确指标、日期和分解维度后重试。",
      },
      { status: 502 },
    );
  } finally {
    gate.release();
  }
}
