export const DATABASE_TYPES = {
  comparison: {
    title: "观测与对照", purpose: "按对象、处理条件和指标比较观测、估计或实验结果。",
    fields: { subject: "对象", condition: "条件", metric: "指标", value: "观察值", unit: "单位" },
    required: ["subject", "metric", "value"], labels: ["condition", "metric", "unit"],
  },
  series: {
    title: "时间序列", purpose: "按时间点与通道整理重复测量。",
    fields: { time: "时间点", channel: "通道或分组", metric: "指标", value: "测量值", unit: "单位", timeUnit: "时间单位" },
    required: ["time", "channel", "value"], labels: ["channel", "metric", "unit", "timeUnit"],
  },
  archive: {
    title: "数据与材料索引", purpose: "登记图片、谱图和附件的编号、类别与原件索引。",
    fields: { subject: "对象或编号", category: "类别", reference: "原件标识", description: "说明" },
    required: ["subject", "reference"], labels: ["category"],
  },
};

export const DARWIN_TOPIC = "topic_f6bff443-3f74-4677-810d-0c15c7d06bf0";
export const DARWIN_DATABASE = "darwin-observations";
export const EXTENSION_TABLE = "darwin-extension-observations";
export const EXTENSION_PATH = "/demo-data/originals/extension/database-observations.csv";
const originalTitles = {
  "darwin-flotation.csv": "达尔文漂浮观察（文献重构）",
  "darwin-dispersal-estimates.csv": "海流传播估计与海试（文献重构）",
};

export const COLUMN_NAMES_ZH = {
  item: "观察对象", fresh_float_days: "新鲜样漂浮时长（天）", dried_float_days: "干燥样漂浮时长（天）",
  germinated_after: "随后萌发", note: "原文备注", source_page: "原文页码",
  estimate: "估计或观察项", value: "原始记载", condition: "条件或依据",
};

const objects = {
  "ripe hazel-nuts": "成熟榛子", "asparagus plant with ripe berries": "带熟果的芦笋",
  "Helosciadium (ripe seeds)": "Helosciadium（成熟种子）",
  "seeds of smaller plants floated across sea": "小型植物种子的海上扩散",
  "Martens' sea trials": "马滕斯海试", "caveat recorded by author": "达尔文关于波浪的限定",
};

export function sourceTitle(table) { return originalTitles[table.name] ?? table.name; }

function draftRow(source, index, fields, suffix = "", location = "导入原表") {
  return {
    id: [source.id, source.revision, index, suffix].join(":"), fields, status: "pending",
    source: { id: source.id, revision: source.revision, title: sourceTitle(source), row: index + 1,
      file: source.id === EXTENSION_TABLE ? EXTENSION_PATH : undefined, location,
      raw: source.rows[index], columns: source.columns },
  };
}

export function extensionSource(csv) {
  const lines = csv.trim().split(/\r?\n/).map((line) => line.split(","));
  return { id: EXTENSION_TABLE, revision: 1, name: "延伸实验漂浮计数（模拟）", columns: lines[0], rows: lines.slice(1) };
}

export function suggestedDatabases(state, topicId, extension) {
  if (!topicId) return [];
  const existing = (state.researchDatabases ?? []).filter((db) => db.topicId === topicId);
  if (topicId !== DARWIN_TOPIC || existing.some((db) => db.id === DARWIN_DATABASE)) return existing;
  const assets = new Set(state.assets.filter((asset) => asset.topicId === topicId).map((asset) => asset.id));
  const tables = state.tables.filter((table) => assets.has(table.assetId));
  const known = tables.filter((table) => Object.hasOwn(originalTitles, table.name));
  if (!known.length) return existing;
  const converted = known.flatMap((source) => source.rows.flatMap((row, index) => {
    const cell = Object.fromEntries(source.columns.map((key, col) => [key, row[col] ?? ""]));
    const page = cell.source_page ? "文献重构 · 原文第 " + cell.source_page + " 页" : "文献重构";
    const present = (value) => value && !/^[-—]$/.test(value);
    if (cell.estimate) {
      return [draftRow(source, index, { subject: objects[cell.estimate] ?? cell.estimate,
        condition: cell.condition, metric: "文献估计或观察", value: cell.value, unit: "" }, "estimate", page)];
    }
    const subject = objects[cell.item] ?? cell.item;
    if (!subject) return [];
    const translate = { "0(sank immediately)": "立即下沉", "2(sank)": "2（下沉）", "few days immersion": "浸泡数日", yes: "有", no: "无", "nearly all": "几乎全部" };
    return [
      ["新鲜", "漂浮时长", cell.fresh_float_days, /^\d|^[<>]/.test(cell.fresh_float_days ?? "") ? "天" : ""],
      ["干燥", "漂浮时长", cell.dried_float_days, /^\d|^[<>]/.test(cell.dried_float_days ?? "") ? "天" : ""],
      ["浸泡后", "萌发情况", cell.germinated_after, ""],
    ].flatMap(([condition, metric, value, unit], k) => present(value) ? [
      draftRow(source, index, { subject, condition, metric, value: translate[value] ?? value, unit }, String(k), page),
    ] : []);
  })).map((row) => ({ ...row, status: "confirmed" }));
  const simulated = extension?.rows.flatMap((row, index) => row[0] && row[4] !== "" ? [
    draftRow(extension, index, { subject: "延伸实验 " + row[0], condition: row[2] + " · " + row[3] + " · " + row[1] + " 秒",
      metric: "仍漂浮的样本数", value: row[4], unit: "个" }, "extension", "模拟样本 · 非本地实测"),
  ] : []) ?? [];
  return [{ id: DARWIN_DATABASE, topicId, type: "comparison", name: "达尔文漂浮与萌发证据库",
    rows: [...converted, ...simulated], imports: [] }, ...existing];
}

export function databaseDraftRows(database, source, start, end, reply) {
  const type = DATABASE_TYPES[database.type];
  const fields = Object.keys(type.fields);
  const used = new Set(database.rows.map((row) => row.id));
  const result = [];
  const evidenceKind = source.id === EXTENSION_TABLE ? "模拟样本 · 非本地实测" :
    source.origin === "reconstructed" ? "历史文献重构 · 非本地实测" : source.note?.includes("教学模拟") ? "教学模拟 · 非本地实测" : "用户导入";
  const entries = Object.entries;
  for (const mapping of (Array.isArray(reply?.mappings) ? reply.mappings : []).slice(0, 12)) {
    const columns = mapping?.columns && typeof mapping.columns === "object" ? mapping.columns : {};
    const labels = mapping?.labels && typeof mapping.labels === "object" ? mapping.labels : {};
    const verified = entries(columns).filter(([key, col]) => fields.includes(key) && Number.isInteger(col) && col >= 0 && col < source.columns.length);
    if (!verified.length) continue;
    const fixed = entries(labels).filter(([key, value]) => type.labels.includes(key) && typeof value === "string" && value.trim())
      .map(([key, value]) => [key, value.trim().slice(0, 100)]);
    for (let index = start; index < end; index++) {
      const raw = source.rows[index];
      const values = { ...Object.fromEntries(fixed), ...Object.fromEntries(verified.map(([key, col]) => [key, raw[col]?.trim() ?? ""])) };
      const available = (value) => value && !/^[-—]$/.test(value);
      if (!type.required.every((key) => available(values[key]))) continue;
      if (database.type === "series" && !/^\d+(?:\.\d+)?$|^\d{4}-\d{2}-\d{2}(?:T[\d:.+-]+Z?)?$/.test(values.time)) continue;
      const signature = JSON.stringify([verified.sort(([a], [b]) => a.localeCompare(b)), Object.entries(values).sort(([a], [b]) => a.localeCompare(b))]);
      const row = draftRow(source, index, values, signature, evidenceKind);
      if (!used.has(row.id)) { result.push(row); used.add(row.id); }
    }
  }
  return result;
}

