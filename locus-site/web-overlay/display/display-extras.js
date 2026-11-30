/** 公开版在工作台内查看快照产物、下载导出文件并回查固定引用。 */
import { refLabel } from "../lib/refs.js";

const CFG = (typeof window !== "undefined" && window.__LOCUS_DISPLAY__) || null;
if (CFG && typeof CFG === "object") boot();

const LOG = (...a) => { try { console.debug("[display-extras]", ...a); } catch { /* 忽略 */ } };

function boot() {
  const state = { api: null, ready: false, panel: null, opener: null, view: 0 };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  // ── 等展示模式就绪（app.js installDisplayMode 后置 dataset.displayMode=on）──
  function whenDisplayReady(cb) {
    if (document.documentElement.dataset.displayMode === "on") return cb();
    const obs = new MutationObserver(() => {
      if (document.documentElement.dataset.displayMode === "on") { obs.disconnect(); cb(); }
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-display-mode"] });
    setTimeout(() => { if (document.documentElement.dataset.displayMode === "on") { obs.disconnect(); cb(); } }, 8000);
  }

  whenDisplayReady(async () => {
    try {
      const mod = await import("./display-api.js");
      state.api = await mod.createDisplayApi({ baseUrl: CFG.baseUrl, topicId: CFG.topicId, zipUrl: CFG.zipUrl });
      state.ready = true;
    } catch (e) {
      LOG("展示 API 装载失败：", String(e?.message ?? e));
    }
    install();
  });

  // ── 写按钮 → 查看已有内容 ──────────────────────────────
  // 选择器 → { label, view }。view 决定详情面板呈现哪个既有产物与上下文。
  const VIEW_ACTIONS = [
    { sel: "#an-recommend", view: "recommend" },
    { sel: "#res-submit", label: "查看已有结果", view: "result" },
    { sel: "#rep-create", label: "查看已有初稿", view: "report" },
    { sel: ".rep-draft", label: "查看已有初稿", view: "report" },
    { sel: "#chat-send", label: "查看已有对话", view: "chat" },
  ];
  const DOWNLOAD_ACTIONS = [
    { sel: ".rep-docx", kind: "docx", label: "下载 Word（站内文件）" },
    { sel: ".rep-trace", kind: "trace", label: "下载追溯包（站内文件）" },
  ];

  function relabel(root = document) {
    for (const a of VIEW_ACTIONS) {
      for (const el of $$(a.sel, root)) {
        if (el.dataset.dxAction) continue;
        el.dataset.dxAction = a.view;
        el.dataset.dxLabel = a.label ?? el.textContent.trim();
        el.classList.add("dx-view");
        if (a.label) el.textContent = a.label;
      }
    }
    for (const a of DOWNLOAD_ACTIONS) {
      for (const el of $$(a.sel, root)) {
        if (el.dataset.dxDownload) continue;
        el.dataset.dxDownload = a.kind;
        el.classList.add("dx-download");
      }
    }
  }

  // 捕获阶段拦截：阻止 app.js 的写流程，改执行「查看已有内容 / 真实下载」。
  document.addEventListener(
    "click",
    (ev) => {
      const t = ev.target;
      const retryEl = t?.closest?.("[data-dx-retry]");
      if (retryEl) { ev.preventDefault(); retryEl.closest("[data-dx-region]")?.__run?.(); return; }
      const closeEl = t?.closest?.("[data-dx-close]");
      if (closeEl) { closePanel(); return; }
      const number = t?.closest?.("[data-dx-number]");
      if (number) {
        number.setAttribute("aria-expanded", "true");
        const host = number.closest("li").querySelector(".dx-number-trace");
        host.hidden = false;
        renderChain90(host);
        return;
      }
      const ref = t?.closest?.(".dx-ref");
      if (ref && state.panel?.contains(ref)) { openReference(ref); return; }
      const viewEl = t?.closest?.(".dx-view");
      const dlEl = t?.closest?.(".dx-download");
      if (viewEl) { ev.preventDefault(); ev.stopImmediatePropagation(); openView(viewEl.dataset.dxAction, viewEl); return; }
      if (dlEl) { ev.preventDefault(); ev.stopImmediatePropagation(); downloadExport(dlEl.dataset.dxDownload); return; }
    },
    true,
  );

  // ── 共用详情面板 ────────────────────────────────────────
  function ensurePanel() {
    if (state.panel) return state.panel;
    const wrap = document.createElement("div");
    wrap.id = "locus-dx-panel";
    wrap.className = "dx-panel";
    wrap.hidden = true;
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-labelledby", "dx-title");
    wrap.innerHTML = `
      <div class="dx-scrim" data-dx-close></div>
      <div class="dx-card">
        <div class="dx-head"><strong id="dx-title">查看已有内容</strong>
          <span class="dx-badge" data-dx-badge>展示 · 只读</span>
          <button class="dx-x" type="button" data-dx-close aria-label="关闭">关闭 ✕</button></div>
        <div class="dx-body" data-dx-body></div>
      </div>`;
    document.body.appendChild(wrap);
    document.addEventListener("keydown", (ev) => {
      if (wrap.hidden) return;
      if (ev.key === "Escape") { closePanel(); return; }
      if (ev.key !== "Tab") return;
      const items = $$("a[href], button", wrap).filter((el) => el.getClientRects().length && !el.disabled);
      const first = items[0], last = items.at(-1);
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last?.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first?.focus(); }
    });
    state.panel = wrap;
    return wrap;
  }
  function closePanel() {
    if (!state.panel || state.panel.hidden) return;
    state.view++;
    state.panel.hidden = true;
    state.opener?.focus({ preventScroll: true });
  }
  function showPanel(title, badge, html) {
    const p = ensurePanel();
    $("#dx-title", p).textContent = title;
    $("[data-dx-badge]", p).textContent = badge;
    $("[data-dx-body]", p).innerHTML = html;
    p.hidden = false;
    $(".dx-x", p).focus({ preventScroll: true });
  }

  const refChip = (kind, id, label, version, row) =>
    `<button type="button" class="dx-ref" data-dx-kind="${esc(kind)}" data-dx-id="${esc(id)}"
      ${version ? `data-dx-version="${esc(version)}"` : ""} ${row === undefined ? "" : `data-dx-row="${esc(row)}"`}>${esc(label)}${version ? ` <span class="dx-ver">${esc(version)}</span>` : ""}</button>`;

  async function openView(kind, el) {
    state.opener = el;
    const seq = ++state.view;
    showPanel(el?.dataset.dxLabel || "查看已有内容", "展示 · 只读", `<p class="dx-hint">读取已有内容…</p>`);
    const body = $("[data-dx-body]", state.panel);
    try {
      const html = await renderView(kind, el.dataset);
      if (seq !== state.view) return;
      body.innerHTML = html;
      const chart = $("[data-dx-chart]", body);
      if (chart) renderResultChart(chart, chart.dataset.dxChart);
      const links = $("[data-dx-exports]", body);
      if (links) renderExportLinks(links);
    } catch (e) {
      if (seq === state.view) body.innerHTML = `<p class="dx-warn">读取失败：${esc(String(e?.message ?? e))}</p>`;
    }
  }

  async function renderView(kind, selection) {
    if (!state.ready) return `<p class="dx-warn">展示数据暂时不可用。</p>`;
    const st = await state.api.getState();
    const t = st.analysisTasks?.find((x) => x.id === selection.dxTask);
    const result = st.analysisResults?.find((x) => t?.resultIds.includes(x.id));
    if (kind === "recommend") {
      if (!t) return `<p class="dx-warn">没有找到这项分析任务。</p>`;
      const methods = t.recommendation?.methods;
      const saved = (t.snapshot?.fragments ?? []).map((f) => refChip(f.ref.kind, f.ref.id, f.label, f.version)).join(" ");
      const core = (t.core ?? []).map((r) => refChip(r.kind, r.id, refLabel(st, r))).join(" ");
      return `<p class="dx-v">${esc(t.title)}</p>
        ${methods?.length ? methods.map((m) => `<section class="dx-method"><h3>${esc(m.name)}</h3>
          ${m.software ? `<p>工具 · ${esc(m.software)}</p>` : ""}
          ${m.expectedArtifacts.length ? `<p>预期产物 · ${m.expectedArtifacts.map(esc).join("、")}</p>` : ""}
          ${m.acceptanceItems.length ? `<ul>${m.acceptanceItems.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}</section>`).join("")
          : `<p class="dx-k">案例采用的方法</p><p>${esc(result?.method || "未提供方法")}</p>
             ${result?.params ? `<p>${esc(result.params)}</p>` : ""}
             <p class="dx-hint">这份公开样本暂无模型推荐记录。</p>`}
        <p class="dx-k">${saved ? "本次冻结的上下文" : "任务关联的必选材料"}</p>
        <div>${saved || core || "暂无引用"}</div><div data-dx-reference aria-live="polite"></div>`;
    }
    if (kind === "result") {
      if (!result) return `<p class="dx-warn">这项任务暂无已提交结果。</p>`;
      const assets = (result.assetIds || []).map((id) => refChip("asset", id, refLabel(st, { kind: "asset", id }))).join(" ");
      const tableId = t.core.find((r) => r.kind === "table")?.id;
      return `<p class="dx-v">${esc(result.method)}</p>
        ${result.params ? `<p>${esc(result.params)}</p>` : ""}
        <p class="dx-hint">第 ${esc(result.revision)} 版 · ${result.reproducible ? "可复现" : "待补复现材料"}</p>
        ${result.note ? `<p>${esc(result.note)}</p>` : ""}
        ${tableId ? `<div data-dx-chart="${esc(tableId)}"></div>` : ""}
        <p class="dx-k">结果附件</p><div>${assets || "暂无附件"}</div><div data-dx-reference aria-live="polite"></div>`;
    }
    if (kind === "report") {
      const rep = (st.reports || []).find((r) => r.taskId === t?.id);
      if (!rep) return `<p class="dx-warn">这项任务暂无分析初稿。</p>`;
      const chain = await state.api.chain90().catch(() => null);
      const block = chain?.hops?.find((h) => h.kind === "block" && h.reportId === rep.id);
      const numberLabel = chain?.unit === "days" ? `${chain.value} 天` : "";
      const blocks = [...(rep.blocks || [])].sort((a, b) => a.order - b.order).map((b) => {
        const txt = esc(b.text);
        const linked = b.id === block?.id && numberLabel && txt.includes(numberLabel);
        const content = linked ? txt.replace(esc(numberLabel), `<button type="button" class="dx-number" data-dx-number
          aria-expanded="false">${esc(numberLabel)}</button>`) : txt;
        return `<li>${content}${linked ? `<div class="dx-number-trace" hidden></div>` : ""}</li>`;
      }).join("");
      return `<p class="dx-v">分析初稿 · 第 ${esc(rep.revision)} 版</p>
        <ul class="dx-blocks">${blocks || "<li>暂无段落</li>"}</ul>
        <p class="dx-note">初稿由人工整理和复核。</p><div data-dx-exports></div>`;
    }
    if (kind === "chat") {
      const c = (st.chats || []).find((x) => x.id === selection.dxChat);
      if (!c) return `<p class="dx-warn">没有找到这次对话。</p>`;
      const msgs = (c.messages || []).map((m) => `<div class="dx-msg ${esc(m.role)}"><span class="dx-role">${m.role === "user" ? "研究者" : "助手"}</span><p>${esc(m.content)}</p>${m.curated ? `<span class="dx-tag">人工整理</span>` : ""}${m.snapshot?.model ? `<span class="dx-tag">历史记录 · ${esc(m.snapshot.model)}</span>` : ""}</div>`).join("");
      const scope = (c.scope || []).map((r) => refChip(r.kind, r.id, refLabel(st, r))).join(" ");
      return `<div class="dx-thread">${msgs || "<p class='dx-hint'>暂无消息。</p>"}</div>
        <p class="dx-k">对话范围</p><div>${scope || "本课题"}</div><div data-dx-reference aria-live="polite"></div>`;
    }
    return "";
  }

  async function openReference(button) {
    const container = button.closest(".dx-chain") ?? button.closest("[data-dx-body]");
    const panel = container?.querySelector("[data-dx-reference]");
    if (!panel) return;
    const key = `${button.dataset.dxKind}:${button.dataset.dxId}`;
    panel.dataset.activeRef = key;
    panel.innerHTML = `<p class="dx-hint">读取引用…</p>`;
    try {
      const html = await referenceHtml(button.dataset);
      if (panel.dataset.activeRef === key) panel.innerHTML = html;
    } catch {
      if (panel.dataset.activeRef === key) panel.innerHTML = `<p class="dx-warn">这条引用暂时不可读。</p>`;
    }
  }

  async function referenceHtml({ dxKind: kind, dxId: id, dxVersion: version, dxRow: rowIndex }) {
    const st = await state.api.getState();
    const collection = { result: st.analysisResults, table: st.tables, measurement: st.measurements, execution: st.executions,
      card: st.cards, item: st.knowledge?.items, protocol: st.protocols }[kind];
    const item = collection?.find((x) => x.id === id);
    const detail = (label, value) => value == null || value === "" ? "" : `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`;
    const kv = (body) => `<dl class="dx-reference-fields">${body}</dl>`;
    if (item?.revision && version && /^r\d+$/.test(version) && `r${item.revision}` !== version)
      return `<p class="dx-warn">当前快照缺少引用的 ${esc(version)} 版本。</p>`;
    if (kind === "asset") {
      const { asset } = await state.api.getSource(id);
      if (version?.startsWith("sha256:") && !asset.hash?.startsWith(version.slice(7))) return `<p class="dx-warn">原件的哈希与引用不符。</p>`;
      return kv(detail("原件", asset.name) + detail("哈希", asset.hash)) + (asset.text ? `<pre class="srcpre dx-source">${esc(asset.text)}</pre>` : "");
    }
    if (kind === "block") {
      const rep = st.reports.find((r) => r.blocks.some((b) => b.id === id));
      if (!rep || (version && version !== `r${rep.revision}`)) return `<p class="dx-warn">未找到原报告段落的引用版本。</p>`;
      return `<p>${esc(rep.blocks.find((b) => b.id === id).text)}</p>`;
    }
    if (kind === "table" && item) {
      const n = rowIndex === undefined ? null : Number(rowIndex);
      const rows = n === null ? item.rows.slice(0, 5) : item.rows.slice(n, n + 1);
      return kv(detail("数据表", item.name) + (n === null ? "" : detail("行", n + 1))) +
        (rows.length ? `<div class="tablewrap"><table class="grid"><thead><tr>${item.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
          <tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
          : `<p class="dx-warn">快照中未找到引用的表行。</p>`);
    }
    if (kind === "result" && item) return kv(detail("方法", item.method) + detail("参数", item.params) + detail("备注", item.note));
    if (kind === "measurement" && item) return kv(detail("测量值", `${item.value} ${item.unit}`) + detail("方法", item.method) + detail("来源", item.note));
    if (kind === "execution" && item) {
      const proto = st.protocols.find((x) => x.id === item.protocolId);
      return kv(detail("方案", proto?.name) + detail("固定方案版本", item.protocolRevision) + detail("来源", item.origin === "reconstructed" ? "文献重构" : null)) +
        `<ul>${item.events.map((e) => `<li>${esc(e.text)}</li>`).join("")}</ul>`;
    }
    if (kind === "card" && item) return `<p>${esc(item.rawText)}</p>`;
    const graph = await state.api.backtrace(kind, id);
    return `<p>${esc(graph.start?.label || refLabel(st, { kind, id }))}</p>
      ${graph.pending.length ? `<p class="dx-hint">${graph.pending.map(esc).join("、")}</p>` : ""}`;
  }

  // ── 下载站内导出文件 ────────────────────────────────────
  async function downloadExport(kind) {
    if (!state.ready) return;
    try {
      const ex = await state.api.exports();
      const f = kind === "trace" ? ex.trace : ex.docx;
      const a = document.createElement("a");
      a.href = f.url; a.download = f.fileName; a.rel = "noopener";
      document.body.appendChild(a); a.click(); a.remove();
      LOG("下载导出：", f.fileName, f.url);
    } catch (e) {
      showPanel("下载失败", "展示 · 只读", `<p class="dx-warn">导出文件不可用：${esc(String(e?.message ?? e))}</p><p class="dx-note">样本 ZIP 仍可在右栏「样本与来源」下载。</p>`);
    }
  }

  // ── 展示增量：方案图 / 结果图 / 90 天链 ────────────────────
  function figureBarHtml(ch) {
    const rows = ch.rows || [];
    const w = 360, rowh = 46, pad = 8, labelW = 96, plotW = w - labelW - 60;
    const max = Math.max(1, ...rows.flatMap((r) => [r.fresh ?? 0, r.dried ?? 0]));
    const bars = rows.map((r, i) => {
      const y = pad + i * rowh;
      const bw = (v) => Number.isFinite(v) ? Math.max(0, v / max * plotW) : 0;
      const f = r.fresh, d = r.dried;
      const lowerBound = r.note?.match(/>\s*\d+/)?.[0];
      return `<text x="0" y="${y + 20}" font-size="12" fill="#3a3128">${esc(r.item)}</text>
        <rect x="${labelW}" y="${y + 4}" width="${bw(f)}" height="14" fill="${ch.series?.[0]?.color || "#8c7a63"}"/><text x="${labelW + bw(f) + 4}" y="${y + 15}" font-size="11" fill="#6b5f4e">新鲜 ${esc(String(r.fresh ?? "—"))}</text>
        <rect x="${labelW}" y="${y + 22}" width="${bw(d)}" height="14" fill="${ch.series?.[1]?.color || "#a63f2e"}"/><text x="${labelW + bw(d) + 4}" y="${y + 33}" font-size="11" fill="#6b5f4e">干燥 ${esc(lowerBound ?? r.dried ?? "—")}</text>`;
    }).join("");
    const height = pad * 2 + rows.length * rowh + 12;
    return `<svg viewBox="0 0 ${w} ${height}" width="100%" role="img" aria-label="漂浮天数对比图">${bars}</svg>`;
  }

  /** 通用可重试区域：只替换区域自身内容（不覆盖宿主），失败给提示 + 重试。 */
  function retryRegionHost(key, renderHtml, host) {
    let box = host.querySelector(`[data-dx-region="${key}"]`);
    if (!box) {
      box = document.createElement("div");
      box.className = "dx-region";
      box.setAttribute("data-dx-region", key);
      host.appendChild(box);
    }
    const run = () => {
      box.innerHTML = `<p class="dx-hint">读取中…</p>`;
      Promise.resolve(renderHtml()).then((html) => { box.innerHTML = html; }).catch((e) => {
        box.innerHTML = `<div class="dx-fail"><p class="dx-warn">该区域暂时加载失败（引用文件不可读）。</p>
          <p class="dx-hint">${esc(String(e?.message ?? e))}</p>
          <button type="button" class="dx-retry" data-dx-retry="${esc(key)}">重试读取该区域</button></div>`;
      });
    };
    box.__run = run;
    run();
  }
  function renderResultChart(host, tableId) {
    retryRegionHost("fig-result", async () => {
      const figs = await state.api.reloadFigures();
      const ch = figs.charts?.[tableId];
      if (!ch) throw new Error("本数据表未附图表");
      return `<div class="dx-figbox"><p class="dx-figcap">${esc(ch.title)}</p>${figureBarHtml(ch)}<p class="dx-hint">${esc(ch.caption)}</p></div>`;
    }, host);
  }
  async function renderChain90(host) {
    retryRegionHost("chain-90", async () => {
      const c = state.api.reloadChain90 ? await state.api.reloadChain90() : await state.api.chain90();
      const hops = (c.hops || []).map((h) => {
        const via = h.direct ? "" : ` <small class="dx-hint">${esc(h.note || "间接引用")}</small>`;
        const ver = h.version || (h.revision ? `r${h.revision}` : "");
        return `<li>${refChip(h.kind, h.id, h.label, ver, h.rowIndex)}${via}</li>`;
      }).join("");
      return `<div class="dx-chain"><p class="dx-figcap">数值贯通链：「${esc(c.subject)} = ${esc(c.value)} ${esc(c.unit)}」</p>
        <ol class="dx-hops">${hops}</ol><div data-dx-reference aria-live="polite"></div></div>`;
    }, host);
  }

  // ── 注入到页面（观测 DOM 变化）─────────────────────────
  function inject() {
    relabel(document);
  }

  async function renderExportLinks(host) {
    if (!host) return;
    host.innerHTML = `<p class="dx-hint">读取导出文件…</p>`;
    try {
      const ex = await state.api.exports();
      host.innerHTML = `<a class="dx-dl" href="${esc(ex.docx.url)}" download="${esc(ex.docx.fileName)}">下载 Word</a>
        <a class="dx-dl" href="${esc(ex.trace.url)}" download="${esc(ex.trace.fileName)}">下载追溯包</a>`;
    } catch (e) {
      host.innerHTML = `<p class="dx-warn">导出文件不可用：${esc(String(e?.message ?? e))}</p>`;
    }
  }

  // ── 观测：页面切换 / 重渲染后重新施加 ─────────────────────
  function install() {
    const apply = () => { try { inject(); } catch (e) { LOG("inject 失败：", String(e?.message ?? e)); } };
    const mo = new MutationObserver(apply);
    mo.observe(document.body, { attributes: true, attributeFilter: ["data-nav"], subtree: false });
    for (const id of ["#mid-content", "#right-content", "#material-list"]) {
      const el = $(id);
      if (el) mo.observe(el, { childList: true, subtree: true });
    }
    apply();
    LOG("已就绪（展示增量叠加层）");
  }

  // 供独立验收脚本探测
  window.__LOCUS_DX__ = {
    isDisplayMode: () => !!CFG,
    relabel: () => relabel(document),
    inject: () => { inject(); },
    downloads: async () => state.api?.exports ? await state.api.exports() : null,
    hasPanel: () => !!state.panel && !state.panel.hidden,
  };
}
