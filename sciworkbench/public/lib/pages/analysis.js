/**
 * 数据处理与分析页：渲染（纯函数）＋事件注册（bindAnalysis）。
 * 渲染函数无 DOM；事件走文档级委托、closest() 命中。
 * 行为与拆分前一致：DOM、文案、接口、请求时序均不变。
 */
import { filePicker, readBase64, originalLink } from "../files.js";
import { esc } from "../views.js";
import { kernelMethod, kernelResultHtml, visibleKernel } from "./kernel.js";
import { workbenchDialog } from "./dialog.js";
import { libraryRows } from "./showcase-content.js";
import { fmtVersion, fmtTime, fmtKind } from "../format.js";
import { humanVer, deIso, refLabel, reconTag, missingTag, depMissingNote, topicObjects } from "../refs.js";

let ctx = null;

const topicName = (state, id) => state.topics.find((t) => t.id === id)?.name;

export function currentTask(state, ui) { return state.analysisTasks.find((t) => t.id === ui.taskId) ?? null; }

// ── 当前选择（本次未保存的工作副本）：图与列表绑定同一份 ──────
const isDisplay = () => (typeof document !== "undefined" && document.documentElement.dataset.displayMode === "on");

/** 每个任务一份当前选择；首次从库内已存候选克隆，之后切换节点/勾选框即时同步。 */
export function selOf(ui, t) {
  const m = (ui.anSel ??= {});
  if (!m[t.id]) m[t.id] = t.optional.map((o) => ({ ref: o.ref, included: !!o.included }));
  return m[t.id];
}
export function resetSel(ui, t) { if (ui.anSel) delete ui.anSel[t.id]; }

/** 去重键：与后端 services/analysis.ts 的 refKeyOf 同构（item 带 revision）。 */
const refKeyOf = (r) => (r.kind === "item" ? `item:${r.id}@r${r.revision ?? 0}` : `${r.kind}:${r.id}`);

/** 版本字符串：与后端 referenceVersion 逐字同构，否则 versions 校验会误判 stale。 */
export function refVersionOf(state, ref) {
  switch (ref.kind) {
    case "item": return ref.revision ? `r${ref.revision}` : null;
    case "execution": { const e = state.executions?.find((x) => x.id === ref.id); return e ? `e${e.protocolRevision}@${e.updatedAt}` : null; }
    case "measurement": { const m = state.measurements?.find((x) => x.id === ref.id); return m ? `r${m.revision}` : null; }
    case "table": { const t = state.tables?.find((x) => x.id === ref.id); return t ? `r${t.revision}` : null; }
    case "protocol": { const p = state.protocols?.find((x) => x.id === ref.id); return p ? `r${p.revision}` : null; }
    case "card": { const c = state.cards?.find((x) => x.id === ref.id); return c ? `r${c.revision}` : null; }
    case "asset": { const a = state.assets?.find((x) => x.id === ref.id); return a ? `h${a.hash}` : null; }
    case "subquestion": { const q = state.subquestions?.find((x) => x.id === ref.id); return q ? `k${q.kind}` : null; }
    default: return null;
  }
}
const refForSend = (r) => ({ kind: r.kind, id: r.id, ...(r.kind === "item" && r.revision ? { revision: r.revision } : {}) });

/** 组装工作台推荐请求（A 契约）：workspace/topicId/subquestionId/core/optional/versions。 */
export function workspaceSelection(state, t, sel) {
  const core = t.core.map((r) => { const v = refVersionOf(state, r); return { ...refForSend(r), ...(v ? { version: v } : {}) }; });
  const fixed = new Set(t.optional.map((entry) => refKeyOf(entry.ref)));
  const optional = sel.filter((entry) => entry.included || fixed.has(refKeyOf(entry.ref))).map((o) => { const v = refVersionOf(state, o.ref); return { ref: refForSend(o.ref), included: !!o.included, ...(v ? { version: v } : {}) }; });
  const versions = {};
  for (const r of [...t.core, ...sel.filter((o) => o.included).map((o) => o.ref)]) { const v = refVersionOf(state, r); if (v) versions[refKeyOf(r)] = v; }
  return { workspace: true, topicId: t.topicId, subquestionId: t.subquestionId, core, optional, versions };
}

// ── 中栏「＋新建」：分析任务表单 ────────────────────────────

export function renderAnalysisForm(box) {
  const state = ctx.getState();
  const { ui, $, $$ } = ctx;
  if (!ui.topicId) { box.innerHTML = `<p class="hint">先在上方选择课题，再建分析任务。</p>`; return; }
  const { execs, tables, meas, protos } = topicObjects(state, ui);
  const subqs = state.subquestions.filter((s) => s.topicId === ui.topicId);
  const reviewed = libraryRows(state, ui.topicId);
  const prepared = execs.filter((e) => e.recordOutputs?.length);
  const generated = new Set(prepared.flatMap((e) => e.recordOutputs.map((output) => output.tableId)));
  const dataSources = [
    ...prepared.map((e) => ({ kind: "execution", id: e.id,
      label: (state.protocols.find((p) => p.id === e.protocolId)?.name || "执行记录") + " · " + e.recordOutputs.at(-1).rowCount + " 条已确认观察" })),
    ...tables.filter((table) => !generated.has(table.id)).map((t) => ({ kind: "table", id: t.id, label: refLabel(state, { kind: "table", id: t.id }) })),
    ...meas.map((m) => ({ kind: "measurement", id: m.id, label: refLabel(state, { kind: "measurement", id: m.id }) })),
  ];
  box.innerHTML = `
    <details class="mini" open>
      <summary>＋新建分析任务</summary>
      <input id="an-title" placeholder="任务标题（如 传播量级汇总）"/>
      <select id="an-subq"><option value="">（子问题）</option>${subqs.map((s) => `<option value="${s.id}">${esc(s.question)}</option>`).join("")}</select>
      <p class="hint">选择已整理的实验记录或其他可引用数据：</p>
      ${dataSources.length ? dataSources.map((d) => `<label class="ctxpick"><input type="checkbox" class="an-data" data-kind="${d.kind}" data-id="${d.id}"/> ${esc(d.label)}</label>`).join("") : `<p class="hint">本课题暂无可分析数据（先导入数据表或记录测量）。</p>`}
      <p class="hint">可勾选已审知识卡作为依据。</p>
      ${reviewed.length ? reviewed.map(({ref, title}) => `<label class="ctxpick"><input type="checkbox" class="an-def" data-revision="${ref.revision ?? ""}" data-kind="${ref.kind}" data-id="${esc(ref.id)}"/> ${esc(title)}</label>`).join("") : `<p class="hint">暂无已审知识卡。</p>`}
      <details class="mini"><summary>其他可引用上下文</summary>
        ${state.analysisTasks.filter((item) => item.topicId === ui.topicId).flatMap((item) => {
          const output = item.analysisOutputs?.at(-1);
          return output ? [`<label class="ctxpick"><input type="checkbox" class="an-opt2" data-kind="asset" data-id="${esc(output.assetId)}"/> ${esc(item.title)} · 分析汇总</label>`] : [];
        }).join("")}
        ${protos.map((p) => `<label class="ctxpick"><input type="checkbox" class="an-opt2" data-kind="protocol" data-id="${p.id}"/> ${esc(refLabel(state, { kind: "protocol", id: p.id }))}</label>`).join("")}
        ${execs.map((e) => `<label class="ctxpick"><input type="checkbox" class="an-opt2" data-kind="execution" data-id="${e.id}"/> ${esc(refLabel(state, { kind: "execution", id: e.id }))}</label>`).join("")}
      </details>
      <button class="primary" id="an-create">创建任务（必选项自动锁定）</button>
    </details>`;
  $("#an-create").addEventListener("click", (ev) => ctx.runBusy(ev.target, "创建分析任务", async () => {
    const state2 = ctx.getState();
    const subqVal = $("#an-subq").value || "";
    if (!subqVal) { ctx.notify("mid", "请先选择子问题：分析任务必须归属到具体子问题。"); return; }
    const core = [...$$(".an-data:checked")].map((x) => ({ kind: x.dataset.kind, id: x.dataset.id }));
    if (!core.length) { ctx.notify("mid", "请至少选择一个数据表/测量作为必选数据。"); return; }
    // B5 必选自动推导：所选测量 → 样品 → 执行 → 方案，一并锁定为必选
    const seen = new Set(core.map((r) => `${r.kind}:${r.id}`));
    for (const d of [...core]) {
      if (d.kind !== "measurement") continue;
      const m = state2.measurements.find((x) => x.id === d.id);
      const s = m && state2.samples.find((x) => x.id === m.sampleId);
      if (s?.executionId && !seen.has(`execution:${s.executionId}`)) { seen.add(`execution:${s.executionId}`); core.push({ kind: "execution", id: s.executionId }); }
      const e = s?.executionId && state2.executions.find((x) => x.id === s.executionId);
      if (e && !seen.has(`protocol:${e.protocolId}`)) { seen.add(`protocol:${e.protocolId}`); core.push({ kind: "protocol", id: e.protocolId }); }
    }
    const optional = [
      ...[...$$(".an-def:checked,.an-opt2:checked")].map((x) => ({ ref: { kind: x.dataset.kind, id: x.dataset.id,
        ...(x.dataset.revision ? { revision: Number(x.dataset.revision) } : {}) }, included: true })),
    ];
    const r = await ctx.api.createAnalysisTask({ workspace: true, topicId: ui.topicId, subquestionId: subqVal, title: $("#an-title").value, core, optional });
    if (ctx.openCreatedTask) await ctx.openCreatedTask(r.taskId);
    else { ui.taskId = r.taskId; await ctx.refresh(); }
    ctx.setStatus("分析任务已创建：必选数据已锁定（含关联执行/方案）");
  }));
}

// ── 中间：上下文地图 ────────────────────────────────────────

export function snapshotHtml(snap) {
  return `<details class="mini" open><summary>冻结上下文快照 · ${esc(snap.summary)}</summary>
    <p class="hint">目的：${esc(snap.purpose)}<br/>模型：${esc(snap.model)} · ${esc(fmtTime(snap.at))}<br/>hash：${esc(snap.hash)}</p>
    ${snap.fragments.map((f, i) => `<details class="mini"><summary>碎片 ${i + 1} · ${esc(f.label)} · ${esc(humanVer(f.version))} · ${esc(fmtKind(f.ref.kind))}:${f.ref.id}</summary><pre>${esc(deIso(humanVer(f.excerpt)))}</pre></details>`).join("")}
  </details>`;
}

export function contextMapHtml(state, ui, t, { chat = false, questionHtml = "" } = {}) {
  const q = t.subquestionId ? state.subquestions.find((x) => x.id === t.subquestionId) : null;
  const refOpen = (r) => {
    if (r.kind === "table") return ` <button class="tbl-open" data-tid="${r.id}">查看表格</button>`;
    if (r.kind === "measurement") {
      const mr = state.measurements.find((x) => x.id === r.id);
      const tb = state.tables.find((x) => x.assetId === r.id) || (mr?.cellRef ? state.tables.find((t) => t.id === mr.cellRef.tableId) : null);
      return tb ? ` <button class="tbl-open" data-tid="${tb.id}">查看表格</button>` : ` <span class="hint">（无关联数据表）</span>`;
    }
    return "";
  };
  const refSummary = (r) => {
    if (r.kind === "item") {
      const env = state.knowledge?.items?.find((x) => x.id === r.id);
      const payload = env?.revision === r.revision ? env.payload : env?.history?.find((h) => h.revision === r.revision)?.payload;
      return [payload?.text, payload?.scopeText, payload?.value?.raw].filter(Boolean).join(" · ") || "该固定版本暂无摘要。";
    }
    if (r.kind === "card") {
      const card = state.cards.find((x) => x.id === r.id);
      return [card?.rawText, card?.scope].filter(Boolean).join(" · ") || "暂无卡片摘要。";
    }
    if (r.kind === "table") {
      const table = state.tables.find((x) => x.id === r.id);
      return [table?.name, table?.columns?.slice(0, 6).join("、")].filter(Boolean).join(" · ") || "暂无数据表摘要。";
    }
    if (r.kind === "measurement") {
      const measurement = state.measurements.find((x) => x.id === r.id);
      return [measurement?.name, measurement?.value, measurement?.unit].filter(Boolean).join(" ") || "暂无测量摘要。";
    }
    return refLabel(state, r);
  };
  // 待补：库内找不到对象 / 缺关联 → 标记，不补造记录关系。
  const gap = (r) => {
    const miss = missingTag(state, r.kind, r.id);
    const dep = depMissingNote(state, r.kind, r.id);
    if (miss) return ` <span class="badge warn">待补（对象缺失）</span>`;
    if (dep) return ` <span class="badge warn">待补：${esc(dep)}</span>`;
    return "";
  };
  const sel = selOf(ui, t);
  const display = isDisplay();
  if (!chat && !display) {
    const existing = new Set([...t.core, ...sel.map((entry) => entry.ref)].map(refKeyOf));
    for (const { ref } of libraryRows(state, t.topicId)) {
      if (!existing.has(refKeyOf(ref))) sel.push({ ref, included: false });
    }
  }
  const stage = (title, content) => `<li class="context-step"><h3>${title}</h3>${content}</li>`;
  const refCard = (r) => `<span>${esc(refLabel(state, r))}${gap(r)}</span>`;
  const candidateSource = (r) => {
    const card = r.kind === "card" ? state.cards.find((item) => item.id === r.id) : r.kind === "item"
      ? state.cards.find((item) => item.id === state.knowledge?.items?.find((env) => env.id === r.id)?.payload?.cardId) : null;
    const asset = card && state.assets.find((item) => item.id === card.assetId);
    const paper = asset && state.papers.find((item) => state.attachments?.some((attachment) => attachment.assetId === asset.id && attachment.paperId === item.id));
    return paper?.title || asset?.name || "";
  };
  const candidateLabel = (ref) => {
    const label = refLabel(state, ref);
    if (ref.kind !== "card" && ref.kind !== "item") return label;
    const summary = refSummary(ref).split(" · ")[0];
    if (!summary || /^暂无|^该固定版本/.test(summary)) return label;
    return summary.length <= 36 ? summary : summary.slice(0, 36) + "…";
  };
  const candidate = ({ o, i }) => `<li class="context-node is-selectable" data-included="${Boolean(o.included)}">
    <label><input type="checkbox" class="cand-toggle" aria-describedby="candidate-detail-${i}" data-idx="${i}" ${o.included ? "checked" : ""}/><span class="candidate-label">${esc(candidateLabel(o.ref))}${gap(o.ref)}</span></label>
    <details class="candidate-context"><summary aria-label="查看证据内容">摘要</summary><div class="candidate-popover" id="candidate-detail-${i}">
      <p>${esc(refSummary(o.ref))}</p>${candidateSource(o.ref) ? '<small>来源 · ' + esc(candidateSource(o.ref)) + '</small>' : ""}</div></details>
    ${refOpen(o.ref)}
  </li>`;
  const ranked = sel.map((o, i) => ({ o, i }));
  const initial = new Set(t.optional.filter((o) => o.included).map((o) => refKeyOf(o.ref)));
  const prominent = chat ? ranked : ranked.filter(({ o }) => o.included || initial.has(refKeyOf(o.ref)));
  const others = ranked.filter((entry) => !prominent.includes(entry));
  return `<section class="context-workspace" aria-label="选择上下文">
    ${display && !chat ? `<p class="hint">展示快照可供查阅。</p>` : ""}
    ${chat ? "" : '<div class="context-key"><span>固定引用</span><span>可选证据</span></div>'}
    <ol class="context-path context-vines">
      ${stage("课题", `<p class="context-node">${esc(topicName(state, t.topicId) ?? t.topicId)}</p>`)}
      ${stage(chat ? "讨论范围" : "子问题", questionHtml || `<p class="context-node">${q ? esc(q.question) : chat ? "整个课题" : "子问题待选"}</p>`)}
      ${chat ? "" : stage("必选 · 已锁定", `<ul class="context-nodes">${t.core.map((r) => `<li class="context-node">${refCard(r)}${refOpen(r)}</li>`).join("") || `<li class="hint">暂无必选数据。</li>`}</ul>`)}
      ${stage(`可引用材料 · <span class="context-count">${sel.filter((o) => o.included).length}</span> 项已选`, `
        ${prominent.length ? `<ul class="context-nodes">${prominent.map(candidate).join("")}</ul>` : ""}
        ${others.length ? `<details class="mini"><summary>更多可引用材料（${others.length}）</summary><ul class="context-nodes">${others.map(candidate).join("")}</ul></details>` : ""}
        ${!sel.length ? `<p class="hint">暂无可选依据。</p>` : ""}
        ${sel.length && !display && !chat ? `<button type="button" id="cand-save">保存本次引用</button>` : ""}`)}
    </ol>
    ${t.snapshot ? snapshotHtml(t.snapshot) : ""}
  </section>`;
}

function anMapHtml(state, ui, t) {
  const m = ui.anMap;
  const head = `<div class="anmap"><div class="kv"><b>上下文地图（只读）</b> <button class="anmap-reload">刷新地图</button></div>`;
  if (!m || m.status === "loading") return `${head}<p class="hint">地图加载中…</p></div>`;
  if (m.status === "unwired") return `${head}<p class="hint">地图接口未就绪。</p></div>`;
  if (m.status === "error") return `${head}<p class="hint warn">地图暂不可用${m.message ? `：${esc(m.message)}` : ""}。</p></div>`;
  const data = m.data ?? {};
  const nodes = data.nodes ?? [];
  const edges = data.edges ?? [];
  const roleLabel = { core: "必选", selected: "已选", optional: "可选", context: "上下文" };
  const adopted = new Set((state.adoptions ?? []).filter((a) => a.decision === "adopt" && (!t.subquestionId || a.subquestionId === t.subquestionId)).map((a) => a.cardId));
  const excluded = new Set((state.adoptions ?? []).filter((a) => a.decision === "exclude" && (!t.subquestionId || a.subquestionId === t.subquestionId)).map((a) => a.cardId));
  const nodeLi = (n) => {
    const isCard = n.kind === "card";
    const isAdopted = isCard && adopted.has(n.id);
    const isExcluded = isCard && !isAdopted && excluded.has(n.id);
    const act = state.display?.readOnly || !isCard || !t.subquestionId ? ""
      : isAdopted ? `<button class="an-adopt undo" data-card="${esc(n.id)}" data-subq="${esc(t.subquestionId)}">撤回采用</button>`
        : n.adoptable ? `<button class="an-adopt" data-card="${esc(n.id)}" data-subq="${esc(t.subquestionId)}">采用</button>`
          : n.selectable ? `<span class="hint">不可采用：${esc(n.adoptBlockedReason ?? "未达采用条件")}</span>` : "";
    const gaps = (n.gaps ?? []).length ? ` <span class="hint">${esc((n.gaps ?? []).map((g) => g.label).join("；"))}</span>` : "";
    const tag = isAdopted ? ` <span class="badge">已采用</span>` : isExcluded ? ` <span class="badge warn">已排除</span>` : "";
    return `<li class="anmap-node" data-key="${esc(n.key)}"><span class="badge">${esc(fmtKind(n.kind))}</span> ${esc(n.label)}${n.version ? ` <span class="hint">${esc(humanVer(n.version))}</span>` : ""}${tag}${gaps}${act}</li>`;
  };
  const groups = ["core", "selected", "optional", "context"].map((role) => {
    const list = nodes.filter((n) => n.role === role);
    if (!list.length) return "";
    return `<details class="mini" ${role === "core" || role === "selected" ? "open" : ""}><summary>${roleLabel[role]}（${list.length}）</summary><ul class="anmap-nodes">${list.map(nodeLi).join("")}</ul></details>`;
  }).join("");
  const edgeLi = edges.slice(0, 40).map((e) => `<li>${esc(e.from)} → ${esc(e.to)} <span class="hint">${esc(e.edgeKind)}${e.establishedBy ? ` · ${esc(e.establishedBy)}` : ""}</span></li>`).join("");
  return `${head}<span class="hint">节点 ${nodes.length} · 关系 ${edges.length}${data.truncated ? "（已截断）" : ""}</span>
    ${groups || `<p class="hint">本课题暂无可用对象。</p>`}
    <details class="mini"><summary>关系（${edges.length}）</summary><ul class="anmap-edges">${edgeLi || `<li class="hint">暂无关系。</li>`}</ul></details>
  </div>`;
}

export function referenceMapHtml(state, ui, t) {
  const q = t.subquestionId ? state.subquestions.find((x) => x.id === t.subquestionId) : null;
  return `
    <p><b>课题「${esc(topicName(state, t.topicId) ?? t.topicId)}」${q ? ` → 子问题「${esc(q.question)}」` : ""}</b></p>
    <p class="hint">在地图上直接采用/排除（写入真实状态）；节点与关系均来自后端，前端不补造。</p>
    ${t.snapshot ? snapshotHtml(t.snapshot) : ""}
    ${anMapHtml(state, ui, t)}`;
}

// ── 右栏：推荐 / 结果 / 分析初稿 ────────────────────────────

const REPORT_NATURES = [["observation", "观察"], ["hypothesis", "假设"], ["interpretation", "解释"], ["to_verify", "待验证"], ["human_judgment", "人工判断"]];
const natureLabel = (n) => (REPORT_NATURES.find(([k]) => k === n)?.[1] ?? n);
const refDisplay = (r) => r.version ? `${r.label}（${humanVer(r.version)}）` : r.label;

/** 触发浏览器下载（本地服务带 content-disposition）。 */
function download(path) {
  const a = document.createElement("a");
  a.href = path; a.download = ""; document.body.append(a); a.click(); a.remove();
}

export function blockRowHtml(b, i, state, persisted = true) {
  const refLabels = (b.refs ?? []).map((r) => esc(r.label)).join("；");
  return `<div class="reprow" data-bid="${esc(b.id)}" data-draft="${b.draft ? "1" : ""}" data-refs="${esc(JSON.stringify(b.refs ?? []))}">
    <div class="repmove"><button class="rep-up" title="上移">↑</button><button class="rep-down" title="下移">↓</button><span class="hint">#${i + 1}</span></div>
    <select class="rep-nature">${REPORT_NATURES.map(([k, l]) => `<option value="${k}" ${k === b.nature ? "selected" : ""}>${l}</option>`).join("")}</select>
    <textarea class="rep-text" rows="2">${esc(b.text)}</textarea>
    <div class="rep-refs">${refLabels || `<span class="hint">（无引用）</span>`}</div>
    <div class="reprowactions">
      <span class="badge ${b.draft ? "warn" : "confirm"}">${b.draft ? "AI 草稿待确认" : "已确认"}</span>
      ${b.draft && persisted ? `<button class="rep-confirm">确认</button>` : ""}
      <button class="rep-del">删除</button>
    </div>
    ${(b.refs ?? []).filter((r) => r.kind !== "note").length ? `<div class="refchips">${b.refs.filter((r) => r.kind !== "note").map((r) => `<span class="refchip">${esc(refDisplay(r))}${state ? esc(reconTag(state, r.kind, r.id)) + esc(missingTag(state, r.kind, r.id)) : ""}${state && depMissingNote(state, r.kind, r.id) ? ` <span class="badge warn">${esc(depMissingNote(state, r.kind, r.id))}</span>` : ""} <button class="ref-back" data-kind="${esc(r.kind)}" data-id="${esc(r.id)}">回查</button></span>`).join("")}</div>` : ""}
    <div class="refnet-body"></div></div>`;
}

/** 块列表 HTML：已落库块（id 见于库内）才渲染确认按钮；未保存新增/草稿块一律不渲染。 */
export function repBlocksHtml(blocks, state, rep) {
  const persisted = new Set(rep.blocks.map((b) => b.id).filter(Boolean));
  return blocks.map((b, i) => blockRowHtml(b, i, state, !!b.id && persisted.has(b.id))).join("") || `<p class="hint">尚无块。</p>`;
}

export function reportHtml(state, ui, r) {
  const blocks = (ui.reportWorking && ui.reportWorking[r.id]) || r.blocks;
  return `<details class="mini rep" data-repid="${r.id}" ${r.id === ui.reportId ? "open" : ""}><summary>分析初稿 ${fmtVersion(r.revision)} · 钉住 ${r.pinned.resultIds.length} 结果${r.pinned.snapshotHash ? ` · 快照 ${r.pinned.snapshotHash.slice(0, 8)}…` : ""}</summary>
    <p class="hint">块＝性质＋固定引用；改动→预览→新版本。</p>
    <div class="repblocks">${repBlocksHtml(blocks, state, r)}</div>
    <div class="repaddrow">
      <select class="rep-newnature">${REPORT_NATURES.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
      <button class="rep-add">＋ 添加块</button>
      <button class="rep-draft">由任务生成草稿</button>
    </div>
    <input class="rep-reason" placeholder="修订原因（必填，留历史）"/>
    <div class="repaddrow">
      <button class="primary rep-preview">预览改动</button>
      <button class="rep-docx" data-repid="${r.id}">Word 导出</button>
      <button class="rep-trace" data-repid="${r.id}">追溯包</button>
    </div>
    <div class="rep-diff"></div>
    ${r.history.length ? `<details class="mini"><summary>历史（${r.history.length}）</summary>${r.history.map((h) => `<p class="hint">${fmtVersion(h.revision)} · ${esc(fmtTime(h.at))} · ${esc(h.reason)}</p>`).join("")}</details>` : ""}
  </details>`;
}

export function collectReportBlocks(repEl) {
  return [...repEl.querySelectorAll(".repblocks > .reprow")].map((row) => {
    let refs = [];
    try { refs = JSON.parse(row.dataset.refs || "[]"); } catch {}
    return { id: row.dataset.bid || undefined, nature: row.querySelector(".rep-nature").value, text: row.querySelector(".rep-text").value.trim(), refs, draft: row.dataset.draft === "1" };
  });
}

export function renderBlockDiff(el, diff, reportId) {
  if (diff.same) { el.innerHTML = `<p class="hint">未检测到块改动。</p>`; return; }
  const part = (label, arr, fmt) => arr.length ? `<p class="hint"><b>${label}</b> ${arr.map(fmt).join("；")}</p>` : "";
  el.innerHTML = `<div class="diffbox">
    ${part("新增", diff.added, (a) => `[${natureLabel(a.nature)}] ${esc(a.text)}`)}
    ${part("删除", diff.removed, (a) => `[${natureLabel(a.nature)}] ${esc(a.text)}`)}
    ${part("修改", diff.changed, (c) => `[${natureLabel(c.after.nature)}] ${esc(c.text)}（${c.fields.join("/")}）`)}
    ${part("顺序", diff.reordered, (o) => `#${o.from + 1}→#${o.to + 1}`)}
    <button class="primary rep-accept" data-repid="${reportId}" data-rev="${diff.baseRevision}">接受并保存为新版本</button></div>`;
}

export function resultHtml(state, r, readonly = false) {
  const atts = r.assetIds.map((id) => state.assets.find((a) => a.id === id)).filter(Boolean);
  return `<section class="mini analysis-result"><h3>结果 · ${esc(r.method)} ${r.reproducible ? `<span class="badge confirm">可复现</span>` : `<span class="badge warn">不可复现</span>`} · ${fmtVersion(r.revision)}</h3>
    <p>参数：${esc(r.params) || "（未填）"}</p>
    ${r.adoptedRecommendation ? `<p class="hint">采纳推荐：${esc(r.adoptedRecommendation)}</p>` : r.reason ? `<p class="hint">不采纳理由：${esc(r.reason)}</p>` : ""}
    ${r.note ? `<p class="hint">备注：${esc(r.note)}</p>` : ""}
    ${r.missing.length ? `<p class="hint">缺项：${r.missing.map(esc).join("；")}</p>` : ""}
    <p class="hint">来源附件：${atts.map((a) => esc(a.name) + " " + originalLink(a)).join(" · ") || "无"}</p>
    ${!readonly ? `<details class="mini"><summary>修订与历史</summary>
      <div class="resedit" data-rid="${r.id}">
        <input data-field="method" value="${esc(r.method)}"/>
        <textarea data-field="params" rows="2">${esc(r.params)}</textarea>
        <input data-field="note" value="${esc(r.note)}" placeholder="备注"/>
        <input data-field="reason" placeholder="修订原因（必填）"/>
        <button class="res-edit-save">保存修订</button>
      </div></details>` : ""}
    ${r.history.length ? `<details class="mini"><summary>历史（${r.history.length}）</summary>${r.history.map((h) => `<p class="hint">${fmtVersion(h.revision)} · ${esc(fmtTime(h.at))} · ${esc(h.reason)} · 方法 ${esc(h.method)}</p>`).join("")}</details>` : ""}
  </section>`;
}

/** B5：核心数据在快照之后是否被更新（用于「需要复核」提示）。 */
export function analysisUpstreamChanged(state, t) {
  if (!t.snapshot) return false;
  const at = t.snapshot.at;
  const changedAfter = (obj) => { const h = obj?.history ?? []; const last = h.length ? h[h.length - 1].at : (obj?.createdAt ?? ""); return last > at; };
  for (const r of t.core) {
    if (r.kind === "measurement") { const m = state.measurements.find((x) => x.id === r.id); if (m && changedAfter(m)) return true; }
    if (r.kind === "table") { const tb = state.tables.find((x) => x.id === r.id); if (tb && changedAfter(tb)) return true; }
    if (r.kind === "execution") { const e = state.executions.find((x) => x.id === r.id); if (e && (e.updatedAt ?? "") > at) return true; }
  }
  return false;
}

function sameKernel(a, b) {
  return a && b && a.recipe === b.recipe && a.tableId === b.tableId && a.item === b.item && a.before === b.before &&
    a.after === b.after && a.x === b.x && a.y === b.y && a.unit === b.unit;
}

export function analysisScriptHtml(ui, task) {
  const plan = ui.analysisScripts?.[task.id];
  if (!plan) return '<p class="hint">选择记录与上下文后，脚本和运行结果在此查看。</p>';
  const run = task.kernelRuns?.findLast((entry) => sameKernel(entry.spec, plan.spec));
  return '<section class="show-card analysis-script"><h3>处理脚本</h3><p>' + esc(plan.methodName) + '</p><p class="hint">' +
    esc(plan.sourceName) + ' · ' + plan.rowCount + ' 行 · ' + (plan.validatedByModel ? '模型已复核字段' : '已验证模板') +
    '</p><div class="show-actions"><button type="button" data-analysis-script-download>下载 Python</button>' +
    (run ? '<button type="button" class="primary" data-analysis-preview="' + esc(run.id) + '">预览结果</button>' :
      '<button type="button" class="primary" id="kernel-run"' + (ui.kernelBusy === task.id ? ' disabled>执行中…' : '>执行脚本') + '</button>') +
    '</div><p role="status" data-kernel-feedback>' + esc(ui.kernelErrors?.[task.id]) + '</p><details><summary>查看脚本</summary><pre>' +
    esc(plan.script.split("\n").map((line) => line.length > 320 ? line.slice(0, 320) + "…（下载包含完整输入）" : line).join("\n")) +
    '</pre></details></section>';
}

export function analysisRightHtml(state, ui) {
  const t = currentTask(state, ui);
  if (!t) return `<p class="hint">选择分析任务后：这里做推荐、提交结果、写分析初稿。</p>`;
  const rec = t.recommendation;
  const results = t.resultIds.map((id) => state.analysisResults.find((r) => r.id === id)).filter(Boolean);
  const reps = state.reports.filter((r) => r.taskId === t.id);
  const hasOutput = results.length > 0 || (t.kernelRuns?.length ?? 0) > 0;
  const method = kernelMethod(state, t);
  const readonly = isDisplay() || state.display?.readOnly;
  const pane = ui.analysisPanels?.[t.id] ?? (ui.reportId ? "report" : "");
  const toggle = (id, label) => `<button type="button" class="quiet" data-analysis-panel="${id}" aria-expanded="${pane === id}" aria-controls="analysis-panel-${id}">${label}</button>`;
  const primary = readonly ? "" : '<button type="button" class="primary" id="an-recommend"' +
    (rec ? ' disabled>方法已拟定' : '>拟定分析方法') + '</button><p class="action-feedback" role="status"></p>';
  const methods = rec?.methods?.length ? rec.methods : method ? [method] : [];
  const methodHtml = methods.length ? '<ul class="analysis-methods" aria-label="处理方法">' + methods.map((entry, index) => {
    const complete = (t.kernelRuns ?? []).some((run) => sameKernel(run.spec, entry.kernel)) ||
      results.some((result) => result.adoptedRecommendation === entry.name && result.assetIds.length);
    return '<li><button type="button" data-method-detail="' + index + '"><strong>' + esc(entry.name) + '</strong><span>' +
      (complete ? "已完成" : "待处理") + '</span><small>' +
      esc([entry.kernel ? "Python" : entry.software || "外部结果", entry.expectedArtifacts?.join("、")].filter(Boolean).join(" · ")) +
      '</small></button></li>';
  }).join("") + '</ul>' : "";
  const completed = methods.length ? methods.every((entry) => (t.kernelRuns ?? []).some((run) => sameKernel(run.spec, entry.kernel)) ||
    results.some((result) => result.adoptedRecommendation === entry.name && result.assetIds.length)) : hasOutput;
  const assembled = t.analysisOutputs?.at(-1);
  const mayEdit = !readonly;
  const warning = mayEdit && t.snapshot && ui.suppressRecheck !== t.id && analysisUpstreamChanged(state, t)
    ? `<div class="item recheck"><strong>数据有更新</strong><p>当前结果保留原快照，请复核后选择。</p>
      <div class="row"><button id="an-recheck">用新快照重新推荐</button><button id="an-keep">保留旧快照</button></div></div>` : "";
  let h = warning + (primary ? '<section class="analysis-next-step">' + primary + '</section>' : "") + methodHtml +
    (hasOutput ? '<button type="button" class="quiet" id="analysis-see-result">预览结果</button>' : "");

  if (mayEdit) h += '<div class="analysis-action-links">' + toggle("method", method ? "方法与验收" : "研究目的") +
    (hasOutput && !methods.length ? toggle("result", "提交外部结果") : "") +
    (hasOutput || reps.length ? toggle("report", reps.length ? "查看初稿" : "写分析初稿") : "") + '</div>';
  if (pane === "method") h += `<section class="show-card" id="analysis-panel-method"><h3>方法与验收</h3>
    <label for="an-purpose">研究目的</label><textarea id="an-purpose" rows="2">${esc(t.snapshot?.purpose || t.title)}</textarea>
    ${ui.anRecheck === t.id && ui.anRecheckList?.length ? '<p class="warn">引用有改动，请重新核对上下文；当前选择已保留。</p>' : ""}
    ${methods.map((entry) => `<div class="item"><h4>${esc(entry.name)}</h4>
      ${entry.acceptanceItems?.length ? '<ul>' + entry.acceptanceItems.map((item) => '<li>' + esc(item) + '</li>').join("") + '</ul>' : ""}
      ${entry.steps?.length ? '<ol>' + entry.steps.map((item) => '<li>' + esc(item) + '</li>').join("") + '</ol>' : ""}</div>`).join("")}
    ${rec?.unknowns?.length ? '<p class="hint">待核对</p><ul>' + rec.unknowns.map((item) => '<li>' + esc(item) + '</li>').join("") + '</ul>' : ""}</section>`;
  if (pane === "result") h += externalForm(rec);
  if (completed && mayEdit) h += '<button type="button" class="primary" data-assemble-analysis>汇总分析</button><p class="action-feedback" role="status"></p>';
  if (assembled) h += '<p><button type="button" class="quiet" data-output-file="' + esc(assembled.assetId) + '">下载分析汇总</button></p>';
  if (results.length) h += '<section class="analysis-results" tabindex="-1"><h3>已提交的结果</h3>' + results.map((r) => resultHtml(state, r, readonly)).join("") + '</section>';
  if (pane === "report") h += `<section class="show-card" id="analysis-panel-report"><h3>分析初稿</h3>
    ${reps.map((r) => reportHtml(state, ui, r)).join("") || '<button type="button" id="rep-create">新建初稿</button>'}</section>`;
  return h;
}

function externalForm(rec) {
  return `<section class="show-card" id="analysis-panel-result"><h3>提交外部结果</h3>
    <input id="res-method" aria-label="实际使用的方法" placeholder="实际使用的方法" />
    <textarea id="res-params" aria-label="关键参数" rows="2" placeholder="参数、软件和版本"></textarea>
    ${rec?.methods?.length ? '<select id="res-adopt" aria-label="采用的推荐方法"><option value="">采用其他方法</option>' + rec.methods.map((entry) => '<option value="' + esc(entry.name) + '">' + esc(entry.name) + '</option>').join("") + '</select><input id="res-reason" aria-label="改用其他方法的原因" placeholder="改用其他方法的原因" />' : ""}
    <input id="res-note" aria-label="备注" placeholder="备注（可选）" />
    ${filePicker("res-files", "result", { multiple: true })}
    <button class="primary" id="res-submit">保存结果</button><p class="action-feedback" role="status"></p></section>`;
}

export function showKernelPreview(state, run) {
  if (!run) return;
  return workbenchDialog("分析结果", '<div class="workbench-tabs" role="tablist" aria-label="结果页">' +
    [["plot","图表"],["rows","逐行结果"],["audit","来源与缺测"]].map(([id,label], index) =>
      '<button type="button" role="tab" tabindex="' + (index ? -1 : 0) + '" aria-selected="' + !index + '" aria-controls="result-page-' + id + '" data-result-tab="' + id + '">' + label + '</button>').join("") +
    '</div>' + kernelResultHtml(state, run).replace(/data-result-page="([^"]+)"/g, 'role="tabpanel" id="result-page-$1" data-result-page="$1"') +
    '<div class="show-actions"><label>结果格式 <select data-result-format><option value="csv">CSV 数据表</option><option value="json">JSON 结果与来源</option></select></label>' +
    '<button type="button" class="primary" data-export-result="' + esc(run.id) + '">下载结果</button></div>');
}

function methodDialog(state, task, index) {
  const method = task.recommendation?.methods?.[index] ?? kernelMethod(state, task);
  if (!method) return;
  const readonly = isDisplay() || state.display?.readOnly;
  const list = (label, entries) => entries?.length ? '<h3>' + label + '</h3><ul>' + entries.map((item) => '<li>' + esc(item) + '</li>').join("") + '</ul>' : "";
  const run = task.kernelRuns?.findLast((item) => sameKernel(item.spec, method.kernel));
  const result = task.resultIds.map((id) => state.analysisResults.find((entry) => entry.id === id))
    .findLast((entry) => entry?.adoptedRecommendation === method.name);
  workbenchDialog(method.name, '<p class="hint">' + esc(method.software || (method.kernel ? "Python" : "外部处理")) + '</p>' +
    (method.rationale ? '<p>' + esc(method.rationale) + '</p>' : '') + list("处理步骤", method.steps) + list("预期结果", method.expectedArtifacts) + list("核对条件", method.acceptanceItems) +
    (run ? '<button type="button" class="primary" data-analysis-preview="' + esc(run.id) + '">预览结果</button>' :
      method.kernel && !readonly ? '<button type="button" class="primary" data-analysis-script="' + index + '">生成处理脚本</button><p class="action-feedback" role="status"></p>' : '') +
    (result ? resultHtml(state, result, true) : '') +
    (!readonly && !method.kernel ? externalForm(task.recommendation) : ''));
  if (!method.kernel) {
    const dialog = document.querySelector("#workbench-dialog");
    if (dialog.querySelector("#res-adopt")) dialog.querySelector("#res-adopt").value = method.name;
    if (dialog.querySelector("#res-method")) dialog.querySelector("#res-method").value = method.name;
  }
}

// ── 事件 ────────────────────────────────────────────────────

function readTextFile(file) {
  return new Promise((res, rej) => { const rd = new FileReader(); rd.onload = () => res(rd.result); rd.onerror = rej; rd.readAsText(file); });
}

/** 报告编辑工作副本：未保存改动暂存于 ui.reportWorking[reportId]，refresh 后据此重渲染；接受后清空回落到库内状态。 */
function reportOf(box) {
  const id = box?.dataset?.repid;
  return id ? ctx.getState().reports.find((r) => r.id === id) ?? null : null;
}
function workingOf(rep) {
  const m = (ctx.ui.reportWorking ??= {});
  return (m[rep.id] ??= rep.blocks.map((b) => ({ ...b })));
}
function rowIndex(box, row) {
  return [...box.querySelectorAll(".repblocks > .reprow")].indexOf(row);
}
function renderRepBlocks(box, rep) {
  const holder = box.querySelector(".repblocks");
  if (holder) holder.innerHTML = repBlocksHtml(workingOf(rep), ctx.getState(), rep);
}

export function bindAnalysis(c) {
  ctx = c;
  const { api, ui, $, $$, refresh, refreshAfterJob, runBusy, runJob } = ctx;

  document.querySelector("#mid-content").addEventListener("click", (event) => {
    if (!event.target.closest("[data-analysis-script-download]")) return;
    const task = currentTask(ctx.getState(), ui);
    const file = task && ui.analysisScripts?.[task.id];
    if (!file) return;
    const url = URL.createObjectURL(new Blob([file.script], {type:"text/x-python"}));
    const link = document.createElement("a"); link.href = url; link.download = "locus-analysis.py"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  // 中栏：上下文地图交互（刷新地图 / 在地图上采用、排除 —— 均写真实状态）
  const referenceAction = async (ev) => {
    if (ev.target.classList.contains("anmap-reload")) { ctx.loadAnalysisMap?.({ force: true }); return; }
    if (ev.target.classList.contains("an-adopt")) {
      const btn = ev.target;
      const cardId = btn.dataset.card, subq = btn.dataset.subq;
      if (!btn.classList.contains("undo")) {
        await runBusy(btn, "记录采用", async () => {
          await api.adopt(cardId, subq, "adopt");
          ctx.setDirty(false); await refresh(); if (ev.target.closest("#workbench-dialog")) await openReferenceMap();
          ctx.setStatus("已采用到本子问题（独立于核对）");
        }); return;
      }
      // 撤回采用＝把该卡在本子问题标记为「任务排除」；后端排除语义必填原因，故就地展开原因输入（不代填默认）。
      const li = btn.closest(".anmap-node");
      const open = li?.querySelector(".an-unadopt");
      if (open) { open.querySelector(".an-unadopt-reason").focus(); return; }
      const wrap = document.createElement("span");
      wrap.className = "an-unadopt";
      wrap.dataset.card = cardId; wrap.dataset.subq = subq;
      wrap.innerHTML = `<input class="an-unadopt-reason" maxlength="80" placeholder="撤回（排除）原因，必填"/><button class="an-unadopt-ok">确认撤回</button><button class="an-unadopt-cancel">取消</button>`;
      btn.after(wrap);
      wrap.querySelector(".an-unadopt-reason").focus();
      return;
    }
    if (ev.target.classList.contains("an-unadopt-cancel")) { ev.target.closest(".an-unadopt")?.remove(); return; }
    if (ev.target.classList.contains("an-unadopt-ok")) {
      const wrap = ev.target.closest(".an-unadopt");
      const reason = wrap.querySelector(".an-unadopt-reason").value.trim();
      if (!reason) { ctx.notify("mid", "撤回采用需填写原因（后端「任务排除」必填）。"); return; }
      const { card: cardId, subq } = wrap.dataset;
      await runBusy(ev.target, "撤回采用", async () => {
        await api.adopt(cardId, subq, "exclude", reason);
        ctx.setDirty(false); await refresh(); if (ev.target.closest("#workbench-dialog")) await openReferenceMap();
        ctx.setStatus("已撤回采用：该卡在本子问题标记为排除（原因已记录）");
      }); return;
    }
  };
  const openReferenceMap = async () => {
    const state = ctx.getState();
    const task = currentTask(state, ui);
    if (!task) return;
    const dialog = workbenchDialog("引用关系", '<p role="status">正在读取引用关系…</p>');
    try {
      const data = await api.contextMap(task.id);
      if (dialog.open && dialog.querySelector("h2")?.textContent === "引用关系" && ui.taskId === task.id) {
        workbenchDialog("引用关系", referenceMapHtml(ctx.getState(), { anMap: { status: "ready", data } }, task));
      }
    } catch (error) {
      if (dialog.open && dialog.querySelector("h2")?.textContent === "引用关系") {
        workbenchDialog("引用关系", referenceMapHtml(ctx.getState(), { anMap: { status: "error", message: error.message } }, task));
      }
    }
  };
  document.querySelector("#mid-content").addEventListener("click", (event) => {
    if (event.target.dataset?.referenceMap !== undefined) void openReferenceMap();
    return referenceAction(event);
  });
  document.querySelector("#workbench-dialog")?.addEventListener("click", (event) => {
    if (event.target.classList.contains("anmap-reload")) return void openReferenceMap();
    return referenceAction(event);
  });
  // 中栏：保存候选选择（cand-save）
  document.querySelector("#mid-content").addEventListener("click", async (ev) => {
    if (ev.target.id === "cand-save") {
      if (isDisplay()) { ctx.notify("mid", "展示态不可保存：试选只留在本页。"); return; }
      const t = currentTask(ctx.getState(), ui); if (!t) return;
      await runBusy(ev.target, "保存引用", async () => {
        const sel = selOf(ui, t);
        const stored = new Set(t.optional.map((entry) => refKeyOf(entry.ref)));
        await api.setTaskCandidates(t.id, sel.filter((entry) => entry.included || stored.has(refKeyOf(entry.ref)))
          .map((entry) => ({ ref: entry.ref, included: entry.included })));
        resetSel(ui, t); await refresh(); ctx.setStatus("本次引用已保存。");
      }); return;
    }
  });

  // 中栏：勾选框即时同步到当前选择（不重渲染，保留滚动）
  document.querySelector("#mid-content").addEventListener("change", (ev) => {
    if (!ev.target.classList?.contains("cand-toggle")) return;
    const t = currentTask(ctx.getState(), ui); if (!t) return;
    const sel = selOf(ui, t); const i = Number(ev.target.dataset.idx);
    if (!sel[i]) return;
    sel[i].included = ev.target.checked;
    const leaf = ev.target.closest(".is-selectable");
    if (leaf) leaf.dataset.included = String(ev.target.checked);
    const count = ev.currentTarget.querySelector(".context-count");
    if (count) count.textContent = sel.filter((o) => o.included).length;
    if (!isDisplay()) ctx.setDirty(sel.some((o, idx) => o.included !== Boolean(t.optional[idx]?.included)));
  });

  // 右栏：分析相关动作（推荐 / 结果 / 报告 / 回查 / 导出）
  async function rightAction(ev) {
    try {
      const state = ctx.getState(), current = currentTask(state, ui);
      const trigger = ev.target.closest("[data-analysis-preview]");
      if (trigger || ev.target.id === "analysis-see-result") {
        if (!current) return;
        const run = trigger ? current.kernelRuns?.find((item) => item.id === trigger.dataset.analysisPreview) : visibleKernel(ui, current);
        if (run) showKernelPreview(state, run);
        else workbenchDialog("已提交的结果", current.resultIds.map((id) => state.analysisResults.find((item) => item.id === id))
          .filter(Boolean).map((item) => resultHtml(state, item, true)).join(""));
        return;
      }
      const detail = ev.target.closest("[data-method-detail]");
      if (detail && current) { methodDialog(state, current, Number(detail.dataset.methodDetail)); return; }
      const scriptButton = ev.target.closest("[data-analysis-script]");
      const fileButton = ev.target.closest("[data-analysis-file]");
      const aggregate = ev.target.closest("[data-assemble-analysis]");
      if (scriptButton || fileButton || aggregate) {
        const state = ctx.getState(), task = currentTask(state, ui);
        if (!task) return;
        if (aggregate) {
          await runJob(aggregate, "汇总分析", async () => {
            await api.assembleAnalysis(task.id);
            await refreshAfterJob();
            ctx.setStatus("分析汇总已生成，处理结果已加入数据库。");
            ctx.notifyAction?.("汇总已生成，可以下载或回查。");
          });
          return;
        }
        const index = Number((scriptButton ?? fileButton).dataset.analysisScript ?? fileButton?.dataset.analysisFile);
        const method = task.recommendation?.methods?.[index] ?? kernelMethod(state, task);
        if (!method) return;
        if (fileButton) {
          (ui.analysisPanels ??= {})[task.id] = "result";
          ctx.renderRight();
          if ($("#res-adopt")) $("#res-adopt").value = method.name;
          if ($("#res-method")) { $("#res-method").value = method.name; $("#res-method").focus(); }
          return;
        }
        await runJob(scriptButton, "准备处理脚本", async () => {
          const plan = await api.previewKernel(task.id, { methodIndex:index, spec:method.kernel });
          (ui.analysisScripts ??= {})[task.id] = { ...plan, methodName:method.name };
          if (currentTask(ctx.getState(), ui)?.id === task.id) {
            scriptButton.closest("dialog")?.close();
            ctx.renderMiddle();
            $(".analysis-script")?.scrollIntoView({ block: "nearest" });
          }
          ctx.setStatus("处理脚本已生成");
        });
        return;
      }
      const action = ev.target.closest("[data-analysis-panel]");
      if (action) {
        const task = currentTask(ctx.getState(), ui);
        if (!task) return;
        const panel = action.dataset.analysisPanel;
        const panels = (ui.analysisPanels ??= {});
        panels[task.id] = panels[task.id] === panel ? "" : panel;
        ctx.renderRight();
        if (panels[task.id]) {
          const target = $("#analysis-panel-" + panel);
          target?.setAttribute("tabindex", "-1");
          target?.scrollIntoView({ block: "nearest" });
          target?.focus({ preventScroll: true });
        } else $(`[data-analysis-panel="${panel}"]`)?.focus();
        return;
      }
      if (ev.target.id === "kernel-run" || ev.target.id === "kernel-history") {
        const state = ctx.getState(), task = currentTask(state, ui);
        if (!task) return;
        if (ev.target.id !== "kernel-run") {
          ui.kernelTask = task.id; ctx.renderMiddle();
          $("#kernel-result")?.scrollIntoView({ block: "nearest" });
          return;
        }
        if (state.display?.readOnly || ui.kernelBusy) return;
        const prepared = ui.analysisScripts?.[task.id];
        const method = prepared ? { kernel: prepared.spec } : kernelMethod(state, task);
        if (!method?.kernel) return;
        (ui.kernelErrors ??= {})[task.id] = "";
        ui.kernelBusy = task.id;
        (ui.kernelProgress ??= {})[task.id] = 0;
        ctx.renderMiddle(); ctx.renderRight();
        try {
          const started = await api.runKernel(task.id, { background: true, spec: method.kernel, sourceHash: prepared?.sourceHash, selection: workspaceSelection(state, task, selOf(ui, task)),
            purpose: task.snapshot?.purpose || task.title });
          for (;;) {
            const job = await api.getJob(started.jobId);
            ui.kernelProgress[task.id] = job.done;
            const meter = document.querySelector("[data-kernel-steps]");
            if (meter && ui.nav === "analysis" && ui.taskId === task.id) {
              meter.querySelectorAll("li").forEach((step, index) => {
                step.dataset.state = index < job.done ? "done" : index === job.done && job.status === "running" ? "active" : "";
              });
            }
            if (job.status === "error") throw new Error(job.error);
            if (job.status === "done") break;
            await new Promise((resolve) => setTimeout(resolve, 220));
          }
          ui.kernelTask = task.id;
          await ctx.refresh();
          if (ui.nav === "analysis" && ui.taskId === task.id) {
            ctx.setStatus("Python 运行完成");
            ctx.notifyAction?.("执行完成，可以预览结果。");
          }
        } catch (error) {
          ui.kernelErrors[task.id] = ctx.humanError(error).message;
        } finally {
          ui.kernelBusy = null;
          if (ui.nav === "analysis" && ui.taskId === task.id) { ctx.renderMiddle(); ctx.renderRight(); }
        }
        return;
      }
      if (ev.target.id === "an-recommend") {
        const t = currentTask(ctx.getState(), ui); if (!t || t.recommendation) return;
        const hint = ev.target.nextElementSibling;
        if (!t.subquestionId) { hint.textContent = "请先选择子问题。"; return; }
        const workoutPurpose = () => $("#an-purpose")?.value.trim() ?? (t.snapshot?.purpose || t.title).trim();
        const purpose = workoutPurpose();
        if (!purpose) { hint.textContent = "请填写研究目的。"; $("#an-purpose").focus(); return; }
        const sel = selOf(ui, t);
        const selectionHash = JSON.stringify(sel);
        const current = () => ui.nav === "analysis" && ui.topicId === t.topicId && ui.taskId === t.id;
        const unchanged = () => JSON.stringify(selOf(ui, t)) === selectionHash && workoutPurpose() === purpose;
        const payload = workspaceSelection(ctx.getState(), t, sel);
        await runJob(ev.target, "方法推荐", async () => {
          let r;
          try {
            r = await api.recommendMethods(t.id, purpose, payload);
          } catch (e) {
            if (!current()) throw e;
            const code = String(e?.details?.code ?? "");
            if (e?.status === 409 && code === "selection_stale") {
              const stale = e?.details?.stale ?? [];
              ui.anRecheck = t.id;
              ui.anRecheckList = stale.map((s) => (s?.ref ? `${s.ref.kind}:${s.ref.id}` : String(s?.refKey ?? "")));
              ctx.renderRight(); ctx.setStatus("范围已变：本次推荐已阻止，当前选择已保留");
              return;
            }
            if (e?.status === 409) { hint.textContent = "该任务的推荐正在运行。"; return; }
            if (e?.status === 422) {
              hint.textContent = e.message || "请复核当前选择。";
              if (/AI 未配置/.test(e.message)) hint.insertAdjacentHTML("beforeend", ' <button type="button" class="quiet" data-open-model-settings>配置模型</button>');
              return;
            }
            throw e;
          }
          if (current()) {
            ui.anRecheck = null; ui.anRecheckList = null;
            ctx.setStatus("上下文已冻结，正在推荐");
          }
          await ctx.pollJob(r.jobId, "方法推荐", current);
          if (!current() || !unchanged()) { await ctx.syncState(); return; }
          ctx.setDirty(false);
          resetSel(ui, t);
          await refreshAfterJob(); ctx.setStatus("方法推荐完成"); ctx.notifyAction?.("方法已生成，可查看验收项或运行分析。");
        }); return;
      }
      if (ev.target.id === "res-submit") {
        const t = currentTask(ctx.getState(), ui); if (!t) return;
        await runBusy(ev.target, "提交结果", async () => {
          const attachments = [];
          for (const f of [...($("#res-files").files ?? [])]) {
            if (/\.(pdf|xlsx|docx)$/i.test(f.name)) {
              attachments.push({ name: f.name, dataBase64: await readBase64(f) });
              continue;
            }
            const content = /^image\/(png|jpeg|webp)$/.test(f.type)
              ? await new Promise((res, rej) => { const rd = new FileReader(); rd.onload = () => res(rd.result); rd.onerror = rej; rd.readAsDataURL(f); })
              : await readTextFile(f);
            attachments.push({ name: f.name, content });
          }
          const r = await api.submitResult(t.id, { method: $("#res-method").value, params: $("#res-params").value, reason: $("#res-reason")?.value, note: $("#res-note").value, adoptedRecommendation: $("#res-adopt")?.value || undefined, attachments });
          ev.target.closest("dialog")?.close();
          await refresh(); ctx.setStatus(r.reproducible ? "结果已提交：可复现" : `结果已提交（不可复现：${r.missing.join("；")}）`);
        }); return;
      }
      if (ev.target.classList.contains("res-edit-save")) {
        const box = ev.target.closest(".resedit"); const rid = box.dataset.rid;
        const before = ctx.getState().analysisResults.find((r) => r.id === rid);
        const v = (f) => box.querySelector(`[data-field="${f}"]`).value;
        await runBusy(ev.target, "修订结果", async () => {
          await api.editResult(rid, { method: v("method"), params: v("params"), note: v("note"), reason: v("reason") });
          const fields = [];
          if (before) { if (v("params") !== before.params) fields.push("params"); if (v("method") !== before.method) fields.push("method"); }
          ctx.setDirty(false); await refresh(); ctx.setStatus("结果已修订（留历史，可复现性重算）");
          await ctx.noteChangeHits("result", rid, fields);
        }); return;
      }
      if (ev.target.id === "rep-create") {
        const t = currentTask(ctx.getState(), ui);
        await runBusy(ev.target, "新建报告", async () => {
          const r = await api.createReport(ui.topicId || t?.topicId, t?.id);
          ui.reportId = r.reportId; await refresh(); ctx.setStatus("初稿已建（钉住结果与快照）");
        }); return;
      }
      if (ev.target.classList.contains("rep-add")) {
        const box = ev.target.closest(".rep"); const rep = reportOf(box); if (!rep) return;
        const nature = box.querySelector(".rep-newnature").value;
        workingOf(rep).push({ id: "", nature, text: "", refs: [], draft: false });
        renderRepBlocks(box, rep);
        ctx.setDirty(true); return;
      }
      if (ev.target.classList.contains("rep-del")) {
        const box = ev.target.closest(".rep"); const rep = reportOf(box); if (!rep) return;
        const idx = rowIndex(box, ev.target.closest(".reprow"));
        if (idx >= 0) workingOf(rep).splice(idx, 1);
        renderRepBlocks(box, rep);
        ctx.setDirty(true); return;
      }
      if (ev.target.classList.contains("rep-up") || ev.target.classList.contains("rep-down")) {
        const box = ev.target.closest(".rep"); const rep = reportOf(box); if (!rep) return;
        const w = workingOf(rep); const idx = rowIndex(box, ev.target.closest(".reprow"));
        const j = ev.target.classList.contains("rep-up") ? idx - 1 : idx + 1;
        if (idx >= 0 && j >= 0 && j < w.length) { [w[idx], w[j]] = [w[j], w[idx]]; renderRepBlocks(box, rep); ctx.setDirty(true); }
        return;
      }
      if (ev.target.classList.contains("ref-back")) {
        const body = ev.target.closest(".reprow").querySelector(".refnet-body");
        const kind = ev.target.dataset.kind, id = ev.target.dataset.id;
        await runJob(ev.target, "来源回查", async () => {
          const r = await api.backtrace(kind, id, "both");
          const byKind = {};
          for (const n of r.nodes) (byKind[n.kind] ??= []).push(n.label);
          body.innerHTML = `<div class="diffbox">${Object.entries(byKind).map(([k, arr]) => `<p class="hint"><b>${esc(fmtKind(k))}</b> ${arr.map(esc).join("、")}</p>`).join("")}${r.pending.length ? `<p class="hint">缺项：${r.pending.map(esc).join("；")}</p>` : ""}</div>`;
          ctx.setStatus(`回查 ${r.nodes.length} 个节点`);
        }); return;
      }
      if (ev.target.classList.contains("rep-docx")) { download(`/api/reports/${encodeURIComponent(ev.target.dataset.repid)}/export.docx`); ctx.setStatus("Word 已导出（快照，外部编辑不回流）"); return; }
      if (ev.target.classList.contains("rep-trace")) { download(`/api/reports/${encodeURIComponent(ev.target.dataset.repid)}/traceability.zip`); ctx.setStatus("追溯包已导出（含版本索引/许可过滤/manifest）"); return; }
      if (ev.target.classList.contains("rep-confirm")) {
        const box = ev.target.closest(".rep"); const repId = box.dataset.repid;
        const bid = ev.target.closest(".reprow").dataset.bid;
        await runBusy(ev.target, "确认草稿块", async () => {
          await api.confirmReportBlock(repId, bid, "已人工核对");
          const w = ui.reportWorking?.[repId]; const b = w?.find((x) => x.id === bid); if (b) b.draft = false;
          await refresh(); ctx.setStatus("AI 草稿块已人工确认");
        }); return;
      }
      if (ev.target.classList.contains("rep-draft")) {
        const box = ev.target.closest(".rep"); const repId = box.dataset.repid;
        await runBusy(ev.target, "生成草稿", async () => {
          const r = await api.draftReport(repId);
          const rep = reportOf(box); if (!rep) return;
          const w = workingOf(rep);
          for (const b of (r.blocks ?? [])) w.push({ ...b, id: "" });
          renderRepBlocks(box, rep);
          ctx.setDirty(true); ctx.setStatus(`草稿块 ${r.blocks.length} 个已入编辑器（未保存，须预览→接受）`);
        }); return;
      }
      if (ev.target.classList.contains("rep-preview")) {
        const box = ev.target.closest(".rep"); const repId = box.dataset.repid;
        let blocks;
        try { blocks = collectReportBlocks(box); }
        catch (e) { const h = ctx.humanError(e); ctx.setError("right", { panel: "right", message: h.message, detail: h.detail, retry: null }); return; }
        if (!blocks.length) { ctx.notify("right", "至少需要一个块。"); return; }
        await runBusy(ev.target, "预览改动", async () => {
          const r = await api.previewReport(repId, blocks);
          renderBlockDiff(box.querySelector(".rep-diff"), r.diff, repId);
          ctx.setStatus(r.diff.same ? "未检测到改动。" : "已生成块级 diff，确认后接受为新版本。");
        }); return;
      }
      if (ev.target.classList.contains("rep-accept")) {
        const box = ev.target.closest(".rep"); const repId = ev.target.dataset.repid; const baseRevision = Number(ev.target.dataset.rev);
        const reason = box.querySelector(".rep-reason").value.trim();
        if (!reason) { ctx.notify("right", "报告修订必须填写原因（留历史）。"); return; }
        const blocks = collectReportBlocks(box);
        await runBusy(ev.target, "接受改动", async () => {
          const r = await api.applyReport(repId, baseRevision, blocks, reason);
          if (ui.reportWorking) delete ui.reportWorking[repId];
          ui.reportId = repId; ctx.setDirty(false); await refresh(); ctx.setStatus(`改动已接受：新版本 ${fmtVersion(r.revision)}（留历史）`);
        }); return;
      }
    } catch (e) { const h = ctx.humanError(e); ctx.setError("mid", { panel: "mid", message: h.message, detail: h.detail, retry: null }); }
  }
  document.querySelector("#right-content").addEventListener("click", rightAction);
  document.querySelector("#mid-content").addEventListener("click", (event) => {
    if (event.target.id === "kernel-run" || event.target.closest("[data-analysis-preview]")) void rightAction(event);
  });

  const dialog = document.querySelector("#workbench-dialog");
  dialog?.addEventListener("keydown", (event) => {
    const tab = event.target.closest("[data-result-tab]");
    if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const tabs = [...dialog.querySelectorAll("[data-result-tab]")];
    const index = tabs.indexOf(tab);
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 :
      (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    event.preventDefault();
    tabs[next].click();
    tabs[next].focus();
  });
  dialog?.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-result-tab]");
    if (tab) {
      dialog.querySelectorAll("[data-result-tab]").forEach((button) => {
        button.setAttribute("aria-selected", String(button === tab)); button.tabIndex = button === tab ? 0 : -1;
      });
      dialog.querySelectorAll("[data-result-page]").forEach((page) => { page.hidden = page.dataset.resultPage !== tab.dataset.resultTab; });
      return;
    }
    const button = event.target.closest("[data-export-result]");
    if (button) {
      const run = currentTask(ctx.getState(), ui)?.kernelRuns?.find((entry) => entry.id === button.dataset.exportResult);
      if (!run) return;
      const csv = dialog.querySelector("[data-result-format]").value === "csv";
      const pairs = run.spec.recipe === "paired_values";
      const rows = [["原表行号","对象",pairs ? run.spec.before : run.spec.x,pairs ? run.spec.after : run.spec.y,"差值"],
        ...run.rows.map((row) => [row.sourceRow + 1,row.label,row.x.raw,row.y.raw,row.delta ?? ""])];
      const text = csv ? "\ufeff" + rows.map((row) => row.map((value) => '"' + String(value).replace(/"/g,'""') + '"').join(",")).join("\r\n") : JSON.stringify(run,null,2);
      const url = URL.createObjectURL(new Blob([text], {type: csv ? "text/csv;charset=utf-8" : "application/json"}));
      const link = document.createElement("a"); link.href = url; link.download = "locus-analysis-result." + (csv ? "csv" : "json"); link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    if (event.target.closest("[data-analysis-script],[data-analysis-preview],#res-submit")) void rightAction(event);
  });

  // 右栏：报告块内联编辑 —— 文本/性质实时写入工作副本，refresh 不丢已改内容（N5）。
  const syncRepField = (ev) => {
    const el = ev.target, cls = el?.classList;
    if (!cls || !(cls.contains("rep-text") || cls.contains("rep-nature"))) return;
    const box = el.closest(".rep"); const rep = reportOf(box); if (!rep) return;
    const idx = rowIndex(box, el.closest(".reprow")); if (idx < 0) return;
    const b = workingOf(rep)[idx]; if (!b) return;
    if (cls.contains("rep-text")) b.text = el.value; else b.nature = el.value;
  };
  document.querySelector("#right-content").addEventListener("input", syncRepField);
  document.querySelector("#right-content").addEventListener("change", syncRepField);

  // 文档级：上游复核（重算 / 保留旧快照）
  document.addEventListener("click", (ev) => {
    const t = ev.target;
    if (t.id === "an-recheck") {
      const task = currentTask(ctx.getState(), ui); if (!task?.snapshot) return;
      const originTopic = task.topicId;
      const sel = task.optional.map((o) => ({ ref: o.ref, included: !!o.included }));
      const payload = workspaceSelection(ctx.getState(), task, sel);
      runJob(t, "重新推荐", async () => {
        let r;
        try { r = await api.recommendMethods(task.id, task.snapshot.purpose, payload); }
        catch (e) { if (e?.status === 422) { ctx.notify("right", e.message || "复核后重试：选择不被接受。"); return; } throw e; }
        await ctx.pollJob(r.jobId, "方法推荐");
        if (originTopic !== ui.topicId) return; ui.suppressRecheck = null; await refreshAfterJob(); ctx.setStatus("已按新快照重新推荐");
      });
      return;
    }
    if (t.id === "an-keep") { const task = currentTask(ctx.getState(), ui); ui.suppressRecheck = task?.id ?? null; ctx.renderRight(); ctx.setStatus("保留旧快照（已忽略复核提示）"); return; }
  });
}
