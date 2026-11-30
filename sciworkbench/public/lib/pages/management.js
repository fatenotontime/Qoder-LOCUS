import { esc } from "../views.js";
import { fmtEnum, fmtVersion } from "../format.js";
import { experimentOverviewHtml } from "./experiment-overview.js";

export const MANAGED = {
  papers: { title: "文献管理", create: "新建或导入", empty: "当前课题暂无文献" },
  protocol: { title: "方案管理", create: "新建方案", empty: "当前课题暂无方案" },
  record: { title: "执行总览", create: "创建执行或导入数据", empty: "当前课题暂无执行" },
  experiment: { title: "实验", create: "新建", empty: "当前课题暂无实验条目" },
  analysis: { title: "分析任务管理", create: "新建分析任务", empty: "当前课题暂无分析任务" },
  chat: { title: "对话管理", create: "新建对话", empty: "当前课题暂无对话" },
};

export function managementRows(state, ui, query = "") {
  const inTopic = (object) => !ui.topicId || object.topicId === ui.topicId;
  const { nav } = ui;
  let rows;
  switch (nav) {
    case "papers":
      rows = state.papers.filter((p) => !ui.topicId || p.topicIds.includes(ui.topicId) || !p.topicIds.length).map((p) => ({
        id: p.id, name: p.title, meta: [p.authors.join("、"), p.year].filter(Boolean).join(" · "),
        status: `${state.attachments.filter((a) => a.paperId === p.id).length} 份附件`,
      }));
      break;
    case "protocol":
      rows = state.protocols.filter(inTopic).map((p) => ({
        id: p.id, name: p.name, meta: p.purpose || p.revisions.at(-1)?.purpose,
        status: `${fmtVersion(p.revision)} · ${fmtEnum(p.sourceKind)}`,
      }));
      break;
    case "record":
      rows = state.executions.filter(inTopic).map((e) => ({
        id: e.id, name: state.protocols.find((p) => p.id === e.protocolId)?.name ?? "执行",
        meta: `${e.events.length} 条记录${e.origin === "reconstructed" ? " · 文献重构" : ""}`,
        status: e.phase === "preparing" ? "准备稿" : fmtEnum(e.status),
      }));
      break;
    case "analysis":
      rows = state.analysisTasks.filter(inTopic).map((task) => ({
        id: task.id, name: task.title,
        meta: state.subquestions.find((q) => q.id === task.subquestionId)?.question,
        status: task.recommendation ? "已推荐" : task.snapshot ? "已冻结上下文" : "待推荐",
      }));
      break;
    case "chat":
      rows = state.chats.filter(inTopic).map((c) => ({
        id: c.id, name: state.subquestions.find((q) => q.id === c.subquestionId)?.question ?? "课题对话",
        meta: `${c.scope.length} 个上下文对象`, status: `${c.messages.length} 条消息`,
      }));
      break;
    default: return "";
  }
  const needle = query.trim().toLocaleLowerCase();
  const shown = rows.filter((x) => [x.name, x.meta, x.status].some((v) => String(v ?? "").toLocaleLowerCase().includes(needle)));
  if (!shown.length) return `<p class="manage-empty">${rows.length ? "未找到符合条件的条目。" : MANAGED[nav].empty}</p>`;
  const action = { papers: "打开", protocol: "查看方案", record: "查看记录", analysis: "打开任务", chat: "打开对话" }[nav];
  return shown.map((row) => `<article class="manage-row">
    <button type="button" class="manage-object" ${nav === "papers" && ui.paperManageId === row.id ? 'aria-current="true"' : ""} data-manage-open="${esc(row.id)}">
      <span><strong>${esc(row.name)}</strong>${row.meta ? `<small>${esc(row.meta)}</small>` : ""}</span>
      <span class="manage-status">${esc(row.status)}</span>
      <span class="manage-link">${action} →</span>
    </button>
    ${nav === "papers" && !state.display?.readOnly ? `<button type="button" data-manage-paper="${esc(row.id)}" aria-pressed="${ui.paperManageId === row.id}">管理附件与题录</button>` : ""}
  </article>`).join("");
}

export function managementHtml(state, ui) {
  if (ui.nav === "experiment") return experimentOverviewHtml(state, ui, { assets: ui.experimentAssets });
  const query = ui.manageQueries?.[`${ui.topicId}:${ui.nav}`] ?? "";
  const recordData = ui.nav === "record" ? state.tables.filter((t) => !ui.topicId ||
    state.assets.some((a) => a.id === t.assetId && a.topicId === ui.topicId)) : [];
  return `<div class="management-page">
    <div class="manage-toolbar">
      <input type="search" id="manage-search" value="${esc(query)}" placeholder="搜索${MANAGED[ui.nav].title.replace(/管理|总览/g, "")}" aria-label="搜索当前列表" />
      ${state.display?.readOnly ? "" : ui.nav === "chat" ? '<button type="button" class="primary" data-new-chat aria-haspopup="dialog">＋ 新建对话</button>' : `<button type="button" class="primary" data-toggle-create aria-controls="create-area" aria-expanded="${Boolean(ui.createOpen)}">＋ ${MANAGED[ui.nav].create}</button>`}
    </div>
    <div class="manage-rows" id="manage-rows">${managementRows(state, ui, query)}</div>
    ${recordData.length ? `<section class="manage-tables"><h3>数据表</h3>${recordData.map((t) => `<button class="tbl-open" data-tid="${esc(t.id)}">查看表格 · ${esc(state.assets.find((a) => a.id === t.assetId)?.name ?? t.name ?? "数据表")}</button>`).join("")}</section>` : ""}
    ${!state.display?.readOnly && ui.nav === "record" ? `<button type="button" data-toggle-tools aria-controls="tools-area" aria-expanded="${Boolean(ui.toolsOpen)}">样品与手写记录</button>` : ""}
  </div>`;
}
