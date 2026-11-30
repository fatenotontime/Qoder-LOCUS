// Run after make-handwriting-demo.py. Only consumes the bundled public Darwin sample.
import { readFileSync, writeFileSync } from "node:fs";
import { aiConfigFromEnv, extractKnowledgeStructChunk, knowledgeStructInput, runTask } from "../../../sciworkbench/services/ai.ts";
import { loadAiConfigFile } from "../../../sciworkbench/services/ai-config.ts";
import { contentHash } from "../../../sciworkbench/store.ts";
import { buildKnowledgeBatch, chunkInputTexts, commitKnowledgeChunk, prepareKnowledgeRun, settleRun, validateKnowledgeBatch } from "../../../sciworkbench/services/knowledge.ts";
import { ensureArchived } from "../../../sciworkbench/services/knowledge-base.ts";
import { editProtocol, importImage, runImpactAssessment, runOcr } from "../../../sciworkbench/services/experiment.ts";
import { makeRecordForm } from "../../../sciworkbench/services/record-form.ts";
import { buildSnapshot, snapshotInput } from "../../../sciworkbench/services/analysis.ts";
import { analysisTableProfile, buildKernelRun, validateKernelSpec } from "../../../sciworkbench/services/kernel.ts";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root));
const originalState = JSON.parse(read("snapshot/state.json"));
const source = originalState.assets.find((a) => a.id === originalState.attachments[0].assetId);
const paper = originalState.papers[0];
const { id: topicId } = originalState.topics[0];
const subquestionId = originalState.subquestions[0].id;
const purpose = "梳理海水漂流与萌发的观察、比较条件和推断边界";
const envFile = process.env.LOCUS_PUBLIC_FIXTURE_ENV;
const cfg = envFile ? aiConfigFromEnv(Object.fromEntries(readFileSync(envFile, "utf8").split(/\r?\n/).flatMap((line) => {
  const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
  return match ? [[match[1].startsWith("AI_") ? "LOCUS_" + match[1] : match[1], match[2].replace(/^"(.*)"$/, "$1")]] : [];
}))) : process.env.LOCUS_PUBLIC_FIXTURE_CONFIG ? loadAiConfigFile(process.env.LOCUS_PUBLIC_FIXTURE_CONFIG) : null;
if ((envFile || process.env.LOCUS_PUBLIC_FIXTURE_CONFIG) && !cfg) throw new Error("指定的模型配置不可用");

const facts = [
  ["小种子", "沉降观察", "去掉蒴果或果实的小种子都在几天内下沉。", "all of these sank in a few days", "观察条件：不带蒴果或果实"],
  ["较大的果实或蒴果", "漂浮观察", "有些较大的果实或蒴果能漂浮很久，原文此处未给出天数。", "Afterwards I tried some larger fruits, capsules, &c., and some of these floated for a long time", "大果实或蒴果"],
  ["94 种带熟果的植株", "试验材料", "达尔文将 94 种带熟果的植株茎枝干燥后放进海水。", "I was led to dry stems and branches of 94 plants with ripe fruit, and to place them on sea water", "干燥后置入海水", "method"],
  ["成熟榛子", "干燥前后漂浮", "新鲜榛子立即下沉。干燥后漂浮 90 天，随后播种萌发。", "ripe hazel-nuts sank immediately, but when dried, they floated for 90 days and afterwards when planted they germinated", "海水 · 鲜样与干样", "observation", { kind: "scalar", raw: "90 days", value: "90", unit: "d" }],
  ["带熟浆果的芦笋", "干燥前后漂浮", "带熟果的芦笋鲜样漂浮 23 天，干燥后漂浮 85 天，种子随后萌发。", "an asparagus plant with ripe berries floated for 23 days, when dried it floated for 85 days, and the seeds afterwards germinated", "海水 · 鲜样与干样"],
  ["Helosciadium 成熟种子", "干燥前后漂浮", "鲜样两天后下沉，干样漂浮超过 90 天，随后萌发。", "the ripe seeds of Helosciadium sank in two days, when dried they floated for above 90 days, and afterwards germinated", "海水 · 鲜样与干样", "observation", { kind: "bound", raw: "above 90 days", value: "90", unit: "d", operator: "gt" }],
  ["干燥植株", "超过 28 天的计数", "94 种干燥植株中有 18 种漂浮超过 28 天。", "Altogether out of the 94 dried plants, 18 floated for above 28 days", "干燥组 · 计数门槛大于 28 天"],
  ["浸泡后的种子", "浸泡后萌发", "原文提到种子浸泡 28 天后萌发。", "seeds germinated after an immersion of 28 days", "浸泡观察 · 与结果段落按原文分别记录"],
  ["海流传播外推", "作者推断的适用性", "达尔文据有限材料推断，种子可能随海流漂浮 28 天并保有萌发能力。", "as far as we may infer anything from these scanty facts, we may conclude that the seeds of plants of any country might be floated by sea-currents during 28 days, and would retain their power of germination", "用于推断的观察有限", "claim"],
  ["大西洋洋流", "平均速度", "达尔文引用 Johnston 的资料，若干大西洋洋流平均约 33 英里／天。", "In Johnston's Physical Atlas, the average rate of the several Atlantic currents is 33 miles per diem", "地理资料二手引述", "definition", null, true],
  ["海流传播距离", "基于平均速度的推算", "用引述的平均流速作假设，达尔文推算传播可达 924 英里。", "on this average, the seeds of plants belonging to one country might be floated across 924 miles of sea to another country", "使用前述平均流速的作者推算", "claim"],
  ["马滕斯海试", "试验装置", "马滕斯将种子装盒置于实际海水，让它们交替被水浸湿和暴露于空气。", "he placed the seeds in a box in the actual sea, so that they were alternately wet and exposed to the air like really floating plants", "实际海水 · 干湿交替", "method", null, true],
  ["马滕斯样本", "样本选择", "马滕斯试了 98 种种子，大多与达尔文用的种子不同。", "He tried 98 seeds, mostly different from mine", "两次试验的材料大多不同", "observation", null, true],
  ["海浪条件", "作者指出的外推限制", "达尔文认为暴露在浪中的植株漂浮时间可能更短。", "plants exposed to the waves would float for a less time than those protected from violent movement as in our experiments", "作者判断 · 海浪与静水不同", "limitation"],
];

function locate(quote) {
  const at = source.text.indexOf(quote);
  if (at < 0 || source.text.indexOf(quote, at + 1) >= 0) throw new Error("展示引文缺失或不唯一：" + quote);
  return at;
}

async function makeReplay() {
  const prepared = prepareKnowledgeRun(originalState, { paperId: paper.id, attachmentIds: [originalState.attachments[0].id], topicId, subquestionId,
    purpose, idempotencyKey: "showcase-darwin-v1" });
  let archived = originalState.knowledge;
  for (const [kind, id] of [["paper", paper.id], ["asset", source.id]]) archived = ensureArchived(originalState, archived, kind, id).knowledge;
  const run = { ...prepared.run, model: cfg?.model ?? null };
  if (cfg) {
    run.chunks = [{ ...run.chunks[0], start: 0, end: source.text.length, sourceTextHash: contentHash(source.text), additionalRanges: [] }];
    run.inputHash = contentHash(JSON.stringify([run.paperRef, run.attachmentRefs, purpose, run.chunks, run.promptVersion]));
  } else {
    run.promptVersion = "public-curated-transcription/v1";
    run.chunks = facts.map((fact, i) => ({ ...run.chunks[0], id: "chunk_" + i, start: locate(fact[3]), end: locate(fact[3]) + fact[3].length,
      sourceTextHash: contentHash(fact[3]), additionalRanges: [] }));
    run.inputHash = contentHash(JSON.stringify([run.paperRef, run.attachmentRefs, purpose, run.chunks, run.promptVersion]));
  }
  let working = { ...originalState, knowledge: { ...archived, extractionRuns: [...archived.extractionRuns, run] } };
  const batches = [];
  for (const [i, chunk] of run.chunks.entries()) {
    const data = chunkInputTexts(working, run, chunk);
    let supplied;
    if (cfg) {
      const input = knowledgeStructInput(purpose + "。这篇文献包含充分材料，输出 12–16 张互不重复的单证据卡，每卡恰好一个知识项，每个知识项恰好一段独立、逐字存在的英文引文。区分观察、转引和作者推断。schemaVersion 为 1。展示回执用 contexts:[]、relations:[]、contextLocalIds:[]、value:null，条件、限定词、单位和值完整写在 text 和 scopeText 中。每段 evidence 的 sourceBlockId 与当前块 ID 一致。不要返回文本说明。",
        chunk.id, data.chunkText, i, run.chunks.length, data.supplements);
      const response = await extractKnowledgeStructChunk(cfg, input);
      supplied = response.value;
    } else {
      const [subject, predicate, summary, quote, scopeText, kind = "observation", value = null, secondaryCitation = false] = facts[i];
      const nature = kind === "claim" || kind === "limitation" ? "interpretation" : "observation";
      supplied = { schemaVersion: 1, evidence: [{ localId: "ev", sourceBlockId: chunk.id, quote }], contexts: [], relations: [],
        cards: [{ localId: "card", summary, items: [{ contentType: kind, nature, text: summary, subject, predicate, value, contextLocalIds: [],
          evidenceLocalIds: ["ev"], scopeText, unknowns: [], secondaryCitation }] }] };
    }
    const validated = validateKnowledgeBatch(supplied, data.blockIds);
    const batch = buildKnowledgeBatch(working, run, chunk, validated, data.spaces, data.unresolvedLinks);
    if (!cfg) {
      batch.cards = batch.cards.map((c) => ({ ...c, extraction: "manual" }));
      batch.items = batch.items.map((item) => ({ ...item, payload: { ...item.payload, origin: { ...item.payload.origin, createdBy: "human" } } }));
    }
    const committed = commitKnowledgeChunk(working, run.id, chunk.id, batch, undefined);
    working = committed.state;
    batches.push({ ...batch, receipt: committed.receipt });
  }
  const final = settleRun(working, run.id, { settled: true }).knowledge.extractionRuns.find((x) => x.id === run.id);
  const matched = new Set(batches.flatMap((b) => b.evidence).filter((e) => e.payload.locationStatus === "matched").map((e) => e.payload.quote));
  if (batches.reduce((sum, b) => sum + b.receipt.cardIds.length, 0) < 11 || matched.size < 11) {
    throw new Error("本轮回执没有至少 11 张来源可定位的独立卡，继续保留已验证的演示样本。");
  }
  return { run: final, batches, sourceVersions: archived.sourceVersions, paperId: paper.id, assetId: source.id, model: cfg?.model ?? null,
    mode: cfg ? "model-receipt" : "curated-receipt" };
}

const replay = await makeReplay();
const protocol = originalState.protocols[0];
const base = protocol.revisions[0];
const steps = base.steps;
const stepNotes = Object.fromEntries(steps.map((step, i) => [step.id, [
  "先记录植物种类和样品号，保留带成熟果实的茎枝。原文没有逐样清单。",
  "保留鲜样作对照。记录样品属于新鲜组还是干燥组。干燥条件与用时原文未载明。",
  "分别记录鲜样与干样的漂浮时长，可标立即下沉或仅知下界。盐度、温度和容器原文未载明。",
  "取出后种植，记录是否萌发。原文没有给出逐样的培养条件。",
][i]]));
const edited = editProtocol(originalState, protocol.id, {
  steps: steps.map((s, i) => i === 2 ? { ...s, durationMin: 28 * 24 * 60, observeEnd: "第 28 天统一停止观察，记录仍漂浮或已下沉" } : s),
  criteria: "到预定观察终点时记录是否仍漂浮，浸后萌发另记。",
  reason: "演示下一轮采用统一观察终点",
});
let impact = edited.state.impacts.at(-1);
if (cfg) {
  let impactState = edited.state;
  try {
    const result = await runImpactAssessment(async () => impactState, async (next) => { impactState = next; }, impact.id, cfg);
    if (result.ok) impact = impactState.impacts.find((x) => x.id === impact.id);
    else console.info("影响语义评估未取得可用响应，保留人工说明");
  } catch { console.info("影响语义评估未取得可用响应，保留人工说明"); }
}
const impactNotes = [
  ["记录字段", "下一轮增加「停止时仍漂浮」状态，保留观察下界。"],
  ["条件比较", "用第 28 天统一停止观察的结果比较历史沉降时长前，需要先核对观察终点。"],
  ["历史执行", "原有历史执行和分析仍指向第 1 版。"],
];

const imageData = read("originals/darwin-ocr-demo.png");
const imagePath = "originals/darwin-ocr-demo.png";
const imported = importImage(originalState, { topicId, name: "darwin-ocr-demo.png", dataUrl: "data:image/png;base64," + imageData.toString("base64") });
const { text: _image, fingerprint: _fingerprint, ...image } = imported.asset;
const imageFields = { Sample: "A52", Treatment: "dried", "Float duration": "90 d", Germinated: "yes" };
const draft = { id: "ocr_public_darwin", assetId: image.id, rawText: Object.entries(imageFields).map(([k, v]) => k + ": " + v).join("\n"),
  fields: imageFields, unknowns: [], extraction: "manual", revision: 1, history: [], status: "draft" };
let ocrModel = null;
if (cfg) {
  try {
    const response = await runOcr(cfg, imported.asset);
    if (response.ocrs[0] && Object.keys(response.ocrs[0].fields).length > 0) {
      Object.assign(draft, response.ocrs[0]); ocrModel = response.model;
    }
  } catch { console.info("视觉模型未取得可用响应，保留手写转录示例"); }
}

const form = makeRecordForm(base, { fields: [
  { label: "处理组", type: "choice", options: ["fresh", "dried"], aliases: ["Treatment", "group", "处理"], stepId: steps[1].id },
  { label: "漂浮时长或状态", type: "interval", unit: "d", aliases: ["Float duration", "flotation duration", "漂浮时长"], stepId: steps[2].id },
  { label: "是否萌发", type: "choice", options: ["yes", "no", "unknown"], aliases: ["Germinated", "germination", "萌发"], stepId: steps[3].id },
] });
const task = originalState.analysisTasks[0];
const snap = buildSnapshot(originalState, task, "对照比较文献中同一材料的鲜样与干样漂浮时长", "Python", "kernel-run/v1", analysisTableProfile(originalState, task));
const run = await buildKernelRun(originalState, task, snap);
let method = {
  name: "同种材料配对比较", software: "Python", kernel: run.spec,
  steps: ["按同一材料对齐鲜样与干样", "保留原样限定词，排除缺少成对观察的行"],
  expectedArtifacts: ["鲜样与干样配对图", "逐行结果表"],
  acceptanceItems: ["精确读数才计算差值", "立即下沉保留原文语义", "超过 90 天按下界显示"],
};
let methodModel = null;
if (cfg) {
  try {
    const rec = await runTask(cfg, "analysis_recommend", snapshotInput(snap));
    const candidate = rec.value.methods?.[0];
    const { spec } = validateKernelSpec(originalState, task, candidate?.kernel);
    if (candidate?.kernel?.recipe === run.spec.recipe && JSON.stringify(spec) === JSON.stringify(run.spec) && candidate.expectedArtifacts?.length && candidate.acceptanceItems?.length) {
      method = { ...method, ...candidate, kernel: spec }; methodModel = cfg.model;
    }
  } catch { console.info("模型未给出可执行的字段映射，保留已实跑的固定方法"); }
}
const data = {
  version: 1, topicId, replay, protocol: { id: protocol.id, stepNotes, revision: edited.protocol.revisions.at(-1), impact, impactNotes },
  record: { executionId: originalState.executions[0].id, form, image, imagePath, draft, model: ocrModel,
    sampleBox: [8, 22, 32, 13], boxes: { field_1: [8, 37, 46, 13], field_2: [8, 52, 54, 13], field_3: [8, 67, 43, 13] } },
  analysis: { taskId: task.id, method, methodModel, run },
};
writeFileSync(process.env.LOCUS_PUBLIC_FIXTURE_OUTPUT || new URL("snapshot/showcase.json", root), JSON.stringify(data, null, 2) + "\n", "utf8");
console.info("展示样本就绪（" + replay.batches.reduce((a, b) => a + b.receipt.cardIds.length, 0) + " 张卡，Python " + run.python + "）。");
