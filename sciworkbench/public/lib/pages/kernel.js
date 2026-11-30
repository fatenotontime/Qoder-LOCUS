import { originalLink } from "../files.js";
import { esc } from "../views.js";
import { extensionCountSpec, flotationSpec } from "../kernel-spec.js";

const defaultMethod = (spec) => ({
  name: "同种材料配对比较", software: "Python", kernel: spec,
  expectedArtifacts: ["鲜样与干样配对图", "逐行结果表"],
  acceptanceItems: ["仅对精确值计算差值", "保留下界和立即下沉的语义", "列出排除的原始行"],
});
export function kernelMethod(state, task) {
  const recommended = task.recommendation?.methods?.[0];
  const table = state.tables.find((t) => task.core.some((r) => r.kind === "table" && r.id === t.id) && flotationSpec(t));
  if (recommended) return recommended;
  if (table) return defaultMethod(flotationSpec(table));
  const extension = state.tables.find((entry) => task.core.some((ref) => ref.kind === "table" && ref.id === entry.id) && extensionCountSpec(entry));
  if (extension) return { name: "同一时点比较鲜样静水与扰动", software: "Python", kernel: extensionCountSpec(extension),
    expectedArtifacts: ["配对图", "逐行结果和缺测清单"],
    acceptanceItems: ["保留各次重复所在原表行", "仅计算配对齐全的差值，缺测保留"] };
  const series = state.tables.find((entry) => task.core.some((r) => r.kind === "table" && r.id === entry.id) &&
    ["time_s", "F_S", "F_W", "D_S", "D_W", "run_id", "record_kind"].every((name) => entry.columns.includes(name)) &&
    entry.rows.length && entry.rows.every((row) => row[entry.columns.indexOf("run_id")] === "DW-EXT-01" && row[entry.columns.indexOf("record_kind")] === "simulated"));
  return series ? {
    name: "鲜样扰动组的漂浮计数", software: "Python",
    kernel: { recipe: "series", tableId: series.id, x: "time_s", y: "F_W", unit: "个" },
    expectedArtifacts: ["时间与漂浮数量", "缺失清单"],
    acceptanceItems: ["核对 300 秒的鲜样扰动组留空", "回查数据表与手写偏差记录"],
  } : null;
}

export function kernelMethodHtml(state, ui, task, { showRun = true, runPrimary = true } = {}) {
  const method = kernelMethod(state, task);
  if (!method) return "";
  const readOnly = Boolean(state.display?.readOnly);
  const busy = ui.kernelBusy === task.id;
  const progress = ui.kernelProgress?.[task.id];
  const stages = progress === undefined ? "" : '<ol class="kernel-steps" data-kernel-steps aria-label="Python 运行进程">' +
    ["读入表格", "内核处理", "图表已生成"].map((label, i) =>
      '<li data-state="' + (i < progress ? "done" : i === progress && busy ? "active" : "") + '">' + label + '</li>').join("") + '</ol>';
  const list = (entries, tag = "ul") => '<' + tag + '>' + (entries ?? []).map((line) => '<li>' + esc(line) + '</li>').join("") + '</' + tag + '>';
  const inputs = method.kernel?.recipe === "paired_values"
    ? [method.kernel.item, method.kernel.before, method.kernel.after]
    : method.kernel?.recipe === "series" ? [method.kernel.x, method.kernel.y] : [];
  const actions = method.kernel && !readOnly && showRun ? '<div class="show-actions"><button type="button" id="kernel-run" class="' + (runPrimary ? "primary" : "quiet") + '"' +
    (busy ? ' disabled' : '') + '>' +
    (busy ? "Python 运行中…" : "运行 Python") + '</button>' +
    '</div>' : "";
  return '<section class="show-card locus-method"><header class="method-heading"><div><p class="show-eyebrow">' +
    (task.recommendation ? "方法推荐" : "已验证的方法") + '</p><h3>' + esc(method.name) + '</h3></div><span class="badge">' +
    esc(method.kernel ? "Python" : method.software) + '</span></header>' + actions + stages +
    '<p data-kernel-feedback role="status">' + esc(ui.kernelErrors?.[task.id] || "") + '</p>' +
    (inputs.length ? '<p class="method-inputs"><strong>输入列</strong> · ' + inputs.map(fieldName).join(" / ") + '</p>' : "") +
    (method.expectedArtifacts?.length ? '<div class="method-outputs"><p class="hint">预期产物</p>' + list(method.expectedArtifacts) + '</div>' : "") +
    '</section>';
}

export function visibleKernel(ui, task) {
  return task.kernelRuns?.find((run) => run.id === ui.kernelRunId) ?? task.kernelRuns?.at(-1) ?? null;
}

const fieldNames = { fresh_float_days: "鲜样漂浮", dried_float_days: "干样漂浮", time_s: "时间（秒）", F_S: "鲜样 · 静水", F_W: "鲜样 · 扰动", D_S: "干样 · 静水", D_W: "干样 · 扰动" };
const fieldName = (value) => esc(fieldNames[value] ?? String(value ?? "").replace(/^field_\d+\s+/, ""));
const shape = (x) => x.kind === "immediate" ? "立即下沉" : x.kind === "exact" ? String(x.value) : x.raw;
function pairedPlot(run) {
  const values = run.rows.flatMap((r) => [r.x.value, r.y.value]).filter(Number.isFinite);
  let min = 0, max = 1;
  for (const v of values) { min = Math.min(v, min); max = Math.max(v, max); }
  const unit = esc(run.spec.unit);
  function position(value) { return (value - min) / (max - min) * 90 + 5; }
  const marker = (o, cls) => o.value == null ? "" : '<span class="pair-point ' + cls + ' ' + esc(o.kind) +
    '" style="left:' + position(o.value) + '%" title="' + esc(shape(o)) + '"></span>';
  return '<div class="pair-legend"><span class="pair-key fresh"></span> ' + fieldName(run.spec.before) +
    ' <span class="pair-key dried"></span> ' + fieldName(run.spec.after) + '<span class="hint">箭头代表边界值</span></div>' +
    '<figure class="pair-plot" aria-label="同一材料的两列读数">' +
    run.rows.slice(0, 20).map((r) => '<div class="pair-line"><span>' + esc(r.label) + '</span><div class="pair-track" aria-label="' +
      esc(shape(r.x) + " → " + shape(r.y)) + '">' +
      (r.x.value != null && r.y.value != null ? '<span class="pair-segment" style="left:' + position(Math.min(r.x.value, r.y.value)) +
        '%;width:' + Math.abs(position(r.x.value) - position(r.y.value)) + '%"></span>' : "") +
      marker(r.x, "fresh") + marker(r.y, "dried") + '</div></div>').join("") +
    '<figcaption class="hint">' + min + ' – ' + max + (unit ? ' ' + unit : "") +
    ' · 表格保留原样字段' + (run.rows.length > 20 ? ' · 图显示前 20 组' : "") + '</figcaption></figure>';
}

function seriesPlot(run) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const r of run.rows) { const x = r.x.value, y = r.y.value; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const stride = Math.max(1, Math.ceil(run.rows.length / 500));
  return '<figure aria-label="数值序列"><div class="series-plot">' + run.rows.filter((r, i) => i % stride === 0 || i === run.rows.length - 1)
    .map((r) => '<span style="left:' + ((r.x.value - x0) / (x1 - x0 || 1) * 94 + 3) + '%;bottom:' +
      ((r.y.value - y0) / (y1 - y0 || 1) * 90 + 5) + '%" title="' + esc(r.x.raw + "，" + r.y.raw) + '"></span>').join("") +
    '</div><figcaption class="hint">' + esc(run.spec.x) + ' 横轴 ' + x0 + '–' + x1 + ' · ' +
    esc(run.spec.y) + ' 纵轴 ' + y0 + '–' + y1 + (stride > 1 ? " · 图已抽样" : "") + '</figcaption></figure>';
}

export function kernelResultHtml(state, run) {
  if (!run) return "";
  const table = state.tables.find((t) => t.id === run.source.tableId);
  const original = state.assets.find((a) => a.id === run.source.assetId);
  const available = table?.revision === run.source.revision && original?.id === table?.assetId;
  const pair = run.spec.recipe === "paired_values";
  return '<section class="show-card locus-kernel-result" id="kernel-result"><header><div><p class="show-eyebrow">' +
    esc(run.sourceLabel || "Python 运行记录") + '</p><h3>' + (pair ? "配对结果" : "数据序列") +
    '</h3></div><span class="badge">Python ' + esc(run.python) + '</span></header>' +
    '<div data-result-page="plot">' + (run.rows.length ? pair ? pairedPlot(run) : seriesPlot(run) : '<p>此次运行没有符合条件的读数。</p>') + '</div>' +
    '<div class="kernel-counts"><span><b>' + (run.rows.length + run.omitted.length) + '</b> 输入行</span><span><b>' +
    run.rows.length + '</b> 纳入</span><span><b>' + run.omitted.length + '</b> 排除</span></div>' +
    '<div class="trace-route" aria-label="运行追溯"><span>结果图</span><span>Python</span>' +
    (available ? '<button type="button" data-kernel-row="' + run.rows[0]?.sourceRow + '" data-table-id="' + esc(table.id) + '">原始行</button>' : '<span>原始行待补</span>') +
    '<span>' + (originalLink(original) || esc(original?.name ?? "原件待补")) + '</span></div>' +
    '<div data-result-page="rows" hidden><div class="tablewrap"><table class="grid"><thead><tr><th>原始行</th><th>' + fieldName(pair ? run.spec.before : run.spec.x) +
    '</th><th>' + fieldName(pair ? run.spec.after : run.spec.y) + '</th>' + (pair ? '<th>差值</th>' : "") + '</tr></thead><tbody>' +
    run.rows.slice(0, 120).map((row) => '<tr><td>' + (available
      ? '<button type="button" class="quiet" data-kernel-row="' + row.sourceRow + '" data-table-id="' + esc(table.id) + '">' +
        esc((row.sourceRow + 1) + " · " + row.label) + '</button>' : esc((row.sourceRow + 1) + " · " + row.label)) +
      '</td><td>' + esc(shape(row.x)) + '</td><td>' + esc(shape(row.y)) + '</td>' +
      (pair ? '<td>' + (available && Number.isFinite(row.delta)
        ? '<button type="button" class="delta-source" data-kernel-row="' + row.sourceRow + '" data-table-id="' + esc(table.id) + '" aria-label="' +
          esc(row.label + " · 查看原始行") + '">' + esc((row.delta > 0 ? "+" : "") + row.delta + (run.spec.unit ? " " + run.spec.unit : "")) + '</button>'
        : esc(row.delta ?? "—")) + '</td>' : "") + '</tr>').join("") + '</tbody></table></div>' +
    '<p class="hint">' + run.rows.length + ' 行纳入 · ' + run.omitted.length + ' 行未纳入' +
    (run.rows.length > 120 ? " · 本页展示前 120 行" : "") + '</p>' +
    '</div><div data-result-page="audit" hidden>' +
    (run.omitted.length ? '<details class="mini" open><summary>未纳入的原始行</summary><ul>' +
      run.omitted.slice(0, 150).map((r) => '<li>第 ' + (r.sourceRow + 1) + ' 行 · ' + esc(r.reason) + '</li>').join("") + '</ul></details>' : "") +
    (!state.display?.readOnly ? '<div class="show-actions">' +
      (run.rows.length ? '<button type="button" data-register-kernel="' + esc(run.id) + '">登记结果</button>' : '') +
      (available ? '<button type="button" data-download-kernel="' + esc(run.id) + '">下载复现脚本（含使用的数据列）</button>' : '') +
      '<span role="status"></span></div>' : "") +
    '<details class="mini"><summary>运行记录</summary><p>' + esc(original?.name || "原件缺失") +
    ' · 数据表第 ' + run.source.revision + ' 版' + (available ? "" : " · 该版原始行当前不可定位") + '</p>' +
    '<p>数据指纹 <code>' + esc(run.source.hash) + '</code></p><p>脚本 <code>' + esc(run.scriptHash) +
    '</code></p><p>上下文 <code>' + esc(run.snapshot.hash) + '</code></p></details></div></section>';
}
