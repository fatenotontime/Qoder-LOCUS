// LOCUS 设置折扇 · 公开版（独立交接组件）
// 几何与交互取自《设置页折扇_原型.html》v2；公开版内容差异以施工手册 C 为准：
//   - 外观 = 动效 / 疏密 / 字号；模型 = 只读状态 + 「结果为预生成」；关于 = 构建注入版本
//   - 自带 Esc / 遮罩 / Tab 焦点限制 / 关闭归还焦点 / 快速开合取消过期关窗计时
// 主题门控（手册 C.3）：只在「展示模式」固定暖色（paper）。
//   - 展示模式 = 公开展示构建注入 window.__LOCUS_DISPLAY__（对象）；此时置 data-theme=paper 并移除 body.theme-tech。
//   - 常规模式（无该对象）= 本地 / trial / 个人模式：不读不写 locus.theme.v1，不动 data-theme，
//     不删 theme-tech；冷色切换与既有入口照常可用。
// 公共接线（左栏入口按钮、窄屏卷目入口、旧 AI 面板删除）由 D 负责，见同目录 README.md。

const KEY = {
  motion: "locus.motion.v1",
  density: "locus.density.v1",
  fontsize: "locus.fontsize.v1",
};

const DEFAULT_CONFIG = {
  entrySelector: "#settings-open",
  adoptLegacyEntry: false, // 过渡期可设 true 复用尚未改名的 #ai-open（需同时移除旧监听）
  forcePaper: "auto", // "auto"＝仅展示模式固定暖色；true＝始终固定；false＝从不固定
  defaultTab: "appearance",
  version: null, // string 或 () => string；留空则读 window.__LOCUS_BUILD__ / meta
  beforeOpen: null, // () => void，用于先关闭卷目抽屉等
};

const G = { P: { x: 92, y: 708 }, N: 15, T0: 2.5, T1: 97.5, R: 690, R_SILK: 676, R_IN: 149, BOX: 800 };
const rad = (d) => (d * Math.PI) / 180;
const pt = (deg, r) => ({
  x: +(G.P.x + r * Math.cos(rad(deg))).toFixed(2),
  y: +(G.P.y - r * Math.sin(rad(deg))).toFixed(2),
});
const ribDeg = (i) => G.T0 + ((G.T1 - G.T0) * i) / (G.N - 1);
const TABS = [
  ["appearance", "外观"],
  ["models", "模型配置"],
  ["about", "关于"],
];

const state = { open: false, closing: false, timer: 0, lastFocus: null, tab: "appearance", modelDirty: false, providerBase: "" };
let cfg = { ...DEFAULT_CONFIG };
let aside = null;
let scrim = null;
let entry = null;
let initialized = false;

const read = (k) => {
  try { return localStorage.getItem(k); } catch { return null; }
};
const write = (k, v) => {
  try { localStorage.setItem(k, v); } catch { /* 忽略 */ }
};

// ── 外观偏好：动效 / 疏密 / 字号（v2 的键与状态） ─────────
function osReduced() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}
function storedMotion() {
  const v = read(KEY.motion);
  return v === "system" || v === "full" || v === "reduced" ? v : null;
}
function isReduced() {
  const v = storedMotion();
  if (v === "reduced") return true;
  if (v === "full") return false;
  return osReduced();
}
function storedDensity() {
  return read(KEY.density) === "compact" ? "compact" : "loose";
}
function storedFontsize() {
  const v = read(KEY.fontsize);
  return v === "sm" || v === "lg" ? v : "md";
}
function applyPreferences() {
  const html = document.documentElement;
  html.dataset.motion = isReduced() ? "reduced" : "full";
  html.dataset.density = storedDensity();
  html.dataset.fontsize = storedFontsize();
}
function syncAppearanceUi() {
  if (!aside) return;
  const sw = aside.querySelector("[data-motion-switch]");
  const hint = aside.querySelector("[data-motion-hint]");
  const reduced = isReduced();
  if (sw) sw.setAttribute("aria-checked", reduced ? "false" : "true");
  if (hint) {
    const v = storedMotion();
    hint.textContent = v === null ? "跟随系统" : v === "reduced" ? "已关闭" : "已开启";
  }
  aside.querySelectorAll("[data-density-seg] button").forEach((b) => {
    b.setAttribute("aria-pressed", b.dataset.v === storedDensity() ? "true" : "false");
  });
  aside.querySelectorAll("[data-fontsize-seg] button").forEach((b) => {
    b.setAttribute("aria-pressed", b.dataset.v === storedFontsize() ? "true" : "false");
  });
}

// ── 构建注入的版本与只读模型状态 ─────────────────────────
function buildInfo() {
  if (typeof cfg.version === "function") return { version: String(cfg.version() ?? "") };
  if (typeof cfg.version === "string" && cfg.version) return { version: cfg.version };
  const b = window.__LOCUS_BUILD__;
  if (b && typeof b === "object") {
    return { version: b.version ? String(b.version) : "", commit: b.commit ? String(b.commit) : "" };
  }
  const meta = document.querySelector('meta[name="locus-build-version"]');
  if (meta?.content) return { version: meta.content };
  const ds = document.documentElement.dataset.buildVersion;
  if (ds) return { version: ds };
  return {};
}
function syncAbout() {
  if (!aside) return;
  const el = aside.querySelector("[data-build-version]");
  if (!el) return;
  const info = buildInfo();
  const commit = info.commit ? ` · ${String(info.commit).slice(0, 7)}` : "";
  el.textContent = info.version ? info.version + commit : "—";
}
function syncModelStatus() {
  const el = aside?.querySelector("[data-model-status]");
  if (el) el.textContent = window.__LOCUS_MODEL_STATUS__ || "正在读取模型状态…";
}

// ── 主题门控：展示模式 vs 常规模式 ───────────────────────
// 展示模式由公开展示构建注入 window.__LOCUS_DISPLAY__（对象）标识；常规模式无此对象。
function isDisplayMode() {
  const d = window.__LOCUS_DISPLAY__;
  return !!d && typeof d === "object";
}
const isManagedModel = () => window.__LOCUS_SITE_PROXY__ === true;
function modelPanelHtml() {
  if (isManagedModel()) return '<p class="fan-note">本站使用服务端模型设置。</p><p class="fan-note-strong" data-model-status></p>';
  if (isDisplayMode()) return '<p class="fan-note-strong" data-model-status></p>';
  return "";
}
function shouldForcePaper() {
  if (cfg.forcePaper === true) return true; // 显式强制（开发/预览可用）
  if (cfg.forcePaper === false) return false; // 显式关闭
  return isDisplayMode(); // "auto"：只在展示模式固定暖色
}
// 仅展示模式调用：置 data-theme=paper 并移除 body.theme-tech。不读也不写任何主题存储键。
function applyDisplayTheme() {
  if (document.documentElement.dataset.theme !== "paper") {
    document.documentElement.dataset.theme = "paper";
  }
  document.body?.classList.remove("theme-tech");
}

// ── 折扇几何（箱体 800） ─────────────────────────────────
const FAN_GLYPH_SVG =
  '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true" focusable="false">' +
  '<path d="M2.2 14 L13.6 9.6 M2.2 14 L10.2 3.4 M2.2 14 L3.4 2.6 M13.6 9.6 A11.6 11.6 0 0 0 10.2 3.4 M10.2 3.4 A11.6 11.6 0 0 0 3.4 2.6" stroke-width="1.2"/>' +
  '<circle cx="2.2" cy="14" r="1.1" fill="currentColor" stroke="none"/></svg>';

function fanShellHtml() {
  return `
  <div class="fan-art-wrap">
    <svg class="fan-art fan-ribs-svg" viewBox="0 0 800 800" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="locus-fan-rib-grad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" class="rib-a"/><stop offset="1" class="rib-b"/>
        </linearGradient>
      </defs>
      <g class="fan-ribs" data-fan-ribs></g>
      <g class="fan-rivet"><circle class="ring" cx="92" cy="708" r="8.5"/><circle class="core" cx="92" cy="708" r="4.4"/></g>
    </svg>
    <svg class="fan-silk-svg fan-art" viewBox="0 0 800 800" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id="locus-fan-silk-grad" gradientUnits="userSpaceOnUse" cx="92" cy="708" r="676">
          <stop offset=".22" class="silk-b"/><stop offset="1" class="silk-a"/>
        </radialGradient>
        <radialGradient id="locus-fan-ink-wash" cx="50%" cy="50%" r="50%">
          <stop offset="0" class="ink-a"/><stop offset="1" class="ink-b"/>
        </radialGradient>
        <filter id="locus-fan-fiber" x="-10%" y="-10%" width="120%" height="120%">
          <feTurbulence type="fractalNoise" baseFrequency=".72" numOctaves="2" seed="9" result="noise"/>
          <feColorMatrix in="noise" type="saturate" values="0" result="mono"/>
          <feComponentTransfer in="mono" result="faint"><feFuncA type="linear" slope=".055"/></feComponentTransfer>
          <feComposite in="faint" in2="SourceGraphic" operator="in" result="grain"/>
          <feBlend in="SourceGraphic" in2="grain" mode="multiply"/>
        </filter>
        <filter id="locus-fan-fold-soft" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="1.25"/>
        </filter>
        <clipPath id="locus-fan-silk-clip"><path data-fan-clip/></clipPath>
      </defs>
      <g class="fan-silk" data-fan-silk></g>
    </svg>
  </div>
  <div class="fan-ui">
    <section class="fan-content">
      <div class="fan-head" data-layout-y="555">
        <strong class="fan-title" id="settings-fan-title">设置</strong>
        <button class="fan-close" type="button" data-fan-close aria-label="合拢设置">合拢</button>
      </div>
      <nav class="fan-tabs" aria-label="设置分区" data-layout-y="510">
        ${TABS.map(([key, label]) => `<button type="button" data-fan-tab="${key}">${label}</button>`).join("")}
      </nav>
      <div class="fan-body">
        <section class="fan-panel" data-fan-panel="appearance">
          <div class="fan-field" data-layout-row>
            <span class="fan-label">动画效果<span class="f-hint" data-motion-hint>跟随系统</span></span>
            <button class="switch" type="button" role="switch" aria-checked="true" aria-label="动画效果" data-motion-switch></button>
          </div>
          <div class="fan-field" data-layout-row>
            <span class="fan-label">疏密</span>
            <span class="seg" data-density-seg>
              <button type="button" data-v="loose">宽松</button>
              <button type="button" data-v="compact">紧凑</button>
            </span>
          </div>
          <div class="fan-field" data-layout-row>
            <span class="fan-label">字号</span>
            <span class="seg" data-fontsize-seg>
              <button type="button" data-v="sm">小</button>
              <button type="button" data-v="md">中</button>
              <button type="button" data-v="lg">大</button>
            </span>
          </div>
        </section>
        <section class="fan-panel" data-fan-panel="models" hidden>${modelPanelHtml()}</section>
        <section class="fan-panel" data-fan-panel="about" hidden>
          <div class="fan-about-info" data-layout-y="350"><span>版本</span><strong data-build-version>—</strong></div>
          <div class="fan-about-info" data-layout-y="305"><span>数据</span><strong>${isDisplayMode() ? "预生成 · 只读" : "当前工作区"}</strong></div>
          <div class="fan-field" data-layout-row>
            <span class="fan-label">构建信息</span>
            <button class="fan-text-button" type="button" data-copy-build>复制</button>
          </div>
        </section>
      </div>
      <button class="fan-seal" type="button" data-fan-save aria-label="保存并合拢">保存</button>
    </section>
  </div>`;
}

function buildFanArt() {
  const ribs = aside.querySelector("[data-fan-ribs]");
  ribs.innerHTML = Array.from({ length: G.N }, (_, i) => {
    const d = ribDeg(i);
    const guard = i === 0 || i === G.N - 1;
    const r = guard ? G.R_SILK - 3 : G.R_SILK - 10;
    const b = guard ? 5.4 : 1.45;
    const tip = pt(d, r);
    const inn = pt(d, 12);
    const nx = Math.sin(rad(d));
    const ny = Math.cos(rad(d));
    const tl = { x: tip.x + nx * b, y: tip.y + ny * b };
    const tr = { x: tip.x - nx * b, y: tip.y - ny * b };
    const il = { x: inn.x + nx * 1.1, y: inn.y + ny * 1.1 };
    const ir = { x: inn.x - nx * 1.1, y: inn.y - ny * 1.1 };
    const rank = G.N - 1 - i;
    return `<g class="fan-rib${guard ? " is-guard" : ""}" style="--fold:${(-(G.T1 - d)).toFixed(1)}deg;--k:${rank}">` +
      `<path class="rib-blade" d="M${il.x},${il.y} L${tl.x},${tl.y} L${tr.x},${tr.y} L${ir.x},${ir.y} Z"/>` +
      `<path class="rib-hi" d="M${pt(d, 24).x},${pt(d, 24).y} L${pt(d, r - 5).x},${pt(d, r - 5).y}"/></g>`;
  }).join("");

  const silk = aside.querySelector("[data-fan-silk]");
  const a = pt(G.T0, G.R_SILK);
  const b = pt(G.T1, G.R_SILK);
  const c = pt(G.T1, G.R_IN);
  const e = pt(G.T0, G.R_IN);
  const ring = `M${e.x},${e.y} L${a.x},${a.y} A${G.R_SILK},${G.R_SILK} 0 0 0 ${b.x},${b.y} L${c.x},${c.y} A${G.R_IN},${G.R_IN} 0 0 1 ${e.x},${e.y} Z`;
  aside.querySelector("[data-fan-clip]").setAttribute("d", ring);

  const panels = Array.from({ length: G.N - 1 }, (_, i) => {
    const d0 = ribDeg(i);
    const d1 = ribDeg(i + 1);
    const o0 = pt(d0, G.R_SILK);
    const o1 = pt(d1, G.R_SILK);
    const n0 = pt(d0, G.R_IN);
    const n1 = pt(d1, G.R_IN);
    const d = `M${n0.x},${n0.y} L${o0.x},${o0.y} A${G.R_SILK},${G.R_SILK} 0 0 0 ${o1.x},${o1.y} L${n1.x},${n1.y} A${G.R_IN},${G.R_IN} 0 0 1 ${n0.x},${n0.y} Z`;
    return `<path class="silk-panel${i % 2 ? " is-dark" : ""}" d="${d}"/>`;
  }).join("");
  const folds = Array.from({ length: G.N }, (_, i) => {
    const d = ribDeg(i);
    return `M${pt(d, G.R_IN).x},${pt(d, G.R_IN).y} L${pt(d, G.R_SILK - 4).x},${pt(d, G.R_SILK - 4).y}`;
  }).join(" ");
  const wash = pt(16, G.R_SILK - 26);
  const guards = [G.T0, G.T1].map((d) =>
    `<path class="guard-edge" d="M${pt(d, G.R_IN).x},${pt(d, G.R_IN).y} L${pt(d, G.R_SILK - 3).x},${pt(d, G.R_SILK - 3).y}"/>`
  ).join("");
  silk.innerHTML =
    `<path class="silk" d="${ring}"/>` +
    panels +
    `<path class="fiber" d="${ring}" filter="url(#locus-fan-fiber)"/>` +
    `<path class="fold-soft" d="${folds}" filter="url(#locus-fan-fold-soft)"/>` +
    `<path class="fold-line" d="${folds}"/>` +
    `<path class="edge" d="M${a.x},${a.y} A${G.R_SILK},${G.R_SILK} 0 0 0 ${b.x},${b.y}"/>` +
    `<path class="edge2" d="M${e.x},${e.y} A${G.R_IN},${G.R_IN} 0 0 1 ${c.x},${c.y}"/>` +
    guards +
    `<g clip-path="url(#locus-fan-silk-clip)"><ellipse class="ink-wash" cx="${wash.x}" cy="${wash.y}" rx="126" ry="42" transform="rotate(-12 ${wash.x} ${wash.y})" fill="url(#locus-fan-ink-wash)"/></g>`;
}

function enhanceModelFields() {
  const config = aside?.querySelector("#aiconfig");
  if (!config) return;
  const base = config.querySelector("#ai-base");
  config.querySelectorAll(":scope > label").forEach((label) => {
    const input = label.querySelector("input");
    if (!input) return;
    const text = [...label.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
    const span = document.createElement("span");
    span.className = "fan-label";
    span.textContent = text?.textContent.trim() || "";
    label.textContent = "";
    label.className = "fan-field";
    label.dataset.layoutRow = "";
    label.append(span, input);
  });

  const provider = document.createElement("label");
  provider.className = "fan-field";
  provider.dataset.layoutRow = "";
  provider.innerHTML = `<span class="fan-label">服务商</span><select id="ai-provider" aria-label="模型服务商">
    <option value="openai">OpenAI 兼容</option>
    <option value="deepseek">DeepSeek</option>
    <option value="qwen">通义千问</option>
    <option value="custom">自定义</option>
  </select>`;
  config.prepend(provider);

  const temperature = document.createElement("label");
  temperature.className = "fan-field";
  temperature.dataset.layoutRow = "";
  temperature.innerHTML = `<span class="fan-label">温度<span class="f-hint">接口固定 0</span></span><span class="fan-range"><input id="ai-temperature" type="range" min="0" max="1" step="0.1" value="0" disabled aria-label="温度，当前接口固定为零"/><output>0</output></span>`;
  config.querySelector(".model-settings-actions")?.before(temperature);

  state.providerBase = base?.value || "";
  provider.querySelector("select").addEventListener("change", (ev) => {
    const option = ev.currentTarget.selectedOptions[0];
    const next = option?.dataset.base || "";
    if (base && next && (!base.value || base.value === state.providerBase)) {
      base.value = next;
      state.modelDirty = true;
    }
    state.providerBase = next || base?.value || "";
  });
  const optionBases = {
    openai: "https://api.openai.com/v1",
    deepseek: "https://api.deepseek.com/v1",
    qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  };
  Object.entries(optionBases).forEach(([key, url]) => {
    provider.querySelector(`option[value="${key}"]`).dataset.base = url;
  });
  if (base?.value) {
    const matched = Object.entries(optionBases).find(([, url]) => url === base.value);
    provider.querySelector("select").value = matched?.[0] || "custom";
  }
  config.addEventListener("input", (ev) => {
    if (ev.target.matches("input, select") && !ev.target.disabled) state.modelDirty = true;
  });
  config.addEventListener("change", (ev) => {
    if (ev.target.matches("input, select") && !ev.target.disabled) state.modelDirty = true;
  });
}

function rowBounds(y) {
  const models = state.tab === "models";
  const radius = G.R_SILK * (models ? 1.045 : 1);
  const alpha = rad(models ? 5.5 : 7.5);
  const inner = y < G.R_IN ? Math.sqrt(Math.max(0, G.R_IN * G.R_IN - y * y)) : 0;
  const left = Math.max(y * Math.tan(alpha), inner);
  const right = Math.sqrt(Math.max(0, radius * radius - y * y)) - 24;
  return { left: G.P.x + left, top: G.P.y - y, width: Math.max(80, right - left) };
}

function placeLayout(el, y, height = 32, widthScale = 1) {
  if (!el) return;
  const b = rowBounds(y);
  el.style.left = `${((b.left / G.BOX) * 100).toFixed(3)}%`;
  el.style.top = `${(((b.top - height / 2) / G.BOX) * 100).toFixed(3)}%`;
  el.style.width = `${((b.width * widthScale / G.BOX) * 100).toFixed(3)}%`;
  el.style.height = `${height}px`;
}

function layoutFanContent() {
  if (!aside) return;
  aside.querySelectorAll("[data-layout-y]").forEach((el) => placeLayout(el, Number(el.dataset.layoutY), el.classList.contains("fan-head") ? 38 : 32));
  const panel = aside.querySelector(`[data-fan-panel="${state.tab}"]`);
  panel?.querySelectorAll("[data-layout-row]").forEach((row, i) => placeLayout(row, 455 - i * 44, 32));
  const seal = aside.querySelector("[data-fan-save]");
  placeLayout(seal, 190, 34);
  if (seal) {
    const b = rowBounds(190);
    seal.style.left = `${(((b.left + b.width - 38) / G.BOX) * 100).toFixed(3)}%`;
    seal.style.width = "38px";
  }
  const actions = aside.querySelector(".model-settings-actions");
  placeLayout(actions, 190, 32, .58);
  const message = aside.querySelector("#ai-msg");
  placeLayout(message, 158, 18, .86);
  if (!aside.querySelector("#aiconfig")) {
    aside.querySelectorAll('[data-fan-panel="models"] .fan-note, [data-fan-panel="models"] .fan-note-strong').forEach((el, i) => placeLayout(el, 455 - i * 48, 28));
  }
}

function flushEditing() {
  const active = document.activeElement;
  if (aside?.contains(active) && active?.matches?.("input, select, textarea")) active.blur();
  if (!state.modelDirty) return;
  state.modelDirty = false;
  const save = aside?.querySelector("#ai-save");
  if (save && !save.disabled) save.click();
}

function setTab(tab) {
  if (!aside) return;
  const known = TABS.some(([k]) => k === tab);
  const t = known ? tab : "appearance";
  state.tab = t;
  aside.dataset.tab = t;
  aside.querySelectorAll("[data-fan-tab]").forEach((b) => {
    b.setAttribute("aria-current", b.dataset.fanTab === t ? "true" : "false");
  });
  aside.querySelectorAll(".fan-panel").forEach((p) => {
    p.hidden = p.dataset.fanPanel !== t;
  });
  layoutFanContent();
  if (t === "models") syncModelStatus();
  if (t === "about") syncAbout();
}

// ── 位置与降级 ───────────────────────────────────────────
function pinToGlyph() {
  const glyph = entry?.querySelector?.(".settings-glyph") || entry;
  const r = glyph?.getBoundingClientRect?.();
  let px = 96;
  let py = 24;
  if (r && r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0) {
    px = r.left + r.width / 2;
    py = window.innerHeight - (r.top + r.height / 2);
  }
  const minFanX = Math.min(pt(G.T0, G.R_SILK).x, pt(G.T1, G.R_SILK).x);
  px = Math.max(px, 112);
  const maxByLeft = ((px - 8) * G.BOX) / (G.P.x - minFanX);
  const S = Math.max(
    240,
    Math.min(window.innerHeight, 900, maxByLeft, (window.innerWidth - 8 - px) / (1 - G.P.x / G.BOX))
  );
  aside.style.setProperty("--px", px.toFixed(1) + "px");
  aside.style.setProperty("--py", py.toFixed(1) + "px");
  aside.style.setProperty("--S", S.toFixed(1) + "px");
  aside.dataset.fanSheet = S < 620 ? "true" : "false";
}

// ── 开合 ─────────────────────────────────────────────────
function activeTabButton() {
  const all = [...aside.querySelectorAll(`[data-fan-tab="${state.tab}"]`)];
  return all[0] || aside;
}
function setEntriesExpanded(v) {
  const targets = [entry, document.querySelector("#settings-open")].filter(Boolean);
  targets.forEach((el) => el.setAttribute("aria-expanded", v ? "true" : "false"));
}
function open(tab) {
  if (!aside) return;
  const t = tab || cfg.defaultTab;
  const willOpen = new CustomEvent("locus-settings:will-open", { cancelable: true, detail: { tab: t } });
  if (!document.dispatchEvent(willOpen)) return;
  try { cfg.beforeOpen?.(); } catch { /* 忽略 */ }

  if (state.timer) { clearTimeout(state.timer); state.timer = 0; }
  const wasClosing = state.closing || Boolean(aside.dataset.closing);
  if (!state.open && !wasClosing) state.lastFocus = document.activeElement;
  state.open = true;
  state.closing = false;
  delete aside.dataset.closing;

  pinToGlyph();
  setTab(t);
  aside.hidden = false;
  if (scrim) scrim.hidden = false;
  setEntriesExpanded(true);

  const kick = () => {
    if (!state.open) return;
    aside.classList.add("is-open");
    scrim?.classList.add("is-on");
  };
  if (isReduced()) kick();
  else requestAnimationFrame(() => requestAnimationFrame(kick));

  setTimeout(() => {
    if (!state.open) return;
    const target = activeTabButton();
    target?.focus?.({ preventScroll: true });
  }, isReduced() ? 0 : 30);

  document.dispatchEvent(new CustomEvent("locus-settings:open", { detail: { tab: state.tab } }));
}
function finishClose() {
  if (state.timer) { clearTimeout(state.timer); state.timer = 0; }
  state.closing = false;
  if (!aside) return;
  aside.hidden = true;
  delete aside.dataset.closing;
  if (scrim) {
    scrim.classList.remove("is-on");
    scrim.hidden = true;
  }
  const back = state.lastFocus;
  state.lastFocus = null;
  const restorable =
    back &&
    back !== document.body &&
    back.isConnected &&
    back.getClientRects().length &&
    (back.matches?.(FOCUSABLE) || entry?.contains?.(back));
  const target = restorable ? back : entry;
  target?.focus?.({ preventScroll: true });
  document.dispatchEvent(new CustomEvent("locus-settings:close"));
}
function close() {
  if (!aside || aside.hidden) return;
  flushEditing();
  state.open = false;
  state.closing = true;
  aside.classList.remove("is-open");
  aside.dataset.closing = "true";
  scrim?.classList.remove("is-on");
  setEntriesExpanded(false);
  const delay = isReduced() ? 0 : 420;
  if (!delay) { finishClose(); return; }
  state.timer = setTimeout(finishClose, delay);
}
function toggle(tab) {
  if (state.open) close();
  else open(tab);
}

// ── 焦点限制 ─────────────────────────────────────────────
const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
function trapTab(ev) {
  if (!state.open || ev.key !== "Tab") return;
  const items = [...aside.querySelectorAll(FOCUSABLE)].filter((el) => el.getClientRects().length);
  if (!items.length) {
    ev.preventDefault();
    aside.focus();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (ev.shiftKey && (active === first || !aside.contains(active))) {
    ev.preventDefault();
    last.focus();
  } else if (!ev.shiftKey && (active === last || !aside.contains(active))) {
    ev.preventDefault();
    first.focus();
  }
}

// ── 入口 ─────────────────────────────────────────────────
function findEntry() {
  return document.querySelector(cfg.entrySelector) ||
    (cfg.adoptLegacyEntry ? document.querySelector("#ai-open") : null);
}
function ensureGlyph(el) {
  if (!el) return;
  if (!el.querySelector(".settings-glyph")) {
    const span = document.createElement("span");
    span.className = "settings-glyph";
    span.setAttribute("aria-hidden", "true");
    span.innerHTML = FAN_GLYPH_SVG;
    el.prepend(span);
  }
  el.setAttribute("aria-haspopup", "dialog");
  el.setAttribute("aria-controls", "settings-fan");
  if (!el.hasAttribute("aria-expanded")) el.setAttribute("aria-expanded", "false");
}
function mountEntry(el) {
  if (!el) return;
  ensureGlyph(el);
  entry = el;
}

function onClick(ev) {
  const t = ev.target;
  if (!t?.closest) return;
  if (t.closest("[data-fan-close]")) { ev.preventDefault(); close(); return; }
  if (t.closest("[data-fan-save]")) {
    ev.preventDefault();
    flushEditing();
    if (state.tab === "models" && aside.querySelector("#ai-save")) {
      window.setTimeout(close, 260);
    } else close();
    return;
  }
  if (t.closest("[data-copy-build]")) {
    ev.preventDefault();
    const text = aside.querySelector("[data-build-version]")?.textContent || "LOCUS";
    navigator.clipboard?.writeText?.(text).then(() => {
      const b = t.closest("[data-copy-build]");
      const old = b.textContent;
      b.textContent = "已复制";
      window.setTimeout(() => { if (b.isConnected) b.textContent = old; }, 1200);
    }).catch(() => {});
    return;
  }
  const tabBtn = t.closest("[data-fan-tab]");
  if (tabBtn && aside?.contains(tabBtn)) { ev.preventDefault(); setTab(tabBtn.dataset.fanTab); return; }
  if (aside?.contains(t)) {
    const segBtn = t.closest(".seg button");
    if (segBtn) {
      const seg = segBtn.parentElement;
      seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", b === segBtn ? "true" : "false"));
      if (seg.hasAttribute("data-density-seg")) write(KEY.density, segBtn.dataset.v);
      else if (seg.hasAttribute("data-fontsize-seg")) write(KEY.fontsize, segBtn.dataset.v);
      applyPreferences();
      syncAppearanceUi();
      ev.preventDefault();
      return;
    }
    const sw = t.closest("[data-motion-switch]");
    if (sw) {
      write(KEY.motion, isReduced() ? "full" : "reduced");
      applyPreferences();
      syncAppearanceUi();
      ev.preventDefault();
      return;
    }
    return;
  }
  const navEntry = t.closest("[data-open-settings]");
  if (navEntry) { ev.preventDefault(); open(); return; }
  if (entry && (t === entry || entry.contains(t))) { ev.preventDefault(); toggle("appearance"); return; }
}

function onKeydown(ev) {
  if (ev.key === "Escape") {
    if (aside && !aside.hidden) {
      if (!state.open) { finishClose(); } // 合拢收尾中：立即收尾
      else close();
      ev.preventDefault();
    }
    return;
  }
  trapTab(ev);
}

function onResize() {
  if (aside && !aside.hidden) {
    pinToGlyph();
    layoutFanContent();
  }
}

function bootstrap(options) {
  cfg = { ...DEFAULT_CONFIG, ...(options || {}) };
  if (initialized) return window.LocusSettings;
  if (!document.body) {
    document.addEventListener("DOMContentLoaded", () => bootstrap(options), { once: true });
    return;
  }

  applyPreferences();
  if (shouldForcePaper()) applyDisplayTheme();
  document.documentElement.dataset.settingsMode = isDisplayMode() ? "display" : "normal";

  aside = document.createElement("aside");
  aside.className = "settings-fan";
  aside.id = "settings-fan";
  aside.hidden = true;
  aside.setAttribute("role", "dialog");
  aside.setAttribute("aria-modal", "true");
  aside.setAttribute("aria-labelledby", "settings-fan-title");
  aside.setAttribute("tabindex", "-1");
  aside.innerHTML = fanShellHtml();
  const modelFields = document.getElementById("model-settings-fields");
  if (isDisplayMode() || isManagedModel()) modelFields?.remove();
  else if (modelFields) {
    aside.querySelector('[data-fan-panel="models"]').append(modelFields);
    modelFields.hidden = false;
  }

  scrim = document.createElement("div");
  scrim.className = "settings-fan-scrim";
  scrim.hidden = true;
  scrim.setAttribute("aria-hidden", "true");

  document.body.appendChild(scrim);
  document.body.appendChild(aside);

  buildFanArt();
  enhanceModelFields();
  mountEntry(findEntry());
  setTab(cfg.defaultTab);
  syncAppearanceUi();
  syncAbout();
  syncModelStatus();

  document.addEventListener("click", onClick);
  document.addEventListener("keydown", onKeydown);
  scrim.addEventListener("click", close);
  window.addEventListener("resize", onResize);

  const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  mq?.addEventListener?.("change", () => {
    if (storedMotion() !== null) return;
    applyPreferences();
    syncAppearanceUi();
  });

  document.documentElement.dataset.settingsFan = "ready";
  initialized = true;

  window.LocusSettings = {
    open,
    close,
    toggle,
    setTab: (t) => { setTab(t); },
    isOpen: () => state.open,
    isDisplayMode,
    refresh: () => { syncModelStatus(); syncAbout(); syncAppearanceUi(); },
    applyPreferences,
    mountEntry,
    config: (next) => { cfg = { ...cfg, ...(next || {}) }; },
  };
  return window.LocusSettings;
}

bootstrap(window.__LOCUS_SETTINGS__);

export { bootstrap as initSettingsFan, applyPreferences };
