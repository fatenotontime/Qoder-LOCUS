import { randomUUID } from "node:crypto";
import { contentHash, type ExecutionRecord, type LocusState, type ProtocolRevisionSnapshot, type ProtocolRecordField, type SampleRecord } from "../store.ts";
import { AppError, makeAsset } from "./app.ts";
import { instrumentCells, recordValue } from "../public/lib/record-source.js";
import { cleanRecordField, confirmOcr, createSample, effectiveSnapshot } from "./experiment.ts";

export interface RecordField extends ProtocolRecordField {
  readonly id: string;
  readonly stepId: string;
}

export interface RecordOutput {
  readonly id: string;
  readonly tableId: string;
  readonly contextId: string;
  readonly schemaHash: string;
  readonly at: string;
  readonly entryId: string;
  readonly rowCount: number;
  readonly description: string;
}

export interface RecordMappingRound {
  readonly at: string;
  readonly hint: string;
  readonly summary: string;
  readonly mapping?: Record<string, string>;
  readonly model: string;
  readonly raw: string;
}

export interface RecordForm {
  readonly schemaHash: string;
  readonly protocolHash: string;
  readonly fields: RecordField[];
  readonly origin: "plan" | "model";
  readonly model?: string;
  readonly raw?: string;
  readonly reviewPending?: boolean;
  readonly generationConditions?: string;
  readonly reviewedAt?: string;
  readonly proposedFields?: RecordField[];
  readonly sourceMode?: "notes" | "both" | "instrument";
  readonly suggestions?: string[];
  readonly mappingThreads?: Record<string, RecordMappingRound[]>;
  readonly revision?: number;
  readonly revisionReason?: string;
  readonly history?: RecordFormVersion[];
  readonly rows: RecordFormEntry[];
}

export type RecordFormVersion = Omit<RecordForm, "history">;

export interface RecordFormEntry {
  readonly id: string;
  readonly inputHash: string;
  readonly at: string;
  readonly sampleId: string;
  readonly sampleRevision: number;
  readonly values: Record<string, string>;
  readonly statuses?: Record<string, "unmeasured" | "not_applicable">;
  readonly observedAt?: string;
  readonly source?: {
    assetId: string;
    hash: string;
    ocrId?: string;
    ocrRevision?: number;
    mapping?: Record<string, string>;
    instrument?: { tableId?: string; tableRevision?: number; row?: number; reason?: string };
  };
}

function str(v: unknown, max = 500) { return typeof v === "string" ? v.trim().slice(0, max) : ""; }
function entries(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
}
export function recordFormExecution(state: LocusState, id: string) {
  const execution = state.executions.find((e) => e.id === id);
  if (!execution) throw new AppError(404, "执行记录不存在。");
  if (execution.phase === "preparing") throw new AppError(409, "请先确认本次执行的方案。");
  const snapshot = effectiveSnapshot(state, execution);
  if (!snapshot) throw new AppError(409, "本次执行的方案版本缺失。");
  return { execution, snapshot, protocolHash: contentHash(JSON.stringify(snapshot)) };
}

export function makeRecordForm(snapshot: ProtocolRevisionSnapshot, guess?: unknown, model?: string, raw?: string): RecordForm {
  const draft = entries(guess);
  const explicitFields = snapshot.steps.flatMap((step) => (step.recordFields ?? []).map((field) => ({ ...field, stepId: step.id })));
  const definedFields = snapshot.steps.flatMap((step) => {
    if (step.recordFields?.length) return [];
    const fromStep = step.observeEnd ? [{ label: step.observeEnd.replace(/^记录[：:\s]*/, ""), type: "text", stepId: step.id }] : [];
    const fromParams = Object.entries(step.params).filter(([name]) => /^记录[：:]?\s*/.test(name))
      .map(([name, unit]) => ({ label: name.replace(/^记录[：:\s]*/, ""), unit, type: unit ? "number" : "text", stepId: step.id }));
    return [...fromStep, ...fromParams];
  });
  const observationStep = snapshot.steps.findLast((step) => step.observeEnd) ?? snapshot.steps.at(-1);
  const criterion = snapshot.criteria.split(/[；;。]/)[0].trim();
  const criteriaFields = observationStep && /^记录/.test(criterion) ? criterion.replace(/^记录[：:\s]*/, "")
    .split(/以及|与|、/).map((label) => label.trim()).filter(Boolean)
    .map((label) => ({ label, type: "text", stepId: observationStep.id })) : [];
  const options = Array.isArray(draft.fields) ? draft.fields : [...explicitFields, ...definedFields, ...(explicitFields.length ? [] : criteriaFields)];
  const seen = new Set<string>();
  const fields = options.slice(0, 20).flatMap((candidate, index) => {
    const source = entries(candidate);
    const field = cleanRecordField(source);
    const stepId = str(source.stepId, 90);
    if (!field || !snapshot.steps.some((step) => step.id === stepId)) return [];
    const normalized = field.label.replace(/^(?:浸后|取出后)/, "");
    if (seen.has(normalized)) return [];
    seen.add(normalized);
    return [{ ...field, id: "field_" + (index + 1), stepId }];
  });
  if (!fields.length) throw new AppError(422, "这份方案还没有可识别的记录项。可补观察终点、在步骤参数写「记录：字段名」，或使用已配置的模型提出草稿。");
  const protocolHash = contentHash(JSON.stringify(snapshot));
  const sourceMode = draft.sourceMode === "notes" || draft.sourceMode === "instrument" || draft.sourceMode === "both" ? draft.sourceMode : undefined;
  const suggestions = (Array.isArray(draft.suggestions) ? draft.suggestions : []).map((note) => str(note, 200)).filter(Boolean).slice(0, 4);
  return { sourceMode, suggestions, schemaHash: contentHash(JSON.stringify([protocolHash, fields, sourceMode])), protocolHash, fields, origin: model ? "model" : "plan", model, raw, rows: [] };
}

export function setRecordForm(state: LocusState, execution: ExecutionRecord, draft: RecordForm, revisionReason?: string) {
  const prior = execution.recordForm;
  if (prior?.rows.length && !revisionReason?.trim()) throw new AppError(409, "已有正式记录，填写原因后可新建字段版本。");
  let form = draft;
  if (prior) {
    const { history = [], ...active } = prior;
    if (active.rows.length || active.reviewedAt) {
      const revision = (active.revision ?? 1) + 1;
      form = { ...draft, revision, revisionReason, history: [...history, { ...active, revision: revision - 1 }],
        schemaHash: contentHash(JSON.stringify([draft.schemaHash, revision])) };
    } else if (history.length) {
      form = { ...draft, revision: active.revision, revisionReason: revisionReason ?? active.revisionReason, history,
        schemaHash: contentHash(JSON.stringify([draft.schemaHash, active.revision])) };
    }
  }
  return { state: { ...state, executions: state.executions.map((e) => e.id === execution.id ? { ...e, recordForm: form, proposedRecordForm: undefined } : e) }, form };
}

export function saveRecordEntry(state: LocusState, executionId: string, input: Record<string, unknown>, emitOutput = true) {
  const { execution, protocolHash } = recordFormExecution(state, executionId);
  const form = execution.recordForm;
  if (!form || form.schemaHash !== input.schemaHash || protocolHash !== form.protocolHash) throw new AppError(409, "表单或所引用的方案已变化，请核对新版。");
  if (form.reviewPending) throw new AppError(409, "请先核对并确认记录字段。");
  const id = str(input.entryId, 90);
  if (!/^entry_[a-z0-9-]+$/i.test(id)) throw new AppError(422, "本次录入缺少标识。");
  const inputHash = contentHash(JSON.stringify(input));
  const prior = form.rows.find((r) => r.id === id);
  if (prior) {
    if (prior.inputHash !== inputHash) throw new AppError(409, "此录入已保存。如需新增，请另起一条。");
    return { state, entry: prior, output: execution.recordOutputs?.find((output) => output.entryId === prior.id) };
  }

  const requested = entries(input.values);
  if (Object.keys(requested).some((field) => !form.fields.some((f) => f.id === field))) throw new AppError(422, "包含当前表单之外的字段。");
  const values = Object.fromEntries(form.fields.map((field) => {
    const clean = str(requested[field.id]);
    if (clean && field.type === "choice" && !field.options.includes(clean)) throw new AppError(422, "请核对选项「" + field.label + "」。");
    if (clean && field.type === "number" && (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(clean) || !Number.isFinite(Number(clean)))) {
      throw new AppError(422, "「" + field.label + "」需要数字，单位以表单为准。");
    }
    return [field.id, clean];
  }));
  const statuses: NonNullable<RecordFormEntry["statuses"]> = {};
  for (const [fieldId, status] of Object.entries(entries(input.statuses))) {
    if (!Object.hasOwn(values, fieldId) || values[fieldId] || (status !== "unmeasured" && status !== "not_applicable")) {
      throw new AppError(422, "缺测状态须关联没有读数的有效字段。");
    }
    statuses[fieldId] = status;
  }
  if (!Object.values(values).some(Boolean) && !Object.keys(statuses).length) throw new AppError(422, "请填入观察值或标明缺测状态。");
  const observedAt = str(input.observedAt, 80);
  if (observedAt && (!/^\d{4}-\d{2}-\d{2}T/.test(observedAt) || !Number.isFinite(Date.parse(observedAt)) ||
    !/(Z|[+-]\d{2}:\d{2})$/.test(observedAt))) throw new AppError(422, "观测时间须包含日期、时间和时区。");

  let next = state, sample: SampleRecord | undefined;
  if (input.sampleId) {
    sample = state.samples.find((s) => s.id === input.sampleId && s.topicId === execution.topicId);
    if (!sample) throw new AppError(422, "请选本课题的样品。");
    if (typeof input.sampleRevision === "number" && sample.states.at(-1)?.revision !== input.sampleRevision) throw new AppError(409, "样品状态已变化，请刷新后核对。");
  } else {
    const newSample = entries(input.newSample);
    const created = createSample(next, { topicId: execution.topicId, executionId, shortName: str(newSample.shortName, 36), displayName: str(newSample.name, 90),
      amount: { value: str(newSample.amount, 50) || "未记录", unit: str(newSample.unit, 24) }, note: str(newSample.note), location: str(newSample.location, 90) });
    next = created.state; sample = created.sample;
  }
  let source: RecordFormEntry["source"];
  const assetId = str(input.assetId);
  if (input.instrumentSource) {
    const selected = entries(input.instrumentSource);
    const asset = state.assets.find((a) => a.id === selected.assetId && a.kind === "measurement" && a.topicId === execution.topicId);
    if (!asset || asset.hash !== selected.hash) throw new AppError(409, "仪器原件已变化，请重新核对。");
    const table = selected.tableId ? state.tables.find((t) =>
      t.id === selected.tableId && t.assetId === asset.id && t.executionId === execution.id) : undefined;
    const row = Number(selected.row);
    if (selected.tableId && (!table || table.revision !== selected.tableRevision ||
      !Number.isInteger(row) || row < 0 || row >= table.rows.length)) {
      throw new AppError(409, "原表行或版本已变化，请重新核对。");
    }
    if (!table && asset.executionId !== execution.id) throw new AppError(422, "仪器文本未归入本次执行。");
    const cells = new Map(instrumentCells(asset, table, row).map((cell) => [cell.key, cell]));
    const picked = entries(input.mapping);
    const mapping: Record<string, string> = {};
    const reason = str(input.reason);
    for (const field of form.fields) {
      const key = picked[field.id];
      if (key == null) continue;
      const cell = typeof key === "string" ? cells.get(key) : undefined;
      if (!cell || !values[field.id]) throw new AppError(422, "请核对所选原始字段与录入值。");
      if (recordValue(field, cell.raw) !== values[field.id] && !reason) {
        throw new AppError(422, "修改识别值需要填写核对依据。");
      }
      mapping[field.id] = cell.key;
    }
    if (!Object.keys(mapping).length) throw new AppError(422, "请选择至少一项可回查的仪器数据。");
    source = { assetId: asset.id, hash: asset.hash, mapping, instrument: table
      ? { tableId: table.id, tableRevision: table.revision, row, reason: reason || undefined }
      : { reason: reason || undefined } };
  } else if (assetId) {
    const asset = state.assets.find((a) => a.id === assetId && a.kind === "image" && a.topicId === execution.topicId);
    if (!asset) throw new AppError(422, "原图不属于本课题。");
    source = { assetId, hash: asset.hash };
    if (input.ocrId) {
      const ocr = state.ocrs.find((o) => o.id === input.ocrId && o.assetId === assetId);
      if (!ocr || ocr.revision !== input.ocrRevision) throw new AppError(409, "识别稿已变化，请重新核对原图。");
      const mapping = Object.fromEntries(form.fields.flatMap((f) => {
        const key = entries(input.mapping)[f.id];
        return typeof key === "string" && Object.hasOwn(ocr.fields, key) ? [[f.id, key]] : [];
      }));
      const patched = { ...ocr.fields };
      for (const [id, key] of Object.entries(mapping)) {
        const field = form.fields.find((f) => f.id === id)!;
        const original = patched[key].trim();
        const normalized = field.unit && original.endsWith(field.unit)
          ? original.slice(0, -field.unit.length).trim() : original;
        const asChoice = (raw: string) => ({ "是": "yes", "否": "no", "新鲜": "fresh", "干燥": "dried" }[raw] ?? raw).toLowerCase();
        const same = field.type === "choice" ? asChoice(normalized) === asChoice(values[id]) : normalized === values[id];
        if (!same) patched[key] = values[id] && field.unit ? values[id] + " " + field.unit : values[id];
      }
      const confirmed = confirmOcr(next, ocr.id, { fields: patched, reason: str(input.reason) || undefined });
      next = confirmed.state;
      source = { ...source, ocrId: ocr.id, ocrRevision: confirmed.ocr.revision, mapping };
    }
  }
  const at = new Date().toISOString();
  const entry: RecordFormEntry = { id, inputHash, at, sampleId: sample.id, sampleRevision: sample.states.at(-1)?.revision ?? 1, values,
    ...(Object.keys(statuses).length && { statuses }), ...(observedAt && { observedAt }), source };
  const confirmed = { ...form, rows: [...form.rows, entry] };
  if (!emitOutput) {
    const updated = { ...execution, updatedAt: at, recordForm: confirmed };
    return { state: { ...next, executions: next.executions.map((e) => e.id === executionId ? updated : e) }, entry, output: undefined };
  }
  const { output, table, assets } = assembleRecordOutput(next, execution, confirmed, entry, at);
  const updated: ExecutionRecord = { ...execution, updatedAt: at, recordForm: confirmed, recordOutputs: [...(execution.recordOutputs ?? []), output] };
  return { state: { ...next, assets: [...next.assets, ...assets], tables: [...next.tables, table],
    executions: next.executions.map((e) => e.id === executionId ? updated : e) }, entry, output };
}


export function saveInstrumentBatch(state: LocusState, executionId: string, input: Record<string, unknown>) {
  const { execution } = recordFormExecution(state, executionId);
  const form = execution.recordForm;
  if (!form || form.reviewPending || form.schemaHash !== input.schemaHash) throw new AppError(409, "表单已改版，请重新核对。");
  if (form.sourceMode === "notes") throw new AppError(422, "本次表单仅使用手写记录。");
  const table = state.tables.find((item) => item.id === input.tableId && item.executionId === executionId);
  if (!table || table.revision !== input.tableRevision || execution.recordOutputs?.some((output) => output.tableId === table.id)) throw new AppError(409, "原表不存在或已改版。");
  if (!table.rows.length || table.rows.length > 100) throw new AppError(422, "一次可确认 1 至 100 行原表，较大的文件可分表上传。");
  const original = state.assets.find((asset) => asset.id === table.assetId && asset.hash === input.assetHash);
  if (!original) throw new AppError(409, "原件已变化，请重新选择。");
  const selected = entries(input.mapping);
  if (Object.keys(selected).some((key) => !form.fields.some((field) => field.id === key))) throw new AppError(422, "映射包含未知字段。");
  const mapping = form.fields.flatMap((field) => {
    const pos = selected[field.id];
    if (pos === undefined || pos === "") return [];
    const col = Number(pos);
    if (!Number.isInteger(col) || col < 0 || col >= table.columns.length) throw new AppError(422, "映射包含未知列。");
    return [{ field, col }];
  });
  if (!mapping.length || new Set(mapping.map(({ col }) => col)).size !== mapping.length) throw new AppError(422, "请将不同原表列对应到记录字段。");
  const existingRows = new Set(form.rows.filter((row) => row.source?.instrument?.tableId === table.id &&
    row.source?.instrument?.tableRevision === table.revision).map((row) => row.source!.instrument!.row));
  const candidates = table.rows.map((raw, index) => ({ raw, index })).filter(({ raw, index }) =>
    !existingRows.has(index) && mapping.some(({ col }) => raw[col]?.trim()));
  if (!candidates.length && existingRows.size) return { state, output: execution.recordOutputs?.at(-1), saved: 0 };
  if (!candidates.length) throw new AppError(422, "选定列没有可确认的原值。");
  let next = state;
  let sampleId = typeof input.sampleId === "string" ? input.sampleId : undefined;
  let output: RecordOutput | undefined;
  for (const [i, { raw, index }] of candidates.entries()) {
    const values: Record<string,string> = {};
    const statuses: Record<string,string> = {};
    const rowMapping: Record<string,string> = {};
    for (const { field, col } of mapping) {
      const cell = raw[col]?.trim() ?? "";
      if (!cell) { statuses[field.id] = "unmeasured"; continue; }
      const value = recordValue(field, cell);
      if (!value) throw new AppError(422, "第 " + (index + 1) + " 行的「" + field.label + "」不符合表单选项。");
      values[field.id] = value;
      rowMapping[field.id] = String(col);
    }
    const entryId = "entry_" + contentHash(JSON.stringify([form.schemaHash, table.id, table.revision, index])).slice(0,32);
    const result = saveRecordEntry(next, executionId, {
      entryId, schemaHash: form.schemaHash, sampleId, newSample: input.newSample, values, statuses, mapping: rowMapping,
      instrumentSource: { assetId: original.id, hash: original.hash, tableId: table.id, tableRevision: table.revision, row: index },
    }, i === candidates.length - 1);
    next = result.state;
    sampleId ??= result.entry.sampleId;
    output = result.output;
  }
  return { state: next, output, saved: candidates.length };
}

const csvCell = (value: string) => '"' + value.replace(/"/g, '""') + '"';

function assembleRecordOutput(state: LocusState, execution: ExecutionRecord, form: RecordForm, entry: RecordFormEntry, at: string) {
  const protocol = state.protocols.find((p) => p.id === execution.protocolId);
  const title = protocol?.name || "实验记录";
  const suffix = (execution.recordOutputs?.length ?? 0) + 1;
  const name = title + " · 记录数据 " + suffix;
  const pairKeys = ["批次", "重复", "观测时间"].map((label) => form.fields.find((field) => field.label === label)?.id);
  const hasPairKey = pairKeys.every(Boolean);
  const columns = ["样品", "观测时间", ...form.fields.map((field) => field.id + " " + field.label), ...(hasPairKey ? ["配对标识"] : [])];
  const rows = form.rows.map((row) => [
    state.samples.find((sample) => sample.id === row.sampleId)?.shortName || row.sampleId,
    row.observedAt || "",
    ...form.fields.map((field) => row.values[field.id] ?? ""),
    ...(hasPairKey ? [pairKeys.every((key) => row.values[key!]) ?
      row.values[pairKeys[0]!] + " / R" + row.values[pairKeys[1]!] + " / " + row.values[pairKeys[2]!] + " 秒" : ""] : []),
  ]);
  const tableAsset = { ...makeAsset("measurement", name + ".csv", [columns, ...rows].map((row) => row.map(csvCell).join(",")).join("\n") + "\n",
    execution.topicId), executionId: execution.id };
  const tableId = "tbl_" + randomUUID();
  const natureId = form.fields.find((field) => field.label === "资料性质")?.id;
  const simulated = Boolean(natureId && form.rows.every((row) => /^教学模拟$|^模拟样本$/.test(row.values[natureId] ?? "")));
  const description = [effectiveSnapshot(state, execution)?.purpose || "研究目的未记录",
    "包含 " + rows.length + " 条人工确认的观察", execution.origin === "reconstructed" ? "文献重构" : simulated ? "教学模拟" : "实验执行记录"].join("。");
  const context = { format: "locus-record-context/1", description, executionId: execution.id, protocolId: execution.protocolId,
    protocolRevision: execution.protocolRevision, protocolHash: form.protocolHash, schemaHash: form.schemaHash, tableId,
    origin: execution.origin || "user", fields: form.fields, entries: form.rows };
  const info = makeAsset("result", name + "-context.json", JSON.stringify(context, null, 2), execution.topicId);
  const table: LocusState["tables"][number] = { executionId: execution.id, id: tableId, assetId: tableAsset.id,
    name: tableAsset.name, columns, rows, columnMeta: columns.map((originalName, index) => ({
      name: originalName, unit: form.fields[index - 2]?.unit || "", decision: "confirm" as const,
    })), note: description,
    revision: 1, history: [], createdAt: at, updatedAt: at, origin: execution.origin };
  const output: RecordOutput = { id: "record_output_" + randomUUID(), tableId, contextId: info.id, schemaHash: form.schemaHash,
    at, entryId: entry.id, rowCount: rows.length, description };
  return { output, table, assets: [tableAsset, info] };
}

export function recordMappingInput(state: LocusState, executionId: string, input: Record<string, unknown>) {
  const { execution, snapshot } = recordFormExecution(state, executionId);
  const form = execution.recordForm;
  if (!form || form.reviewPending || input.schemaHash !== form.schemaHash) throw new AppError(409, "请先确认当前记录表单。");
  const asset = state.assets.find((item) => item.id === input.assetId && item.topicId === execution.topicId);
  if (!asset || !["image", "measurement"].includes(asset.kind)) throw new AppError(404, "找不到当前记录的原件。");
  const table = input.tableId ? state.tables.find((item) => item.id === input.tableId && item.assetId === asset.id && item.executionId === execution.id) : undefined;
  const ocr = asset.kind === "image" ? state.ocrs.find((item) => item.id === input.ocrId && item.assetId === asset.id) : undefined;
  const row = Number(input.row ?? 0);
  if (input.tableId && (!table || table.revision !== input.tableRevision || !Number.isInteger(row) || row < 0 || row >= table.rows.length)) {
    throw new AppError(409, "目前选择的原表行已变化。");
  }
  if (asset.kind === "image" && (!ocr || ocr.revision !== input.ocrRevision)) throw new AppError(409, "请先读取当前原图的识别稿。");
  if (asset.kind === "measurement" && !table && asset.executionId !== execution.id) throw new AppError(422, "请选择本次执行的仪器文件。");
  const cells = (ocr ? Object.entries(ocr.fields).map(([key, raw]) => ({ key, label: key, raw })) : instrumentCells(asset, table, row)).slice(0, 120);
  const key = contentHash(JSON.stringify([form.schemaHash, asset.id, asset.hash, ocr?.id, ocr?.revision, table?.id, table?.revision, row]));
  const history = form.mappingThreads?.[key] ?? [];
  const hint = str(input.hint, 500);
  if (history.length >= 8) throw new AppError(409, "此原件已完成八轮核对，仍可直接人工填写确认。");
  return { execution, form, snapshot, asset, cells, key, history, hint };
}

export function acceptRecordMapping(state: LocusState, target: ReturnType<typeof recordMappingInput>, modelValue: unknown, model: string, raw: string) {
  const execution = state.executions.find((entry) => entry.id === target.execution.id);
  const form = execution?.recordForm;
  if (!execution || !form || form.schemaHash !== target.form.schemaHash ||
    (form.mappingThreads?.[target.key]?.length ?? 0) !== target.history.length) throw new AppError(409, "识别期间记录或对话已经更新。");
  const object = entries(modelValue);
  const cells = new Map(target.cells.map((item) => [item.key, item]));
  const mapping: Record<string, string> = {};
  const values: Record<string, string> = {};
  for (const field of form.fields) {
    const key = entries(object.mapping)[field.id];
    const cell = typeof key === "string" ? cells.get(key) : undefined;
    const value = cell && recordValue(field, cell.raw);
    if (cell && value && value !== "?") { values[field.id] = value; mapping[field.id] = cell.key; }
  }
  const summary = str(object.question, 400) || (Object.keys(mapping).length ? "已提出对应关系，请对照原件。" : "这份原件尚未找到可确认的字段，请补充对应提示。");
  const round = { at: new Date().toISOString(), hint: target.hint, summary, mapping, model, raw };
  const history = [...target.history, round];
  const updated = { ...execution, recordForm: { ...form, mappingThreads: { ...form.mappingThreads, [target.key]: history } } };
  return { values, mapping, summary, history: history.map(({ hint, summary }) => ({hint, summary})),
    state: { ...state, executions: state.executions.map((entry) => entry.id === execution.id ? updated : entry) } };
}
