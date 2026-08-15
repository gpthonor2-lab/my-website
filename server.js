import http from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { dirname, extname, join, normalize } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("./public", import.meta.url));
const port = Number(process.env.PORT || 4173);
const xiaojiUpstream = "https://xiaoji.baziapi.site/v1/images/generations";
const geminiUpstream = "https://generativelanguage.googleapis.com/v1beta";
const maxBodyBytes = 15_000_000;
const runFile = promisify(execFile);
const visionScript = fileURLToPath(new URL("./vision-ocr.swift", import.meta.url));
const visionBinary = fileURLToPath(new URL("./.cache/vision-ocr", import.meta.url));
let visionBuild;

async function ensureVisionBinary() {
  try {
    await stat(visionBinary);
    return visionBinary;
  } catch {
    if (!visionBuild) {
      visionBuild = (async () => {
        await mkdir(fileURLToPath(new URL("./.cache", import.meta.url)), { recursive: true });
        await runFile("/usr/bin/swiftc", [visionScript, "-o", visionBinary], { timeout: 120_000, maxBuffer: 5_000_000 });
        return visionBinary;
      })();
    }
    return visionBuild;
  }
}

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

export function normalizeGenerationBody(input = {}) {
  const prompt = String(input.prompt || "").trim();
  if (prompt.length < 8 || prompt.length > 4000) {
    throw new Error("提示词需为 8–4000 个字符");
  }
  const body = {
    model: String(input.model || "gpt-image-2"),
    prompt,
    size: ["1024x1024", "1024x1536", "1536x1024"].includes(input.size)
      ? input.size
      : "1024x1024",
    quality: ["low", "medium", "high", "auto"].includes(input.quality)
      ? input.quality
      : "auto",
    n: 1
  };
  if (Array.isArray(input.reference_images) && input.reference_images.length) {
    body.reference_images = input.reference_images.slice(0, 1).map((value) => {
      const image = String(value || "");
      if (!/^data:image\/(png|jpeg|webp);base64,/i.test(image) && !/^https:\/\//i.test(image)) {
        throw new Error("参考图格式无效");
      }
      return image;
    });
  }
  return body;
}

export function normalizeProvider(value = "xiaoji") {
  const provider = String(value || "xiaoji").toLowerCase();
  if (!["xiaoji", "gemini"].includes(provider)) throw new Error("不支持的图片服务商");
  return provider;
}

function normalizeGeminiModel(value) {
  const model = String(value || "gemini-2.5-flash-image").trim().replace(/^models\//, "");
  if (!/^[a-z0-9._-]+$/i.test(model)) throw new Error("Gemini 模型名称无效");
  return model;
}

function dataImagePart(value) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(String(value || ""));
  if (!match) throw new Error("Gemini 参考图必须是已上传的 PNG、JPG 或 WebP 图片");
  return { inlineData: { mimeType: match[1].toLowerCase(), data: match[2] } };
}

export function buildGeminiRequest(input = {}) {
  const normalized = normalizeGenerationBody({ ...input, model: input.model || "gemini-2.5-flash-image" });
  const aspectRatio = {
    "1024x1024": "1:1",
    "1024x1536": "4:5",
    "1536x1024": "16:9"
  }[normalized.size];
  const parts = [{ text: normalized.prompt }];
  for (const image of normalized.reference_images || []) parts.push(dataImagePart(image));
  return {
    model: normalizeGeminiModel(normalized.model),
    body: {
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseModalities: ["TEXT", "IMAGE"],
        imageConfig: { aspectRatio }
      }
    }
  };
}

export function extractGeminiResult(payload = {}, model = "") {
  const parts = payload?.candidates?.[0]?.content?.parts || [];
  const imagePart = parts.find((part) => part.inlineData?.data || part.inline_data?.data);
  const inline = imagePart?.inlineData || imagePart?.inline_data;
  if (!inline?.data) {
    const reason = payload?.promptFeedback?.blockReason || payload?.prompt_feedback?.block_reason;
    throw new Error(reason ? `Gemini 未生成图片：${reason}` : "Gemini 已响应，但没有返回图片数据");
  }
  const mimeType = inline.mimeType || inline.mime_type || "image/png";
  return {
    provider: "gemini",
    model,
    data: [{ b64_json: inline.data, mime_type: mimeType }],
    text: parts.filter((part) => part.text).map((part) => part.text).join("\n")
  };
}

const policyRules = [
  { id: "MISLEADING_GUARANTEE", level: "block", pattern: /保证.{0,8}(赚钱|盈利|收益|瘦|治愈|成功)|稳赚|零风险|包过|百分百|100%|guaranteed?\s+(profit|result|win)/i, title: "保证性结果", action: "删除无法证明的保证、收益或效果承诺" },
  { id: "BEFORE_AFTER", level: "block", pattern: /前后对比|使用前|使用后|减肥前|减肥后|before\s*(and|&|\/)\s*after/i, title: "敏感前后对比", action: "改为单一状态的产品展示，不呈现身体或健康效果对比" },
  { id: "EVASION", level: "block", pattern: /绕过审核|规避审核|躲避审核|防封|过审技术/i, title: "绕过审核表达", action: "删除规避审核相关内容，改为真实产品说明" },
  { id: "PERSONAL_ATTRIBUTE", level: "warn", pattern: /你是不是|你的皮肤|你的身材|你有.{0,6}(病|债|皱纹|肥胖)|are you (fat|broke|sick)/i, title: "直接指向个人属性", action: "改为不推断用户健康、外貌或财务状况的中性表达" },
  { id: "UNPROVEN_COMPARISON", level: "warn", pattern: /最低价|第一名|唯一|立刻见效|立即见效|全网最低|no\.?s*1|best\s+in/i, title: "难以证明的比较或效果", action: "删除最高级和即时效果，改为可验证的产品特征" },
  { id: "RESTRICTED_CATEGORY", level: "block", repairable: false, pattern: /烟草|电子烟|博彩|赌博|赌场|娱乐城|下注|投注|老虎机|免费旋转|百家乐|真人娱乐|枪支|成人用品|tobacco|vape|casino|slot|free\s*spins?|betting|jackpot|firearm/i, title: "限制或禁止品类", action: "该品类不能靠修改画面变成合规素材；请先确认平台、地区、年龄与牌照准入" },
  { id: "ENDORSEMENT_RIGHTS", level: "warn", pattern: /名人|明星|官方授权|新闻报道|celebrity|officially endorsed/i, title: "肖像或背书授权", action: "确认授权文件，无法确认时移除人物或背书标识" },
  { id: "URGENCY_PRESSURE", level: "warn", pattern: /仅限今天|马上抢|最后机会|倒计时|today only|last chance/i, title: "强迫式紧迫表达", action: "删除虚假倒计时和无法证明的限时表达" }
];

export function analyzePolicy(text = "", vision = {}, platform = "meta") {
  const normalized = String(text).replace(/\s+/g, " ").trim();
  const issues = policyRules.filter((rule) => rule.pattern.test(normalized)).map(({ pattern, ...rule }) => ({ ...rule, source: "ocr" }));
  if (Number(vision.faceCount) > 0) {
    issues.push({ id: "FACE_RIGHTS", level: "review", title: "画面包含人物", action: "确认肖像授权，并避免暗示个人健康、财务或其他敏感属性", source: "vision" });
  }
  const riskyLabels = (vision.labels || []).filter((item) => Number(item.confidence) >= 0.2 && /weapon|gun|tobacco|cigarette|alcohol|nudity|blood|gambling/i.test(item.identifier || ""));
  for (const item of riskyLabels.slice(0, 3)) {
    issues.push({ id: "VISUAL_REVIEW", level: "warn", title: `画面可能包含 ${item.identifier}`, action: "该画面分类需人工复核，确认是否属于限制品类", source: "vision", confidence: item.confidence });
  }
  const level = issues.some((item) => item.level === "block") ? "block" : issues.some((item) => item.level === "warn") ? "warn" : issues.length ? "review" : "safe";
  return {
    platform,
    level,
    title: level === "block" ? "发现明显高风险内容" : level === "warn" ? "发现需要修改的内容" : level === "review" ? "需要确认授权与上下文" : "文字层面未发现明显风险",
    summary: issues.length ? `共发现 ${issues.length} 项需要处理或确认的内容。` : "未命中当前规则库；画面语义、落地页和账户状态仍需人工复核。",
    extractedText: normalized,
    issues,
    canAutoRepair: issues.length > 0 && !issues.some((item) => item.repairable === false),
    visionScope: "本地 OCR、人脸与通用画面分类"
  };
}

function parseDataImage(value) {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(String(value || ""));
  if (!match) throw new Error("请上传 PNG、JPG 或 WebP 图片");
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length || buffer.length > 10_000_000) throw new Error("图片需小于 10MB");
  return { buffer, extension: match[1] === "jpeg" ? "jpg" : match[1] };
}

async function analyzeImage(req, res) {
  let filePath;
  try {
    const input = await readJson(req);
    const { buffer, extension } = parseDataImage(input.image);
    const directory = await mkdtemp(join(tmpdir(), "ad-safe-"));
    filePath = join(directory, `source.${extension}`);
    await writeFile(filePath, buffer);
    const executable = await ensureVisionBinary();
    const { stdout } = await runFile(executable, [filePath], { timeout: 90_000, maxBuffer: 5_000_000 });
    const vision = JSON.parse(stdout);
    const ocrText = (vision.text || []).map((item) => item.text).join(" ");
    return json(res, 200, { ...analyzePolicy(`${ocrText} ${input.adCopy || ""}`, vision, input.platform), vision });
  } catch (error) {
    return json(res, 400, { error: `素材检测失败：${error.message}` });
  } finally {
    if (filePath) rm(dirname(filePath), { recursive: true, force: true }).catch(() => {});
  }
}

async function readJson(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBodyBytes) throw new Error("请求内容过大");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function json(res, status, data) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  res.end(JSON.stringify(data));
}

async function fetchWithTimeout(url, options = {}, timeout = 180_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readUpstreamPayload(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { error: text || "上游接口返回了无法解析的内容" };
  }
}

function upstreamError(payload, fallback) {
  return payload?.error?.message || payload?.error?.status || payload?.error || fallback;
}

export async function generateImage(input, headers = {}, fetchImpl = fetch) {
  const provider = normalizeProvider(input.provider);
  if (provider === "gemini") {
    const key = process.env.GEMINI_API_KEY || headers["x-gemini-api-key"];
    if (!key) return { status: 401, payload: { error: "请输入 Gemini API Key 后再生成" } };
    const { model, body } = buildGeminiRequest(input);
    const response = await fetchImpl(`${geminiUpstream}/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body)
    });
    const payload = await readUpstreamPayload(response);
    if (!response.ok) return { status: response.status, payload: { error: upstreamError(payload, `Gemini 生成失败 (${response.status})`) } };
    return { status: 200, payload: extractGeminiResult(payload, model) };
  }

  const body = normalizeGenerationBody(input);
  const key = process.env.IMAGE_API_KEY || headers["x-image-api-key"];
  if (!key) return { status: 401, payload: { error: "请输入 Xiaoji API Key 后再生成" } };
  let response = await fetchImpl(xiaojiUpstream, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify(body)
  });
  let payload = await readUpstreamPayload(response);
  if (!response.ok) return { status: response.status, payload: { error: upstreamError(payload, `生成失败 (${response.status})`) } };

  const taskId = payload?.id || payload?.task_id;
  if (taskId && ["queued", "processing", "submitted"].includes(payload?.status)) {
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      response = await fetchImpl(`${xiaojiUpstream}/${encodeURIComponent(taskId)}`, {
        headers: { authorization: `Bearer ${key}` }
      });
      const task = await readUpstreamPayload(response);
      if (!response.ok) throw new Error(upstreamError(task, "任务查询失败"));
      if (["failed", "cancelled", "canceled"].includes(task?.status)) {
        throw new Error(task?.fail_reason || upstreamError(task, "图片生成失败"));
      }
      if (task?.status === "completed") {
        payload = task;
        break;
      }
    }
    if (payload?.status !== "completed") throw new Error("图片仍在生成，请稍后重试");
  }
  return { status: 200, payload };
}

async function proxyGeneration(req, res) {
  try {
    const input = await readJson(req);
    const result = await generateImage(input, req.headers, (url, options) => fetchWithTimeout(url, options));
    return json(res, result.status, result.payload);
  } catch (error) {
    const status = error?.name === "AbortError" ? 504 : 400;
    return json(res, status, { error: error?.name === "AbortError" ? "生成超时，请重试" : error.message });
  }
}

async function testConnection(req, res) {
  try {
    const input = await readJson(req);
    const provider = normalizeProvider(input.provider);
    if (provider !== "gemini") return json(res, 200, { ok: true, provider, message: "Xiaoji 服务端接口已配置" });
    const key = process.env.GEMINI_API_KEY || req.headers["x-gemini-api-key"];
    if (!key) return json(res, 401, { error: "请先输入 Gemini API Key" });
    const model = normalizeGeminiModel(input.model);
    const response = await fetchWithTimeout(`${geminiUpstream}/models/${encodeURIComponent(model)}`, {
      headers: { "x-goog-api-key": key }
    }, 30_000);
    const payload = await readUpstreamPayload(response);
    if (!response.ok) return json(res, response.status, { error: upstreamError(payload, `连接失败 (${response.status})`) });
    return json(res, 200, { ok: true, provider, model: payload.name || `models/${model}`, message: "Gemini 密钥和模型连接正常" });
  } catch (error) {
    const status = error?.name === "AbortError" ? 504 : 400;
    return json(res, status, { error: error?.name === "AbortError" ? "Gemini 连接超时" : error.message });
  }
}

async function serveStatic(req, res) {
  const url = new URL(req.url, "http://localhost");
  const pathname = url.pathname === "/" ? "/index.html" : url.pathname;
  const safePath = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
  const filePath = join(root, safePath);
  if (!filePath.startsWith(root)) return json(res, 403, { error: "Forbidden" });
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("Not found");
    const data = await readFile(filePath);
    res.writeHead(200, {
      "content-type": mime[extname(filePath)] || "application/octet-stream",
      "cache-control": extname(filePath) === ".html" ? "no-cache" : "public, max-age=3600",
      "x-content-type-options": "nosniff"
    });
    res.end(data);
  } catch {
    json(res, 404, { error: "Not found" });
  }
}

export const server = http.createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/api/analyze") return analyzeImage(req, res);
  if (req.method === "POST" && req.url === "/api/generate") return proxyGeneration(req, res);
  if (req.method === "POST" && req.url === "/api/test-connection") return testConnection(req, res);
  if (req.method === "GET") return serveStatic(req, res);
  json(res, 405, { error: "Method not allowed" });
});

if (process.env.NODE_ENV !== "test") {
  ensureVisionBinary().catch((error) => console.error(`Vision detector unavailable: ${error.message}`));
  server.listen(port, "127.0.0.1", () => {
    console.log(`Ad Safe Studio: http://127.0.0.1:${port}`);
  });
}
