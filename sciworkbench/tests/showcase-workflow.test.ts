import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { createApp } from "../server.ts";
import { MemoryStore, type LocusState } from "../store.ts";
import { importImage, addManualOcr, protocolDraftFromAi, createProtocol, startExecution, confirmPreparation } from "../services/experiment.ts";
import { clearAiConfig, setAiConfig } from "../services/ai.ts";
import { makeRecordForm, recordFormExecution, saveRecordEntry } from "../services/record-form.ts";

const sample = JSON.parse(readFileSync(new URL("../../locus-site/demo-data/snapshot/state.json", import.meta.url), "utf8")) as LocusState;

test("执行表单绑定方案字段，校对时保留原图和 OCR 原样单位，重试不重复记账", async () => {
  const store = new MemoryStore();
  await store.save(sample);
  const app = await createApp(store);
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const endpoint = "http://127.0.0.1:" + (app.address() as AddressInfo).port;
  const post = async (path: string, body: unknown) => fetch(endpoint + path,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(7000) });
  const e = sample.executions[0], task = sample.analysisTasks[0];
  try {
    const r = await post("/api/executions/" + e.id + "/record-form", { useAi: false });
    assert.equal(r.status, 200);
    const { form } = await r.json();
    assert.equal(form.fields[0].label, "是否萌发");

    const kernel = await post("/api/analysis/tasks/" + task.id + "/kernel", {
      selection: { topicId: task.topicId, subquestionId: task.subquestionId, core: task.core, optional: task.optional },
    });
    // 运行环境未安装 Python 时，前端有同一条可解释的错误路径。
    if (kernel.status === 503) assert.match((await kernel.json()).error, /Python 内核不可用/);
    else {
      assert.equal(kernel.status, 200);
      const { run } = await kernel.json();
      assert.equal(run.rows.find((row) => row.sourceRow === 1)?.delta, 62);
      assert.equal(run.rows.find((row) => row.sourceRow === 2)?.y.kind, "lower");
      assert.equal(run.rows.find((row) => row.sourceRow === 0)?.x.value, null);
      assert.equal((await store.load()).analysisTasks[0].kernelRuns?.at(-1)?.id, run.id);
    }
    const invalid = await post("/api/analysis/tasks/" + task.id + "/kernel", { spec: { recipe: "series", tableId: "not_in_task" } });
    assert.equal(invalid.status, 422);

    const s = await store.load();
    const image = importImage(s, { name: "演示.png", topicId: e.topicId, dataUrl: "data:image/png;base64,iVBORw0KGgo=" });
    const draft = addManualOcr(image.state, image.asset.id, { rawText: "Germinated: yes", fields: { Germinated: "yes" } });
    const data = { entryId: "entry_repeatable", schemaHash: form.schemaHash, values: { [form.fields[0].id]: "yes" }, sampleId: s.samples[0].id,
      assetId: image.asset.id, ocrId: draft.ocr.id, ocrRevision: draft.ocr.revision, mapping: { [form.fields[0].id]: "Germinated" } };
    assert.throws(() => saveRecordEntry(draft.state, e.id, { ...data, values: { [form.fields[0].id]: "no" } }), /必须填写原因/);
    const saved = saveRecordEntry(draft.state, e.id, data);
    assert.equal(saved.entry.source?.hash, image.asset.hash);
    assert.equal(saved.state.ocrs[0].status, "confirmed");
    assert.equal(saveRecordEntry(saved.state, e.id, data).state, saved.state);
  } finally { await new Promise<void>((resolve) => app.close(() => resolve())); }
});

test("方案解析的结构化记录项随执行版本传到空白记录表单", () => {
  const topicId = sample.topics[0].id;
  const draft = protocolDraftFromAi({ protocol: {
    purpose: "比较两种材料的质量变化",
    steps: [{
      op: "称量",
      params: { "计划读数次数": "2" },
      observeEnd: "完成称量",
      recordFields: [
        { label: "实测质量", type: "number", unit: "g", aliases: ["称量值"], value: "999" },
        { label: "观测结果", type: "choice", options: ["读数稳定", "读数不稳"] },
        { label: "错误选项", type: "choice", options: ["单一状态"] },
      ],
    }],
  } }, sample.assets[0].id);
  const { state, protocol } = createProtocol(sample, { topicId, name: "称量", ...draft });
  const started = startExecution(state, { topicId, protocolId: protocol.id });
  const ready = confirmPreparation(started.state, started.execution.id);
  const execution = recordFormExecution(ready.state, started.execution.id);
  const form = makeRecordForm(execution.snapshot);
  assert.deepEqual(form.fields.map((f) => [f.label, f.type, f.unit]), [
    ["实测质量", "number", "g"], ["观测结果", "choice", ""],
  ]);
  assert.equal(form.fields[0].stepId, protocol.revisions[0].steps[0].id);
  assert.deepEqual(form.fields[0].aliases, ["称量值"]);
  assert.equal("value" in form.fields[0], false);
  assert.deepEqual(form.rows, []);
});

test("按方案生成后可重跑 AI，失败保留原稿且过期请求被拒绝", async () => {
  const store = new MemoryStore();
  await store.save(sample);
  const execution = sample.executions[0];
  const { snapshot } = recordFormExecution(sample, execution.id);
  const received: Array<{ role: string; content: string }> = [];
  let responseContent = "invalid";
  const ai = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    received.push(...JSON.parse(Buffer.concat(chunks).toString()).messages);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content: responseContent } }] }));
  });
  ai.listen(0, "127.0.0.1");
  await once(ai, "listening");
  setAiConfig({ baseUrl: "http://127.0.0.1:" + (ai.address() as AddressInfo).port, model: "field-test", key: "test" });
  const app = await createApp(store);
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const endpoint = "http://127.0.0.1:" + (app.address() as AddressInfo).port;
  const path = "/api/executions/" + execution.id + "/record-form";
  const post = (body: unknown) => fetch(endpoint + path, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(7000) });
  try {
    const planned = await post({ useAi: false, review: true, baseSchemaHash: null });
    assert.equal(planned.status, 200);
    const { form } = await planned.json();
    assert.equal(form.origin, "plan");
    const original = (await store.load()).executions[0].recordForm;
    const failed = await post({ useAi: true, review: true, baseSchemaHash: form.schemaHash });
    assert.equal(failed.ok, false);
    assert.deepEqual((await store.load()).executions[0].recordForm, original);
    responseContent = JSON.stringify({ fields: [{ label: "实际观察", type: "text", stepId: snapshot.steps.at(-1)!.id }] });
    const recognized = await post({ useAi: true, review: true, baseSchemaHash: form.schemaHash });
    assert.equal(recognized.status, 200);
    const { form: next } = await recognized.json();
    assert.equal(next.origin, "model");
    assert.equal(next.fields[0].label, "实际观察");
    assert.equal(next.reviewPending, true);
    assert.equal(next.model, "field-test");
    assert.equal(next.raw, responseContent);
    assert.match(received.find((m) => m.role === "system")?.content ?? "", /独立重复与同一样品的重复测量/);
    assert.equal((await post({ useAi: false, review: true, baseSchemaHash: form.schemaHash })).status, 409);
  } finally {
    clearAiConfig();
    await Promise.all([app, ai].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  }
});
