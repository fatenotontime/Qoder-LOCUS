import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createShowcaseApi } from "../showcase.js";
import { analysisRightHtml } from "../../../../sciworkbench/public/lib/pages/analysis.js";
import { visibleKernel } from "../../../../sciworkbench/public/lib/pages/kernel.js";

test("静态展示载入原样的模型回执和 Python 运行记录，同一操作在离线时只可查看记录", async () => {
  const data = new URL("../../../demo-data/snapshot/", import.meta.url);
  const seed = JSON.parse(readFileSync(new URL("state.json", data), "utf8"));
  const pack = JSON.parse(readFileSync(new URL("showcase.json", data), "utf8"));
  const base = { ...seed, display: { readOnly: true, mainTopicId: pack.topicId } };
  const api = await createShowcaseApi({ async getState() { return base; } }, "/demo-data", {
    fetchImpl: async () => Response.json(pack),
    storage: { getItem: () => JSON.stringify({ released: 2, status: "paused" }), setItem: () => {} },
  });
  const initial = await api.getState();
  assert.equal(initial.knowledge.extractionRuns.some((r) => r.id === pack.replay.run.id), false);
  assert.equal(initial.exercise.archiveOpen, false);
  assert.equal(initial.exercise.practiceCardIds.length, 2);
  for (const id of initial.exercise.practiceCardIds) {
    assert.ok(initial.cards.some((card) => card.id === id && card.audit === "unreviewed"));
  }
  await api.openKnowledgeArchive();
  const viewed = await api.getState();
  const extraction = viewed.knowledge.extractionRuns.find((r) => r.id === pack.replay.run.id);
  assert.equal(extraction.status, pack.replay.run.status);
  assert.deepEqual(extraction.chunks, pack.replay.run.chunks);
  assert.equal(api.knowledgeJob, undefined);
  assert.equal(api.pauseKnowledgeJob, undefined);
  assert.ok(pack.replay.run.chunks.flatMap((c) => c.receipt.cardIds).length > 10);
  assert.ok(pack.replay.batches.every((b) => b.cards.every((c) => viewed.cards.some((x) => x.id === c.id))));
  const task = initial.analysisTasks.find((t) => t.id === pack.analysis.taskId);
  const history = visibleKernel({ kernelTask: task.id }, task);
  assert.equal(history.id, pack.analysis.run.id);
  assert.deepEqual(history.rows, pack.analysis.run.rows);
  const offline = analysisRightHtml(initial, { taskId: task.id });
  assert.match(offline, /id="analysis-see-result">预览结果/);
  assert.doesNotMatch(offline, /id="kernel-run"/);
});

