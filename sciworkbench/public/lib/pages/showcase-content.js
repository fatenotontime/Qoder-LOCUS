import { sourceLocation } from "../files.js";
import { esc } from "../views.js";
import { fmtTime, fmtVersion } from "../format.js";
import { refLabel } from "../refs.js";

const category = { observation: "观察", method: "方法", definition: "定义", claim: "作者推断", limitation: "适用限制", question: "问题" };
const normalize = (v) => String(v ?? "").trim().toLocaleLowerCase();

function sourcePaper(state, card) {
  return state.papers.find((p) => p.id === card.paperId) ??
    state.papers.find((p) => state.attachments.some((a) => a.paperId === p.id && a.assetId === card.assetId));
}

function legacyCategory(card) {
  if (card.secondaryCitation) return "转引";
  const reported = card.extracted?.fields?.["类型"];
  if (reported === "作者推断") return "作者推断";
  if (reported === "作者修正意见") return "适用限制";
  if (card.kind === "data") return "数据";
  return category[card.contentType] ?? "观察";
}

export function libraryRows(state, topicId) {
  const items = state.knowledge?.items ?? [];
  return state.cards.flatMap((card) => {
    const paper = sourcePaper(state, card);
    const asset = state.assets.find((a) => a.id === card.assetId);
    if (!paper || (topicId && paper.topicIds.length && !paper.topicIds.includes(topicId))) return [];
    const attached = items.filter((i) => i.payload.cardId === card.id);
    const source = [paper.authors?.[0], paper.year].filter(Boolean).join(" · ") || paper.title;
    const common = { paper, asset, source, card, isSecondary: card.secondaryCitation };
    if (!attached.length && card.audit === "confirm") {
      return [{ ...common, key: card.id, title: card.rawText, category: legacyCategory(card),
        conditions: [card.scope, ...(card.extracted?.conditions ?? [])].filter(Boolean).join(" · "),
        value: Object.entries(card.extracted?.fields ?? {}).map(([k, v]) => k + " " + v).join(" · "),
        quote: card.locator?.sectionQuote ?? "", revision: card.revision, ref: { kind: "card", id: card.id } }];
    }
    return attached.filter((i) => i.payload.review?.status === "confirmed" &&
      (!topicId || !i.payload.topicIds?.length || i.payload.topicIds.includes(topicId))).map((i) => {
      const p = i.payload;
      const evidenceRef = p.evidenceRefs?.[0]?.ref;
      const env = state.knowledge.evidence.find((e) => e.id === evidenceRef?.id);
      const ev = env?.revision === evidenceRef?.revision ? env?.payload : env?.history?.find((h) => h.revision === evidenceRef?.revision)?.payload;
      const c = (p.contextRefs ?? []).flatMap((r) => {
        const ctx = state.knowledge.contexts.find((e) => e.id === r.id);
        const pinned = ctx?.revision === r.revision ? ctx?.payload : ctx?.history?.find((h) => h.revision === r.revision)?.payload;
        return (pinned?.conditions ?? []).map((f) => f.field.raw + " " + f.value.raw);
      });
      const sourceAsset = ev?.sourceRef?.kind === "asset" && state.assets.find((a) => a.id === ev.sourceRef.id) || asset;
      const value = p.value?.raw || Object.entries(card.extracted?.fields ?? {}).map(([k, v]) => k + " " + v).join(" · ");
      const ref = ev?.sourceRef;
      const archive = ref && state.knowledge.sourceVersions?.find((v) => v.sourceRef.kind === ref.kind &&
        v.sourceRef.id === ref.id && v.sourceRef.version === ref.version && v.sourceRef.contentHash === ref.contentHash);
      const sourceText = archive?.payload?.text ?? (ref?.kind === "card" ? archive?.payload?.rawText : undefined)
        ?? ((!ref || (ref.kind === "asset" && (!ref.contentHash || ref.contentHash === sourceAsset?.hash))) ? sourceAsset?.text : undefined);
      const status = ref && !sourceText ? "source_missing" : ev?.locationStatus;
      return { ...common, asset: sourceAsset, key: i.id, item: i, title: card.extraction === "manual" && card.rawText.length < 175 ? card.rawText : p.text,
        category: p.origin?.secondaryCitation ? "转引" : p.contentType === "observation" ? legacyCategory(card) : category[p.contentType] ?? legacyCategory(card), conditions: [p.scopeText, ...c].filter(Boolean).join(" · ") || common.card.extracted?.conditions?.join(" · ") || "",
        value, sourceText, quote: ev?.quote ?? card.locator?.sectionQuote ?? "", status,
        group: p.subquestionIds?.[0], revision: i.revision, ref: { kind: "item", id: i.id, revision: i.revision } };
    });
  });
}

export function libraryResultsHtml(state, ui, rows) {
  const search = normalize(ui.libraryQuery);
  const filtered = rows.filter((r) => (!ui.libraryPaper || r.paper.id === ui.libraryPaper) &&
    (!search || [r.title, r.conditions, r.value, r.source, r.category].some((v) => normalize(v).includes(search))));
  if (!filtered.length) return '<p class="hint">暂无符合条件的已审证据。</p>';
  const groups = new Map();
  for (const row of filtered) groups.set(row.group, [...(groups.get(row.group) ?? []), row]);
  return [...groups].map(([group, entries]) => {
    const question = state.subquestions.find((q) => q.id === group && q.topicId === ui.topicId)?.question;
    return '<section class="locus-evidence-group">' + (question ? '<h3>' + esc(question) + '</h3>' : '') +
      entries.map((r) => '<button type="button" class="locus-evidence-row" data-library-pick="' + esc(r.key) +
        '" data-library-category="' + esc(r.category) + '" data-category-match="' + (r.category === ui.libraryCategory) +
        '" aria-haspopup="dialog"><span class="evidence-category">' + esc(r.category) +
        '</span><span><strong>' + esc(r.title) + '</strong><small>' + esc([r.value, r.conditions].filter(Boolean).join(" · ")) +
        '</small></span><span class="evidence-source">' + esc(r.source) + '</span></button>').join("") + '</section>';
  }).join("");
}

export function literatureTree(state, ui, rows) {
  if (!rows.length) return "";
  const groups = new Map();
  for (const row of rows) groups.set(row.category, (groups.get(row.category) ?? 0) + 1);
  const slots = [[20,34],[73,31],[39,24],[57,37],[13,52],[85,48],[37,57]];
  const colors = { "观察": "apple", "数据": "pear", "作者推断": "plum", "适用限制": "greengage" };
  const sprites = ["apple", "pear", "plum", "greengage"];
  const current = ui.libraryCategory;
  return `<div class="literature-tree-panel"><figure class="literature-tree" aria-label="知识类别">
    <img class="tree-art" src="/assets/paper/literature-tree.webp" alt="">
    ${[...groups].map(([group, count], index) => {
      const [x, y] = slots[index % slots.length];
      return `<div class="fruit-position" style="--fruit-x:${x}%;--fruit-y:${y}%">
        <button type="button" data-literature-category="${esc(group)}" data-tree-title="${esc(group)}" data-tree-summary="${count} 张知识卡"
          aria-pressed="${current === group}" aria-label="${esc(group)}，${count} 张知识卡">
          <img class="fruit-illustration" src="/assets/paper/workbench/fruit-${colors[group] ?? sprites[index % sprites.length]}.webp" alt="">
          <span class="fruit-count" aria-hidden="true">${count}</span>
        </button></div>`;
    }).join("")}
  </figure><div class="tree-paper-caption" data-tree-caption>
    <strong>${esc(current || "知识类别")}</strong><small>${current ? (groups.get(current) ?? 0) + " 张知识卡" : "点击果实定位卡片"}</small>
  </div></div>`;
}

export function libraryHtml(state, ui, rows) {
  const papers = state.papers.filter((p) => !ui.topicId || p.topicIds.includes(ui.topicId));
  return '<div class="locus-evidence library-columns"><aside class="library-index">' + literatureTree(state, ui, rows) +
    '<button type="button" class="primary library-extract" data-workbench-link="knowledge">' +
    '<img src="/assets/paper/workbench/extract-seal.webp" alt="">提取与审阅</button></aside><section class="library-cards" aria-label="知识卡"><div class="locus-evidence-toolbar">' +
    '<label><span class="sr-only">搜索证据</span><input id="library-search" type="search" placeholder="搜索材料、数值或条件" value="' + esc(ui.libraryQuery) + '"></label>' +
    (papers.length > 1 ? '<label><span class="sr-only">来源</span><select id="library-paper"><option value="">全部来源</option>' +
      papers.map((p) => '<option value="' + esc(p.id) + '"' + (p.id === ui.libraryPaper ? " selected" : "") + '>' + esc(p.title) + '</option>').join("") + '</select></label>' : "") +
    '</div><h3 class="library-reviewed-title">已审知识卡 <span class="hint">· ' + rows.length + ' 张</span></h3><div id="library-evidence-list">' +
    libraryResultsHtml(state, ui, rows) + '</div></section></div>';
}

function excerpt(text, quote, status) {
  const start = text.indexOf(quote);
  if (!quote) return '<p class="hint">当前证据未保存逐字引文。</p>';
  if (!text || status === "source_missing") return '<blockquote>' + esc(quote) + '</blockquote><p class="hint">固定版本原文暂不可读。</p>';
  if (start < 0 || ["unmatched", "insufficient"].includes(status)) return '<blockquote>' + esc(quote) + '</blockquote><p class="hint">引文未能定位。</p>';
  if (status === "ambiguous" || text.indexOf(quote, start + 1) >= 0) return '<blockquote>' + esc(quote) + '</blockquote><p class="hint">引文多处命中。</p>';
  return '<blockquote data-library-quote>' + esc(text.slice(Math.max(0, start - 135), start)) + '<mark>' + esc(quote) + '</mark>' +
    esc(text.slice(start + quote.length, start + quote.length + 135)) + '</blockquote>';
}

export function libraryDetailsHtml(picked) {
  return '<section class="locus-evidence-details"><p class="show-eyebrow">' + esc(picked.category + " · " + fmtVersion(picked.revision)) +
    ' · 已审</p><h3>' + esc(picked.title) + '</h3>' + (picked.conditions ? '<p>' + esc(picked.conditions) + '</p>' : "") +
    (picked.value ? '<p class="hint">' + esc(picked.value) + '</p>' : "") +
    '<div class="locus-evidence-source"><strong>' + esc(picked.paper.title) + '</strong>' +
    '<p class="hint">' + esc([picked.asset?.name, picked.paper.license].filter(Boolean).join(" · ")) + '</p>' +
    excerpt(picked.sourceText ?? picked.asset?.text ?? "", picked.quote, picked.status) + sourceLocation(picked.asset, picked.quote) +
    '</div></section>';
}

export function chatCitation(state, chat, message, token) {
  const fragments = message.snapshot?.fragments ?? [];
  const ordinal = /(?:^|\b)碎片\s*(\d+)/.exec(token)?.[1];
  let fragment = fragments.find((f) => f.label === token);
  if (!fragment && ordinal) fragment = fragments[Number(ordinal) - 1];
  if (fragment) return { ...fragment, token };
  if (message.curated && ordinal) {
    const ref = chat.scope[Number(ordinal) - 1];
    if (ref) return { token, ref, label: refLabel(state, ref), version: "展示补录 · 引用对象", excerpt: "" };
  }
  return { token };
}

function siteAiDemoHtml() {
  return '<form data-site-ai-demo class="locus-composer"><label for="site-ai-example">用公开样本试问</label><select id="site-ai-example" name="questionId">' +
    '<option value="duration">哪些材料干燥后漂浮更久？</option><option value="limits">能外推到真实海浪吗？</option>' +
    '<option value="next">下一次该比较哪两组条件？</option></select><button type="submit" class="primary">提问</button>' +
    '<p data-site-ai-status role="status"></p><p data-site-ai-answer style="white-space:pre-wrap" hidden></p></form>';
}

export function conversationHtml(state, chat, ui, readOnly) {
  const messages = chat.messages;
  const pending = messages.some((m) => m.status === "running");
  const draft = ui.chatDrafts?.[chat.id] ?? "";
  const question = state.subquestions.find((q) => q.id === chat.subquestionId);
  return '<div class="locus-conversation"><header class="locus-conversation-context"><span>' +
    esc(question?.question || "课题讨论") + '</span><button type="button" data-chat-context aria-haspopup="dialog">上下文地图</button></header>' +
    '<div class="locus-messages" id="chat-log">' + (messages.map((m) => {
      const isUser = m.role === "user";
      const badge = m.curated ? "人工整理" : readOnly && !isUser ? "保存的回答" : "";
      let html = '<p>' + esc(m.content) + '</p>';
      const attrs = ' data-mid="' + esc(m.id) + '"';
      if (m.status === "running") html = '<p role="status">等待 AI 返回… <button type="button" class="chat-cancel"' + attrs + '>取消</button></p>';
      if (m.status === "failed" || m.status === "cancelled") html = '<p role="alert">' + esc(m.error || (m.status === "failed" ? "回答失败" : "已取消")) +
        ' <button type="button" class="chat-retry"' + attrs + '>重试</button></p>';
      const refs = !isUser && m.status === "done" && m.sources?.length
        ? '<div class="locus-message-citations" aria-label="消息引用">' + m.sources.map((token, index) => {
          const cite = chatCitation(state, chat, m, token);
          return '<button type="button" class="citation-link" data-chat-cite="' + index + '"' + attrs +
            ' aria-label="引用 ' + (index + 1) + '：' + esc(cite.label || token) + '" title="' + esc(cite.label || token) + '">[' + (index + 1) + ']</button>';
        }).join("") + '</div>' : "";
      return '<article class="locus-message ' + (isUser ? "is-user" : "is-assistant") + '"><small>' +
        (isUser ? "研究者" : "助手") + (badge ? ' <span class="badge">' + esc(badge) + '</span>' : "") + '</small>' + html + refs + '</article>';
    }).join("") || '<p class="hint">围绕当前课题提一个问题。</p>') + '</div>' +
    (readOnly ? (window.__LOCUS_DISPLAY__?.siteAi ? siteAiDemoHtml() : "") : '<div class="locus-composer"><label class="sr-only" for="chat-text">消息</label><textarea id="chat-text" rows="2" placeholder="围绕已选课题材料提问…">' +
      esc(draft) + '</textarea><button type="button" class="primary" id="chat-send"' + (pending ? " disabled" : "") + '>发送</button><p id="chat-send-feedback" role="status"></p></div>') + '</div>';
}

export function chatSourceHtml(state, chat, ui) {
  if (ui.chatCite) {
    const message = chat.messages.find((m) => m.id === ui.chatCite.id);
    const token = message?.sources?.[ui.chatCite.index];
    if (!token) return "";
    const cite = chatCitation(state, chat, message, token);
    const r = cite.ref;
    const card = r?.kind === "card" ? state.cards.find((c) => c.id === r.id) : null;
    const item = r?.kind === "item" ? state.knowledge.items.find((i) => i.id === r.id) : null;
    const sameVersion = !r?.revision || r.revision === (item?.revision ?? card?.revision);
    const quotes = card?.locator?.sectionQuote || "";
    const original = state.assets.find((a) => a.id === card?.assetId);
    return '<div class="locus-chat-source"><button type="button" class="quiet" data-chat-close>收起</button><h3>' + esc(cite.label || "来源待核对") +
      '</h3>' + (cite.version ? '<p class="hint">' + esc(cite.version) + '</p>' : "") + (cite.excerpt ? '<blockquote>' + esc(cite.excerpt) + '</blockquote>' : "") +
      (sameVersion && original && quotes ? excerpt(original.text, quotes, null) : "") +
      (sameVersion && (card || item) ? '<button type="button" data-kz-open-review="' + esc(r.id) + '">在原文中看</button>' :
      !r ? '<p class="hint">这条消息未保存可定位的对象。</p>' : "") + '</div>';
  }
  return "";
}
