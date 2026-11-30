import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { JsonFileStore, emptyState } from "../store.ts";
import { createTopic, createSubquestion, importMeasurements } from "../services/app.ts";
import { createProtocol, startExecution, confirmPreparation, createSample } from "../services/experiment.ts";
import { makeRecordForm, setRecordForm, saveRecordEntry } from "../services/record-form.ts";
import { createKnowledgeDataset, ensureArchived } from "../services/knowledge-base.ts";

const base = readFileSync("data/acceptance-darwin.json", "utf8");
let state = { ...JSON.parse(base), version: emptyState().version, knowledge: emptyState().knowledge };
state = createTopic(state, { name: "小重构隔离验收", researchQuestion: "验证实验三栏、样品位置与数据库表格" }).state;
const topicId = state.topics.at(-1).id;
state = createSubquestion(state, { topicId, question: "下界与缺测是否按原义显示？", kind: "declared" }).state;
const proto = createProtocol(state, { topicId, name: "海水浸泡复核", purpose: "验证跨栏搜索、固定版本与观察出处", conditions: ["海水"], criteria: "记录漂浮天数与干燥状态", steps: [
  { id: "soak", op: "海水浸泡", params: {}, observeEnd: "漂浮天数", durationMin: 90 },
  { id: "dry", op: "干燥处理", params: {}, observeEnd: "干燥状态", durationMin: 30 },
] });
state = proto.state;
const execution = startExecution(state, { topicId, protocolId: proto.protocol.id });
const confirmed = confirmPreparation(execution.state, execution.execution.id);
state = confirmed.state;
const form = makeRecordForm(confirmed.execution.preparation.snapshot, { fields: [
  { label: "漂浮天数", type: "text", unit: "天", stepId: "soak", aliases: ["天数"] },
  { label: "干燥状态", type: "choice", options: ["fresh", "dried"], stepId: "dry", aliases: ["状态"] },
] });
state = setRecordForm(state, confirmed.execution, form);
const sample = createSample(state, { topicId, executionId: execution.execution.id, shortName: "QA-01", displayName: "验收样品", amount: { value: "3", unit: "株" }, location: "冷库 A2" });
state = sample.state;
state = saveRecordEntry(state, execution.execution.id, { entryId: "entry_qa01", schemaHash: form.schemaHash, values: { [form.fields[0].id]: ">90" }, newSample: { shortName: "QA-02", location: "冷库 B3" } }).state;
const csv = "sample,float_days,dry_state\nQA-01,>90,\nQA-02,7,dried\n";
const imported = importMeasurements(state, { name: "qa-float.csv", csv, topicId, origin: "user" });
state = imported.state;
const table = state.tables.at(-1);
state = { ...state, tables: state.tables.map((item) => item.id === table.id ? { ...item, executionId: execution.execution.id } : item) };
const archived = ensureArchived(state, state.knowledge, "table", table.id);
if (!archived) throw new Error("数据表归档失败");
state = { ...state, knowledge: archived.knowledge };
const dataset = createKnowledgeDataset(state, { topicId, sourceRef: archived.ref, selection: { rowIndices: [0, 1], columnIndices: [0, 1, 2] }, columns: [
  { index: 0, originalName: "样品", type: "category", unit: null },
  { index: 1, originalName: "漂浮天数", type: "bound", unit: "天" },
  { index: 2, originalName: "干燥状态", type: "missing", unit: null },
], rowBindings: [{ rowIndex: 0 }, { rowIndex: 1 }], subquestionIds: [] });
state = dataset.state;
const largeCsv = ["sample,float_days", ...Array.from({ length: 501 }, (_, index) => `QA-${String(index + 1).padStart(3, "0")},${index + 1}`)].join("\n");
state = importMeasurements(state, { name: "qa-501-rows.csv", csv: largeCsv, topicId, origin: "user" }).state;
const largeTable = state.tables.at(-1);
state = { ...state, tables: state.tables.map((item) => item.id === largeTable.id ? { ...item, executionId: execution.execution.id } : item) };
const literatureTable = state.tables.find((item) => item.name === "darwin-flotation.csv");
if (!literatureTable) throw new Error("缺少达尔文文献重构表");
const literatureArchived = ensureArchived(state, state.knowledge, "table", literatureTable.id);
if (!literatureArchived) throw new Error("文献数据表归档失败");
state = { ...state, knowledge: literatureArchived.knowledge };
state = createKnowledgeDataset(state, { topicId: state.topics[0].id, sourceRef: literatureArchived.ref, selection: { rowIndices: [0, 1], columnIndices: [0, 1, 2, 3] }, columns: [
  { index: 0, originalName: "对象", type: "category", unit: null },
  { index: 1, originalName: "新鲜漂浮天数", type: "scalar", unit: "天" },
  { index: 2, originalName: "干燥漂浮天数", type: "scalar", unit: "天" },
  { index: 3, originalName: "浸后萌发", type: "category", unit: null },
], rowBindings: [{ rowIndex: 0 }, { rowIndex: 1 }], subquestionIds: [] }).state;
state = createTopic(state, { name: "空课题验收", researchQuestion: "验证空数据集状态" }).state;
const out = "data/acceptance-refactor.json";
if (!existsSync("data")) throw new Error("data 目录不存在");
await new JsonFileStore(out).save(state);
writeFileSync(out, JSON.stringify(state, null, 2));
console.log(`验收数据已生成：${out}`);
