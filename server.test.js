import test from "node:test";
import assert from "node:assert/strict";
import { analyzePolicy, buildGeminiRequest, extractGeminiResult, generateImage, normalizeGenerationBody, normalizeProvider } from "./server.js";

test("normalizes supported generation fields", () => {
  assert.deepEqual(normalizeGenerationBody({ prompt: "一瓶橙色饮料放在白色底座上", size: "1024x1536", quality: "high" }), {
    model: "gpt-image-2", prompt: "一瓶橙色饮料放在白色底座上", size: "1024x1536", quality: "high", n: 1
  });
});

test("falls back from unsupported options", () => {
  const result = normalizeGenerationBody({ prompt: "minimal product image", size: "999x999", quality: "ultra", model: "custom" });
  assert.equal(result.size, "1024x1024");
  assert.equal(result.quality, "auto");
  assert.equal(result.model, "custom");
});

test("rejects short prompts", () => {
  assert.throws(() => normalizeGenerationBody({ prompt: "short" }), /8/);
});

test("passes a valid reference image through to generation", () => {
  const image = "data:image/png;base64,aGVsbG8=";
  assert.equal(normalizeGenerationBody({ prompt: "remove unsafe overlay text", reference_images: [image] }).reference_images[0], image);
});

test("policy analysis blocks guaranteed claims", () => {
  const result = analyzePolicy("保证百分百赚钱，零风险", {}, "meta");
  assert.equal(result.level, "block");
  assert.ok(result.issues.some((item) => item.id === "MISLEADING_GUARANTEE"));
});

test("policy analysis flags faces for rights review", () => {
  const result = analyzePolicy("普通产品展示", { faceCount: 1 }, "tiktok");
  assert.equal(result.level, "review");
  assert.ok(result.issues.some((item) => item.id === "FACE_RIGHTS"));
});

test("policy analysis blocks gambling creatives and disables repair", () => {
  const result = analyzePolicy("娱乐城 Slot 免费旋转 38次", {}, "meta");
  assert.equal(result.level, "block");
  assert.equal(result.canAutoRepair, false);
  assert.ok(result.issues.some((item) => item.id === "RESTRICTED_CATEGORY"));
});

test("builds Gemini image generation input with a reference image", () => {
  const request = buildGeminiRequest({
    model: "gemini-2.5-flash-image",
    prompt: "Create a clean product advertising photograph",
    size: "1024x1536",
    reference_images: ["data:image/jpeg;base64,aGVsbG8="]
  });
  assert.equal(request.model, "gemini-2.5-flash-image");
  assert.equal(request.body.generationConfig.imageConfig.aspectRatio, "4:5");
  assert.equal(request.body.contents[0].parts[1].inlineData.mimeType, "image/jpeg");
});

test("extracts Gemini inline image into the app response format", () => {
  const result = extractGeminiResult({ candidates: [{ content: { parts: [{ text: "done" }, { inlineData: { mimeType: "image/png", data: "aW1hZ2U=" } }] } }] }, "gemini-image");
  assert.equal(result.provider, "gemini");
  assert.equal(result.data[0].b64_json, "aW1hZ2U=");
  assert.equal(result.text, "done");
});

test("routes Gemini generation and maps invalid credentials", async () => {
  const calls = [];
  const result = await generateImage({ provider: "gemini", model: "gemini-2.5-flash-image", prompt: "Create a simple studio product photograph" }, { "x-gemini-api-key": "bad-key" }, async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ error: { message: "API key not valid" } }), { status: 400, headers: { "content-type": "application/json" } });
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /gemini-2\.5-flash-image:generateContent$/);
  assert.equal(calls[0].options.headers["x-goog-api-key"], "bad-key");
  assert.equal(result.status, 400);
  assert.equal(result.payload.error, "API key not valid");
});

test("rejects an unknown generation provider", () => {
  assert.throws(() => normalizeProvider("other"), /不支持/);
});
