import { workbenchDialog } from "./dialog.js";
import { esc } from "../views.js";
import { filePicker, originalLink, readBase64 } from "../files.js";
import { instrumentCells, recordKey, recordValue } from "../record-source.js";
import { fmtTime, fmtVersion } from "../format.js";

const formModel = (state, executionId) => state.display?.showcase?.record?.executionId === executionId ? state.display.showcase.record : null;
const draftOf = (ui, id) => (ui.recordDrafts ??= {})[id] ??= { values: {}, mapping: {} };
const normalized = (v) => String(v ?? "").trim().toLocaleLowerCase().replace(/[\s:_：-]/g, "");
const title = "按方案记录";
const STATUS_LABEL = { unmeasured: "未测", not_applicable: "不适用" };

function generationActions(waiting) {
  const disabled = waiting ? " disabled" : "";
  return '<div class="show-actions record-generation"><button type="button" class="primary" data-record-generate="ai"' +
    disabled + '>拟定记录表</button><button type="button" data-record-generate="plan"' + disabled + '>沿用方案记录项</button></div>';
}

function regenerateForm(d, open = false) {
  return '<details class="record-regenerate"' + (open || d.conditions || d.waiting ? " open" : "") + '><summary>重新拟表</summary>' +
    '<form data-record-regenerate><label>这次希望怎么调整？<textarea name="conditions" rows="2" maxlength="1000" ' +
    'placeholder="例如：按处理组分开记录，并保留每次采样的实际时间">' + esc(d.conditions) + '</textarea></label>' +
    '<button type="submit" class="primary"' + (d.waiting ? " disabled" : "") + '>生成新草稿</button></form></details>';
}

function schemaEditor(e, state, drafts, waiting, uiDraft, candidate) {
  const snapshot = e.preparation?.snapshot ??
    state.protocols.find((p) => p.id === e.protocolId)?.revisions.find((r) => r.revision === e.protocolRevision);
  const steps = snapshot?.steps ?? [];
  return `<form data-record-schema autocomplete="off">
    <label>记录来源<select name="sourceMode"><option value="">手写与仪器文件可选</option>${[["notes","仅手写记录"],["instrument","仅仪器文件"],["both","手写与仪器文件"]].map(([value,label]) =>
      '<option value="' + value + '"' + ((uiDraft.sourceMode ?? candidate?.form.sourceMode ?? e.recordForm.sourceMode) === value ? " selected" : "") + '>' + label + '</option>').join("")}</select></label>
    ${candidate?.conditions ? '<p class="hint">本次补充条件 · ' + esc(candidate.conditions) + '</p>' : ""}
    ${(candidate?.form ?? e.recordForm).suggestions?.length ? '<aside class="record-suggestions"><strong>建议补记</strong><ul>' + (candidate?.form ?? e.recordForm).suggestions.map((item) => '<li>' + esc(item) + '</li>').join("") + '</ul></aside>' : ""}
    <div class="record-schema-fields">${drafts.map((field, index) => `<fieldset data-record-schema-field${waiting ? " disabled" : ""}>
      <label>字段 <input name="label" required value="${esc(field.label)}"></label>
      <label data-schema-unit${field.type === "number" || field.type === "interval" ? "" : ' style="display:none"'}>单位 <input name="unit" value="${esc(field.unit)}" placeholder="原方案未载明可留空"></label>
      <label>类型 <select name="type">${[["text", "文本"], ["number", "数值"], ["interval", "范围或状态"], ["choice", "选项"]].map(([value, label]) =>
        `<option value="${value}"${value === field.type ? " selected" : ""}>${label}</option>`).join("")}</select></label>
      <label>对应步骤 <select name="stepId" required>${steps.map((step) => `<option value="${esc(step.id)}"${step.id === field.stepId ? " selected" : ""}>${esc(step.op)}</option>`).join("")}</select></label>
      <label data-schema-options${field.type === "choice" ? "" : ' style="display:none"'}>选项 <input name="options" value="${esc(field.options.join("，"))}" placeholder="不同选项用逗号分隔"></label>
      <details class="mini"><summary>识别设置</summary><label>同义标签 <input name="aliases" value="${esc(field.aliases.join("，"))}"></label></details>
      <button type="button" data-record-schema-remove="${index}"${drafts.length === 1 ? " disabled" : ""}>移除字段</button>
    </fieldset>`).join("")}</div>
    ${e.recordForm.rows.length ? '<label>新版本的修改原因 <input name="reason" required value="' + esc(uiDraft.revisionReason) + '" placeholder="说明哪些指标或记录口径变了"></label>' : ""}
    <div class="show-actions"><button type="submit" class="primary"${waiting ? " disabled" : ""}>${e.recordForm.rows.length ? "保存新字段版本" : "确认字段"}</button>
    <button type="button" data-record-schema-preview>预览填写</button>
    <button type="button" data-record-schema-add${drafts.length >= 20 || waiting ? " disabled" : ""}>新增字段</button>
    <button type="button" data-record-schema-cancel>${e.recordForm.reviewPending || candidate ? "暂不确认" : "返回记录"}</button>
    ${candidate ? '<button type="button" class="quiet" data-record-proposal-discard>丢弃新草稿</button>' : ""}</div></form>
    ${uiDraft.schemaPreview ? '<section class="record-schema-preview"><h4>填写预览</h4><fieldset disabled class="record-form-grid">' +
      drafts.map((field) => fieldHtml({ ...field, id: "" }, "", false)).join("") + '</fieldset></section>' : ""}`;
}

function schemaValues(form) {
  return [...form.querySelectorAll("[data-record-schema-field]")].map((row) => {
    const read = (key) => row.querySelector(`[name="${key}"]`).value.trim();
    const items = (key) => read(key).split(/[,，]/).map((item) => item.trim()).filter(Boolean);
    return { label: read("label"), unit: read("unit"), type: read("type"), stepId: read("stepId"),
      options: items("options"), aliases: items("aliases") };
  });
}

function fieldHtml(field, value, mapped) {
  const attrs = ' data-record-field="' + esc(field.id) + '"';
  const input = field.type === "choice"
    ? '<select' + attrs + '><option value="">待补</option>' + field.options.map((o) => '<option value="' + esc(o) + '"' +
        (o === value ? " selected" : "") + '>' + esc({ fresh: "新鲜", dried: "干燥", yes: "是", no: "否", unknown: "未知" }[o] || o) + '</option>').join("") + '</select>'
    : '<input' + attrs + ' value="' + esc(value || "") + '"' + (field.type === "number" ? ' inputmode="decimal"' : "") +
      ' placeholder="' + (field.type === "interval" ? "可填下界或观察状态" : "待补") + '">';
  return '<label class="record-observation"><span>' + esc(field.label) + (field.unit ? ' <small>' + esc(field.unit) + '</small>' : "") +
    (mapped ? '<small class="badge">待核</small>' : "") + '</span>' + input + '</label>';
}

function instrumentInput(state, draft, execution) {
  const generated = new Set(execution.recordOutputs?.map((output) => output.tableId) ?? []);
  const tables = state.tables.filter((table) => table.executionId === execution.id && !generated.has(table.id));
  const texts = state.assets.filter((asset) => asset.kind === "measurement" && asset.executionId === execution.id &&
    asset.documentBlocks?.some((block) => block.origin.kind === "text-lines"));
  const sources = [...tables.map((table) => [table.id, table.name]), ...texts.map((asset) => [asset.id, asset.name])];
  const selected = tables.find((table) => table.id === draft.instrumentId);
  return '<details class="mini record-instrument"' + (draft.instrumentId ? ' open' : '') + '><summary>上传仪器数据或选用已归档文件</summary>' +
    filePicker("record-instrument-file", "instrument", { attrs: "data-record-instrument-file" }) +
    (sources.length ? '<label>来源 <select data-record-instrument><option value="">选择</option>' +
      sources.map(([id, name]) => '<option value="' + esc(id) + '"' + (id === draft.instrumentId ? " selected" : "") + '>' + esc(name) + '</option>').join("") +
      '</select></label>' : "") +
    (selected ? '<button type="button" class="primary" data-record-batch>核对并导入整表（' + selected.rows.length + ' 行）</button><label>单行核对 <input type="number" min="1" max="' + selected.rows.length + '" value="' +
      (draft.instrumentRow ?? 1) + '" data-record-instrument-row></label>' : "") +
    (draft.instrumentId ? '<button type="button" class="quiet" data-record-instrument-map>匹配单行</button>' : '') +
    '</details>';
}

function instrumentBatchDialog(ctx, execution, draft) {
  const state = ctx.getState();
  const table = state.tables.find((entry) => entry.id === draft.instrumentId && entry.executionId === execution.id);
  const asset = state.assets.find((entry) => entry.id === table?.assetId);
  if (!table || !asset) return;
  const fields = execution.recordForm.fields;
  const rows = table.rows;
  const candidates = state.samples.filter((sample) => sample.executionId === execution.id);
  const dialog = workbenchDialog("核对记录数据表", '<form class="record-batch"><p>' + esc(table.name) + ' · ' + rows.length +
    ' 行。请核对每个记录字段对应的原表列。空白读数会保留为未测。</p><div class="record-form-grid">' +
    fields.map((field) => {
      const keys = [field.label, ...field.aliases].map(recordKey);
      const found = table.columns.map((label, col) => keys.includes(recordKey(label)) ? col : -1).filter((col) => col >= 0);
      const guessed = found.length === 1 ? String(found[0]) : "";
      return '<label>' + esc(field.label) + '<select data-batch-field="' + esc(field.id) + '"><option value="">此表不提供</option>' +
        table.columns.map((label, col) => '<option value="' + col + '"' + (String(col) === guessed ? ' selected' : '') + '>' + esc(label) + '</option>').join("") +
        '</select></label>';
    }).join("") +
    (candidates.length ? '<label>记录归属样品 <select name="sampleId">' + candidates.map((sample) =>
      '<option value="' + esc(sample.id) + '">' + esc(sample.shortName) + '</option>').join("") + '</select></label>' :
      '<label>样品或批次编号<input name="shortName" maxlength="36" required></label>') +
    '</div><h3>原表预览</h3><div class="tablewrap"><table class="grid"><thead><tr>' +
    table.columns.map((label) => '<th>' + esc(label) + '</th>').join("") + '</tr></thead><tbody>' +
    rows.slice(0,10).map((row) => '<tr>' + row.map((value) => '<td>' + esc(value || "—") + '</td>').join("") + '</tr>').join("") +
    '</tbody></table></div><button type="submit" class="primary">确认并整理记录</button><p role="status" class="action-feedback"></p></form>');
  const form = dialog.querySelector(".record-batch");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = form.querySelector("[type=submit]");
    if (submit.disabled) return;
    const status = form.querySelector("[role=status]");
    const mapping = Object.fromEntries([...form.querySelectorAll("[data-batch-field]")].map((field) => [field.dataset.batchField, field.value]).filter(([,col]) => col !== ""));
    submit.disabled = true; status.textContent = "正在整理观察与原件引用…";
    try {
      const saved = await ctx.api.saveInstrumentBatch(execution.id, { tableId: table.id, tableRevision: table.revision,
        assetHash: asset.hash, schemaHash: execution.recordForm.schemaHash, mapping, sampleId: form.elements.sampleId?.value,
        newSample: form.elements.shortName ? { shortName: form.elements.shortName.value } : undefined });
      await ctx.syncState();
      dialog.close();
      delete draft.instrumentSource;
      draft.message = saved.saved ? "已确认 " + saved.saved + " 行，记录数据已整理。" : "原表已确认过。";
      ctx.renderMiddle(); ctx.renderRight();
    } catch (error) { status.textContent = ctx.humanError(error).message; }
    finally { submit.disabled = false; }
  });
}

export function recordFormHtml(state, ui, e) {
  const sample = formModel(state, e.id);
  const form = e.recordForm;
  if (!form) {
    if (state.display?.readOnly && !sample) return "";
    const d = draftOf(ui, e.id);
    const action = sample ? '<div class="show-actions"><button type="button" class="primary" data-record-generate="plan"' +
      (d.waiting ? " disabled" : "") + '>从方案生成表单</button></div>' : generationActions(d.waiting);
    return '<section class="show-card"><h3>' + title + '</h3><p>方案 ' + esc(fmtVersion(e.protocolRevision)) +
      ' · 已确认</p>' + action + '<p data-record-feedback role="status">' + esc(d.error || d.message || "") + '</p></section>';
  }
  const d = draftOf(ui, e.id);
  const rows = form.rows ?? [];
  const candidate = e.proposedRecordForm?.baseHash === form.schemaHash ? e.proposedRecordForm : null;
  const editingCandidate = candidate && (d.proposalId === candidate.id || !d.deferReview && !d.schemaEditing);
  if (form.reviewPending && d.deferReview && !d.schemaEditing) {
    return '<section class="show-card"><h3>记录表待确认</h3><div class="show-actions"><button type="button" class="primary" data-record-schema-edit>继续核对</button></div>' +
      regenerateForm(d) + '<p data-record-feedback role="status">' + esc(d.error || d.message || "") + '</p></section>';
  }
  if (!sample && !state.display?.readOnly && (form.reviewPending || d.schemaEditing || editingCandidate)) {
    return '<section class="show-card locus-record-fields"><h3>核对记录表</h3>' +
      '<p class="show-eyebrow">' + (editingCandidate || form.origin === "model" ? "助手拟定 · 待核对" : "沿用方案记录项") + '</p>' +
      schemaEditor(e, state, d.schemaFields ?? (editingCandidate ? candidate.form.fields : form.fields), d.waiting, d, editingCandidate ? candidate : null) +
      regenerateForm(d) +
      '<p data-record-feedback role="status">' + esc(d.error || d.message || "") + '</p></section>';
  }
  const samples = state.samples.filter((s) => s.topicId === e.topicId);
  const readOnly = state.display?.readOnly && !sample;
  const changingRow = d.instrumentSource && (d.instrumentId !== (d.instrumentSource.tableId || d.instrumentSource.assetId) ||
    d.instrumentSource.tableId && d.instrumentRow !== d.instrumentSource.row + 1);
  const pinned = '<p class="show-eyebrow">方案 ' + esc(fmtVersion(e.protocolRevision)) + ' · ' + (sample ? "演示副本" : form.origin === "model" ? "助手拟定" : "由方案定义") + '</p>';
  const savedTable = (version) => '<div class="tablewrap"><table class="grid record-saved"><thead><tr><th>样品</th>' +
    version.fields.map((f) => '<th>' + esc([f.label, f.unit].filter(Boolean).join(" · ")) + '</th>').join("") + '<th>来源</th></tr></thead><tbody>' +
    version.rows.map((r) => {
      const s = samples.find((x) => x.id === r.sampleId);
      return '<tr><td>' + esc(s?.shortName || "样品缺失") + (r.observedAt ? '<br><time datetime="' + esc(r.observedAt) + '">' + esc(fmtTime(r.observedAt)) + '</time>' : "") + '</td>' + version.fields.map((f) => {
        const value = esc(r.values[f.id] || STATUS_LABEL[r.statuses?.[f.id]] || "待补");
        return '<td>' + (r.source?.mapping?.[f.id] ? '<button type="button" data-record-source="' + esc(r.id) +
          '" data-field-id="' + esc(f.id) + '">' + value + '</button>' : value) + '</td>';
      }).join("") + '<td>' + (r.source ? '<button type="button" class="quiet" data-record-source="' + esc(r.id) +
        '">' + (r.source.instrument?.tableId ? "原表" : r.source.instrument ? "原文" : "原图") + '</button>' : "人工录入") + '</td></tr>';
    }).join("") + '</tbody></table></div>';

  const history = [...(form.history ?? [])].reverse().map((version) =>
    '<details class="mini record-form-version"><summary>字段第 ' + (version.revision ?? 1) + ' 版 · ' + version.rows.length +
    ' 条记录</summary>' + (version.revisionReason ? '<p>' + esc(version.revisionReason) + '</p>' : "") +
    (version.rows.length ? savedTable(version) : '<p class="hint">' + version.fields.map((f) => esc(f.label)).join("、") + '</p>') +
    (readOnly || sample ? "" : '<button type="button" data-record-schema-restore="' + (version.revision ?? 1) + '">用此版字段创建新版本</button>') +
    '</details>').join("");
  return '<section class="show-card locus-record-fields"><h3>' + title + '</h3>' + pinned + '<p class="hint">字段第 ' + (form.revision ?? 1) + ' 版</p>' +
    (readOnly ? "" : '<div class="show-actions">' + (!sample ? '<button type="button" class="quiet" data-record-schema-edit>' +
      (rows.length ? "新建字段版本" : "调整字段") + '</button>' : "") + (candidate ? '<button type="button" data-record-proposal-open>继续核对草稿</button>' : '') + '</div>' +
      (!sample ? regenerateForm(d) : "") +
      (changingRow ? '<p class="hint">来源已切换，请重新匹配后保存。</p>' : "") + '<form data-record-form autocomplete="off"><fieldset' + (d.waiting ? ' disabled' : '') + '><div class="record-form-grid">' +
      '<label class="record-observation"><span>样品</span><select data-record-sample><option value="">新建样品</option>' +
      samples.map((s) => '<option value="' + esc(s.id) + '"' + (d.sampleId === s.id ? " selected" : "") + '>' +
        esc(s.shortName + (s.displayName !== s.shortName ? " · " + s.displayName : "")) + '</option>').join("") + '</select></label>' +
      '<label class="record-observation"><span>实际观测时间（可选）</span><input type="datetime-local" data-record-observed-at value="' + esc(d.observedAt || "") + '"></label>' +
      '<label class="record-observation" data-record-short-label' + (d.sampleId ? " hidden" : "") + '><span>新样品短号</span><input data-record-short maxlength="36" placeholder="如 A52" value="' +
      esc(d.shortName || "") + '"></label>' +
      '<label class="record-observation" data-record-location-label' + (d.sampleId ? " hidden" : "") + '><span>存放位置（可选）</span><input data-record-location maxlength="90" placeholder="如冷柜 2 层" value="' +
      esc(d.location || "") + '"></label>' +
      form.fields.map((field) => fieldHtml(field, d.values[field.id], d.mapping[field.id])).join("") + '</div>' +
      '<details class="mini"' + (Object.keys(d.statuses ?? {}).length ? " open" : "") + '><summary>注明未测或不适用</summary><div class="record-form-grid">' +
      form.fields.map((field) => '<label class="record-observation"><span>' + esc(field.label) + '</span><select data-record-missing="' +
        esc(field.id) + '"><option value="">待补或有读数</option>' +
        Object.entries(STATUS_LABEL).map(([value, label]) => '<option value="' + value + '"' +
          (d.statuses?.[field.id] === value ? " selected" : "") + '>' + label + '</option>').join("") + '</select></label>').join("") + '</div></details>' +
      (d.ocrId || d.instrumentSource ? '<label class="record-basis"><span>识别修订依据（改值时）</span><input data-record-basis value="' + esc(d.reason || "") + '" placeholder="如：与原图第 3 行复核" /></label>' : "") +
      '<div class="show-actions"><button type="submit"' + (changingRow ? " disabled" : "") + ' class="' + (d.assetId ? "primary" : "") + '">' + "确认并整理记录" + '</button></div></fieldset></form>') +
    '<p data-record-feedback role="status">' + esc(d.error || d.message || "") + '</p>' + (rows.length ? savedTable(form) : "") + history + '</section>';
}

export function recordSourcesHtml(state, ui, execution) {
  const draft = draftOf(ui, execution.id);
  const form = execution.recordForm;
  const sample = formModel(state, execution.id);
  if (!form || form.reviewPending || draft.schemaEditing) return "";
  const readonly = state.display?.readOnly && !sample;
  const source = recordOcrHtml(state, ui, execution);
  const mapping = Object.entries(draft.mapping).map(([id, key]) => {
    const field = form.fields.find((item) => item.id === id);
    if (!field) return "";
    const ocr = state.ocrs.find((item) => item.id === draft.ocrId) ?? sample?.draft;
    const sheet = draft.instrumentSource;
    const asset = sheet && state.assets.find((item) => item.id === sheet.assetId);
    const table = sheet && state.tables.find((item) => item.id === sheet.tableId);
    const cell = asset && instrumentCells(asset, table, sheet.row).find((item) => item.key === key);
    const label = ocr?.fields?.[key] !== undefined ? key : cell?.label || key;
    return '<li>' + esc(label) + ' → <strong>' + esc(field.label) + '</strong></li>';
  }).join("");
  const dialogue = (draft.mappingHistory ?? []).map((round) =>
    '<li>' + (round.hint ? '<strong>你</strong> ' + esc(round.hint) + '<br>' : '') + '<strong>AI</strong> ' + esc(round.summary) + '</li>').join("");
  return '<section class="show-card record-sources"><h3>导入记录并核对</h3>' +
    (readonly ? "" : (sample ? '<button type="button" class="primary" data-record-read>读取手写记录</button>' :
      (form.sourceMode === "instrument" ? "" : filePicker("record-ocr-image", "image", { title: "导入手写记录", attrs: "data-record-file" })) +
      (form.sourceMode === "notes" ? "" : instrumentInput(state, draft, execution)))) +
    (mapping ? '<h4>原件 → 表单</h4><ul class="record-source-links">' + mapping + '</ul>' : '') +
    (dialogue ? '<ol class="record-mapping-dialogue">' + dialogue + '</ol>' : '') +
    (!readonly && !sample && (draft.ocrId || draft.instrumentSource)
      ? '<form data-record-map-hint><label>补充映射线索<input name="hint" maxlength="500" placeholder="例如：第 3 列是干燥组"></label>' +
        '<button type="submit"' + (draft.waiting ? " disabled" : "") + '>继续核对</button></form>' : "") +
    (draft.waiting ? '<p role="status">' + esc(draft.message || "处理中…") + '</p>' : '') + '</section>' + source;
}

export function recordOcrHtml(state, ui, e) {
  const d = draftOf(ui, e.id);
  const sample = formModel(state, e.id);
  const asset = state.assets.find((a) => a.id === (ui.recordImage?.assetId || d.assetId));
  const source = ui.recordImage;
  const instrument = source?.instrumentSource ?? (!source ? d.instrumentSource : undefined);
  if (instrument) {
    const original = state.assets.find((item) => item.id === instrument.assetId && item.hash === instrument.hash);
    const table = instrument.tableId ? state.tables.find((item) =>
      item.id === instrument.tableId && item.revision === instrument.tableRevision) : undefined;
    const mapping = source?.mapping ?? d.mapping;
    const cells = original && (!instrument.tableId || table) ? instrumentCells(original, table, instrument.row) : [];
    const mapped = new Set(source?.field ? [mapping[source.field]] : Object.values(mapping));
    return '<section class="show-card record-original"><h3>仪器数据出处</h3><p>' + esc(original?.name ?? "原件不可读") +
      '</p>' + (table ? '<p>第 ' + (instrument.row + 1) + ' 个数据行 · ' + esc(fmtVersion(table.revision)) +
        '</p><button type="button" data-kernel-row="' + instrument.row + '" data-table-id="' + esc(table.id) + '">查看原表行</button>' : '') +
      (cells.length ? '<dl class="read-fields">' + cells.filter((cell) => mapped.has(cell.key)).map((cell) =>
        '<dt>' + esc(table ? cell.label : "第 " + cell.key + " 行 · " + cell.label) + '</dt><dd>' + esc(cell.raw) + '</dd>').join("") + '</dl>'
        : '<p class="hint">固定来源当前不可用。</p>') + originalLink(original) + '</section>';
  }
  const ocrId = source?.ocrId || d.ocrId;
  const o = state.ocrs?.find((x) => x.id === ocrId) ?? (sample && ocrId === sample.draft.id ? sample.draft : null);
  const chosen = source?.field || d.highlight;
  const ocrField = source?.key || (chosen && d.mapping[chosen]);
  const mark = sample && chosen ? sample.boxes[chosen] : ocrField ? o?.regions?.[ocrField] : null;
  if (!asset) return "";
  return '<section class="show-card record-original"><h3>手写记录原图</h3>' +
    (sample ? '<p class="show-eyebrow">按公开材料制作 · 演示手稿</p>' : '<p class="hint">' + esc(asset.name) + '</p>') +
    '<div class="record-image-box"><img src="' + esc(asset.text) + '" alt="' + esc(asset.name) + '">' +
    (mark ? '<span class="record-image-mark" style="left:' + Number(mark[0]) + '%;top:' + Number(mark[1]) + '%;width:' + Number(mark[2]) + '%;height:' + Number(mark[3]) +
      '%" aria-label="当前字段位置"></span>' : "") + '</div>' +
    (o?.rawText ? '<details class="mini"><summary>识别原文</summary><pre>' + esc(o.rawText) + '</pre></details>' : "") +
    (o?.unknowns?.length ? '<p class="hint">待核内容　' + esc(o.unknowns.join("、")) + '</p>' : "") +
    (ui.recordImage ? '<button type="button" data-record-source-close>关闭原图定位</button>' : "") + '</section>';
}

function resetSourceValues(d) {
  d.values = {};
  d.statuses = {};
  d.observedAt = "";
  d.mapping = {};
  d.originalValues = {};
  d.reason = "";
  d.entryId = undefined;
  d.highlight = undefined;
  d.sampleId = "";
  d.shortName = "";
  d.location = "";
}

function fillDraft(form, d, o, samples, { demo = false } = {}) {
  resetSourceValues(d);
  const keys = Object.keys(o.fields ?? {});
  const sourceKey = (aliases) => keys.find((k) => aliases.map(normalized).includes(normalized(k)));
  const sampleKey = sourceKey(["Sample", "Sample ID", "样品", "样品号", "样品编号", "短号"]);
  if (sampleKey && !d.sampleId && !d.shortName) {
    const value = String(o.fields[sampleKey]).trim();
    const existing = samples.find((s) => s.shortName === value);
    if (existing) d.sampleId = existing.id; else d.shortName = value;
  }
  for (const f of form.fields) {
    const key = sourceKey([f.label, ...f.aliases]);
    if (!key || d.values[f.id]) continue;
    let value = String(o.fields[key]).trim();
    if (f.unit && value.endsWith(f.unit) && value.length > f.unit.length) value = value.slice(0, -f.unit.length).trim();
    if (f.type === "choice") {
      const canonical = f.options.find((x) => normalizeOption(x) === normalizeOption(value));
      if (!canonical) continue;
      value = canonical;
    }
    if (value && value !== "?") { d.values[f.id] = value; d.mapping[f.id] = key; d.originalValues[f.id] = value; }
  }
  d.instrumentSource = undefined;
  d.ocrId = o.id; d.ocrRevision = o.revision; d.assetId = o.assetId;
  d.message = demo ? "已载入演示草稿。对照原图后确认。" : "识别项已带入，请逐项核对。";
}
const normalizeOption = (v) => ({ 是: "yes", 否: "no", 干燥: "dried", 新鲜: "fresh", 未知: "unknown" })[normalized(v)] || normalized(v);

export function bindRecordForm(ctx) {
  const { api, ui } = ctx;
  const selected = () => ctx.getState().executions.find((e) => ui.nav === "record" && e.id === ui.executionId);
  const valueMap = (d) => Object.entries(d.mapping).some(([id]) => d.values[id] !== d.originalValues?.[id]);
  const error = (d, text) => { d.error = text; const el = document.querySelector("[data-record-feedback]"); if (el) el.textContent = text; };
  function panes(id) { if (selected()?.id === id) { ctx.renderMiddle(); ctx.renderRight(); } }
  async function action(e, fn, message) {
    const d = draftOf(ui, e.id);
    if (d.waiting) return;
    if (message) d.message = message;
    d.waiting = true; d.error = "";
    panes(e.id);
    try {
      await fn(d);
    } catch (ex) {
      d.error = ctx.humanError(ex).message;
    } finally {
      d.waiting = false; panes(e.id);
    }
  }

  document.addEventListener("input", (ev) => {
    const schema = ev.target.closest?.("[data-record-schema]");
    if (schema && selected()) {
      const draft = draftOf(ui, selected().id);
      draft.schemaFields = schemaValues(schema);
      draft.revisionReason = schema.elements.reason?.value ?? "";
      draft.sourceMode = schema.elements.sourceMode?.value || null;
      ctx.setDirty(true);
      return;
    }
    const el = ev.target.closest?.("[data-record-form] input, [data-record-form] select");
    const e = el && selected(); if (!e) return;
    const d = draftOf(ui, e.id);
    if (el.hasAttribute("data-record-observed-at")) d.observedAt = el.value;
    if (el.hasAttribute("data-record-missing")) {
      d.statuses ??= {};
      if (el.value) d.statuses[el.dataset.recordMissing] = el.value;
      else delete d.statuses[el.dataset.recordMissing];
    }
    if (el.dataset.recordField) { d.values[el.dataset.recordField] = el.value; d.highlight = el.dataset.recordField; ui.recordImage = null; ctx.renderRight(); }
    if (el.hasAttribute("data-record-short")) d.shortName = el.value;
    if (el.hasAttribute("data-record-location")) d.location = el.value;
    if (el.hasAttribute("data-record-basis")) d.reason = el.value;
    if (el.hasAttribute("data-record-sample")) {
      d.sampleId = el.value;
      const short = document.querySelector("[data-record-short-label]");
      const locationLabel = document.querySelector("[data-record-location-label]");
      if (short) short.hidden = Boolean(d.sampleId);
      if (locationLabel) locationLabel.hidden = Boolean(d.sampleId);
    }
    ctx.setDirty(true);
  });

  document.addEventListener("focusin", (ev) => {
    const el = ev.target.closest?.("[data-record-field]");
    const e = el && selected(); if (!e) return;
    const d = draftOf(ui, e.id);
    if ((!d.assetId && !d.instrumentSource) || d.highlight === el.dataset.recordField) return;
    d.highlight = el.dataset.recordField; ui.recordImage = null; ctx.renderRight();
  });

  async function requestMapping(e, draft, hint = "") {
    const source = draft.instrumentSource ?? { assetId: draft.assetId, ocrId: draft.ocrId, ocrRevision: draft.ocrRevision };
    const result = await api.mapRecordSource(e.id, { schemaHash: e.recordForm.schemaHash, ...source, hint });
    for (const [field, value] of Object.entries(result.values)) {
      if (!draft.values[field] || draft.values[field] === draft.originalValues?.[field]) {
        draft.values[field] = value; draft.originalValues[field] = value; draft.mapping[field] = result.mapping[field];
      }
    }
    draft.mappingHistory = result.history;
    draft.message = result.summary;
    if (selected()?.id === e.id) ctx.setDirty(true);
  }

  async function populateInstrument(e, draft) {
    const state = ctx.getState();
    const table = state.tables.find((item) => item.id === draft.instrumentId && item.executionId === e.id);
    const asset = state.assets.find((item) => table ? item.id === table.assetId : item.id === draft.instrumentId && item.executionId === e.id);
    const row = (draft.instrumentRow ?? 1) - 1;
    if (!asset || table && (!Number.isInteger(row) || row < 0 || row >= table.rows.length)) throw new Error("请选择有效的原件与数据行。");
    const cells = instrumentCells(asset, table, row);
    const values = {}, mapping = {};
    for (const field of e.recordForm.fields) {
      const aliases = [field.label, ...field.aliases].map(recordKey);
      const matches = cells.filter((cell) => aliases.includes(recordKey(cell.label)));
      const match = matches.length === 1 ? matches[0] : null;
      const value = match ? recordValue(field, match.raw) : "";
      if (value && value !== "?") { values[field.id] = value; mapping[field.id] = match.key; }
    }
    draft.mappingHistory = [];
    resetSourceValues(draft);
    draft.values = values;
    draft.originalValues = { ...values };
    draft.mapping = mapping;
    draft.instrumentSource = { assetId: asset.id, hash: asset.hash, tableId: table?.id, tableRevision: table?.revision, row: table ? row : undefined };
    draft.assetId = undefined; draft.ocrId = undefined; draft.ocrRevision = undefined;
    draft.message = Object.keys(mapping).length ? "已匹配可定位字段，请核对后确认。" : "没有唯一对应的字段，可补充提示或人工录入。";
    if (Object.keys(mapping).length < Math.min(cells.length, e.recordForm.fields.length)) {
      await requestMapping(e, draft).catch((error) => {
        if (error.status !== 422) throw error;
      });
    }
    ui.recordImage = null;
    ctx.setDirty(true);
  }

  document.addEventListener("change", (ev) => {
    const field = ev.target;
    const editor = field.closest?.("[data-record-schema-field]");
    if (editor && field.name === "type") {
      editor.querySelector("[data-schema-unit]").style.display = field.value === "number" || field.value === "interval" ? "" : "none";
      editor.querySelector("[data-schema-options]").style.display = field.value === "choice" ? "" : "none";
      return;
    }
    const execution = selected();
    if (execution && field.matches("[data-record-instrument], [data-record-instrument-row]")) {
      const draft = draftOf(ui, execution.id);
      if (field.hasAttribute("data-record-instrument")) {
        draft.instrumentId = field.value; draft.instrumentRow = 1;
        panes(execution.id);
      } else { draft.instrumentRow = field.valueAsNumber; panes(execution.id); }
      return;
    }
    if (execution?.recordForm && field.matches("[data-record-instrument-file]") && field.files[0]) {
      const file = field.files[0];
      action(execution, async (draft) => {
        const result = await api.importFile(file.name, await readBase64(file), execution.topicId, { kind: "measurement", executionId: execution.id });
        await ctx.syncState();
        const table = ctx.getState().tables.find((item) => item.assetId === result.assetId && item.executionId === execution.id);
        draft.instrumentId = table?.id ?? result.assetId;
        draft.instrumentRow = 1;
        draft.message = "原件已归档。可核对并导入整表，或匹配单行。";
      }, "正在归档仪器文件…");
      return;
    }
    const file = ev.target.matches?.("[data-record-file]") && ev.target.files?.[0];
    const e = file && selected(); if (!e?.recordForm) return;
    if (Object.values(draftOf(ui, e.id).values).some(Boolean) && !confirm("更换手写原图会替换当前表单的观察值，继续？")) { field.value = ""; return; }
    action(e, async (d) => {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error("读取手写图片失败。"));
        reader.readAsDataURL(file);
      });
      let asset;
      try { asset = await api.importImage(file.name, dataUrl, e.topicId); }
      catch (ex) {
        if (ex.status === 409 && ex.details?.existingAssetId) asset = { assetId: ex.details.existingAssetId };
        else throw ex;
      }
      resetSourceValues(d);
      d.assetId = asset.assetId; d.ocrId = undefined; d.ocrRevision = undefined; d.instrumentSource = undefined;
      await ctx.syncState();
      if (!ctx.getState().assets.some((a) => a.id === d.assetId && a.topicId === e.topicId)) {
        d.assetId = null; throw new Error("相同原图属于其他课题。");
      }
      const run = await api.runOcr(d.assetId);
      const job = await ctx.pollJob(run.jobId, "识别手写记录");
      await ctx.syncState();
      const o = ctx.getState().ocrs.find((x) => x.id === job.ocrIds?.[0]);
      if (!o) throw new Error("图像已归档，可先手动填写观察。");
      d.mappingHistory = [];
      fillDraft(e.recordForm, d, o, ctx.getState().samples.filter((s) => s.topicId === e.topicId));
      if (Object.keys(d.mapping).length < e.recordForm.fields.length) {
        await requestMapping(e, d).catch((error) => { if (error.status !== 422) throw error; });
      }
      if (selected()?.id === e.id) ctx.setDirty(true);
    }, "正在识别手写记录…");
  });

  document.addEventListener("click", (ev) => {
    const b = ev.target.closest?.("[data-record-read], [data-record-generate], [data-record-source], [data-record-source-close], [data-record-instrument-map], [data-record-schema-edit], [data-record-schema-cancel], [data-record-schema-add], [data-record-schema-remove], [data-record-schema-preview], [data-record-schema-restore], [data-record-proposal-open], [data-record-proposal-discard], [data-record-batch]");
    const e = b && selected(); if (!e) return;
    const draft = draftOf(ui, e.id);
    if (b.hasAttribute("data-record-schema-restore")) {
      const source = e.recordForm.history?.find((version) => (version.revision ?? 1) === Number(b.dataset.recordSchemaRestore));
      if (!source || ((Object.values(draft.values).some(Boolean) || Object.keys(draft.statuses ?? {}).length || draft.observedAt) && !confirm("继续会进入字段编辑，确认后清除未保存的观测草稿。"))) return;
      draft.schemaEditing = true;
      draft.schemaFields = source.fields;
      draft.revisionReason = "沿用第 " + (source.revision ?? 1) + " 版字段";
      ctx.setDirty(true); panes(e.id); return;
    }
    if (b.hasAttribute("data-record-schema-preview")) {
      draft.schemaFields = schemaValues(b.form);
      draft.schemaPreview = !draft.schemaPreview;
      panes(e.id); return;
    }
    if (b.hasAttribute("data-record-schema-edit")) {
      if ((Object.values(draft.values).some(Boolean) || Object.keys(draft.statuses ?? {}).length || draft.observedAt) && !confirm("调整字段会清除当前未保存的观察，继续？")) return;
      draft.deferReview = false; draft.schemaEditing = true; draft.schemaFields = e.recordForm.fields;
      panes(e.id); return;
    }
    if (b.hasAttribute("data-record-proposal-open")) {
      if ((Object.values(draft.values).some(Boolean) || draft.observedAt || Object.keys(draft.statuses ?? {}).length) &&
        !confirm("进入字段核对后，确认新版本将清除当前未保存的观察。继续？")) return;
      draft.deferReview = false; draft.proposalId = e.proposedRecordForm.id;
      delete draft.schemaFields; delete draft.sourceMode; delete draft.revisionReason;
      panes(e.id); return;
    }
    if (b.hasAttribute("data-record-proposal-discard")) {
      action(e, async (d) => {
        await api.discardRecordProposal(e.id, e.proposedRecordForm.id);
        await ctx.syncState();
        delete d.schemaFields; delete d.proposalId; delete d.sourceMode; delete d.conditions; d.schemaEditing = false;
        ctx.setDirty(Object.values(d.values).some(Boolean) || Object.keys(d.statuses ?? {}).length > 0 || Boolean(d.observedAt));
        d.message = "已丢弃草稿，原表单仍可使用。";
      });
      return;
    }
    if (b.hasAttribute("data-record-schema-cancel")) {
      if (draft.schemaFields && !confirm("放弃本次尚未保存的字段编辑？")) return;
      draft.deferReview = Boolean(e.recordForm.reviewPending || e.proposedRecordForm);
      delete draft.proposalId; delete draft.sourceMode;
      draft.schemaEditing = false; delete draft.schemaFields; delete draft.schemaPreview; delete draft.revisionReason;
      ctx.setDirty((Object.values(draft.values).some(Boolean) || Object.keys(draft.statuses ?? {}).length || draft.observedAt)); panes(e.id); return;
    }
    if (b.hasAttribute("data-record-schema-add") || b.hasAttribute("data-record-schema-remove")) {
      const fields = schemaValues(b.form);
      if (b.hasAttribute("data-record-schema-add")) {
        fields.push({ label: "", unit: "", type: "text", stepId: fields.at(-1)?.stepId, options: [], aliases: [] });
      } else fields.splice(Number(b.dataset.recordSchemaRemove), 1);
      draft.schemaFields = fields; ctx.setDirty(true); panes(e.id); return;
    }
    if (b.hasAttribute("data-record-source-close")) { ui.recordImage = null; ctx.renderRight(); return; }
    if (b.hasAttribute("data-record-batch")) {
      if (draft.ocrId) { error(draft, "请先在右栏确认当前手写记录，再导入表格。"); return; }
      instrumentBatchDialog(ctx, e, draft);
      return;
    }
    if (b.hasAttribute("data-record-instrument-map")) {
      if ((Object.values(draft.values).some(Boolean) || Object.keys(draft.statuses ?? {}).length || draft.observedAt) && !confirm("重新匹配会替换当前表单的观察值，继续？")) return;
      action(e, async (draft) => populateInstrument(e, draft));
      return;
    }
    if (b.hasAttribute("data-record-source")) {
      const entry = [e.recordForm, ...(e.recordForm.history ?? [])].flatMap((version) => version.rows).find((r) => r.id === b.dataset.recordSource);
      if (entry?.source) {
        const source = entry.source;
        ui.recordImage = source.instrument
          ? { instrumentSource: { ...source.instrument, assetId: source.assetId, hash: source.hash }, mapping: source.mapping, field: b.dataset.fieldId }
          : { assetId: source.assetId, ocrId: source.ocrId, field: b.dataset.fieldId, key: source.mapping?.[b.dataset.fieldId] };
        ctx.renderRight();
      }
      return;
    }
    if (b.dataset.recordGenerate) {
      const useAi = b.dataset.recordGenerate === "ai";
      if (e.recordForm && (draft.schemaFields || (Object.values(draft.values).some(Boolean) || Object.keys(draft.statuses ?? {}).length || draft.observedAt)) &&
        !confirm("生成成功后将替换当前未保存的字段和填值。继续？")) return;
      action(e, async () => {
        const sample = formModel(ctx.getState(), e.id);
        await api.proposeRecordForm(e.id, useAi, !sample, e.recordForm?.schemaHash ?? null);
        await ctx.syncState();
        ui.recordDrafts[e.id] = { values: {}, mapping: {}, message: sample ? "" : "记录表已拟定，请核对。" };
        if (selected()?.id === e.id) ctx.setDirty(false);
      }, useAi ? "正在按方案拟表…" : "正在读取方案记录项…");
      return;
    }
    const sample = formModel(ctx.getState(), e.id);
    if (sample) action(e, async (d) => {
      d.mapping = {}; d.originalValues = {};
      fillDraft(e.recordForm, d, sample.draft, ctx.getState().samples.filter((s) => s.topicId === e.topicId), { demo: true });
      d.highlight = Object.keys(d.mapping)[0]; ui.recordImage = null; ctx.setDirty(true);
    });
  });

  document.addEventListener("submit", (ev) => {
    if (ev.target.matches?.("[data-record-map-hint]")) {
      ev.preventDefault();
      const e = selected();
      const hint = ev.target.elements.hint.value.trim();
      if (e) action(e, (draft) => requestMapping(e, draft, hint), "正在结合本次的补充重新匹配…");
      return;
    }
    if (ev.target.matches?.("[data-record-regenerate]")) {
      ev.preventDefault();
      const e = selected(); if (!e?.recordForm) return;
      const d = draftOf(ui, e.id);
      d.conditions = ev.target.elements.conditions.value.trim();
      if ((d.schemaFields || Object.values(d.values).some(Boolean) || d.observedAt || Object.keys(d.statuses ?? {}).length) &&
        !confirm("新草稿生成后可先核对，确认新字段时才会清除本页未保存的观察。继续？")) return;
      action(e, async (d) => {
        await api.regenerateRecordForm(e.id, e.recordForm.schemaHash, d.conditions);
        await ctx.syncState();
        const proposal = selected()?.id === e.id ? selected()?.proposedRecordForm : ctx.getState().executions.find((item) => item.id === e.id)?.proposedRecordForm;
        d.proposalId = proposal?.id;
        d.deferReview = false; d.schemaEditing = false;
        delete d.schemaFields; delete d.revisionReason; delete d.sourceMode;
        d.message = "已生成新草稿。确认后才会替换当前字段。";
      }, "正在按补充条件重新拟表…");
      return;
    }
    if (ev.target.matches?.("[data-record-schema]")) {
      ev.preventDefault();
      const e = selected(); if (!e?.recordForm) return;
      const fields = schemaValues(ev.target);
      const draft = draftOf(ui, e.id);
      draft.schemaFields = fields;
      if (fields.some((field) => field.type === "choice" && new Set(field.options).size < 2)) {
        error(draft, "每个选项字段至少填写两个不同选项。"); return;
      }
      action(e, async (d) => {
        const candidate = e.proposedRecordForm;
        const proposalId = candidate && (draft.proposalId === candidate.id || !draft.deferReview && !draft.schemaEditing) ? candidate.id : undefined;
        await api.confirmRecordFields(e.id, e.recordForm.schemaHash, fields, draft.revisionReason, draft.sourceMode, proposalId);
        await ctx.syncState();
        ui.recordDrafts[e.id] = { values: {}, mapping: {}, message: "记录表已确认，可上传记录。" };
        if (selected()?.id === e.id) ctx.setDirty(false);
      });
      return;
    }
    if (!ev.target.matches?.("[data-record-form]")) return;
    ev.preventDefault();
    const e = selected(); if (!e?.recordForm) return;
    const d = draftOf(ui, e.id);
    if (d.waiting) return;
    if (d.instrumentSource && (d.instrumentId !== (d.instrumentSource.tableId || d.instrumentSource.assetId) ||
      d.instrumentSource.tableId && d.instrumentRow !== d.instrumentSource.row + 1)) {
      error(d, "来源已切换，请重新匹配。"); return;
    }
    if ((d.ocrId || d.instrumentSource) && valueMap(d) && !d.reason?.trim()) {
      error(d, "请填写识别修订依据后再保存。"); ev.target.querySelector("[data-record-basis]")?.focus(); return;
    }
    d.entryId ??= "entry_" + crypto.randomUUID();
    const sample = ctx.getState().samples.find((s) => s.id === d.sampleId);
    const modal = document.querySelector("#record-output-plan");
    const plan = modal?.querySelector("ol");
    const items = ["保存已核对观察", "整理记录数据表", "建立引用与来源文件"];
    const checklist = (done) => plan?.replaceChildren(...items.map((item) => {
      const li = document.createElement("li");
      li.textContent = (done ? "✓ " : "○ ") + item;
      return li;
    }));
    checklist(false);
    if (modal) {
      modal.querySelector("[data-plan-message]").textContent = "正在整理…";
      if (!modal.open) modal.showModal();
    }
    action(e, async (activeDraft) => {
      const saved = await api.saveRecordEntry(e.id, { entryId: activeDraft.entryId, schemaHash: e.recordForm.schemaHash,
        values: activeDraft.values, statuses: activeDraft.statuses,
        observedAt: activeDraft.observedAt ? new Date(activeDraft.observedAt).toISOString() : undefined, sampleId: activeDraft.sampleId || undefined, sampleRevision: sample?.states?.at(-1)?.revision,
        newSample: !activeDraft.sampleId ? { shortName: activeDraft.shortName, location: activeDraft.location } : undefined,
        assetId: activeDraft.assetId, instrumentSource: activeDraft.instrumentSource, ocrId: activeDraft.ocrId, ocrRevision: activeDraft.ocrRevision, mapping: activeDraft.mapping, reason: activeDraft.reason });
      await ctx.syncState();
      checklist(Boolean(saved.output));
      if (modal) modal.querySelector("[data-plan-message]").textContent = saved.output ? "记录数据表和引用文件已生成。" : "观察已保存。";
      ui.recordDrafts[e.id] = { values: {}, mapping: {}, instrumentId: activeDraft.instrumentId, message: "观察和样品来源已保存。" };
      if (selected()?.id === e.id) ctx.setDirty(false);
    }, "正在保存观察…").then(() => {
      if (d.error && modal) modal.querySelector("[data-plan-message]").textContent = d.error;
    });
  });
}
