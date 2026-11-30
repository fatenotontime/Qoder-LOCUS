import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";

const base = process.env.LOCUS_ACCEPTANCE_URL ?? "http://127.0.0.1:5217";
const playwrightModule = process.env.PLAYWRIGHT_MODULE ?? "file:///C:/Users/PC/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";
const { chromium } = await import(playwrightModule);
const profile = "F:/Qoder dev competition/sciworkbench/.acceptance-edge-profile";
mkdirSync(profile, { recursive: true });
const context = await chromium.launchPersistentContext(profile, {
  channel: "msedge", headless: true, viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage();
const errors = [];
const externalRequests = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
page.on("request", (request) => { if (!request.url().startsWith(base)) externalRequests.push(request.url()); });
const results = {};
const apiState = async () => (await page.request.get(`${base}/api/state`)).json();
const waitRows = async (count) => page.waitForFunction((expected) => document.querySelectorAll(".tabulator-row").length === expected, count);

try {
  const initial = await apiState();
  const qaTopic = initial.topics.find((topic) => topic.name === "小重构隔离验收");
  const literatureTopic = initial.topics.find((topic) => topic.name.startsWith("种子经海水"));
  const emptyTopic = initial.topics.find((topic) => topic.name === "空课题验收");
  assert.ok(qaTopic && literatureTopic && emptyTopic);

  await page.goto(`${base}/previews/workbench-refactor.html?view=experiment&topicId=${qaTopic.id}`);
  await page.setViewportSize({ width: 700, height: 900 });
  await page.locator("[data-experiment-tab=record]").click();
  const recordText = await page.locator("[data-experiment-list=record]").innerText();
  assert.match(recordText, />90天/);
  assert.match(recordText, /待补/);
  await page.locator(".experiment-sources summary").click();
  const sourceText = await page.locator(".experiment-sources").innerText();
  assert.match(sourceText, /方案 第1版/);
  assert.match(sourceText, /执行 exec_/);
  await page.locator("[data-experiment-tab=sample]").click();
  assert.match(await page.locator("[data-experiment-list=sample]").innerText(), /冷库 A2/);
  await page.locator("[data-experiment-search]").fill("冷库 A2");
  assert.deepEqual(await page.locator("[data-experiment-tab] span").allTextContents(), ["0", "0", "1"]);
  await page.locator("[data-experiment-search]").fill("");
  const sampleHref = await page.locator('[data-experiment-open="sample"]').first().getAttribute("href");
  assert.match(sampleHref, /#\/record\/exec_/);
  await page.reload();
  await page.locator("[data-experiment-tab=sample]").click();
  assert.match(await page.locator("[data-experiment-list=sample]").innerText(), /冷库 A2/);
  results.experiment = "三栏切换、跨栏搜索、>90、待补、观察出处、样品位置刷新与来源深链通过";

  await page.goto(`${base}/previews/workbench-refactor.html?view=database&topicId=${qaTopic.id}`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await waitRows(2);
  const cells = await page.locator(".tabulator-cell").allTextContents();
  assert.ok(cells.includes(">90"));
  assert.ok(cells.includes("缺失（未记录）"));
  assert.ok(cells.includes("dried"));
  await page.getByRole("gridcell", { name: ">90", exact: true }).click();
  assert.match(await page.locator("[data-db-inspector]").innerText(), /原值\n>90/);
  await page.locator("[data-db-open-row]").click();
  assert.match(await page.locator("[data-db-row-detail]").innerText(), /原表行\n第 1 行/);
  await page.locator("[data-db-search]").fill("QA-02");
  await waitRows(1);
  assert.match(await page.locator(".tabulator-tableholder").innerText(), /dried/);
  await page.locator("[data-db-search]").fill("");
  await waitRows(2);
  await page.locator("select[data-db-origin]").selectOption("execution");
  await waitRows(2);
  await page.locator("select[data-db-origin]").selectOption("missing");
  await page.waitForFunction(() => document.querySelector("[data-db-page-label]")?.textContent.includes("共 0 行"));
  await page.locator("select[data-db-origin]").selectOption({ label: "全部来源" });
  await waitRows(2);
  const floatHeader = page.getByRole("columnheader", { name: "漂浮天数 · 天" });
  await floatHeader.click();
  assert.ok(["ascending", "descending"].includes(await floatHeader.getAttribute("aria-sort")));
  results.dataset = "固定版本读取、下界、缺测、原值、单元格检查、整行来源、搜索与来源筛选通过";

  await page.locator("[data-db-create]").click();
  await page.locator("[data-db-table-source]").selectOption({ label: /qa-501-rows\.csv/ });
  assert.equal(await page.locator("[data-db-row-index]:checked").count(), 500);
  assert.match(await page.locator("[data-db-selection-summary]").innerText(), /已选 500 行 × 2 列/);
  await page.locator("[data-db-row-index]").evaluateAll((inputs) => inputs.forEach((input) => { input.checked = true; }));
  await page.locator("[data-db-create-form] button[type=submit]").click();
  assert.match(await page.locator("[data-db-feedback]").innerText(), /不超过 500 行/);
  await page.locator("[data-db-row-index]").last().evaluate((input) => { input.checked = false; });
  const floatUnit = page.locator("[data-db-col-unit]").nth(1);
  await floatUnit.fill("天");
  await page.locator("[data-db-create-form] button[type=submit]").click();
  await page.waitForFunction(() => document.querySelector("[data-db-dataset]")?.textContent.includes("500 行 × 2 列"));
  await waitRows(25);
  assert.match(await page.locator("[data-db-page-label]").innerText(), /第 1\/20 页 · 共 500 行/);
  await page.locator("[data-db-next]").click();
  await page.waitForFunction(() => document.querySelector("[data-db-page-label]")?.textContent.includes("第 2/20 页"));
  await page.locator("[data-db-page]").selectOption("10");
  await page.waitForFunction(() => document.querySelector("[data-db-page-label]")?.textContent.includes("第 1/50 页"));
  await waitRows(10);
  const largeState = await apiState();
  const largeDataset = largeState.knowledge.datasets.find((dataset) => dataset.payload.selection.rowIndices.length === 500);
  assert.ok(largeDataset);
  const largeRef = largeState.knowledge.sourceVersions.find((entry) => entry.sourceRef.id === largeDataset.payload.sourceRef.id).sourceRef;
  const rejected = await page.evaluate(async ({ topicId, sourceRef }) => {
    const response = await fetch("/api/knowledge/datasets", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ topicId, sourceRef, selection: { rowIndices: Array.from({ length: 501 }, (_, index) => index), columnIndices: [0, 1] }, columns: [
      { index: 0, originalName: "样品", type: "category", unit: null }, { index: 1, originalName: "漂浮天数", type: "scalar", unit: "天" },
    ], rowBindings: Array.from({ length: 501 }, (_, rowIndex) => ({ rowIndex })), unknowns: [], subquestionIds: [] }) });
    return { status: response.status, body: await response.json() };
  }, { topicId: qaTopic.id, sourceRef: largeRef });
  assert.equal(rejected.status, 422);
  results.boundary = "501 行前端拒绝、500 行登记、20 页分页、10 行页大小与接口 422 拒绝通过";

  await page.locator("[data-db-review-columns]").selectOption(["0", "1"]);
  await page.locator("[data-db-decision]").selectOption("confirmed");
  await page.locator("[data-db-basis]").fill("对照 qa-501-rows.csv 原件逐列核对");
  await page.locator("[data-db-review-form] button[type=submit]").click();
  await page.waitForFunction(() => document.querySelector("[data-db-dataset]")?.textContent.includes("第2版 · 已确认"));
  const reviewed = await apiState();
  const reviewedDataset = reviewed.knowledge.datasets.find((dataset) => dataset.id === largeDataset.id);
  assert.equal(reviewedDataset.revision, 2);
  assert.equal(reviewedDataset.payload.review.status, "confirmed");
  const oldVersion = await page.evaluate(async ({ id }) => (await fetch(`/api/knowledge/datasets/${id}/rows?revision=1&pageSize=500`)).json(), { id: largeDataset.id });
  assert.equal(oldVersion.review.status, "pending");
  await page.reload();
  await page.waitForFunction(() => document.querySelector("[data-db-dataset]")?.textContent.includes("500 行 × 2 列 · 第2版 · 已确认"));
  results.review = "列审核生成第2版、旧版仍待审、刷新后保持已确认通过";

  await page.locator("[data-db-topic]").selectOption(literatureTopic.id);
  await waitRows(2);
  const literatureText = await page.locator("select[data-db-origin]").innerText();
  assert.match(literatureText, /历史文献重构，非本地实测/);
  assert.match(literatureText, /未登记执行或运行引用/);
  const originalHref = await page.getByRole("link", { name: "文本原件" }).getAttribute("href");
  assert.match(originalHref, /\/api\/originals\//);
  const originalResponse = await page.request.get(originalHref);
  assert.equal(originalResponse.status(), 200);
  await page.getByRole("button", { name: /文献 / }).click();
  assert.match(await page.locator("#preview-feedback").innerText(), /来源：paper/);
  results.literature = "文献重构标识、缺失运行提示、文本原件 200、论文回查回调通过";

  await page.locator("[data-db-topic]").selectOption(emptyTopic.id);
  await page.waitForFunction(() => document.querySelector("[data-db-feedback]")?.textContent.includes("暂无数据集"));
  assert.equal(await page.locator(".tabulator-row").count(), 0);
  results.empty = "空课题显示暂无数据集且不渲染表格行";

  assert.deepEqual(errors, []);
  assert.deepEqual(externalRequests, []);
  results.runtime = "Edge 无头运行无控制台错误，所有请求均来自本地服务";
  console.log(JSON.stringify(results, null, 2));
} finally {
  await context.close();
}
