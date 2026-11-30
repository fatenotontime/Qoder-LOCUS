// 装载已保存的真实运行。演示审阅和实验记录保留在当前浏览器会话。
export async function createShowcaseApi(readApi, baseUrl, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(baseUrl + "/snapshot/showcase.json");
  if (!response.ok) throw new Error("展示互动样本暂时无法读取。");
  const pack = await response.json();
  const base = await readApi.getState();
  const replay = pack.replay;
  if (pack.version !== 1 || pack.topicId !== base.display.mainTopicId || !replay?.batches?.length ||
    !replay.run?.chunks.every((c, i) => c.receipt && replay.batches[i]?.receipt?.cardIds.length)) {
    throw new Error("展示互动样本版本或回执不完整。");
  }

  const units = replay.batches.flatMap((batch) => batch.cards.map((card) => {
    const items = batch.items.filter((item) => item.payload.cardId === card.id);
    const ctxIds = new Set(items.flatMap((item) => item.payload.contextRefs.map((ref) => ref.id)));
    const contexts = batch.contexts.filter((ctx) => ctxIds.has(ctx.id));
    const evIds = new Set(items.flatMap((item) => item.payload.evidenceRefs.map((ref) => ref.ref.id))
      .concat(contexts.flatMap((ctx) => ctx.payload.conditions.flatMap((field) => field.evidenceRefs.map((ref) => ref.id)))));
    const evidence = batch.evidence.filter((ev) => evIds.has(ev.id));
    return { card, items, contexts, evidence };
  }));
  const itemById = new Map(units.flatMap((unit) => unit.items.map((item) => [item.id, { item, unit }])));
  let progress = { archiveOpen: false, reviews: {}, entries: [], samples: [], recordGenerated: false };
  function save(next) { progress = next; }
  const combinedById = (a, b) => [...new Map([...a, ...b].map((v) => [v.id, v])).values()];
  function updateItem(item) {
    return progress.reviews[item.id] ?? item;
  }
  function updateCard(unit) {
    const states = unit.items.map((item) => updateItem(item).payload.review.status);
    const audit = states.every((s) => s === "confirmed") ? "confirm" : "unreviewed";
    return { ...unit.card, audit };
  }

  function getState() {
    const record = pack.record;
    const analysis = pack.analysis;
    const practice = progress.archiveOpen ? units : units.filter((unit) => unit.items.length).slice(0, 2);
    return {
      ...base,
      exercise: { baselineRuns: base.knowledge.extractionRuns.map((r) => r.id), archiveAvailable: true, archiveOpen: progress.archiveOpen,
        practiceCardIds: practice.map((unit) => unit.card.id) },
      cards: combinedById(base.cards, practice.map(updateCard)),
      assets: [...base.assets, { ...record.image, text: baseUrl + "/" + record.imagePath }],
      samples: [...base.samples, ...progress.samples],
      executions: base.executions.map((e) => e.id === record.executionId && (progress.recordGenerated || progress.entries.length)
        ? { ...e, recordForm: { ...record.form, rows: progress.entries } } : e),
      analysisTasks: base.analysisTasks.map((task) => task.id === analysis?.taskId ? {
        ...task,
        recommendation: task.recommendation ?? { methods: [analysis.method], unknowns: [], raw: "", at: analysis.run.at },
        kernelRuns: combinedById(task.kernelRuns ?? [], [{ ...analysis.run, sourceLabel: "预存运行记录" }]),
      } : task),
      knowledge: {
        ...base.knowledge,
        items: combinedById(base.knowledge.items, replay.batches.flatMap((batch) => batch.items.map(updateItem))),
        contexts: combinedById(base.knowledge.contexts, replay.batches.flatMap((batch) => batch.contexts)),
        evidence: combinedById(base.knowledge.evidence, replay.batches.flatMap((batch) => batch.evidence)),
        relations: combinedById(base.knowledge.relations ?? [], replay.batches.flatMap((batch) => batch.relations ?? [])),
        sourceVersions: [...new Map([...base.knowledge.sourceVersions, ...replay.sourceVersions].map((v) =>
          [JSON.stringify(v.sourceRef), v])).values()],
        extractionRuns: !progress.archiveOpen ? base.knowledge.extractionRuns : combinedById(base.knowledge.extractionRuns, [{ ...replay.run, sourceLabel: replay.mode === "model-receipt" ? "预存提取记录" : "预存整理记录" }]),
      },
      display: { ...base.display, showcase: {
        knowledgePaperId: replay.paperId, knowledgeRunId: replay.run.id,
        protocol: pack.protocol, record,
      } },
    };
  }

  return {
    async getState() { return getState(); },
    async openKnowledgeArchive() { save({ ...progress, archiveOpen: true }); },
    async reviewKnowledgeItem(id, input) {
      const target = itemById.get(id);
      if (!target) throw new Error("这项未收录在本次演示副本。");
      const item = updateItem(target.item);
      if (item.revision !== input.baseRevision) throw new Error("这项已有新版，请重新打开。");
      const basis = String(input.basis ?? "").trim().slice(0, 500);
      const nextStatus = input.decision;
      if (!basis || !["confirmed", "needs_info", "excluded", "withdrawn"].includes(nextStatus)) throw new Error("请填写核对依据。");
      if (nextStatus === "confirmed" && (!target.unit.evidence.length ||
          target.unit.evidence.some((e) => e.payload.locationStatus !== "matched") ||
          target.unit.contexts.some((ctx) => ctx.payload.conditions.some((cond) => cond.review?.status !== "confirmed")))) {
        throw new Error("这项仍有未消解的出处或条件，请挂为待补。");
      }
      const at = new Date().toISOString();
      const history = [...item.history, { revision: item.revision, payload: item.payload, at, reason: "演示副本人工核对" }];
      const next = { ...item, updatedAt: at, revision: item.revision + 1, history,
        payload: { ...item.payload, review: { status: nextStatus, basis, reviewedAt: at, reviewedBy: "human" } } };
      save({ ...progress, reviews: { ...progress.reviews, [item.id]: next } });
      return { ok: true };
    },
    async knowledgeItem(id, revision, topicId) {
      const target = itemById.get(id);
      if (!target) return readApi.knowledgeItem(id, revision, topicId);
      if (topicId && topicId !== pack.topicId) throw new Error("当前课题中没有这条知识项。");
      const item = updateItem(target.item);
      const selected = item.revision === revision ? item : item.history.find((v) => v.revision === revision);
      if (!selected) throw new Error("未找到该修订。");
      return { id, revision: selected.revision, payload: selected.payload, item: selected };
    },
    async proposeRecordForm(executionId) {
      if (executionId !== pack.record.executionId) throw new Error("缺少此方案的发布样本。");
      save({ ...progress, recordGenerated: true });
      return { form: pack.record.form };
    },
    async saveRecordEntry(executionId, input) {
      const { record } = pack;
      if (executionId !== record.executionId || !progress.recordGenerated || input.schemaHash !== record.form.schemaHash) throw new Error("表单版本已变化。");
      const prior = progress.entries.find((e) => e.id === input.entryId);
      if (prior) return { ok: true, entry: prior };
      const values = Object.fromEntries(record.form.fields.map((field) => {
        const val = String(input.values?.[field.id] ?? "").trim().slice(0, 500);
        if (val && field.type === "choice" && !field.options.includes(val)) throw new Error("请核对选项「" + field.label + "」。");
        return [field.id, val];
      }));
      if (!Object.values(values).some(Boolean)) throw new Error("请填写至少一个观察值。");
      const at = new Date().toISOString();
      let sample = [...base.samples, ...progress.samples].find((s) => s.id === input.sampleId && s.topicId === pack.topicId);
      const existing = Boolean(sample);
      if (!sample) {
        const shortName = String(input.newSample?.shortName ?? "").trim().slice(0, 36);
        if (!shortName) throw new Error("请填写样品短号。");
        if ([...base.samples, ...progress.samples].some((s) => s.shortName === shortName)) throw new Error("该短号已存在，请选择已有样品。");
        sample = { id: "demoSample_" + input.entryId, topicId: pack.topicId, executionId, shortName,
          displayName: String(input.newSample?.name ?? "").trim().slice(0, 90) || shortName, origin: "reconstructed", createdAt: at,
          states: [{ revision: 1, at, amount: { value: "未记录", unit: "", estimated: false }, handling: "", use: "", note: "竞赛演示副本" }] };
      }
      const source = input.assetId === record.image.id
        ? { assetId: record.image.id, hash: record.image.hash, ocrId: record.draft.id, ocrRevision: record.draft.revision,
          mapping: input.mapping, confirmationBasis: String(input.reason ?? "").trim().slice(0, 500) } : undefined;
      const entry = { id: input.entryId, at, values, sampleId: sample.id, sampleRevision: sample.states.at(-1)?.revision ?? 1, source };
      save({ ...progress, entries: [...progress.entries, entry], samples: existing ? progress.samples : [...progress.samples, sample] });
      return { ok: true, entry };
    },
  };
}
