import test from "node:test";
import assert from "node:assert/strict";
import { emptyState } from "../store.ts";
import { addSampleState, createSample } from "../services/experiment.ts";
import { createTopic, importMeasurements } from "../services/app.ts";
import { createKnowledgeDataset, ensureArchived } from "../services/knowledge-base.ts";
import {
  executionObservations, experimentColumns, filterExperimentColumns, latestSampleState,
} from "../public/lib/pages/experiment-overview.js";
import { managementHtml } from "../public/lib/pages/management.js";
import { datasetCellDisplay, databaseColumns, databaseRows, datasetOriginHtml, rowDetailHtml } from "../public/lib/pages/database-browser.js";

const ISO = "2026-11-28T08:00:00.000Z";
const snapshot = {
  revision: 2, at: ISO, reason: "修订", purpose: "比较海水浸泡后的漂浮情况",
  inputs: [], conditions: ["海水"], criteria: "漂浮天数大于 90 天；干燥状态已记录", unknowns: [], sourceFragments: [],
  steps: [{ id: "step-soak", op: "浸泡", params: {}, note: "", durationMin: 60, estimated: false, durationSource: "fixed", amount: null, ratePerMin: null, slackMin: null, branch: null, branchFrom: null, mergeInto: null, observeEnd: "漂浮天数" }],
};
const protocol = { id: "proto-1", topicId: "topic-1", name: "海水浸泡方案", sourceKind: "user", revision: 2, revisions: [snapshot], createdAt: ISO, updatedAt: ISO };
const execution = {
  id: "exec-1", topicId: "topic-1", protocolId: "proto-1", protocolRevision: 2, phase: "recording", status: "active", events: [], createdAt: ISO, updatedAt: ISO,
  recordForm: {
    schemaHash: "schema", protocolHash: "hash", origin: "plan", fields: [
      { id: "field-days", label: "漂浮天数", type: "text", unit: "天", options: [], stepId: "step-soak", aliases: [] },
      { id: "field-state", label: "干燥状态", type: "choice", unit: "", options: ["fresh", "dried"], stepId: "step-soak", aliases: [] },
    ],
    rows: [{ id: "entry-1", inputHash: "input", at: ISO, sampleId: "sample-1", sampleRevision: 1, values: { "field-days": ">90" }, source: { assetId: "asset-1", hash: "h" } }],
  },
};
const sample = {
  id: "sample-1", topicId: "topic-1", executionId: "exec-1", shortName: "SEA-94", displayName: "种子组", origin: "user", createdAt: ISO,
  states: [{ revision: 1, at: ISO, amount: { value: "94", unit: "株", estimated: false }, handling: "", use: "", note: "" }],
};
const state = { ...emptyState(), topics: [{ id: "topic-1", name: "海水课题", researchQuestion: "?" }], protocols: [protocol], executions: [execution], samples: [sample] };
const ui = { topicId: "topic-1", nav: "experiment" };

test("记录关键观察优先方案判据，保留下界、单位和出处，缺读数显示待补", () => {
  const observations = executionObservations(state, execution);
  assert.equal(observations[0].label, "漂浮天数");
  assert.equal(observations[0].value, ">90");
  assert.equal(observations[0].unit, "天");
  assert.equal(observations[0].status, "confirmed");
  assert.equal(observations[0].source.kind, "protocol-step");
  assert.equal(observations[0].rowId, "entry-1");
  assert.equal(observations[1].status, "pending");
});

test("跨栏搜索覆盖方案用途、记录状态和样品位置，并保留各自数量", () => {
  const columns = experimentColumns(state, ui);
  assert.equal(filterExperimentColumns(columns, "海水").protocol.length, 1);
  assert.equal(filterExperimentColumns(columns, "进行中").record.length, 1);
  assert.equal(filterExperimentColumns(columns, "冷库").sample.length, 0);
  const moved = { ...state, samples: [{ ...sample, states: [{ ...sample.states[0], location: "冷库 A2" }] }] };
  const filtered = filterExperimentColumns(experimentColumns(moved, ui), "冷库");
  assert.equal(filtered.protocol.length, 0);
  assert.equal(filtered.record.length, 0);
  assert.equal(filtered.sample.length, 1);
});

test("旧样品位置显示未填写，实验管理组件预留四个素材槽位", () => {
  assert.equal(latestSampleState(sample).location, undefined);
  const columns = experimentColumns(state, ui);
  assert.equal(columns.sample[0].location, "未填写");
  const html = managementHtml(state, ui);
  for (const slot of ["protocol", "record", "sample", "search"]) assert.ok(html.includes(`data-asset-slot="${slot}"`));
  assert.ok(html.includes('href="#/protocol/proto-1"'));
  assert.ok(html.includes('href="#/record/exec-1"'));
  assert.ok(html.includes("观察出处"));
});

test("样品位置随状态追加保存，旧状态不被回填或覆盖", () => {
  const created = createSample(state, { topicId: "topic-1", executionId: "exec-1", shortName: "S2", amount: { value: "5", unit: "mL" }, location: "冷库 A1" });
  assert.equal(created.sample.states[0].location, "冷库 A1");
  const moved = addSampleState(created.state, created.sample.id, { amount: { value: "2", unit: "mL" }, handling: "分样", location: "冷库 B3" });
  assert.equal(moved.sample.states.length, 2);
  assert.equal(moved.sample.states[0].location, "冷库 A1");
  assert.equal(moved.sample.states[1].location, "冷库 B3");
});

test("数据库表格保留原值、下界、缺测、固定版本与执行来源", () => {
  const response = {
    sourceRef: { kind: "table", id: "table-1", version: "r:2", contentHash: "hash" },
    columns: [
      { index: 0, originalName: "漂浮天数", type: "scalar", unit: "天", review: { status: "pending" } },
      { index: 1, originalName: "测值", type: "missing", unit: null, review: { status: "needs_info" } },
    ],
    rows: [{ rowIndex: 0, cells: [{ columnIndex: 0, raw: ">90", type: "scalar", unit: "天" }, { columnIndex: 1, raw: null, type: "missing", unit: null }], binding: { rowIndex: 0, group: "海水组" } }],
    unknowns: [],
  };
  assert.equal(datasetCellDisplay(response.rows[0].cells[0]), ">90");
  assert.equal(datasetCellDisplay({ raw: "dried", type: "missing" }), "dried");
  assert.match(datasetCellDisplay(response.rows[0].cells[1]), /^缺失/);
  const data = databaseRows(response);
  assert.equal(data[0].cell_0, ">90");
  assert.equal(data[0].__rowIndex, 0);
  assert.equal(databaseColumns(response)[1].field, "cell_0");
  const table = { id: "table-1", name: "漂浮记录", revision: 2, origin: "user", executionId: "exec-1", assetId: "asset-1" };
  const sourceState = { ...state, tables: [table], assets: [{ id: "asset-1", originalId: "orig-1" }] };
  const dataset = { revision: 2, payload: { sourceRef: response.sourceRef } };
  const origin = datasetOriginHtml(sourceState, dataset, response, { originalUrl: (id) => `/api/originals/${id}` });
  assert.ok(origin.includes("r:2") && origin.includes("exec-1") && origin.includes("/api/originals/orig-1"));
  const detail = rowDetailHtml(response.rows[0], response.columns, sourceState);
  assert.ok(detail.includes("&gt;90") && detail.includes("缺失（未记录）") && detail.includes("海水组"));
});

test("文献重构表保留论文与文本原件入口，不伪造执行或运行", () => {
  const sourceRef = { kind: "table", id: "table-lit", version: "r:1", contentHash: "hash" };
  const sourceState = {
    ...state,
    tables: [{ id: "table-lit", name: "文献漂浮记录", revision: 1, origin: "reconstructed", assetId: "asset-lit" }],
    assets: [{ id: "asset-lit" }],
    attachments: [{ id: "att-lit", paperId: "paper-lit", assetId: "asset-lit" }],
    papers: [{ id: "paper-lit", title: "物种起源" }],
  };
  const html = datasetOriginHtml(sourceState, { payload: { sourceRef } }, { sourceRef }, {
    originalUrl: (id) => `/api/originals/${id}`, openPaper: true,
  });
  assert.ok(html.includes("文本原件"));
  assert.ok(html.includes('data-db-source="paper"'));
  assert.ok(html.includes("历史文献重构，非本地实测"));
  assert.ok(html.includes("未登记执行或运行引用"));
});

test("数据集登记拒绝超过 500 行，不产生部分入库", () => {
  let current = createTopic(emptyState(), { name: "边界课题", researchQuestion: "验证 500 行上限" }).state;
  const csv = ["sample,value", ...Array.from({ length: 501 }, (_, index) => `S${index},${index}`)].join("\n");
  current = importMeasurements(current, { name: "501.csv", csv, topicId: current.topics[0].id }).state;
  const table = current.tables[0];
  const archived = ensureArchived(current, current.knowledge, "table", table.id);
  assert.ok(archived);
  current = { ...current, knowledge: archived.knowledge };
  assert.throws(() => createKnowledgeDataset(current, {
    topicId: current.topics[0].id, sourceRef: archived.ref,
    selection: { rowIndices: Array.from({ length: 501 }, (_, index) => index), columnIndices: [0, 1] },
    columns: [{ index: 0, originalName: "样品", type: "category", unit: null }, { index: 1, originalName: "测值", type: "scalar", unit: null }],
    rowBindings: Array.from({ length: 501 }, (_, rowIndex) => ({ rowIndex })), unknowns: [], subquestionIds: [],
  }), /上限 500/);
  assert.equal(current.knowledge.datasets.length, 0);
});
