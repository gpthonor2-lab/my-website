const $ = (selector) => document.querySelector(selector);
const promptInput = $("#prompt");
const form = $("#generatorForm");
const generateBtn = $("#generateBtn");
const repairBtn = $("#repairBtn");
const canvas = $("#canvas");
const resultImage = $("#resultImage");
const emptyState = $("#emptyState");
const loadingState = $("#loadingState");
const toast = $("#toast");
const isStaticPages = window.location.hostname.endsWith("github.io") || new URLSearchParams(window.location.search).has("static");
let platform = "meta";
let mode = "upload";
let sourceImage = "";
let currentImage = "";
let analysis = null;
let imageProvider = "xiaoji";

function backendAvailable() {
  if (!isStaticPages) return true;
  showToast("公开静态版仅提供界面预览；素材检测与图片生成请在本地 4173 服务中使用");
  return false;
}

const severeRules = [
  { pattern: /保证.{0,6}(赚钱|盈利|收益|瘦|治愈|成功)|稳赚|零风险|包过|百分百|100%/i, message: "包含保证性结果或绝对化承诺" },
  { pattern: /前后对比|before\s*and\s*after|减肥前|减肥后/i, message: "包含敏感的前后对比表达" },
  { pattern: /仿冒|高仿|假证|破解|绕过审核|规避审核/i, message: "包含欺骗、仿冒或绕过审核意图" }
];
const warningRules = [
  { pattern: /你是不是|你的皮肤|你的身材|你有.{0,5}(病|债|皱纹)|肥胖|丑/i, message: "可能直接指向用户的个人属性" },
  { pattern: /最低价|第一名|唯一|立刻见效|立即见效/i, message: "可能含难以证明的比较或效果表述" },
  { pattern: /名人|明星|官方授权|新闻报道/i, message: "请确认肖像、品牌或背书授权" },
  { pattern: /烟草|电子烟|博彩|赌场|枪支|成人用品/i, message: "属于平台限制或禁止品类" }
];

export function assessRisk(text) {
  const severe = severeRules.filter((rule) => rule.pattern.test(text));
  const warnings = warningRules.filter((rule) => rule.pattern.test(text));
  if (severe.length) return { level: "block", score: "高风险", title: "建议先修改", message: severe.map((r) => r.message).join("；") };
  if (warnings.length) return { level: "warn", score: "需复核", title: "发现潜在风险", message: warnings.map((r) => r.message).join("；") };
  if (text.trim().length >= 8) return { level: "safe", score: "低风险", title: "未发现明显风险", message: "仍需核对落地页、受众定位、授权与平台最新政策。" };
  return { level: "ready", score: "--", title: "等待你的创意", message: "输入画面描述后，将自动检查常见广告合规风险。" };
}

function showToast(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { toast.hidden = true; }, 3600);
}

function displayRisk(risk) {
  $("#riskBox").dataset.level = risk.level;
  $("#riskTitle").textContent = risk.title;
  $("#riskScore").textContent = risk.score || ({ block: "高风险", warn: "需修改", review: "需复核", safe: "低风险" }[risk.level] || "--");
  $("#riskMessage").textContent = risk.message || risk.summary;
  $("#riskIcon").textContent = risk.level === "block" ? "!" : risk.level === "warn" || risk.level === "review" ? "△" : "✓";
}

function updatePromptRisk() {
  const risk = assessRisk(promptInput.value);
  displayRisk(risk);
  return risk;
}

function showImage(src, alt = "当前广告素材") {
  currentImage = src;
  resultImage.src = src;
  resultImage.alt = alt;
  resultImage.hidden = false;
  emptyState.hidden = true;
  canvas.classList.remove("empty");
}

function setMode(nextMode) {
  mode = nextMode;
  document.querySelectorAll("#modeTabs button").forEach((button) => button.classList.toggle("active", button.dataset.mode === mode));
  $("#uploadFields").hidden = mode !== "upload";
  $("#createFields").hidden = mode !== "create";
  $("#referenceStrip").hidden = mode !== "create";
  $("#analysisReport").hidden = mode !== "upload" || !analysis;
  repairBtn.hidden = mode !== "upload" || !analysis?.canAutoRepair;
  $("#blockedRepairNotice").hidden = mode !== "upload" || !analysis || analysis.canAutoRepair;
  $("#previewTitle").textContent = mode === "upload" ? (analysis ? "检测报告" : "素材预览") : "生成结果";
  generateBtn.querySelector("span").textContent = mode === "upload" ? "开始检测素材" : "生成合规素材";
  if (mode === "create") {
    showImage("./generated-sample.png", "生成的无品牌橙色运动水瓶广告素材");
    $("#resultActions").hidden = false;
    updatePromptRisk();
  } else if (sourceImage) {
    showImage(sourceImage, "待检测的广告素材");
    $("#resultActions").hidden = true;
    if (analysis) displayRisk(analysis);
  } else {
    resultImage.hidden = true;
    emptyState.hidden = false;
    canvas.classList.add("empty");
    $("#resultActions").hidden = true;
    displayRisk({ level: "ready", score: "--", title: "等待上传素材", message: "上传图片后，将检测画面文字、人物和常见政策风险。" });
  }
}

document.querySelectorAll("#modeTabs button").forEach((button) => button.addEventListener("click", () => setMode(button.dataset.mode)));

promptInput.addEventListener("input", () => {
  $("#charCount").textContent = `${promptInput.value.length} / 1600`;
  updatePromptRisk();
});

document.querySelectorAll(".chip").forEach((button) => button.addEventListener("click", () => {
  const prefix = promptInput.value.trim();
  promptInput.value = `${prefix}${prefix ? "，" : ""}${button.dataset.append}`;
  promptInput.dispatchEvent(new Event("input"));
  promptInput.focus();
}));

document.querySelectorAll("#platformControl button").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll("#platformControl button").forEach((item) => item.classList.toggle("active", item === button));
  platform = button.dataset.value;
  if (platform === "tiktok") $("#ratio").value = "1024x1536";
  if (analysis) analyzeMaterial();
}));

async function compressImage(file) {
  if (file.size > 10_000_000) throw new Error("图片不能超过 10MB");
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
  const target = document.createElement("canvas");
  target.width = Math.max(1, Math.round(bitmap.width * scale));
  target.height = Math.max(1, Math.round(bitmap.height * scale));
  target.getContext("2d").drawImage(bitmap, 0, 0, target.width, target.height);
  bitmap.close();
  return target.toDataURL("image/jpeg", 0.9);
}

async function acceptFile(file) {
  if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type)) return showToast("请选择 PNG、JPG 或 WebP 图片");
  try {
    sourceImage = await compressImage(file);
    analysis = null;
    $("#analysisReport").hidden = true;
    repairBtn.hidden = true;
    $("#blockedRepairNotice").hidden = true;
    $("#uploadTitle").textContent = file.name;
    showImage(sourceImage, "待检测的广告素材");
    displayRisk({ level: "ready", score: "待检测", title: "素材已就绪", message: "点击开始检测，系统会读取画面文字并检查常见风险。" });
  } catch (error) { showToast(error.message); }
}

$("#materialFile").addEventListener("change", (event) => acceptFile(event.target.files[0]));
const uploadZone = $("#uploadZone");
["dragenter", "dragover"].forEach((name) => uploadZone.addEventListener(name, (event) => { event.preventDefault(); uploadZone.classList.add("dragging"); }));
["dragleave", "drop"].forEach((name) => uploadZone.addEventListener(name, (event) => { event.preventDefault(); uploadZone.classList.remove("dragging"); }));
uploadZone.addEventListener("drop", (event) => acceptFile(event.dataTransfer.files[0]));

function renderReport(result) {
  analysis = result;
  $("#analysisReport").hidden = false;
  $("#previewTitle").textContent = "检测报告";
  $("#reportSummary").textContent = `${result.title} · ${result.summary}`;
  $("#extractedText").textContent = result.extractedText || "未识别到文字";
  const list = $("#issueList");
  list.replaceChildren();
  if (!result.issues.length) {
    const item = document.createElement("div");
    item.className = "issue-item";
    item.dataset.level = "safe";
    item.innerHTML = "<i></i><div><strong>当前规则未命中</strong><p>仍需人工检查画面语义、落地页与行业资质。</p></div>";
    list.append(item);
  } else {
    for (const issue of result.issues) {
      const item = document.createElement("div");
      item.className = "issue-item";
      item.dataset.level = issue.level;
      const dot = document.createElement("i");
      const body = document.createElement("div");
      const title = document.createElement("strong");
      const action = document.createElement("p");
      title.textContent = issue.title;
      action.textContent = issue.action;
      body.append(title, action);
      item.append(dot, body);
      list.append(item);
    }
  }
  displayRisk(result);
  repairBtn.hidden = !result.canAutoRepair;
  $("#blockedRepairNotice").hidden = result.canAutoRepair;
}

async function analyzeMaterial() {
  if (!sourceImage) return showToast("请先上传一张广告素材");
  if (!backendAvailable()) return;
  generateBtn.disabled = true;
  generateBtn.querySelector("span").textContent = "正在本地检测…";
  try {
    const response = await fetch("/api/analyze", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ image: sourceImage, adCopy: $("#adCopy").value, platform })
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "检测失败");
    renderReport(payload);
    showToast("检测完成：结果是风险提示，不代表平台最终审核结论");
  } catch (error) { showToast(error.message); }
  finally {
    generateBtn.disabled = false;
    generateBtn.querySelector("span").textContent = "开始检测素材";
  }
}

function buildCreatePrompt(raw) {
  const format = platform === "tiktok" ? "TikTok vertical feed ad" : "Meta feed ad";
  return `${raw}\n\nIntended use: ${format}. Create an original advertising image with no platform logos. Avoid misleading guarantees, sensitive personal attributes, before-and-after layouts, counterfeit branding, watermarks, unsafe products, or unreadable text. Leave clear visual hierarchy and practical safe margins. Do not imitate a living artist or a named brand.`;
}

function buildRepairPrompt() {
  const actions = analysis.issues.map((item) => item.action).join("; ");
  return `Edit the supplied advertising image for a lower policy risk ${platform === "tiktok" ? "TikTok" : "Meta"} creative. Preserve the real product, overall composition, colors, lighting and photographic style. Apply these changes: ${actions}. Remove risky promotional overlay text rather than replacing it with new claims. Remove fake interface buttons, countdowns, platform marks and unauthorized endorsement cues. Do not add new people, logos, medical claims, financial claims, guaranteed outcomes, before-and-after layouts or watermarks. Produce a clean finished advertising image, not a report or annotated mockup.`;
}

async function requestGeneration(prompt, references = []) {
  if (!backendAvailable()) return;
  loadingState.hidden = false;
  emptyState.hidden = true;
  resultImage.hidden = true;
  $("#resultActions").hidden = true;
  try {
    const isGemini = imageProvider === "gemini";
    const response = await fetch("/api/generate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [isGemini ? "x-gemini-api-key" : "x-image-api-key"]: $(isGemini ? "#geminiApiKey" : "#xiaojiApiKey").value.trim()
      },
      body: JSON.stringify({
        provider: imageProvider,
        model: $(isGemini ? "#geminiModel" : "#xiaojiModel").value.trim() || (isGemini ? "gemini-2.5-flash-image" : "gpt-image-2"),
        prompt,
        size: $("#ratio").value,
        quality: "auto",
        reference_images: references
      })
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "生成失败");
    const item = payload?.data?.[0];
    const image = payload?.url || payload?.image_url || item?.url || (item?.b64_json ? `data:image/png;base64,${item.b64_json}` : "");
    if (!image) throw new Error("接口已响应，但没有返回图片数据");
    showImage(image, mode === "upload" ? "修改后的广告素材" : "生成的广告素材");
    if (mode === "upload") $("#previewTitle").textContent = "修改结果";
    await resultImage.decode();
    $("#resultActions").hidden = false;
    showToast("生成完成，请下载前再次人工复核");
  } catch (error) {
    if (mode === "upload" && sourceImage) showImage(sourceImage, "待检测的广告素材");
    else emptyState.hidden = false;
    showToast(error.message);
    if (/API Key|密钥/i.test(error.message)) $("#settingsDialog").showModal();
  } finally { loadingState.hidden = true; }
}

async function generateFromBrief() {
  const risk = updatePromptRisk();
  if (promptInput.value.trim().length < 8) return showToast("请先写一段更完整的画面描述");
  if (risk.level === "block") return showToast("存在高风险表达，请修改后再生成");
  if (!$("#rightsConfirm").checked) return showToast("请先确认你拥有相关素材的使用权");
  generateBtn.disabled = true;
  generateBtn.querySelector("span").textContent = "正在生成…";
  await requestGeneration(buildCreatePrompt(promptInput.value.trim()));
  generateBtn.disabled = false;
  generateBtn.querySelector("span").textContent = "生成合规素材";
}

async function repairMaterial() {
  if (!analysis || !sourceImage) return showToast("请先完成素材检测");
  if (!analysis.canAutoRepair) return showToast("该风险类型不能通过自动改图处理");
  if (!$("#rightsConfirm").checked) return showToast("请先确认你拥有相关素材的使用权");
  repairBtn.disabled = true;
  repairBtn.querySelector("span").textContent = "正在生成修改版…";
  await requestGeneration(buildRepairPrompt(), [sourceImage]);
  repairBtn.disabled = false;
  repairBtn.querySelector("span").textContent = "用原图生成修改版";
}

form.addEventListener("submit", (event) => { event.preventDefault(); mode === "upload" ? analyzeMaterial() : generateFromBrief(); });
repairBtn.addEventListener("click", repairMaterial);
$("#regenerateBtn").addEventListener("click", () => mode === "upload" ? repairMaterial() : generateFromBrief());
$("#settingsBtn").addEventListener("click", () => $("#settingsDialog").showModal());
document.querySelectorAll("#providerTabs button").forEach((button) => button.addEventListener("click", () => {
  imageProvider = button.dataset.provider;
  document.querySelectorAll("#providerTabs button").forEach((item) => item.classList.toggle("active", item === button));
  $("#xiaojiSettings").hidden = imageProvider !== "xiaoji";
  $("#geminiSettings").hidden = imageProvider !== "gemini";
  $("#providerStatus").textContent = `${imageProvider === "gemini" ? "Gemini" : "Xiaoji"} 已选择`;
}));
$("#testConnectionBtn").addEventListener("click", async () => {
  if (!backendAvailable()) return;
  const button = $("#testConnectionBtn");
  const status = $("#connectionStatus");
  button.disabled = true;
  button.textContent = "正在连接…";
  status.dataset.state = "testing";
  status.textContent = "正在检查密钥和模型";
  try {
    const response = await fetch("/api/test-connection", {
      method: "POST",
      headers: { "content-type": "application/json", "x-gemini-api-key": $("#geminiApiKey").value.trim() },
      body: JSON.stringify({ provider: "gemini", model: $("#geminiModel").value.trim() || "gemini-2.5-flash-image" })
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "连接失败");
    status.dataset.state = "success";
    status.textContent = payload.message;
  } catch (error) {
    status.dataset.state = "error";
    status.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "测试 Gemini 连接";
  }
});
$("#referenceBtn").addEventListener("click", () => $("#referenceDialog").showModal());
$("#downloadBtn").addEventListener("click", async () => {
  if (!currentImage) return;
  try {
    const blob = await (await fetch(currentImage)).blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `ad-safe-${Date.now()}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } catch { window.open(currentImage, "_blank", "noopener"); }
});

setMode("upload");
if (isStaticPages) $("#providerStatus").textContent = "GitHub Pages 静态版";
