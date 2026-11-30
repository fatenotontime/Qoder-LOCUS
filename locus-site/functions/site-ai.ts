const PUBLIC_CONTEXT = [
  "来源：达尔文《物种起源》1859 年版，第十一章地理分布。",
  "观察：成熟榛子未干燥时立即下沉；干燥后漂浮 90 天，随后种植能萌发。",
  "观察：带熟果的芦笋新鲜时漂浮 23 天，干燥后 85 天，种子随后萌发。",
  "观察：Helosciadium 成熟种子 2 天沉没；干燥后漂浮超过 90 天，种植后萌发。",
  "限制：作者提醒，暴露于海浪的植物可能比受保护的实验条件漂浮得更短。原文未提供盐度、温度和容器条件。",
].join("\n");
const QUESTIONS = {
  duration: "按原文观察，哪些材料干燥后漂浮更久？",
  limits: "这些观察能直接外推到真实海浪吗？",
  next: "如果继续验证，最值得比较哪两组条件？",
} as const;
type QuestionId = keyof typeof QUESTIONS;

const reply = (status: number, value: unknown, extra: HeadersInit = {}) =>
  Response.json(value, { status, headers: { "cache-control": "no-store", ...extra } });

function modelConfig() {
  const url = Deno.env.get("LOCUS_AI_BASE_URL")?.trim().replace(/\/+$/, "");
  const key = Deno.env.get("LOCUS_AI_KEY")?.trim();
  const model = Deno.env.get("LOCUS_AI_MODEL")?.trim();
  if (!url || !key || !model) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  } catch { return null; }
  return { url, key, model };
}

async function hasProxyToken(request: Request): Promise<boolean> {
  const secret = Deno.env.get("LOCUS_AI_PROXY_TOKEN");
  const received = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!secret || !received || received.length > 512) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([secret, received].map(async (value) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)))));
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index] ^ b[index];
  return difference === 0;
}

async function readObject(req: Request, limit: number): Promise<Record<string, unknown> | null> {
  if (!req.body || Number(req.headers.get("content-length")) > limit) return null;
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) { await reader.cancel(); return null; }
      text += decoder.decode(value, { stream: true });
    }
    const object: unknown = JSON.parse(text + decoder.decode());
    return object && typeof object === "object" && !Array.isArray(object) ? object as Record<string, unknown> : null;
  } catch { return null; }
  finally { reader.releaseLock(); }
}

async function complete(config: NonNullable<ReturnType<typeof modelConfig>>, body: Record<string, unknown>, timeout: number) {
  const upstream = await fetch(config.url + "/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer " + config.key, "content-type": "application/json" },
    body: JSON.stringify({ ...body, model: config.model, stream: false }),
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
  });
  if (!upstream.ok) {
    await upstream.body?.cancel();
    return { error: upstream.status === 429 ? 429 : upstream.status === 404 ? 404 : 502 };
  }
  const document = await upstream.json();
  const content = document?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) return { error: 502 };
  return { content, finishReason: document.choices[0].finish_reason ?? "stop" };
}

let demoActive = false;
let nextDemoAt = 0;
type DemoAnswer = { content: string; model: string; at: number };
const demoCache = new Map<QuestionId, DemoAnswer>();

export async function siteAi(request: Request, route: string): Promise<Response> {
  const demo = route === "/site-ai/demo" || route === "/site-ai/status";
  if (demo) {
    const enabled = Deno.env.get("LOCUS_SITE_AI_DEMO") === "1";
    const config = enabled ? modelConfig() : null;
    if (route === "/site-ai/status") return request.method === "GET"
      ? reply(200, { configured: Boolean(config) }) : reply(405, { error: "method_not_allowed" });
    if (request.method !== "POST") return reply(405, { error: "method_not_allowed" });
    if (!config) return reply(503, { error: "展示模型暂未启用，可以继续查看保存的对话。" });
    const body = await readObject(request, 512);
    if (typeof body?.questionId !== "string" || !Object.hasOwn(QUESTIONS, body.questionId)) {
      return reply(400, { error: "请选择一个公开样本问题。" });
    }
    const id = body.questionId as QuestionId;
    const cached = demoCache.get(id);
    if (cached?.model === config.model && Date.now() - cached.at < 300_000) return reply(200, { ...cached, cached: true });
    if (demoActive || Date.now() < nextDemoAt) return reply(429, { error: "模型正在处理，请稍后重试。" }, { "retry-after": "8" });
    demoActive = true;
    nextDemoAt = Date.now() + 8000;
    try {
      const result = await complete(config, {
        messages: [
          { role: "system", content: "你是研迹 LOCUS 公开样本助手。只根据给定材料回答，用中文，最多三条。区分实测观察、文献来源、推断与后续建议。缺失信息明确标出。不要假造实验条件。" },
          { role: "user", content: PUBLIC_CONTEXT + "\n问题：" + QUESTIONS[id] },
        ],
        temperature: 0.2,
        max_tokens: 800,
      }, 25_000);
      if (!result.content) return reply(result.error === 429 ? 429 : 502, { error: "模型暂时不可用，可以继续查看保存的对话。" });
      const answer = { content: result.content.slice(0, 3200), model: config.model, at: Date.now() };
      demoCache.set(id, answer);
      return reply(200, { ...answer, cached: false });
    } catch {
      return reply(502, { error: "模型未返回，请稍后重试。" });
    } finally { demoActive = false; }
  }

  if (route !== "/model/v1/chat/completions" && route !== "/model/v1/models") return reply(404, { error: "not_found" });
  if (!await hasProxyToken(request)) return reply(401, { error: "unauthorized" });
  const config = modelConfig();
  if (!config) return reply(503, { error: "model_not_configured" });
  if (route === "/model/v1/models") return request.method === "GET"
    ? reply(200, { object: "list", data: [{ id: config.model, object: "model" }] }) : reply(405, { error: "method_not_allowed" });
  if (request.method !== "POST") return reply(405, { error: "method_not_allowed" });
  const body = await readObject(request, 16 * 1024 * 1024);
  if (!body || !Array.isArray(body.messages) || !body.messages.length || body.messages.length > 64 ||
      typeof body.model !== "string" || body.model !== config.model || body.stream === true) {
    return reply(400, { error: "invalid_model_request" });
  }
  const limit = Number(body.max_tokens);
  const temperature = Number(body.temperature);
  try {
    const result = await complete(config, {
      messages: body.messages,
      max_tokens: Number.isFinite(limit) ? Math.max(1, Math.min(8192, Math.floor(limit))) : 4096,
      temperature: Number.isFinite(temperature) ? Math.max(0, Math.min(2, temperature)) : 0,
    }, 55_000);
    if (!result.content) return reply(result.error ?? 502, { error: "upstream_model_unavailable" });
    return reply(200, { model: config.model, choices: [{ index: 0, message: { role: "assistant", content: result.content }, finish_reason: result.finishReason }] });
  } catch {
    return reply(502, { error: "upstream_model_unreachable" });
  }
}

