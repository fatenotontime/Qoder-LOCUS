// LOCUS 三栏工作台前端（本地开发版）。
// 左：课题/子问题/材料与导入；中：原始材料（可高亮定位）；右：结构化结果与核对。
// 防护：所有写操作禁用按钮 + 处理中提示 + 内联错误 + 可重试；离开前脏检查。
import { filePicker, clearFile, originalLink, readBase64 } from "./lib/files.js";
import { api, startExercise, exerciseUrl } from "./lib/api.js";
import { computeLanes, timeLabel, durationSourceOf, formatDiagramDuration } from "./lib/lanes.js";
import { fmtTime, fmtEnum, fmtVersion, fmtNameOnce, fmtKind } from "./lib/format.js";
import { refLabel, reconTag, missingTag, topicObjects } from "./lib/refs.js";
import {
  topbarTopicHtml, emptyTopicGuideHtml, navHtml, navChar, panelErrorHtml, sidebarListHtml,
  topicOverviewHtml, topicFlowHtml, topicTodosHtml, subqBlockHtml, nextStepHtml, NAV_ITEMS,
} from "./lib/views.js";
import { knowledgeWorkspaceHtml, knowledgeReviewPaper, captureKnowledgePosition, restoreKnowledgePosition, renderKnowledgeForm, bindKnowledge, kzLeaveGuard, readableAttachments } from "./lib/pages/knowledge.js";
import { MANAGED, managementHtml, managementRows } from "./lib/pages/management.js";
import { experimentOverviewHtml, bindExperimentOverview, refreshExperimentOverview } from "./lib/pages/experiment-overview.js";
import { literatureDeskHtml, databaseTablesHtml } from "./lib/pages/workbench.js";
import { mountResearchDatabase, researchDatabaseShellHtml } from "./lib/pages/research-database.js";
import { COLUMN_NAMES_ZH } from "./lib/research-database.js";
import { renderAnalysisForm, currentTask, contextMapHtml, analysisRightHtml, analysisScriptHtml, snapshotHtml, bindAnalysis, showKernelPreview } from "./lib/pages/analysis.js";
import { libraryRows, libraryHtml, libraryResultsHtml, libraryDetailsHtml, conversationHtml, chatSourceHtml } from "./lib/pages/showcase-content.js";
import { workbenchDialog } from "./lib/pages/dialog.js";
import { recordFormHtml, recordSourcesHtml, bindRecordForm } from "./lib/pages/record-form.js";
import { kernelMethod, visibleKernel } from "./lib/pages/kernel.js";

let state = { topics: [], subquestions: [], assets: [], papers: [], attachments: [], cards: [], tables: [], adoptions: [], mappings: [], comparisons: [], protocols: [], templates: [], executions: [], samples: [], measurements: [], impacts: [], ocrs: [], analysisTasks: [], analysisResults: [], reports: [], chats: [] };
// 展示模式：公开构建在 index.html 注入 window.__LOCUS_DISPLAY__；无此配置时对既有行为零影响。
const DISPLAY_CFG = (typeof window !== "undefined" && window.__LOCUS_DISPLAY__) || null;
let displayMode = false;
let displaySuggestions = null; // 展示模式预取：下一步指导（B 交付 suggestions()）
let displayZip = null;         // 展示模式预取：样本 ZIP 元信息（B 交付 zipInfo()）
const ui = { nav: "topic", topicId: "", assetId: null, paperId: null, attId: null, tableId: null, highlight: null, cell: null, dirty: false, busy: false, cardFilter: "all", groupSel: new Set(), batch: null, ack: false, protocolId: null, executionId: null, stepSel: null, viewRev: null, editEventId: null, pauseSuggest: null, prepExtra: 0, taskId: null, chatId: null, reportId: null, reportWorking: {}, navCollapsed: false, kzTab: "todo", kzPanel: "cards", cardOpen: null, kzJob: null, kzStruct: null, kiView: null, suppressRecheck: null, stepDrafts: {}, topicViews: {}, manageQueries: {}, paperManageId: null, createOpen: false, toolsOpen: false, kzReviewId: null };
let lastAction = null; // { label, run }
function setDirty(value) {
  const next = Boolean(value);
  const changed = ui.dirty !== next;
  ui.dirty = next;
  const badge = document.getElementById("dirty-badge");
  if (!badge) return;
  badge.getAnimations().forEach((a) => a.cancel());
  if (next) {
    badge.hidden = false;
    if (changed && !prefersReducedMotion()) badge.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
  } else if (!badge.hidden) {
    if (prefersReducedMotion()) badge.hidden = true;
    else badge.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "ease-in" }).finished
      .then(() => { if (!ui.dirty) badge.hidden = true; })
      .catch(() => {});
  }
}

// A2 分区报错：只在触发它的面板内显示（left/mid/right），可关闭、带重试。
const errors = { left: null, mid: null, right: null };
const PANEL_OF = (el) => { const p = el?.closest?.(".pane"); return p ? (p.classList.contains("left") ? "left" : p.classList.contains("right") ? "right" : "mid") : "mid"; };

// 选择态持久（仅非敏感 UI 选择：页签/课题/材料/表块），刷新后归属正确。
const UI_KEY = (DISPLAY_CFG || new URLSearchParams(location.search).has("exercise")) ? null : "locus.ui.v2"; // 阶段5 重构：七入口导航，旧选择态作废，默认落课题首页
let uiRestored = false;
function saveUi() {
  if (!UI_KEY) return;
  try { localStorage.setItem(UI_KEY, JSON.stringify({ nav: ui.nav, topicId: ui.topicId, assetId: ui.assetId, paperId: ui.paperId, tableId: ui.tableId, cardFilter: ui.cardFilter, protocolId: ui.protocolId, executionId: ui.executionId, taskId: ui.taskId, chatId: ui.chatId, reportId: ui.reportId, navCollapsed: ui.navCollapsed, kzTab: ui.kzTab, kzPanel: ui.kzPanel, cardOpen: ui.cardOpen, manageQueries: ui.manageQueries, kzViews: ui.kzViews })); } catch {}
}
function restoreUi() {
  if (uiRestored) return;
  uiRestored = true;
  if (!UI_KEY) return;
  try {
    const s = JSON.parse(localStorage.getItem(UI_KEY) ?? "null");
    if (!s) return;
    if (["topic", "literature", "experiments", "papers", "knowledge", "protocol", "record", "sample", "analysis", "database", "chat", "library"].includes(s.nav)) ui.nav = s.nav;
    if (s.manageQueries && typeof s.manageQueries === "object") ui.manageQueries = s.manageQueries;
    if (s.kzViews && typeof s.kzViews === "object") ui.kzViews = s.kzViews;
    if (s.cardFilter === "all" || s.cardFilter === "pending" || s.cardFilter === "reviewed") ui.cardFilter = s.cardFilter;
    if (state.topics.some((t) => t.id === s.topicId)) ui.topicId = s.topicId;
    if (state.assets.some((a) => a.id === s.assetId)) ui.assetId = s.assetId;
    if (/^#\/(papers\/|knowledge)/.test(location.hash) && state.papers.some((p) => p.id === s.paperId)) ui.paperId = s.paperId;
    if (state.tables.some((t) => t.id === s.tableId)) ui.tableId = s.tableId;
    if (state.protocols.some((p) => p.id === s.protocolId)) ui.protocolId = s.protocolId;
    if (state.executions.some((e) => e.id === s.executionId)) ui.executionId = s.executionId;
    if (state.analysisTasks.some((t) => t.id === s.taskId)) ui.taskId = s.taskId;
    if (state.chats.some((c) => c.id === s.chatId)) ui.chatId = s.chatId;
    if (state.reports.some((r) => r.id === s.reportId)) ui.reportId = s.reportId;
    if (typeof s.navCollapsed === "boolean") ui.navCollapsed = s.navCollapsed;
    if (["todo", "cand", "skip", "excl"].includes(s.kzTab)) ui.kzTab = s.kzTab;
    if (["cards", "themes"].includes(s.kzPanel)) ui.kzPanel = s.kzPanel;
    if (typeof s.cardOpen === "string" || s.cardOpen === null) ui.cardOpen = s.cardOpen;
  } catch {}
}

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const topicName = (id) => state.topics.find((t) => t.id === id)?.name;

// ── 双卷主题与换卷动效 ─────────────────────────────────────
function prefersReducedMotion() { return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false; }

function clearBootState() {
  document.body.classList.add("booted");
  const c = $("#mid-content");
  c.classList.remove("boot-skel");
  c.removeAttribute("aria-busy");
}
function bootFailure(e) {
  const h = humanError(e);
  const raw = String(e?.message ?? e ?? "");
  const msg = h.message === raw ? "服务暂时不可用，请稍后重试。" : h.message;
  notify("mid", `加载失败：${msg}`, h.detail);
  clearBootState();
  $("#mid-content").innerHTML = `<div class="empty-state boot-error">
    <span class="es-seal" aria-hidden="true">迹</span>
    <div class="es-eyebrow">卷宗未展开</div>
    <h3>暂时读不到卷宗</h3>
    <p>${esc(msg)}</p>
    <div class="empty-actions"><button class="primary" id="boot-retry" type="button">重试读取</button>
      ${DISPLAY_CFG?.zipUrl ? `<a class="dx-dl" href="${esc(DISPLAY_CFG.zipUrl)}" download>下载样本 ZIP</a>` : ""}</div>
  </div>`;
  $("#material-list").innerHTML = `<p class="hint">等待卷宗…</p>`;
  $("#right-content").innerHTML = `<p class="hint">等待卷宗…</p>`;
  setStatus("读取失败");
}
// ── 展示模式接线：读取走静态快照适配器，写接口全部拦截 ──────
// 冻结接口：/display/display-api.js 导出 createDisplayApi({ baseUrl }) → 只读对象。
// 基础读：getState/getSource/backtrace/knowledgeItem/aiStatus/getJob；
// 扩展读（B 交付）：contextMap/zipInfo/suggestions。其余方法在展示模式一律只读。
const DISPLAY_READS = ["getState", "getSource", "backtrace", "knowledgeItem", "aiStatus", "getJob", "contextMap", "zipInfo", "suggestions"];
function displayReadonlyError() {
  const e = new Error("展示模式 · 只读：该操作在公开展示中不开放，请进入在线试玩。");
  e.readonly = true;
  return e;
}
async function installDisplayMode() {
  const mod = await import("/display/display-api.js");
  if (typeof mod.createDisplayApi !== "function") throw new Error("展示适配器缺少 createDisplayApi");
  const dapi = await mod.createDisplayApi({ baseUrl: DISPLAY_CFG.baseUrl, topicId: DISPLAY_CFG.topicId, zipUrl: DISPLAY_CFG.zipUrl });
  for (const m of DISPLAY_READS) {
    if (typeof dapi[m] === "function") api[m] = (...args) => dapi[m](...args);
  }
  for (const m of Object.keys(api)) {
    if (DISPLAY_READS.includes(m)) continue;
    api[m] = async () => {
      notify("mid", "展示模式 · 只读", "该操作在公开展示中不开放；进入在线试玩后可编辑。");
      throw displayReadonlyError();
    };
  }
  if (DISPLAY_CFG.showcase) {
    try {
      const { createShowcaseApi } = await import("/display/showcase.js");
      Object.assign(api, await createShowcaseApi(dapi, DISPLAY_CFG.baseUrl));
    } catch (error) {
      notify("mid", "展示互动样本读取失败", humanError(error).message);
    }
  }
  // 扩展读的预取缓存（缺项则保持 null，渲染层显示「缺项」提示，不现场合成）。
  if (typeof dapi.suggestions === "function") displaySuggestions = await dapi.suggestions().catch(() => null);
  if (typeof dapi.zipInfo === "function") displayZip = await dapi.zipInfo().catch(() => null);
  bindDisplayExtra();
  displayMode = true;
}
// 公开展示保留工作台结构，并在页头标出只读状态。
function markDisplayUi() {
  document.documentElement.dataset.displayMode = "on";
  const slot = document.getElementById("curtopic");
  if (slot && !document.getElementById("display-badge")) {
    const badge = document.createElement("span");
    badge.id = "display-badge";
    badge.className = "display-badge";
    badge.setAttribute("role", "note");
    badge.textContent = DISPLAY_CFG.label || "展示课题 · 只读";
    badge.style.cssText = "align-self:center;margin:0 10px;padding:2px 10px;border:1px solid currentColor;border-radius:999px;font-size:12px;letter-spacing:.04em;opacity:.72;white-space:nowrap;";
    slot.insertAdjacentElement("afterend", badge);
  }

}
// E4：实跑上下文图（数据来自 contextMap(taskId)，缺失显示缺项，不现场合成）。
function displayContextMapHtml(map) {
  const nodes = map?.nodes ?? [], edges = map?.edges ?? [];
  if (!nodes.length) return `<p class="hint">暂无引用关系。</p>`;
  const depth = new Map(nodes.map((n) => [n.key, 0]));
  const incoming = new Map(nodes.map((n) => [n.key, 0]));
  const outgoing = new Map(nodes.map((n) => [n.key, []]));
  for (const edge of edges) {
    if (!incoming.has(edge.to) || !outgoing.has(edge.from)) continue;
    incoming.set(edge.to, incoming.get(edge.to) + 1);
    outgoing.get(edge.from).push(edge.to);
  }
  const queue = nodes.filter((n) => !incoming.get(n.key)).map((n) => n.key);
  for (const from of queue) for (const to of outgoing.get(from)) {
    depth.set(to, Math.min(5, Math.max(depth.get(to), depth.get(from) + 1)));
    incoming.set(to, incoming.get(to) - 1);
    if (incoming.get(to) === 0) queue.push(to);
  }
  const groups = new Map();
  for (const node of nodes) {
    const col = depth.get(node.key);
    if (!groups.has(col)) groups.set(col, []);
    groups.get(col).push(node);
  }
  const cols = [...groups.entries()].sort(([a], [b]) => a - b).map(([, group]) => group);
  const W = 200, H = 60, GX = 72, GY = 18, PAD = 14;
  const ncol = cols.length || 1, maxRows = Math.max(1, ...cols.map((c) => c.length));
  const width = PAD * 2 + ncol * W + (ncol - 1) * GX;
  const height = PAD * 2 + maxRows * H + (maxRows - 1) * GY;
  const pos = new Map();
  cols.forEach((col, ci) => col.forEach((n, ri) => pos.set(n.key, { x: PAD + ci * (W + GX), y: PAD + ri * (H + GY) })));
  const roleColor = { core: "#a63f2e", selected: "#3f7d5a", optional: "#8c7a63", context: "#796a58" };
  const edgePaths = edges.map((e) => {
    const a = pos.get(e.from), b = pos.get(e.to); if (!a || !b) return "";
    return `<path data-map-from="${esc(e.from)}" data-map-to="${esc(e.to)}" d="M${a.x + W},${a.y + H / 2} C${a.x + W + 40},${a.y + H / 2} ${b.x - 40},${b.y + H / 2} ${b.x},${b.y + H / 2}" fill="none" stroke="#82926b" stroke-width="2" marker-end="url(#dcm-arrow)"/>`;
  }).join("");
  const boxes = nodes.map((n) => {
    const p = pos.get(n.key); if (!p) return "";
    const c = roleColor[n.role] ?? "#796a58";
    return `<g data-map-node="${esc(n.key)}" role="button" tabindex="0" aria-pressed="false" aria-label="${esc(n.label)}"><title>${esc(n.label)}</title><rect x="${p.x}" y="${p.y}" width="${W}" height="${H}" rx="8" fill="#fbf6ec" stroke="${c}" stroke-width="1.4"/><rect x="${p.x}" y="${p.y}" width="4" height="${H}" rx="2" fill="${c}"/><text x="${p.x + 14}" y="${p.y + 25}" font-size="13" fill="#3a3128">${esc(String(n.label ?? n.id ?? "").slice(0, 22))}</text><text x="${p.x + 14}" y="${p.y + 45}" font-size="11" fill="#8c7a63">${esc(fmtKind(n.kind))}${n.role ? " · " + esc(n.role) : ""}</text></g>`;
  }).join("");
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" role="group" aria-label="已保存的引用关系"><defs><marker id="dcm-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="#c9b79b"/></marker></defs>${edgePaths}${boxes}</svg>`;
}
async function renderDisplayContextMap(host, taskId) {
  if (!host) return;
  const card = document.createElement("details");
  card.className = "mini context-lineage";
  const head = `<summary>已保存的引用关系</summary>`;
  card.innerHTML = `${head}<p class="hint">读取中…</p>`;
  host.append(card);
  if (typeof api.contextMap !== "function") { card.innerHTML = `${head}<p class="hint">缺项：展示适配器未提供 contextMap。</p>`; return; }
  try {
    const map = await api.contextMap(taskId);
    if (!card.isConnected) return;
    card.innerHTML = head + '<div class="science-graph">' + displayContextMapHtml(map) + '</div><div data-map-detail aria-live="polite"></div>';
    const selectNode = (target) => {
      const key = target.dataset.mapNode;
      const chosen = map.nodes.find((node) => node.key === key);
      if (!chosen) return;
      const active = new Set([key]);
      for (const field of ["from", "to"]) {
        const visited = new Set([key]), queue = [key];
        for (const current of queue) for (const edge of map.edges) if (edge[field] === current) {
          const next = field === "from" ? edge.to : edge.from;
          if (!visited.has(next)) { visited.add(next); queue.push(next); active.add(next); }
        }
      }
      for (const node of card.querySelectorAll("[data-map-node]")) {
        node.setAttribute("aria-pressed", String(node === target));
        node.classList.toggle("is-dim", !active.has(node.dataset.mapNode));
      }
      for (const edge of card.querySelectorAll("[data-map-from]")) edge.classList.toggle("is-dim", !(active.has(edge.dataset.mapFrom) && active.has(edge.dataset.mapTo)));
      const detail = card.querySelector("[data-map-detail]");
      detail.replaceChildren(document.createTextNode(chosen.label + (chosen.version ? " · " + chosen.version : "")));
      if (chosen.kind === "table") {
        const open = document.createElement("button");
        open.type = "button"; open.textContent = "原始表"; open.onclick = () => openTableMax(chosen.id);
        detail.append(open);
      } else if (chosen.kind === "asset") {
        const asset = state.assets.find((entry) => entry.id === chosen.id);
        if (asset) detail.insertAdjacentHTML("beforeend", originalLink(asset));
      }
    };
    card.addEventListener("click", (event) => { const node = event.target.closest?.("[data-map-node]"); if (node) selectNode(node); });
    card.addEventListener("keydown", (event) => {
      const node = event.target.closest?.("[data-map-node]");
      if (node && ["Enter", " "].includes(event.key)) { event.preventDefault(); selectNode(node); }
    });
  } catch (e) {
    card.innerHTML = `${head}<p class="hint">引用关系暂时无法读取。</p>`;
  }
}
// E4 下一步指导 + E5 样本 ZIP：展示课题右栏新增区（不改既有结构，仅追加）。
// 依据字段以适配器实际输出形状为准（web-overlay/demo/a-snapshot.js 的 suggestions）：
//   { id, title, basis:{ divergence[], dataGaps[], distinguishing[], uncertainty[] }, refs[], status }
function displaySuggestionElements(s) {
  const b = s?.basis ?? {};
  const arrOf = (a) => (Array.isArray(a) ? a.filter(Boolean) : []);
  const elem = (label, a) => arrOf(a).length
    ? `<p class="hint"><b>${label}</b> ${arrOf(a).map(esc).join("；")}</p>`
    : `<p class="hint"><b>${label}</b> 缺项：快照未导出该要素。</p>`;
  const refs = Array.isArray(s?.refs) ? s.refs : [];
  const refHtml = refs.length
    ? `<p class="hint"><b>依据</b> ${refs.map((r) => {
        const kind = r && typeof r === "object" ? (r.kind ?? "card") : "card";
        const id = r && typeof r === "object" ? r.id : r;
        return `<button type="button" class="demo-ref-back" data-kind="${esc(kind)}" data-id="${esc(id)}">${esc(refLabel(state, { kind, id }))}</button>`;
      }).join(" ")}</p><div class="refnet-body"></div>`
    : `<p class="hint">（无回查引用）</p>`;
  return `${elem("证据分歧/缺口", b.divergence)}${elem("要补什么数据", b.dataGaps)}${elem("能区分哪个解释", b.distinguishing)}${elem("仍有什么不确定", b.uncertainty)}${refHtml}`;
}
function extensionDownloadsHtml() {
  const path = "/demo-data/originals/extension/";
  return `<section class="show-card extension-downloads">
    <h3>评委实操 · 海水漂浮延伸实验</h3>
    <p class="hint">先下载三份资料。上传方案后，确认手写观察，再导入 15 行仪器数据。样例读数均为教学模拟。</p>
    <div class="show-actions"><a class="primary" href="/demo-data/locus-demo-public.zip" download>下载样本 ZIP</a>
      <a href="${path}protocol.pdf" download="方案.pdf">方案 PDF</a>
      <a href="${path}handwritten.png" download="手写记录.png">手写记录 PNG</a>
      <a href="${path}measurements.csv" download="数据表.csv">数据表 CSV</a></div>
  </section>`;
}
function displayRightExtraHtml() {
  let h = extensionDownloadsHtml();
  if (Array.isArray(displaySuggestions) && displaySuggestions.length) {
    h += displaySuggestions.map((s) => `<details class="mini"><summary>${esc(s.title ?? s.direction ?? "")}${s.status ? ` <span class="badge warn">${esc(fmtEnum(s.status))}</span>` : ""}</summary><div class="item">${displaySuggestionElements(s)}</div></details>`).join("");
  } else {
    h += `<p class="hint">这个展示课题暂无下一步指导。</p>`;
  }
  const z = displayZip;
  h += `<div class="item"><p class="hint" style="font-weight:600">样本与来源</p>
    <p class="hint">${z?.fileName ? esc(z.fileName) : "样本 ZIP（含来源与许可清单）"}${z?.sizeBytes ? ` · ${(z.sizeBytes / 1024).toFixed(1)} KB` : ""}</p>
    ${z?.sha256 ? `<p class="hint">SHA-256：<code>${esc(z.sha256)}</code></p>` : ""}
    </div>`;
  return h;
}
// 展示态建议的「回查」：点击 demo-ref-back 调适配器 backtrace，结果填入同卡 .refnet-body。
function bindDisplayExtra() {
  document.addEventListener("click", async (ev) => {
    const b = ev.target.closest?.(".demo-ref-back");
    if (!b) return;
    const box = b.closest("details")?.querySelector(".refnet-body");
    if (!box) return;
    box.innerHTML = `<p class="hint">回查中…</p>`;
    try {
      const r = await api.backtrace(b.dataset.kind, b.dataset.id, "both");
      const byKind = {};
      for (const n of r.nodes) (byKind[n.kind] ??= []).push(n.label);
      const rows = Object.entries(byKind).map(([k, arr]) => `<p class="hint"><b>${esc(fmtKind(k))}</b> ${arr.map(esc).join("、")}</p>`).join("");
      box.innerHTML = `<div class="diffbox">${rows || `<p class="hint">无节点。</p>`}${(r.pending ?? []).length ? `<p class="hint">缺项：${r.pending.map(esc).join("；")}</p>` : ""}</div>`;
    } catch (e) {
      box.innerHTML = `<p class="hint">回查失败：${esc(String(e?.message ?? e))}</p>`;
    }
  });
}
const exerciseRequested = new URLSearchParams(location.search).has("exercise") || DISPLAY_CFG?.onlineExercise;
let exerciseStarted = false;
async function init() {
  if (exerciseRequested && !exerciseStarted) {
    try { await startExercise(); exerciseStarted = true; }
    catch (error) { if (!DISPLAY_CFG) { bootFailure(error); return; } }
  }
  if (DISPLAY_CFG && !displayMode && !exerciseStarted) {
    setStatus("读取展示课题…");
    try { await installDisplayMode(); markDisplayUi(); }
    catch (e) { bootFailure(e); return; }
  }
  refreshAiState().catch(() => {
    const text = "暂时无法读取模型状态。";
    window.__LOCUS_MODEL_STATUS__ = text;
    window.LocusSettings?.refresh();
    const panel = $("#ai-state-2");
    if (panel) panel.textContent = text;
  });
  if ((exerciseStarted || DISPLAY_CFG) && !document.getElementById("exercise-reset")) {
    const reset = document.createElement("button");
    reset.type = "button"; reset.id = "exercise-reset"; reset.textContent = "重新体验";
    reset.addEventListener("click", () => { if (allowNavigation()) location.reload(); });
    document.getElementById("curtopic")?.insertAdjacentElement("afterend", reset);
  }
  bootstrap();
}
async function bootstrap() {
  setStatus("读取卷宗…");
  try { await refresh(); clearError("mid"); clearBootState(); setStatus("就绪"); if (location.hash.startsWith("#/")) applyRoute({ initial: true });
    else syncRoute({ replace: true }); }
  catch (e) { bootFailure(e); }
}


async function refresh() {
  state = await api.getState();
  restoreUi();
  if (ui.assetId && !state.assets.some((a) => a.id === ui.assetId)) ui.assetId = null;
  if (ui.tableId && !state.tables.some((t) => t.id === ui.tableId)) ui.tableId = null;
  if (ui.topicId && !state.topics.some((t) => t.id === ui.topicId)) ui.topicId = "";
  // A1：有课题即自动落到第一个（单课题自动选中；多课题默认首项，可页头切换）；无课题由中间区引导创建。
  if (!ui.topicId && state.topics.length >= 1) ui.topicId = state.topics[0].id;
  // 展示模式：固定选中预存课题（忽略 localStorage 覆盖）。
  if (DISPLAY_CFG) {
    ui.topicId = state.topics.some((t) => t.id === DISPLAY_CFG.topicId) ? DISPLAY_CFG.topicId : (state.topics[0]?.id ?? "");
  }
  if (ui.protocolId && !state.protocols.some((p) => p.id === ui.protocolId)) ui.protocolId = null;
  if (ui.executionId && !state.executions.some((e) => e.id === ui.executionId)) ui.executionId = null;
  if (ui.paperId && !state.papers.some((p) => p.id === ui.paperId)) { ui.paperId = null; ui.attId = null; }
  if (ui.attId && !state.attachments.some((a) => a.id === ui.attId)) ui.attId = null;
  if (ui.taskId && !state.analysisTasks.some((t) => t.id === ui.taskId)) ui.taskId = null;
  if (ui.chatId && !state.chats.some((c) => c.id === ui.chatId)) ui.chatId = null;
  if (ui.reportId && !state.reports.some((r) => r.id === ui.reportId)) ui.reportId = null;
  // E3：分项回查/结构化/展开的卡都要指向仍存在的对象，否则刷新后会出现空白详情。
  if (ui.kiView && !(state.knowledge?.items ?? []).some((e) => e.id === ui.kiView.id)) ui.kiView = null;
  if (ui.kzStruct && !state.cards.some((c) => c.id === ui.kzStruct)) ui.kzStruct = null;
  if (ui.cardOpen && !state.cards.some((c) => c.id === ui.cardOpen)) ui.cardOpen = null;
  const f = DETAIL_ID_FIELD[ui.nav];
  if (f && ui[f] && !detailExists(ui.nav, ui[f])) ui[f] = null;
  renderAll();
  clearBootState();
}

let lastLiveAt = 0, lastLiveText = "";
function setStatus(m) {
  const el = $("#status");
  const previous = el.textContent;
  el.textContent = m;
  const kind = /失败|错误|无法|中断/.test(m) ? "error" : /连接中|处理中|运行中|中…/.test(m) ? "busy" : "ok";
  el.dataset.state = kind;
  if (previous !== m && previous && kind !== "busy" && !prefersReducedMotion()) {
    el.getAnimations().forEach((a) => a.cancel());
    el.animate([{ opacity: 0.25, transform: "translateY(2px)" }, { opacity: 1, transform: "translateY(0)" }], { duration: 160, easing: "ease-out" });
  }
  const live = $("#status-live");
  if (!live || m === lastLiveText) return;
  const now = Date.now();
  if (kind === "busy" && now - lastLiveAt < 5000) return;
  live.textContent = m;
  lastLiveText = m;
  lastLiveAt = now;
}

/** 按 BOM 解码文本文件（UTF-8 / UTF-16LE / UTF-16BE），避免 UTF-16 仪器导出被误判。 */
async function readTextFile(file) {
  const buf = await file.arrayBuffer();
  const u8 = new Uint8Array(buf);
  let enc = "utf-8";
  if (u8[0] === 0xff && u8[1] === 0xfe) enc = "utf-16le";
  else if (u8[0] === 0xfe && u8[1] === 0xff) enc = "utf-16be";
  return new TextDecoder(enc).decode(buf).replace(/^\uFEFF/, "");
}
/** 读文件为 base64（不带 dataURL 前缀）——二进制原件上传用。分块避免超长参数。 */
async function readFileBase64(file) {
  const u8 = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
}
/** 二进制文档格式（走原件外置 + 解析路径，而非文本粘贴）。 */
const BINARY_DOC_EXT = new Set([".pdf", ".docx", ".doc", ".xlsx", ".xls"]);
const fileExt = (name) => (String(name ?? "").toLowerCase().match(/\.[^.]+$/) ?? [""])[0];
const isBinaryDoc = (name) => BINARY_DOC_EXT.has(fileExt(name));
/** 解析状态徽标：非 ok 如实标出（needs_ocr/partial/failed 不谎报成功）。 */
function scanControl(asset) {
  if (!asset || !["needs_ocr", "partial"].includes(asset.parseStatus) || asset.mediaType !== "application/pdf") return "";
  return `<div class="scan-controls"><label>待识别页码 <input type="number" min="1" max="2000" value="1" inputmode="numeric"></label>
    <button type="button" data-scan-page="${esc(asset.id)}">识别此页</button><p class="action-feedback" role="status"></p></div>`;
}
function parseStatusText(parse) {
  const S = { ok: "解析完成", partial: "部分解析", needs_ocr: "需 OCR（无可提取文字）", unsupported: "格式不支持", failed: "解析失败" };
  return S[parse?.status] ?? parse?.status ?? "";
}
/** 人话错误：把原始报错翻译成可读文案，原始信息进「详情」。 */
function humanError(e) {
  const raw = String(e?.message ?? e ?? "");
  if (/fetch failed|Failed to fetch|NetworkError|ECONNREFUSED|ETIMEDOUT|ENOTFOUND/i.test(raw)) return { message: "连不上服务或模型，请检查网络与地址。", detail: raw };
  if (/401|403|unauthor|key/i.test(raw)) return { message: "认证失败：请检查 Key。", detail: raw };
  if (/429/.test(raw)) return { message: "请求过多（限流），请稍后重试。", detail: raw };
  if (/timeout|超时/i.test(raw)) return { message: "请求超时，请重试或调大超时。", detail: raw };
  return { message: raw || "操作失败。", detail: raw };
}
function setError(panel, err) { errors[panel] = err; renderErrors(); }
const notify = (panel, message, detail) => {
  setError(panel, { panel, message, detail: detail ?? "", retry: null });
  showActionNotice(message, "error");
};
function clearError(panel) { errors[panel] = null; renderErrors(); }
function clearAllErrors() { errors.left = errors.mid = errors.right = null; renderErrors(); }
let actionNoticeTimer;
function showActionNotice(message, kind = "ok") {
  const notice = $("#action-notice");
  if (!notice) return;
  clearTimeout(actionNoticeTimer);
  notice.hidden = false;
  notice.dataset.kind = kind;
  notice.querySelector("span").textContent = message;
  if (kind === "ok") actionNoticeTimer = setTimeout(() => { notice.hidden = true; }, 4800);
}
$("#action-notice button")?.addEventListener("click", () => { $("#action-notice").hidden = true; });
document.addEventListener("click", (event) => {
  if (event.target.closest?.("[data-open-model-settings]")) window.LocusSettings?.open("models");
});

function inlineError(button, message) {
  const el = button?.nextElementSibling;
  if (!el?.classList.contains("action-feedback") || !el.isConnected) return false;
  el.textContent = message;
  return true;
}
function renderErrors() {
  for (const p of ["left", "mid", "right"]) { const el = $("#err-" + p); if (el) el.innerHTML = panelErrorHtml(errors[p]); }
}

/** 证据可达：科学改动后，就地提示命中的报告块/分析（需复核，不自动改）。失败不阻断保存。 */
async function noteChangeHits(kind, id, fields) {
  if (!fields || !fields.length) return;
  let r;
  try { r = await api.changeHits(kind, id, { fields }); } catch { return; }
  if (r.category !== "needs_review") { setStatus("改动已保存（标题/备注：无需重算）"); return; }
  const blocks = r.byKind?.block ?? [];
  const tasks = r.byKind?.task ?? [];
  const results = r.byKind?.result ?? [];
  if (!blocks.length && !tasks.length && !results.length) { setStatus("改动已保存（暂无引用它的分析/报告块）"); return; }
  const parts = [];
  if (blocks.length) parts.push(`报告块 ${blocks.length}`);
  if (tasks.length) parts.push(`分析任务 ${tasks.length}`);
  if (results.length) parts.push(`结果 ${results.length}`);
  const rep = blocks.length ? state.reports.find((rp) => rp.blocks.some((bl) => bl.id === blocks[0].id)) : null;
  setError("right", { panel: "right", message: `改数值命中：${parts.join("、")}（需复核，不自动改）`, detail: (r.hits ?? []).map((h) => h.reason).join("\n"), retry: rep ? () => { clearAllErrors(); ui.nav = "analysis"; ui.reportId = rep.id; if (rep.taskId) ui.taskId = rep.taskId; renderAll(); } : null });
}

/** 所有写操作：禁用按钮 + 处理中 + 错误内联 + 可重试。 */
async function runBusy(btn, label, fn) {
  if (ui.busy) { showActionNotice("另一项操作进行中，请稍候。", "error"); return false; }
  const notice = $("#action-notice"); if (notice) notice.hidden = true;
  ui.busy = true;
  const panel = PANEL_OF(btn); clearError(panel); inlineError(btn, "");
  const old = btn?.textContent; if (btn) { btn.disabled = true; btn.setAttribute("aria-busy", "true"); btn.textContent = "处理中…"; }
  lastAction = { label, run: () => runBusy(btn, label, fn) };
  setStatus(`${label}…`);
  try {
    await fn();
    if ($("#status").textContent === `${label}…`) setStatus(`${label}完成`);
    if (btn) {
      const message = $("#status").textContent;
      if (!/失败|无法|未配置|待补/.test(message)) showActionNotice(message);
    }
    return true;
  }
  catch (e) {
    const h = humanError(e);
    setStatus(`${label}失败`);
    const rowError = btn?.closest(".steptbl [data-step]")?.querySelector(".rowerr");
    if (rowError) { rowError.hidden = false; rowError.textContent = h.message; }
    else if (!inlineError(btn, h.message)) {
      setError(panel, { panel, message: `${label}失败：${h.message}`, detail: h.detail, retry: lastAction.run });
      showActionNotice(h.message, "error");
    }
    return false;
  }
  finally { ui.busy = false; if (btn) { btn.disabled = false; btn.removeAttribute("aria-busy"); btn.textContent = old; } }
}

/** 后台 AI job：并发上限 1，超出显示「排队中」；只禁用发起按钮，不锁全局编辑。 */
let aiActive = 0;
const AI_MAX = 1;
const aiWaiters = [];
async function runJob(btn, label, fn) {
  const scope = routeScrollKey();
  const inView = () => scope === routeScrollKey();
  const old = btn?.textContent;
  if (aiActive >= AI_MAX) {
    if (btn) { btn.disabled = true; btn.setAttribute("aria-busy", "true"); btn.textContent = "排队中…"; }
    setStatus(`${label}：排队中…`);
    await new Promise((res) => aiWaiters.push(res));
    if (btn) { btn.disabled = false; btn.removeAttribute("aria-busy"); btn.textContent = old; }
  }
  aiActive++;
  const panel = PANEL_OF(btn);
  if (inView()) clearError(panel);
  inlineError(btn, "");
  if (btn) { btn.disabled = true; btn.setAttribute("aria-busy", "true"); btn.textContent = "后台运行中…"; }
  if (inView()) setStatus(`${label}…`);
  try {
    await fn();
    if (inView() && $("#status").textContent === `${label}…`) {
      setStatus(`${label}完成`);
      showActionNotice(`${label}完成`);
    }
  }
  catch (e) {
    if (inView()) {
      const h = humanError(e);
      setStatus(`${label}失败`);
      if (!inlineError(btn, h.message)) {
        setError(panel, { panel, message: `${label}失败：${h.message}`, detail: h.detail, retry: () => runJob(btn, label, fn) });
        showActionNotice(h.message, "error");
      }
    }
  }
  finally {
    if (btn) { btn.disabled = false; btn.removeAttribute("aria-busy"); btn.textContent = old; }
    aiActive--; const next = aiWaiters.shift(); if (next) next();
  }
}

function currentAsset() { return state.assets.find((a) => a.id === ui.assetId) ?? null; }

/** 切换前脏检查；返回 true 表示可离开。 */
function guardLeave() {
  if (!ui.dirty) return true;
  if (confirm("当前有未保存的编辑，确定离开？")) { setDirty(false); return true; }
  return false;
}

/** 切换卷目：统一清掉上一页的临时选择，避免跨页残留。 */
const navScrollPositions = new Map();
const NAVS = ["topic", "literature", "experiments", "papers", "knowledge", "protocol", "record", "sample", "analysis", "database", "chat", "library"];
const EXPERIMENT_PAGES = [["protocol", "方案"], ["record", "记录"], ["sample", "样品管理"]];
const DETAIL_ID_FIELD = { papers: "paperId", protocol: "protocolId", record: "executionId", sample: "sampleId", analysis: "taskId", chat: "chatId", knowledge: "kzReviewId", experiments: "experimentTab" };
function currentDetailId() {
  if (ui.nav === "papers" && ui.paperManageId) return "manage/" + ui.paperManageId;
  return ui[DETAIL_ID_FIELD[ui.nav]] || null;
}
function onManagementList() { return Boolean(MANAGED[ui.nav] && (!currentDetailId() || ui.nav === "papers" && ui.paperManageId)); }
function routeScrollKey() { return JSON.stringify([ui.topicId, ui.nav, currentDetailId()]); }
function navPanes() { return [...$$(".app .pane")]; }
function saveNavScroll() {
  captureKnowledgePosition();
  navScrollPositions.set(routeScrollKey(), navPanes().map((el) => el.scrollTop));
}
function restoreNavScroll() {
  const positions = navScrollPositions.get(routeScrollKey());
  navPanes().forEach((el, i) => { el.scrollTop = positions?.[i] ?? 0; });
  restoreKnowledgePosition({ focus: ui.nav === "knowledge" && !ui.kzReviewId });
}

function detailExists(nav, id) {
  if (nav === "papers" && id.startsWith("manage/")) id = id.slice(7);
  if (nav === "experiments") return EXPERIMENT_PAGES.some(([page]) => page === id);
  if (nav === "knowledge") return knowledgeReviewPaper(state, ui.topicId, id) !== null;
  const pool = { papers: state.papers, protocol: state.protocols, record: state.executions, sample: state.samples, analysis: state.analysisTasks, chat: state.chats }[nav];
  return pool?.some((item) => item.id === id && (!ui.topicId || (nav === "papers"
    ? !item.topicIds.length || item.topicIds.includes(ui.topicId)
    : item.topicId === ui.topicId))) ?? false;
}
function syncRoute({ replace = false, parent = false } = {}) {
  const id = currentDetailId();
  const hash = ui.nav === "topic" && !id ? "" : `#/${ui.nav}${id ? "/" + encodeURIComponent(id) : ""}`;
  const route = { locus: true, nav: ui.nav, id, topicId: ui.topicId, parent };
  if (location.hash === hash && history.state?.locus && !replace) return;
  history[replace ? "replaceState" : "pushState"](route, "", location.pathname + location.search + hash);
}
function allowNavigation() {
  return guardLeave() && (ui.nav !== "knowledge" || kzLeaveGuard());
}
function setView(nav, id) {
  const from = ui.nav;
  ui.nav = nav;
  if (from !== nav && nav === "knowledge") ui.kzPreferPending = true;
  if (from === "knowledge" && nav !== from) ui.kzReviewId = null;
  if (from !== nav) { ui.tableId = null; ui.cell = null; ui.groupSel.clear(); ui.batch = null; ui.ack = false; }
  ui.createOpen = false; ui.toolsOpen = false; ui.paperManageId = null;
  if (from !== nav || (nav === "chat" && id !== ui.chatId)) { ui.chatCite = null; ui.chatScopeOpen = false; }
  if (from !== nav || (nav === "record" && id !== ui.executionId)) ui.recordImage = null;
  ui.highlight = null; ui.stepSel = null; ui.stepEditing = false; ui.viewRev = null; ui.editEventId = null;
  ui.pauseSuggest = null; ui.prepExtra = 0; ui.reportId = null; ui.kiView = null;
  if (nav === "papers") { ui.attId = null; ui.assetId = null; }
  if (nav === "record") ui.assetId = null;
  if (DETAIL_ID_FIELD[nav]) ui[DETAIL_ID_FIELD[nav]] = nav === "experiments" ? id ?? "protocol" : id;
  if (nav === "papers" && id?.startsWith("manage/")) { ui.paperManageId = id.slice(7); ui.paperId = null; }
  if (nav === "knowledge" && id) {
    ui.paperId = knowledgeReviewPaper(state, ui.topicId, id) || ui.paperId;
    ui.kzPanel = "cards"; ui.kzQuote = 0; ui.kzMobilePane = "card";
  }
}

function applyRoute({ initial = false } = {}) {
  if (!initial && !allowNavigation()) { syncRoute({ replace: true }); return; }
  const match = /^#\/([\w-]+)(?:\/(.+))?$/.exec(location.hash);
  const nav = match && NAVS.includes(match[1]) ? match[1] : "topic";
  let id = null;
  try { id = match?.[2] ? decodeURIComponent(match[2]) : null; } catch { /* malformed link */ }
  saveNavScroll();
  const topic = history.state?.topicId;
  if (!DISPLAY_CFG && topic && state.topics.some((t) => t.id === topic)) ui.topicId = topic;
  setView(nav, id && detailExists(nav, id) ? id : null);
  clearAllErrors();
  renderAll();
  restoreNavScroll();
  syncRoute({ replace: true, parent: Boolean(history.state?.parent && id && currentDetailId()) });
}
function backToList() {
  if (!currentDetailId() || !allowNavigation()) return;
  if (history.state?.locus && history.state.parent) { history.back(); return; }
  if (ui.nav === "sample") activateNav("experiments", { id: "sample", guard: false });
  else activateNav(ui.nav, { guard: false });
}
window.addEventListener("popstate", () => applyRoute());

// ── 课题切换唯一入口：记录/恢复视图，按新课题校验失效选择 ────────────────
function switchTopic(nextId) {
  if (nextId === ui.topicId) return;
  if (!allowNavigation()) { renderShell(); return; }
  (ui.topicViews ??= {})[ui.topicId] = { nav: ui.nav, paperId: ui.paperId, protocolId: ui.protocolId, executionId: ui.executionId, taskId: ui.taskId, chatId: ui.chatId };
  clearAllErrors();
  saveNavScroll();
  ui.topicId = nextId;
  ui.kzReviewId = null; ui.paperManageId = null; ui.createOpen = false; ui.toolsOpen = false;
  ui.libraryCategory = ""; ui.libraryQuery = ""; ui.libraryPaper = ""; ui.libraryCompare = []; ui.libraryTreePage = 0;
  ui.chatCite = null; ui.chatScopeOpen = false; ui.recordImage = null;
  const keep = ui.topicViews[nextId] ?? {};
  ui.assetId = null; ui.attId = null; ui.highlight = null; ui.cell = null; ui.groupSel.clear(); ui.batch = null; ui.ack = false;
  ui.paperId = state.papers.some((p) => p.id === keep.paperId && (!nextId || (p.topicIds ?? []).includes(nextId))) ? keep.paperId : null;
  ui.protocolId = state.protocols.some((p) => p.id === keep.protocolId && p.topicId === nextId) ? keep.protocolId : null;
  ui.executionId = state.executions.some((e) => e.id === keep.executionId && e.topicId === nextId) ? keep.executionId : null;
  ui.taskId = state.analysisTasks.some((t) => t.id === keep.taskId && t.topicId === nextId) ? keep.taskId : null;
  ui.chatId = state.chats.some((c) => c.id === keep.chatId && c.topicId === nextId) ? keep.chatId : null;
  ui.reportId = null; ui.stepSel = null; ui.viewRev = null;
  // 不清 kzJob：任务按课题/文献归属在 lib（kzJobMatches）中过滤；离开/返回由 run 记录找回。
  if (ui.anSel) ui.anSel = {};
  renderAll();
  restoreNavScroll();
  syncRoute({ replace: true });
}

function activateNav(kind, { id = null, guard = true } = {}) {
  if (!NAVS.includes(kind)) return;
  if (kind === "experiments" && !id) id = ui.experimentTab ?? "protocol";
  if (id && !detailExists(kind, id)) return;
  if (kind === ui.nav && currentDetailId() === id) return;
  if (guard && !allowNavigation()) return;
  const samePage = kind === ui.nav;
  const withinKnowledge = samePage && kind === "knowledge" && Boolean(id && currentDetailId());
  const parent = Boolean(id && ((samePage && (!currentDetailId() || (withinKnowledge && history.state?.parent))) ||
    ["literature", "experiments"].includes(ui.nav)));
  saveNavScroll();
  clearAllErrors();
  setView(kind, id);
  renderAll();
  restoreNavScroll();
  syncRoute({ parent, replace: withinKnowledge });
}

function renderAll() {
  if (["连接中…", "读取卷宗…"].includes($("#status").textContent)) setStatus("就绪");
  renderShell();
  renderMiddle(); renderRight();
  saveUi();
}

/** 外壳：页头当前课题、侧栏（导航＋本页列表）、中间「＋新建」区、分区报错。 */
function renderShell() {
  $("#curtopic").innerHTML = topbarTopicHtml(state, ui);
  const kz = ui.nav === "knowledge";
  // 不清 kzJob：任务按课题/文献归属在 lib（kzJobMatches）中过滤，离开/返回由 run 记录找回。
  if (kz && !state.papers.some((p) => p.id === ui.paperId && (!ui.topicId || p.topicIds.includes(ui.topicId)))) {
    const papers = state.papers.filter((paper) => !ui.topicId || paper.topicIds.includes(ui.topicId));
    ui.paperId = (papers.find((paper) => readableAttachments(state, paper.id).length) ?? papers[0])?.id ?? null;
  }
  // 文献卷目进入即显示管理列表；只有点条目（或 #/papers/:id 详情路由）才进阅读页。
  if (ui.nav === "chat" && !ui.chatId && !ui.chatList) {
    ui.chatId = state.chats.filter((c) => c.topicId === ui.topicId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.id ?? null;
  }
  const shell = document.querySelector(".app");
  shell.classList.toggle("mode-library", ui.nav === "library");
  shell.classList.toggle("mode-workbench-landing", ["literature", "experiments", "database", "library"].includes(ui.nav));
  renderSectionNavigation();
  shell.classList.toggle("mode-data-workbench", ui.nav === "analysis" && Boolean(ui.taskId));
  shell.classList.toggle("mode-chat", ui.nav === "chat" && Boolean(ui.chatId));
  shell.classList.toggle("mode-knowledge", kz);
  shell.classList.toggle("mode-managed", Boolean(MANAGED[ui.nav]) || ui.nav === "sample");
  shell.classList.toggle("mode-sample-detail", ui.nav === "sample");
  shell.classList.toggle("mode-management-list", onManagementList());
  shell.classList.toggle("mode-paper-admin", Boolean(onManagementList() && ui.nav === "papers" && ui.paperManageId));
  document.querySelector(".app").classList.remove("nav-mini");
  $("#navrail").hidden = true;
  $("#nav").hidden = false;
  $("#nav").innerHTML = navHtml(ui, false);
  $("#nav").classList.remove("collapsed");
  $("#kz-left").hidden = !kz;
  $("#kz-left").replaceChildren();
  $("#sec-materials").hidden = kz || ui.nav === "library";
  $("#materials-title").textContent = ui.nav === "topic" ? "课题目录" : ({ papers: "论文条目", protocol: "方案", record: "执行", analysis: "分析任务", chat: "对话会话" }[ui.nav] ?? "材料");
  $("#material-list").innerHTML = kz || ui.nav === "library" ? "" : sidebarListHtml(state, ui) +
    (ui.nav === "chat" && ui.chatId ? '<button type="button" class="quiet" data-chat-list>会话管理</button>' : "");
  const backBtn = $("#detail-back");
  if (backBtn) backBtn.hidden = ui.nav !== "sample" && (!MANAGED[ui.nav] || ui.nav === "chat" || !currentDetailId());
  if (ui.nav === "record" && ui.executionId && Object.keys(ui.stepDrafts[ui.executionId] ?? {}).length) setDirty(true);
  renderCreateArea();
  renderErrors();
}

/** 中间「＋新建」区：本页的新建/上传表单与工具（不再放侧栏）。 */
function renderCreateArea() {
  const box = $("#create-area"), tools = $("#tools-area");
  box.innerHTML = ""; tools.innerHTML = "";
  box.hidden = true; tools.hidden = true;
  if (ui.nav === "experiments") {
    if (!ui.createOpen || state.display?.readOnly) return;
    box.hidden = false;
    if (ui.experimentTab === "protocol") renderProtocolImport(box);
    else if (ui.experimentTab === "record") renderRecordImport(box);
    else box.innerHTML = sampleCreateHtml();
    box.querySelector("details")?.setAttribute("open", "");
    return;
  }
  if (["topic", "library", "literature", "database", "sample"].includes(ui.nav) || (ui.nav === "knowledge" && !ui.paperId)) return;
  if (MANAGED[ui.nav]) {
    if (!onManagementList() || ui.nav === "chat" || state.display?.readOnly) return;
    if (ui.createOpen) {
      box.hidden = false;
      renderImportBox(box);
      box.querySelector("details")?.setAttribute("open", "");
    }
    if (ui.toolsOpen) { tools.hidden = false; renderLitTools(tools); }
    return;
  }
  if (ui.nav === "knowledge") {
    if (!state.display?.readOnly && ui.createOpen && !ui.kzReviewId) {
      box.hidden = false;
      renderImportBox(box);
    }
    return;
  }
  if (ui.nav === "analysis" && (state.display?.readOnly || (currentTask(state, ui) && !ui.createOpen))) return;
  box.hidden = false; tools.hidden = false;
  renderImportBox(box);
  renderLitTools(tools);
}

function renderImportBox(box) {
  if (ui.nav === "papers") { renderPaperForm(box); return; }
  if (ui.nav === "knowledge") { renderKnowledgeForm(box); return; }
  if (ui.nav === "protocol") { renderProtocolImport(box); return; }
  if (ui.nav === "record") { renderRecordImport(box); return; }
  if (ui.nav === "analysis") { renderAnalysisForm(box); return; }
  box.innerHTML = "";
}
const EMPTY_META = {
  papers: { eyebrow: "文献卷尚空", actions: [] },
  knowledge: { eyebrow: "知识卷尚空", actions: [["先去文献", "goto:papers"]] },
  protocol: { eyebrow: "方案卷尚空", actions: [["从文献重构", "goto:papers"]] },
  record: { eyebrow: "执行卷尚空", actions: [["先定方案", "goto:protocol"], ["开卷执行", "focus-create"]] },
  analysis: { eyebrow: "分析卷尚空", actions: [["查看记录", "goto:record"]] },
  chat: { eyebrow: "对话卷尚空", actions: [["回顾方案", "goto:protocol"]] },
};
function emptyStateHtml(kind, title, desc) {
  const meta = !state.topics.length
    ? { eyebrow: "未开卷", actions: [["先建课题", "goto:topic"]] }
    : (EMPTY_META[kind] ?? { eyebrow: "本草目尚空", actions: [] });
  const acts = (meta.actions ?? []).map(([label, act], i) =>
    `<button class="empty-act ${i === 0 ? "primary" : ""}" type="button" data-act="${esc(act)}">${esc(label)}</button>`).join("");
  return `<div class="empty-state" data-empty="${esc(kind)}">
    <span class="es-seal" aria-hidden="true">${navChar(kind)}</span>
    <div class="es-eyebrow">${esc(meta.eyebrow)}</div>
    <h3>${esc(title)}</h3>
    <p>${esc(!state.topics.length ? "先开卷建立课题，再回到本卷积累内容。" : desc)}</p>
    ${acts ? `<div class="empty-actions">${acts}</div>` : ""}
  </div>`;
}
function midEmpty(kind, title, desc) {
  const c = $("#mid-content");
  c.classList.add("is-empty");
  c.innerHTML = emptyStateHtml(kind, title, desc);
}
function renderMiddle() {
  const note = $("#mid-note"), content = $("#mid-content");
  databaseBrowser?.destroy();
  databaseBrowser = null;
  document.body.dataset.nav = ui.nav;
  content.classList.remove("is-empty", "rich");
  content.classList.toggle("kzw", ui.nav === "knowledge");
  if (ui.nav === "topic") {
    $("#mid-title").textContent = "课题";
    note.hidden = true;
    content.innerHTML = state.topics.length
      ? topicOverviewHtml(state, ui) + '<div class="workbench-topic-actions"><button type="button" class="primary" data-workbench-link="analysis">查看数据</button></div>' +
        topicFlowHtml(state, ui) + subqBlockHtml(state, ui)
      : emptyTopicGuideHtml();
    content.classList.add("rich");
    return;
  }
  if (ui.nav === "literature" || ui.nav === "experiments") {
    $("#mid-title").textContent = ui.nav === "literature" ? "文献" : "实验";
    note.hidden = true;
    content.classList.add("rich");
    if (ui.nav === "literature") { content.innerHTML = literatureDeskHtml(state, ui); return; }
    const assets = {
      protocol: "/assets/paper/workbench/experiment-plan.webp",
      record: "/assets/paper/workbench/experiment-record.webp",
      sample: "/assets/paper/workbench/experiment-sample.webp",
      search: "/assets/paper/workbench/experiment-search.webp",
    };
    const options = { assets, single: true, externalToolbar: true };
    content.innerHTML = experimentOverviewHtml(state, ui, options);
    bindExperimentOverview(content.firstElementChild, {
      state: () => state,
      ui,
      options,
      openExperiment(kind, id) { activateNav(kind, { id }); },
    });
    return;
  }
  if (onManagementList()) {
    $("#mid-title").textContent = MANAGED[ui.nav].title;
    note.hidden = true;
    content.classList.add("rich");
    content.innerHTML = managementHtml(state, ui);
    return;
  }
  if (ui.nav === "papers") {
    const p = currentPaper();
    const att = currentAttachment();
    $("#mid-title").textContent = att ? `文献原文 · ${state.assets.find((a) => a.id === att.assetId)?.name ?? ""}` : "文献原文";
    if (!p) { note.hidden = true; $("#mid-title").textContent = "文献条目"; midEmpty("papers", state.papers.length ? "还没有选择论文条目" : "还没有论文条目", "在左栏创建条目，或在上方导入题录；附件在右栏管理。"); return; }
    if (!att) { note.hidden = true; midEmpty("papers", "这个条目还没有附件", "在右栏导入正文或补充材料；导入后这里显示可定位的原文。"); return; }
    const asset = state.assets.find((a) => a.id === att.assetId);
    note.hidden = false; note.textContent = `角色：${ROLE_LABEL[att.role]}${att.version ? " · 版本 " + att.version : ""} · 原件 ${asset?.bytes ?? 0}B`;
    content.innerHTML = esc(asset?.text ?? "");
    return;
  }
  if (ui.nav === "knowledge") {
    $("#mid-title").textContent = "知识积累";
    note.hidden = true;
    if (!ui.paperId) { midEmpty("knowledge", "当前课题暂无文献", "进入文献管理，关联资料并导入原文。"); return; }
    content.classList.add("rich");
    content.innerHTML = knowledgeWorkspaceHtml(state, ui);
    if (ui.kzReviewId) requestAnimationFrame(() => restoreKnowledgePosition());
    return;
  }
  if (ui.nav === "sample") {
    $("#mid-title").textContent = "样品详情";
    note.hidden = true;
    content.classList.add("rich");
    content.innerHTML = sampleDetailHtml(state.samples.find((entry) => entry.id === ui.sampleId));
    return;
  }
  if (ui.nav === "protocol") {
    $("#mid-title").textContent = "实验方案";
    note.hidden = true;
    if (!currentProtocol()) { midEmpty("protocol", "还没有实验方案", "使用「新建方案」上传原件并生成草稿。"); return; }
    content.innerHTML = protocolMainHtml();
    content.classList.add("rich");
    return;
  }
  if (ui.nav === "record") {
    const a = currentAsset();
    if (a && a.kind === "image") {
      $("#mid-title").textContent = `原始图片 · ${a.name}`;
      note.hidden = false; note.textContent = "原图归档；识别在右栏，须确认。";
      content.innerHTML = `<img class="ocrimg" src="${a.text}" alt="${esc(a.name)}" />`;
      return;
    }
    const e = currentExecution();
    if (!e) { note.hidden = true; $("#mid-title").textContent = "执行记录"; midEmpty("record", "还没有执行记录", "在左侧选择执行，或先创建一次执行；手写图片也可在这里查看。"); return; }
    const snap = executionSnapshot(e);
    if ((e.phase ?? "recording") === "preparing") {
      $("#mid-title").textContent = "准备稿";
      note.hidden = false;
      note.textContent = `准备稿（未确认）：差异与确认在右栏；确认后进入步骤记录。`;
      content.textContent = snap ? fmtSnapshot(snap) : "（方案快照缺失）";
      return;
    }
    $("#mid-title").textContent = "执行记录";
    note.hidden = true;
    const files = state.tables.filter((table) => table.executionId === e.id);
    const tables = '<section class="show-card execution-tables"><h3>数据表</h3>' +
      (files.length ? '<ul>' + files.map((table) => '<li><button type="button" class="tbl-open" data-tid="' + esc(table.id) + '">' +
        esc(table.name) + '</button> <span class="hint">' + table.rows.length + ' 行</span></li>').join("") + '</ul>' : "") +
      (state.display?.readOnly ? "" : '<button type="button" data-execution-table-upload>导入数据表</button>') + '</section>';
    const sources = e.proposedRecordForm && !ui.recordDrafts?.[e.id]?.deferReview ? "" : recordSourcesHtml(state, ui, e);
    content.innerHTML = (sources || recordFormHtml(state, ui, e)) + (!sources && files.length ? tables : "");
    content.classList.add("rich");
    return;
  }
  if (ui.nav === "database") {
    $("#mid-title").textContent = "数据";
    note.hidden = true;
    content.classList.add("rich");
    renderDatabasePage(content, ui.databasePreferredTable);
    ui.databasePreferredTable = undefined;
    return;
  }
  if (ui.nav === "analysis") {
    const t = currentTask(state, ui);
    $("#mid-title").textContent = "数据";
    note.hidden = true;
    const tasks = state.analysisTasks.filter((task) => !ui.topicId || task.topicId === ui.topicId);
    const taskPicker = tasks.length > 1 ? '<label class="workbench-task-picker">分析任务 <select id="workbench-task">' +
      tasks.map((task) => '<option value="' + esc(task.id) + '"' + (task.id === t?.id ? " selected" : "") + '>' +
        esc(task.title) + '</option>').join("") + '</select></label>' : "";
    const toolbar = '<header class="workbench-data-header"><h2>' + esc(t?.title ?? "分析") +
      '</h2></header>' + taskPicker;
    const create = state.display?.readOnly ? "" :
      '<div class="analysis-task-actions"><button type="button" data-toggle-create aria-controls="create-area" aria-expanded="' +
      Boolean(ui.createOpen) + '">＋ 新建分析任务</button></div>';
    content.classList.add("rich");
    if (!t) {
      content.innerHTML = toolbar + '<p class="hint">当前课题暂无分析任务。</p>' + create;
      return;
    }
    const run = visibleKernel(ui, t);
    const linked = t.core.filter((item) => item.kind === "execution").map((item) => {
      const execution = state.executions.find((entry) => entry.id === item.id);
      const fixed = execution?.recordOutputs?.find((entry) => t.core.some((ref) => ref.kind === "table" && ref.id === entry.tableId));
      const protocol = execution && state.protocols.find((entry) => entry.id === execution.protocolId);
      return { execution, fixed, title: protocol?.name };
    });
    const sources = linked.length ? linked.map(({ execution, fixed, title }) => execution
      ? '<p><a href="#/record/' + encodeURIComponent(execution.id) + '">' + esc(title || "执行记录") + '</a> · ' +
        esc(fixed?.description || (execution.origin === "reconstructed" ? "文献重构 · 观察记录" : "已关联执行")) + '</p>' : '').join("") : (t.core ?? []).map((item) => {
      const ref = item.ref ?? item;
      return ref.kind === "table" ? '<button type="button" class="tbl-open" data-tid="' + esc(ref.id) + '">' +
        esc(refLabel(state, ref)) + '</button>' : '<span>' + esc(refLabel(state, ref)) + '</span>';
    }).join("");
    const map = '<details class="mini locus-analysis-context" data-analysis-context="' + esc(t.id) +
      '"' + (ui.openAnalysisMap === t.id || linked.length ? " open" : "") + '><summary>上下文与引用</summary><div data-task-map>' +
      contextMapHtml(state, ui, t) + (displayMode ? "" : '<button type="button" class="quiet" data-reference-map>查看引用关系</button>') + '</div></details>';
    content.innerHTML = toolbar + '<section class="analysis-source-list"><h3>本次记录</h3>' + (sources || '<p class="hint">尚未关联数据。</p>') +
      '</section>' + map + (displayMode ? "" : analysisScriptHtml(ui, t));
    if (t.snapshot || run) renderDisplayContextMap(content.querySelector("[data-task-map]"), t.id);
    return;
  }
  if (ui.nav === "chat") {
    const c = currentChat();
    $("#mid-title").textContent = "上下文对话";
    if (!c) { note.hidden = true; midEmpty("chat", "还没有对话", "在左侧选择会话，或围绕课题新建对话；范围与采纳入右栏。"); return; }
    note.hidden = true;
    content.innerHTML = conversationHtml(state, c, ui, displayMode);
    const log = $("#chat-log");
    if (!displayMode && log && ui.chatStickBottom === c.id) log.scrollTop = log.scrollHeight;
    content.classList.add("rich");
    return;
  }
  if (ui.nav === "library") {
    $("#mid-title").textContent = "知识卡";
    note.hidden = true;
    const rows = libraryRows(state, ui.topicId);
    content.innerHTML = libraryHtml(state, ui, rows);
    content.classList.add("rich");
    return;
  }
  note.hidden = true;
  $("#mid-title").textContent = "原始材料";
  content.textContent = "在左栏选择工作对象。";
}
function renderRight() {
  const shell = document.querySelector(".app");
  shell.classList.toggle("mode-chat-source", ui.nav === "chat" && Boolean(ui.chatCite || ui.chatScopeOpen));
  if (["literature", "experiments", "database", "sample"].includes(ui.nav)) { $("#right-content").replaceChildren(); return; }
  if (ui.nav === "library") {
    $("#right-content").replaceChildren();
    return;
  }
  if (ui.nav === "topic") {
    $("#right-title").textContent = "下一步";
    $("#right-content").innerHTML = displayMode ? displayRightExtraHtml()
      : (state.exercise?.active || state.display?.showcase || state.topics.some((topic) => topic.id === ui.topicId && topic.id === "topic_f6bff443-3f74-4677-810d-0c15c7d06bf0") ? extensionDownloadsHtml() : "") + nextStepHtml(state, ui);
    return;
  }
  if (onManagementList() && !(ui.nav === "papers" && ui.paperManageId)) {
    $("#right-content").replaceChildren();
    return;
  }
  if (ui.nav === "papers") {
    $("#right-title").textContent = ui.paperManageId ? "管理题录与附件" : "文献附件";
    $("#right-content").innerHTML = ui.paperManageId ? paperHtml() : paperReaderHtml();
    return;
  }
  if (ui.nav === "knowledge") {
    $("#right-content").replaceChildren();
    return;
  }
  if (ui.nav === "protocol") {
    $("#right-title").textContent = "方案信息";
    const protocol = currentProtocol(), demo = protocol && showcaseProtocol(protocol);
    const impact = protocol ? impactHtml([protocol.id], { whenEmpty: !demo }) : "";
    $("#right-content").innerHTML = protocolSideHtml() + (impact || (demo
      ? protocolShowcaseImpactHtml(demo, viewSnapshot(protocol).revision === demo.revision.revision) : ""));
    return;
  }
  if (ui.nav === "record") {
    const e = currentExecution();
    $("#right-title").textContent = "本次执行";
    const summary = e && (e.phase ?? "recording") !== "preparing" && currentAsset()?.kind !== "image";
    const ready = summary && e.recordForm && !e.recordForm.reviewPending && !ui.recordDrafts?.[e.id]?.schemaEditing && !(e.proposedRecordForm && !ui.recordDrafts?.[e.id]?.deferReview);
    $("#right-title").textContent = ready ? "核对与确认" : "本次执行";
    $("#right-content").innerHTML = summary
      ? (ready ? recordFormHtml(state, ui, e) + recordOutputsHtml(e) : "") + impactHtml([e.id], { whenEmpty: false }) + recordSummaryHtml(e) +
        stepsLogHtml(e, executionSnapshot(e))
      : recordHtml();
    return;
  }
  if (ui.nav === "analysis") { $("#right-title").textContent = "分析操作"; $("#right-content").innerHTML = analysisRightHtml(state, ui); return; }
  if (ui.nav === "chat") {
    const c = currentChat();
    $("#right-title").textContent = ui.chatCite ? "引用来源" : "本次上下文";
    $("#right-content").innerHTML = c && ui.chatCite ? chatSourceHtml(state, c, ui) : chatRightHtml();
    return;
  }
  $("#right-title").textContent = "结构化结果";
  $("#right-content").innerHTML = `<p class="hint">在左栏选择工作对象。</p>`;
}
/** 候选库状态（与后端 candidateStateOf 同口径）：跳过保未复核；采用独立于核对。 */
const ROLE_LABEL = { fulltext: "正文", supplement: "补充材料", other: "其他" };


// ── 阶段5 第一段：课题首页 / 文献整理 / 领域知识积累 ─────────────

function currentPaper() {
  const id = ui.paperId ?? (ui.nav === "papers" ? ui.paperManageId : null);
  return state.papers.find((p) => p.id === id) ?? null;
}
function paperReaderHtml() {
  const p = currentPaper();
  if (!p) return "";
  const att = currentAttachment();
  return `<section class="item paper-reader-info">
    <strong>${esc(p.title)}</strong>
    <p class="hint">${esc([p.authors.join("、"), p.year, p.license].filter(Boolean).join(" · "))}</p>
    ${state.attachments.filter((a) => a.paperId === p.id).map((a) => {
      const asset = state.assets.find((x) => x.id === a.assetId);
      return `<button type="button" class="material ${a.id === att?.id ? "active" : ""}" data-attid="${esc(a.id)}">
        <span class="m-title">${esc(asset?.name)}</span>
        <span class="m-meta">${esc(ROLE_LABEL[a.role] ?? a.role)}${a.version ? " · " + esc(a.version) : ""}</span>
      </button>`;
    }).join("")}
    <button type="button" class="goto" data-goto="knowledge" data-paper="${esc(p.id)}">打开知识积累 →</button>
  </section>`;
}
function currentAttachment() {
  const p = currentPaper(); if (!p) return null;
  const atts = state.attachments.filter((a) => a.paperId === p.id);
  return atts.find((a) => a.id === ui.attId) ?? atts[0] ?? null;
}


/** 409 不死路：给出已有条目定位按钮（用分区报错承载）。 */
function showLocate(msg, paperId) {
  setError("right", { panel: "right", message: msg, detail: "", retry: paperId ? () => { clearAllErrors(); ui.paperId = paperId; ui.attId = null; renderAll(); } : null });
}

function renderPaperForm(box) {
  box.innerHTML = `
    <details class="mini" ${state.papers.length ? "" : "open"}>
      <summary>新建论文条目（题名必填）</summary>
      <input id="pp-title" placeholder="题名（必填）" />
      <input id="pp-authors" placeholder="作者（and 或分号分隔）" />
      <div class="row"><input id="pp-year" placeholder="年份" /><input id="pp-doi" placeholder="DOI（可空）" /></div>
      <input id="pp-source" placeholder="来源（期刊/预印本/网址）" />
      <input id="pp-license" placeholder="许可（如 CC BY 4.0；未提供留空，不补造）" />
      <button class="primary" id="pp-create">创建条目</button>
      <p class="hint">条目是题录身份，不是文件；附件在右栏导入，收藏不触发 AI 解析。</p>
    </details>`;
  $("#pp-create").addEventListener("click", (ev) => runBusy(ev.target, "创建论文条目", async () => {
    try {
      const r = await api.createPaper({
        title: $("#pp-title").value, authors: $("#pp-authors").value, year: $("#pp-year").value,
        doi: $("#pp-doi").value, source: $("#pp-source").value, license: $("#pp-license").value,
        topicIds: ui.topicId ? [ui.topicId] : [],
      });
      ui.paperManageId = r.paperId; ui.createOpen = false; ui.attId = null; setDirty(false);
      await refresh(); setStatus("论文条目已创建");
    } catch (e) {
      if (e.status === 409 && e.details?.existingPaperId) { showLocate(e.message, e.details.existingPaperId); return; }
      throw e;
    }
  }));
}

/** 右栏：条目元信息（修订留历史）＋附件管理＋课题关联＋去知识提取。 */
function paperHtml() {
  const p = currentPaper();
  if (!p) return `<p class="hint">在左栏选择论文条目；或新建条目/导入题录。</p>`;
  const atts = state.attachments.filter((a) => a.paperId === p.id);
  const nCard = state.cards.filter((c) => c.paperId === p.id).length;
  return `
    <div class="item" data-id="${p.id}">
      <div class="meta">题录 · ${nCard} 张知识卡</div>
      <div class="ppform">
        <label>题名<input data-field="pTitle" value="${esc(p.title)}" /></label>
        <label>作者<input data-field="pAuthors" value="${esc(p.authors.join(" and "))}" /></label>
        <div class="ppgrid2">
          <label>年份<input data-field="pYear" value="${esc(p.year)}" /></label>
          <label>DOI<input data-field="pDoi" value="${esc(p.doi)}" /></label>
        </div>
        <label>来源<input data-field="pSource" value="${esc(p.source)}" /></label>
        <label>许可<input data-field="pLicense" value="${esc(p.license)}" placeholder="未提供留空" /></label>
        <label>备注<input data-field="pNote" value="${esc(p.note)}" /></label>
        <div class="ppsave"><input data-field="pReason" placeholder="修改原因（修订留历史）" />
          <button class="primary" id="paper-save">保存题录</button><button class="history-btn">历史(${p.history.length})</button></div>
      </div>
      <div class="pane-title">课题关联（可多课题引用）</div>
      ${state.topics.length ? state.topics.map((t) => `<label class="cmppick"><input type="checkbox" class="paper-topic" value="${t.id}" ${p.topicIds.includes(t.id) ? "checked" : ""}/> ${esc(t.name)}</label>`).join("") : `<p class="hint">暂无课题；先在「课题展示」创建。</p>`}
      <div class="row"><button class="primary goto" data-goto="knowledge" data-paper="${p.id}">去知识提取</button></div>
    </div>
    <div class="item">
      <div class="meta">附件（${atts.length}）· 导入只归档，不触发解析</div>
      ${atts.map((a) => {
        const asset = state.assets.find((x) => x.id === a.assetId);
        return `<div class="material ${a.id === (currentAttachment()?.id ?? "") ? "active" : ""}" data-attid="${a.id}">
          <div class="m-title">${esc(asset?.name ?? a.assetId)}</div>
          <div class="m-meta">${ROLE_LABEL[a.role]}${a.version ? " · " + esc(a.version) : ""} · ${asset?.bytes ?? 0}B ${originalLink(asset)}</div>${scanControl(asset)}
        </div>`;
      }).join("") || `<p class="hint">暂无附件。</p>`}
      <details class="mini" ${atts.length ? "" : "open"}>
        <summary>导入附件</summary>
        ${filePicker("att-file", "document")}
        <textarea id="att-text" rows="3" placeholder="或粘贴文本…"></textarea>
        <div class="row"><select id="att-role"><option value="fulltext">正文</option><option value="supplement">补充材料</option><option value="other">其他</option></select>
          <input id="att-version" placeholder="版本（可空，如 v2）" /></div>
        <button class="primary" id="att-add">导入附件</button><p class="action-feedback" role="status"></p>
        <p class="hint">同 DOI 的不同附件/版本不互拒；真重复（同内容）会给出已有原件定位。</p>
      </details>
    </div>`;
}

/** 左栏：知识提取发起（目的必填）＋机械草稿调试入口（明确标记）。 */
/** 左栏文献工具：命名映射 + 条件比较（仅文献导航显示）。 */
function renderLitTools(box) {
  if (ui.nav === "record") { renderRecordTools(box); return; }
  if (ui.nav === "papers") {
    box.innerHTML = `
      <details class="mini">
        <summary>题录导入（Zotero 导出）</summary>
        <select id="bib-format"><option value="bibtex">BibTeX（.bib）</option><option value="csl-json">CSL-JSON（Zotero 导出）</option></select>
        <textarea id="bib-text" rows="4" placeholder="粘贴题录内容；同 DOI 已有条目会跳过并给定位"></textarea>
        <button class="primary" id="bib-import">导入题录</button>
        <p class="hint">Zotero 三模式如实区分：题录导入（本功能）/ 附件导入（右栏上传）/ 实时连接（未验证、未实现，不做假入口）。</p>
      </details>`;
    $("#bib-import").addEventListener("click", (ev) => runBusy(ev.target, "导入题录", async () => {
      const r = await api.importBibliography($("#bib-format").value, $("#bib-text").value);
      $("#bib-text").value = "";
      if (r.created?.length) ui.paperId = r.created[0];
      await refresh();
      setStatus(`题录导入：新建 ${r.created?.length ?? 0} 条${r.skipped?.length ? `，跳过同 DOI ${r.skipped.length} 条（已有条目可定位）` : ""}`);
    }));
    return;
  }
  if (ui.nav !== "knowledge") { box.innerHTML = ""; return; }
  const maps = state.mappings.filter((m) => !ui.topicId || !m.topicId || m.topicId === ui.topicId);
  const cmps = state.comparisons.filter((c) => !ui.topicId || c.topicId === ui.topicId);
  const confirmed = state.cards.filter((c) => c.audit === "confirm" && (!ui.topicId || state.assets.find((a) => a.id === c.assetId)?.topicId === ui.topicId || state.papers.find((p) => p.id === c.paperId)?.topicIds.includes(ui.topicId)));
  const DIV = { single: "单源", consistent: "一致", value_diff: "值分歧", conditions_diff: "条件差异" };
  box.innerHTML = `
    <details class="mini" id="map-box">
      <summary>命名映射（${maps.length}）</summary>
      ${maps.map((m) => `<div class="hint">${esc(m.original)} → ${esc(m.mapped)}（依据：${esc(m.basis)}）</div>`).join("") || `<p class="hint">暂无映射。原名保留，映射须有依据。</p>`}
      <div class="row"><input id="map-original" placeholder="原名" /><input id="map-mapped" placeholder="映射名" /></div>
      <div class="row"><input id="map-basis" placeholder="来源依据（必填）" /><button id="map-create">添加映射</button></div>
    </details>
    <details class="mini" id="cmp-box">
      <summary>条件比较（${cmps.length}）</summary>
      ${ui.topicId ? `
        <div class="hint">仅已确认证据卡可入比较；快照固定卡版本，不自动合并/平均。</div>
        ${confirmed.length ? confirmed.map((c) => `<label class="cmppick"><input type="checkbox" class="cmp-card" value="${c.id}" /> ${esc(c.rawText.slice(0, 40))}（第${c.revision}版）</label>`).join("") : `<p class="hint">本课题暂无已确认证据卡。</p>`}
        <div class="row"><input id="cmp-filters" placeholder="筛选（逗号分隔）" /><input id="cmp-conversions" placeholder="换算（逗号分隔）" /></div>
        <div class="row"><input id="cmp-exclusions" placeholder="排除（逗号分隔）" /><button class="primary" id="cmp-create">固定快照比较</button></div>
      ` : `<p class="hint">先选课题。</p>`}
      ${cmps.map((cmp) => `
        <div class="item cmp" data-id="${cmp.id}">
          <div class="meta">快照 ${esc(fmtTime(cmp.snapshot.pinnedAt))}${cmp.reviewFlags.length ? ` · <span class="badge warn">需复核（${cmp.reviewFlags.length} 张卡已修改）</span>` : ""}</div>
          <div class="hint">口径：筛选[${cmp.snapshot.filters.map(esc).join("、") || "—"}] 换算[${cmp.snapshot.conversions.map(esc).join("、") || "—"}] 排除[${cmp.snapshot.exclusions.map(esc).join("、") || "—"}]</div>
          ${cmp.groups.map((g) => `<div class="cmpgroup">
            <strong>${esc(g.name)}</strong> <span class="badge div-${g.divergence}">${DIV[g.divergence]}</span>
            ${g.entries.map((e) => `<div class="hint">${esc(e.value)}${e.unit ? " " + esc(e.unit) : ""} · 条件[${e.conditions.map(esc).join("、") || "—"}] · 卡${esc(e.cardId.slice(5, 13))} rev${e.cardRevision}${e.originalName !== e.mappedName ? `（原名 ${esc(e.originalName)}）` : ""}</div>`).join("")}
            ${g.unresolved.map((u) => `<div class="hint warn">${esc(u)}</div>`).join("")}
          </div>`).join("")}
          <div class="row"><button class="cmp-again" data-id="${cmp.id}">按当前版本重新比较（新快照）</button></div>
        </div>`).join("")}
    </details>`;
}

let foldEmpty = true;
/** 表格渲染（中间/最大化共用）：全空行只在展示层折叠，零值与标记行不折叠，原件字节不改。 */
function tableGridHtml(t, big) {
  const markers = new Set(t.markerRows ?? []);
  const isEmptyRow = (r) => (r ?? []).every((c) => String(c ?? "").trim() === "");
  const folded = [];
  const rows = t.rows.map((r, ri) => {
    const isMarker = markers.has(ri);
    if (isEmptyRow(r) && foldEmpty) { folded.push(ri + 1); return ""; }
    return `<tr data-table-row="${ri}"${isMarker ? ` class="marker" title="标记行：疑似标题/备注/占位或分块标记，保留原样待人工核对（不删行）"` : ""}>${t.columns.map((_, ci) => `<td${displayMode ? "" : ` class="cell" data-row="${ri}" data-col="${ci}"`}>${esc(r[ci] ?? "")}</td>`).join("")}</tr>`;
  }).join("");
  const note = folded.length
    ? `<p class="hint">已折叠 ${folded.length} 个全空行（仅展示层；原件字节未改，零值与标记行不折叠）：第 ${folded.slice(0, 12).join("、")}${folded.length > 12 ? "…" : ""} 行</p>`
    : "";
  return { html: `<div class="tablewrap${big ? " big" : ""}"><table class="grid"><thead><tr>${t.columns.map((n) => `<th${COLUMN_NAMES_ZH[n] ? ' title="' + esc(n) + '"' : ""}>${esc(COLUMN_NAMES_ZH[n] ?? n)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>${note}`, folded: folded.length };
}
let tableMaxOpener = null;
function closeTableMax() {
  document.querySelector("#table-max")?.remove();
  ui.cell = null;
  tableMaxOpener?.focus({ preventScroll: true });
  tableMaxOpener = null;
}
function openTableMax(tid, rowIndex) {
  const t = state.tables.find((x) => x.id === tid); if (!t) return;
  const old = document.querySelector("#table-max");
  if (old) old.remove();
  else tableMaxOpener = document.activeElement;
  const asset = state.assets.find((a) => a.id === t.assetId);
  const markers = new Set(t.markerRows ?? []);
  const cell = !displayMode && ui.cell?.tableId === t.id ? ui.cell : null;
  const wrap = document.createElement("div");
  wrap.id = "table-max"; wrap.className = "item"; wrap.dataset.id = t.id;
  wrap.setAttribute("role", "dialog");
  wrap.setAttribute("aria-modal", "true");
  wrap.setAttribute("aria-labelledby", "tblmax-title");
  wrap.innerHTML = `
    <div class="tblmax-head"><strong id="tblmax-title">${esc(t.name)}</strong>${t.origin === "reconstructed" ? ` <span class="badge warn">文献重构</span>` : ""} <span class="hint">${t.rows.length} 行（含 ${markers.size} 个标记行：疑似标题/备注/占位，保留待核对）× ${t.columns.length} 列 · 原件 ${asset?.bytes ?? 0}B${t.origin === "reconstructed" ? " · 历史文献重构数据，非本地实测" : ""}</span>
      <button id="tblmax-fold">${foldEmpty ? "展开全空行" : "折叠全空行"}</button>
      ${asset?.originalId ? originalLink(asset) : '<button id="tblmax-csv">查看原始文本</button>'}
      <button id="tblmax-close">关闭</button></div>
    <div class="tblmax-body">
      ${tableGridHtml(t, true).html}
      <div id="tblmax-raw" hidden><pre>${esc(asset?.text ?? "")}</pre></div>
      ${!displayMode ? `${cell ? `<div class="row celledit"><label>单元格 行${cell.row}·列${cell.col}</label>
        <input data-field="cellValue" value="${esc(t.rows[cell.row]?.[cell.col] ?? "")}" />
        <input data-field="cellReason" placeholder="更正原因（必填）" />
        <button class="save-cell">保存单元格</button><button class="cancel-cell">取消</button></div>` : `<p class="hint">点单元格可更正；改值需原因。</p>`}
      <details class="mini"><summary>列设置（单位 / 核对）</summary>
        <div class="tablewrap"><table class="grid"><thead><tr>${t.columns.map((name, i) => `<th><div title="${esc(name)}">${esc(COLUMN_NAMES_ZH[name] ?? name)}</div>
          <input data-col="${i}" data-k="unit" value="${esc(t.columnMeta[i].unit)}" placeholder="单位" />
          <select data-col="${i}" data-k="decision">${[["unreviewed", "待审"], ["confirm", "已确认"], ["need_info", "待补"]].map(([v, l]) => `<option value="${v}" ${v === t.columnMeta[i].decision ? "selected" : ""}>${l}</option>`).join("")}</select></th>`).join("")}</tr></thead></table></div>
      </details>
      <div class="row"><label>备注</label><input data-field="note" value="${esc(t.note)}" />
        <label>原因</label><input data-field="reason" placeholder="改单元格数值时必填" />
        <button class="save-cols">保存列设置</button><button class="history-btn">历史(${t.history.length})</button></div>` : ""}
    </div>`;
  document.body.appendChild(wrap);
  const close = wrap.querySelector("#tblmax-close");
  close.addEventListener("click", closeTableMax);
  if (Number.isInteger(rowIndex)) {
    const row = wrap.querySelector('[data-table-row="' + rowIndex + '"]');
    row?.classList.add("kernel-source-row");
    row?.scrollIntoView({ block: "center" });
  }
  if (!cell) close.focus({ preventScroll: true });
  else wrap.querySelector("[data-field=cellValue]")?.focus({ preventScroll: true });
  wrap.querySelector("#tblmax-fold").onclick = () => { foldEmpty = !foldEmpty; saveUi(); openTableMax(tid); };
  wrap.querySelector("#tblmax-csv")?.addEventListener("click", () => { const r = wrap.querySelector("#tblmax-raw"); r.hidden = !r.hidden; });
  wrap.querySelector(".tblmax-body").addEventListener("click", (ev) => {
    const td = ev.target.closest("td.cell"); if (!td) return;
    ev.stopPropagation();
    ui.cell = { tableId: tid, row: Number(td.dataset.row), col: Number(td.dataset.col) };
    openTableMax(tid);
  });
}

// ── 4C：方案 / 实验图 / 模板 / 执行 / 样品 / 测量 / 影响 / OCR ──

function currentProtocol() { return state.protocols.find((p) => p.id === ui.protocolId) ?? null; }
function currentExecution() { return state.executions.find((e) => e.id === ui.executionId) ?? null; }
function showcaseProtocol(p) {
  const info = state.display?.showcase?.protocol;
  return info?.id === p.id ? info : null;
}
function viewSnapshot(p) {
  const demo = showcaseProtocol(p);
  if (demo?.revision && ui.viewRev === demo.revision.revision) return demo.revision;
  return p.revisions.find((r) => r.revision === (ui.viewRev ?? p.revision)) ?? p.revisions.at(-1);
}
/** 方案本体在、但所固定的那一版不存在 → 缺失版本（与后端缺口节点一致，不画看似正常的历史版本）。 */
function verMissing(p, rev) { return !!p && !p.revisions.some((r) => r.revision === rev); }

function fmtSnapshot(s) {
  const lines = [`目的：${s.purpose || "（未写）"}`, `输入：${s.inputs.join("、") || "（未写）"}`, "步骤："];
  const L = computeLanes(s.steps);
  const mainById = new Map(L.main.map((m) => [m.step.id, m]));
  for (const st of s.steps) {
    const dsrc = durationSourceOf(st);
    const dur = dsrc === "unknown" ? "时长未知" : `${st.durationMin}min${dsrc === "estimated" ? "（估计）" : dsrc === "computed" ? "（由量·速率计算）" : ""}`;
    const branch = st.branch ? `［支路:${st.branch}］` : "";
    if (!st.branch) {
      const m = mainById.get(st.id);
      lines.push(`  ${timeLabel(m.offset, m.approx)}  ${st.op}  ${dur}${st.observeEnd ? `  终点:${st.observeEnd}` : ""}`);
    } else {
      const anchors = st.branchFrom || st.mergeInto ? `［分叉自:${st.branchFrom ?? "未指定"} / 汇合入:${st.mergeInto ?? "未指定"}］` : "";
      lines.push(`  ${st.op}  ${dur}${branch}${anchors}${st.observeEnd ? `  终点:${st.observeEnd}` : ""}`);
    }
    for (const [k, v] of Object.entries(st.params)) lines.push(`      ${k}=${v}`);
    if (st.note) lines.push(`      注：${st.note}`);
  }
  if (L.unknownCount) lines.push(`（主线有 ${L.unknownCount} 步时长未知：其后偏移为下界 t≥，未按零累计；已知总时长 ${L.totalKnown}min）`);
  lines.push(`条件：${s.conditions.join("、") || "（未写）"}`, `判据：${s.criteria || "（未写）"}`);
  if (s.unknowns.length) lines.push(`未知项：${s.unknowns.join("、")}`);
  if (s.sourceFragments.length) lines.push("方法来源片段：", ...s.sourceFragments.map((f) => `  「${f}」`));
  lines.push(`（${fmtVersion(s.revision)} · ${fmtTime(s.at)} · 原因：${s.reason}）`);
  return lines.join("\n");
}

/** 步骤行格式：操作 | 时长分钟(可空) | 支路名(可空) | est(可空) */
function parseStepsText(text) {
  return String(text ?? "").split(/\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const [op, dur, branch, est] = l.split("|").map((x) => (x ?? "").trim());
    return { op, durationMin: dur === "" ? null : Number(dur), branch: branch || null, estimated: est === "est" || est === "估计" };
  });
}

async function pollJob(jobId, label, showStatus = () => true) {
  for (let i = 0; i < 1200; i++) {
    const job = await api.getJob(jobId);
    if (showStatus()) setStatus(`${label}：${job.message}`);
    if (job.status === "done") return job.result ?? {};
    if (job.status === "error") throw new Error(job.error || `${label}失败`);
    await new Promise((res) => setTimeout(res, 700));
  }
  throw new Error(`${label}等待超时`);
}

/** 后台任务完成后的刷新：若有未保存编辑，不静默丢弃，改为提示后再由用户决定。 */
async function refreshAfterJob() {
  if (ui.dirty) {
    notify("mid", "后台任务已完成，但当前有未保存编辑（未刷新，以免丢弃）。保存或放弃后再刷新查看结果。");
    return;
  }
  await refresh();
}

function renderProtocolImport(box) {
  const assets = state.assets.filter((a) => a.kind === "protocol" && (!ui.topicId || a.topicId === ui.topicId || !a.topicId));
  const status = (asset) => asset.parseStatus === "partial" ? "只读到部分文字" :
    asset.parseStatus === "needs_ocr" ? "需要 OCR" : asset.text?.trim() ? "文字已提取" : parseStatusText({ status: asset.parseStatus });
  const feedback = (selector, message, action = "") => {
    const el = selector.split(", ").map((query) => box.querySelector(query)).find(Boolean);
    if (!el) return;
    el.textContent = message;
    if (action) el.insertAdjacentHTML("beforeend", action);
  };
  const settingsLink = ' <button type="button" class="quiet" data-open-model-settings>配置模型</button>';
  const draftLink = (id) => ' <button type="button" class="quiet" data-open-protocol-draft="' + esc(id) + '">打开草稿</button>';
  box.innerHTML = `
    <section class="show-card experiment-upload">
      <h3>上传实验方案</h3>
      ${filePicker("proto-up-file", "document")}
      <button class="primary" id="proto-upload">上传并解析</button><p class="action-feedback" id="protocol-upload-feedback" role="status"></p>
      ${assets.length ? `<h4>已上传原件</h4><ul class="protocol-sources">${assets.map((a) => {
        const draft = [...state.protocols].reverse().find((p) => p.sourceAssetId === a.id);
        return `<li class="protoasset" data-aid="${esc(a.id)}"><div class="row"><span>${esc(a.name)}</span><small>${draft ? "已有方案" : esc(status(a))}</small>
          ${draft ? draftLink(draft.id) : a.text?.trim() ? '<button type="button" class="quiet protoasset-parse">生成草稿</button>' : ""}<span class="action-feedback" role="status"></span>
          ${originalLink(a)}</div>${!draft ? scanControl(a) : ""}</li>`;
      }).join("")}</ul>` : ""}
    </section>`;
  const route = routeScrollKey();
  const topicId = ui.topicId;
  async function createDraft(assetId, selector) {
    try {
      const job = await api.parseProtocol(assetId, topicId);
      const result = await pollJob(job.jobId, "方案解析");
      if (route !== routeScrollKey()) return;
      await refresh();
      feedback(selector, "方案草稿已生成。", draftLink(result.protocolId));
      setStatus("方案草稿已生成");
    } catch (error) {
      if (route !== routeScrollKey()) return;
      await refresh();
      const blocked = /AI 未配置/.test(error.message);
      feedback(selector, blocked ? "原件已归档，配置模型后可生成草稿。" : "原件已归档。生成草稿失败：" + humanError(error).message,
        blocked ? settingsLink : "");
      setStatus(blocked ? "等待配置模型" : "生成草稿失败");
    }
  }
  $("#proto-upload").addEventListener("click", (event) => runJob(event.currentTarget, "上传并解析方案", async () => {
    if (!topicId) throw new Error("请先选择课题。");
    const input = $("#proto-up-file");
    const file = input.files?.[0];
    if (!file) { input.focus(); throw new Error("请选择方案文件。"); }
    let assetId;
    let parsed;
    try {
      const uploaded = isBinaryDoc(file.name)
        ? await api.importFile(file.name, await readBase64(file), topicId, { kind: "protocol" })
        : await api.uploadProtocolSource(file.name, await readTextFile(file), topicId);
      assetId = uploaded.assetId;
      parsed = uploaded.parse;
    } catch (error) {
      if (error.status !== 409 || !error.details?.existingAssetId) throw error;
      assetId = error.details.existingAssetId;
    }
    if (route !== routeScrollKey()) return;
    clearFile(input);
    if (parsed && parsed.status !== "ok") {
      await refresh();
      const source = state.assets.find((item) => item.id === assetId);
      feedback("#protocol-upload-feedback", "原件已归档。" + status(source ?? {}) + "。可在下方原件行继续。");
      setStatus("原件已归档");
      return;
    }
    await createDraft(assetId, "#protocol-upload-feedback");
  }));
  $$(".protoasset-parse").forEach((button) => button.addEventListener("click", () => runJob(button, "方案解析", () => {
    const row = button.closest(".protoasset");
    return createDraft(row.dataset.aid, `.protoasset[data-aid="${CSS.escape(row.dataset.aid)}"] .action-feedback, #protocol-upload-feedback`);
  })));
}

function renderRecordImport(box) {
  const ps = state.protocols.filter((p) => !ui.topicId || p.topicId === ui.topicId);
  const tmpls = state.templates.filter((t) => t.humanConfirmed);
  box.innerHTML = `
    <details class="mini" ${state.executions.length ? "" : "open"}>
      <summary>创建执行（进准备稿）</summary>
      ${ps.length ? `<select id="exec-proto">${ps.map((p) => `<option value="${p.id}">${esc(p.name)}（${fmtVersion(p.revision)}）</option>`).join("")}</select>
      <select id="exec-tmpl"><option value="">不用模板</option>${tmpls.map((t) => `<option value="${t.id}">模板 ${fmtVersion(t.protocolRevision)} · ${t.fields.length} 字段</option>`).join("")}</select>
      <button class="primary" id="exec-start">创建执行</button>
      <p class="hint">创建后进入准备稿：可登记本次差异，确认快照后才开始补记录；实际开始另行记录。之后方案修订不影响本执行。</p>` : `<p class="hint">先在「方案与图」创建方案。</p>`}
    </details>
    <details class="mini">
      <summary>导入数据表</summary>
      ${filePicker("data-file", "table")}
      <label id="data-sheet-row" hidden>工作表 <select id="data-sheet"></select></label>
      <label for="data-execution">关联执行</label><select id="data-execution"><option value="">仅归档到课题</option>
      ${state.executions.filter((e) => e.topicId === ui.topicId && (e.phase ?? "recording") !== "preparing").map((e) =>
        `<option value="${esc(e.id)}" ${e.id === ui.executionId ? "selected" : ""}>${esc(state.protocols.find((p) => p.id === e.protocolId)?.name ?? "实验执行")} · ${esc(fmtTime(e.createdAt))}</option>`).join("")}</select>
      <button class="primary" id="data-upload">导入数据表</button><p class="action-feedback" role="status"></p>
      <p class="hint">选好工作表后可预览数据或下载原件。</p>
    </details>`;
  const upBtn = $("#data-upload");
  $("#data-file")?.addEventListener("change", async (event) => {
    const input = event.currentTarget;
    const file = input.files[0];
    const sheetRow = $("#data-sheet-row");
    const sheet = $("#data-sheet");
    const feedback = upBtn.parentElement.querySelector(".action-feedback");
    sheetRow.hidden = true; sheet.replaceChildren(); upBtn.disabled = false; feedback.textContent = "";
    if (!file || !/\.xlsx$/i.test(file.name)) return;
    upBtn.disabled = true; feedback.textContent = "读取工作表…";
    try {
      const list = await api.importFile(file.name, await readBase64(file), ui.topicId, { kind: "measurement", preview: true });
      if (input.files[0] !== file) return;
      for (const item of list.sheets ?? []) if (item.state === "visible") sheet.add(new Option(item.name, item.name));
      if (list.defaultSheet) sheet.value = list.defaultSheet;
      sheetRow.hidden = !sheet.options.length;
      feedback.textContent = "";
    } catch (error) {
      if (input.files[0] === file) feedback.textContent = humanError(error).message;
    } finally { if (input.files[0] === file) upBtn.disabled = false; }
  });
  if (upBtn) upBtn.addEventListener("click", (ev) => runBusy(ev.target, "上传数据表", async () => {
    const file = $("#data-file").files?.[0];
    if (!file) throw new Error("请先选择文件（XLSX/CSV/TSV）。");
    const executionId = $("#data-execution").value || undefined;
    const r = await api.importFile(file.name, await readFileBase64(file), ui.topicId || undefined, { kind: "measurement", sheet: $("#data-sheet").value, executionId });
    clearFile($("#data-file"));
    await refresh();
    const warns = [...(r.parse?.warnings ?? []), ...(r.parse?.unknowns ?? [])].map((w) => w.message).join("；");
    const imported = state.tables.find((t) => t.assetId === r.assetId);
    if (imported) openTableMax(imported.id);
    const message = `${r.created.tables && executionId ? "数据表已归入本次执行" : r.created.tables ? "数据表已归档" : "原件已归档"} · ${parseStatusText(r.parse)}${warns ? " · " + warns : ""}`;
    setStatus(message);
    const feedback = $("#data-upload")?.parentElement.querySelector(".action-feedback");
    if (feedback) feedback.textContent = message;
  }));
  const btn = $("#exec-start");
  if (btn) btn.addEventListener("click", (ev) => runBusy(ev.target, "创建执行", async () => {
    if (!ui.topicId) throw new Error("请先选择/创建课题");
    const r = await api.startExecution({ topicId: ui.topicId, protocolId: $("#exec-proto").value, templateId: $("#exec-tmpl").value || undefined });
    setDirty(false);
    ui.createOpen = false;
    await refresh();
    activateNav("record", { id: r.executionId, guard: false });
    setStatus("执行已创建：进入准备稿（尚未开始实验）");
  }));

}

/** 实验图：横向时间泳道——主线一条泳道，支路在分叉/汇合锚点间平行展开；
 * 未知时长不按零累计（其后 t≥ 下界）；无锚点明示不猜；点击节点 → 下方固定编辑器。 */
function diagramHtml(p, snap) {
  const L = computeLanes(snap.steps);
  const node = (s, offset, approx) => {
    const src = durationSourceOf(s);
    const publicStep = Boolean(showcaseProtocol(p));
    const duration = esc(formatDiagramDuration(s.durationMin));
    const bar = src === "unknown"
      ? `<span class="dbar unknown" title="时长未知（不按 0）">${publicStep ? "时长未载明" : "时长未知"}</span>`
      : `<span class="dbar ${src === "estimated" ? "est" : src === "computed" ? "computed" : "fixed"}" title="${src === "computed" ? "由量·速率计算" : src === "estimated" ? "估计" : "方案规定"}">${duration}${src === "estimated" ? "·估" : src === "computed" ? "·算" : ""}</span>`;
    const op = !publicStep && s.op.length > 16 ? s.op.slice(0, 16) + "…" : s.op;
    return `<button type="button" class="dnode ${ui.stepSel === s.id ? "sel" : ""}" data-step="${s.id}" title="${esc(s.op)}" aria-pressed="${ui.stepSel === s.id}">
      <div class="dop">${esc(op)}</div>
      <div class="dmeta">${offset !== null && !publicStep ? `<span class="dtime">${esc(timeLabel(offset, approx))}</span>` : ""}${bar}${s.slackMin ? `<span class="hint">余量 ${esc(formatDiagramDuration(s.slackMin))}</span>` : ""}${s.observeEnd ? `<span class="hint">终点:${esc(s.observeEnd)}</span>` : ""}</div>
    </button>`;
  };
  // B3：时间等比——列宽按主线各步分钟数；未知/0 用最短基准（≥1）
  const weightOf = (m) => showcaseProtocol(p) ? 1 : Math.max(1, m.step.durationMin ?? 1);
  const colTemplate = L.main.map((m) => `minmax(112px,${weightOf(m)}fr)`).join(" ");
  let html = `<div class="diagram" role="region" aria-label="实验时间泳道，可横向滚动" tabindex="0" style="grid-template-columns:${colTemplate}">`;
  L.main.forEach((m, i) => {
    html += `<div class="dcell" style="grid-column:${i + 1};grid-row:1">${node(m.step, m.offset, m.approx)}${i < L.main.length - 1 ? `<span class="darrow-h">→</span>` : ""}</div>`;
  });
  L.lanes.forEach((lane, li) => {
    const forkOp = lane.forkIdx !== null ? L.main[lane.forkIdx].step.op : null;
    const mergeOp = lane.mergeIdx !== null ? L.main[lane.mergeIdx].step.op : null;
    const anchorText = lane.anchored
      ? `分叉自「${esc(forkOp)}」之后 · 汇合入「${esc(mergeOp)}」之前`
      : `<span class="badge warn">锚点未指定（横跨全程，不猜）</span>`;
    html += `<div class="dlane ${lane.anchored ? "" : "unanchored"}" style="grid-column:${lane.start + 1}/${lane.end + 2};grid-row:${li + 2}">
      <div class="dlane-title">支路 · ${esc(lane.name)} · ${anchorText}</div>
      <div class="dlane-nodes">${lane.steps.map((s) => node(s, null, false)).join(`<span class="darrow-h">→</span>`)}</div>
    </div>`;
  });
  const estCount = snap.steps.filter((s) => durationSourceOf(s) === "estimated").length;
  const compCount = snap.steps.filter((s) => durationSourceOf(s) === "computed").length;
  const unkCount = snap.steps.filter((s) => durationSourceOf(s) === "unknown").length;
  if (showcaseProtocol(p)) return html + '</div><details class="mini"><summary>图例</summary><p class="hint">节点按步骤先后排列。原文未载明的时长以未知显示。</p></details>';
  html += `</div><p class="hint">横轴：时间（等比，按各步分钟数；未知/未计时按最短基准）；纵轴：线程／泳道。虚线＝估计或时长未知${unkCount ? `（未知 ${unkCount} 步不按 0，其后为下界）` : ""}${estCount ? `（估计 ${estCount} 步）` : ""}；·算＝由量·速率计算${compCount ? `（${compCount} 步）` : ""}；已知主线 ${esc(formatDiagramDuration(L.totalKnown, Boolean(unkCount)))}。</p>`;
  return html;
}

/** 触发浏览器下载（Blob/字符串）。 */
function downloadBlob(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(a.href);
}

/** 取当前应用样式表文本，用于自包含导出（离线保真；失败则退化为仅结构）。 */
async function appCss() { try { return await (await fetch("/styles.css")).text(); } catch { return ""; } }

/** archify E：导出实验图为自包含 HTML（内联 CSS + 图结构，离线可看）。 */
async function exportDiagramHtml(p, snap) {
  const el = document.querySelector(".diagram");
  if (!el) { setStatus("未找到实验图"); return; }
  const css = await appCss();
  const doc = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" /><title>${esc(p.name)} · 实验图</title><style>${css}</style></head>
<body style="padding:16px;background:#f7f7f5">
<h1 style="font:600 18px/1.4 system-ui,'Microsoft YaHei',sans-serif">${esc(p.name)} · 实验图（${fmtVersion(snap.revision)}）</h1>
<p style="color:#525862;font-size:13px">离线快照 · 由 LOCUS 导出 · ${fmtTime(snap.at)}</p>
${el.outerHTML}
</body></html>`;
  downloadBlob(`${p.name}_实验图_${fmtVersion(snap.revision)}.html`, doc, "text/html;charset=utf-8");
  setStatus("实验图已导出为 HTML（离线可看）");
}

/** archify E：导出实验图为 PNG（SVG foreignObject → canvas 栅格化，2× 缩放；无第三方库）。 */
async function exportDiagramPng(p, snap) {
  const el = document.querySelector(".diagram");
  if (!el) { setStatus("未找到实验图"); return; }
  const rect = el.getBoundingClientRect();
  const w = Math.max(1, Math.ceil(rect.width), el.scrollWidth), h = Math.max(1, Math.ceil(rect.height), el.scrollHeight);
  const css = await appCss();
  const exported = el.cloneNode(true);
  exported.style.width = `${w}px`;
  exported.style.maxWidth = "none";
  exported.style.overflow = "visible";
  const inner = new XMLSerializer().serializeToString(exported);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject x="0" y="0" width="${w}" height="${h}"><div xmlns="http://www.w3.org/1999/xhtml" style="background:#f7f7f5"><style>${css}</style>${inner}</div></foreignObject></svg>`;
  const img = new Image();
  img.onload = () => {
    try {
      const scale = 2;
      const c = document.createElement("canvas"); c.width = w * scale; c.height = h * scale;
      const ctx = c.getContext("2d"); ctx.scale(scale, scale); ctx.fillStyle = "#f7f7f5"; ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0);
      c.toBlob((b) => { if (b) { downloadBlob(`${p.name}_实验图_${fmtVersion(snap.revision)}.png`, b, "image/png"); setStatus("实验图已导出为 PNG"); } else setStatus("PNG 生成失败，可改用「导出图 HTML」"); }, "image/png");
    } catch { setStatus("PNG 生成失败（浏览器限制），可改用「导出图 HTML」"); }
  };
  img.onerror = () => setStatus("PNG 导出失败（浏览器不支持），可改用「导出图 HTML」");
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

function stepEditorHtml(p, snap) {
  const s = ui.stepSel === "new" ? { id: "", op: "", params: {}, note: "", durationMin: null, estimated: false, durationSource: "unknown", amount: null, ratePerMin: null, slackMin: null, branch: null, observeEnd: "" } : snap.steps.find((x) => x.id === ui.stepSel);
  if (!s) return `<div class="stepeditor"><p class="hint">点击图中节点编辑步骤；保存将追加方案新快照（旧版本不动）。</p>
    <div class="row"><input id="newstep-op" placeholder="新步骤操作名" /><button id="step-add">添加步骤</button></div></div>`;
  const paramsText = Object.entries(s.params).map(([k, v]) => `${k}=${v}`).join("\n");
  const mainOpts = (cur) => snap.steps.filter((x) => !x.branch).map((x) => `<option value="${x.id}" ${x.id === cur ? "selected" : ""}>${esc(x.op)}</option>`).join("");
  const src = durationSourceOf(s);
  const srcOpt = (v, l) => `<option value="${v}" ${src === v ? "selected" : ""}>${l}</option>`;
  return `<div class="stepeditor">
    <div class="meta">${ui.stepSel === "new" ? "新步骤" : `编辑步骤 · ${esc(s.op)}`}（保存 → 方案第${p.revision + 1}版）</div>
    <div class="row"><label>操作</label><input id="se-op" value="${esc(s.op)}" /></div>
    <div class="row"><label>时长来源</label>
      <select id="se-dursrc">${srcOpt("fixed", "规定")}${srcOpt("computed", "由量·速率计算")}${srcOpt("estimated", "估计")}${srcOpt("unknown", "未知")}</select>
      <span class="dur-fixed" ${src === "computed" || src === "unknown" ? "hidden" : ""}><label>时长(分)</label><input id="se-dur" type="number" min="0" value="${s.durationMin ?? ""}" placeholder="空=未知" /></span>
      <span class="dur-comp" ${src === "computed" ? "" : "hidden"}><label>用量</label><input id="se-amount" type="number" min="0" value="${s.amount ?? ""}" placeholder="用量" />
        <label>速率(量/分)</label><input id="se-rate" type="number" min="0" value="${s.ratePerMin ?? ""}" placeholder="量/分钟" />
        <span class="hint">时长＝用量÷速率</span></span>
      <label>等待余量(分)</label><input id="se-slack" type="number" min="0" value="${s.slackMin ?? ""}" placeholder="余量，吸收延迟" />
      <label>支路</label><input id="se-branch" value="${esc(s.branch ?? "")}" placeholder="空=主线" /></div>
    <div class="row"><label>分叉自</label><select id="se-fork"><option value="">（未指定）</option>${mainOpts(s.branchFrom)}</select>
      <label>汇合入</label><select id="se-merge"><option value="">（未指定）</option>${mainOpts(s.mergeInto)}</select>
      <span class="hint">仅用于支路步骤</span></div>
    <div class="row"><label>观察终点</label><input id="se-end" value="${esc(s.observeEnd)}" /></div>
    <textarea id="se-params" rows="2" placeholder="参数，每行 键=值">${esc(paramsText)}</textarea>
    <div class="row"><label>备注</label><input id="se-note" value="${esc(s.note)}" /></div>
    <div class="row"><label for="se-reason">修改原因（可选）</label><input id="se-reason" />
      <button class="primary" id="step-save">保存步骤</button><span class="action-feedback" role="status"></span><button id="step-cancel">取消</button></div>
  </div>`;
}

/** 影响分析面板：确定性传播与 AI 语义评估分栏；失败/未配置/stale 明示，不暗示无影响。 */
function impactHtml(entityIds, { whenEmpty = true } = {}) {
  const imps = state.impacts
    .filter((i) => entityIds.includes(i.change.entityId) && (!ui.topicId || i.topicId === ui.topicId))
    .slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (!imps.length) return whenEmpty ? `<div class="item impactpanel"><div class="meta">变更影响</div><p class="hint">保存修改后显示影响。</p></div>` : "";
  const STATUS = { pending: "待评估", running: "评估中", completed: "已完成", failed: "评估失败", stale: "已过时" };
  const ASSESS = { impact: "有影响", no_supported_impact_found: "未发现支持的影响", needs_review: "需人工复核" };
  return `<div class="item impactpanel"><div class="meta">变更影响（${imps.length}）<span class="hint">显示步骤时间变化及助手评估</span></div>
    ${imps.map((i) => {
      const disp = i.status === "failed" ? "failed" : i.status === "stale" ? (i.assessment === "no_supported_impact_found" ? "needs_review" : i.assessment ?? "not_analyzed") : i.status === "completed" ? i.assessment : "not_analyzed";
      const dispLabel = disp === "failed" ? "评估失败（≠无影响）" : disp === "not_analyzed" ? "未分析/进行中" : disp === "needs_review" ? "需人工复核" : ASSESS[disp];
      return `<details class="mini imp" ${i === imps[0] ? "open" : ""}>
        <summary><span class="badge ${i.status === "failed" ? "exclude" : i.status === "stale" ? "warn" : i.status === "completed" ? "confirm" : "cand-pending"}">${STATUS[i.status]}</span>
          ${esc(i.change.summary)} <span class="hint">${esc(fmtTime(i.createdAt))}</span></summary>
        <div class="hint">结论口径：<strong>${esc(dispLabel)}</strong>${i.status === "stale" ? "（旧结论仅供历史查看，已有更新改动）" : ""}</div>
        ${i.error ? `<details class="mini"><summary>错误详情（折叠）</summary><pre class="perr-detail-body">${esc(i.error)}</pre></details>` : ""}
        ${i.deterministic.timeShifts.length ? `<div class="hint">确定性时间传播：${esc(i.deterministic.note)}</div>
          <table class="grid"><thead><tr><th>步骤</th><th>平移(min)</th><th>主线总时长(min)</th></tr></thead><tbody>
          ${i.deterministic.timeShifts.map((s) => `<tr><td>${esc(s.op)}</td><td>${s.deltaMin > 0 ? "+" : ""}${s.deltaMin}</td><td>${s.newTotalMin}</td></tr>`).join("")}</tbody></table>`
          : `<div class="hint">${esc(i.deterministic.note)}</div>`}
        ${i.summary ? `<div>${esc(i.summary)}</div>` : ""}
        ${i.items.length ? `<div class="hint">逐条（${i.items.length}）：</div>${i.items.map((it) => `<div class="impitem">
          <span class="badge secondary">${esc(fmtEnum(it.category))}</span> <strong>${esc(it.finding)}</strong>
          <div class="hint">对象：${esc(fmtKind(it.targetKind))} ${esc(it.targetId)}${it.targetRevision ? ` ${fmtVersion(it.targetRevision)}` : ""} · 理由：${esc(it.reason)}</div>
          ${it.evidenceRefs.length ? `<div class="hint">证据：${it.evidenceRefs.map(esc).join("、")}</div>` : ""}
          ${it.unknowns.length ? `<div class="hint warn">未知：${it.unknowns.map(esc).join("、")}</div>` : ""}
          ${it.suggestedAction ? `<div class="hint">建议：${esc(it.suggestedAction)}</div>` : ""}
        </div>`).join("")}` : ""}
        ${(i.status === "pending" || i.status === "failed") ? `<div class="row"><button class="imp-run" data-id="${i.id}">评估变更影响</button></div>` : ""}
      </details>`;
    }).join("")}
  </div>`;
}

function protocolStepDetailsHtml(snap, demo) {
  const step = snap.steps.find((s) => s.id === ui.stepSel);
  if (!step) return "";
  const values = Object.entries(step.params ?? {}).map(([key, value]) => `<dt>${esc(key)}</dt><dd>${esc(value)}</dd>`).join("");
  return `<section class="item protocol-step-details" aria-label="当前步骤"><h3>${esc(step.op)}</h3>
    ${demo?.stepNotes[step.id] ? `<p>${esc(demo.stepNotes[step.id])}</p>` : step.note ? `<p>${esc(step.note)}</p>` : ""}
    ${step.observeEnd ? `<p><strong>观察终点</strong> · ${esc(step.observeEnd)}</p>` : ""}
    ${step.recordFields?.length ? '<p><strong>现场记录</strong> · ' + step.recordFields.map((field) => esc(field.label + (field.unit ? "（" + field.unit + "）" : ""))).join("、") + '</p>' : ""}
    ${!step.note && !demo?.stepNotes[step.id] && !step.observeEnd && !values ? '<p class="hint">该步骤未补充操作说明与观察终点。</p>' : ""}
    ${values ? `<dl class="read-fields">${values}</dl>` : ""}</section>`;
}

function protocolMainHtml() {
  const p = currentProtocol();
  if (!p) return `<p class="hint">在左栏选择方案，或用中间「＋新建方案」创建。图中节点可点击编辑；保存追加新快照，旧版本与已固定的执行/模板不受影响。</p>`;
  const snap = viewSnapshot(p);
  const viewingOld = snap.revision < p.revision;
  const demo = showcaseProtocol(p);
  if (!(ui.stepEditing && ui.stepSel === "new") && !snap.steps.some((step) => step.id === ui.stepSel)) ui.stepSel = snap.steps[0]?.id ?? null;
  const revisions = demo?.revision ? [...p.revisions, demo.revision] : p.revisions;
  return `
    <div class="item" data-id="${p.id}">
      <header class="protocol-reading-header"><h2>${esc(p.name)}</h2>
        <dl class="read-fields">
          ${snap.purpose ? `<dt>目标</dt><dd>${esc(snap.purpose)}</dd>` : ""}
          ${snap.criteria ? `<dt>判据</dt><dd>${esc(snap.criteria)}</dd>` : ""}
        </dl>
      </header>
      <div class="row"><label for="proto-rev">版本</label>
        <select id="proto-rev">${revisions.map((r) => `<option value="${r.revision}" ${r.revision === snap.revision ? "selected" : ""}>${fmtVersion(r.revision)}${r.reason ? " · " + esc(r.reason) : ""}</option>`).join("")}</select>
        </div>
      ${viewingOld ? `<p class="hint warn">正在查看旧快照 ${fmtVersion(snap.revision)}（只读）；编辑将基于最新 ${fmtVersion(p.revision)} 追加。</p>` : ""}
      ${diagramHtml(p, snap)}
      ${protocolStepDetailsHtml(snap, demo)}
      ${displayMode || viewingOld ? "" : ui.stepEditing ? stepEditorHtml(p, snap) :
        `<details class="mini protocol-step-actions"><summary class="button primary">编辑</summary><div class="row"><button type="button" data-protocol-meta>方案信息</button>${ui.stepSel ? '<button type="button" data-edit-protocol-step>当前步骤</button>' : ''}<button type="button" data-add-protocol-step>新增步骤</button></div></details>`}
    </div>`;
}

function protocolShowcaseImpactHtml(info, changed) {
  const impact = info.impact;
  return '<section class="show-card locus-impact"><h3>影响分析</h3>' +
    '<div class="impact-route"><span>观察终点</span><span>第 28 天停止观察</span></div>' +
    (changed
      ? '<p class="show-eyebrow">' + (impact?.status === "completed" ? "已保存的语义评估" : "演示变更记录 · 人工说明") + '</p>' +
        (impact?.summary ? '<details class="mini"><summary>语义评估摘要</summary><p>' + esc(impact.summary) + '</p></details>' : "") +
        '<div class="impact-branches">' + info.impactNotes.map(([label, note]) => '<details><summary>' + esc(label) + '</summary><p>' + esc(note) + '</p></details>').join("") +
        '</div><button type="button" data-show-protocol="original">返回原方案</button>'
      : '<button type="button" class="primary" data-show-protocol="changed">查看一次变更</button>') + '</section>';
}

function sampleTimeline(execution, focusId) {
  const samples = state.samples.filter((sample) => sample.executionId === execution.id && sample.id === focusId);
  if (!samples.length) return recordSummaryHtml(execution);
  return '<button type="button" class="quiet" data-record-sample-back>返回执行摘要</button><details class="mini sample-lineage" open><summary>样品轨迹</summary>' + samples.map((sample) =>
    '<section tabindex="-1" data-sample-lineage="' + esc(sample.id) + '"><strong>' + esc(sample.shortName) + '</strong><ol>' + sample.states.map((revision) => {
      const measurements = state.measurements.filter((m) => m.sampleId === sample.id && m.sampleStateRevision === revision.revision);
      const entries = (execution.recordForm ? [execution.recordForm, ...(execution.recordForm.history ?? [])].flatMap((version) => version.rows) : []).filter((r) => r.sampleId === sample.id && r.sampleRevision === revision.revision);
      return '<li><span>' + esc(fmtVersion(revision.revision)) + '</span>' +
        measurements.map((m) => m.cellRef ? '<button type="button" data-table-id="' + esc(m.cellRef.tableId) + '" data-kernel-row="' + Number(m.cellRef.row) + '">' + esc(m.value + " " + m.unit) + '</button>' : '<span>' + esc(m.value + " " + m.unit) + '</span>').join("") +
        entries.map((entry) => entry.source ? '<button type="button" data-record-source="' + esc(entry.id) + '">查看观察来源</button>' : '').join("") + '</li>';
    }).join("") + '</ol></section>').join("") + '</details>';
}

function protocolSideHtml() {
  const p = currentProtocol();
  if (!p) return `<p class="hint">选择方案后显示元信息、来源原件与记录模板。</p>`;
  const snap = viewSnapshot(p);
  const viewingOld = snap.revision !== p.revision;
  const src = p.sourceAssetId ? state.assets.find((a) => a.id === p.sourceAssetId) : null;
  if (displayMode) {
    const fields = [["目的", snap.purpose], ["判据", snap.criteria], ["条件", snap.conditions.join("、")], ["未知项", snap.unknowns.join("、")]];
    return `<div class="item"><dl class="read-fields">${fields.filter(([, value]) => value).map(([label, value]) =>
      `<dt>${label}</dt><dd>${esc(value)}</dd>`).join("")}</dl></div>
      ${src ? `<details class="mini"><summary>来源原件 · ${esc(src.name)}</summary>${originalLink(src)}${scanControl(src)}<pre class="srcpre">${esc(src.text)}</pre></details>` : ""}`;
  }
  return `
    <div class="item">${!viewingOld ? `<details class="mini protocol-metadata"><summary>方案信息</summary>
      <div class="row"><label>目的</label><input data-field="purpose" value="${esc(snap.purpose)}" /></div>
      <div class="row"><label>判据</label><input data-field="criteria" value="${esc(snap.criteria)}" /></div>
      <div class="row"><label>条件</label><input data-field="conditions" value="${esc(snap.conditions.join(","))}" /></div>
      <div class="row"><label>未知项</label><input data-field="unknowns" value="${esc(snap.unknowns.join(","))}" /></div>
      <div class="row"><input data-field="reason" aria-label="修改原因（可选）" placeholder="修改原因（可选）" /><button class="primary" id="proto-save">保存元信息</button><span class="action-feedback" role="status"></span></div></details>`
      : `<p class="hint">正在查看旧快照（只读）。</p>`}</div>
    ${src ? `<details class="mini"><summary>来源原件 · ${esc(src.name)}</summary>${originalLink(src)}${scanControl(src)}<pre class="srcpre">${esc(src.text)}</pre></details>` : ""}
    `;
}

/** 5D 准备稿：基础快照图＋本次差异编辑（固定底部编辑区）；确认前可反复改，确认后冻结。 */
function executionSnapshot(execution) {
  const protocol = state.protocols.find((entry) => entry.id === execution.protocolId);
  return execution.preparation?.snapshot ??
    protocol?.revisions.find((revision) => revision.revision === (execution.preparation?.baseRevision ?? execution.protocolRevision));
}

function stepsLogHtml(execution, snapshot) {
  const steps = snapshot?.steps ?? [];
  if (!steps.length) return "";
  const readonly = displayMode || state.display?.readOnly || execution.status === "done";
  const rows = steps.map((step, index) => {
    const last = execution.events.findLast((event) => event.kind === "step" && event.stepId === step.id);
    const deviation = execution.events.findLast((event) => event.kind === "deviation" && event.stepId === step.id);
    const draft = ui.stepDrafts?.[execution.id]?.[step.id];
    const planned = step.durationMin === null ? "计划时长未知" : "计划 " + formatDiagramDuration(step.durationMin) + (step.estimated ? " · 估计" : "");
    return `<article class="execution-step" data-step="${esc(step.id)}" data-op="${esc(step.op)}">
      <header><strong>${index + 1}. ${esc(step.op)}</strong><small class="hint">${esc(planned)}</small></header>
      ${readonly ? `<p class="hint">${esc([last?.actual.amount, last?.actual.durationMin != null ? last.actual.durationMin + " 分" : "", deviation?.text].filter(Boolean).join(" · ") || "暂无实录")}</p>` :
        `<div class="execution-step-fields">
          <label>实用量<input data-f="amount" value="${esc(draft?.amount ?? last?.actual.amount ?? "")}" /></label>
          <label>实耗时（分）<input data-f="dur" type="number" min="0" value="${esc(draft?.dur ?? last?.actual.durationMin ?? "")}" /></label>
        </div>
        ${deviation ? `<p class="hint">已记偏差 · ${esc(deviation.text)}</p>` : ""}
        <label class="step-incident"><input type="checkbox" data-f="incident"${draft?.incident ? " checked" : ""}> 记下偏差</label>
        <div class="devtargets"><label>偏差说明<input data-f="deviation" value="${esc(draft?.deviation ?? "")}" /></label>
          ${steps.filter((entry) => entry.id !== step.id).map((entry) => `<label><input type="checkbox" data-f="target" value="${esc(entry.id)}" data-op="${esc(entry.op)}"${draft?.targets?.includes(entry.id) ? " checked" : ""}> 影响 ${esc(entry.op)}</label>`).join("")}</div>
        <button type="button" class="quiet steptbl-save">${last ? "更新实录" : "记下实录"}</button><span class="rowerr hint warn" role="status" hidden></span>`}
      </article>`;
  }).join("");
  return '<section class="show-card execution-step-log steptbl"><h3>步骤与偏差</h3>' +
    '<p class="hint">按本次确认的方案记录实际操作。</p>' + rows + '</section>';
}

function preparationHtml(e, p, baseSnap) {
  const adj = e.preparation?.adjustments ?? [];
  const FIELDS = [["op", "操作"], ["durationMin", "时长(分)"], ["estimated", "估计(true/false)"], ["params", "参数(JSON)"], ["note", "备注"], ["observeEnd", "观察终点"], ["branch", "支路"]];
  const stepOpts = (cur) => (baseSnap?.steps ?? []).map((s) => `<option value="${s.id}" ${s.id === cur ? "selected" : ""}>${esc(s.op)}</option>`).join("");
  const fieldOpts = (cur) => FIELDS.map(([v, l]) => `<option value="${v}" ${v === cur ? "selected" : ""}>${l}</option>`).join("");
  const rowHtml = (a) => `<div class="preprow celledit">
    <div class="row"><select data-pf="stepId">${stepOpts(a?.stepId)}</select><select data-pf="field">${fieldOpts(a?.field ?? "durationMin")}</select>
      <input data-pf="after" placeholder="调整后值（时长可填 null=未知）" value="${esc(a?.after ?? "")}" />
      <button class="prep-del">删除</button></div>
    <div class="hint">调整前：${a ? esc(a.before) : "（保存时自动取基础快照值）"}</div>
    <div class="row"><input data-pf="reason" placeholder="本次差异原因（必填）" value="${esc(a?.reason ?? "")}" /></div>
  </div>`;
  return `
    <div class="item" data-id="${e.id}">
      <div class="meta">${esc(p?.name ?? e.protocolId)}${missingTag(state, "protocol", e.protocolId) ? ` <span class="badge warn">方案缺失</span>` : ""} · 准备稿 · 基础 ${fmtVersion(e.preparation?.baseRevision ?? e.protocolRevision)}${verMissing(p, e.preparation?.baseRevision ?? e.protocolRevision) ? ` <span class="badge warn">缺失版本</span>` : ""} · <span class="badge cand-pending">未确认</span></div>
      <p class="hint">准备≠已做实验：这里登记本次差异；确认快照后进入记录状态，实际开始另行记录。源方案不被改动。</p>
      ${baseSnap ? diagramHtml(p, baseSnap) : `<p class="hint warn">基础方案快照缺失。</p>`}
      <div class="pane-title">本次差异（${adj.length}）</div>
      ${adj.map((a) => rowHtml(a)).join("")}
      ${Array.from({ length: ui.prepExtra }, () => rowHtml(null)).join("")}
      <textarea id="prep-notes" rows="2" placeholder="准备备注（如室温/试剂批次）">${esc(e.preparation?.notes ?? "")}</textarea>
      <div class="row"><button id="prep-add">＋添加差异</button><button id="prep-save">保存准备稿</button><button class="primary" id="prep-confirm">确认本次执行快照</button></div>
      <p class="hint">确认＝把「基础快照＋差异」冻结为本次执行的独立快照；有时长差异时自动登记确定性时间传播。确认前草稿不算数。</p>
    </div>`;
}

function executionStatus(e) {
  if (e.phase === "preparing") return "准备稿";
  return e.status === "active" ? "记录进行中" : fmtEnum(e.status);
}

function recordOutputsHtml(execution) {
  const output = execution.recordOutputs?.at(-1);
  if (!output) return "";
  const table = state.tables.find((item) => item.id === output.tableId);
  return '<section class="show-card record-outputs"><h3>已整理的数据</h3><p>' + esc(output.description) + '</p><div class="show-actions">' +
    (table ? '<button type="button" class="quiet" data-output-file="' + esc(table.assetId) + '">下载数据表</button>' : "") +
    '<button type="button" class="quiet" data-output-file="' + esc(output.contextId) + '">下载引用文件</button>' +
    (state.display?.readOnly ? "" : execution.status === "done" ? '<a href="#/analysis">前往数据分析</a>' : '<button type="button" class="primary" data-complete-record="' + esc(execution.id) + '">完成记录</button><p class="action-feedback" role="status"></p>') +
    '</div></section>';
}
document.addEventListener("click", (event) => {
  const complete = event.target.closest?.("[data-complete-record]");
  if (complete) {
    void runBusy(complete, "完成记录", async () => {
      await api.completeExecution(complete.dataset.completeRecord);
      await refresh();
      showActionNotice("记录已完成，可以开始数据分析。");
    });
    return;
  }
  const trigger = event.target.closest?.("[data-output-file]");
  const asset = trigger && state.assets.find((item) => item.id === trigger.dataset.outputFile);
  if (!asset) return;
  const href = URL.createObjectURL(new Blob([asset.text], { type: asset.name.endsWith(".csv") ? "text/csv;charset=utf-8" : "application/json" }));
  const link = document.createElement("a"); link.href = href; link.download = asset.name; link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
});

function recordSummaryHtml(e) {
  const protocol = state.protocols.find((entry) => entry.id === e.protocolId);
  const samples = state.samples.filter((sample) => sample.executionId === e.id);
  const status = executionStatus(e);
  const summary = [status, "方案 " + fmtVersion(e.protocolRevision), e.origin === "reconstructed" ? "文献重构" : ""].filter(Boolean).join(" · ");
  if (ui.recordDetails === e.id) return '<button type="button" class="quiet" data-record-details>返回执行摘要</button>' + recordHtml();
  return '<section class="item execution-summary"><h3>' + esc(protocol?.name || "实验执行") + '</h3><p class="hint">' + esc(summary) +
    '</p><div class="show-actions">' + (samples.length ? '<a href="#/experiments/sample" class="quiet" data-record-samples>查看样品（' + samples.length + '）</a>' : "") +
    (state.display?.readOnly ? "" : '<button type="button" class="quiet" data-record-details>管理本次执行</button>') + '</div></section>';
}

function recordHtml() {
  const a = currentAsset();
  if (a && a.kind === "image") return ocrHtml(a);
  const e = currentExecution();
  if (!e) return `<p class="hint">在左栏选择执行；或选择手写图片进行 OCR。</p>`;
  const p = state.protocols.find((x) => x.id === e.protocolId);
  const baseSnap = p?.revisions.find((r) => r.revision === (e.preparation?.baseRevision ?? e.protocolRevision));
  if (displayMode) return `<div class="item"><h3>${esc(p?.name ?? "实验执行")}</h3>
    <p class="hint">${e.origin === "reconstructed" ? "文献重构 · " : ""}固定方案 ${fmtVersion(e.protocolRevision)} · ${executionStatus(e)}</p></div>
    <details class="mini" open><summary>事件时间线（${e.events.length}）</summary>
      ${e.events.map((ev) => `<p class="evrow">${esc(ev.text)}${ev.backfilled ? `<span class="hint">后补</span>` : ""}</p>`).join("") || "<p>暂无记录。</p>"}
    </details>
    ${state.measurements.filter((m) => state.samples.some((sample) => sample.id === m.sampleId && sample.executionId === e.id))
      .map((m) => `<div class="item"><strong>${esc(String(m.value))} ${esc(m.unit)}</strong><p class="hint">${esc(m.note || m.method)}</p></div>`).join("")}`;
  if ((e.phase ?? "recording") === "preparing") return preparationHtml(e, p, baseSnap) + impactHtml([e.id]);
  const snap = e.preparation?.snapshot ?? baseSnap;
  const samples = state.samples.filter((s) => s.topicId === e.topicId);
  const meas = state.measurements.filter((m) => m.topicId === e.topicId);
  const KIND = { start: "开始", step: "步骤", pause: "暂停", resume: "恢复", note: "备注", deviation: "偏差" };
  const nAdj = e.preparation?.adjustments.length ?? 0;
  const coveredIds = new Set(e.events.filter((ev) => ev.kind === "step").map((ev) => ev.stepId));
  const missing = (snap?.steps ?? []).filter((s) => !coveredIds.has(s.id));
  const unknownDur = (snap?.steps ?? []).filter((s) => s.durationMin === null).length;
  const hasStart = e.events.some((ev) => ev.kind === "start");
  return `
    <section class="item execution-overview" data-id="${e.id}">
      <h3>${esc(p?.name ?? e.protocolId)}</h3>
      <div class="execution-status"><span class="badge">${esc(executionStatus(e))}</span><span>方案 ${esc(fmtVersion(e.protocolRevision))}</span><span>步骤 ${(snap?.steps.length ?? 0) - missing.length}/${snap?.steps.length ?? 0}</span>${e.origin === "reconstructed" ? '<span class="badge warn">文献重构</span>' : ""}</div>
      ${e.status === "active" && !hasStart ? '<div class="show-actions"><button class="primary" id="exec-begin">记录实际开始</button></div>' : ""}
      <details class="mini"><summary>快照与执行操作</summary>
      <div class="meta">${esc(p?.name ?? e.protocolId)}${missingTag(state, "protocol", e.protocolId) ? ` <span class="badge warn">方案缺失</span>（来源不可溯）` : ""} · 固定 ${fmtVersion(e.protocolRevision)}${verMissing(p, e.protocolRevision) ? ` <span class="badge warn">缺失版本</span>（方案无此版）` : ""}${nAdj ? ` ＋ 本次差异 ${nAdj} 条` : ""} · <span class="badge ${e.status === "paused" ? "warn" : e.status === "active" ? "confirm" : ""}">${executionStatus(e)}</span>${e.templateId ? " · 模板" : ""}</div>
      ${e.origin === "reconstructed" ? `<div class="hint"><span class="badge warn">文献重构</span> 本执行为历史文献重构（非本地实际实验）：事件与数值均为原文陈述的补记，来源原件 ${esc(state.assets.find((a) => a.id === e.sourceAssetId)?.name ?? e.sourceAssetId ?? "未标")}。</div>` : ""}
      ${e.preparation?.confirmedAt ? `<div class="hint">本次快照确认于 ${esc(fmtTime(e.preparation.confirmedAt))}（基础 ${fmtVersion(e.preparation.baseRevision)}${nAdj ? ` ＋ ${nAdj} 条差异` : "，无差异"}）；源方案后续不影响本次。</div>` : ""}
      <div class="hint">数据完整度：步骤记录 ${(snap?.steps.length ?? 0) - missing.length}/${snap?.steps.length ?? 0}${missing.length ? ` · 未记录：${missing.map((s) => esc(s.op)).join("、")}` : ""}${unknownDur ? ` · ${unknownDur} 步时长未知（不按 0 计）` : ""}</div>
      ${e.preparation?.snapshot ? `<details class="mini"><summary>另存新方案（不改源）</summary>
        <div class="row"><input id="saveas-name" placeholder="新方案名称" /><button id="exec-saveas">另存为新方案 r1</button></div>
        <p class="hint">把本次确认快照存为新方案；不默认改动全局源方案。</p></details>` : ""}
      ${e.status === "active" ? '<button id="exec-done">结束本次记录</button>' : ""}
      ${e.status === "paused" && e.pausedState ? `<div class="row"><label for="resume-decision">恢复历史记录</label>
        <input id="resume-decision" placeholder="恢复依据" /><button id="exec-resume">恢复</button></div>` : ""}
      </details>
    </section>
    <div class="item">
      <details class="mini"><summary>事件时间线 · ${e.events.length} 条</summary>
      ${e.events.map((ev) => ui.editEventId === ev.id ? `<div class="celledit" data-evid="${ev.id}">
          <div class="row"><label>内容</label><input data-field="evText" value="${esc(ev.text)}" /></div>
          <div class="row"><label>实际用量</label><input data-field="evAmount" value="${esc(ev.actual.amount ?? "")}" />
            <label>实际时长</label><input data-field="evDur" type="number" min="0" value="${ev.actual.durationMin ?? ""}" /></div>
          <div class="row"><input data-field="evReason" placeholder="修改原因（必填）" /><button class="primary ev-save">保存</button><button class="ev-cancel">取消</button></div>
        </div>` : `<div class="evrow" data-evid="${ev.id}">
          <span class="badge ${ev.kind === "deviation" ? "exclude" : ev.kind === "pause" ? "warn" : ""}">${KIND[ev.kind]}</span>
          <span class="hint">${esc(fmtTime(ev.at))}${ev.backfilled ? " · 后补" : ""}</span>
          <span>${esc(ev.text)}</span>
          ${ev.actual.amount ? `<span class="hint">用量 ${esc(ev.actual.amount)}</span>` : ""}
          ${ev.actual.durationMin !== undefined ? `<span class="hint">实际 ${ev.actual.durationMin}min</span>` : ""}
          ${ev.kind === "step" || ev.kind === "note" || ev.kind === "deviation" ? `<button class="ev-edit">编辑(${ev.history.length})</button>` : ""}
        </div>`).join("") || `<p class="hint">暂无事件。</p>`}
      <details class="mini"><summary>追加事件</summary>
        <div class="row"><select id="ev-kind"><option value="step">步骤</option><option value="note">备注</option><option value="deviation">偏差</option></select>
          <select id="ev-step">${(snap?.steps ?? []).map((s) => `<option value="${s.id}">${esc(s.op)}</option>`).join("")}</select></div>
        <div class="row"><input id="ev-text" placeholder="内容（备注/偏差必填）" /></div>
        <div class="row"><input id="ev-amount" placeholder="实际用量" /><input id="ev-dur" type="number" min="0" placeholder="实际时长(分)" />
          <label><input type="checkbox" id="ev-backfill" /> 后补</label><button class="primary" id="ev-add">追加</button></div>
      </details>
      </details>
    </div>
    <details class="item mini execution-measurements"><summary>样品与测量 · ${samples.length} 个样品</summary>
      ${samples.map((s) => {
        const last = s.states[s.states.length - 1];
        const mOfS = meas.filter((m) => m.sampleId === s.id);
        return `<div class="smprow" data-id="${s.id}">
          <div class="row"><input class="smp-name" value="${esc(s.displayName)}" placeholder="名称" />
            ${s.shortName !== s.displayName ? `<span class="hint">编号 ${esc(s.shortName)}</span>` : ""}
            <button class="smp-rename">改名</button></div>
          <div class="hint">总量：${esc(last?.amount.value ?? "—")} ${esc(last?.amount.unit ?? "")}${last?.amount.estimated ? "（估计）" : ""} · 拆分：${s.states.length} 个状态${last?.handling ? ` · 处理：${esc(last.handling)}` : ""}${last?.use ? ` · 用途：${esc(last.use)}` : ""}${s.origin === "reconstructed" ? ` · <span class="badge warn">文献重构</span>（非本地样品）` : ""}</div>
          <div class="hint">测量结果：${mOfS.length ? mOfS.map((m) => `${esc(m.value)}${esc(m.unit)}`).join("、") : "（无）"}</div>
        </div>`;
      }).join("") || `<p class="hint">暂无样品（左栏新建）。</p>`}
      <details class="mini"><summary>新增测量（固定样品状态版本）</summary>
        ${samples.length ? `<div class="row"><select id="meas-sample">${samples.map((s) => `<option value="${s.id}">${esc(s.shortName)} ${esc(s.displayName)}</option>`).join("")}</select>
          <select id="meas-srev">${samples[0].states.map((st) => `<option value="${st.revision}">状态 ${fmtVersion(st.revision)}</option>`).join("")}</select></div>
        <div class="row"><input id="meas-value" placeholder="测量值（必填）" /><input id="meas-unit" placeholder="单位" /></div>
        <div class="row"><input id="meas-method" placeholder="方法" /><input id="meas-instr" placeholder="仪器" /></div>
        <div class="row"><input id="meas-note" placeholder="备注" /><button class="primary" id="meas-add">记录测量</button></div>` : `<p class="hint">先建样品。</p>`}
      </details>
      ${meas.map((m) => `<div class="item meas" data-id="${m.id}">
        <div class="meta">${esc(state.samples.find((s) => s.id === m.sampleId)?.shortName ?? m.sampleId)}${missingTag(state, "sample", m.sampleId) ? ` <span class="badge warn">样品缺失</span>（来源不可溯）` : ""} · 样品状态 ${fmtVersion(m.sampleStateRevision)}${m.cellRef ? ` · 回链表 行${m.cellRef.row}列${m.cellRef.col}` : ""}${reconTag(state, "measurement", m.id) ? ` · <span class="badge warn">文献重构</span>（数值为原文陈述，非本地测量）` : ""}</div>
        <div class="row"><input data-field="mValue" value="${esc(m.value)}" /><input data-field="mUnit" value="${esc(m.unit)}" />
          <input data-field="mMethod" value="${esc(m.method)}" /><input data-field="mInstr" value="${esc(m.instrument)}" /></div>
        <div class="row"><input data-field="mNote" value="${esc(m.note)}" /><input data-field="mReason" placeholder="修改原因（必填）" />
          <button class="meas-save">保存</button><button class="history-btn">历史(${m.history.length})</button></div>
      </div>`).join("")}
    </details>`;
}

// ── 5E：数据处理与分析 / 上下文AI对话 ──────────────────────
function currentChat() { return state.chats.find((c) => c.id === ui.chatId) ?? null; }
function openChatContext(chat = null) {
  const creating = !chat;
  const topicId = chat?.topicId ?? ui.topicId;
  if (!topicId) { showActionNotice("先选择课题，再新建对话。", "error"); return; }
  const readonly = displayMode || state.display?.readOnly;
  const visible = topicObjects(state, { topicId });
  const refKey = (ref) => ref.kind + ":" + ref.id + (ref.revision ? ":" + ref.revision : "");
  const scope = chat?.scope ?? [];
  const executionRefs = visible.execs.flatMap((execution) => {
    const record = execution.recordOutputs?.at(-1);
    return [{ kind: "execution", id: execution.id }, ...(record ? [{ kind: "table", id: record.tableId }, { kind: "asset", id: record.contextId }] : [])];
  });
  const outputRefs = state.analysisTasks.filter((task) => task.topicId === topicId).flatMap((task) => {
    const output = task.analysisOutputs?.at(-1);
    const tables = state.tables.filter((table) => table.kernelRun?.taskId === task.id).map((table) => ({ kind: "table", id: table.id }));
    return [...(output ? [{ kind: "asset", id: output.assetId }] : []), ...tables];
  });
  const related = new Map([...scope, ...executionRefs, ...outputRefs,
    ...libraryRows(state, topicId).map((row) => row.ref)].map((ref) => [refKey(ref), ref]));
  const selected = new Set(scope.map(refKey));
  const optional = [...related.values()].filter((ref) => !readonly || selected.has(refKey(ref)))
    .map((ref) => ({ ref, included: selected.has(refKey(ref)) }));
  const fixed = chat?.messages.findLast((message) => message.snapshot)?.snapshot;
  const view = { id: chat?.id || "new-chat", topicId, subquestionId: chat?.subquestionId, core: [], optional };
  const subquestions = state.subquestions.filter((q) => q.topicId === topicId);
  const questionHtml = creating ? '<label class="context-node"><span class="sr-only">对话范围</span><select id="ch-subq"><option value="">围绕整个课题</option>' +
    subquestions.map((question) => '<option value="' + esc(question.id) + '">' + esc(question.question) + '</option>').join("") + '</select></label>' : "";
  const dialog = workbenchDialog(creating ? "新建对话 · 选取依据" : "对话 · 引用地图",
    contextMapHtml(state, {}, view, { chat: true, questionHtml }) +
    (readonly ? "" : '<div class="show-actions"><button type="button" class="primary" data-save-chat-scope>' + (creating ? "创建对话" : "保存本次引用") +
      '</button><p role="status" class="action-feedback"></p></div>') +
    (fixed ? '<details class="mini"><summary>上一轮回答的依据</summary>' + snapshotHtml(fixed) + '</details>' : ""));
  if (readonly) dialog.querySelectorAll(".cand-toggle").forEach((field) => { field.disabled = true; });
  dialog.querySelector("[data-save-chat-scope]")?.addEventListener("click", (event) => {
    void runBusy(event.currentTarget, creating ? "创建对话" : "保存引用", async () => {
      const picks = [...dialog.querySelectorAll(".cand-toggle:checked")].map((input) => optional[Number(input.dataset.idx)]?.ref).filter(Boolean);
      if (picks.length > 24) throw new Error("一次最多选取 24 条引用。");
      if (creating) {
        const created = await api.createChat({ topicId, subquestionId: dialog.querySelector("#ch-subq")?.value || undefined, scope: picks });
        state = await api.getState();
        dialog.close();
        ui.chatList = false;
        activateNav("chat", { id: created.chatId, guard: false });
      } else {
        await api.setChatScope(chat.id, picks);
        state = await api.getState();
        dialog.close();
        renderMiddle();
      }
    });
  });
  dialog.querySelector(".context-workspace")?.addEventListener("change", (event) => {
    if (!event.target.classList.contains("cand-toggle")) return;
    event.target.closest(".context-node").dataset.included = String(event.target.checked);
    dialog.querySelector(".context-count").textContent = dialog.querySelectorAll(".cand-toggle:checked").length;
  });
}

function chatRightHtml() {
  const c = currentChat();
  if (!c) return `<p class="hint">选择会话后：这里显示范围、建议采纳与最近一次冻结快照。</p>`;
  const q = c.subquestionId ? state.subquestions.find((x) => x.id === c.subquestionId) : null;
  let h = '<button type="button" class="quiet" data-chat-close>收起</button><h3>' + esc(q?.question || topicName(c.topicId)) +
    '</h3><ul>' + (c.scope.map((r) => '<li>' + esc(refLabel(state, r)) + '</li>').join("") || '<li>课题层</li>') + '</ul>';
  if (displayMode) return h;
  const proposals = c.messages.flatMap((m) => m.proposals.map((p, i) => ({ m, p, i })));
  h += proposals.length
    ? proposals.map(({ m, p, i }) => `<div class="item"><p>${esc(p.preview)}</p>
        <p class="hint">目标：${p.targetKind === "execution-note" ? "执行备注" : "报告待验证"} · ${esc(p.targetId)}</p>
        ${p.confirmed ? `<span class="badge confirm">已采纳 ${esc(p.adoptedAt ?? "")}</span>` : `<button class="chat-adopt" data-mid="${m.id}" data-idx="${i}">确认采纳</button>`}</div>`).join("")
    : `<p class="hint">暂无建议。</p>`;
  const last = [...c.messages].reverse().find((m) => m.role === "assistant" && m.status === "done" && m.snapshot);
  if (last) h += snapshotHtml(last.snapshot);
  return h;
}

function ocrHtml(asset) {
  const ocrs = state.ocrs.filter((o) => o.assetId === asset.id);
  return `
    <div class="item" data-id="${asset.id}">
      <div class="meta">手写记录 · ${esc(asset.name)} · 原图已归档</div>
      <div class="row"><button class="primary" id="ocr-ai">AI 识别（视觉独立任务）</button><span class="hint">失败不降级为假 AI；可人工转录兜底（标 manual）。</span></div>
      <details class="mini"><summary>人工转录（兜底）</summary>
        <textarea id="ocr-raw" rows="3" placeholder="逐字转录，不清处用 ? 占位"></textarea>
        <textarea id="ocr-fields" rows="2" placeholder="字段，每行 键=值"></textarea>
        <div class="row"><input id="ocr-unknowns" placeholder="未知项（逗号分隔）" /><button id="ocr-manual-add">保存转录草稿</button></div>
      </details>
    </div>
    ${ocrs.map((o) => `<div class="item ocr" data-id="${o.id}">
      <div class="meta"><span class="badge ${o.extraction === "ai" ? "ai" : ""}">${fmtEnum(o.extraction)}</span>
        <span class="badge ${o.status === "confirmed" ? "confirm" : "cand-pending"}">${o.status === "confirmed" ? "已确认" : "草稿"}</span> · 第${o.revision}版</div>
      <div class="row"><label>转录</label><input data-field="oRaw" value="${esc(o.rawText)}" /></div>
      ${Object.entries(o.fields).map(([k, v]) => `<div class="row"><label>${esc(k)}</label><input data-ofkey="${esc(k)}" value="${esc(v)}" /></div>`).join("")}
      <div class="row"><input data-field="oNewKey" placeholder="新字段名" /><input data-field="oNewVal" placeholder="值" /></div>
      ${o.unknowns.length ? `<div class="hint warn">未知：${o.unknowns.map(esc).join("、")}</div>` : ""}
      <div class="row"><input data-field="oReason" placeholder="修改原因（改转录/数值必填）" />
        <button class="primary ocr-confirm">${o.status === "confirmed" ? "再次确认" : "人工确认"}</button><button class="history-btn">历史(${o.history.length})</button></div>
    </div>`).join("")}`;
}

/** 左栏工具：方案导航=模板；记录导航=样品/图片；文献导航=映射/比较。 */
function sampleDetailHtml(sample) {
  if (!sample) return '<a href="#/experiments/sample">返回样品管理</a>';
  const execution = state.executions.find((entry) => entry.id === sample.executionId);
  const protocol = execution && state.protocols.find((entry) => entry.id === execution.protocolId);
  const current = sample.states.at(-1);
  const entries = [...sample.states].sort((a, b) => (b.occurredAt || b.at).localeCompare(a.occurredAt || a.at) || b.revision - a.revision);
  const row = (entry) => '<li><time datetime="' + esc(entry.occurredAt || entry.at) + '">' +
    esc(entry.occurredAt ? fmtTime(entry.occurredAt) : "录入 " + fmtTime(entry.at)) + '</time><strong>' + esc(entry.handling || (entry.revision === 1 ? "建立样品" : "更新状态")) + '</strong>' +
    '<small>' + esc([entry.location || "位置未记录", entry.storageConditions || "放置条件未记录", entry.use].filter(Boolean).join(" · ")) +
    '</small>' + (entry.note ? '<p>' + esc(entry.note) + '</p>' : "") + '</li>';
  return '<section class="show-card sample-detail-card"><h2>' + esc(sample.displayName) + '</h2><p class="hint">' +
    esc([sample.shortName !== sample.displayName ? sample.shortName : "", sample.origin === "reconstructed" ? "文献重构" : ""].filter(Boolean).join(" · ")) +
    '</p><dl class="read-fields"><dt>存放位置</dt><dd>' + esc(current?.location || "未记录") + '</dd><dt>放置条件</dt><dd>' +
    esc(current?.storageConditions || "未记录") + '</dd><dt>来源记录</dt><dd>' + (execution
      ? '<a href="#/record/' + encodeURIComponent(execution.id) + '">' + esc(protocol?.name || "查看执行记录") + '</a>' : '未关联') + '</dd></dl></section>' +
    '<section class="show-card sample-timeline"><h3>样品时间轴</h3><ol>' + entries.map(row).join("") + '</ol>' +
    (state.display?.readOnly ? "" : '<details><summary>追加样品事件</summary><form data-sample-event><label>发生时间<input type="datetime-local" name="time"></label>' +
      '<label>执行操作<input name="operation" required placeholder="如转入冷柜、分样"></label><label>存放位置<input name="location" value="' + esc(current?.location) +
      '"></label><label>放置条件<input name="storage" value="' + esc(current?.storageConditions) +
      '"></label><label>备注<input name="note"></label><button type="submit" class="primary">保存事件</button><p class="action-feedback" role="status"></p></form></details>') +
    '</section>';
}

$("#mid-content").addEventListener("submit", (ev) => {
  const form = ev.target;
  if (!form.matches("[data-sample-event]") || ui.nav !== "sample") return;
  ev.preventDefault();
  const sample = state.samples.find((entry) => entry.id === ui.sampleId);
  const data = new FormData(form);
  if (!sample) return;
  void runBusy(form.querySelector("button"), "保存样品事件", async () => {
    await api.addSampleState(sample.id, {
      amount: sample.states.at(-1).amount, handling: data.get("operation"), location: data.get("location"),
      storageConditions: data.get("storage"), note: data.get("note"), use: sample.states.at(-1).use,
      occurredAt: data.get("time") ? new Date(data.get("time")).toISOString() : undefined,
    });
    setDirty(false);
    await refresh();
    setStatus("样品事件已加入时间轴");
  });
});

function sampleCreateHtml() {
  const executions = state.executions.filter((e) => e.topicId === ui.topicId && e.phase !== "preparing");
  const options = executions.map((e) => {
    const name = state.protocols.find((p) => p.id === e.protocolId)?.name || "执行记录";
    return '<option value="' + esc(e.id) + '"' + (ui.executionId === e.id ? " selected" : "") + '>' + esc(name + " · " + fmtTime(e.createdAt)) + '</option>';
  }).join("");
  return `<details class="mini"><summary>新建样品</summary>
    <label for="smp-execution">来源执行</label><select id="smp-execution" required><option value="">选择执行</option>${options}</select>
    ${executions.length ? "" : '<p class="hint">请先确认一次实验执行。</p>'}
    <div class="row"><input id="smp-short" placeholder="短号（唯一，如 S1）" /><input id="smp-display" placeholder="显示名（可后改）" /></div>
    <div class="row"><input id="smp-value" placeholder="用量（必填）" /><input id="smp-unit" placeholder="单位" />
      <label><input type="checkbox" id="smp-est" /> 估计</label></div>
    <div class="row"><label>建立时间<input type="datetime-local" id="smp-time" /></label><label>放置条件<input id="smp-storage" placeholder="如避光、室温" /></label></div>
    <div class="row"><input id="smp-handling" placeholder="处理" /><input id="smp-use" placeholder="用途" /><input id="smp-location" placeholder="存放位置（可选）" /></div>
    <button class="primary" id="smp-create"${executions.length ? "" : " disabled"}>创建样品</button>
  </details>`;
}

function renderRecordTools(box) {
  const samples = state.samples.filter((s) => !ui.topicId || s.topicId === ui.topicId);
  const imgs = state.assets.filter((a) => a.kind === "image" && (!ui.topicId || a.topicId === ui.topicId || !a.topicId));
  box.innerHTML = `
    <div class="pane-title">样品（短号稳定，改名不破引用）</div>
    ${samples.map((s) => `<div class="item smp" data-id="${s.id}">
      <div class="meta"><strong>${esc(s.shortName)}</strong> · ${s.states.length} 状态${s.origin === "reconstructed" ? ` · <span class="badge warn">文献重构</span>` : ""}</div>
      <div class="row"><input data-field="smpName" value="${esc(s.displayName)}" /><button class="smp-rename">改名</button></div>
      <details class="mini"><summary>追加状态（分样/处理/用途）</summary>
        <div class="row"><input data-field="stValue" placeholder="用量（必填）" /><input data-field="stUnit" placeholder="单位" />
          <label><input type="checkbox" data-field="stEst" /> 估计</label></div>
        <div class="row"><input data-field="stHandling" placeholder="处理" /><input data-field="stUse" placeholder="用途" /></div>
        <div class="row"><input data-field="stLocation" placeholder="存放位置（可选）" value="${esc(s.states.at(-1)?.location ?? "")}" /><input data-field="stNote" placeholder="备注" /></div>
        <div class="row"><button class="smp-state">追加状态</button></div>
      </details>
      <div class="hint">历史：${s.states.map((st) => `${fmtVersion(st.revision)} ${esc(st.amount.value)}${esc(st.amount.unit)}${st.amount.estimated ? "(估)" : ""}${st.location ? ` · ${esc(st.location)}` : ""}`).join(" → ")}</div>
    </div>`).join("") || `<p class="hint">暂无样品。</p>`}
    ${sampleCreateHtml()}
    <div class="pane-title">手写图片（OCR）</div>
    <details class="mini"><summary>上传原图</summary>
      ${filePicker("img-file", "image")}
      <button id="img-import">归档原图</button><p class="action-feedback" role="status"></p>
    </details>
    ${imgs.map((a) => `<div class="material ${a.id === ui.assetId ? "active" : ""}" data-aid="${a.id}">
      <div class="m-title">${esc(a.name)}</div><div class="m-meta">图片 · ${a.bytes}B · OCR ${state.ocrs.filter((o) => o.assetId === a.id).length}</div>
    </div>`).join("") || `<p class="hint">暂无图片。真实手写公开材料缺位时可用人工转录兜底。</p>`}`;
}

// ── 事件 ────────────────────────────────────────────────────
/** 工作区跳转（课题首页/待办/条目页的入口按钮）。 */
document.addEventListener("click", (ev) => {
  const bk = ev.target.closest("[data-back]"); if (bk) { ev.preventDefault(); backToList(); return; }
  const b = ev.target.closest(".goto"); if (!b) return;
  if (!guardLeave()) return;
  if (ui.nav === "knowledge" && b.dataset.goto !== "knowledge" && !kzLeaveGuard()) return; // 离开知识页先确认未提交的核对内容
  if (b.dataset.topic) switchTopic(b.dataset.topic);
  if (b.dataset.paper && b.dataset.goto === "knowledge") {
    ui.paperId = b.dataset.paper;
    ui.kzPanel = "cards";
    if (ui.nav === "knowledge" && !ui.kzReviewId) { renderAll(); return; }
  }
  activateNav(b.dataset.goto, { guard: false });
});
document.addEventListener("click", (ev) => {
  const control = ev.target.closest("[data-toggle-create], [data-toggle-tools], [data-manage-open], [data-manage-paper]");
  if (control) {
    if (control.dataset.manageOpen) { activateNav(ui.nav, { id: control.dataset.manageOpen }); return; }
    if (control.dataset.managePaper) {
      if (!allowNavigation()) return;
      activateNav("papers", { id: ui.paperManageId === control.dataset.managePaper ? null : "manage/" + control.dataset.managePaper, guard: false });
      return;
    }
    const key = control.hasAttribute("data-toggle-create") ? "createOpen" : "toolsOpen";
    if (ui[key] && !allowNavigation()) return;
    ui[key] = !ui[key];
    renderCreateArea();
    control.setAttribute("aria-expanded", String(ui[key]));
    const target = $(key === "createOpen" ? "#create-area" : "#tools-area");
    if (ui[key]) {
      target.scrollIntoView({ block: "nearest" });
      target.querySelector("input, select, textarea, summary")?.focus({ preventScroll: true });
    }
    return;
  }
  const b = ev.target.closest(".empty-act"); if (!b) return;
  const act = b.dataset.act ?? "";
  if (act === "focus-create") {
    const box = $("#create-area");
    const target = box?.querySelector("input:not([type=file]), textarea, select, button");
    if (box?.hidden) { ui.createOpen = true; renderCreateArea(); }
    box?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    target?.focus({ preventScroll: true });
    return;
  }
  if (act.startsWith("goto:")) activateNav(act.slice(5));
});

document.addEventListener("change", (event) => {
  if (event.target.id !== "workbench-task") return;
  const previous = ui.taskId;
  activateNav("analysis", { id: event.target.value });
  if (ui.taskId === previous) event.target.value = previous ?? "";
});
document.addEventListener("click", async (event) => {
  if (event.target.id === "kernel-run") ui.kernelRunId = null;
  const button = event.target.closest("[data-download-kernel], [data-register-kernel]");
  if (!button || button.disabled || !ui.taskId || ui.nav !== "analysis") return;
  const status = button.parentElement.querySelector("[role=status]");
  const taskId = ui.taskId, runId = button.dataset.downloadKernel ?? button.dataset.registerKernel;
  const endpoint = exerciseUrl("/api/analysis/tasks/" + encodeURIComponent(taskId) + "/kernel/" + encodeURIComponent(runId));
  button.disabled = true;
  status.textContent = button.hasAttribute("data-register-kernel") ? "正在准备结果表…" : "正在准备脚本…";
  try {
    if (button.hasAttribute("data-register-kernel")) {
      const result = await fetch(endpoint + "/table", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const payload = await result.json();
      if (!result.ok) throw new Error(payload.error || "无法生成结果表。");
      state = await api.getState();
      status.textContent = "结果表已生成，确认登记后入库。";
      if (ui.nav === "analysis" && ui.taskId === taskId && allowNavigation()) {
        ui.databasePreferredTable = payload.tableId;
        activateNav("database", { guard: false });
      }
      return;
    }
    const ret = await fetch(endpoint + "/script");
    if (!ret.ok) throw new Error((await ret.json()).error || "脚本读取失败。");
    const url = URL.createObjectURL(await ret.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = "locus-" + runId + ".py";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = "已准备好复现脚本。";
  } catch (error) {
    status.textContent = humanError(error);
  } finally { button.disabled = false; }
});
let databaseBrowser = null;
function renderDatabasePage(mount, preferredTable) {
  mount.innerHTML = researchDatabaseShellHtml(Boolean(state.display?.readOnly));
  const root = mount.querySelector(".research-db");
  void mountResearchDatabase(root, {
    topicId: ui.topicId, api, getState: () => state,
    syncState: async () => { state = await api.getState(); },
    humanError, notify: showActionNotice, openTable: openTableMax,
    selected: ui.researchDatabaseId, onSelect: (id) => { ui.researchDatabaseId = id; },
    legacyHtml: databaseTablesHtml(state, ui.topicId),
    openLegacy: (target) => legacyDatabasePage(target, preferredTable),
  }).catch((error) => { if (root.isConnected) root.textContent = humanError(error).message; });
}
async function legacyDatabasePage(root, preferredTable) {
  if (!root || root.dataset.mounted) return;
  root.dataset.mounted = "true";
  try {
    const { mountDatabaseBrowser } = await import("./lib/pages/database-browser.js");
    if (ui.nav !== "database" || !root.isConnected) return;
    const browser = await mountDatabaseBrowser(root, {
      state, topicId: ui.topicId, api, preferredTable,
      onOpenTable({ id, rowIndex, version }) {
        const table = state.tables.find((item) => item.id === id);
        if (!table || version && version !== "r:" + table.revision) {
          root.querySelector("[data-db-feedback]").textContent = "该版本原表当前无法在工作台打开。";
          return;
        }
        openTableMax(id, rowIndex);
      },
      onOpenSource({ kind, id, runId }) {
        if (!allowNavigation()) return;
        const nav = { paper: "papers", execution: "record", analysisTask: "analysis" }[kind];
        if (!nav || !detailExists(nav, id)) return;
        if (nav === "analysis" && runId) ui.kernelRunId = runId;
        activateNav(nav, { id, guard: false });
        if (nav === "analysis" && runId) {
          renderMiddle();
          const task = state.analysisTasks.find((item) => item.id === id);
          if (task) showKernelPreview(state, visibleKernel(ui, task));
        }
      },
    });
    if (ui.nav === "database" && root.isConnected) databaseBrowser = browser; else browser.destroy();
  } catch {
    if (root.isConnected) root.textContent = "数据集暂时无法读取，可以查看下方原表。";
  }
}
function renderSectionNavigation() {
  const experiment = ui.nav === "experiments";
  const data = ui.nav === "database" || ui.nav === "analysis" && !ui.taskId;
  const literature = ui.nav === "literature" || ui.nav === "library" || ui.nav === "papers" && !currentDetailId();
  const top = $("#workbench-top");
  top.hidden = !experiment;
  const title = { protocol: "新建方案", record: "创建执行", sample: "创建样品" }[ui.experimentTab || "protocol"];
  top.innerHTML = experiment ? '<label class="experiment-search"><img src="/assets/paper/workbench/experiment-search.webp" alt=""><span class="sr-only">搜索实验</span><input type="search" data-experiment-search placeholder="搜索方案、记录、样品或位置" value="' + esc(ui.experimentQuery || "") + '"></label>' +
    (state.display?.readOnly ? "" : '<button type="button" class="primary" data-new-experiment aria-controls="create-area" aria-expanded="' + Boolean(ui.createOpen) + '">＋ ' + title + '</button>') : "";
  const nav = $("#workbench-section-nav");
  nav.hidden = !experiment && !data && !literature;
  if (nav.hidden) { nav.replaceChildren(); return; }
  const sections = experiment
    ? EXPERIMENT_PAGES.map(([id, title]) => ({ page: "experiments", id, title }))
    : data ? [{ page: "analysis", title: "数据分析" }, { page: "database", title: "数据库" }]
      : [{ page: "literature", title: "论文" }, { page: "library", title: "知识卡" }];
  const selected = ui.nav === "experiments" ? ui.experimentTab : ui.nav === "papers" ? "literature" : ui.nav;
  nav.setAttribute("aria-label", experiment ? "实验管理页面" : data ? "数据页面" : "文献页面");
  nav.innerHTML = sections.map(({ page, id, title }) => {
    const active = (id ?? page) === selected;
    return '<a href="#/' + page + (id ? "/" + id : "") + '" data-section-nav="' + page +
      '"' + (id ? ' data-section-id="' + id + '"' : "") + (active ? ' aria-current="page"' : "") + '>' + title + '</a>';
  }).join("");
}
$("#workbench-section-nav").addEventListener("click", (event) => {
  const target = event.target.closest("[data-section-nav]");
  if (!target || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  activateNav(target.dataset.sectionNav, { id: target.dataset.sectionId ?? null });
  document.querySelector("#workbench-section-nav [aria-current=page]")?.focus({ preventScroll: true });
});

$("#workbench-top").addEventListener("input", (event) => {
  if (!event.target.matches("[data-experiment-search]")) return;
  ui.experimentQuery = event.target.value;
  const list = $("[data-mount=experiment-overview]");
  if (list) refreshExperimentOverview(list, state, ui, { externalToolbar: true });
});
$("#workbench-top").addEventListener("click", (event) => {
  const button = event.target.closest("[data-new-experiment]");
  if (!button || ui.createOpen && !allowNavigation()) return;
  ui.createOpen = !ui.createOpen;
  button.setAttribute("aria-expanded", String(ui.createOpen));
  renderCreateArea();
  if (ui.createOpen) $("#create-area").querySelector("input, select, summary")?.focus();
});

function previewTreePaper(event) {
  const fruit = event.target.closest?.("[data-tree-title]");
  if (!fruit) return;
  const caption = fruit.closest(".literature-tree-panel").querySelector("[data-tree-caption]");
  caption.querySelector("strong").textContent = fruit.dataset.treeTitle;
  caption.querySelector("small").textContent = fruit.dataset.treeSummary;
}
document.addEventListener("pointerover", previewTreePaper);
document.addEventListener("focusin", previewTreePaper);
document.addEventListener("click", (event) => {
  const action = event.target.closest("[data-workbench-link], [data-open-paper], [data-open-paper-knowledge], [data-database-table]");
  if (!action) return;
  if (action.dataset.databaseTable) {
    // Reuse the existing table viewer and its row-level backtrace.
    const table = state.tables.find((item) => item.id === action.dataset.databaseTable);
    if (table) openTableMax(table.id);
    return;
  }
  if (!allowNavigation()) return;
  if (action.dataset.openPaper) {
    activateNav("papers", { id: "manage/" + action.dataset.openPaper, guard: false });
    return;
  }
  if (action.dataset.openPaperKnowledge) {
    activateNav("knowledge", { guard: false });
    ui.paperId = action.dataset.openPaperKnowledge;
    renderAll();
    return;
  }
  activateNav(action.dataset.workbenchLink, { guard: false });

});
$("#nav").addEventListener("click", (ev) => {
  const b = ev.target.closest(".navitem"); if (!b || b.disabled) return;
  if (b.dataset.nav === "chat" && ui.chatList) {
    ui.chatList = false;
    if (ui.nav === "chat") { renderAll(); syncRoute({ replace: true }); return; }
  }
  activateNav(b.dataset.nav);
});
// 页头「当前课题」（容器 #curtopic 常驻，用委托）
$("#curtopic").addEventListener("change", (e) => {
  if (e.target.id !== "topic-select") return;
  switchTopic(e.target.value);
});
// 创建课题 / 子问题（中间区随渲染重建，用委托）
document.addEventListener("click", (ev) => {
  if (ev.target.id === "topic-create") { runBusy(ev.target, "创建课题", async () => {
    const r = await api.createTopic($("#topic-name").value, $("#topic-q").value);
    ui.topicId = r.topicId; setDirty(false); await refresh(); setStatus("课题已创建");
  }); return; }
  if (ev.target.id === "subq-create") { runBusy(ev.target, "创建子问题", async () => {
    if (!ui.topicId) { setError("mid", { panel: "mid", message: "请先创建或选择课题。", detail: "", retry: null }); return; }
    await api.createSubquestion(ui.topicId, $("#subq-q").value, $("#subq-kind").value); $("#subq-q").value = ""; setDirty(false); await refresh(); setStatus("子问题已添加");
  }); return; }
});
// 分区报错条：关闭 / 详情 / 重试
document.addEventListener("click", (ev) => {
  const bar = ev.target.closest(".panelerr"); if (!bar) return;
  const panel = bar.dataset.panel || "mid";
  if (ev.target.classList.contains("perr-close")) { clearError(panel); return; }
  if (ev.target.classList.contains("perr-detail")) { const d = bar.querySelector(".perr-detail-body"); if (d) d.hidden = !d.hidden; return; }
  if (ev.target.classList.contains("perr-retry")) { const r = errors[panel]?.retry; clearError(panel); if (r) r(); return; }
});
// 实验图（中栏）：点节点选择步骤 + 图下固定区编辑（保存追加新快照）
document.addEventListener("click", (ev) => {
  const t = ev.target;
  if (t.closest?.("[data-open-protocol-draft]")) {
    const draftId = t.closest("[data-open-protocol-draft]").dataset.openProtocolDraft;
    if (draftId) activateNav("protocol", { id: draftId });
    return;
  }
  const node = t.closest(".dnode");
  if (node) {
    if (ui.nav === "protocol" && (!ui.stepEditing || guardLeave())) {
      const scroll = node.closest(".diagram");
      const left = scroll?.scrollLeft;
      ui.stepSel = node.dataset.step;
      ui.stepEditing = false;
      renderMiddle();
      const selected = document.querySelector(".dnode.sel");
      if (left !== undefined && selected?.closest(".diagram")) selected.closest(".diagram").scrollLeft = left;
      selected?.focus({ preventScroll: true });
    }
    return;
  }
  if (t.closest("[data-protocol-meta]")) {
    const editor = $("#proto-save")?.closest("details");
    if (editor) { editor.open = true; editor.scrollIntoView({ block: "nearest" }); editor.querySelector("input")?.focus(); }
    return;
  }
  if (t.closest("[data-edit-protocol-step], [data-add-protocol-step]")) {
    if (t.closest("[data-add-protocol-step]")) ui.stepSel = "new";
    ui.stepEditing = true;
    renderMiddle();
    $("#se-op")?.focus();
    return;
  }
  if (t.id === "step-cancel") { ui.stepEditing = false; setDirty(false); renderMiddle(); return; }
  if (t.id === "step-add") {
    const op = ($("#newstep-op")?.value ?? "").trim();
    if (!op) { notify("mid", "新步骤操作名不能为空"); return; }
    const p = currentProtocol(); const latest = p.revisions[p.revisions.length - 1];
    runBusy(t, "添加步骤", async () => { await api.editProtocol(p.id, { steps: [...latest.steps, { op, durationMin: null, branch: null, estimated: false }], reason: `添加步骤：${op}` }); setDirty(false); await refresh(); setStatus(`已添加步骤（${fmtVersion(p.revision + 1)}）`); }); return;
  }
  if (t.id === "step-save") {
    const p = currentProtocol(); const latest = p.revisions[p.revisions.length - 1];
    const params = {};
    for (const line of $("#se-params").value.split(/\n/)) { const i = line.indexOf("="); if (i > 0) params[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
    const durRaw = $("#se-dur").value;
    const amountRaw = $("#se-amount")?.value ?? "";
    const rateRaw = $("#se-rate")?.value ?? "";
    const src = $("#se-dursrc")?.value ?? "fixed";
    const edited = {
      id: ui.stepSel === "new" ? undefined : ui.stepSel,
      op: $("#se-op").value, params, note: $("#se-note").value,
      durationSource: src,
      durationMin: durRaw === "" ? null : Number(durRaw),
      amount: amountRaw === "" ? null : Number(amountRaw),
      ratePerMin: rateRaw === "" ? null : Number(rateRaw),
      slackMin: ($("#se-slack")?.value ?? "") === "" ? null : Number($("#se-slack").value),
      estimated: src === "estimated", branch: $("#se-branch").value.trim() || null, observeEnd: $("#se-end").value,
      branchFrom: $("#se-fork")?.value || null, mergeInto: $("#se-merge")?.value || null,
    };
    const steps = ui.stepSel === "new" ? [...latest.steps, edited] : latest.steps.map((s) => (s.id === ui.stepSel ? { ...s, ...edited, id: s.id } : s));
    runBusy(t, "保存步骤", async () => { await api.editProtocol(p.id, { steps, reason: $("#se-reason").value }); ui.stepEditing = false; setDirty(false); await refresh(); setStatus(`步骤已保存为${fmtVersion(p.revision + 1)}`); }); return;
  }
});
// 时长来源切换：规定/估计 → 时长输入；由量·速率计算 → 用量/速率；未知 → 两者皆隐。
document.addEventListener("change", (ev) => {
  if (ev.target.id !== "se-dursrc") return;
  const v = ev.target.value;
  const fixed = document.querySelector(".dur-fixed");
  const comp = document.querySelector(".dur-comp");
  if (fixed) fixed.hidden = v === "computed" || v === "unknown";
  if (comp) comp.hidden = v !== "computed";
});

// 通用（中栏或右栏皆可）：修订/快照历史、方案导出 JSON、影响分析运行
document.addEventListener("click", (ev) => {
  const t = ev.target;
  if (t.classList.contains("history-btn")) {
    const item = t.closest(".item"); const id = item?.dataset.id; if (!id) return;
    const obj = state.cards.find((c) => c.id === id) ?? state.tables.find((x) => x.id === id) ?? state.ocrs.find((o) => o.id === id) ?? state.measurements.find((m) => m.id === id) ?? state.papers.find((p) => p.id === id);
    if (obj) { openHistory(obj); return; }
    const p = state.protocols.find((x) => x.id === id);
    if (p) { openHistory({ revision: p.revision, history: p.revisions.map((r) => ({ revision: r.revision, field: "整版快照", before: r.revision > 1 ? fmtVersion(r.revision - 1) : "—", after: `${r.steps.length} 步`, reason: r.reason, at: r.at })) }); return; }
    return;
  }
  if (t.id === "proto-export") {
    const p = currentProtocol(); if (!p) return;
    const snap = viewSnapshot(p);
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: "application/json" });
    const aEl = document.createElement("a"); aEl.href = URL.createObjectURL(blob); aEl.download = `${p.name}_${fmtVersion(snap.revision)}.json`;
    aEl.click(); URL.revokeObjectURL(aEl.href); setStatus("已导出当前快照 JSON"); return;
  }
  if (t.id === "diagram-html") { const p = currentProtocol(); if (!p) return; runBusy(t, "导出图 HTML", () => exportDiagramHtml(p, viewSnapshot(p))); return; }
  if (t.id === "diagram-png") { const p = currentProtocol(); if (!p) return; runBusy(t, "导出图 PNG", () => exportDiagramPng(p, viewSnapshot(p))); return; }
  if (t.classList.contains("imp-run")) {
    const iid = t.dataset.id;
    runJob(t, "AI 影响评估", async () => { const r = await api.runImpact(iid); const res = await pollJob(r.jobId, "影响评估"); await refreshAfterJob(); setStatus(res.discarded ? "已有更新改动：旧评估被丢弃（stale 守卫）" : "影响评估完成"); }); return;
  }
  // B4 步骤记录表 + 样品改名（记录页）
  const stepBtn = t.closest(".steptbl-save");
  if (stepBtn) {
    const row = stepBtn.closest("[data-step]"); const sid = row.dataset.step; const opText = row.dataset.op || "步骤";
    const execId = ui.executionId;
    if (!execId || ui.busy) return;
    const m = (ui.stepDrafts[execId] ??= {});
    const form = readStepForm(row);
    const draft = (m[sid] ??= { ...form, form });
    const errEl = row.querySelector(".rowerr");
    const refNames = new Map([...row.querySelectorAll('[data-f="target"]')].map((x) => [x.value, x.dataset.op]));
    const targetOps = form.targets.map((id) => refNames.get(id)).filter(Boolean);
    const explain = form.deviation.trim();
    if (form.incident && !explain && !targetOps.length) {
      errEl.hidden = false;
      errEl.textContent = "请填写意外说明或选择受影响步骤。";
      return;
    }
    errEl.hidden = true;
    const key = draft.attemptKey ??= (crypto.randomUUID?.() ?? `${Date.now()}:${Math.random()}`);
    const dur = form.dur.trim(), amount = form.amount.trim();
    const events = [{ kind: "step", stepId: sid, text: opText, dedupeKey: `${key}:step`,
      actual: { ...(amount ? { amount } : {}), ...(dur !== "" ? { durationMin: Number(dur) } : {}) } }];
    if (form.incident) {
      const targets = targetOps.length ? "影响步骤 " + targetOps.join("、") : "";
      events.push({ kind: "deviation", stepId: sid, text: [explain, targets].filter(Boolean).join(" · "), dedupeKey: `${key}:deviation` });
    }
    runBusy(stepBtn, "记录步骤", async () => {
      await api.appendEvents(execId, events);
      if (m[sid] === draft) delete m[sid];
      if (!Object.keys(m).length) delete ui.stepDrafts[execId];
      setDirty(Boolean(ui.stepDrafts[ui.executionId]));
      const pane = row.closest(".pane");
      const scroll = pane.scrollTop;
      await refresh();
      if (ui.nav === "record" && ui.executionId === execId) { pane.scrollTop = scroll; setStatus("步骤已记录"); }
    });
    return;
  }
  const smpRename = t.closest(".smp-rename");
  if (smpRename) {
    const row = smpRename.closest(".smprow"); const id = row.dataset.id; const name = row.querySelector(".smp-name").value.trim();
    runBusy(smpRename, "改样品名", async () => { await api.renameSample(id, name); setDirty(false); await refresh(); setStatus("样品名已改（稳定编号不变）"); }); return;
  }
});
const dialogFocusReturns = new WeakMap();
const dialogMotionIds = new WeakMap();
const DIALOG_SELECTORS = ["#drawer", "#navdrawer"];
const isDialogOpen = (el) => Boolean(el && !el.hidden && !el.dataset.closing);
function syncDialogScrim() {
  const scrim = $("#dialog-scrim");
  if (!scrim) return;
  const visible = DIALOG_SELECTORS.some((selector) => { const el = $(selector); return el && !el.hidden; });
  const interactive = DIALOG_SELECTORS.some((selector) => isDialogOpen($(selector)));
  scrim.style.pointerEvents = interactive ? "auto" : "none";
  scrim.getAnimations().forEach((a) => a.cancel());
  if (visible) {
    const wasHidden = scrim.hidden;
    const opacity = wasHidden ? 0 : Number(getComputedStyle(scrim).opacity);
    scrim.hidden = false;
    if (!prefersReducedMotion()) scrim.animate([{ opacity }, { opacity: 1 }], { duration: 240, easing: "ease-out" });
  } else if (!scrim.hidden) {
    if (prefersReducedMotion()) scrim.hidden = true;
    else {
      const opacity = Number(getComputedStyle(scrim).opacity);
      scrim.animate([{ opacity }, { opacity: 0 }], { duration: 180, easing: "ease-in" }).finished
        .then(() => {
          const anyVisible = DIALOG_SELECTORS.some((selector) => { const el = $(selector); return el && !el.hidden; });
          if (!anyVisible) scrim.hidden = true;
        })
        .catch(() => {});
    }
  }
}
function openDialog(el, initialSelector) {
  if (!el || isDialogOpen(el)) return;
  const reopening = Boolean(el.dataset.closing);
  const id = (dialogMotionIds.get(el) ?? 0) + 1;
  dialogMotionIds.set(el, id);
  dialogFocusReturns.set(el, document.activeElement);
  const style = reopening ? getComputedStyle(el) : null;
  el.hidden = false;
  delete el.dataset.closing;
  el.getAnimations().forEach((a) => a.cancel());
  syncDialogScrim();
  if (!prefersReducedMotion()) {
    const from = reopening
      ? { opacity: Number(style.opacity), transform: style.transform }
      : { opacity: 0, transform: el.id === "navdrawer" ? "translateY(-6px)" : "translateX(28px)" };
    el.animate([from, { opacity: 1, transform: "translate(0)" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
  const target = (initialSelector && el.querySelector(initialSelector)) || el.querySelector("button, input, select, textarea") || el;
  target.focus({ preventScroll: true });
}
function closeDialog(el) {
  if (!isDialogOpen(el)) return;
  const id = (dialogMotionIds.get(el) ?? 0) + 1;
  dialogMotionIds.set(el, id);
  el.dataset.closing = "true";
  el.getAnimations().forEach((a) => a.cancel());
  syncDialogScrim();
  const previous = dialogFocusReturns.get(el);
  dialogFocusReturns.delete(el);
  if (previous?.isConnected && typeof previous.focus === "function") previous.focus({ preventScroll: true });
  const finish = () => {
    if (dialogMotionIds.get(el) !== id) return;
    el.hidden = true;
    delete el.dataset.closing;
    syncDialogScrim();
  };
  if (prefersReducedMotion()) { finish(); return; }
  const style = getComputedStyle(el);
  el.animate([
    { opacity: Number(style.opacity), transform: style.transform },
    { opacity: 0, transform: el.id === "navdrawer" ? "translateY(-6px)" : "translateX(28px)" },
  ], { duration: 180, easing: "ease-in" }).finished.then(finish).catch(() => {});
}
$("#dialog-scrim").addEventListener("click", () => {
  if (isDialogOpen($("#drawer"))) closeDialog($("#drawer"));
  else if (isDialogOpen($("#navdrawer"))) closeNavDrawer();
});
const DIALOG_FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Tab") return;
  const dialog = [...document.querySelectorAll("#drawer:not([hidden]):not([data-closing]), #navdrawer:not([hidden]):not([data-closing]), #table-max")].at(-1);
  if (!dialog) return;
  const items = [...dialog.querySelectorAll(DIALOG_FOCUSABLE)].filter((el) => el.getClientRects().length);
  if (!items.length) { ev.preventDefault(); dialog.focus(); return; }
  const first = items[0], last = items.at(-1), active = document.activeElement;
  if (ev.shiftKey && (active === first || !dialog.contains(active))) { ev.preventDefault(); last.focus(); }
  else if (!ev.shiftKey && (active === last || !dialog.contains(active))) { ev.preventDefault(); first.focus(); }
});

// 窄屏卷目抽屉：一字印列表；点击后关闭并切页。
function openNavDrawer() {
  $("#nd-list").innerHTML = NAV_ITEMS.map(([k, l]) => `<button class="nd-item ${k === ui.nav ? "active" : ""}" data-nav="${k}"${k === ui.nav ? ' aria-current="page"' : ""}><span class="nd-seal" aria-hidden="true">${navChar(k)}</span><span>${esc(l)}</span></button>`).join("");
  openDialog($("#navdrawer"), ".nd-item.active");
  $("#spine-menu").setAttribute("aria-expanded", "true");
}
function closeNavDrawer() {
  closeDialog($("#navdrawer"));
  $("#spine-menu").setAttribute("aria-expanded", "false");
}
$("#spine-menu").addEventListener("click", () => { if (!isDialogOpen($("#navdrawer"))) openNavDrawer(); else closeNavDrawer(); });
$("#navrail").addEventListener("click", (ev) => { if (ev.target.closest(".navitem")) openNavDrawer(); });
$("#navdrawer").addEventListener("click", (ev) => {
  if (ev.target.id === "nd-close" || ev.target.closest("[data-close-navdrawer]")) { closeNavDrawer(); return; }
  if (ev.target.closest("[data-open-settings]")) { closeNavDrawer(); return; }
  const b = ev.target.closest(".nd-item"); if (!b) return;
  closeNavDrawer();
  activateNav(b.dataset.nav);
});

$("#material-list").addEventListener("click", (ev) => {
  const el = ev.target.closest(".material");
  if (!el) return;
  if (el.dataset.topicpick) { switchTopic(el.dataset.topicpick); return; }
  const id = el.dataset.paperid ?? el.dataset.pid ?? el.dataset.eid ?? el.dataset.atid ?? el.dataset.cid;
  if (id) activateNav(ui.nav, { id });
});
$("#mid-content").addEventListener("input", (ev) => {
  if (ev.target.id !== "manage-search") return;
  const query = ev.target.value;
  ui.manageQueries[`${ui.topicId}:${ui.nav}`] = query;
  $("#manage-rows").innerHTML = managementRows(state, ui, query);
  saveUi();
});
$("#mid-content").addEventListener("submit", async (event) => {
  const form = event.target;
  if (!form.matches("[data-site-ai-demo]") || !displayMode || !DISPLAY_CFG?.siteAi) return;
  event.preventDefault();
  const button = form.querySelector("button");
  if (button.disabled) return;
  const status = form.querySelector("[data-site-ai-status]");
  const answer = form.querySelector("[data-site-ai-answer]");
  const questionId = form.querySelector("select").value;
  answer.hidden = true;
  status.textContent = "正在读取公开样本并生成回答…";
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  window.dispatchEvent(new CustomEvent("locus-site-ai-work", { detail: 1 }));
  try {
    const response = await fetch("/functions/v1/app/site-ai/demo", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ questionId }), signal: AbortSignal.timeout(32000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || typeof result.content !== "string") {
      status.textContent = result.error || "暂时无法生成回答。可继续查看已保存的对话。";
      return;
    }
    status.textContent = result.cached ? "这条问题的近期模型回答" : "模型刚生成的回答";
    answer.textContent = result.content;
    answer.hidden = false;
  } catch {
    status.textContent = "模型暂时未响应。可重试或继续查看已保存的对话。";
  } finally {
    window.dispatchEvent(new CustomEvent("locus-site-ai-work", { detail: -1 }));
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
});
$("#mid-content").addEventListener("click", async (ev) => {
  if (ev.target.classList.contains("tbl-open")) { openTableMax(ev.target.dataset.tid); return; }
  if (ev.target.id === "chat-send" && !displayMode) {
    const c = currentChat(); if (!c) return;
    const text = $("#chat-text").value.trim();
    if (!text) { $("#chat-send-feedback").textContent = "请输入讨论内容。"; return; }
    await runJob(ev.target, "上下文讨论", async () => {
      const r = await api.sendChat(c.id, text);
      if (ui.chatDrafts?.[c.id]?.trim() === text) delete ui.chatDrafts[c.id];
      ui.chatStickBottom = c.id;
      setDirty(false);
      await refresh();
      await pollJob(r.jobId, "上下文讨论");
      await refreshAfterJob(); setStatus("讨论完成（建议采纳见右栏）");
    }); return;
  }
  if (ev.target.classList.contains("chat-cancel")) {
    const c = currentChat(); if (!c) return;
    await runBusy(ev.target, "取消回答", async () => {
      await api.cancelChatMessage(c.id, ev.target.dataset.mid);
      await refresh(); setStatus("已取消：若 AI 稍后返回，内容将被丢弃不写入");
    }); return;
  }
  if (ev.target.classList.contains("chat-retry")) {
    const c = currentChat(); if (!c) return;
    await runJob(ev.target, "重试回答", async () => {
      const r = await api.retryChatMessage(c.id, ev.target.dataset.mid);
      await refresh();
      await pollJob(r.jobId, "上下文讨论");
      await refreshAfterJob(); setStatus("重试完成");
    }); return;
  }
});
$("#right-content").addEventListener("change", async (ev) => {
  if (ev.target.classList.contains("paper-topic")) {
    const p = currentPaper(); const checkbox = ev.target; const desired = checkbox.checked;
    const ok = await runBusy(checkbox, "课题关联", async () => {
      await api.linkPaperTopic(p.id, checkbox.value, desired);
      await refresh(); setStatus(desired ? "已关联课题（多课题可引用同一来源）" : "已解除课题关联");
    });
    if (!ok) checkbox.checked = !desired;
    return;
  }
  if (ev.target.id === "proto-rev") { ui.viewRev = Number(ev.target.value); ui.stepSel = null; ui.stepEditing = false; renderMiddle(); renderRight(); }
  if (ev.target.id === "meas-sample") {
    const s = state.samples.find((x) => x.id === ev.target.value);
    $("#meas-srev").innerHTML = (s?.states ?? []).map((st) => `<option value="${st.revision}">状态 ${fmtVersion(st.revision)}</option>`).join("");
  }
  if (ev.target.classList.contains("grp")) {
    const id = ev.target.dataset.id;
    if (ev.target.checked) ui.groupSel.add(id); else ui.groupSel.delete(id);
    renderRight();
  }
  if (ev.target.id === "batch-ack") { ui.ack = ev.target.checked; renderRight(); }
});
$("#right-content").addEventListener("input", (ev) => { if (ev.target.closest(".item") || ev.target.closest(".resedit") || ev.target.closest(".reprow")) setDirty(true); });
function trackMidDirty(ev) {
  const el = ev.target;
  if (!el.closest?.("#mid-content")) return;
  if (el.matches(".kz-note, .kz-imp, #kz-paper, #proto-rev, #workbench-task, #manage-search, [data-experiment-search], [data-record-instrument], [data-record-instrument-row], #kz-queue-search, #kz-queue-sort, [data-kz-compare], #library-search, #library-paper, #chat-text") || el.closest(".steptbl")) return;
  if (el.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="range"]), textarea, select')) setDirty(true);
}
document.addEventListener("input", trackMidDirty);
document.addEventListener("change", trackMidDirty);
// R03：行草稿按 (执行ID, 步骤ID) 存放，refresh 不丢；未保存标记由草稿驱动。
function captureStepDraft(ev) {
  const row = ev.target.closest?.(".steptbl [data-step]");
  if (!ev.target.dataset?.f || !row || !ui.executionId) return;
  const m = (ui.stepDrafts[ui.executionId] ??= {});
  const form = readStepForm(row);
  if (JSON.stringify(form) !== JSON.stringify(m[row.dataset.step]?.form)) m[row.dataset.step] = { ...form, form };
  setDirty(true);
}
function readStepForm(row) {
  const field = (name) => row.querySelector(`[data-f="${name}"]`);
  return { amount: field("amount").value, dur: field("dur").value, incident: field("incident").checked,
    deviation: field("deviation").value, targets: [...row.querySelectorAll('[data-f="target"]:checked')].map((x) => x.value) };
}
document.addEventListener("input", captureStepDraft);
document.addEventListener("change", captureStepDraft);
$("#right-content").addEventListener("click", async (ev) => {
  const item = ev.target.closest(".item");
  const val = (f) => item?.querySelector(`[data-field="${f}"]`)?.value ?? "";
  const splitList = (s) => String(s ?? "").split(/[,，]/).map((x) => x.trim()).filter(Boolean);
  try {
    if (ev.target.classList.contains("chat-adopt")) {
      const c = currentChat(); if (!c) return;
      await runBusy(ev.target, "采纳建议", async () => {
        await api.adoptChatProposal(c.id, ev.target.dataset.mid, Number(ev.target.dataset.idx));
        await refresh(); setStatus("已采纳：写入目标对象（执行备注/报告待验证），来源可溯");
      }); return;
    }
    if (ev.target.classList.contains("span-link")) { ui.assetId = ev.target.dataset.asset; ui.highlight = ev.target.dataset.quote; renderMiddle(); return; }
    const attEl = ev.target.closest(".material[data-attid]");
    if (attEl) { ui.attId = attEl.dataset.attid; ui.highlight = null; renderMiddle(); renderRight(); return; }
    if (ev.target.id === "paper-save") {
      const p = currentPaper();
      await runBusy(ev.target, "保存题录", async () => {
        try {
          await api.updatePaper(p.id, { title: val("pTitle"), authors: val("pAuthors"), year: val("pYear"), doi: val("pDoi"), source: val("pSource"), license: val("pLicense"), note: val("pNote"), reason: val("pReason") });
          setDirty(false); await refresh(); setStatus("题录已保存（修订留历史）");
        } catch (e) {
          if (e.status === 409 && e.details?.existingPaperId) { showLocate(e.message, e.details.existingPaperId); return; }
          throw e;
        }
      }); return;
    }
    if (ev.target.id === "att-add") {
      const p = currentPaper();
      await runBusy(ev.target, "导入附件", async () => {
        const file = $("#att-file").files?.[0];
        if (file && isBinaryDoc(file.name)) {
          // 二进制文档：原件外置归档 → 解析成 draft 卡 → 建论文正文附件（一次到底）。
          const r = await api.importFile(file.name, await readFileBase64(file), ui.topicId || undefined, { kind: "literature", paperId: p.id, role: $("#att-role").value, version: $("#att-version").value });
          $("#att-text").value = ""; if ($("#att-file")) $("#att-file").value = "";
          if (r.attachmentId) ui.attId = r.attachmentId;
          clearFile($("#att-file"));
          setDirty(false);
          await refresh();
          const message = "附件已归档 · " + parseStatusText(r.parse);
          setStatus(message);
          const feedback = $("#att-add")?.nextElementSibling;
          if (feedback) feedback.textContent = message;
          return;
        }
        let text = $("#att-text").value, name = file?.name ?? "";
        if (file) text = await readTextFile(file);
        if (!name) name = "attachment.md";
        try {
          const r = await api.addPaperAttachment(p.id, { name, text, role: $("#att-role").value, version: $("#att-version").value });
          ui.attId = r.attachmentId; $("#att-text").value = ""; if ($("#att-file")) $("#att-file").value = "";
          setDirty(false);
          await refresh(); setStatus("附件已归档（未触发解析）");
        } catch (e) {
          if (e.status === 409) { showLocate(e.message, e.details?.existingPaperId ?? p.id); return; }
          throw e;
        }
      }); return;
    }
    if (ev.target.classList.contains("tab")) { ui.cardFilter = ev.target.dataset.filter; renderRight(); saveUi(); return; }
    if (ev.target.classList.contains("batch-preview")) {
      ui.batch = await api.batchPreview([...ui.groupSel]); ui.ack = false; renderRight(); return;
    }
    if (ev.target.classList.contains("batch-clear")) { ui.groupSel.clear(); ui.batch = null; ui.ack = false; renderRight(); return; }
    if (ev.target.classList.contains("batch-cancel")) { ui.batch = null; ui.ack = false; renderRight(); return; }
    if (ev.target.classList.contains("batch-confirm")) {
      await runBusy(ev.target, "整组确认", async () => {
        await api.batchConfirm([...ui.groupSel], ui.ack);
        ui.groupSel.clear(); ui.batch = null; ui.ack = false; setDirty(false);
        await refresh(); setStatus("整组已确认（含修订历史）");
      }); return;
    }
    if (ev.target.id === "mc-add") {
      await runBusy(ev.target, "手动补卡", async () => {
        const fields = {};
        for (const line of $("#mc-fields").value.split(/\n/)) {
          const i = line.indexOf("=");
          if (i > 0) fields[line.slice(0, i).trim()] = line.slice(i + 1).trim();
        }
        await api.addCard({
          assetId: ui.assetId ?? state.attachments.find((a) => a.paperId === ui.paperId)?.assetId, rawText: $("#mc-raw").value, sectionQuote: $("#mc-quote").value,
          fields, units: splitList($("#mc-units").value), conditions: splitList($("#mc-conditions").value),
          unknowns: splitList($("#mc-unknowns").value), secondaryCitation: $("#mc-secondary").checked, reason: $("#mc-reason").value,
        });
        setDirty(false); await refresh(); setStatus("补卡成功（manual，待核对）");
      }); return;
    }
    if (!item) return;
    if (ev.target.classList.contains("raw") && ev.target.classList.contains("linkable")) {
      const c = state.cards.find((x) => x.id === item.dataset.id); ui.highlight = c?.locator.sectionQuote || c?.rawText || null;
      if (ui.nav === "knowledge" && c) ui.assetId = c.assetId;
      renderMiddle(); return;
    }
    if (ev.target.classList.contains("save-fields")) {
      const fields = {};
      item.querySelectorAll("[data-fkey]").forEach((inp) => { fields[inp.dataset.fkey] = inp.value; });
      const nk = val("newkey").trim();
      if (nk) fields[nk] = val("newval");
      await runBusy(ev.target, "保存字段", async () => {
        await api.reviewCard(item.dataset.id, { extracted: { fields, units: splitList(val("units")), conditions: splitList(val("conditions")) }, reason: val("reason") });
        setDirty(false); await refresh(); setStatus("字段/单位/条件已保存（含修订历史）");
      }); return;
    }
    if (ev.target.classList.contains("sec-toggle")) {
      const c = state.cards.find((x) => x.id === item.dataset.id);
      await runBusy(ev.target, "转引标记", async () => {
        await api.reviewCard(item.dataset.id, { secondaryCitation: !c.secondaryCitation, reason: val("reason") });
        setDirty(false); await refresh(); setStatus(c.secondaryCitation ? "已取消转引标记" : "已标记转引（二手，不计独立证据）");
      }); return;
    }
    if (ev.target.classList.contains("adopt-btn")) {
      await runBusy(ev.target, "记录采用", async () => {
        await api.adopt(item.dataset.id, val("adoptSubq"), val("adoptDecision"), val("adoptReason"));
        setDirty(false); await refresh(); setStatus("任务采用/排除已记录（独立于核对）");
      }); return;
    }
    if (ev.target.classList.contains("cell")) {
      const t = state.tables.find((x) => x.id === item.dataset.id);
      ui.cell = { tableId: t.id, row: Number(ev.target.dataset.row), col: Number(ev.target.dataset.col) };
      ui.highlight = lineOf(t, ui.cell.row); openTableMax(t.id); return;
    }
    if (ev.target.classList.contains("cancel-cell")) { const tid = ui.cell?.tableId; ui.cell = null; if (tid) openTableMax(tid); return; }
    if (ev.target.classList.contains("save-cell") && ui.cell) {
      const tid = ui.cell.tableId;
      await runBusy(ev.target, "保存单元格", async () => {
        await api.reviewTable(tid, { cellUpdates: [{ row: ui.cell.row, col: ui.cell.col, value: val("cellValue") }], reason: val("cellReason") });
        ui.cell = null; setDirty(false); await refresh(); setStatus("单元格已保存（含修订历史）"); openTableMax(tid);
      }); return;
    }
    if (ev.target.classList.contains("save")) {
      await runBusy(ev.target, "保存核对", async () => {
        await api.reviewCard(item.dataset.id, { audit: val("audit"), importance: val("importance") || null, note: val("note"), reason: val("reason") });
        setDirty(false); await refresh(); setStatus("已保存（含修订历史）");
      }); return;
    }
    if (ev.target.classList.contains("save-cols")) {
      const t = state.tables.find((x) => x.id === item.dataset.id);
      await runBusy(ev.target, "保存列设置", async () => {
        const columnUpdates = t.columns.map((_, i) => ({ index: i, unit: item.querySelector(`[data-col="${i}"][data-k="unit"]`).value, decision: item.querySelector(`[data-col="${i}"][data-k="decision"]`).value }));
        await api.reviewTable(t.id, { columnUpdates, note: val("note"), reason: val("reason") });
        setDirty(false); await refresh(); setStatus("列设置已保存"); openTableMax(t.id);
      }); return;
    }
    // ── 4C 操作 ──
    if (ev.target.id === "proto-save") {
      const p = currentProtocol();
      await runBusy(ev.target, "保存方案元信息", async () => {
        await api.editProtocol(p.id, { purpose: val("purpose"), criteria: val("criteria"), conditions: splitList(val("conditions")), unknowns: splitList(val("unknowns")), reason: val("reason") });
        setDirty(false); await refresh(); setStatus("方案元信息已保存（新快照）");
      }); return;
    }
    if (ev.target.classList.contains("tmpl-confirm")) {
      const tid = ev.target.closest(".tmpl").dataset.id;
      await runBusy(ev.target, "确认模板", async () => { await api.confirmTemplate(tid); setDirty(false); await refresh(); setStatus("模板已人工确认，可复用"); }); return;
    }
    if (ev.target.classList.contains("tmpl-use")) {
      const tid = ev.target.closest(".tmpl").dataset.id;
      const t = state.templates.find((x) => x.id === tid);
      await runBusy(ev.target, "按模板开始执行", async () => {
        const r = await api.startExecution({ topicId: ui.topicId || currentProtocol().topicId, protocolId: t.protocolId, protocolRevision: t.protocolRevision, templateId: tid });
        ui.executionId = r.executionId; ui.nav = "record"; ui.prepExtra = 0; setDirty(false); await refresh(); syncRoute(); setStatus("执行已创建：进入准备稿（固定模板所指方案版本）");
      }); return;
    }
    if (ev.target.id === "tmpl-create") {
      await runBusy(ev.target, "生成模板", async () => {
        await api.createTemplate({ protocolId: ui.protocolId, aiDraft: $("#tmpl-ai").checked });
        setDirty(false); await refresh(); setStatus("模板已生成（固定当前方案版本；AI 草稿须人工确认）");
      }); return;
    }
    if (ev.target.id === "prep-add") { ui.prepExtra += 1; renderRight(); return; }
    if (ev.target.classList.contains("prep-del")) { ev.target.closest(".preprow").remove(); return; }
    if (ev.target.id === "prep-save" || ev.target.id === "prep-confirm") {
      const confirm = ev.target.id === "prep-confirm";
      const rows = [];
      $$("#right-content .preprow").forEach((r) => {
        const after = r.querySelector('[data-pf="after"]').value.trim();
        if (!after) return;
        rows.push({ stepId: r.querySelector('[data-pf="stepId"]').value, field: r.querySelector('[data-pf="field"]').value, after, reason: r.querySelector('[data-pf="reason"]').value.trim() });
      });
      await runBusy(ev.target, confirm ? "确认快照" : "保存准备稿", async () => {
        await api.updatePreparation(ui.executionId, { adjustments: rows, notes: $("#prep-notes").value });
        if (!confirm) { ui.prepExtra = 0; setDirty(false); await refresh(); setStatus("准备稿已保存（未确认，不算数）"); return; }
        const r = await api.confirmPreparation(ui.executionId);
        ui.prepExtra = 0; setDirty(false); await refresh();
        setStatus(r.impactId ? "快照已确认：进入记录状态；已登记影响分析（含确定性时间传播）" : "快照已确认（无差异）：进入记录状态；实际开始请另行记录");
      }); return;
    }
    if (ev.target.id === "exec-begin") {
      await runBusy(ev.target, "记录实际开始", async () => {
        await api.appendEvent(ui.executionId, { kind: "start" });
        setDirty(false); await refresh(); setStatus("实际开始已记录（由人记录，非系统虚构）");
      }); return;
    }
    if (ev.target.id === "exec-saveas") {
      await runBusy(ev.target, "另存新方案", async () => {
        const r = await api.saveExecutionAsProtocol(ui.executionId, $("#saveas-name").value);
        ui.protocolId = r.protocolId; ui.nav = "protocol"; ui.viewRev = null; setDirty(false); await refresh();
        setStatus("已另存为新方案 r1（源方案未改动）");
      }); return;
    }
    if (ev.target.id === "exec-resume") {
      await runBusy(ev.target, "恢复执行", async () => {
        await api.resumeExecution(ui.executionId, $("#resume-decision").value);
        setDirty(false); await refresh(); setStatus("已恢复（人的决定已记录）");
      }); return;
    }
    if (ev.target.id === "exec-done") {
      await runBusy(ev.target, "结束执行", async () => { await api.completeExecution(ui.executionId); await refresh(); setStatus("执行已结束"); }); return;
    }
    if (ev.target.classList.contains("ev-edit")) { ui.editEventId = ev.target.closest(".evrow").dataset.evid; renderRight(); return; }
    if (ev.target.classList.contains("ev-cancel")) { ui.editEventId = null; renderRight(); return; }
    if (ev.target.classList.contains("ev-save")) {
      const evid = ev.target.closest(".celledit").dataset.evid;
      const durRaw = val("evDur");
      await runBusy(ev.target, "保存记录修订", async () => {
        await api.editEvent(ui.executionId, evid, {
          text: val("evText"),
          actual: { amount: val("evAmount"), ...(durRaw !== "" ? { durationMin: Number(durRaw) } : {}) },
          reason: val("evReason"),
        });
        ui.editEventId = null; setDirty(false); await refresh(); setStatus("记录已原位修订（留历史，不改源方案）");
      }); return;
    }
    if (ev.target.id === "ev-add") {
      const durRaw = $("#ev-dur").value;
      await runBusy(ev.target, "追加事件", async () => {
        await api.appendEvent(ui.executionId, {
          kind: $("#ev-kind").value, stepId: $("#ev-step").value || undefined, text: $("#ev-text").value,
          actual: { amount: $("#ev-amount").value, ...(durRaw !== "" ? { durationMin: Number(durRaw) } : {}) },
          backfilled: $("#ev-backfill").checked,
        });
        setDirty(false); await refresh(); setStatus("事件已追加");
      }); return;
    }
    if (ev.target.id === "meas-add") {
      await runBusy(ev.target, "记录测量", async () => {
        await api.addMeasurement({
          topicId: ui.topicId || currentExecution().topicId, sampleId: $("#meas-sample").value,
          sampleStateRevision: Number($("#meas-srev").value), value: $("#meas-value").value, unit: $("#meas-unit").value,
          method: $("#meas-method").value, instrument: $("#meas-instr").value, note: $("#meas-note").value,
        });
        setDirty(false); await refresh(); setStatus("测量已记录（固定样品状态版本）");
      }); return;
    }
    if (ev.target.classList.contains("meas-save")) {
      const before = state.measurements.find((m) => m.id === item.dataset.id);
      await runBusy(ev.target, "保存测量修订", async () => {
        await api.editMeasurement(item.dataset.id, { value: val("mValue"), unit: val("mUnit"), method: val("mMethod"), instrument: val("mInstr"), note: val("mNote"), reason: val("mReason") });
        const fields = [];
        if (before) { if (val("mValue") !== before.value) fields.push("value"); if (val("mUnit") !== before.unit) fields.push("unit"); if (val("mMethod") !== before.method) fields.push("method"); }
        setDirty(false); await refresh(); setStatus("测量已修订（留历史）");
        await noteChangeHits("measurement", item.dataset.id, fields);
      }); return;
    }
    if (ev.target.id === "ocr-ai") {
      await runJob(ev.target, "AI 识别", async () => {
        const r = await api.runOcr(ui.assetId);
        const res = await pollJob(r.jobId, "手写识别");
        await refreshAfterJob(); setStatus(`识别完成：${res.created} 条草稿（须人工确认）`);
      }); return;
    }
    if (ev.target.id === "ocr-manual-add") {
      const fields = {};
      for (const line of $("#ocr-fields").value.split(/\n/)) { const i = line.indexOf("="); if (i > 0) fields[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
      await runBusy(ev.target, "保存转录", async () => {
        await api.manualOcr(ui.assetId, { rawText: $("#ocr-raw").value, fields, unknowns: splitList($("#ocr-unknowns").value) });
        setDirty(false); await refresh(); setStatus("人工转录草稿已保存（manual）");
      }); return;
    }
    if (ev.target.classList.contains("ocr-confirm")) {
      const fields = {};
      item.querySelectorAll("[data-ofkey]").forEach((inp) => { fields[inp.dataset.ofkey] = inp.value; });
      const nk = val("oNewKey").trim(); if (nk) fields[nk] = val("oNewVal");
      await runBusy(ev.target, "确认 OCR", async () => {
        await api.confirmOcr(item.dataset.id, { rawText: val("oRaw"), fields, reason: val("oReason") });
        setDirty(false); await refresh(); setStatus("OCR 记录已人工确认（修订留历史）");
      }); return;
    }
  } catch (e) { const h = humanError(e); setError("mid", { panel: "mid", message: h.message, detail: h.detail, retry: null }); }
});
function lineOf(t, ri) {
  const lines = currentAsset().text.split(/\r?\n/).filter((l) => l.trim() !== "");
  return (lines[ri + 1] ?? "").trim() || null;
}
const splitList = (s) => String(s ?? "").split(/[,，]/).map((x) => x.trim()).filter(Boolean);
document.addEventListener("click", (ev) => {
  const t = ev.target;
  if (!t.closest?.("#tools-area, #create-area #smp-create")) return;
  const imgEl = t.closest?.(".material[data-aid]");
  if (imgEl) {
    if (!guardLeave()) return;
    ui.assetId = imgEl.dataset.aid; ui.executionId = null; ui.highlight = null; renderAll(); return;
  }
  if (t.id === "smp-create") {
    runBusy(t, "创建样品", async () => {
      if (!ui.topicId) throw new Error("请先选择/创建课题");
      const executionId = $("#smp-execution")?.value;
      if (!executionId) throw new Error("请先选择样品的来源执行。");
      const result = await api.createSample({
        topicId: ui.topicId, executionId,
        shortName: $("#smp-short").value, displayName: $("#smp-display").value,
        amount: { value: $("#smp-value").value || "未记录", unit: $("#smp-unit").value, estimated: $("#smp-est").checked },
        handling: $("#smp-handling").value, use: $("#smp-use").value, location: $("#smp-location").value, storageConditions: $("#smp-storage").value,
        occurredAt: $("#smp-time").value ? new Date($("#smp-time").value).toISOString() : undefined,
      });
      ui.createOpen = false; setDirty(false); await refresh(); activateNav("sample", { id: result.sampleId }); setStatus("样品已创建");
    }); return;
  }
  if (t.classList.contains("smp-rename")) {
    const item = t.closest(".smp");
    runBusy(t, "样品改名", async () => {
      await api.renameSample(item.dataset.id, item.querySelector('[data-field="smpName"]').value);
      await refresh(); setStatus("显示名已改（短号与引用不变）");
    }); return;
  }
  if (t.classList.contains("smp-state")) {
    const item = t.closest(".smp");
    const v = (f) => item.querySelector(`[data-field="${f}"]`)?.value ?? "";
    runBusy(t, "追加样品状态", async () => {
      await api.addSampleState(item.dataset.id, {
        amount: { value: v("stValue"), unit: v("stUnit"), estimated: item.querySelector('[data-field="stEst"]').checked },
        handling: v("stHandling"), use: v("stUse"), note: v("stNote"), location: v("stLocation"),
      });
      await refresh(); setStatus("样品状态已追加（历史不改写）");
    }); return;
  }
  if (t.id === "img-import") {
    runBusy(t, "归档原图", async () => {
      const file = $("#img-file").files?.[0];
      if (!file) throw new Error("请先选择图片文件");
      const dataUrl = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(new Error("读取图片失败")); fr.readAsDataURL(file); });
      const r = await api.importImage(file.name, dataUrl, ui.topicId || undefined);
      ui.assetId = r.assetId; ui.executionId = null; await refresh(); setStatus("原图已归档（可选择 AI 识别或人工转录）");
    }); return;
  }
  if (t.id === "map-create") {
    runBusy(t, "添加映射", async () => {
      await api.createMapping($("#map-original").value, $("#map-mapped").value, $("#map-basis").value, ui.topicId || undefined);
      await refresh(); setStatus("映射已添加（原名保留，依据必填）");
    }); return;
  }
  if (t.id === "cmp-create") {
    runBusy(t, "固定快照比较", async () => {
      const cardIds = [...$$(".cmp-card")].filter((x) => x.checked).map((x) => x.value);
      if (!cardIds.length) throw new Error("请先勾选已确认证据卡。");
      await api.createComparison({ topicId: ui.topicId, cardIds, filters: splitList($("#cmp-filters").value), conversions: splitList($("#cmp-conversions").value), exclusions: splitList($("#cmp-exclusions").value) });
      await refresh(); setStatus("比较快照已固定（追加式，不覆盖旧结论）");
    }); return;
  }
  if (t.classList.contains("cmp-again")) {
    runBusy(t, "重新比较", async () => {
      const cmp = state.comparisons.find((c) => c.id === t.dataset.id);
      const cardIds = [...new Set(cmp.groups.flatMap((g) => g.entries.map((e) => e.cardId)))];
      await api.createComparison({ topicId: cmp.topicId, subquestionId: cmp.subquestionId, cardIds, filters: cmp.snapshot.filters, conversions: cmp.snapshot.conversions, exclusions: cmp.snapshot.exclusions });
      await refresh(); setStatus("已按当前卡版本生成新快照（旧快照保留）");
    });
  }
});
function openHistory(obj) {
  if (!obj) return;
  $("#drawer-title").textContent = "修订历史";
  $("#drawer-meta").textContent = `当前第${obj.revision}版 · 共 ${obj.history.length} 条`;
  $("#drawer-body").innerHTML = obj.history.length === 0 ? `<p class="hint">暂无修订记录。</p>`
    : `<table class="grid"><thead><tr><th>版本</th><th>字段</th><th>前</th><th>后</th><th>原因</th><th>时间</th></tr></thead><tbody>${
        obj.history.slice().reverse().map((h) => `<tr><td>${h.revision}</td><td>${esc(h.field)}</td><td class="raw">${esc(h.before)}</td><td class="raw">${esc(h.after)}</td><td>${esc(h.reason)}</td><td>${esc(fmtTime(h.at))}</td></tr>`).join("")
      }</tbody></table>`;
  openDialog($("#drawer"), "#drawer-close");
}
$("#drawer-close").addEventListener("click", () => closeDialog($("#drawer")));
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  let closed = false;
  if (isDialogOpen($("#drawer"))) { closeDialog($("#drawer")); closed = true; }
  if (isDialogOpen($("#navdrawer"))) { closeNavDrawer(); closed = true; }
  if ($("#table-max")) { closeTableMax(); closed = true; }
  if (closed) e.preventDefault();
});
window.addEventListener("beforeunload", (e) => { if (ui.dirty) { e.preventDefault(); e.returnValue = ""; } });

async function refreshAiState() {
  if (DISPLAY_CFG && !exerciseStarted) {
    window.__LOCUS_MODEL_STATUS__ = "展示版可查阅已保存的结果。";
    window.LocusSettings?.refresh();
    if (DISPLAY_CFG.siteAi) {
      const response = await fetch("/functions/v1/app/site-ai/status", { signal: AbortSignal.timeout(4000) });
      const data = response.ok ? await response.json() : {};
      window.__LOCUS_MODEL_STATUS__ = data.configured
        ? "公开样本提问由站点模型回答。"
        : "站点模型暂未启用，可查看预存对话。";
      window.LocusSettings?.refresh();
    }
    return;
  }
  const config = await api.aiStatus();
  const text = config.configured ? `已配置 · ${config.model}` : "模型未配置";
  window.__LOCUS_MODEL_STATUS__ = text;
  window.LocusSettings?.refresh();
  const panel = $("#ai-state-2");
  if (!panel) return;
  panel.textContent = config.configured ? text : "填写接口地址、模型和 API Key。";
  if (config.configured) {
    if (!$("#ai-base").value) $("#ai-base").value = config.baseUrl;
    if (!$("#ai-model").value) $("#ai-model").value = config.model;
    if (!$("#ai-timeout").value && config.timeoutMs) $("#ai-timeout").value = Math.round(config.timeoutMs / 1000);
  }
}
$("#ai-save")?.addEventListener("click", async (ev) => {
  const btn = ev.target, old = btn.textContent;
  btn.disabled = true; btn.setAttribute("aria-busy", "true"); btn.textContent = "处理中…"; $("#ai-msg").textContent = "";
  try {
    const secs = Number($("#ai-timeout").value);
    const timeoutMs = Number.isFinite(secs) && secs > 0 ? secs * 1000 : undefined;
    const s = await api.setAiConfig($("#ai-base").value, $("#ai-model").value, $("#ai-key").value, timeoutMs);
    $("#ai-key").value = "";
    if (s.configured) { $("#ai-msg").textContent = `已保存 · ${s.model}`; setStatus(`AI 已配置 · ${s.model}`); }
    else { $("#ai-msg").textContent = "配置不完整：需要地址 / 模型 / Key 三项。"; }
    await refreshAiState();
  } catch (e) { const h = humanError(e); $("#ai-msg").textContent = `保存失败：${h.message}`; }
  finally { btn.disabled = false; btn.removeAttribute("aria-busy"); btn.textContent = old; }
});
$("#ai-clear")?.addEventListener("click", async (ev) => {
  const btn = ev.currentTarget;
  btn.disabled = true;
  try {
    await api.clearAiConfig();
    $("#ai-models-list").hidden = true;
    for (const id of ["ai-base", "ai-model", "ai-key", "ai-timeout"]) $("#" + id).value = "";
    await refreshAiState();
    $("#ai-msg").textContent = "配置已清除。";
  } catch (e) {
    $("#ai-msg").textContent = "清除失败：" + humanError(e).message;
  } finally { btn.disabled = false; }
});
$("#ai-test")?.addEventListener("click", (ev) => {
  const btn = ev.target, old = btn.textContent;
  btn.disabled = true; btn.setAttribute("aria-busy", "true"); btn.textContent = "测试中…"; $("#ai-msg").textContent = "";
  api.aiTest()
    .then((r) => { $("#ai-msg").textContent = (r.ok ? "✓ " : "✗ ") + r.message; })
    .catch((e) => { $("#ai-msg").textContent = "测试失败：" + (e.status === 400 ? "未配置（先保存再测）" : String(e.message ?? e)); })
    .finally(() => { btn.disabled = false; btn.removeAttribute("aria-busy"); btn.textContent = old; });
});
$("#ai-models")?.addEventListener("click", (ev) => {
  const btn = ev.target, old = btn.textContent;
  const box = $("#ai-models-list");
  btn.disabled = true; btn.textContent = "检测中…"; $("#ai-msg").textContent = "";
  api.listAiModels()
    .then((r) => {
      $("#ai-msg").textContent = (r.ok ? "✓ " : "✗ ") + r.message;
      if (r.ok && r.models.length) {
        box.innerHTML = `<div class="hint">可用模型（点选填入）：</div>${r.models.map((m) => `<button type="button" class="moption" data-model="${esc(m)}">${esc(m)}</button>`).join("")}`;
        box.hidden = false;
      } else { box.hidden = true; }
    })
    .catch((e) => { $("#ai-msg").textContent = "检测失败：" + (e.status === 400 ? "未配置（先保存再测）" : String(e.message ?? e)); box.hidden = true; })
    .finally(() => { btn.disabled = false; btn.textContent = old; });
});
// 点选可用模型 → 填入模型名输入框（不自动保存）。
$("#ai-models-list")?.addEventListener("click", (ev) => {
  const b = ev.target.closest(".moption");
  if (!b) return;
  $("#ai-model").value = b.dataset.model;
  $("#ai-msg").textContent = `已填入模型名：${b.dataset.model}（点「保存配置」生效）`;
});

// 领域知识积累 / 数据处理与分析 两页的渲染与事件（拆分到 lib/pages/*，行为不变）。
bindKnowledge({
  openReview: (id) => activateNav("knowledge", { id }), saveUi, renderCreateArea,
  syncState: async () => { state = await api.getState(); },
  getState: () => state, ui, api, $, $$, refresh, refreshAfterJob, renderAll, renderShell, renderMiddle, renderRight,
  setStatus, setError, setDirty, humanError, runBusy, runJob, notify, pollJob, noteChangeHits, clearAllErrors,
});
function updateLibraryRows() {
  const list = $("#library-evidence-list");
  if (list) list.innerHTML = libraryResultsHtml(state, ui, libraryRows(state, ui.topicId));
}
document.addEventListener("input", (ev) => {
  if (ev.target.id === "library-search") { ui.libraryQuery = ev.target.value; updateLibraryRows(); }
  if (ev.target.id === "chat-text" && currentChat()) (ui.chatDrafts ??= {})[ui.chatId] = ev.target.value;
});
document.addEventListener("change", (ev) => {
  if (ev.target.id === "library-paper") {
    ui.libraryPaper = ev.target.value;
    $$("[data-literature-fruit]").forEach((fruit) => fruit.setAttribute("aria-pressed", String(fruit.dataset.literatureFruit === ui.libraryPaper)));
    $(".app").classList.add("mode-workbench-landing");
    renderSectionNavigation();
    updateLibraryRows(); renderRight();
  }
});
document.addEventListener("toggle", (ev) => {
  const id = ev.target.dataset?.analysisContext;
  if (id && ev.target.isConnected) ui.openAnalysisMap = ev.target.open ? id : null;
}, true);
document.addEventListener("keydown", (ev) => {
  if (ev.target.id === "chat-text" && ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault(); $("#chat-send")?.click();
  }
});
document.addEventListener("click", (ev) => {
  const b = ev.target.closest?.("button, a[data-record-samples]");
  if (!b) return;
  if (ui.nav === "protocol" && b.dataset.showProtocol) {
    const p = currentProtocol(), demo = p && showcaseProtocol(p);
    if (demo) {
      ui.viewRev = b.dataset.showProtocol === "changed" ? demo.revision.revision : p.revision;
      renderMiddle(); renderRight();
      $(".locus-impact button")?.focus({ preventScroll: true });
    }
  }
  if (ui.nav === "library" && b.dataset.libraryPick) {
    const card = libraryRows(state, ui.topicId).find((row) => row.key === b.dataset.libraryPick);
    if (card) workbenchDialog("知识卡 · 查阅", libraryDetailsHtml(card));
    return;
  }
  if (ui.nav === "library" && b.dataset.libraryTopic) {
    switchTopic(b.dataset.libraryTopic);
    activateNav("library");
    return;
  }
  if (["literature", "library"].includes(ui.nav) && b.hasAttribute("data-tree-page")) {
    ui.libraryTreePage = Number(b.dataset.treePage);
    renderMiddle(); return;
  }
  if (ui.nav === "library" && b.dataset.literatureCategory) {
    const kind = b.dataset.literatureCategory;
    ui.libraryCategory = ui.libraryCategory === kind ? "" : kind;
    $$("[data-literature-category]").forEach((fruit) =>
      fruit.setAttribute("aria-pressed", String(fruit.dataset.literatureCategory === ui.libraryCategory)));
    previewTreePaper(ev);
    updateLibraryRows();
    if (ui.libraryCategory) $("#library-evidence-list [data-category-match=true]")?.scrollIntoView({ block: "nearest" });
  }
  if (ui.nav === "chat" && b.hasAttribute("data-new-chat")) {
    openChatContext();
    return;
  }
  if (ui.nav === "chat" && b.hasAttribute("data-chat-list")) {
    ui.chatList = true; activateNav("chat");
  }
  if (ui.nav === "chat" && b.hasAttribute("data-chat-context")) {
    openChatContext(currentChat());
  }
  if (ui.nav === "chat" && b.hasAttribute("data-chat-cite")) {
    ui.chatCite = { id: b.dataset.mid, index: Number(b.dataset.chatCite) };
    renderRight();
    if (innerWidth < 920) $("#right-title").scrollIntoView({ block: "start" });
  }
  if (ui.nav === "chat" && b.hasAttribute("data-chat-close")) {
    ui.chatCite = null; ui.chatScopeOpen = false; renderRight();
    const button = $("[data-chat-context]");
    button?.setAttribute("aria-pressed", "false"); button?.focus({ preventScroll: true });
  }
  if (b.dataset.scanPage) {
    const page = Number(b.parentElement.querySelector("input").value);
    void runBusy(b, "识别扫描页", async () => {
      const result = await api.scanPage(b.dataset.scanPage, page);
      if (result.attachmentId) ui.attId = result.attachmentId;
      setDirty(false);
      await refresh();
      setStatus("扫描页转录已归档，可打开 PDF 原页核对。");
    });
    return;
  }
  if (b.hasAttribute("data-record-sample-back")) { ui.recordSampleFocus = null; renderRight(); return; }
  if (b.hasAttribute("data-record-details")) {
    ui.recordDetails = ui.recordDetails === ui.executionId ? null : ui.executionId;
    renderRight();
    $("[data-record-details]")?.focus({ preventScroll: true });
    return;
  }
  if (b.hasAttribute("data-record-samples")) {
    if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    ev.preventDefault();
    activateNav("experiments", { id: "sample" });
    return;
  }
  if (b.hasAttribute("data-execution-table-upload")) {
    if (!ui.createOpen) ui.createOpen = true;
    renderCreateArea();
    const picker = $("#data-file");
    if (picker) {
      picker.closest("details").open = true;
      picker.closest("[data-file-picker]").scrollIntoView({ block: "nearest" });
      picker.focus();
    }
    return;
  }
  if (b.hasAttribute("data-kernel-row")) openTableMax(b.dataset.tableId, Number(b.dataset.kernelRow));
  if (b.matches("#workbench-dialog .tbl-open")) openTableMax(b.dataset.tid);
});

bindRecordForm({ api, ui, getState: () => state, syncState: async () => { state = await api.getState(); }, renderMiddle, renderRight, pollJob, humanError, setDirty });
bindAnalysis({
  async openCreatedTask(id) {
    ui.createOpen = false; setDirty(false); await refresh();
    activateNav("analysis", { id, guard: false });
  },
  getState: () => state, ui, api, $, $$, refresh, refreshAfterJob, renderAll, renderShell, renderMiddle, renderRight,
  syncState: async () => { state = await api.getState(); }, notifyAction: showActionNotice,
  setStatus, setError, setDirty, humanError, runBusy, runJob, notify, pollJob, noteChangeHits, clearAllErrors,
});

const aiWork = $("#ai-work-status");
const aiWorkLabels = {
  literature_extract: "提取文献", knowledge_extract: "提取知识卡", knowledge_struct: "整理知识卡",
  protocol_parse: "解析实验方案", record_form: "生成记录字段", record_map: "匹配记录字段",
  handwriting_ocr: "识别手写记录", impact_assess: "评估变更影响", pause_assist: "整理执行建议",
  analysis_recommend: "推荐分析方法", analysis_script: "准备分析脚本", analysis_summarize: "汇总分析结果",
  context_chat: "回答上下文问题", database_rows: "生成入库草稿",
};
let siteChatRunning = 0;
let aiWorkPending = false;
async function refreshAiWork() {
  if (!aiWork || aiWorkPending || document.hidden) return;
  aiWorkPending = true;
  try {
    const tasks = DISPLAY_CFG && !exerciseStarted
      ? Array.from({ length: siteChatRunning }, () => ({ task: "context_chat" }))
      : (await api.activeAiTasks()).tasks;
    const counts = new Map();
    for (const { task } of tasks) counts.set(task, (counts.get(task) ?? 0) + 1);
    aiWork.toggleAttribute("data-running", tasks.length > 0);
    aiWork.querySelector("[data-ai-work-label]").textContent = tasks.length ? "助手任务 · " + tasks.length + " 项运行中" : "助手任务";
    aiWork.querySelector("[data-ai-work-empty]").hidden = tasks.length > 0;
    aiWork.querySelector("[data-ai-work-empty]").textContent = "当前没有运行中的 助手任务。";
    const list = aiWork.querySelector("[data-ai-work-list]");
    list.hidden = !tasks.length;
    list.replaceChildren(...[...counts].map(([task, count]) => {
      const item = document.createElement("li");
      item.textContent = (aiWorkLabels[task] ?? "处理科研任务") + (count > 1 ? " × " + count : "");
      return item;
    }));
  } catch {
    aiWork.removeAttribute("data-running");
    aiWork.querySelector("[data-ai-work-label]").textContent = "助手任务";
    aiWork.querySelector("[data-ai-work-list]").hidden = true;
    const empty = aiWork.querySelector("[data-ai-work-empty]");
    empty.hidden = false;
    empty.textContent = "暂时无法获取任务状态。";
  } finally { aiWorkPending = false; }
}
aiWork?.addEventListener("toggle", () => { if (aiWork.open) void refreshAiWork(); });
window.addEventListener("locus-site-ai-work", (event) => {
  siteChatRunning = Math.max(0, siteChatRunning + event.detail);
  void refreshAiWork();
});
document.addEventListener("visibilitychange", refreshAiWork);
setInterval(refreshAiWork, 1200);
document.addEventListener("click", (ev) => {
  if (ev.target.id !== "boot-retry") return;
  ev.target.disabled = true;
  init();
});

init();
