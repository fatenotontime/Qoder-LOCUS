/** 文献提取、逐项核对与审阅队列。 */
import { sourceLocation } from "../files.js";
import { esc } from "../views.js";
import { fmtEnum, fmtReview, fmtUnknowns, fmtUncertain, fmtValue, fmtVersion } from "../format.js";
import { sproutArtHtml } from "./knowledge-stage.js";

const ROLE_LABEL = { fulltext: "正文", supplement: "补充材料", other: "其他" };

let ctx = null;

/**
 * 幂等键（合同 §6.3）：由本次请求输入决定——同一表单重复点击得到同键同输入 → 后端复用既有 run；
 * 改了附件/目的即换键，不会把新意图当成旧任务的重放。
 */
function kzKey(o) {
  const s = `${o.paperId}|${[...o.attachmentIds].sort().join(",")}|${o.topicId ?? ""}|${o.subquestionId ?? ""}|${o.questionText ?? o.purpose}|${o.scopeNote ?? ""}|${o.previousRunId ?? ""}`;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (((h << 5) + h) + s.charCodeAt(i)) >>> 0;
  return `kz7_${h.toString(16)}_${s.length}`;
}

// 运行属于发起的课题和文献。浏览别的材料只切换视图。
const jobsByScope = new Map();
const knowledgePolls = new Map();
const runKey = (topicId, paperId) => JSON.stringify([topicId || "", paperId || ""]);
const activeJob = (ui) => jobsByScope.get(runKey(ui.topicId, ui.paperId));
const running = (job) => ["running", "paused", "interrupted"].includes(job?.run?.status);
const canReviewDraft = (state, row) => !state.display?.readOnly || Boolean(state.display?.showcase?.knowledgeRunId &&
  row.item?.payload?.createdFromRunId === state.display.showcase.knowledgeRunId);

function currentRunFromState(state, ui) {
  if (ctx?.ui !== ui || !ui.paperId || activeJob(ui)) return;
  const run = [...(state.knowledge?.extractionRuns ?? [])]
    .filter((r) => r.topicId === ui.topicId && r.paperRef?.id === ui.paperId && !state.exercise?.baselineRuns.includes(r.id))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (!run) return;
  const job = { key: runKey(ui.topicId, ui.paperId), run, id: null, receipts: receiptIds(run) };
  jobsByScope.set(job.key, job);
  if (running(job) && !state.display?.readOnly) pollKnowledgeRun(job);
}

function receiptIds(run) {
  return new Set((run?.chunks ?? []).flatMap((c) => c.receipt?.cardIds ?? []));
}

function renderStageParts({ queue = false, incoming = [] } = {}) {
  if (ctx.ui.nav !== "knowledge") return;
  const state = ctx.getState(), ui = ctx.ui;
  const stage = document.querySelector("[data-kz-stage]");
  const chunks = document.querySelector("[data-kz-chunks]");
  const material = document.querySelector("[data-kz-material-meta]");
  const topStatus = document.querySelector("[data-kz-top-status]");
  if (stage) {
    const detailsOpen = stage.querySelector("details.kz-run-details")?.open;
    const focus = stage.contains(document.activeElement) ? document.activeElement.dataset.kzRunAction : null;
    const next = stageHtml(state, ui, Boolean(ui.kzReviewId));
    // Avoid restarting the pose and moving focus on every identical poll.
    if (stage.dataset.rendered !== next) {
      stage.innerHTML = next; stage.dataset.rendered = next;
      if (detailsOpen) stage.querySelector("details.kz-run-details")?.setAttribute("open", "");
      if (focus) [...stage.querySelectorAll("[data-kz-run-action]")].find((b) => b.dataset.kzRunAction === focus)?.focus({ preventScroll: true });
    }
  }
  if (chunks) {
    const next = chunkStripHtml(activeJob(ui));
    if (chunks.dataset.rendered !== next) { chunks.innerHTML = next; chunks.dataset.rendered = next; }
  }
  const start = document.querySelector("[data-kz-start]");
  if (start) {
    start.hidden = running(activeJob(ui));
    start.textContent = activeJob(ui) ? "再次提取" : "开始提取";
  }
  if (material) {
    const next = materialText(state, ui);
    if (material.textContent !== next) material.textContent = next;
  }
  if (topStatus) {
    const next = stageStats(state, ui).summary;
    if (topStatus.textContent !== next) topStatus.textContent = next;
  }
  if (queue && !ui.kzReviewId && ui.kzPanel !== "themes") updateQueue({ incoming });
}

async function syncKnowledgeState() {
  await ctx.syncState();
}

function pollKnowledgeRun(job) {
  if (!job.run?.id || knowledgePolls.has(job.run.id)) return;
  const id = job.run.id;
  const follow = async () => {
    for (;;) {
      const result = await ctx.api.knowledgeRun(id);
      if (jobsByScope.get(job.key) !== job) return;
      const next = result.run;
      const fresh = [...receiptIds(next)].filter((cid) => !job.receipts.has(cid));
      job.run = next;
      job.id = result.jobId;
      job.activeChunk = result.job?.activeChunk;
      job.readError = "";
      if (next.status !== "running") job.pausedRequested = false;
      if (fresh.length || next.status !== "running") await syncKnowledgeState();
      if (fresh.length) {
        fresh.forEach((cid) => job.receipts.add(cid));
        const arrivals = ctx.ui.kzNewCards ??= new Map();
        arrivals.set(job.key, new Set([...(arrivals.get(job.key) ?? []), ...fresh]));
      }
      if (activeJob(ctx.ui) === job) {
        renderStageParts({ queue: Boolean(fresh.length), incoming: fresh });
        if (fresh.length) sproutEvent("review", `${id}:${fresh.join(",")}`);
      }
      if (next.status !== "running") return;
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
  };
  knowledgePolls.set(id, follow().catch((error) => {
    job.readError = ctx.humanError(error).message;
    if (activeJob(ctx.ui) === job) renderStageParts();
  }).finally(() => knowledgePolls.delete(id)));
}

let sproutPulseTimer;
function sproutEvent(pose, token) {
  const { ui } = ctx;
  if (ui.nav !== "knowledge" || ui.kzLastPulse === token) return;
  ui.kzLastPulse = token;
  const art = document.querySelector("[data-kz-stage] .kz-sprout-art");
  if (!art) return;
  art.dataset.pulse = pose;
  clearTimeout(sproutPulseTimer);
  sproutPulseTimer = setTimeout(() => {
    if (art.isConnected) delete art.dataset.pulse;
  }, pose === "review" ? 650 : 600);
}

const KZ_PART = (c) => ({ confirm: "cand", skip: "skip", exclude: "excl", need_info: "info" })[c.audit] ?? "todo";
const KZ_STATUS = { todo: "待审", info: "待补", cand: "已审可引用", skip: "已跳过", excl: "已排除" };
/** 卡片归属的文献条目：显式 paperId 优先，旧数据按原件→论文附件回查（与服务端迁移口径一致）。 */
const kzCardPaper = (state, c) => c.paperId ?? state.attachments?.find((a) => a.assetId === c.assetId)?.paperId ?? "";
const kzPaperInTopic = (state, ui, paper) => (!ui.topicId ? true : (state.papers.find((p) => p.id === paper)?.topicIds?.includes(ui.topicId) ?? false));
const kzCards = (state, ui) => state.cards.filter((c) => { if (c.mechanical) return false; const pid = kzCardPaper(state, c); if (!kzPaperInTopic(state, ui, pid)) return false; return ui.paperId ? pid === ui.paperId : true; });

function firstQuote(c) {
  return c.spans?.find((s) => s.matched)?.quote || c.locator?.sectionQuote || "";
}

// ── E3 分项审阅：知识项 / 条件 / 引文（数据随 /api/state 到达，动作走 §8.1 端点）──

const kzEnv = (state, coll, id) => (state.knowledge?.[coll] ?? []).find((e) => e.id === id) ?? null;
const kzItems = (state, cardId) => (state.knowledge?.items ?? []).filter((e) => e.payload?.cardId === cardId);

/** 按钉住的版本读 payload（§4.2 旧版从 history 读，界面不退回最新版冒充）。 */
const kzEnvAt = (state, coll, ref) => {
  const env = kzEnv(state, coll, ref?.id);
  if (!env) return null;
  if (env.revision === ref.revision) return env.payload ?? {};
  const hit = (env.history ?? []).find((h) => h.revision === ref.revision);
  return hit ? hit.payload ?? {} : null;
};

/** 引用落后于引文当前版：不自动升级，只给人工「改绑当前版」入口（§4.6.9）。 */
function kzEvFollowHtml(state, ref, cls, extra) {
  const env = kzEnv(state, "evidence", ref?.id);
  if (!env || ref.revision === env.revision) return "";
  const at = kzEnvAt(state, "evidence", ref);
  return `<div class="kv stalev">本处引用${esc(fmtVersion(ref.revision))}：${esc(fmtEnum(at?.locationStatus))}`
    + `<button class="${cls}" ${extra} data-evid="${esc(ref.id)}" data-to="${esc(env.revision)}">改绑当前版</button>`
    + `<span class="hint">定位后不自动升级，改绑即回待审</span></div>`;
}

/** 一条引文：逐字原文可回查、定位状态由服务端给出；多处命中时列出全部出现位置供人工选定（含当前默认处）。 */
function kzEvidenceHtml(state, ref, follow = "", readOnly = false, index = null) {
  const env = kzEnv(state, "evidence", ref.id);
  if (!env) return `<div class="kv warn">引文对象缺失（${esc(ref.id)}）：请重新提取或改为人工记录。</div>`;
  const pinned = kzEnvAt(state, "evidence", ref);
  if (!pinned) return `<p class="hint">所引版本暂不可读。</p>`;
  const quote = index === null ? "" : `<button type="button" data-kz-quote-index="${index}">在原文中看</button>`;
  if (readOnly) return `<div class="kzev"><q>${esc(pinned.quote)}</q> ${quote}</div>`;
  const p = env.payload ?? {};
  const cur = p.locator?.type === "text" ? p.locator.start : null;
  const offs = [...new Set([cur, ...(p.candidates ?? []).map((c) => c.locator?.start)].filter((s) => typeof s === "number"))].sort((a, b) => a - b);
  const picks = offs.length > 1
    ? `<div class="kzcands">出现位置：${offs.map((s, i) => `<button class="kz-pick${s === cur ? " now" : ""}" data-evid="${esc(env.id)}" data-rev="${env.revision}" data-start="${s}" data-quote="${esc(p.quote)}">第${i + 1}处${s === cur ? "（当前）" : ""}</button>`).join("")}</div>`
    : "";
  return `<div class="kzev">
    <div class="kv"><q>${esc(pinned.quote)}</q> ${quote}
      <span class="badge">${esc(fmtEnum(p.locationStatus))}</span><span class="hint">${esc(fmtVersion(env.revision))}</span></div>
    ${picks}
    <details class="mini kz-locate"><summary>修订引文定位</summary><div class="kv"><input class="kz-quote" data-evid="${esc(env.id)}" data-rev="${env.revision}" value="${esc(p.quote)}" placeholder="逐字粘贴要定位的原句" /><button class="kz-resolve" data-evid="${esc(env.id)}" data-rev="${env.revision}">定位</button></div></details>
    ${follow}
  </div>`;
}

/** 条件编辑：一次给出全部条件（服务端按整组替换），改动的条件回待审（§4.2）。 */
function kzCondEditHtml(env, conds) {
  const rows = conds.map((c) => {
    const v = c.value ?? {};
    const isScalar = v.kind === "scalar";
    const head = `<div class="kzcond-edit" data-condid="${esc(c.id)}">`;
    const name = `<input class="kcf-field" value="${esc(c.field?.raw ?? "")}" placeholder="条件名" />`;
    const raw = `<input class="kcf-raw" value="${esc(v.raw ?? "")}" placeholder="原样写法" />`;
    const num = `<input class="kcf-num" value="${isScalar ? esc(v.value ?? "") : ""}" placeholder="数值" />`;
    const unit = `<input class="kcf-unit" value="${isScalar ? esc(v.unit ?? "") : ""}" placeholder="单位" />`;
    const btn = `<button class="kcf-save" data-ctxid="${esc(env.id)}" data-rev="${env.revision}">改条件</button>`;
    const kind = `<span class="hint">${esc(fmtEnum(v.kind))}</span>`;
    return head + name + raw + num + unit + btn + kind + `</div>`;
  }).join("");
  return `<details class="kcedit"><summary>改条件（改动即回待审，留空即不改值）</summary>${rows}</details>`;
}

/** 条件对象：逐项审核；未审条件会挡住知识项确认（§4.2 顺序）。 */
function kzContextHtml(state, ref, allowFollow = true) {
  const env = allowFollow ? kzEnv(state, "contexts", ref.id) : kzEnvAt(state, "contexts", ref);
  if (!env) return `<div class="kv warn">条件对象缺失（${esc(ref.id)}）。</div>`;
  const p = allowFollow ? env.payload ?? {} : env;
  const conds = p.conditions ?? [];
  const condEv = (c) => (allowFollow ? (c.evidenceRefs ?? []).map((r) => kzEvidenceHtml(state, r,
    kzEvFollowHtml(state, r, "kef-cond", `data-ctxid="${esc(env.id)}" data-rev="${esc(env.revision)}" data-condid="${esc(c.id)}"`))).join("") : "");
  const rows = conds.map((c) => `<div class="kzcond"><span class="badge">${esc(fmtReview(c.review?.status))}</span> ${esc(c.field?.raw ?? "条件")}＝${esc(fmtValue(c.value))}<span class="hint">${esc(fmtEnum(c.obtainedBy))}</span>${allowFollow && c.review?.status === "pending" ? `<button class="kc-ok" data-ctxid="${esc(env.id)}" data-rev="${env.revision}" data-condid="${esc(c.id)}">确认</button>` : ""}${allowFollow && c.evidenceRefs?.length ? `<details class="mini kz-condition-source"><summary>条件出处</summary>${condEv(c)}</details>` : ""}</div>`).join("");
  return `<div class="kzctx"><div class="kv">适用条件（${esc(fmtReview(p.review?.status))}）${allowFollow ? `<input class="kc-basis" data-ctxid="${esc(env.id)}" placeholder="条件核对依据" /><button class="kc-all" data-ctxid="${esc(env.id)}" data-rev="${env.revision}">确认条件清单</button>` : ""}</div>
    ${rows || `<div class="kv hint">该项未绑条件。</div>`}
    ${allowFollow && conds.length ? kzCondEditHtml(env, conds) : ""}
    ${p.unknowns?.length ? `<div class="kv">条件未知项：${esc(fmtUnknowns(p.unknowns))}</div>` : ""}
  </div>`;
}

/** 一个知识项：内容＋值＋条件＋引文＋未知＋版本；动作只有确认/待补/排除，依据必填。 */
function kzItemHtml(state, env, ui, { withFooter = false, readOnly = false } = {}) {
  const pinned = ui.kiView && ui.kiView.id === env.id ? ui.kiView : null;
  const p = pinned ? pinned.payload : env.payload ?? {};
  const rev = pinned ? pinned.revision : env.revision;
  const history = env.history ?? [];
  const evRefs = (p.evidenceRefs ?? []).map((b) => b.ref ?? b);
  const ctxRefs = p.contextRefs ?? [];
  const o = p.origin ?? {};
  const nature = fmtEnum(p.nature);
  const head = `<header class="kihead"><div class="ki-meta"><span class="badge">${esc(nature)}</span>
    <span class="badge">${esc(fmtReview(p.review?.status))}</span><span class="hint">${esc(fmtVersion(rev))}${pinned ? " · 旧版只读" : ""}</span></div><h3>${esc(p.text)}</h3></header>`;
  const unc = p.value?.uncertainty ? ` · ${esc(fmtUncertain(p.value))}` : "";
  const scalar = p.value?.kind === "scalar" && p.value.value != null;
  const facts = `<div class="kv kz-facts"><strong>${p.nature === "observation" ? "观测值" : "要点"}</strong>${scalar ? `<div class="kz-value"><span><b>${esc(p.value.value)} ${esc(p.value.unit || "")}</b></span><span class="hint">原文写法 ${esc(p.value.raw || "未提供")}</span></div>` : `<p>${esc(p.value ? fmtValue(p.value) : "未提供")}${unc}</p>`}</div>
    <div class="kv hint">${esc([p.subject?.raw, p.predicate?.raw].filter(Boolean).join(" · "))}</div>`;
  const scope = p.scopeText ? `<div class="kv">范围：${esc(p.scopeText)}</div>` : "";
  const unk = p.unknowns?.length ? `<div class="kv">未知：${esc(fmtUnknowns(p.unknowns))}</div>` : "";
  const who = fmtEnum(o.sourceClass);
  const by = o.createdBy === "human" ? "人工记录" : o.createdBy === "import" ? "导入摘录" : "模型摘录";
  const sec = o.secondaryCitation ? "（二手转引）" : "";
  const origin = `<div class="kv">来源：${esc(who)}｜${esc(by)}${esc(sec)}</div>`;
  const ev = evRefs.map((r, i) => kzEvidenceHtml(state, r,
    pinned || readOnly ? "" : kzEvFollowHtml(state, r, "kef-item", `data-iid="${esc(env.id)}" data-rev="${esc(env.revision)}"`), Boolean(pinned || readOnly), i)).join("");
  const canFollow = !pinned && !readOnly;
  const ctx = ctxRefs.map((r) => kzContextHtml(state, r, canFollow)).join("");
  const conditions = ctxRefs.flatMap((ref) =>
    (canFollow ? kzEnv(state, "contexts", ref.id)?.payload : kzEnvAt(state, "contexts", ref))?.conditions ?? []);
  const conditionSummary = conditions.slice(0, 2).map((condition) =>
    [condition.field?.raw, fmtValue(condition.value)].filter(Boolean).join(" ")).join(" · ");
  const opts = history.map((h) => `<option value="${esc(h.revision)}">${esc(fmtVersion(h.revision))}（${esc(h.reason)}）</option>`).join("");
  const picker = history.length ? `<select class="ki-old"><option value="">回查旧版</option>${opts}</select>` : "";
  const basis = `<input class="ki-basis" placeholder="核对依据（必填）" />`;
  const btnOk = `<button class="ki-ok" data-iid="${esc(env.id)}" data-rev="${esc(env.revision)}">确认</button>`;
  const btnInfo = `<button class="ki-info" data-iid="${esc(env.id)}" data-rev="${esc(env.revision)}">待补</button>`;
  const btnOut = `<button class="ki-out" data-iid="${esc(env.id)}" data-rev="${esc(env.revision)}">排除</button>`;
  const rawVal = esc(p.value?.raw ?? "");
  const numVal = esc(p.value?.value ?? "");
  const unitVal = esc(p.value?.unit ?? "");
  const scopeVal = esc(p.scopeText ?? "");
  const edit = `<details class="kiedit"><summary>改值/范围（改动即生成新版并回待审）</summary>
    <input class="ki-raw" value="${rawVal}" placeholder="原样写法，如 0.8 s" />
    <input class="ki-num" value="${numVal}" placeholder="数值，如 0.8" />
    <input class="ki-unit" value="${unitVal}" placeholder="单位，如 s" />
    <input class="ki-scope" value="${scopeVal}" placeholder="适用范围（可空）" />
    <button class="ki-save" data-iid="${esc(env.id)}" data-rev="${esc(env.revision)}">保存</button>
  </details>`;
  const acts = pinned
    ? `<div class="kiacts"><button class="ki-back" data-iid="${esc(env.id)}">回到当前版</button></div>`
    : readOnly ? "" : `<div class="kiacts">${withFooter ? "" : basis + btnOk + btnInfo + btnOut}${picker}</div>${edit}`;
  return `<div class="kitem${pinned ? " oldview" : ""}" data-iid="${esc(env.id)}" data-rev="${esc(env.revision)}">${head}${facts}
    ${ctx ? `<details class="mini kz-condition-section"><summary>适用条件${conditionSummary ? " · " + esc(conditionSummary) : ""}${conditions.length > 2 ? " · 共" + conditions.length + "项" : ""}</summary>${ctx}</details>` : ""}
    ${ev ? `<details class="mini kz-quotes"><summary>引文与定位 <span>${evRefs.length}</span></summary>${ev}</details>` : ""}
    ${(scope || unk || origin) ? `<details class="mini kz-scope"><summary>范围、来源与缺项</summary>${scope}${origin}${unk}</details>` : ""}${acts}</div>`;
}

/** 旧卡显式结构化（§4.6.6）：一次一张卡，人工填写，不做全库自动转换。 */
function kzStructFormHtml(card) {
  return `<div class="kzstruct">
    <p class="hint">结构化＝把这张旧卡的判断改写成「引文＋条件＋知识项」，旧文本保留可回查；生成后一律待审。</p>
    <label>引文（逐字粘贴原文）<input class="ks-quote" value="${esc(firstQuote(card) || card.rawText.slice(0, 60))}" /></label>
    <label>引文来源<select class="ks-src"><option value="card">本卡记录</option><option value="asset">原件正文</option></select></label>
    <p class="hint">「本卡记录」＝在这张卡已归档的文字内逐字定位；「原件正文」＝锚定文献原件，需粘贴原件里的连续句子（版本由服务端锚定，不自称）。</p>
    <label>知识项文本<input class="ks-text" value="${esc(card.rawText.slice(0, 120))}" /></label>
    <div class="ksrow"><input class="ks-raw" placeholder="原样写法，如 0.8 s" /><input class="ks-num" placeholder="数值" /><input class="ks-unit" placeholder="单位" /></div>
    <label>条件（可空）<input class="ks-cond" placeholder="如：温度＝25 °C" /></label>
    <button class="ks-go" data-cid="${esc(card.id)}" data-rev="${card.revision}">结构化</button>
  </div>`;
}

/** 主题区：成员与「当前认识」（当前认识只允许已确认项，§4.7）。 */
function kzThemesHtml(state, ui) {
  const themes = state.knowledge?.themes ?? [];
  const pool = (state.knowledge?.items ?? []).filter((e) => !ui.topicId || (e.payload?.topicIds ?? []).includes(ui.topicId));
  const confirmed = pool.filter((e) => e.payload?.review?.status === "confirmed");
  if (!ui.topicId) return `<div class="kzthemes"><p class="hint warn">先在顶部选择课题：主题按课题归属，成员不能跨课题混入。</p></div>`;
  if (!pool.length) return `<div class="kzthemes"><p class="hint">本课题还没有知识项：先到「文献整理」发起语义提取，或在中栏「＋新建」记一条认识。</p></div>`;
  const boxes = (cls, chosen) => pool.map((e) => {
    const on = chosen.includes(e.id);
    const dis = cls === "kt-j" && e.payload?.review?.status !== "confirmed" ? " disabled" : "";
    return `<label class="ktbox${on ? " on" : ""}"><input type="checkbox" class="${cls}" value="${esc(e.id)}" data-rev="${e.revision}"${on ? " checked" : ""}${dis} />`
      + `<span class="badge">${esc(fmtEnum(e.payload?.nature))}</span>${esc(String(e.payload?.text ?? "").slice(0, 42))}</label>`;
  }).join("");
  const rows = themes.map((env) => {
    const p = env.payload ?? {};
    const memberIds = (p.members ?? []).map((r) => r.id);
    const judgIds = (p.currentJudgmentRefs ?? []).map((r) => r.id);
    return `<div class="ktheme" data-tid="${esc(env.id)}" data-rev="${env.revision}">
      <div class="kv"><b>${esc(p.name)}</b><span class="hint">　成员 ${(p.members ?? []).length} · 当前认识 ${(p.currentJudgmentRefs ?? []).length} · ${esc(fmtVersion(env.revision))}</span></div>
      ${p.definition ? `<div class="kv hint">${esc(p.definition)}</div>` : ""}
      <details class="ktedit"><summary>改成员 / 改当前认识</summary>
        <div class="kthint">成员（本课题的知识项）</div><div class="ktlist">${boxes("kt-m", memberIds)}</div>
        <div class="kthint">当前认识（仅已确认可选）</div><div class="ktlist">${boxes("kt-j", judgIds)}</div>
        <input class="kt-name" value="${esc(p.name)}" placeholder="主题名" />
        <input class="kt-def" value="${esc(p.definition ?? "")}" placeholder="定义（可空）" />
        <button class="kt-save" data-tid="${esc(env.id)}" data-rev="${env.revision}">保存</button>
      </details>
    </div>`;
  }).join("");
  return `<div class="kzthemes">
    <div class="kzq-head">主题 <span class="badge">${themes.length}</span></div>
    ${rows || `<p class="hint">还没有主题：在下方把相关分项归到一个主题，再指定「当前认识」。</p>`}
    <div class="ktnew">
      <div class="kthint">新主题名称</div><input class="kn-name" placeholder="如：pH 对响应时间的影响" />
      <div class="kthint">定义（可空）</div><input class="kn-def" placeholder="这个主题在回答什么" />
      <div class="kthint">成员</div><div class="ktlist">${boxes("kn-m", [])}</div>
      <div class="kthint">当前认识（已确认 ${confirmed.length} 项可选）</div><div class="ktlist">${boxes("kn-j", [])}</div>
      <button class="kn-go">创建主题</button>
      <p class="hint">未确认项不能进入「当前认识」；跨课题项需要显式同意才会加入。</p>
    </div>
  </div>`;
}

function queuePrefs(ui) {
  const views = ui.kzViews ??= {};
  return views[runKey(ui.topicId, ui.paperId)] ??= { tab: "todo", query: "", sort: "first", later: [] };
}

export function knowledgeReviewPaper(state, topicId, id) {
  const item = kzEnv(state, "items", id);
  const card = state.cards.find((c) => c.id === (item?.payload?.cardId ?? id));
  const paperId = card ? kzCardPaper(state, card) : null;
  return paperId && (!topicId || (kzPaperInTopic(state, { topicId }, paperId) &&
    (!item?.payload.topicIds || item.payload.topicIds.includes(topicId)))) ? paperId : null;
}

function knowledgeRows(state, ui) {
  const later = new Set(queuePrefs(ui).later);
  const groups = new Map();
  for (const item of state.knowledge?.items ?? []) {
    const cardId = item.payload?.cardId;
    if (!cardId || (ui.topicId && item.payload.topicIds && !item.payload.topicIds.includes(ui.topicId))) continue;
    const list = groups.get(cardId) ?? [];
    list.push(item); groups.set(cardId, list);
  }
  const practice = state.display?.readOnly && state.exercise?.practiceCardIds
    ? new Set(state.exercise.practiceCardIds) : null;
  const current = receiptIds(activeJob(ui)?.run);
  const cards = kzCards(state, ui).slice().sort((a, b) => Number(current.has(b.id)) - Number(current.has(a.id)));
  return cards.filter((card) => !practice || practice.has(card.id) || card.audit === "confirm").flatMap((card) => {
    const items = card.knowledgeItemIds?.length || state.display?.readOnly ? (groups.get(card.id) ?? []) : [];
    if (!items.length) return [{ id: card.id, card, tab: KZ_PART(card), text: card.rawText }];
    return items.map((item, i) => {
      const status = item.payload.review?.status;
      const tab = ({ confirmed: "cand", needs_info: "info", excluded: "excl", withdrawn: "excl" })[status] ?? "todo";
      return { id: item.id, item, card, tab: later.has(item.id) && ["todo", "info"].includes(tab) ? "skip" : tab,
        text: item.payload.text, part: items.length > 1 ? `分项 ${i + 1}/${items.length}` : "" };
    });
  });
}

function rowsForTab(rows, prefs) {
  const search = String(prefs.query ?? "").trim().toLocaleLowerCase();
  const result = rows.filter((r) => r.tab === prefs.tab && (!search ||
    [r.text, r.card.rawText, r.item?.payload?.subject?.raw, r.item?.payload?.predicate?.raw].some((v) => String(v ?? "").toLocaleLowerCase().includes(search))));
  return prefs.sort === "latest" ? result.slice().reverse() : result;
}

const RUN_LABEL = { running: "加工中", paused: "已暂停", completed: "本轮完成", partial: "部分块失败", failed: "加工失败", cancelled: "已取消", interrupted: "已中断" };
const CHUNK_LABEL = { pending: "排队", running: "处理中", committed: "已完成", failed: "失败", discarded: "已取消" };

function chunkStripHtml(job) {
  const run = job?.run;
  if (!run?.chunks?.some((c) => c.receipt || c.status === "failed")) return "";
  return `<div class="kz-chunks" aria-label="原文块状态">${run.chunks.map((c, i) => {
    const status = !job.readError && c.status === "pending" && i === job.activeChunk && run.status === "running" ? "running" : c.status;
    const label = `第 ${i + 1} 块 · ${CHUNK_LABEL[status] ?? "状态未知"}`;
    return `<span data-chunk-status="${esc(status)}" title="${esc(label)}" aria-label="${esc(label)}">${i + 1}</span>`;
  }).join("")}</div>`;
}

function stageStats(state, ui) {
  const run = activeJob(ui)?.run;
  const chunks = run?.chunks ?? [];
  const pending = knowledgeRows(state, ui).filter((r) => r.tab === "todo").length;
  const completed = chunks.filter((c) => c.status === "committed" && c.receipt).length;
  const failed = chunks.map((c, i) => ({ ...c, i })).filter((c) => c.status === "failed");
  const received = completed > 0 || failed.length > 0;
  const summary = run?.status === "running" && !received ? "已发起，等待第一份回执"
    : received ? `已完成 ${completed}/${chunks.length} 块 · 已出 ${receiptIds(run).size} 张 · ${pending} 项待审${failed.length ? ` · ${failed.length} 块失败` : ""}`
    : pending ? `${pending} 项待审` : state.exercise ? "尚未提取 · 0 张" : "";
  return { summary, failed };
}

function stageHtml(state, ui, compact = false) {
  const job = activeJob(ui), run = job?.run;
  const readonly = Boolean(state.display?.readOnly);
  const active = run?.status === "running";
  const resumable = ["paused", "interrupted"].includes(run?.status);
  const pose = job?.readError ? "failed" : active ? "working" : resumable ? "paused" : ["failed", "partial"].includes(run?.status) ? "failed" : "idle";
  const label = job?.readError ? "状态读取失败" : (RUN_LABEL[run?.status] ?? "待机");
  const { summary, failed } = stageStats(state, ui);
  const arrived = ui.kzNewCards?.get(runKey(ui.topicId, ui.paperId))?.size ?? 0;
  const showActions = !readonly && (active || resumable || Boolean(job?.readError));
  const id = esc(run?.id);
  const controls = !showActions ? "" : `<div class="kz-run-actions">
    ${active && !job?.pausedRequested && !job?.readError ? `<button type="button" data-kz-run-action="pause">暂停</button>` : ""}
    ${resumable ? `<button type="button" data-kz-run-action="resume">继续</button>` : ""}
    ${active || resumable ? `<button type="button" data-kz-run-action="cancel">取消</button>` : ""}
    ${job?.readError ? `<button type="button" data-kz-run-action="status">重新读取状态</button>` : ""}
  </div>`;
  const failures = failed.length ? `<ul class="kz-failures">${failed.map((c) => `<li><span>第 ${c.i + 1} 块失败</span>${readonly ? "" : ` <button type="button" data-kz-run-action="retry" data-kz-index="${c.i}">重试</button>`}</li>`).join("")}</ul>` : "";
  return `<section class="kz-stage-panel${compact ? " compact" : ""}" data-run-id="${id}">
    <div class="kz-stage-summary">
      ${sproutArtHtml(pose, "kz-panel-sprout")}
      <div><strong>${compact ? label : "迹芽加工台"}</strong> ${!compact ? `<span class="badge">${esc(label)}</span>` : ""}
        <p>${esc([summary, arrived ? `新到 ${arrived} 张` : ""].filter(Boolean).join(" · "))}</p>
        ${run?.sourceLabel ? `<span class="hint" data-kz-run-source>${esc(run.sourceLabel)}</span>` : ""}</div>
    </div>
    ${controls || failures ? `<details class="kz-run-details">
      <summary>${failed.length ? `${failed.length} 块失败 · 任务操作` : "任务操作"}</summary>${controls}${failures}
    </details>` : ""}
    ${job?.pausedRequested ? '<p class="hint">暂停请求已收到，在途块完成后停止。</p>' : ""}
    <p class="kz-inline-error" data-kz-run-error role="status">${esc(job?.readError || job?.actionError || "")}</p>
  </section>`;
}

export function readableAttachments(state, paperId) {
  return state.attachments.filter((attachment) => attachment.paperId === paperId &&
    state.assets.some((asset) => asset.id === attachment.assetId && asset.text?.trim() && !asset.text.startsWith("data:")));
}

function materialText(state, ui) {
  const run = activeJob(ui)?.run;
  const owned = state.attachments.filter((a) => a.paperId === ui.paperId);
  const selected = run?.attachmentRefs?.length ? owned.filter((a) => run.attachmentRefs.some((r) => r.id === a.id || r.id === a.assetId)) : owned;
  const attachments = selected.map((a) => {
    const name = state.assets.find((x) => x.id === a.assetId)?.name;
    return [name, a.version].filter(Boolean).join(" · ");
  }).filter(Boolean);
  const purpose = run?.purpose;
  return (attachments.join("、") || "暂无附件") + (purpose ? ` · 目的 ${purpose} · 范围 ${selected.length} 份附件` : "");
}

function materialHtml(state, ui) {
  const papers = state.papers.filter((p) => kzPaperInTopic(state, ui, p.id));
  return `<div class="kz-material">
    <div class="kz-material-head">
      <label for="kz-paper">当前材料</label>
      <select id="kz-paper" aria-label="当前文献">${papers.map((paper) => `<option value="${esc(paper.id)}" ${paper.id === ui.paperId ? "selected" : ""}>${esc(paper.title)}</option>`).join("")}</select>
      ${state.display?.readOnly ? "" : `<button type="button" class="kz-panel" data-panel="themes">主题</button>`}
    </div>
    <p data-kz-material-meta>${esc(materialText(state, ui))}</p>
    <p data-kz-top-status>${esc(stageStats(state, ui).summary)}</p>
    <div data-kz-chunks>${chunkStripHtml(activeJob(ui))}</div>
  </div>`;
}

function queueBody(state, ui, all, incoming = []) {
  const prefs = queuePrefs(ui);
  const rows = rowsForTab(all, prefs);
  const lead = prefs.tab === "todo" ? rows[0] : null;
  const arrivals = ui.kzNewCards?.get(runKey(ui.topicId, ui.paperId));
  const result = ui.kzLastDecision?.scope === runKey(ui.topicId, ui.paperId) ? ui.kzLastDecision : null;
  return `${result ? `<div class="kz-recent">刚处理 · ${esc(result.label)} <button type="button" data-kz-open-review="${esc(result.id)}">查看处理结果</button></div>` : ""}
    ${arrivals?.size ? `<p class="kz-recent">期间新到 ${arrivals.size} 张 <button type="button" data-kz-show-new>查看新到</button></p>` : ""}
    ${lead ? `<div class="kz-ready">
      <strong>可以开始审</strong><p>${esc(lead.text)}</p><small>${esc(rowSourceLabel(lead))}</small>
      <button type="button" class="primary" data-kz-open-review="${esc(lead.id)}">${canReviewDraft(state, lead) ? "开始审这张" : "查看这项"}</button>
    </div>` : ""}
    ${rows.length ? rows.map((r) => `<button type="button" class="kz-review-row${incoming.includes(r.card.id) ? " is-arriving" : ""}" data-kz-row="${esc(r.id)}" data-kz-open-review="${esc(r.id)}" ${arrivals?.has(r.card.id) ? 'data-kz-new="true"' : ""}>
        <span><strong>${esc(r.text)}</strong><small>${esc(rowSourceLabel(r))}</small></span><span class="badge">${esc(r.item?.payload.review?.status === "withdrawn" ? "已撤回" : KZ_STATUS[r.tab])}</span>
      </button>`).join("") : `<p class="hint kz-queue-empty">${prefs.query ? "没有匹配的条目。" : "这里暂时没有条目。"}</p>`}`;
}

function rowSourceLabel(row) {
  const locator = row.card.locator ?? {};
  const origin = row.item?.payload?.origin;
  const by = origin?.createdBy ?? row.card.extraction;
  const category = by === "model" || by === "ai" ? "模型摘录" : by === "import" ? "导入" : "人工记录";
  return [row.part, locator.label || (locator.page ? `第 ${locator.page} 页` : ""), row.card.kind ? fmtEnum(row.card.kind) : "", category].filter(Boolean).join(" · ");
}

export function captureKnowledgePosition() {
  if (!ctx || ctx.ui.nav !== "knowledge") return;
  const list = document.querySelector("#kz-overview-list");
  if (!list) return;
  const y = list.getBoundingClientRect().top;
  const rows = [...list.querySelectorAll("[data-kz-row]")];
  const i = rows.findIndex((r) => r.getBoundingClientRect().bottom > y + 1);
  const row = rows[i];
  const prefs = queuePrefs(ctx.ui);
  prefs.anchor = row ? { id: row.dataset.kzRow, next: rows[i + 1]?.dataset.kzRow, previous: rows[i - 1]?.dataset.kzRow,
    offset: row.getBoundingClientRect().top - y } : null;
}
export function restoreKnowledgePosition({ focus = false } = {}) {
  if (!ctx || ctx.ui.nav !== "knowledge") return;
  const list = document.querySelector("#kz-overview-list");
  if (list) {
    const anchor = queuePrefs(ctx.ui).anchor;
    const rows = [...list.querySelectorAll("[data-kz-row]")];
    const candidate = [anchor?.id, anchor?.next, anchor?.previous].map((id) => rows.find((x) => x.dataset.kzRow === id)).find(Boolean);
    if (candidate) {
      list.scrollTop += candidate.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset;
      if (focus) candidate.focus({ preventScroll: true });
    }
    return;
  }
  scrollToQuote();
}

function updateQueue({ keepPosition = true, incoming = [] } = {}) {
  const list = document.querySelector("#kz-overview-list");
  if (!list) return;
  const focusedId = list.contains(document.activeElement) ? document.activeElement.dataset.kzOpenReview : null;
  if (keepPosition) captureKnowledgePosition();
  const state = ctx.getState(), ui = ctx.ui;
  const rows = knowledgeRows(state, ui);
  const compare = list.querySelector("[data-kz-comparisons]");
  const html = comparisonHtml(state, ui, rows);
  if (compare && compare.dataset.html !== html) {
    const expanded = compare.querySelector("details.kz-compare")?.open;
    compare.innerHTML = html;
    compare.dataset.html = html;
    if (expanded) compare.querySelector("details.kz-compare")?.setAttribute("open", "");
  }
  list.querySelector("[data-kz-queue-rows]").innerHTML = queueBody(state, ui, rows, incoming);
  document.querySelectorAll("[data-kz-tab-count]").forEach((el) => {
    el.textContent = rows.filter((r) => r.tab === el.dataset.kzTabCount).length;
  });
  if (focusedId) [...list.querySelectorAll("[data-kz-open-review]")].find((b) => b.dataset.kzOpenReview === focusedId)?.focus({ preventScroll: true });
  if (keepPosition) restoreKnowledgePosition();
  else list.scrollTop = 0;
}

function sourceForReview(state, row, binding) {
  const { card, item } = row;
  const evidence = binding ? kzEnvAt(state, "evidence", binding.ref ?? binding) : null;
  const ref = evidence?.sourceRef;
  const assetId = ref?.kind === "asset" ? ref.id : card.assetId;
  const asset = state.assets.find((a) => a.id === assetId);
  const attachment = state.attachments.find((a) => a.assetId === assetId && a.paperId === kzCardPaper(state, card));
  const archived = ref && state.knowledge?.sourceVersions?.find((v) =>
    v.sourceRef.kind === ref.kind && v.sourceRef.id === ref.id && v.sourceRef.version === ref.version && v.sourceRef.contentHash === ref.contentHash);
  const explicitSource = typeof ref?.version === "string" && Boolean(ref.version);
  const recordedText = archived?.payload?.text ?? (ref?.kind === "card" ? archived?.payload?.rawText : null);
  // An asset id represents immutable content. Older card revisions require the archived payload.
  const matchingAsset = !ref || (ref.kind === "asset" && (!ref.contentHash || ref.contentHash === asset?.hash));
  const text = recordedText ?? (matchingAsset ? asset?.text : null) ?? "";
  const quote = evidence?.quote ?? (item ? "" : firstQuote(card));
  const title = ref?.kind === "card" ? "证据卡记录" : (archived?.payload?.name ?? asset?.name ?? "原件");
  const version = ref?.kind === "card" ? ref.version : (attachment?.version || (explicitSource ? ref.version : ""));
  if (binding && !evidence) return { title, version, text, quote: "", status: "source_missing", start: -1 };
  if (!text) return { title, version, text, quote, status: "source_missing", start: -1 };
  if (!quote) return { title, version, text, quote, status: "unmatched", start: -1 };
  if (evidence?.locationStatus === "source_missing") return { title, version, text, quote, status: "source_missing", start: -1 };
  if (["unmatched", "insufficient"].includes(evidence?.locationStatus)) return { title, version, text, quote, status: "unmatched", start: -1 };
  const start = text.indexOf(quote);
  const ambiguous = evidence?.locationStatus === "ambiguous" || (start >= 0 && text.indexOf(quote, start + 1) >= 0);
  const status = ambiguous ? "ambiguous" : start < 0 ? "unmatched" : "matched";
  return { title, version, text, quote, asset: matchingAsset ? asset : null, status, start: status === "matched" ? start : -1 };
}

const SOURCE_STATUS = { matched: "已定位", ambiguous: "多处命中，待人工定位", unmatched: "未能定位", source_missing: "该版本原件暂不可读" };
function sourcePaneHtml(state, row, ui) {
  const item = row.item;
  const pinned = ui.kiView?.id === item?.id ? ui.kiView : null;
  const refs = (pinned?.payload ?? item?.payload)?.evidenceRefs ?? [];
  const n = Math.min(ui.kzQuote || 0, Math.max(0, refs.length - 1));
  const src = sourceForReview(state, pinned ? { ...row, item: pinned } : row, refs[n]);
  const { start, text, quote } = src;
  const body = start >= 0
    ? esc(text.slice(0, start)) + `<mark>${esc(quote)}</mark>` + esc(text.slice(start + quote.length))
    : esc(text || "该来源暂不可读。");
  const proof = `<p class="kz-source-state" data-location="${src.status}">${esc(SOURCE_STATUS[src.status])}</p>`;
  return { quote, proof, pane: `<section class="kz-review-source" aria-label="原文">
    <div class="kz-source-head"><strong>原文</strong> ${esc([src.title, src.version].filter(Boolean).join(" · "))}
      ${refs.length > 1 ? `<div class="kz-quote-tabs">${refs.map((_, i) => `<button type="button" data-kz-quote-index="${i}" aria-pressed="${i === n}">引文 ${i + 1}</button>`).join("")}</div>` : ""}
      ${proof}${sourceLocation(src.asset, quote)}
    </div><pre class="kz-source-scroll" id="kz-source-scroll">${body}</pre>
    <button class="kz-mobile-return" type="button" data-kz-mobile="card">回到卡片</button>
  </section>` };
}
function scrollToQuote() {
  const pane = document.querySelector("#kz-source-scroll"), mark = pane?.querySelector("mark");
  if (mark && pane.clientHeight) pane.scrollTop += mark.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 3;
}

function reviewFooter(state, row, ui) {
  if (row.shell || !canReviewDraft(state, row) || ui.kiView?.id === row.id) return "";
  const result = ui.kzLastDecision?.id === row.id && ui.kzLastDecision.scope === runKey(ui.topicId, ui.paperId) ? ui.kzLastDecision : null;
  const next = rowsForTab(knowledgeRows(state, ui), { ...queuePrefs(ui), tab: "todo" }).find((r) => r.id !== row.id);
  const showResult = result || ["cand", "excl"].includes(row.tab);
  const withdrawal = row.item?.payload?.review?.status === "confirmed" || (!row.item && row.card.audit === "confirm");
  const more = showResult ? `<strong>${esc(result?.label ?? (row.item?.payload.review?.status === "withdrawn" ? "已撤回" : KZ_STATUS[row.tab]))}</strong>
    ${next ? `<button type="button" class="primary" data-kz-next data-kz-open-review="${esc(next.id)}">下一张待审</button>` : ""}
    <button type="button" data-back>回到队列</button>
    ${withdrawal ? '<button type="button" data-kz-withdraw>撤回确认</button>' : ""}
    ${row.tab === "skip" ? '<button type="button" data-kz-decision="restore">恢复待审</button>' : ""}`
    : `<button type="button" class="primary" data-kz-decision="confirmed">确认并收录</button>
      <button type="button" data-kz-decision="needs_info">待补</button>
      <button type="button" data-kz-decision="excluded">排除</button>
      ${row.tab === "skip" ? '<button type="button" data-kz-decision="restore">恢复审阅</button>' : '<button type="button" data-kz-decision="later">跳过</button>'}`;
  return `<footer class="kz-review-actions">
    <label class="kz-review-basis" ${showResult ? "hidden" : ""}>${row.item ? "本次核对依据" : "本次核对依据"}<input id="kz-review-basis" class="ki-basis" placeholder="填写简短依据" /></label>
    <div class="kz-review-buttons">${more}</div>
    <p class="kz-inline-error" data-kz-review-error role="status"></p>
  </footer>`;
}

function mobileSourceHtml(source) {
  return `${source.quote ? `<q>${esc(source.quote)}</q>` : ""} ${source.proof}<button type="button" data-kz-mobile="source">在原文中看</button>`;
}

function reviewHtml(state, ui, row, all) {
  const source = sourcePaneHtml(state, row, ui);
  const { card, item } = row;
  const currentTab = queuePrefs(ui).tab;
  const inView = rowsForTab(all, queuePrefs(ui));
  const index = inView.findIndex((r) => r.id === row.id);
  const prev = index > 0 ? inView[index - 1] : null;
  const next = index >= 0 ? inView[index + 1] : null;
  const readonly = Boolean(state.display?.readOnly || row.shell);
  const legacy = `<div class="kitem">
    <h2>${esc(card.rawText)}</h2><p class="hint">${esc(rowSourceLabel(row))} · ${esc(fmtVersion(card.revision))}${card.secondaryCitation ? " · 二手转引" : ""}</p>
    <dl class="kz-legacy-facts">${Object.entries(card.extracted?.fields ?? {}).map(([key, val]) =>
      `<div><dt>${esc(key)}</dt><dd>${esc(val)}</dd></div>`).join("")}</dl>
    ${card.extracted?.units?.length ? `<p class="hint">原文单位 ${esc(card.extracted.units.join("、"))}</p>` : ""}
    ${card.extracted?.conditions?.length ? `<details class="mini"><summary>适用条件 · ${card.extracted.conditions.length} 项</summary>
      <ul>${card.extracted.conditions.map((condition) => `<li>${esc(condition)}</li>`).join("")}</ul></details>` : ""}
    ${card.scope || card.unknowns?.length ? `<details class="mini"><summary>范围与缺项</summary>
      ${card.scope ? `<p>${esc(card.scope)}</p>` : ""}
      ${card.unknowns?.length ? `<ul>${card.unknowns.map((unknown) => `<li>${esc(unknown)}</li>`).join("")}</ul>` : ""}
    </details>` : ""}
    ${readonly ? "" : `<details class="mini"><summary>结构化</summary>${kzStructFormHtml(card)}</details>`}
  </div>`;
  const metadata = readonly || ui.kiView?.id === row.id ? "" : `<details class="mini kz-meta-form"><summary>卡片重要程度与备注</summary>
    <label>重要程度<select id="kz-review-importance">${["", "high", "medium", "low"].map((v) => `<option value="${v}" ${(card.importance ?? "") === v ? "selected" : ""}>${esc(v ? fmtEnum(v) : "未定")}</option>`).join("")}</select></label>
    <label>备注<input id="kz-review-note" value="${esc(card.note)}" /></label><button type="button" data-kz-save-meta>保存备注与重要程度</button>
  </details>`;
  return `<div class="kz-review" data-mobile-pane="${ui.kzMobilePane === "source" ? "source" : "card"}" data-review-revision="${esc(item?.revision ?? card.revision)}">
    <header class="kz-review-header">
      <div class="kz-review-navigation">
        <button type="button" data-back>← 返回队列</button>
        <strong>${index >= 0 ? `第 ${index + 1}/${inView.length} 项` : "知识核对"}</strong>
        <span class="hint">${esc(row.part || (row.tab === currentTab ? KZ_STATUS[currentTab] : KZ_STATUS[row.tab]))}</span>
        ${prev ? `<button type="button" data-kz-open-review="${esc(prev.id)}">上一项</button>` : ""}
        ${next ? `<button type="button" data-kz-open-review="${esc(next.id)}">下一项</button>` : ""}
      </div>
      <div data-kz-stage>${stageHtml(state, ui, true)}</div>
    </header>
    <div class="kz-mobile-tabs"><button type="button" data-kz-mobile="source" aria-pressed="${ui.kzMobilePane === "source"}">原文</button><button type="button" data-kz-mobile="card" aria-pressed="${ui.kzMobilePane !== "source"}">卡片</button></div>
    <div class="kz-review-grid">
      ${source.pane}
      <section class="kz-review-sheet" aria-label="知识卡片">
        <div class="kz-review-scroll">
          <div class="kz-mobile-evidence">${mobileSourceHtml(source)}</div>
          ${item ? kzItemHtml(state, item, ui, { withFooter: true, readOnly: readonly }) : legacy}
          ${metadata}
        </div>
        ${reviewFooter(state, row, ui)}
      </section>
    </div>
  </div>`;
}

function comparisonHtml(state, ui, currentRows) {
  if (currentRows.some((r) => r.tab === "todo")) return "";
  const papers = new Map(state.papers.map((p) => [p.id, p.title]));
  const groups = new Map();
  for (const row of knowledgeRows(state, { ...ui, paperId: null })) {
    const item = row.item?.payload;
    if (row.tab !== "cand" || !item?.subject?.raw || !item.predicate?.raw) continue;
    const key = JSON.stringify([item.subject.raw, item.predicate.raw]);
    const list = groups.get(key) ?? [];
    const conditions = (item.contextRefs ?? []).flatMap((r) => kzEnvAt(state, "contexts", r)?.conditions ?? []);
    list.push({ row, item, conditions, paperId: kzCardPaper(state, row.card) });
    groups.set(key, list);
  }
  const comparable = [...groups].filter(([, members]) => new Set(members.map((m) => m.paperId)).size > 1);
  if (!comparable.length) return "";
  const field = (value, differs) => differs ? `<mark>${esc(value)}</mark>` : esc(value);
  const renderGroup = ([key, members]) => {
    const [subject, predicate] = JSON.parse(key);
    const conditionsText = (m) => m.conditions.map((c) => `${c.field.raw} ${fmtValue(c.value)}`).sort().join("、");
    const fields = members.map((m) => [m.item.value ? fmtValue(m.item.value) : "未提供",
      m.item.value?.unit || "未提供", conditionsText(m) || "原文未提供"]);
    const differs = [0, 1, 2].map((col) => new Set(fields.map((r) => r[col])).size > 1);
    const allConfirmed = members.every((m) => m.conditions.length > 0 && m.conditions.every((c) => c.review?.status === "confirmed"));
    const numbers = members.map((m) => m.item.value);
    const sameConditionsAndUnit = allConfirmed && !differs[2] && !differs[1] && fields[0][1] !== "未提供";
    const needsReview = sameConditionsAndUnit && numbers.every((v) => v?.kind === "scalar" && v.value != null && Number.isFinite(Number(v.value)))
      && new Set(numbers.map((v) => Number(v.value))).size > 1;
    return `<details class="mini"><summary>${esc(subject)} · ${esc(predicate)}${needsReview ? ' <span class="badge warn">需判断</span>' : ""}</summary>
      <div class="tablewrap"><table class="grid"><thead><tr><th>出处</th><th>原值</th><th>单位</th><th>条件</th></tr></thead>
      <tbody>${members.map((m, i) => `<tr>
        <td><button type="button" data-kz-open-review="${esc(m.row.id)}">${esc(papers.get(m.paperId) ?? "来源")}</button></td>
        ${fields[i].map((value, col) => `<td>${field(value, differs[col])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    </details>`;
  };
  return `<details class="kz-compare"><summary>跨文献并列 ${comparable.length} 组</summary>${comparable.map(renderGroup).join("")}</details>`;
}

function pendingStatementsHtml(state, ui) {
  if (state.display?.readOnly) return "";
  const items = (state.knowledge?.items ?? []).filter(({ payload }) => !payload.cardId
    && payload.origin?.createdBy === "human" && payload.review?.status === "pending"
    && (payload.topicIds ?? []).includes(ui.topicId));
  if (!items.length) return "";
  return `<section class="kz-statements"><h3>人工陈述待审</h3>${items.map((env) =>
    `<details class="mini"><summary>${esc(env.payload.text)}</summary>${kzItemHtml(state, env, ui)}</details>`).join("")}</section>`;
}

export function knowledgeWorkspaceHtml(state, ui) {
  currentRunFromState(state, ui);
  const all = knowledgeRows(state, ui);
  if (ui.kzReviewId) {
    const selected = all.find((r) => r.id === ui.kzReviewId);
    if (selected) return reviewHtml(state, ui, selected, all);
    // 外部引用可能指整张历史证据卡。展示它自己的引文，保持原有分项审核独立。
    const card = kzCards(state, ui).find((c) => c.id === ui.kzReviewId);
    if (card) return reviewHtml(state, ui, { id: card.id, card, shell: true, text: card.rawText, tab: KZ_PART(card) }, all);
  }
  if (ui.kzPanel === "themes" && !state.display?.readOnly) {
    return `<div class="kz-theme-page"><button type="button" class="kz-panel" data-panel="cards">← 返回审阅队列</button>${kzThemesHtml(state, ui)}</div>`;
  }
  const prefs = queuePrefs(ui);
  if (ui.kzPreferPending) {
    if (all.some((row) => row.tab === "todo")) prefs.tab = "todo";
    ui.kzPreferPending = false;
  }
  const readOnly = Boolean(state.display?.readOnly);
  const readable = readableAttachments(state, ui.paperId).length > 0;
  const archiveReady = readOnly && state.exercise?.archiveAvailable && !state.exercise.archiveOpen && state.display.showcase?.knowledgePaperId === ui.paperId;
  return `<div class="kz-overview">
    ${materialHtml(state, ui)}
    <div class="kz-overview-grid">
      <section class="kz-human">
        <div class="kz-queue-top"><h2>待审队列</h2>
          <input id="kz-queue-search" type="search" aria-label="搜索队列" placeholder="搜索队列" value="${esc(prefs.query)}" />
          <select id="kz-queue-sort" aria-label="队列排序"><option value="first" ${prefs.sort !== "latest" ? "selected" : ""}>按到达顺序</option><option value="latest" ${prefs.sort === "latest" ? "selected" : ""}>新到在前</option></select>
        </div>
        <nav class="kz-queue-tabs" aria-label="审阅状态">${["todo", "cand"].map((tab) => `<button type="button" class="kztab" data-kztab="${tab}" aria-pressed="${prefs.tab === tab}">${KZ_STATUS[tab]} <span data-kz-tab-count="${tab}">${all.filter((r) => r.tab === tab).length}</span></button>`).join("")}
          <details class="kz-other-status"><summary>其他状态</summary><div>${["info", "skip", "excl"].map((tab) => `<button type="button" class="kztab" data-kztab="${tab}" aria-pressed="${prefs.tab === tab}">${KZ_STATUS[tab]} <span data-kz-tab-count="${tab}">${all.filter((r) => r.tab === tab).length}</span></button>`).join("")}</div></details></nav>
        <div id="kz-overview-list" class="kz-overview-list"><div data-kz-comparisons>${comparisonHtml(state, ui, all)}</div><div data-kz-queue-rows>${queueBody(state, ui, all)}</div>${pendingStatementsHtml(state, ui)}</div>
      </section>
      <aside class="kz-workstation"><div data-kz-stage>${stageHtml(state, ui)}</div>
        ${!readOnly ? `<button type="button" class="primary" data-kz-start data-toggle-create aria-controls="create-area"
          aria-expanded="${Boolean(ui.createOpen)}" ${readable ? "" : "disabled"} ${running(activeJob(ui)) ? "hidden" : ""}>${activeJob(ui) ? "再次提取" : "开始提取"}</button>` : ""}
        ${!readOnly && !readable ? '<p class="hint">请选有可读原文的文献，再提取知识卡。</p>' : ""}
        ${archiveReady ? '<button type="button" class="primary" data-knowledge-archive>打开提取样例</button><p class="hint">可核对已备好的知识卡。</p>' : ""}
        ${readOnly && !archiveReady ? '<p class="hint">新提取由在线工作台运行。</p>' : ""}
      </aside>
    </div>
  </div>`;
}

// ── 中栏「＋新建」：语义提取表单（含机械草稿调试） ──────────

export function renderKnowledgeForm(box) {
  const state = ctx.getState();
  const { ui, $, $$ } = ctx;

  const p = state.papers.find((x) => x.id === ui.paperId && (!ui.topicId || (x.topicIds ?? []).includes(ui.topicId))) ?? null;
  const atts = p ? state.attachments.filter((a) => a.paperId === p.id) : [];
  const readableIds = new Set(readableAttachments(state, p?.id).map((attachment) => attachment.id));
  const topic = state.topics.find((t) => t.id === ui.topicId);
  const subqs = state.subquestions.filter((q) => !ui.topicId || q.topicId === ui.topicId);
  box.innerHTML = `
    <details class="mini" open>
      <summary>选择提取范围</summary>
      ${p ? `<label class="scope-question">研究问题<select id="k-subq">
        ${topic ? `<option value="">${esc(topic.researchQuestion)}</option>` : '<option value="">选择研究问题</option>'}
        ${subqs.map((q) => `<option value="${esc(q.id)}">${esc(q.question)}</option>`).join("")}
        </select></label><div class="hint">来源附件 · ${esc(p.title)}</div>
        ${atts.length ? atts.map((a) => `<label class="cmppick"><input type="checkbox" class="k-att" value="${a.id}" ${readableIds.has(a.id) ? "checked" : "disabled"}/> ${esc(state.assets.find((x) => x.id === a.assetId)?.name ?? a.assetId)}（${ROLE_LABEL[a.role]}）</label>`).join("") : `<p class="hint warn">该条目无附件；先到「文献整理」导入。</p>`}
        <details class="mini"><summary>补充范围（选填）</summary><textarea id="k-purpose" rows="2" placeholder="例如，只提取漂浮时间和萌发结果"></textarea></details>
        <button type="button" class="primary" id="k-start" ${readableIds.size && !running(activeJob(ui)) ? "" : "disabled"}>提取知识卡</button>
        <p class="kz-inline-error" id="k-start-error" role="status"></p>`
      : `<p class="hint">先在下方选择文献条目（或到「文献整理」新建）。</p>`}
    </details>
    <details class="mini">
      <summary>新增认识（人工判断）</summary>
      <textarea id="kstm-text" rows="2" placeholder="写下你现在的判断，例如：该体系在 pH 7 下响应时间优于 1 s"></textarea>
      <div class="ksrow"><select id="kstm-nature">
        <option value="human_judgment">人工判断</option><option value="hypothesis">假设</option><option value="interpretation">解释</option><option value="observation">观察</option>
      </select><input id="kstm-scope" placeholder="适用范围（可空）" /></div>
      <button id="kstm-go" class="primary">记下</button>
      <p class="hint">没有原文支撑的判断只作为「人工判断／假设」进入待审，不会自称观察证据；确认后才能进入主题「当前认识」与正式分析。</p>
    </details>
    <details class="mini">
      <summary>机械草稿（开发调试）</summary>
      <input id="dbg-name" placeholder="文件名" />
      <textarea id="dbg-text" rows="2" placeholder="粘贴文本：逐段拆分为草稿卡，全部标记 mechanical"></textarea>
      <button id="dbg-import">导入机械草稿</button>
    </details>`;
  $("#k-start")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    const topicId = ui.topicId;
    const key = runKey(topicId, p.id);
    const input = { paperId: p.id, topicId, attachmentIds: [...$$(".k-att:checked")].map((x) => x.value),
      scopeNote: $("#k-purpose").value.trim(), subquestionId: $("#k-subq")?.value || undefined };
    const question = subqs.find((q) => q.id === input.subquestionId);
    const questionText = question?.question || topic?.researchQuestion;
    const error = $("#k-start-error");
    if (!questionText || !input.attachmentIds.length) {
      error.textContent = "请选择研究问题和来源附件。"; return;
    }
    if (button.disabled || running(activeJob(ui))) return;
    button.disabled = true;
    try {
      const prior = activeJob(ui)?.run;
      const result = await ctx.api.knowledgeJob({ ...input, idempotencyKey: kzKey({ ...input, questionText, previousRunId: prior?.id }) });
      const job = { key, id: result.jobId, run: { id: result.runId, status: result.runStatus ?? "running", purpose: questionText,
        attachmentRefs: input.attachmentIds.map((id) => ({ id })), chunks: [] }, receipts: new Set() };
      if (result.replayed) {
        const stored = await ctx.api.knowledgeRun(result.runId);
        job.run = stored.run; job.id = stored.jobId; job.receipts = receiptIds(stored.run);
        job.activeChunk = stored.job?.activeChunk;
        await syncKnowledgeState();
      }
      jobsByScope.set(key, job);
      if (ui.nav === "knowledge" && runKey(ui.topicId, ui.paperId) === key) {
        ui.createOpen = false;
        queuePrefs(ui).tab = "todo";
        ctx.setDirty(false);
        ctx.renderCreateArea();
        renderStageParts({ queue: true });
      }
      if (job.run.status === "running") pollKnowledgeRun(job);
    } catch (e) {
      error.textContent = ctx.humanError(e).message;
    } finally { button.disabled = false; }
  });
  const stm = $("#kstm-go");
  if (stm) stm.addEventListener("click", (ev) => ctx.runBusy(ev.target, "记录认识", async () => {
    const text = $("#kstm-text").value.trim();
    if (!text) { ctx.setStatus("先写下判断本身：内容为空时不新增知识项。"); return; }
    if (!ui.topicId) { ctx.setStatus("先在顶部选择课题：认识必须归属到具体课题。"); return; }
    const nature = $("#kstm-nature").value;
    const scopeText = $("#kstm-scope").value.trim();
    await ctx.api.createStatement({ topicId: ui.topicId, text, nature, createdBy: "human", ...(scopeText ? { scopeText } : {}) });
    await ctx.refresh();
    ctx.setStatus("已记为待审知识项：人工确认后才进入当前认识与正式分析");
  }));
  $("#dbg-import").addEventListener("click", (ev) => ctx.runBusy(ev.target, "导入机械草稿", async () => {
    const r = await ctx.api.importLiterature($("#dbg-name").value || "debug.md", $("#dbg-text").value, "draft", ui.topicId || undefined);
    await ctx.refresh(); ctx.setStatus(`机械草稿已导入：${r.created} 张（全部标记 mechanical，仅供调试）`);
  }));
}

// ── 事件 ────────────────────────────────────────────────────

async function kzAct(fn, msg) {
  try { const r = await fn(); ctx.setDirty(false); await ctx.refresh(); ctx.setStatus(typeof msg === "function" ? msg(r) : msg); }
  catch (e) { const h = ctx.humanError(e); ctx.setError("mid", { panel: "mid", message: h.message, detail: h.detail, retry: null }); }
}

/** 「温度＝25 °C」拆成名称与值，免得显示成「温度＝温度＝25 °C」。 */
export function kzCondSplit(text) {
  const s = String(text ?? "").trim();
  const at = s.search(/[=＝:：]/);
  if (at < 0) return { name: s, rhs: s };
  return { name: s.slice(0, at).trim(), rhs: s.slice(at + 1).trim() };
}

/** 值表单 → TypedValue：给了数字按单值，只给文字按类别；空则不动值。 */
function kzValueFrom(raw, num, unit) {
  const r = (raw ?? "").trim();
  const n = (num ?? "").trim();
  const u = (unit ?? "").trim();
  if (n && Number.isFinite(Number(n))) return { kind: "scalar", raw: r || n, value: n, unit: u };
  if (r) return { kind: "category", raw: r, label: r };
  return null;
}

/** 勾选框 → 固定版本引用：只带当前列表里的 revision，绝不落到「最新版」。 */
function kzRefsFrom(els, kind) {
  return [...els].filter((x) => x.checked).map((x) => ({ kind, id: x.value, revision: Number(x.dataset.rev) }));
}

/** 条件/分项写入后按返回值说清后果：还剩几个条件待审、哪些项被打回（§4.2 顺序＋§4.7 复检）。 */
function kzAfterNote(r, base) {
  const bits = [];
  const pend = (r?.pendingConditions ?? []).length;
  const aff = (r?.affectedItems ?? []).length;
  if (pend) bits.push(`还有 ${pend} 个条件待审`);
  if (aff) bits.push(`${aff} 个已确认知识项因引用变化回到待审`);
  return bits.length ? `${base}：${bits.join("；")}。` : base;
}

/** 主题写入：跨课题成员要用户显式同意后才带 allowCrossTopic 重放。 */
async function kzThemeCommit(call) {
  try { await call(false); }
  catch (e) {
    if (e?.details?.code !== "cross_topic_confirmation_required") throw e;
    if (!confirm("有成员不属于本课题：确认把它跨课题加入该主题吗？（不确认则不写入）")) throw e;
    await call(true);
  }
}

/** 同一容器内的核对依据；空依据不提交（合同要求「为什么确认」可见）。 */
function kzBasis(scope, sel) {
  const v = (scope?.querySelector(sel)?.value ?? "").trim();
  if (!v) {
    const error = document.querySelector("[data-kz-review-error]");
    if (error) { error.textContent = "请先填写核对依据。"; scope?.querySelector(sel)?.focus(); }
    else ctx.setError("mid", { panel: "mid", message: "请先填写核对依据。", detail: "", retry: null });
  }
  return v;
}

/** 未提交的审阅草稿：切面板/跳卡/回当前版前先确认，不静默丢弃用户写下的依据。 */
const KZ_DRAFT = ".ki-basis, .ki-raw, .ki-num, .ki-unit, .ki-scope, .kc-basis, .kz-quote, .kz-note, .kcf-field, .kcf-raw, .kcf-num, .kcf-unit, .ks-quote, .ks-text, .ks-raw, .ks-num, .ks-unit, .ks-cond, .kt-name, .kt-def, .kn-name, .kn-def";
function kzDropDraft() {
  if (!ctx.ui.dirty) return true;
  if (!confirm("有未提交的审阅内容（依据／值／条件／主题名／备注），切换会丢弃。确定继续？")) return false;
  ctx.setDirty(false);
  return true;
}

/** 供 app.js 在「离开知识页」前调用：返回 true=可离开，false=用户取消。
 *  签名：kzLeaveGuard(): boolean
 *  依据 ui.dirty（含 .kz-note 备注、依据/值/条件/主题草稿）决定是否弹确认；未提交则不静默丢弃。 */
export function kzLeaveGuard() { return kzDropDraft(); }

function decideRow(button) {
  const { ui, api } = ctx;
  const state = ctx.getState();
  const row = knowledgeRows(state, ui).find((r) => r.id === ui.kzReviewId);
  const action = button.dataset.kzDecision;
  const draft = document.querySelector("#kz-review-basis");
  const error = document.querySelector("[data-kz-review-error]");
  if (!row || !error || button.disabled || !canReviewDraft(state, row)) return;
  const scope = runKey(ui.topicId, ui.paperId);
  const basis = draft?.value.trim() ?? "";
  const pendingRevision = Number(button.closest(".kz-review").dataset.reviewRevision);
  if (pendingRevision !== (row.item?.revision ?? row.card.revision)) {
    error.textContent = "这项已有新版本。返回队列后重新打开可核对新版。";
    return;
  }
  const controls = [...button.closest("footer").querySelectorAll("button")];
  const isQueueAction = ["later", "restore"].includes(action);
  const isReview = !isQueueAction;
  if ((row.item && isReview || ["withdrawn", "excluded"].includes(action)) && !basis) {
    error.textContent = "请先填写本次核对依据。"; draft.focus(); return;
  }
  error.textContent = "";
  controls.forEach((b) => { b.disabled = true; });
  Promise.resolve().then(async () => {
    if (row.item && isQueueAction) {
      const prefs = queuePrefs(ui);
      prefs.later = action === "later" ? [...new Set([...prefs.later, row.id])] : prefs.later.filter((id) => id !== row.id);
      ctx.saveUi();
    } else if (row.item) {
      await api.reviewKnowledgeItem(row.id, { decision: action, basis, baseRevision: pendingRevision });
    } else {
      const audit = { confirmed: "confirm", needs_info: "need_info", excluded: "exclude", withdrawn: "unreviewed", later: "skip", restore: "unreviewed" }[action];
      await api.reviewCard(row.id, { audit, ...(basis ? { reason: basis } : {}) });
    }
    await syncKnowledgeState();
    if (ui.nav !== "knowledge" || ui.kzReviewId !== row.id || runKey(ui.topicId, ui.paperId) !== scope) return;
    const label = { confirmed: "已审，可以引用", needs_info: "待补", excluded: "已排除", withdrawn: row.item ? "已撤回" : "已撤回确认 · 回到待审", later: "稍后审", restore: "已恢复审阅" }[action];
    ui.kzLastDecision = { id: row.id, scope, label };
    ctx.setDirty(false);
    ctx.renderMiddle();
    if (action === "confirmed") sproutEvent("stamped", `in:${row.id}:${pendingRevision ?? row.card.revision}`);
    document.querySelector("[data-kz-next], .kz-review-actions [data-back]")?.focus({ preventScroll: true });
  }).catch((e) => { error.textContent = ctx.humanError(e).message; })
    .finally(() => controls.forEach((b) => { b.disabled = false; }));
}

async function runControl(button) {
  const { ui, api } = ctx;
  const job = activeJob(ui);
  if (!job || job.actionPending || ctx.getState().display?.readOnly) return;
  const runId = job.run.id, id = job.id ?? runId, action = button.dataset.kzRunAction;
  job.actionPending = true; job.actionError = "";
  button.disabled = true;
  try {
    if (action === "pause") {
      const result = await api.pauseKnowledgeJob(id, runId);
      job.pausedRequested = Boolean(result.pending);
    } else if (action === "resume") {
      const result = await api.resumeKnowledgeJob(id, runId);
      job.id = result.jobId ?? job.id;
    } else if (action === "cancel") {
      await api.cancelKnowledgeJob(id, runId);
    } else if (action === "retry") {
      await api.retryKnowledgeChunk(id, Number(button.dataset.kzIndex), runId);
    }
    // All displayed states are from the persistent run, including an in-flight pause.
    const result = await api.knowledgeRun(runId);
    if (action === "retry") {
      const fresh = [...receiptIds(result.run)].filter((cid) => !job.receipts.has(cid));
      job.receipts = receiptIds(result.run);
      await syncKnowledgeState();
      if (fresh.length && activeJob(ui) === job) {
        const arrivals = ui.kzNewCards ??= new Map();
        arrivals.set(job.key, new Set([...(arrivals.get(job.key) ?? []), ...fresh]));
      }
    }
    job.run = result.run; job.id = result.jobId; job.activeChunk = result.job?.activeChunk; job.readError = "";
    if (job.run.status === "running") pollKnowledgeRun(job);
  } catch (e) {
    job.actionError = ctx.humanError(e).message;
  } finally {
    job.actionPending = false;
    button.disabled = false;
    if (activeJob(ui) === job) renderStageParts({ queue: action === "retry" });
  }
}

export function bindKnowledge(c) {
  ctx = c;
  document.addEventListener("click", (ev) => {
    const t = ev.target;
    const { ui, api, renderMiddle, renderShell } = ctx;
    if (t.closest?.("[data-knowledge-archive]")) {
      t.disabled = true;
      api.openKnowledgeArchive().then(() => ctx.refresh()).catch((error) => { t.disabled = false; ctx.setStatus(ctx.humanError(error).message); });
      return;
    }
    const tab = t.closest?.(".kztab");
    if (tab) {
      const prefs = queuePrefs(ui);
      prefs.tab = tab.dataset.kztab;
      prefs.anchor = null;
      document.querySelectorAll("[data-kztab]").forEach((b) => b.setAttribute("aria-pressed", String(b === tab)));
      updateQueue({ keepPosition: false });
      ctx.saveUi();
      return;
    }
    const open = t.closest?.("[data-kz-open-review]");
    if (open) { captureKnowledgePosition(); ctx.openReview(open.dataset.kzOpenReview); return; }
    const showNew = t.closest?.("[data-kz-show-new]");
    if (showNew) {
      const row = document.querySelector("[data-kz-new]");
      if (row) { row.scrollIntoView({ block: "nearest" }); row.focus({ preventScroll: true }); }
      return;
    }
    const runAction = t.closest?.("[data-kz-run-action]");
    if (runAction) { runControl(runAction); return; }
    const mobile = t.closest?.("[data-kz-mobile]");
    if (mobile) {
      const review = mobile.closest(".kz-review");
      const pane = mobile.dataset.kzMobile;
      ui.kzMobilePane = pane;
      review.dataset.mobilePane = pane;
      review.querySelectorAll(".kz-mobile-tabs button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.kzMobile === pane)));
      if (pane === "source" && !review.dataset.sourceVisited) {
        review.dataset.sourceVisited = "on";
        requestAnimationFrame(scrollToQuote);
      }
      return;
    }
    const quote = t.closest?.("[data-kz-quote-index]");
    if (quote) {
      ui.kzQuote = Number(quote.dataset.kzQuoteIndex);
      const row = knowledgeRows(ctx.getState(), ui).find((r) => r.id === ui.kzReviewId);
      if (row) {
        const source = sourcePaneHtml(ctx.getState(), row, ui);
        const old = document.querySelector(".kz-review-source");
        old.outerHTML = source.pane;
        const mobile = document.querySelector(".kz-mobile-evidence");
        mobile.innerHTML = mobileSourceHtml(source);
        if (quote.closest(".kzev") && innerWidth < 900) document.querySelector('.kz-mobile-tabs [data-kz-mobile="source"]')?.click();
        requestAnimationFrame(scrollToQuote);
      }
      return;
    }
    const withdraw = t.closest?.("[data-kz-withdraw]");
    if (withdraw) {
      const field = document.querySelector(".kz-review-basis");
      field.hidden = false;
      field.firstChild.textContent = "撤回确认的依据";
      field.querySelector("input").focus();
      withdraw.textContent = "确认撤回";
      withdraw.removeAttribute("data-kz-withdraw");
      withdraw.dataset.kzDecision = "withdrawn";
      return;
    }
    const decision = t.closest?.("[data-kz-decision]");
    if (decision) { decideRow(decision); return; }
    const meta = t.closest?.("[data-kz-save-meta]");
    if (meta) {
      const row = knowledgeRows(ctx.getState(), ui).find((r) => r.id === ui.kzReviewId);
      if (!row) return;
      const note = document.querySelector("#kz-review-note").value;
      const importance = document.querySelector("#kz-review-importance").value || null;
      meta.disabled = true;
      api.reviewCard(row.card.id, { note, importance }).then(async () => {
        await syncKnowledgeState();
        if (ui.kzReviewId === row.id) {
          ctx.setStatus("备注与重要程度已保存");
          const basis = document.querySelector("#kz-review-basis")?.value;
          if (!basis) ctx.setDirty(false);
        }
      }).catch((e) => { const er = document.querySelector("[data-kz-review-error]"); if (er) er.textContent = ctx.humanError(e).message; })
        .finally(() => { meta.disabled = false; });
      return;
    }
    // ── E3 分项审阅：面板切换 / 引文定位 / 条件确认 / 分项审核 / 改值 / 旧版回查 / 结构化 / 主题 ──
    const panel = t.closest?.(".kz-panel");
    if (panel) { if (!kzDropDraft()) return; ui.kzPanel = panel.dataset.panel; ui.cardOpen = null; ui.kiView = null; renderMiddle(); return; }
    const tostruct = t.closest?.(".kz-tostruct");
    if (tostruct) { ui.kzStruct = ui.kzStruct === tostruct.dataset.cid ? null : tostruct.dataset.cid; renderMiddle(); return; }
    const qk = t.closest?.(".kzq-kitem");
    if (qk) {
      if (!kzDropDraft()) return;
      const card = ctx.getState().cards.find((c) => c.id === qk.dataset.cid);
      ui.kzPanel = "cards";
      if (card) ui.kzTab = KZ_PART(card);
      ui.cardOpen = qk.dataset.cid || null;
      ui.kiView = null;
      renderMiddle();
      const el = document.querySelector(`.kitem[data-iid="${CSS.escape(qk.dataset.iid)}"]`);
      if (el) el.scrollIntoView({ block: "center" });
      return;
    }
    const pick = t.closest?.(".kz-pick");
    if (pick) {
      kzAct(() => api.resolveKnowledgeEvidence(pick.dataset.evid, { baseRevision: Number(pick.dataset.rev), candidate: { start: Number(pick.dataset.start) }, basis: "人工在多处命中里选定这一处" }), "已按选定位置重定引文");
      return;
    }
    const resolve = t.closest?.(".kz-resolve");
    if (resolve) {
      const quote = (resolve.closest(".kzev")?.querySelector(".kz-quote")?.value ?? "").trim();
      if (!quote) { ctx.setError("mid", { panel: "mid", message: "先粘贴要定位的原句：逐字比对才有意义。", detail: "", retry: null }); return; }
      kzAct(() => api.resolveKnowledgeEvidence(resolve.dataset.evid, { baseRevision: Number(resolve.dataset.rev), quote }), "已逐字核对原文（对不上不会写成已定位）");
      return;
    }
    const follow = t.closest?.(".kef-item, .kef-cond");
    if (follow) {
      const st = ctx.getState();
      const evid = follow.dataset.evid;
      const to = Number(follow.dataset.to);
      const newRef = { kind: "evidence", id: evid, revision: to };
      const isItem = follow.classList.contains("kef-item");
      const env = isItem
        ? (st.knowledge?.items ?? []).find((e) => e.id === follow.dataset.iid)
        : (st.knowledge?.contexts ?? []).find((e) => e.id === follow.dataset.ctxid);
      if (!env) { ctx.setError("mid", { panel: "mid", message: "这条记录已不在当前数据里：请刷新后再改绑，不凭旧界面保存。", detail: "", retry: null }); return; }
      const patch = isItem
        ? { evidenceRefs: (env.payload.evidenceRefs ?? []).map((b) => ((b?.ref ?? b)?.id === evid ? (b?.ref ? { ...b, ref: newRef } : newRef) : b)) }
        : { conditions: (env.payload.conditions ?? []).map((c) => (c.id === follow.dataset.condid
          ? { id: c.id, field: c.field, value: c.value, appliesTo: c.appliesTo, obtainedBy: c.obtainedBy, evidenceRefs: (c.evidenceRefs ?? []).map((r) => (r?.id === evid ? newRef : r)) }
          : { id: c.id, field: c.field, value: c.value, appliesTo: c.appliesTo, obtainedBy: c.obtainedBy, evidenceRefs: c.evidenceRefs ?? [] })) };
      kzAct(() => (isItem
        ? api.updateKnowledgeItem(env.id, { baseRevision: Number(follow.dataset.rev), patch, reason: "引文定位后改绑当前版" })
        : api.updateKnowledgeContext(env.id, { baseRevision: Number(follow.dataset.rev), patch, reason: "引文定位后改绑当前版" })),
        `引文已改绑${fmtVersion(to)}，${isItem ? "知识项" : "该条件"}回到待审：逐字核对后再确认`);
      return;
    }
    const condOne = t.closest?.(".kc-ok");
    if (condOne) {
      const basis = kzBasis(condOne.closest(".kzctx"), ".kc-basis");
      if (!basis) return;
      kzAct(() => api.reviewKnowledgeContext(condOne.dataset.ctxid, { baseRevision: Number(condOne.dataset.rev), decision: "confirmed", basis, conditionIds: [condOne.dataset.condid] }), (r) => kzAfterNote(r, "该条件已确认"));
      return;
    }
    const condAll = t.closest?.(".kc-all");
    if (condAll) {
      const basis = kzBasis(condAll.closest(".kzctx"), ".kc-basis");
      if (!basis) return;
      kzAct(() => api.reviewKnowledgeContext(condAll.dataset.ctxid, { baseRevision: Number(condAll.dataset.rev), decision: "confirmed", basis }), (r) => kzAfterNote(r, "条件已按清单确认"));
      return;
    }
    const condSave = t.closest?.(".kcf-save");
    if (condSave) {
      const box = condSave.closest(".kzctx");
      const editRow = condSave.closest(".kzcond-edit");
      const ctxId = condSave.dataset.ctxid;
      const env = (ctx.getState().knowledge?.contexts ?? []).find((e) => e.id === ctxId);
      if (!env || !editRow) { ctx.setError("mid", { panel: "mid", message: "这条条件已不在当前数据里：请刷新后再改，不凭旧界面保存。", detail: "", retry: null }); return; }
      const target = editRow.dataset.condid;
      const conditions = (env.payload.conditions ?? []).map((c) => {
        const row = c.id === target ? editRow : null;
        const fieldText = row ? (row.querySelector(".kcf-field")?.value ?? "").trim() : "";
        const value = row ? (kzValueFrom(row.querySelector(".kcf-raw")?.value, row.querySelector(".kcf-num")?.value, row.querySelector(".kcf-unit")?.value) ?? c.value) : c.value;
        return { id: c.id, field: fieldText ? { raw: fieldText } : c.field, value, appliesTo: c.appliesTo, evidenceRefs: c.evidenceRefs ?? [], obtainedBy: c.obtainedBy };
      });
      kzAct(() => api.updateKnowledgeContext(ctxId, { baseRevision: Number(condSave.dataset.rev), patch: { conditions }, reason: "人工核对后修订" }),
        (r) => `${r.affectedItems?.length ? `条件已改：${r.affectedItems.length} 个引用它的知识项回待审` : "条件已改（改动的条件回待审）"}`);
      return;
    }
    const iact = t.closest?.(".ki-ok, .ki-info, .ki-out");
    if (iact) {
      const box = iact.closest(".kitem");
      const basis = kzBasis(box, ".ki-basis");
      if (!basis) return;
      const decision = iact.classList.contains("ki-ok") ? "confirmed" : iact.classList.contains("ki-info") ? "needs_info" : "excluded";
      kzAct(async () => { const r = await api.reviewKnowledgeItem(iact.dataset.iid, { baseRevision: Number(iact.dataset.rev), decision, basis }); ui.kiView = null; if (decision === "confirmed") sproutEvent("stamped", `in:${iact.dataset.iid}:${r.revision}`); return r; },
        (r) => `${decision === "confirmed" ? "已确认" : decision === "needs_info" ? "已标待补" : "已排除"}（${fmtVersion(r.revision)}）${r.cardAudit ? ` · 整卡状态：${fmtEnum(r.cardAudit)}` : ""}`);
      return;
    }
    const save = t.closest?.(".ki-save");
    if (save) {
      const box = save.closest(".kitem");
      const patch = {};
      const value = kzValueFrom(box?.querySelector(".ki-raw")?.value, box?.querySelector(".ki-num")?.value, box?.querySelector(".ki-unit")?.value);
      if (value) patch.value = value;
      const scopeText = (box?.querySelector(".ki-scope")?.value ?? "").trim();
      if (scopeText) patch.scopeText = scopeText;
      if (!Object.keys(patch).length) { ctx.setStatus("没有需要保存的更改。"); return; }
      kzAct(async () => { await api.updateKnowledgeItem(save.dataset.iid, { baseRevision: Number(save.dataset.rev), patch, reason: "人工核对后修订" }); ui.kiView = null; }, "已存为新版（科学内容改动回到待审）");
      return;
    }
    const back = t.closest?.(".ki-back");
    if (back) { if (!kzDropDraft()) return; ui.kiView = null; renderMiddle(); return; }
    const go = t.closest?.(".ks-go");
    if (go) {
      const box = go.closest(".kzstruct");
      const quote = (box?.querySelector(".ks-quote")?.value ?? "").trim();
      const text = (box?.querySelector(".ks-text")?.value ?? "").trim();
      if (!quote || !text) { ctx.setError("mid", { panel: "mid", message: "结构化要同时给出逐字引文和知识项文本：缺一项就不生成。", detail: "", retry: null }); return; }
      const cond = (box?.querySelector(".ks-cond")?.value ?? "").trim();
      const value = kzValueFrom(box?.querySelector(".ks-raw")?.value, box?.querySelector(".ks-num")?.value, box?.querySelector(".ks-unit")?.value);
      const topicIds = ui.topicId ? [ui.topicId] : undefined;
      const condParts = kzCondSplit(cond);
      const condValue = kzValueFrom(condParts.rhs, "", "") ?? { kind: "category", raw: condParts.rhs, label: condParts.rhs };
      const srcCard = ctx.getState().cards.find((c) => c.id === go.dataset.cid);
      const anchorAsset = box?.querySelector(".ks-src")?.value === "asset" && srcCard?.assetId;
      const sourceRef = anchorAsset ? { kind: "asset", id: srcCard.assetId } : undefined;
      kzAct(async () => {
        await api.structureCard(go.dataset.cid, {
          baseRevision: Number(go.dataset.rev),
          evidence: [{ localId: "e1", ...(sourceRef ? { sourceRef } : {}), quote }],
          contexts: cond ? [{ localId: "c1", subject: text.slice(0, 60), ...(topicIds ? { topicIds } : {}), conditions: [{ id: "kcn_1", field: { raw: condParts.name.slice(0, 60) }, value: condValue, appliesTo: { subject: "本项判断", stage: "本次实验" }, obtainedBy: "human_record" }] }] : [],
          items: [{ localId: "i1", contentType: "claim", nature: "observation", text, ...(value ? { value } : {}), evidenceRefs: [{ localId: "e1" }], ...(cond ? { contextRefs: [{ kind: "context", localId: "c1" }] } : {}), ...(topicIds ? { topicIds } : {}) }],
        });
        ui.kzStruct = null;
        ui.cardOpen = go.dataset.cid;
        ui.kzTab = "todo";
      }, "已结构化这一张卡：引文／条件／知识项全部待审");
      return;
    }
    const tsave = t.closest?.(".kt-save");
    if (tsave) {
      const row = tsave.closest(".ktheme");
      const members = kzRefsFrom(row?.querySelectorAll(".kt-m") ?? [], "item");
      if (!members.length) { ctx.setError("mid", { panel: "mid", message: "主题至少要有一个成员：勾选要归入的知识项。", detail: "", retry: null }); return; }
      const judgments = kzRefsFrom(row?.querySelectorAll(".kt-j") ?? [], "item");
      const name = (row?.querySelector(".kt-name")?.value ?? "").trim();
      const definition = (row?.querySelector(".kt-def")?.value ?? "").trim();
      const patch = { members, currentJudgmentRefs: judgments, ...(name ? { name } : {}), ...(definition ? { definition } : {}) };
      kzAct(() => kzThemeCommit((allow) => api.updateTheme(tsave.dataset.tid, { baseRevision: Number(tsave.dataset.rev), patch, allowCrossTopic: allow })),
        (r) => `主题已更新：成员 ${r?.members ?? members.length} 项 · 当前认识 ${r?.currentJudgmentRefs ?? judgments.length} 项`);
      return;
    }
    const kgo = t.closest?.(".kn-go");
    if (kgo) {
      const box = kgo.closest(".ktnew");
      const name = (box?.querySelector(".kn-name")?.value ?? "").trim();
      const members = kzRefsFrom(box?.querySelectorAll(".kn-m") ?? [], "item");
      if (!name || !members.length) { ctx.setError("mid", { panel: "mid", message: "新主题要有名称和至少一个成员。", detail: "", retry: null }); return; }
      const judgments = kzRefsFrom(box?.querySelectorAll(".kn-j") ?? [], "item");
      const definition = (box?.querySelector(".kn-def")?.value ?? "").trim();
      kzAct(() => kzThemeCommit((allowCrossTopic) => api.createTheme({ topicId: ui.topicId, name, ...(definition ? { definition } : {}), members, currentJudgmentRefs: judgments, allowCrossTopic }), { name, definition, members, currentJudgmentRefs: judgments }), "主题已创建");
      return;
    }
  });
  document.addEventListener("change", async (ev) => {
    const { ui } = ctx;
    if (ev.target.id === "kz-paper") {
      if (!kzDropDraft()) { ev.target.value = ui.paperId; return; }
      captureKnowledgePosition();
      ui.paperId = ev.target.value; ui.assetId = null; ui.highlight = null; ui.kzReviewId = null;
      ui.kiView = null; ui.kzStruct = null; ui.kzLastDecision = null;
      ctx.clearAllErrors(); ctx.renderAll(); restoreKnowledgePosition(); return;
    }
    if (ev.target.id === "kz-queue-sort") {
      queuePrefs(ui).sort = ev.target.value; queuePrefs(ui).anchor = null; ctx.saveUi(); updateQueue({ keepPosition: false }); return;
    }
    if (ev.target.id === "kz-review-importance") ctx.setDirty(true);
    if (ev.target.classList.contains("ki-old")) {
      const box = ev.target.closest(".kitem");
      const iid = box?.dataset.iid;
      const rev = Number(ev.target.value);
      if (!iid) return;
      if (!rev) { ui.kiView = null; ctx.renderMiddle(); return; }
      try {
        const r = await ctx.api.knowledgeItem(iid, rev, ctx.ui.topicId || undefined);
        ui.kiView = { id: iid, revision: r.revision, payload: r.payload };
        ctx.renderMiddle();
        ctx.setStatus(`正在回查${fmtVersion(r.revision)}（只读，不可直接审核）`);
      } catch (e) { const h = ctx.humanError(e); ctx.setError("mid", { panel: "mid", message: h.message, detail: h.detail, retry: null }); }
      return;
    }
    if (ev.target.classList.contains("kt-m") || ev.target.classList.contains("kt-j") || ev.target.classList.contains("kn-m") || ev.target.classList.contains("kn-j")) {
      ev.target.closest("label")?.classList.toggle("on", ev.target.checked);
    }
  });
  // E3：审阅草稿（依据/值/主题/备注）只存在于页面上，标记为未保存，避免刷新或后台任务把它冲掉。
  document.addEventListener("input", (ev) => {
    if (ev.target.id === "kz-queue-search") {
      const prefs = queuePrefs(ctx.ui);
      prefs.query = ev.target.value;
      prefs.anchor = null;
      updateQueue({ keepPosition: false }); ctx.saveUi(); return;
    }
    if (ev.target.matches?.(KZ_DRAFT) || ["kz-review-note", "k-purpose"].includes(ev.target.id)) ctx.setDirty(true);
  });
}
