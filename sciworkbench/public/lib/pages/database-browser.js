import { esc } from "../views.js";
import { COLUMN_NAMES_ZH } from "../research-database.js";
import { fmtEnum, fmtKind, fmtReasonCode, fmtVersion } from "../format.js";

const text = (value) => String(value ?? "").trim();
const VALUE_KINDS = ["scalar", "bound", "range", "category", "summary", "missing"];
const REVIEWS = ["pending", "confirmed", "needs_info", "excluded", "withdrawn"];
const PAGE_SIZES = [10, 25, 50, 100];
let tabulatorReady;

function loadTabulator() {
  tabulatorReady ??= import("../../vendor/tabulator/tabulator_esm.mjs").then(({ Tabulator, SortModule, PageModule, InteractionModule, FrozenColumnsModule }) => {
    Tabulator.registerModule([SortModule, PageModule, InteractionModule, FrozenColumnsModule]);
    return Tabulator;
  });
  return tabulatorReady;
}

export function datasetCellDisplay(cell, unknowns = []) {
  const raw = text(cell?.raw);
  const missing = raw === "";
  const unknown = unknowns.find((entry) => /^(?:cell|row)/.test(entry.fieldPath)
    && (!entry.rowIndex || entry.rowIndex === cell.rowIndex)
    && (!entry.columnIndex || entry.columnIndex === cell.columnIndex));
  if (missing) return `缺失（${raw || (unknown ? fmtReasonCode(unknown.reasonCode) : "未记录")}）`;
  return raw;
}

export function databaseRows(response) {
  return response.rows.map((row) => {
    const cells = Object.fromEntries(row.cells.map((cell) => [`cell_${cell.columnIndex}`, datasetCellDisplay({ ...cell, rowIndex: row.rowIndex }, response.unknowns)]));
    return { __rowIndex: row.rowIndex, __row: row, ...cells };
  });
}

export function databaseColumns(response) {
  return [{ title: "行", field: "__rowIndex", width: 58, headerSort: false, frozen: true }, ...response.columns.map((column) => ({
    title: `${COLUMN_NAMES_ZH[column.originalName] || column.originalName || `第${column.index + 1}列`}${column.unit ? ` · ${column.unit}` : ""}`,
    field: `cell_${column.index}`,
    headerSort: true,
    widthGrow: 1,
    minWidth: 120,
  }))];
}

export function datasetTableRef(state, sourceRef) {
  const table = state.tables.find((item) => item.id === sourceRef.id);
  return table ? `第${table.revision}版 · ${table.origin === "reconstructed" ? "文献重构" : fmtEnum(table.origin ?? "user")}` : `固定版本 ${sourceRef.version}`;
}

export function datasetOriginHtml(state, dataset, response, sourceOptions = {}) {
  const table = state.tables.find((item) => item.id === dataset.payload.sourceRef.id);
  const execution = state.executions.find((item) => item.id === table?.executionId);
  const asset = state.assets.find((item) => item.id === table?.assetId);
  const derivedRun = !execution && table?.origin === "reconstructed"
    ? state.knowledge?.extractionRuns?.find((run) => run.paperRef?.id && state.attachments.some((attachment) => attachment.assetId === asset?.id && attachment.paperId === run.paperRef.id))
    : null;
  const ref = response.sourceRef;
  const links = [];
  if (asset?.originalId && sourceOptions.originalUrl) links.push(`<a href="${esc(sourceOptions.originalUrl(asset.originalId))}" target="_blank" rel="noopener">原文件</a>`);
  else if (asset && sourceOptions.originalUrl) links.push(`<a href="${esc(sourceOptions.originalUrl(asset.id))}" target="_blank" rel="noopener">文本原件</a>`);
  if (asset && sourceOptions.openPaper) {
    const paper = state.attachments.find((attachment) => attachment.assetId === asset.id)?.paperId;
    const entry = paper ? state.papers.find((item) => item.id === paper) : null;
    if (entry) links.push(`<button type="button" data-db-source="paper" data-source-id="${esc(entry.id)}">文献 ${esc(entry.title)}</button>`);
  }
  if (table?.kernelRun) links.push('<button type="button" data-db-source="analysisTask" data-source-id="' + esc(table.kernelRun.taskId) +
    '" data-run-id="' + esc(table.kernelRun.runId) + '">来源 Python 运行</button>');
  if (derivedRun) links.push(`<button type="button" data-db-source="run" data-source-id="${esc(derivedRun.runId)}">派生运行</button>`);
  if (execution) links.push(sourceOptions.openExecution
    ? `<button type="button" data-db-source="execution" data-source-id="${esc(execution.id)}">来源执行</button>`
    : `<a href="#/record/${encodeURIComponent(execution.id)}">来源执行</a>`);
  if (table?.origin === "reconstructed") links.push('<span class="badge warn">历史文献重构，非本地实测</span>');
  if (!execution && !derivedRun && !table?.kernelRun) links.push('<span class="db-gap">未登记执行或运行引用</span>');
  return `<dl class="db-origin"><div><dt>数据表</dt><dd>${esc(table?.name ?? ref.id)}</dd></div>
    <div><dt>固定来源</dt><dd>${esc(fmtKind(ref.kind))} ${esc(ref.id)} · ${esc(ref.version)}</dd></div>
    <div><dt>表版本</dt><dd>${esc(datasetTableRef(state, ref))}</dd></div>
    <div><dt>执行或运行</dt><dd>${execution ? esc(execution.id) : table?.kernelRun ? "Python 分析" : derivedRun ? esc(derivedRun.runId) : "未登记"}</dd></div>
    <div><dt>出处入口</dt><dd>${links.join(" ") || '<span class="db-gap">未登记原件入口</span>'}</dd></div></dl>`;
}

export function datasetPayloadSummary(dataset) {
  const { payload } = dataset;
  return `${payload.selection.rowIndices.length} 行 × ${payload.selection.columnIndices.length} 列 · ${fmtVersion(dataset.revision)} · ${fmtEnum(payload.review.status)}`;
}

export function rowDetailHtml(row, columns, state, sampleStateLabel) {
  const binding = row.binding ?? {};
  const sample = binding.sampleStateRef ? state.samples.find((item) => item.id === binding.sampleStateRef.id) : null;
  const context = binding.contextRef ? state.knowledge?.contexts?.find((item) => item.id === binding.contextRef.id) : null;
  const pinnedContext = context && (context.revision === binding.contextRef?.revision ? context.payload :
    context.history?.find((version) => version.revision === binding.contextRef?.revision)?.payload);
  const conditions = (pinnedContext?.conditions ?? []).map((condition) =>
    [condition.field?.raw ?? condition.name, condition.value?.raw ?? condition.rawText].filter(Boolean).join("＝")).filter(Boolean);
  const values = row.cells.map((cell) => {
    const column = columns.find((item) => item.index === cell.columnIndex);
    return `<div><dt>${esc(column?.originalName ?? cell.columnIndex)}</dt><dd>${esc(text(cell.raw) || "缺失（未记录）")}${cell.unit ? ` ${esc(cell.unit)}` : "（未记单位）"}</dd></div>`;
  }).join("");
  return `<dl class="db-row-detail"><div><dt>原表行</dt><dd>第 ${row.rowIndex + 1} 行</dd></div>
    <div><dt>分组</dt><dd>${esc(binding.group || "未绑定")}</dd></div><div><dt>时间</dt><dd>${esc(binding.time || "未绑定")}</dd></div>
    <div><dt>重复</dt><dd>${binding.replicate ? esc(`${binding.replicate.label} · ${fmtEnum(binding.replicate.type)}`) : "未绑定"}</dd></div>
    <div><dt>条件</dt><dd>${conditions.length ? esc(conditions.join("；")) : context ? `已绑定 ${esc(fmtVersion(binding.contextRef.revision))}，未载明条件` : "未绑定"}</dd></div>
    <div><dt>样品状态</dt><dd>${sample ? `${esc(sample.shortName)} · ${esc(sampleStateLabel?.(sample, binding.sampleStateRef) ?? binding.sampleStateRef.version)}` : "未绑定"}</dd></div></dl><h4>本行原值</h4><dl class="db-row-values">${values}</dl>`;
}

function metricKey(column) {
  return column.standardId || column.originalName.trim().toLocaleLowerCase();
}

function comparisonEntry(state, dataset, response, row, column) {
  const context = state.knowledge?.contexts.find((item) => item.id === row.binding?.contextRef?.id);
  const boundContext = context?.revision === row.binding?.contextRef?.revision ? context?.payload :
    context?.history.find((version) => version.revision === row.binding?.contextRef?.revision)?.payload;
  const flags = [row.binding?.group, row.binding?.time, row.binding?.replicate?.label,
    ...(boundContext?.conditions ?? []).map((condition) => [condition.name, condition.value?.raw || condition.rawText].filter(Boolean).join(" "))].filter(Boolean);
  return { datasetId: dataset.id, revision: dataset.revision, row: row.rowIndex, column: column.index,
    sourceRef: response.sourceRef, source: state.tables.find((item) => item.id === response.sourceRef.id)?.name || "原表",
    metric: column.originalName, value: text(row.cells.find((cell) => cell.columnIndex === column.index)?.raw) || "缺失",
    unit: column.unit, conditions: flags.join(" · ") || "条件未绑定", boundConditions: flags.length > 0,
    status: fmtEnum(column.review.status) };
}

function comparisonOperand(entry) {
  return { type: "cell", datasetRef: { kind: "dataset", id: entry.datasetId, revision: entry.revision },
    rowIndex: entry.row, columnIndex: entry.column };
}

function shellHtml(topics, datasets, topicId) {
  const topicOptions = topics.map((topic) => `<option value="${esc(topic.id)}" ${topic.id === topicId ? "selected" : ""}>${esc(topic.name)}</option>`).join("");
  const tableOptions = stateTables(datasets).map((item) => `<option value="${esc(item.id)}" ${item.id === datasets[0]?.id ? "selected" : ""}>${esc(item.label)}</option>`).join("");
  return `<section class="database-browser" data-mount="database-browser">
    <div class="db-topline"><label>课题<select data-db-topic>${topicOptions || '<option value="">请先创建课题</option>'}</select></label>
      <label>数据集<select data-db-dataset>${tableOptions || '<option value="">暂无数据集</option>'}</select></label>
      <button type="button" class="primary" data-db-create>登记数据集</button></div>
    <p class="db-feedback" data-db-feedback role="status"></p>
    <div class="db-workspace"><div class="db-main"><div class="db-filters">
      <label>搜索行<input type="search" data-db-search placeholder="行内文本或分组" /></label>
      <label>核对状态<select data-db-review><option value="">全部状态</option>${REVIEWS.map((status) => `<option value="${status}">${fmtEnum(status)}</option>`).join("")}</select></label>
      <label>来源性质<select data-db-origin><option value="">全部来源</option><option value="execution">有执行引用</option><option value="missing">未登记执行或运行</option><option value="reconstructed">文献重构</option></select></label>
      <label>子问题<select data-db-subquestion><option value="">全部子问题</option></select></label>
      <label>每页<select data-db-page>${PAGE_SIZES.map((size) => `<option value="${size}" ${size === 25 ? "selected" : ""}>${size} 行</option>`).join("")}</select></label>
    </div>
    <div class="db-table" data-db-table aria-label="数据集表格"></div><div class="db-pagination"><button type="button" data-db-prev>上一页</button><span data-db-page-label></span><button type="button" data-db-next>下一页</button></div>
    <details class="db-meta" open><summary>数据集来源与固定版本</summary><div data-db-origin-detail></div></details>
    <section class="db-comparison" aria-label="数据比较"><div data-db-comparison-selection></div>
      <form data-db-comparison-form hidden><label>比较问题<input data-db-comparison-question required /></label>
        <label>操作<select data-db-comparison-operation><option value="display">并列</option><option value="difference">差值（第二项 − 第一项）</option><option value="ratio">比值（第二项 ÷ 第一项）</option></select></label>
        <button type="submit" class="primary">比较这两项</button></form>
      <details><summary>比较记录 <span data-db-comparison-count></span></summary><div data-db-comparison-history></div></details>
      <dialog class="db-dialog" data-db-pinned-row><header><h3>固定版本原表行</h3><button type="button" data-db-close-pinned-row>关闭</button></header><div data-db-pinned-detail></div></dialog>
    </section>
    <details class="db-accumulation"><summary>已登记数据集与条件积累</summary>
      <div class="db-accumulation-filters"><label>研究子问题<select data-db-accumulation-question></select></label>
      <label>指标<select data-db-accumulation-metric></select></label></div><ul data-db-accumulation-list></ul></details></div>
    <aside class="db-inspector" aria-label="选中内容"><h2>选中内容</h2><div data-db-inspector><p class="db-empty">点单元格查看原值、列绑定与出处。</p></div>
      <details class="db-review"><summary>列核对</summary><form data-db-review-form><label>核对列<select multiple data-db-review-columns></select></label>
        <label>结论<select data-db-decision>${REVIEWS.filter((status) => status !== "pending").map((status) => `<option value="${status}">${fmtEnum(status)}</option>`).join("")}</select></label>
        <label>依据<textarea data-db-basis rows="3" required placeholder="对照原件说明核对结论"></textarea></label><button type="submit">保存列核对</button></form></details></aside></div>
    <dialog class="db-dialog" data-db-create-dialog><form method="dialog" data-db-create-form><h2>登记数据集</h2>
      <div class="db-create-grid"><label>来源数据表<select data-db-table-source required></select></label><label>关联子问题<select data-db-subquestions multiple></select></label>
        <fieldset><legend>选择行（最多 500 行）</legend><div class="db-choice-list" data-db-rows></div></fieldset>
        <fieldset><legend>选择列与含义</legend><div class="db-column-editor" data-db-column-editor></div></fieldset></div>
      <p class="db-selection-summary" data-db-selection-summary></p><div class="db-dialog-actions"><button type="button" data-db-create-close>取消</button><button type="submit" class="primary">确认登记</button></div></form></dialog>
  </section>`;
}

function stateTables(datasets) {
  return datasets.map((dataset) => ({ id: dataset.id, label: dataset.__label ?? `${dataset.payload.sourceRef.id} · ${datasetPayloadSummary(dataset)}` }));
}

export async function mountDatabaseBrowser(root, ctx) {
  const Tabulator = await loadTabulator();
  let state = ctx.state;
  let topicId = ctx.topicId || state.topics[0]?.id || "";
  let currentId = "";
  let currentDataset = null;
  let response = null;
  let page = 0;
  let pageSize = 25;
  let table = null;
  let selectedCell = null;
  let renderVersion = 0;
  let accumulationQuestion = "";
  let accumulationMetric = "";
  const compared = [];
  const compareKey = (entry) => [entry.datasetId, entry.revision, entry.row, entry.column].join(":");
  const feedback = (message, error = false) => {
    const node = root.querySelector("[data-db-feedback]");
    node.textContent = message; node.classList.toggle("is-error", error);
    ctx.onStatus?.(message);
  };
  const visibleDatasets = () => (state.knowledge?.datasets ?? []).filter((dataset) => !topicId || dataset.payload.topicId === topicId).map((dataset) => {
    const source = state.tables.find((item) => item.id === dataset.payload.sourceRef.id);
    return { ...dataset, __label: `${source?.name ?? dataset.payload.sourceRef.id} · ${datasetPayloadSummary(dataset)}` };
  });
  const topicName = (id) => state.topics.find((topic) => topic.id === id)?.name;
  const sampleStateLabel = (sample, ref) => {
    const entry = sample.states.find((item) => `r:${item.revision}` === ref.version || String(item.revision) === ref.version);
    return `${fmtVersion(entry?.revision ?? 1)}${entry?.location ? ` · ${entry.location}` : ""}`;
  };
  const renderAccumulation = () => {
    const questions = state.subquestions.filter((q) => q.topicId === topicId);
    const eligible = visibleDatasets().filter((d) => !accumulationQuestion || d.payload.subquestionIds?.includes(accumulationQuestion));
    const metrics = new Map(eligible.flatMap((d) => d.payload.columns.map((c) => [metricKey(c), c.originalName])));
    if (!metrics.has(accumulationMetric)) accumulationMetric = "";
    const option = (value, label, selected) => `<option value="${esc(value)}"${value === selected ? " selected" : ""}>${esc(label)}</option>`;
    root.querySelector("[data-db-accumulation-question]").innerHTML = option("", "全部子问题", accumulationQuestion) +
      questions.map((q) => option(q.id, q.question, accumulationQuestion)).join("");
    root.querySelector("[data-db-accumulation-metric]").innerHTML = option("", "全部指标", accumulationMetric) +
      [...metrics].map(([key, name]) => option(key, name, accumulationMetric)).join("");
    root.querySelector("[data-db-accumulation-list]").innerHTML = eligible.filter((d) =>
      !accumulationMetric || d.payload.columns.some((c) => metricKey(c) === accumulationMetric)).map((d) => {
      const source = state.tables.find((t) => t.id === d.payload.sourceRef.id);
      const nature = source?.kernelRun ? "分析派生" : source?.origin === "reconstructed" ? "文献重构" : source?.executionId ? "实验记录" : "归档数据";
      const columns = d.payload.columns.filter((c) => !accumulationMetric || metricKey(c) === accumulationMetric);
      return `<li><button type="button" data-db-accumulation-open="${esc(d.id)}">${esc(source?.name || d.payload.sourceRef.id)}</button>
        <span>${esc(nature)} · ${esc(datasetPayloadSummary(d))}</span>
        <small>${columns.slice(0, 5).map((c) => esc(c.originalName + (c.unit ? " · " + c.unit : "") + " · " + fmtEnum(c.review.status))).join("　")}</small></li>`;
    }).join("") || '<li class="db-empty">暂无符合条件的已登记数据集。</li>';
  };
  const renderComparison = () => {
    const comparisonHistory = (state.knowledge?.comparisons ?? []).filter((item) => item.payload.topicId === topicId);
    const form = root.querySelector("[data-db-comparison-form]");
    const selection = root.querySelector("[data-db-comparison-selection]");
    root.querySelector("[data-db-comparison-count]").textContent = compared.length ? "· " + compared.length + "/2 项已选" : "";
    form.hidden = compared.length !== 2;
    const arithmetic = compared.length === 2 && compared.every((entry) => entry.boundConditions) &&
      compared[0].conditions === compared[1].conditions;
    const operation = form.querySelector("[data-db-comparison-operation]");
    for (const option of operation.options) option.disabled = option.value !== "display" && !arithmetic;
    if (!arithmetic) operation.value = "display";
    const same = (key) => compared.length === 2 && compared[0][key] === compared[1][key];
    selection.innerHTML = compared.length ? `<table class="grid db-compare-table"><thead><tr><th>指标</th><th>值与单位</th><th>条件</th><th>状态</th><th>来源</th><th></th></tr></thead>
      <tbody>${compared.map((entry, index) => `<tr><td>${esc(entry.metric)}</td>
        <td class="${compared.length === 2 && !same("value") ? "compare-difference" : ""}">${esc(entry.value)} · ${esc(entry.unit || "单位未载明")}</td>
        <td class="${compared.length === 2 && !same("conditions") ? "compare-difference" : ""}">${esc(entry.conditions)}</td>
        <td>${esc(entry.status)}</td><td><button type="button" data-db-comparison-source="${index}">${esc(entry.source)} · 第 ${entry.row + 1} 行</button></td>
        <td><button type="button" data-db-comparison-remove="${index}">移除</button></td></tr>`).join("")}</tbody></table>` :
      '<p class="db-empty">从数据表点选两个单元格，可跨数据集并列。</p>';
    root.querySelector("[data-db-comparison-history]").innerHTML = comparisonHistory.slice().reverse().map(({ id, payload }) =>
      `<details><summary>${esc(payload.question)} · ${esc({ computable: "已计算", blocked: "待核对", display_only: "并列" }[payload.decision])}</summary>
      ${payload.computedValue ? '<p>' + esc(payload.formatting || payload.computedValue.value) + '</p>' : ""}
      ${payload.reasonCodes.filter((reason) => reason !== "operation_display").map((reason) => '<small>' + esc(fmtReasonCode(reason)) + '</small>').join(" ")}
      <ul>${payload.normalizedInputs.map((input) => {
        const operand = input.operand;
        if (operand.type !== "cell") return `<li>${esc(input.rawValue?.raw || "未载明")} · 知识条目</li>`;
        const dataset = state.knowledge.datasets.find((d) => d.id === operand.datasetRef.id);
        const revision = dataset?.revision === operand.datasetRef.revision ? dataset?.payload :
          dataset?.history.find((r) => r.revision === operand.datasetRef.revision)?.payload;
        const source = revision?.sourceRef;
        const table = state.tables.find((t) => t.id === source?.id);
        const label = table?.name || "原表";
        const cell = source?.version === "r:" + table?.revision ? table?.rows[operand.rowIndex]?.[operand.columnIndex] : undefined;
        const raw = input.rawValue?.raw || text(cell) || "查看来源值";
        return `<li>${esc(raw)}${source ? ` · <button type="button" data-db-comparison-table="${esc(source.id)}" data-source-version="${esc(source.version)}" data-source-row="${operand.rowIndex}" data-source-dataset="${esc(operand.datasetRef.id)}" data-source-dataset-revision="${operand.datasetRef.revision}">${esc(label)} · 第 ${operand.rowIndex + 1} 行</button>` : ""}</li>`;
      }).join("")}</ul>
      ${payload.inputRefs.length === 2 && payload.inputRefs.every((ref) => ref.type === "cell") ?
        '<button type="button" data-db-reuse-comparison="' + esc(id) + '">复用这组来源</button>' : ""}</details>`).join("");
  };
  const renderDatasetOptions = () => {
    const datasets = visibleDatasets();
    if (!datasets.some((item) => item.id === currentId)) currentId = datasets[0]?.id ?? "";
    root.querySelector("[data-db-dataset]").innerHTML = datasets.map((item) => `<option value="${esc(item.id)}" ${item.id === currentId ? "selected" : ""}>${esc(item.__label)}</option>`).join("") || '<option value="">暂无数据集</option>';
    return datasets;
  };
  const renderTopicOptions = () => {
    root.querySelector("[data-db-topic]").innerHTML = state.topics.map((topic) => `<option value="${esc(topic.id)}" ${topic.id === topicId ? "selected" : ""}>${esc(topic.name)}</option>`).join("") || '<option value="">请先创建课题</option>';
  };
  const updatePagination = (total) => {
    const pages = Math.max(1, Math.ceil(total / pageSize));
    page = Math.min(page, pages - 1);
    root.querySelector("[data-db-page-label]").textContent = `第 ${page + 1}/${pages} 页 · 共 ${total} 行`;
    root.querySelector("[data-db-prev]").disabled = page === 0;
    root.querySelector("[data-db-next]").disabled = page >= pages - 1;
    return page;
  };
  const applyFilters = () => {
    if (!table) return;
    const query = text(root.querySelector("[data-db-search]").value).toLocaleLowerCase();
    const review = root.querySelector("[data-db-review]").value;
    const origin = root.querySelector("[data-db-origin]").value;
    const sourceTable = state.tables.find((item) => item.id === response.sourceRef.id);
    const asset = state.assets.find((item) => item.id === sourceTable?.assetId);
    const paperId = state.attachments.find((attachment) => attachment.assetId === asset?.id)?.paperId;
    const run = sourceTable?.origin === "reconstructed" ? state.knowledge?.extractionRuns?.find((item) => item.paperRef?.id === paperId) : null;
    const hasRun = Boolean(run || sourceTable?.kernelRun);
    const subquestionId = root.querySelector("[data-db-subquestion]").value;
    if (subquestionId && !currentDataset.payload.subquestionIds?.includes(subquestionId)) {
      table.setData([]); page = updatePagination(0); return;
    }
    const rows = databaseRows(response);
    const filtered = rows.filter((row) => {
      const values = Object.entries(row).filter(([key]) => key.startsWith("cell_")).map(([, value]) => value);
      const columnStatuses = response.columns.map((column) => column.review.status);
      if (query && ![...values, row.__row.binding?.group, row.__row.binding?.time].some((value) => text(value).toLocaleLowerCase().includes(query))) return false;
      if (review && !columnStatuses.includes(review)) return false;
      if (origin === "execution" && !sourceTable?.executionId) return false;
      if (origin === "missing" && (sourceTable?.executionId || hasRun)) return false;
      if (origin === "reconstructed" && sourceTable?.origin !== "reconstructed") return false;
      return true;
    });
    table.setData(filtered, page);
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    page = Math.min(page, pages - 1);
    if (page > 0 && page * pageSize >= filtered.length) table.setPage(1);
    updatePagination(filtered.length);
    root.querySelector("[data-db-review-columns]").innerHTML = response.columns.map((column) => `<option value="${column.index}">${esc(column.originalName)} · ${fmtEnum(column.review.status)}</option>`).join("");
  };
  const showSelection = () => {
    const host = root.querySelector("[data-db-inspector]");
    if (!selectedCell || !currentDataset) { host.innerHTML = '<p class="db-empty">点单元格查看原值、列绑定与出处。</p>'; return; }
    const column = response.columns.find((item) => item.index === selectedCell.columnIndex);
    const row = response.rows.find((item) => item.rowIndex === selectedCell.rowIndex);
    const unknown = response.unknowns.find((item) => item.fieldPath.startsWith(`cell:${selectedCell.rowIndex}:${selectedCell.columnIndex}`));
    host.innerHTML = `<dl><div><dt>单元格</dt><dd>第 ${selectedCell.rowIndex + 1} 行 · ${esc(column?.originalName ?? selectedCell.columnIndex)}</dd></div>
      <div><dt>原值</dt><dd>${esc(text(row?.cells.find((cell) => cell.columnIndex === selectedCell.columnIndex)?.raw) || "缺失（未记录）")}</dd></div>
      <div><dt>类型</dt><dd>${fmtEnum(column?.type)}</dd></div><div><dt>单位</dt><dd>${esc(column?.unit || "未记单位")}</dd></div>
      <div><dt>列核对</dt><dd>${fmtEnum(column?.review.status)}${column?.review.basis ? `：${esc(column.review.basis)}` : ""}</dd></div>
      ${unknown ? `<div><dt>未知项</dt><dd>${fmtReasonCode(unknown.reasonCode)}${unknown.detail ? `：${esc(unknown.detail)}` : ""}</dd></div>` : ""}</dl>
      <button type="button" data-db-comparison-add>加入并列</button> <button type="button" data-db-open-row>查看整行来源</button>${currentDataset.payload.sourceRef.kind === "table" ? '<button type="button" data-db-open-table>打开原始表</button>' : ""}
      <div data-db-row-detail hidden></div>`;
  };
  const loadDataset = async () => {
    const version = ++renderVersion;
    const dataset = renderDatasetOptions().find((item) => item.id === currentId);
    renderAccumulation();
    renderComparison();
    if (!dataset) { feedback("当前课题暂无数据集。可登记现有数据表。"); table?.setData([]); return; }
    currentDataset = dataset; selectedCell = null; showSelection(); feedback(`正在读取${dataset.__label}…`);
    root.querySelector("[data-db-subquestion]").innerHTML = '<option value="">全部子问题</option>' + state.subquestions.filter((item) => item.topicId === topicId && dataset.payload.subquestionIds?.includes(item.id)).map((item) => `<option value="${esc(item.id)}">${esc(item.question)}</option>`).join("");
    try {
      const first = await ctx.api.knowledgeDatasetRows(dataset.id, dataset.revision, { pageSize: 500 });
      if (version !== renderVersion) return;
      const rows = [...first.rows];
      let next = first;
      while (next.hasMore && next.nextCursor !== null) {
        next = await ctx.api.knowledgeDatasetRows(dataset.id, dataset.revision, { pageSize: 500, cursor: next.nextCursor });
        if (version !== renderVersion) return;
        rows.push(...next.rows);
      }
      response = { ...first, rows, hasMore: false, nextCursor: null }; page = 0;
      root.querySelector("[data-db-origin-detail]").innerHTML = datasetOriginHtml(state, dataset, response, {
        originalUrl: ctx.api.originalUrl?.bind(ctx.api), openPaper: true,
        openExecution: (kind, id) => ctx.onOpenSource?.({ kind, id, href: `#/record/${id}` }),
      });
      if (table) table.destroy();
      table = new Tabulator(root.querySelector("[data-db-table]"), {
        data: databaseRows(response), columns: databaseColumns(response), layout: "fitDataStretch",
        pagination: true, paginationMode: "local", paginationSize: pageSize,
        selectableRows: false, index: "__rowIndex", placeholder: "没有匹配行",
        rowFormatter: (row) => {
          const element = row.getElement();
          const original = row.getData().__row;
          element.title = `原表第 ${original.rowIndex + 1} 行 · ${text(original.binding?.group) || "未绑定分组"}`;
        },
      });
      table.on("tableBuilt", () => applyFilters());
      table.on("pageLoaded", () => { page = table.getPage() - 1; updatePagination(response.rows.length); });
      feedback(`已读取固定版本：${datasetPayloadSummary(dataset)}。`);
    } catch (error) { if (version === renderVersion) feedback(error.message || "数据集读取失败。", true); }
  };
  const refreshState = async () => { state = await ctx.api.getState(); renderTopicOptions(); await loadDataset(); };
  const openComparisonSource = async ({ datasetId, revision, row, sourceRef }) => {
    const table = state.tables.find((item) => item.id === sourceRef.id);
    if (table && sourceRef.version === "r:" + table.revision) {
      ctx.onOpenTable?.({ id: sourceRef.id, rowIndex: row, version: sourceRef.version });
      return;
    }
    const view = await ctx.api.knowledgeDatasetRows(datasetId, revision, { rowIndices: [row] });
    const dialog = root.querySelector("[data-db-pinned-row]");
    dialog.querySelector("[data-db-pinned-detail]").innerHTML =
      '<p>' + esc((table?.name || "原始表") + " · " + datasetTableRef(state, sourceRef)) + '</p>' +
      rowDetailHtml(view.rows[0], view.columns, state, sampleStateLabel);
    if (dialog.isConnected && !dialog.open) dialog.showModal();
  };
  const openTable = () => ctx.onOpenTable?.({ kind: "table", id: response.sourceRef.id, rowIndex: selectedCell?.rowIndex, version: response.sourceRef.version });

  const openCreate = (preferredId) => {
    const tables = state.tables.filter((item) => !topicId || !item.topicId || item.topicId === topicId || state.executions.some((execution) => execution.id === item.executionId && execution.topicId === topicId));
    const dialog = root.querySelector("[data-db-create-dialog]");
    if (!topicId || !tables.length) { feedback("请先选择课题，并导入一张数据表。", true); return; }
    root.querySelector("[data-db-table-source]").innerHTML = tables.map((item) => `<option value="${esc(item.id)}">${esc(item.name)} · 第${item.revision}版 · ${item.rows.length} 行</option>`).join("");
    root.querySelector("[data-db-subquestions]").innerHTML = state.subquestions.filter((item) => item.topicId === topicId).map((item) => `<option value="${esc(item.id)}">${esc(item.question)}</option>`).join("");
    const source = tables.find((item) => item.id === preferredId) ?? tables[0];
    root.querySelector("[data-db-table-source]").value = source.id;
    renderCreateSelection(source);
    dialog.showModal();
  };
  const renderCreateSelection = (table) => {
    if (!table) return;
    root.querySelector("[data-db-rows]").innerHTML = `<div class="db-choice-tools"><button type="button" data-db-rows-all>全选（最多 500 行）</button><button type="button" data-db-rows-clear">清空</button></div>` +
      table.rows.map((_, index) => `<label><input type="checkbox" data-db-row-index value="${index}" ${index < 500 ? "checked" : ""} /> 第 ${index + 1} 行</label>`).join("");
    root.querySelector("[data-db-column-editor]").innerHTML = table.columns.map((name, index) => `<div class="db-column-choice"><label><input type="checkbox" data-db-col-index value="${index}" checked /> ${esc(name)}</label>
      <input data-db-col-name value="${esc(name)}" aria-label="第${index + 1}列含义" /><select data-db-col-type>${VALUE_KINDS.map((kind) => `<option value="${kind}" ${kind === (table.columnMeta[index]?.unit ? "scalar" : "category") ? "selected" : ""}>${fmtEnum(kind)}</option>`).join("")}</select>
      <input data-db-col-unit value="${esc(table.columnMeta[index]?.unit ?? "")}" placeholder="单位" aria-label="第${index + 1}列单位" /></div>`).join("");
    updateCreateSummary();
  };
  const updateCreateSummary = () => {
    const rows = [...root.querySelectorAll("[data-db-row-index]:checked")].map((input) => Number(input.value));
    const columns = [...root.querySelectorAll("[data-db-col-index]:checked")].map((input) => Number(input.value));
    root.querySelector("[data-db-selection-summary]").textContent = `已选 ${rows.length} 行 × ${columns.length} 列${rows.length > 500 ? "；超过 500 行，请减少选择" : ""}`;
  };

  root.innerHTML = shellHtml(state.topics, visibleDatasets(), topicId);
  root.querySelector("[data-db-table]").addEventListener("click", (event) => {
    if (!table) return;
    const header = event.target.closest(".tabulator-col-content")?.closest(".tabulator-col");
    const field = header?.getAttribute("tabulator-field");
    if (field && field !== "__rowIndex") {
      const current = header.getAttribute("aria-sort");
      setTimeout(() => {
        if (header.getAttribute("aria-sort") === current) table.setSort(field, current === "asc" ? "desc" : "asc");
      }, 0);
      return;
    }
    const element = event.target.closest(".tabulator-cell");
    if (!element) return;
    const data = table.getRow(element.closest(".tabulator-row"))?.getData();
    if (!data) return;
    selectedCell = { rowIndex: data.__rowIndex, columnIndex: Number(String(element.getAttribute("tabulator-field")).replace("cell_", "")) };
    showSelection();
  });
  root.addEventListener("change", async (event) => {
    const target = event.target;
    if (target.matches("[data-db-topic]")) {
      topicId = target.value; currentId = ""; page = 0;
      accumulationQuestion = ""; accumulationMetric = ""; compared.length = 0;
      await loadDataset();
    } else if (target.matches("[data-db-accumulation-question], [data-db-accumulation-metric]")) {
      if (target.hasAttribute("data-db-accumulation-question")) accumulationQuestion = target.value;
      else accumulationMetric = target.value;
      renderAccumulation();
    }
    else if (target.matches("[data-db-dataset]")) { currentId = target.value; page = 0; await loadDataset(); }
    else if (target.matches("[data-db-page]")) { pageSize = Number(target.value); table?.setPageSize(pageSize); page = 0; applyFilters(); }
    else if (target.matches("[data-db-table-source]")) renderCreateSelection(state.tables.find((item) => item.id === target.value));
    else if (target.matches("[data-db-row-index], [data-db-col-index]")) updateCreateSummary();
    else if (target.matches("[data-db-review], [data-db-origin], [data-db-subquestion]")) { page = 0; applyFilters(); }
  });
  root.addEventListener("input", (event) => {
    if (event.target.matches("[data-db-search]")) { page = 0; applyFilters(); }
    if (event.target.matches("[data-db-col-name], [data-db-col-unit]")) updateCreateSummary();
  });
  root.addEventListener("click", async (event) => {
    const button = event.target.closest("button"); if (!button) return;
    if (button.hasAttribute("data-db-accumulation-open")) {
      currentId = button.dataset.dbAccumulationOpen; await loadDataset();
    } else if (button.hasAttribute("data-db-comparison-add") && currentDataset && selectedCell) {
      const { rowIndex, columnIndex } = selectedCell;
      const column = response.columns.find((item) => item.index === columnIndex);
      const row = response.rows.find((item) => item.rowIndex === rowIndex);
      if (!column || !row) return;
      const entry = comparisonEntry(state, currentDataset, response, row, column);
      if (compared.some((item) => compareKey(item) === compareKey(entry))) { feedback("该单元格已加入并列。"); return; }
      if (compared.length === 2) { feedback("已选两项，请先移除一项。", true); return; }
      compared.push(entry); renderComparison();
    } else if (button.hasAttribute("data-db-comparison-remove")) {
      compared.splice(Number(button.dataset.dbComparisonRemove), 1); renderComparison();
    } else if (button.hasAttribute("data-db-comparison-source")) {
      const entry = compared[Number(button.dataset.dbComparisonSource)];
      await openComparisonSource(entry).catch((error) => feedback(error.message, true));
    } else if (button.hasAttribute("data-db-comparison-table")) {
      const data = button.dataset;
      await openComparisonSource({ datasetId: data.sourceDataset, revision: Number(data.sourceDatasetRevision), row: Number(data.sourceRow),
        sourceRef: { id: data.dbComparisonTable, version: data.sourceVersion } }).catch((error) => feedback(error.message, true));
    } else if (button.hasAttribute("data-db-close-pinned-row")) {
      root.querySelector("[data-db-pinned-row]").close();
    } else if (button.hasAttribute("data-db-reuse-comparison")) {
      const history = state.knowledge?.comparisons.find((item) => item.id === button.dataset.dbReuseComparison);
      if (!history || compared.length && !confirm("用这组来源替换当前选择？")) return;
      const activeTopic = topicId;
      button.disabled = true;
      try {
        const entries = await Promise.all(history.payload.inputRefs.map(async ({ datasetRef, rowIndex, columnIndex }) => {
          const view = await ctx.api.knowledgeDatasetRows(datasetRef.id, datasetRef.revision, { rowIndices: [rowIndex], columnIndices: [columnIndex] });
          return comparisonEntry(state, datasetRef, view, view.rows[0], view.columns[0]);
        }));
        if (topicId !== activeTopic || !root.isConnected) return;
        compared.splice(0, compared.length, ...entries);
        renderComparison();
      } catch (error) { feedback(error.message, true); }
      finally { button.disabled = false; }
    } else if (button.hasAttribute("data-db-create")) openCreate();
    else if (button.hasAttribute("data-db-create-close")) root.querySelector("[data-db-create-dialog]").close();
    else if (button.hasAttribute("data-db-rows-all")) {
      root.querySelectorAll("[data-db-row-index]").forEach((input, index) => { input.checked = index < 500; }); updateCreateSummary();
    } else if (button.hasAttribute("data-db-rows-clear")) {
      root.querySelectorAll("[data-db-row-index]").forEach((input) => { input.checked = false; }); updateCreateSummary();
    } else if (button.hasAttribute("data-db-prev")) { table?.previousPage(); updatePagination(table?.getDataCount("active") ?? response?.rows.length ?? 0); }
    else if (button.hasAttribute("data-db-next")) { table?.nextPage(); updatePagination(table?.getDataCount("active") ?? response?.rows.length ?? 0); }
    else if (button.hasAttribute("data-db-open-row")) {
      const row = response.rows.find((item) => item.rowIndex === selectedCell?.rowIndex);
      const detail = root.querySelector("[data-db-row-detail]");
      detail.innerHTML = rowDetailHtml(row, response.columns, state, sampleStateLabel); detail.hidden = !detail.hidden;
    } else if (button.hasAttribute("data-db-open-table")) openTable();
    else if (button.hasAttribute("data-db-source")) ctx.onOpenSource?.({ kind: button.dataset.dbSource, id: button.dataset.sourceId, runId: button.dataset.runId });
  });
  root.addEventListener("submit", async (event) => {
    if (event.target.matches("[data-db-comparison-form]")) {
      event.preventDefault();
      if (compared.length !== 2) return;
      const form = event.target;
      const submit = form.querySelector('[type="submit"]');
      if (submit.disabled) return;
      const question = form.querySelector("[data-db-comparison-question]").value.trim();
      if (!question) return;
      const operation = form.querySelector("[data-db-comparison-operation]").value;
      const inputRefs = compared.map(comparisonOperand);
      submit.disabled = true;
      try {
        const view = await ctx.api.knowledgeCurrentView(topicId);
        const saved = await ctx.api.saveKnowledgeComparison({ topicId, viewId: view.viewId, question, operation, inputRefs,
          ...(operation !== "display" && { baselineRef: inputRefs[0] }) });
        state = await ctx.api.getState();
        form.reset(); compared.length = 0; renderComparison();
        feedback(saved.decision === "blocked" ? "已保存并列与待核对原因。" : "比较已保存，原值与来源版本可回查。");
      } catch (error) { feedback(error.message, true); }
      finally { submit.disabled = false; }
      return;
    }
    if (event.target.matches("[data-db-review-form]")) {
      event.preventDefault();
      if (!currentDataset) return;
      const indices = [...root.querySelector("[data-db-review-columns]").selectedOptions].map((option) => Number(option.value));
      const basis = root.querySelector("[data-db-basis]").value.trim();
      if (!indices.length || !basis) { feedback("请选择核对列并填写依据。", true); return; }
      try {
        await ctx.api.reviewKnowledgeDataset(currentDataset.id, { baseRevision: currentDataset.revision, columnIndices: indices, decision: root.querySelector("[data-db-decision]").value, basis });
        root.querySelector("[data-db-basis]").value = ""; await refreshState(); feedback("列核对已保存为新版本。");
      } catch (error) { feedback(error.message, true); }
      return;
    }
    if (!event.target.matches("[data-db-create-form]")) return;
    event.preventDefault();
    const source = state.tables.find((item) => item.id === root.querySelector("[data-db-table-source]").value);
    const rowIndices = [...root.querySelectorAll("[data-db-row-index]:checked")].map((input) => Number(input.value));
    const columnIndices = [...root.querySelectorAll("[data-db-col-index]:checked")].map((input) => Number(input.value));
    if (!source || !rowIndices.length || !columnIndices.length || rowIndices.length > 500) { feedback("请选择来源、至少一行一列，且不超过 500 行。", true); return; }
    const columns = columnIndices.map((index) => {
      const choice = root.querySelector(`[data-db-col-index][value="${index}"]`).closest(".db-column-choice");
      return { index, originalName: choice.querySelector("[data-db-col-name]").value.trim() || source.columns[index], type: choice.querySelector("[data-db-col-type]").value, unit: choice.querySelector("[data-db-col-unit]").value.trim() || null };
    });
    try {
      const archived = state.knowledge?.sourceVersions?.find((entry) => entry.sourceRef.kind === "table" && entry.sourceRef.id === source.id && entry.sourceRef.version === `r:${source.revision}`);
      const sourceRef = archived?.sourceRef ?? { kind: "table", id: source.id, version: `r:${source.revision}`, contentHash: await hashTable(source) };
      const result = await ctx.api.createKnowledgeDataset({ topicId, sourceRef,
        selection: { rowIndices, columnIndices }, columns,
        rowBindings: rowIndices.map((rowIndex) => ({ rowIndex })),
        subquestionIds: [...root.querySelector("[data-db-subquestions]").selectedOptions].map((option) => option.value), unknowns: [],
      });
      currentId = result.datasetId; root.querySelector("[data-db-create-dialog]").close();
      state = await ctx.api.getState(); renderTopicOptions(); await loadDataset(); feedback("数据集已登记，列含义待核对。");
    } catch (error) { feedback(error.message, true); }
  });
  await loadDataset();
  if (ctx.preferredTable && root.isConnected) openCreate(ctx.preferredTable);
  return { refresh: refreshState, destroy: () => { renderVersion += 1; table?.destroy(); } };
}

async function hashTable(table) {
  const stable = (value) => {
    if (value === null || value === undefined) return "null";
    if (typeof value !== "object") return JSON.stringify(value) ?? "null";
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  };
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stable(table)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
