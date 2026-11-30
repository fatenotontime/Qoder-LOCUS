import { DATABASE_TYPES, COLUMN_NAMES_ZH, DARWIN_TOPIC, EXTENSION_PATH, extensionSource, sourceTitle, suggestedDatabases } from "../research-database.js";
import { filePicker, readBase64 } from "../files.js";
import { esc } from "../views.js";

let extensionRequest;

export async function mountResearchDatabase(root, options) {
  const { topicId, api, getState, syncState, openTable, legacyHtml, openLegacy, humanError } = options;
  const readonly = Boolean(getState().display?.readOnly);
  if (topicId === DARWIN_TOPIC) extensionRequest ??= fetch(EXTENSION_PATH)
    .then((response) => response.ok ? response.text() : "")
    .then((csv) => csv ? extensionSource(csv) : null).catch(() => null);
  const extension = topicId === DARWIN_TOPIC ? await extensionRequest : null;
  if (!root.isConnected) return;
  let selected = options.selected ?? "";
  let filter = "confirmed";
  let sourceId = "";
  let start = 1;
  let limit = 40;
  let rowKey = "";
  const checked = new Set();
  let feedback = "";
  let busy = false;
  const types = Object.entries(DATABASE_TYPES);
  const getDatabases = () => suggestedDatabases(getState(), topicId, extension);
  const current = () => getDatabases().find((entry) => entry.id === selected);
  const getSources = () => {
    const state = getState();
    const assetIds = new Set(state.assets.filter((item) => item.topicId === topicId).map((item) => item.id));
    const tables = state.tables.filter((table) => assetIds.has(table.assetId));
    return extension ? [...tables, extension] : tables;
  };
  const statuses = { confirmed: "已入库", pending: "待审草稿", excluded: "已排除" };
  const data = root.querySelector("[data-research-db-content]");

  function paint() {
    const importOpen = data.querySelector(".research-db-import")?.open;
    const dbs = getDatabases();
    if (!dbs.some((db) => db.id === selected)) selected = dbs[0]?.id ?? "";
    const db = current();
    const type = DATABASE_TYPES[db?.type];
    const buckets = db ? db.rows.reduce((counts, row) => { counts[row.status]++; return counts; }, { confirmed: 0, pending: 0, excluded: 0 }) : {};
    const shown = db?.rows.filter((row) => row.status === filter) ?? [];
    const inspected = db?.rows.find((row) => row.id === rowKey);
    const rowEditable = filter === "pending" && !readonly;
    const cols = Object.entries(type?.fields ?? {});
    const sources = getSources().filter((source) => source.rows.length);
    const rawSources = [...new Map(db?.rows.map((row) => [row.source.id, row.source]) ?? []).values()];
    const inactive = busy ? " disabled" : "";
    data.innerHTML = '<div class="research-db-header"><div><h2>科研数据库</h2><p class="hint">按数据用途入库，每条记录保留原表和行号。</p></div>' +
      (!readonly && topicId ? '<button type="button" class="primary" data-db-create>＋ 新建数据库</button>' : "") + '</div>' +
      '<p class="research-db-feedback" role="status">' + esc(feedback) + "</p>" +
      (dbs.length ? '<label class="research-db-select">当前数据库 <select data-db-select' + inactive + '>' +
        dbs.map((item) => '<option value="' + esc(item.id) + '"' + (item.id === selected ? " selected" : "") + '>' + esc(item.name) + '</option>').join("") + '</select></label>' :
        '<p>当前课题还没有数据库。可按用途新建一种结构。</p>') +
      (db ? '<div class="research-db-description"><strong>' + esc(type.title) + '</strong><span>' + esc(type.purpose) + '</span></div>' : "") +
      (db && !readonly ? '<details class="research-db-import"' + (busy || importOpen ? " open" : "") + '><summary>导入原表并生成草稿</summary>' +
        '<form data-db-import><label>课题原表<select name="sourceId" required' + inactive + '><option value="">选择原表</option>' +
        sources.map((source) => '<option value="' + esc(source.id) + '"' + (source.id === sourceId ? " selected" : "") + '>' +
          esc(sourceTitle(source)) + ' · ' + source.rows.length + ' 行</option>').join("") + '</select></label>' +
        '<label>从第几行开始<input type="number" min="1" step="1" name="start" value="' + start + '"' + inactive + '></label>' +
        '<button type="submit" class="primary"' + inactive + '>整理入库草稿</button><p class="hint">每批最多读取原表 100 行，生成后逐条复核。</p></form>' +
        '<form data-db-upload>' + filePicker("research-db-file", "table", { title: "添加原始数据表" }) +
        '<button type="submit"' + inactive + '>上传并归档原表</button></form></details>' : "") +
      (db ? '<div class="research-db-tabs" role="group" aria-label="入库状态">' +
        Object.entries(statuses).map(([key, label]) => '<button type="button" data-db-filter="' + key + '" aria-pressed="' + (filter === key) + '"' + inactive + '>' + label + ' ' + buckets[key] + '</button>').join("") +
        '</div><div class="tablewrap research-db-rows"><table class="grid"><thead><tr>' +
        (rowEditable ? '<th scope="col">审核</th>' : "") + cols.map(([,label]) => '<th scope="col">' + esc(label) + '</th>').join("") + '<th scope="col">来源</th></tr></thead><tbody>' +
        shown.slice(0, limit).map((row, index) => '<tr>' + (rowEditable ? '<td><input type="checkbox" data-db-check value="' + esc(row.id) +
          '" aria-label="核对第 ' + (index + 1) + ' 项"' + (checked.has(row.id) ? " checked" : "") + inactive + '></td>' : "") + cols.map(([key]) => '<td>' + esc(row.fields[key] || "—") + '</td>').join("") +
          '<td><button type="button" class="quiet" data-db-row="' + esc(row.id) + '" aria-expanded="' + (rowKey === row.id) + '">' +
          esc(row.source.location) + ' · 第 ' + row.source.row + ' 行</button></td></tr>').join("") + '</tbody></table></div>' +
        (shown.length ? "" : '<p class="hint">这里还没有' + statuses[filter] + '记录。</p>') +
        (rowEditable && shown.length ? '<div class="show-actions"><button type="button" class="primary" data-db-review="confirmed"' + inactive + '>确认所选行入库</button>' +
          '<button type="button" data-db-review="excluded"' + inactive + '>排除所选行</button></div>' : "") +
        (shown.length > limit ? '<button type="button" class="quiet" data-db-more>显示更多</button>' : "") +
        (inspected ? sourceDetail(inspected) : "") +
        (rawSources.length ? '<details class="research-db-originals"><summary>已关联原表（' + rawSources.length + '）</summary><ul>' +
          rawSources.map((source) => '<li>' + rawLink(source) + '</li>').join("") + '</ul></details>' : "") : "");
    options.onSelect(selected);
  }

  function rawLink(source) {
    return source.file ? '<a href="' + esc(source.file) + '" download>' + esc(source.title) + '</a>' :
      '<button type="button" class="quiet" data-db-raw="' + esc(source.id) + '" data-version="' + source.revision +
      '" data-raw-row="' + (source.row - 1) + '">' + esc(source.title) + '</button>';
  }

  function sourceDetail(row) {
    const source = row.source;
    const provenance = current()?.imports.find((entry) => entry.id === row.importId);
    return '<section class="show-card research-db-provenance" data-db-row-detail tabindex="-1"><h3>来源核对</h3><p">' +
      rawLink(source) + ' · 第 ' + source.row + ' 行 · 第 ' + source.revision + ' 版</p><dl>' +
      source.columns.map((key, index) => '<div><dt>' + esc(COLUMN_NAMES_ZH[key] ?? key) + '</dt><dd>' + esc(source.raw[index] || "原表留空") + '</dd></div>').join("") +
      '</dl>' + (provenance ? '<p class="hint">由 ' + esc(provenance.model) + ' 提出映射，原值来自上表。</p>' : "") +
      '<button type="button" class="quiet" data-db-close-source>关闭来源</button></section>';
  }

  const create = root.querySelector("dialog[data-db-new]");
  if (create) create.querySelector("[name=type]").innerHTML = types.map(([key, type]) =>
    '<option value="' + key + '">' + esc(type.title) + '</option>').join("");
  const updateType = () => {
    create.querySelector("[data-db-type-help]").textContent = DATABASE_TYPES[create.querySelector("[name=type]").value].purpose;
  };
  root.addEventListener("change", (event) => {
    if (event.target.matches("[data-db-select]")) {
      checked.clear(); selected = event.target.value; filter = "confirmed"; rowKey = ""; limit = 40; sourceId = ""; start = 1; feedback = ""; paint();
    } else if (event.target.matches("[data-db-check]")) {
      if (event.target.checked) checked.add(event.target.value);
      else checked.delete(event.target.value);
    } else if (event.target.matches("[data-db-import] select")) {
      sourceId = event.target.value; start = 1;
      event.target.form.elements.start.value = start;
    } else if (event.target.matches("[data-db-new] [name=type]")) updateType();
  });

  async function action(fn, message) {
    if (busy) return;
    busy = true; feedback = message; paint();
    const oldScroll = root.closest(".pane")?.scrollTop;
    try { await fn(); }
    catch (error) { feedback = humanError(error).message; options.notify(feedback, "error"); }
    finally {
      busy = false;
      if (root.isConnected) {
        paint();
        if (oldScroll !== undefined) root.closest(".pane").scrollTop = oldScroll;
      }
    }
  }

  root.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-db-create")) { updateType(); create.showModal(); }
    if (button.hasAttribute("data-db-cancel")) create.close();
    if (button.dataset.dbFilter) { checked.clear(); filter = button.dataset.dbFilter; rowKey = ""; limit = 40; paint(); }
    if (button.hasAttribute("data-db-more")) { limit += 40; paint(); }
    if (button.dataset.dbRow) {
      rowKey = rowKey === button.dataset.dbRow ? "" : button.dataset.dbRow; paint();
      data.querySelector("[data-db-row-detail]")?.focus();
    }
    if (button.hasAttribute("data-db-close-source")) { rowKey = ""; paint(); }
    if (button.dataset.dbRaw) {
      const source = getState().tables.find((table) => table.id === button.dataset.dbRaw);
      if (!source || source.revision !== Number(button.dataset.version)) {
        feedback = "原表已改版，可在来源核对中查看入库时保存的原值。"; paint();
      } else openTable(source.id, Number(button.dataset.rawRow));
    }
    if (button.dataset.dbReview) {
      const ids = [...checked];
      if (!ids.length) { feedback = "请先勾选需要处理的行。"; data.querySelector("[role=status]").textContent = feedback; return; }
      const decision = button.dataset.dbReview;
      void action(async () => {
        await api.reviewDatabaseRows(selected, { ids, decision });
        await syncState();
        checked.clear(); rowKey = "";
        filter = decision;
        feedback = decision === "confirmed" ? "已确认 " + ids.length + " 行入库。" : "已排除 " + ids.length + " 行。";
        options.notify(feedback);
      }, "正在保存审核结果…");
    }
  });

  root.addEventListener("submit", (event) => {
    const form = event.target;
    if (form.matches("[data-db-create-form]")) {
      event.preventDefault();
      if (busy) return;
      const input = new FormData(form);
      create.close();
      void action(async () => {
        const result = await api.createResearchDatabase({ topicId, name: input.get("name"), type: input.get("type") });
        await syncState(); selected = result.id; filter = "confirmed"; rowKey = ""; form.reset();
        feedback = "数据库已建立。选择原表后可以生成入库草稿。";
      }, "正在创建…");
    } else if (form.matches("[data-db-upload]")) {
      event.preventDefault();
      const file = form.querySelector("input")?.files[0];
      if (!file) { feedback = "请先选择文件。"; data.querySelector("[role=status]").textContent = feedback; return; }
      void action(async () => {
        const result = await api.importFile(file.name, await readBase64(file), topicId, { kind: "measurement" });
        await syncState();
        sourceId = getState().tables.find((table) => table.assetId === result.assetId)?.id ?? "";
        start = 1;
        feedback = sourceId ? "原表已归档。请选定它生成入库草稿。" : "文件已归档，暂时没有可读的表格。";
        setTimeout(() => data.querySelector(".research-db-import")?.setAttribute("open", ""), 0);
      }, "正在归档原表…");
    } else if (form.matches("[data-db-import]")) {
      event.preventDefault();
      sourceId = form.elements.sourceId.value; start = Number(form.elements.start.value);
      void action(async () => {
        const result = await api.draftDatabaseRows(selected, { sourceId, start });
        await syncState();
        checked.clear(); filter = "pending"; rowKey = ""; limit = 40;
        if (result.nextStart) start = result.nextStart;
        feedback = result.existing ? "这批数据已生成过草稿，可在待审或已入库中查看。" :
          "生成了 " + result.rows + " 行草稿，请核对原表后确认。" + (result.nextStart ? " 下一批从第 " + result.nextStart + " 行开始。" : "");
        options.notify(feedback);
      }, "AI 正在阅读原表并匹配字段…");
    }
  });
  const legacy = root.querySelector("[data-research-db-legacy]");
  if (legacy) {
    legacy.querySelector("div").innerHTML = legacyHtml;
    legacy.addEventListener("toggle", () => { if (legacy.open) void openLegacy(legacy.querySelector("[data-db-browser]")); });
  }
  paint();
}

export function researchDatabaseShellHtml(readonly) {
  return '<section class="research-db"><div data-research-db-content><p role="status">正在载入数据库…</p></div>' +
    (readonly ? "" : '<dialog class="show-card research-db-dialog" data-db-new><h2>新建数据库</h2>' +
      '<form data-db-create-form><label>数据库名称<input name="name" required maxlength="120"></label>' +
      '<label>数据用途<select name="type"></select></label><p class="hint" data-db-type-help></p>' +
      '<div class="show-actions"><button type="submit" class="primary">创建</button><button type="button" data-db-cancel>取消</button></div></form></dialog>') +
    '<details class="research-db-legacy" data-research-db-legacy><summary>原表与已有数据集</summary><div></div>' +
    (readonly ? '' : '<section data-db-browser></section>') + '</details></section>';
}

