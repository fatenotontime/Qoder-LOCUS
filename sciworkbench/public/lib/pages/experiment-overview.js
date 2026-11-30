import { esc } from "../views.js";
import { fmtDay, fmtEnum, fmtNameOnce, fmtVersion } from "../format.js";

const text = (value) => String(value ?? "").trim();
const includes = (value, needle) => text(value).toLocaleLowerCase().includes(needle);

export function executionSnapshot(state, execution) {
  return execution.preparation?.snapshot
    ?? state.protocols.find((p) => p.id === execution.protocolId)?.revisions.find((r) => r.revision === execution.protocolRevision);
}

function observationSource(state, execution, field) {
  const snapshot = executionSnapshot(state, execution);
  const step = snapshot?.steps.find((s) => s.id === field.stepId);
  return {
    kind: step ? "protocol-step" : "record-form",
    label: step ? `方案步骤 · ${step.op}` : "记录表单",
    executionId: execution.id,
    protocolId: execution.protocolId,
    protocolRevision: execution.protocolRevision,
    fieldId: field.id,
  };
}

export function executionObservations(state, execution) {
  const form = execution.recordForm;
  const snapshot = executionSnapshot(state, execution);
  const criteria = text(snapshot?.criteria);
  const fields = [...(form?.fields ?? [])].sort((a, b) => {
    const rank = (field) => (criteria && includes(criteria, field.label) ? 0 : 1)
      + (snapshot?.steps.some((step) => step.id === field.stepId && includes(step.observeEnd, field.label)) ? 0 : 2);
    return rank(a) - rank(b);
  });
  const historical = (form?.history ?? []).slice().reverse();
  const fromForm = fields.map((field) => {
    let row = form?.rows.findLast((entry) => text(entry.values?.[field.id]));
    let value = text(row?.values?.[field.id]);
    if (!row) {
      for (const version of historical) {
        const match = version.fields.find((previous) => previous.label === field.label && previous.stepId === field.stepId &&
          previous.type === field.type && previous.unit === field.unit);
        if (!match) continue;
        row = version.rows.findLast((entry) => text(entry.values?.[match.id]));
        if (row) { value = text(row.values[match.id]); break; }
      }
    }
    return {
      label: field.label,
      value,
      unit: text(field.unit),
      status: value ? "confirmed" : "pending",
      source: observationSource(state, execution, field),
      rowId: row?.id,
    };
  });
  if (fromForm.length) return fromForm;

  const fromPlan = (snapshot?.steps ?? []).flatMap((step) => {
    const label = text(step.observeEnd).replace(/^记录[：:\s]*/, "");
    return label ? [{ label, value: "", unit: "", status: "pending", source: {
      kind: "protocol-step", label: `方案步骤 · ${step.op}`, executionId: execution.id,
      protocolId: execution.protocolId, protocolRevision: execution.protocolRevision,
    } }] : [];
  });
  if (fromPlan.length) return fromPlan;
  if (!criteria) return [];
  return [{ label: "方案判据", value: "", unit: "", status: "pending", source: {
    kind: "protocol-criteria", label: "方案判据", executionId: execution.id,
    protocolId: execution.protocolId, protocolRevision: execution.protocolRevision,
  } }];
}

export function latestSampleState(sample) {
  return sample.states?.at(-1) ?? sample.states?.[0] ?? null;
}

export function experimentColumns(state, ui) {
  const inTopic = (object) => !ui.topicId || object.topicId === ui.topicId;
  const protocols = state.protocols.filter(inTopic).map((protocol) => {
    const revision = protocol.revisions.at(-1);
    return {
      kind: "protocol", id: protocol.id, href: `#/protocol/${encodeURIComponent(protocol.id)}`,
      title: protocol.name, purpose: revision?.purpose ?? "", version: protocol.revision,
      search: [protocol?.name, revision?.purpose, fmtEnum(protocol.sourceKind)],
    };
  });
  const executions = state.executions.filter(inTopic).map((execution) => {
    const protocol = state.protocols.find((p) => p.id === execution.protocolId);
    const observations = executionObservations(state, execution);
    return {
      kind: "record", id: execution.id, href: `#/record/${encodeURIComponent(execution.id)}`,
      title: protocol?.name ?? "未命名执行", date: fmtDay(execution.createdAt), shortId: execution.id.slice(-6),
      protocolName: protocol?.name ?? "方案缺失", protocolId: execution.protocolId, protocolHref: `#/protocol/${encodeURIComponent(execution.protocolId)}`,
      revision: execution.protocolRevision, status: execution.phase === "preparing" ? "准备稿" : (execution.status === "active" ? "记录进行中" : fmtEnum(execution.status)),
      observations, pendingCount: observations.filter((o) => o.status === "pending").length,
      search: [protocol?.name, fmtEnum(execution.status), execution.phase === "preparing" ? "准备稿" : "", fmtEnum(execution.origin), execution.protocolRevision],
    };
  });
  const samples = state.samples.filter(inTopic).map((sample) => {
    const execution = state.executions.find((e) => e.id === sample.executionId);
    const stateEntry = latestSampleState(sample);
    const amount = stateEntry?.amount;
    return {
      kind: "sample", id: sample.id,
      href: `#/sample/${encodeURIComponent(sample.id)}`,
      executionId: execution?.id, protocolId: execution?.protocolId, protocolName: state.protocols.find((p) => p.id === execution?.protocolId)?.name, title: fmtNameOnce(sample.displayName, sample.shortName),
      shortName: sample.shortName, name: sample.displayName,
      amount: amount ? `${text(amount.value)}${text(amount.unit)}${amount.estimated ? "（估计）" : ""}` : "未填写",
      location: text(stateEntry?.location) || "未填写",
      source: execution ? `执行 · ${fmtDay(execution.createdAt)} · ${execution.id.slice(-6)}` : "未关联执行",
      search: [sample.shortName, sample.displayName, stateEntry?.location, execution?.id, state.protocols.find((p) => p.id === execution?.protocolId)?.name],
    };
  });
  return { protocol: protocols, record: executions, sample: samples };
}

export function filterExperimentColumns(columns, query) {
  const needle = text(query).toLocaleLowerCase();
  return Object.fromEntries(Object.entries(columns).map(([kind, rows]) => [kind, rows.filter((row) => row.search.some((value) => includes(value, needle)))]));
}

const COLUMN_META = {
  protocol: { title: "方案", create: "新建方案", asset: "protocol" },
  record: { title: "记录", create: "创建执行", asset: "record" },
  sample: { title: "样品", create: "创建样品", asset: "sample" },
};

function assetHtml(slot, assets) {
  const src = assets?.[slot];
  return `<span class="experiment-asset" data-asset-slot="${slot}" aria-hidden="true">${src ? `<img src="${esc(src)}" alt="" />` : ""}</span>`;
}

function protocolCard(row) {
  return `<article class="experiment-item">
    <a class="experiment-object experiment-protocol-line" href="${esc(row.href)}" data-experiment-open="protocol" data-object-id="${esc(row.id)}">
      <strong>${esc(row.title)}</strong><span class="experiment-purpose">${esc(row.purpose || "用途待补")}</span>
      <small>${esc(fmtVersion(row.version))}</small>
    </a></article>`;
}

function recordCard(row) {
  const observation = row.observations.find((item) => item.value) ?? row.observations[0];
  return `<article class="experiment-item experiment-record">
    <a class="experiment-object experiment-compact-line" href="${esc(row.href)}" data-experiment-open="record" data-object-id="${esc(row.id)}" title="查看记录及观察出处">
      <strong>${esc(row.date || "日期未记录")} <small>${esc(row.shortId)}</small></strong><span>${esc(observation ?
        [observation.label, observation.value ? observation.value + observation.unit : "待补"].join(" · ") : "尚无关键观察")}</span>
      <small>${esc(fmtVersion(row.revision))}</small><span class="experiment-status">${esc(row.status)}</span>
    </a></article>`;
}

function sampleCard(row) {
  return `<article class="experiment-item">
    <a class="experiment-object experiment-compact-line" href="${esc(row.href)}" data-experiment-open="sample" data-object-id="${esc(row.id)}" data-execution-id="${esc(row.executionId ?? "")}">
      <strong>${esc(row.shortName)}</strong><span>${row.name !== row.shortName ? esc(row.name) : ""}</span>
      <small>${esc(row.amount)}</small><small>${row.location === "未填写" ? "" : esc(row.location)}</small>
    </a></article>`;
}

const CARD = { protocol: protocolCard, record: recordCard, sample: sampleCard };

function groupRows(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const id = row[key] || "";
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return [...groups.values()];
}

function experimentRows(kind, rows, query) {
  if (!rows.length) return `<p class="experiment-empty">${query ? "没有匹配条目" : "暂无" + COLUMN_META[kind].title}</p>`;
  if (kind === "protocol") return rows.map(protocolCard).join("");
  if (rows.length === 1) return (kind === "record" ? recordCard : sampleCard)(rows[0]);
  return groupRows(rows, "protocolId").map((group) => {
    const items = kind === "record" ? group.map(recordCard).join("") : groupRows(group, "executionId").map((samples) =>
      `<details class="experiment-group execution-group" open><summary>${esc(samples[0].source)} <small>${samples.length} 个样品</small></summary>
        ${samples.map(sampleCard).join("")}</details>`).join("");
    return `<details class="experiment-group protocol-group" open><summary>${esc(group[0].protocolName || "未关联方案")} <small>${group.length} 条</small></summary>${items}</details>`;
  }).join("");
}

function columnHtml(kind, rows, ui, assets, readOnly, query, externalToolbar) {
  const meta = COLUMN_META[kind];
  const active = (ui.experimentTab ?? "protocol") === kind;
  const total = rows.length;
  return `<section class="experiment-column ${active ? "is-active" : ""}" data-experiment-column="${kind}" aria-labelledby="experiment-${kind}-title">
    <header class="experiment-column-head">${assetHtml(meta.asset, assets)}<div><h2 id="experiment-${kind}-title">${meta.title}</h2><span class="experiment-count" aria-live="polite">${total} 条</span></div>
      ${readOnly || externalToolbar ? "" : `<button type="button" class="experiment-create" data-experiment-create="${kind}">${meta.create}</button>`}
    </header>
    <div class="experiment-list" data-experiment-list="${kind}">${externalToolbar ? experimentRows(kind, rows, query) : total ? rows.map(CARD[kind]).join("") : `<p class="experiment-empty">${query ? "没有匹配条目" : `暂无${meta.title}`}</p>`}</div>
  </section>`;
}

export function experimentOverviewHtml(state, ui, options = {}) {
  const columns = options.columns ?? experimentColumns(state, ui);
  const shown = options.shown ?? filterExperimentColumns(columns, options.query ?? ui.experimentQuery ?? "");
  const query = options.query ?? ui.experimentQuery ?? "";
  const readOnly = options.readOnly ?? Boolean(state.display?.readOnly);
  const kinds = options.single ? [ui.experimentTab ?? "protocol"] : Object.keys(COLUMN_META);
  return `<section class="experiment-overview${options.single ? " experiment-single" : ""}" data-mount="experiment-overview">
    ${options.externalToolbar ? "" : `<div class="experiment-toolbar"><label class="experiment-search">${assetHtml("search", options.assets)}<span class="sr-only">搜索方案、记录和样品</span>
      <input type="search" data-experiment-search value="${esc(query)}" placeholder="搜索方案、记录、样品或位置" autocomplete="off" /></label>
      ${options.single ? "" : `<div class="experiment-tabs" role="tablist" aria-label="实验栏目">${Object.entries(COLUMN_META).map(([kind, meta]) =>
        `<button type="button" role="tab" aria-selected="${(ui.experimentTab ?? "protocol") === kind}" data-experiment-tab="${kind}">${meta.title}<span>${shown[kind].length}</span></button>`).join("")}</div>`}
    </div>`}
    <div class="experiment-grid">${kinds.map((kind) => columnHtml(kind, shown[kind], ui, options.assets, readOnly, query, options.externalToolbar)).join("")}</div>
  </section>`;
}

export function refreshExperimentOverview(root, state, ui, options = {}) {
  const columns = options.columns ?? experimentColumns(state, ui);
  const query = options.query ?? ui.experimentQuery ?? "";
  const shown = filterExperimentColumns(columns, query);
  root.querySelectorAll("[data-experiment-column]").forEach((column) => {
    const kind = column.dataset.experimentColumn;
    const rows = shown[kind];
    column.classList.toggle("is-active", (ui.experimentTab ?? "protocol") === kind);
    column.querySelector(".experiment-count").textContent = `${rows.length} 条`;
    column.querySelector("[data-experiment-list]").innerHTML = options.externalToolbar ? experimentRows(kind, rows, query) : rows.length ? rows.map(CARD[kind]).join("") : `<p class="experiment-empty">${query ? "没有匹配条目" : `暂无${COLUMN_META[kind].title}`}</p>`;
    const tab = root.querySelector(`[data-experiment-tab="${kind}"]`);
    if (tab) {
      tab.setAttribute("aria-selected", String((ui.experimentTab ?? "protocol") === kind));
      tab.querySelector("span").textContent = rows.length;
    }
  });
}

export function bindExperimentOverview(root, ctx) {
  const { state, ui } = ctx;
  const open = (link) => {
    const kind = link.dataset.experimentOpen;
    if (link.hasAttribute("data-protocol-link")) {
      const execution = state().executions.find((e) => e.id === link.dataset.objectId);
      if (execution && ctx.openExperiment) return ctx.openExperiment("protocol", execution.protocolId, { source: "record", sourceId: execution.id });
    }
    if (ctx.openExperiment) return ctx.openExperiment(kind, link.dataset.objectId, { executionId: link.dataset.executionId || undefined, href: link.getAttribute("href") });
    location.hash = link.getAttribute("href");
  };
  const onClick = (event) => {
    const link = event.target.closest("[data-experiment-open]");
    if (link && root.contains(link)) { event.preventDefault(); open(link); return; }
    const create = event.target.closest("[data-experiment-create]");
    if (create && root.contains(create)) { ctx.createExperiment?.(create.dataset.experimentCreate); return; }
    const tab = event.target.closest("[data-experiment-tab]");
    if (tab && root.contains(tab)) {
      ui.experimentTab = tab.dataset.experimentTab;
      refreshExperimentOverview(root, state(), ui, ctx.options);
      root.querySelector(`[data-experiment-column="${ui.experimentTab}"]`)?.scrollIntoView({ block: "nearest" });
    }
  };
  const onInput = (event) => {
    const input = event.target.closest("[data-experiment-search]");
    if (!input || !root.contains(input)) return;
    ui.experimentQuery = input.value;
    refreshExperimentOverview(root, state(), ui, ctx.options);
    ctx.onStateChange?.();
  };
  root.addEventListener("click", onClick);
  root.addEventListener("input", onInput);
  return { refresh: () => refreshExperimentOverview(root, state(), ui, ctx.options), destroy: () => { root.removeEventListener("click", onClick); root.removeEventListener("input", onInput); } };
}
