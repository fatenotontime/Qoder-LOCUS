/**
 * 用例层（app layer）：文献证据路径 与 实验数据路径 **分开**。
 * v2：实验数据导入为**表格**；所有更正写**修订历史**；原件超限**拒绝**不截断。
 * AI：文献抽取走独立任务（services/ai.ts）；失败不冒充成功。
 */
import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import type {
  AdoptionRecord,
  AssetRecord,
  CardExtracted,
  ColumnMeta,
  ComparisonEntry,
  ComparisonGroup,
  ComparisonRecord,
  LitCardRecord,
  LocusState,
  MeasurementTableRecord,
  NameMappingRecord,
  PaperAttachment,
  RevisionEntry,
  SubquestionRecord,
  TopicRecord,
} from "../store.ts";
import { contentHash, rawHash } from "../store.ts";
import { AiError, extractLiterature, type AiConfig } from "./ai.ts";
import { profileGrid } from "./import-formats/profile.ts";
import type { Diagnostic, DetectedFormat, GridTable, ParseResult, ParseStatus } from "./import-formats/contracts.ts";

/** 原件大小上限（字节）。超过即拒绝导入，绝不静默截断。 */
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

export class AppError extends Error {
  readonly status: number;
  readonly details?: Record<string, unknown>;
  constructor(status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const now = () => new Date().toISOString();
const stripBom = (t: string) => t.replace(/^\uFEFF/, "");

/** 文献暂只支持 Markdown / 纯文本；其他格式解析器未配置，明确拒绝。 */
const LIT_EXT = new Set([".md", ".markdown", ".txt", ".text", ""]);
function assertLiteratureName(name: string): void {
  const ext = extname(name).toLowerCase();
  if (!LIT_EXT.has(ext)) throw new AppError(422, `文献暂只支持 Markdown/纯文本（.md/.markdown/.txt）；${ext} 解析器未配置。`);
}
/** 实验数据暂只支持 CSV/TSV；其他格式解析器未配置。 */
const CSV_EXT = new Set([".csv", ".tsv", ".txt", ""]);
function assertCsvName(name: string): void {
  const ext = extname(name).toLowerCase();
  if (!CSV_EXT.has(ext)) throw new AppError(422, `实验数据暂只支持 CSV（.csv/.tsv）；${ext} 解析器未配置。`);
}
function assertTextual(text: string): void {
  if (text.includes("\u0000")) throw new AppError(422, "文件疑似二进制/含不支持内容，已拒绝。请提供文本类文件。");
}
/** 内容查重（LIT07/5C）：按规范化指纹（跨路径一致）；附已有原件 id，重导时可定位既有引用，不死路。 */
export function assertUniqueHash(state: LocusState, fingerprint: string): void {
  const existing = state.assets.find((a) => (a.fingerprint ?? a.hash) === fingerprint);
  if (existing) throw new AppError(409, `已导入相同内容（文件 hash 相同），已拒收。已有原件：${existing.name}`, { existingAssetId: existing.id, existingName: existing.name });
}
/** 判断分隔符：以**首个非空行**为准（表头在首行才算常规表格）。返回 "," / "\t" / null。 */
export function detectDelimiter(text: string): "," | "\t" | null {
  const first = text.split(/\r?\n/).find((l) => l.trim() !== "");
  if (!first) return null;
  if (first.includes("\t")) return "\t";
  if (first.includes(",")) return ",";
  return null;
}

export function parseCsv(text: string, delim = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === delim) { row.push(cell); cell = ""; continue; }
    if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; continue; }
    if (ch === "\r") continue;
    cell += ch;
  }
  if (cell.length > 0 || row.length > 0) { row.push(cell); rows.push(row); }
  // 保留全空行：它们是表块边界（splitBlocks 依赖），由调用方自行过滤。
  return rows;
}

/** 自动判断表头行数：两级表头须符合**合并单元格**语义——第二级在首级空缺处有续列。 */
const NUMERIC_CELL = /^[-+]?\d*\.?\d+(e[-+]?\d+)?$/i;
function autoHeaderLevels(cleaned: string[][], h: number): number {
  const l1 = cleaned[h] ?? [];
  const l2 = cleaned[h + 1] ?? [];
  const first2 = (l2[0] ?? "").trim();
  if (/^[a-z]{1,3}\d{1,3}$/i.test(first2)) return 1; // 下一行像行号(r0/r1) → 单级
  const n2 = l2.filter((c) => c.trim() !== "").length;
  if (n2 < 2) return 1;
  // 第二级全为数值 → 是数据行而非列名（单级表头中间有空列时不误吞数据）。
  if (l2.every((c) => c.trim() === "" || NUMERIC_CELL.test(c.trim()))) return 1;
  return l2.some((c, i) => c.trim() !== "" && (l1[i] ?? "").trim() === "") ? 2 : 1;
}

/** 一个表块：标题行（单格行）归属其后的块；全空行是块边界。 */
export interface TableBlock {
  title: string | null;
  rows: string[][];
}

/** 按标题行/全空行把整文件切成多个表块（EnzymeML 导出常多表叠放）。零猜测保行：只有**块边界处**（尚无开块）的首列单格文本行按块格式语义作标题（文字进块名，不丢失）；开块中的单格行（如 r1 占位键行）一律保留入表体。 */
export function splitBlocks(rows: string[][]): TableBlock[] {
  const blocks: TableBlock[] = [];
  let cur: TableBlock | null = null;
  let lastTitle: string | null = null;
  const close = () => { if (cur && cur.rows.length) blocks.push(cur); cur = null; };
  for (const r of rows) {
    const filled = r.filter((c) => c.trim() !== "");
    if (filled.length === 0) { close(); continue; }
    if (!cur && filled.length === 1 && r.findIndex((c) => c.trim() !== "") === 0 && !NUMERIC_CELL.test(filled[0].trim())) {
      lastTitle = filled[0].trim(); continue;
    }
    if (!cur) cur = { title: lastTitle, rows: [] };
    cur.rows.push(r);
  }
  close();
  return blocks;
}

/**
 * 表分析（单个表块内）：识别表头（合并单元格两级时组名前向填充），首尾全空列裁剪。
 * **零猜测保行**：不删任何行——单格/非数字/占位行都可能是有效数据；
 * 疑似标题/备注/占位/块标记行只标 markerRows（保留原样，供人工核对）。
 * headerRows：1 / 2 / "auto"（默认自动）。
 */
export function analyseTable(rows: string[][], headerRows: 1 | 2 | "auto" = "auto"): { columns: string[]; body: string[][]; markerRows: number[] } {
  const nonEmpty = (r: string[]) => r.filter((c) => c.trim() !== "").length;
  let h = 0;
  for (let i = 0; i < Math.min(rows.length, 12); i++) {
    if (nonEmpty(rows[i]) >= 2) { h = i; break; }
  }
  const levels = headerRows === "auto" ? autoHeaderLevels(rows, h) : headerRows;
  // 宽度按“首/末非空列”裁剪（仅去掉首尾全空列，无损），按全部行计算。
  let first = Number.POSITIVE_INFINITY;
  let last = 0;
  for (const r of rows) r.forEach((c, i) => { if (c.trim() !== "") { if (i < first) first = i; if (i + 1 > last) last = i + 1; } });
  if (!Number.isFinite(first)) first = 0;
  const at = (r: string[] | undefined, i: number) => (r?.[first + i] ?? "").trim();
  let group = "";
  const columns = Array.from({ length: last - first }, (_, i) => {
    const a = at(rows[h], i);
    const b = levels === 2 ? at(rows[h + 1], i) : "";
    if (a) group = a;
    const parts = levels === 2 ? (a && b ? [a, b] : b ? [group, b] : a ? [a] : []) : a ? [a] : [];
    return parts.join("/") || `col${i + 1}`;
  });
  // 表头前的单格行（疑似标题/备注）也保留入表体，仅标注。
  const body = [...rows.slice(0, h), ...rows.slice(h + levels)]
    .map((r) => Array.from({ length: last - first }, (_, i) => at(r, i)));
  const headFilled = columns.filter((c) => !/^col\d+$/.test(c)).length;
  const markerRows: number[] = [];
  body.forEach((r, i) => {
    const idx = r.map((c, j) => (c !== "" ? j : -1)).filter((j) => j >= 0);
    // 单格/全空行：疑似标题、备注或占位（也可能是缺测值的有效数据行）→ 标注不删。
    if (idx.length <= 1) { markerRows.push(i); return; }
    // 块标记行：非空格集中在前缀列且远少于表头列数（如 "0,Time [min],…"）。
    if (idx.length * 2 <= headFilled && idx.every((j, k) => j === k)) markerRows.push(i);
  });
  return { columns, body, markerRows };
}

export function makeAsset(kind: AssetRecord["kind"], name: string, text: string, topicId?: string): AssetRecord {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_IMPORT_BYTES) {
    throw new AppError(413, `文件超过上限 ${MAX_IMPORT_BYTES} 字节，已拒绝导入（不截断）。请缩减后再试。`);
  }
  // hash=原始字节（保存后不重算）；fingerprint=逻辑内容指纹，仅用于查重（5C）。
  return { id: `ast_${randomUUID()}`, kind, name: name.trim() || "未命名", topicId: topicId || undefined, bytes, hash: rawHash(text), fingerprint: contentHash(text), text, createdAt: now() };
}

// ── 二进制原件承载与解析入库（M6 集成）──────────────────────
// 约定：二进制类资产的原件字节落在 M OriginalStore（state.json 外置），AssetRecord 只引用
// `originalId`＋`mediaType` 并保留可读摘要；文本类导入路径（文献 draft / 测量 CSV）保持不变。
/** M 识别到的文本类格式（走文献 draft 路径）。 */
const M_TEXT_FORMATS = new Set<DetectedFormat>(["pdf", "docx", "markdown", "text"]);
/** M 识别到的数据表类格式（走表格入库路径）。 */
const M_TABLE_FORMATS = new Set<DetectedFormat>(["xlsx", "csv", "tsv"]);

export function isMTextFormat(format: DetectedFormat): boolean {
  return M_TEXT_FORMATS.has(format);
}

/** 由 M 识别结果决定业务资产类别：文本类→literature，表类→measurement；unrecognized 按扩展名兜底。 */
export function binaryAssetKind(format: DetectedFormat, fileName: string): AssetRecord["kind"] {
  if (M_TEXT_FORMATS.has(format)) return "literature";
  if (M_TABLE_FORMATS.has(format)) return "measurement";
  const ext = extname(fileName).toLowerCase();
  return [".pdf", ".docx", ".doc", ".md", ".markdown", ".txt", ".text"].includes(ext) ? "literature" : "measurement";
}

/** 解析结果的可读摘要文本（仅文本类格式；表类返回空，数据落在表格记录中）。 */
export function parsedSummaryText(parsed: ParseResult): string {
  if (!M_TEXT_FORMATS.has(parsed.format)) return "";
  return parsed.textBlocks.map((b) => b.text).join("\n\n").trim();
}

export function documentOffsets(parsed: ParseResult): NonNullable<AssetRecord["documentBlocks"]> {
  const text = parsedSummaryText(parsed);
  let cursor = 0;
  return parsed.textBlocks.flatMap(({ text: block, origin }) => {
    const value = block.trim();
    const start = value ? text.indexOf(value, cursor) : -1;
    if (start < 0) return [];
    cursor = start + value.length;
    return [{ start, end: cursor, origin }];
  });
}
export interface BinaryAssetInput {
  documentBlocks?: AssetRecord["documentBlocks"];
  kind: AssetRecord["kind"];
  name: string;
  /** M OriginalStore 原件标识（`orig_<sha256>`）。 */
  originalId: string;
  mediaType: string;
  byteLength: number;
  /** 原始字节 sha256（与原件标识内 hash 一致）。 */
  hash: string;
  /** 可读摘要（文本类=解析正文；表类可空）。 */
  summary?: string;
  topicId?: string;
}

/** 建二进制类资产：原件外置引用（originalId/mediaType）；hash/fingerprint 均取原始字节 hash。 */
export function makeBinaryAsset(input: BinaryAssetInput): AssetRecord {
  if (input.byteLength > MAX_IMPORT_BYTES) {
    throw new AppError(413, `文件超过上限 ${MAX_IMPORT_BYTES} 字节，已拒绝导入（不截断）。请缩减后再试。`);
  }
  return {
    id: `ast_${randomUUID()}`, kind: input.kind, name: (input.name ?? "").trim() || "未命名",
    topicId: input.topicId || undefined, bytes: input.byteLength, hash: input.hash, fingerprint: input.hash,
    text: input.summary ?? "", documentBlocks: input.documentBlocks, originalId: input.originalId, mediaType: input.mediaType, createdAt: now(),
  };
}

export interface ParsedFileImport {
  state: LocusState;
  asset: AssetRecord;
  created: { tables: number; cards: number };
  status: ParseStatus;
  format: DetectedFormat;
  warnings: Diagnostic[];
  unknowns: Diagnostic[];
}

/** 由 M ParseResult 的网格建业务表格（口径对齐 importMeasurements：列/体/标记行同规则）。 */
function buildTablesFromGrids(asset: AssetRecord, grids: readonly GridTable[]): MeasurementTableRecord[] {
  const out: MeasurementTableRecord[] = [];
  grids.forEach((g, i) => {
    const a = analyseTable(g.rows.map((r) => [...r]), "auto");
    if (a.body.length === 0) return;
    const suffix = g.name ? ` · ${g.name}` : "";
    const idx = grids.length > 1 ? ` (${i + 1}/${grids.length})` : "";
    out.push({
      id: `tbl_${randomUUID()}`,
      assetId: asset.id,
      name: `${asset.name}${suffix}${idx}`,
      columns: a.columns,
      rows: a.body,
      columnMeta: a.columns.map<ColumnMeta>((cname) => ({ name: cname, unit: "", decision: "unreviewed" })),
      markerRows: a.markerRows,
      profile: profileGrid(g, { headerRows: "auto" }),
      gridOrigin: g.gridOrigin,
      note: "",
      revision: 1,
      history: [],
      createdAt: now(),
      updatedAt: now(),
    });
  });
  return out;
}

/**
 * 把一次二进制解析结果接入应用（不另建并行数据模型）：
 * - 数据表类（xlsx/csv/tsv）→ MeasurementTableRecord（含 M 画像与原始位置基址）。
 * - 文本类（pdf/docx/md/txt）→ 文献 draft 卡（mechanical，与 importLiterature draft 同口径）。
 * - status 非 ok 时如实透传给调用方；无可用派生内容时**不伪造**，仅归档并记明原因。
 * paperId 存在且资产为文献类时，同时建论文正文附件（卡片随附件归属论文）。
 */
export function importParsedFile(
  state: LocusState,
  asset: AssetRecord,
  parsed: ParseResult,
  opts: { topicId?: string; executionId?: string; paperId?: string; role?: PaperAttachment["role"]; version?: string } = {},
): ParsedFileImport {
  assertUniqueHash(state, asset.fingerprint!);
  const warnings = [...parsed.warnings];
  const unknowns = [...parsed.unknowns];
  if (opts.executionId && asset.kind === "measurement") asset = { ...asset, executionId: opts.executionId };
  let next: LocusState = { ...state, assets: [...state.assets, asset] };
  let tables = 0;
  let cards = 0;

  if (opts.paperId) {
    const paper = next.papers.find((p) => p.id === opts.paperId);
    if (!paper) throw new AppError(404, `论文条目不存在：${opts.paperId}`);
    if (asset.kind !== "literature") throw new AppError(422, "论文附件须为文献类原件（PDF/DOCX/MD/TXT）。");
    const attachment: PaperAttachment = { id: `att_${randomUUID()}`, paperId: paper.id, assetId: asset.id, role: opts.role ?? "fulltext", version: opts.version ?? "", createdAt: now() };
    next = { ...next, attachments: [...next.attachments, attachment] };
  }

  if (asset.kind === "measurement" && M_TABLE_FORMATS.has(parsed.format) && parsed.tables.length > 0) {
    const built = buildTablesFromGrids(asset, parsed.tables).map((t) => opts.executionId ? { ...t, executionId: opts.executionId } : t);
    if (built.length > 0) {
      next = { ...next, tables: [...next.tables, ...built] };
      tables = built.length;
    } else {
      unknowns.push({ code: "no_data_rows", message: "解析出网格但没有可核对的数据行（可能只有表头/空表）。原件已归档，不伪造数据行。" });
    }
  } else if (asset.kind === "literature" && M_TEXT_FORMATS.has(parsed.format) && !opts.paperId) {
    const text = parsedSummaryText(parsed);
    if (text) {
      const links = linkCardsToPaper(next, draftCards(asset.id, text));
      next = { ...next, cards: [...next.cards, ...links] };
      cards = links.length;
    } else {
      unknowns.push({ code: "no_extractable_text", message: `未从 ${parsed.format} 提取到可用文本（状态：${parsed.status}）。原件已归档可回取，不伪造内容。` });
    }
  } else if (asset.kind !== "protocol" && !opts.paperId) {
    // 类别与格式不匹配（如强制按测量导入 PDF）：归档原件但不产出业务对象，如实记明。
    unknowns.push({ code: "no_products", message: `格式 ${parsed.format} 未产出可用表格或文本（状态：${parsed.status}）。原件已归档。` });
  }
  // kind=protocol：仅归档原件（含可读摘要文本），后续由方案解析任务消费，不在此产出卡/表。

  return { state: next, asset, created: { tables, cards }, status: parsed.status, format: parsed.format, warnings, unknowns };
}

// ── 课题 / 子问题（TOP01）────────────────────────────────────
export function createTopic(state: LocusState, input: { name: string; researchQuestion: string }): { state: LocusState; topic: TopicRecord } {
  const name = (input.name ?? "").trim();
  const q = (input.researchQuestion ?? "").trim();
  if (!name) throw new AppError(422, "课题名称不能为空。");
  if (!q) throw new AppError(422, "研究问题不能为空。");
  const topic: TopicRecord = { id: `topic_${randomUUID()}`, name, researchQuestion: q, createdAt: now() };
  return { state: { ...state, topics: [...state.topics, topic] }, topic };
}

export function createSubquestion(
  state: LocusState,
  input: { topicId: string; question: string; kind?: "declared" | "exploratory" },
): { state: LocusState; subquestion: SubquestionRecord } {
  if (!state.topics.some((t) => t.id === input.topicId)) throw new AppError(404, `课题不存在：${input.topicId}`);
  const question = (input.question ?? "").trim();
  if (!question) throw new AppError(422, "子问题不能为空。");
  const subquestion: SubquestionRecord = {
    id: `subq_${randomUUID()}`,
    topicId: input.topicId,
    question,
    kind: input.kind === "exploratory" ? "exploratory" : "declared",
    createdAt: now(),
  };
  return { state: { ...state, subquestions: [...state.subquestions, subquestion] }, subquestion };
}

// ── 路径①：文献证据 ─────────────────────────────────────────
export interface ImportResult {
  state: LocusState;
  asset: AssetRecord;
  created: number;
  /** AI 模式：原始模型响应（供审计留存；不含认证头）。 */
  audit?: { raws: { index: number; content: string }[]; model: string };
  /** 新文献入库且已有比较快照 → 只提醒是否重比，不自动改结论（LIT10）。 */
  reminder?: boolean;
}

/** 机械草稿（开发调试保留，5C 明确标记）：逐段拆文本，不是知识抽取的产品体验。 */
function draftCards(assetId: string, text: string): LitCardRecord[] {
  return text
    .split(/\n{2,}|\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((p) => ({ ...newCard(assetId, p, { fields: {}, units: [], conditions: [] }, [], "draft"), mechanical: true }));
}

function newCard(
  assetId: string,
  rawText: string,
  extracted: CardExtracted,
  unknowns: string[],
  extraction: LitCardRecord["extraction"],
  sectionQuote?: string,
  secondaryCitation = false,
): LitCardRecord {
  return {
    id: `card_${randomUUID()}`,
    assetId,
    rawText,
    locator: { sectionQuote: sectionQuote ?? rawText.slice(0, 80) },
    extracted,
    unknowns,
    secondaryCitation,
    audit: "unreviewed",
    importance: null,
    note: "",
    reason: "",
    extraction,
    revision: 1,
    history: [],
    createdAt: now(),
    updatedAt: now(),
  };
}

/**
 * 卡片→论文条目归属（E3）：新建卡时按原件的论文附件解析，避免卡片游离在文献之外。
 * 无附件（仅导入未挂论文）时返回 undefined，保持字段可选、不补造归属。
 */
export function paperIdForAsset(state: LocusState, assetId: string): string | undefined {
  return state.attachments.find((a) => a.assetId === assetId)?.paperId;
}

/** 为缺归属的卡片补上论文条目（已有 paperId 者原样保留，不覆盖 AI 抽取写入的显式归属）。 */
function linkCardsToPaper(state: LocusState, cards: LitCardRecord[]): LitCardRecord[] {
  const paperIdOf = new Map<string, string | undefined>();
  return cards.map((c) => {
    if (c.paperId) return c;
    if (!paperIdOf.has(c.assetId)) paperIdOf.set(c.assetId, paperIdForAsset(state, c.assetId));
    const paperId = paperIdOf.get(c.assetId);
    return paperId ? { ...c, paperId } : c;
  });
}

/**
 * 导入文献文本 → 证据卡草稿。
 * mode="ai"：调用文献抽取任务（独立提示词/结构）；失败抛 AiError（不冒充成功、不降级为假 AI）。
 * mode="draft"：按行生成草稿（明确标注 extraction="draft"）。
 */
/** 导入第一阶段（同步）：校验 + 建原件 + 查重。AI job 在请求时先跑此步，早拒 409/413/422。 */
export function prepareLiterature(state: LocusState, input: { name: string; text: string; topicId?: string }): { asset: AssetRecord } {
  assertLiteratureName(input.name ?? "");
  const text = stripBom(input.text ?? "");
  const asset = makeAsset("literature", input.name ?? "", text, input.topicId);
  assertUniqueHash(state, asset.fingerprint!);
  return { asset };
}

/** 导入第二阶段：把已算好的卡追加到**传入的** state。AI job 完成时对最新 state 调用，不覆盖等待期编辑；查重复检。 */
export function applyLiterature(state: LocusState, asset: AssetRecord, cards: LitCardRecord[], topicId?: string, audit?: ImportResult["audit"]): ImportResult {
  assertUniqueHash(state, asset.fingerprint!);
  const reminder = state.comparisons.some((c) => !topicId || c.topicId === topicId);
  const linked = linkCardsToPaper(state, cards);
  return { state: { ...state, assets: [...state.assets, asset], cards: [...state.cards, ...linked] }, asset, created: linked.length, audit, reminder };
}

export async function importLiterature(
  state: LocusState,
  input: { name: string; text: string; mode?: "draft" | "ai"; topicId?: string },
  ai: AiConfig | null,
  onProgress?: (done: number, total: number) => void,
): Promise<ImportResult> {
  const { asset } = prepareLiterature(state, input);
  let cards: LitCardRecord[];
  let audit: ImportResult["audit"];
  if (input.mode === "ai") {
    if (!ai) throw new AppError(400, "未配置 AI：请在页面「AI 配置」填写 baseUrl / 模型 / Key。");
    const result = await extractLiterature(ai, asset.text, onProgress);
    cards = mapAiLiteratureCards(asset, result.cards);
    audit = { raws: result.raws, model: ai.model };
  } else {
    cards = draftCards(asset.id, asset.text);
  }
  return applyLiterature(state, asset, cards, input.topicId, audit);
}

/** 校验并映射文献抽取输出；结构不符即报错（不静默补造）；定位/片段须在原件中可匹配，否则明示不足。 */
export function mapAiLiteratureCards(asset: AssetRecord, cards: unknown[]): LitCardRecord[] {
  if (!Array.isArray(cards) || cards.length === 0) throw new AiError("文献抽取结果为空；未生成任何证据卡。");
  return cards.map((c) => {
    const card = c as {
      rawText?: string;
      locator?: { sectionQuote?: string };
      extracted?: { fields?: Record<string, string>; units?: string[]; conditions?: string[] };
      unknowns?: string[];
      secondaryCitation?: boolean;
    };
    const rawText = String(card.rawText ?? "").trim();
    if (!rawText) throw new AiError("文献抽取结果含空 rawText。");
    const unknowns = Array.isArray(card.unknowns) ? card.unknowns.map(String) : [];
    const quote = String(card.locator?.sectionQuote ?? "").trim();
    const rawMatches = asset.text.includes(rawText);
    let sectionQuote: string;
    if (quote && asset.text.includes(quote)) sectionQuote = quote;
    else if (rawMatches) sectionQuote = rawText.slice(0, 80);
    else sectionQuote = "";
    if (quote && !asset.text.includes(quote)) unknowns.push("定位引文未在原件中匹配（定位不足）");
    if (!rawMatches) unknowns.push("片段未在原件中逐字匹配（可能经模型改写，需人工核对）");
    const extracted: CardExtracted = {
      fields: card.extracted?.fields ?? {},
      units: Array.isArray(card.extracted?.units) ? card.extracted.units.map(String) : [],
      conditions: Array.isArray(card.extracted?.conditions) ? card.extracted.conditions.map(String) : [],
    };
    return newCard(asset.id, rawText, extracted, unknowns, "ai", sectionQuote, card.secondaryCitation === true);
  });
}

// 排除不再强制原因（2026-11-18 用户拍板：原因可选填）；改关键文本/字段/转引仍须原因。
const CARD_BLOCKING_AUDIT = new Set<LitCardRecord["audit"]>([]);

// ── 新旧卡片共存（合同 §4.6）：新壳最低 fail-closed 守卫 ─────

/** 新契约阅读壳判定：`knowledgeItemIds` 非空即语义以 knowledge.items 为准（§4.6.2）。 */
export function isStructuredShell(c: LitCardRecord | undefined): boolean {
  return !!c && Array.isArray(c.knowledgeItemIds) && c.knowledgeItemIds.length > 0;
}

/**
 * 新旧共存消费者守卫（§4.6.3/§4.6.9/§4.6.10）：
 * - 壳卡只要还有分项未确认，就拒绝整卡使用：不用概述文本或空 `extracted.fields` 兜底，
 *   也不静默剔除用户以为已选的项，而是要求逐项审阅或逐项选择。
 * - 全部分项已确认时，`audit` 由服务端派生为 confirm，此时整卡选择可等价展开为其分项。
 *   （壳卡的 audit 客户端不能自行设置：`reviewCard` 对壳的语义/审计改动一律 409。）
 */
export function assertLegacyCardConsumerUsable(card: LitCardRecord | undefined, entry: string): void {
  if (!isStructuredShell(card)) return;
  if (card && card.audit === "confirm") return;
  throw new AppError(
    422,
    `${entry}不能直接使用这张结构化知识壳：还有知识项待审。请到「知识」逐项核对确认（整卡将随分项自动派生状态），或改为逐项选择已确认的知识项。`,
    { code: "structured_knowledge_required" },
  );
}

export interface CardPatch {
  audit?: LitCardRecord["audit"];
  importance?: LitCardRecord["importance"];
  note?: string;
  reason?: string;
  rawText?: string;
  secondaryCitation?: boolean;
  extracted?: { fields?: Record<string, string>; units?: string[]; conditions?: string[] };
}

/** 人工核对证据卡：写修订历史；排除/改关键文本/改抽取字段/标转引须原因。 */
export function reviewCard(state: LocusState, id: string, patch: CardPatch): LocusState {
  const idx = state.cards.findIndex((c) => c.id === id);
  if (idx < 0) throw new AppError(404, `证据卡不存在：${id}`);
  const cur = state.cards[idx];
  // §4.6.5：旧端点对新壳的语义修改/整卡确认返回 409 并指向知识审阅入口；备注与重要度照常可改。
  if (isStructuredShell(cur)) {
    const semantic = patch.rawText !== undefined || patch.extracted !== undefined || patch.secondaryCitation !== undefined;
    if (semantic) {
      throw new AppError(409, "该卡是结构化知识阅读壳：内容、字段与转引须在知识分项中修改，旧卡片端点不双写（§4.6.2）。", { code: "structured_knowledge_required" });
    }
    if (patch.audit !== undefined && patch.audit !== cur.audit) {
      throw new AppError(409, "该卡是结构化知识阅读壳：审核状态由各知识项派生，不能整卡确认/排除（§4.6.5）。请到「知识」逐项确认。", { code: "structured_knowledge_required" });
    }
  }
  const reason = (patch.reason ?? cur.reason ?? "").trim();
  const textChanged = patch.rawText !== undefined && patch.rawText !== cur.rawText;
  const markingSecondary = patch.secondaryCitation === true && !cur.secondaryCitation;
  const fieldsChanged = patch.extracted?.fields !== undefined && JSON.stringify(patch.extracted.fields) !== JSON.stringify(cur.extracted.fields);
  const needsReason = (patch.audit !== undefined && CARD_BLOCKING_AUDIT.has(patch.audit)) || textChanged || markingSecondary || fieldsChanged;
  // 阻断性动作须给**本次**原因，不复用旧原因（旧原因解释的是上一次修改）。
  if (needsReason && !(patch.reason ?? "").trim()) throw new AppError(422, "修改关键文本或字段 / 标记转引，必须填写简短原因。");

  const diffs: [string, string, string][] = [];
  if (textChanged) diffs.push(["rawText", cur.rawText, patch.rawText!]);
  if (patch.audit !== undefined && patch.audit !== cur.audit) diffs.push(["audit", cur.audit, patch.audit]);
  if (patch.importance !== undefined && patch.importance !== cur.importance) diffs.push(["importance", String(cur.importance ?? ""), String(patch.importance ?? "")]);
  if (patch.note !== undefined && patch.note !== cur.note) diffs.push(["note", cur.note, patch.note]);
  if (patch.secondaryCitation !== undefined && patch.secondaryCitation !== cur.secondaryCitation) diffs.push(["secondaryCitation", String(cur.secondaryCitation), String(patch.secondaryCitation)]);
  const nextExtracted: CardExtracted = {
    fields: patch.extracted?.fields ?? cur.extracted.fields,
    units: patch.extracted?.units ?? cur.extracted.units,
    conditions: patch.extracted?.conditions ?? cur.extracted.conditions,
  };
  if (fieldsChanged) {
    const keys = new Set([...Object.keys(cur.extracted.fields), ...Object.keys(nextExtracted.fields)]);
    for (const k of keys) {
      const b = cur.extracted.fields[k] ?? "";
      const a = nextExtracted.fields[k] ?? "";
      if (a !== b) diffs.push([`extracted.fields.${k}`, b, a]);
    }
  }
  if (patch.extracted?.units !== undefined && patch.extracted.units.join("|") !== cur.extracted.units.join("|")) diffs.push(["extracted.units", cur.extracted.units.join("|"), patch.extracted.units.join("|")]);
  if (patch.extracted?.conditions !== undefined && patch.extracted.conditions.join("|") !== cur.extracted.conditions.join("|")) diffs.push(["extracted.conditions", cur.extracted.conditions.join("|"), patch.extracted.conditions.join("|")]);
  if (reason && reason !== cur.reason) diffs.push(["reason", cur.reason, reason]);

  const nextRev = cur.revision + (diffs.length ? 1 : 0);
  const history: RevisionEntry[] = [...cur.history];
  for (const [field, before, after] of diffs) history.push({ revision: nextRev, at: now(), field, before, after, reason });

  const next: LitCardRecord = {
    ...cur,
    rawText: patch.rawText ?? cur.rawText,
    extracted: nextExtracted,
    secondaryCitation: patch.secondaryCitation ?? cur.secondaryCitation,
    audit: patch.audit ?? cur.audit,
    importance: patch.importance !== undefined ? patch.importance : cur.importance,
    note: patch.note ?? cur.note,
    reason,
    revision: nextRev,
    history,
    updatedAt: now(),
  };
  const cards = state.cards.slice();
  cards[idx] = next;
  // 已入比较快照的卡被修改 → 标复核（不自动改快照，T15）。
  let comparisons = state.comparisons;
  if (nextRev > cur.revision) {
    comparisons = state.comparisons.map((cmp) => {
      const hit = cmp.groups.some((g) => g.entries.some((e) => e.cardId === id && e.cardRevision < nextRev));
      if (!hit || cmp.reviewFlags.some((f) => f.cardId === id && f.cardRevision === nextRev)) return cmp;
      return { ...cmp, reviewFlags: [...cmp.reviewFlags, { cardId: id, cardRevision: nextRev, at: now() }] };
    });
  }
  return { ...state, cards, comparisons };
}

// ── 候选库 / 补卡 / 组审 / 采用 / 映射 / 比较（4B）──────────
export type CandidateState = "unreviewed" | "pending" | "reviewed" | "adopted";

/** 候选库状态：跳过保持未复核；任务采用独立于核对（排除≠采用）。 */
export function candidateStateOf(card: LitCardRecord, adoptions: readonly AdoptionRecord[]): CandidateState {
  if (adoptions.some((a) => a.cardId === card.id && a.decision === "adopt")) return "adopted";
  if (card.audit === "need_info") return "pending";
  if (card.audit === "confirm" || card.audit === "exclude") return "reviewed";
  return "unreviewed"; // unreviewed / skip
}

/** 独立证据计数：转引（二手）与未确认不计（LIT08）。 */
export function independentEvidenceCount(state: LocusState, topicId?: string): number {
  return state.cards.filter((c) => {
    if (c.audit !== "confirm" || c.secondaryCitation) return false;
    if (!topicId) return true;
    return state.assets.find((a) => a.id === c.assetId)?.topicId === topicId;
  }).length;
}

/** 手动补卡：定位引文若给出必须与原件匹配；不给则明示定位不足，不得正式采用。 */
export function addManualCard(
  state: LocusState,
  input: { assetId: string; rawText: string; sectionQuote?: string; fields?: Record<string, string>; units?: string[]; conditions?: string[]; unknowns?: string[]; secondaryCitation?: boolean; reason?: string },
): { state: LocusState; card: LitCardRecord } {
  const asset = state.assets.find((a) => a.id === input.assetId);
  if (!asset) throw new AppError(404, `素材不存在：${input.assetId}`);
  if (asset.kind !== "literature") throw new AppError(422, "手动补卡仅用于文献路径；实验数据请按表格核对。");
  const rawText = (input.rawText ?? "").trim();
  if (!rawText) throw new AppError(422, "补卡内容不能为空。");
  const quote = (input.sectionQuote ?? "").trim();
  if (quote && !asset.text.includes(quote)) throw new AppError(422, "定位引文与原件不匹配；请粘贴原文中的连续片段，或留空（将明示定位不足）。");
  if (input.secondaryCitation && !(input.reason ?? "").trim()) throw new AppError(422, "标记综述转引（二手）必须填写依据。");
  const card = newCard(
    asset.id, rawText,
    { fields: input.fields ?? {}, units: input.units ?? [], conditions: input.conditions ?? [] },
    input.unknowns ?? [], "manual", quote || (asset.text.includes(rawText) ? rawText.slice(0, 80) : ""),
    input.secondaryCitation === true,
  );
  const paperId = paperIdForAsset(state, asset.id);
  const linked = paperId ? { ...card, paperId } : card;
  return { state: { ...state, cards: [...state.cards, linked] }, card: linked };
}

export interface BatchPreview {
  count: number;
  sharedConditions: string[];
  missing: string[];
  anomalies: string[];
  requiresAck: boolean;
}

/** 组审预览：先呈现共享条件/缺定位/缺项，未 ack 不得整组确认。 */
export function batchPreview(state: LocusState, ids: string[]): BatchPreview {
  const cards = ids.map((id) => {
    const c = state.cards.find((x) => x.id === id);
    if (!c) throw new AppError(404, `证据卡不存在：${id}`);
    return c;
  });
  const conditions = new Set<string>();
  const missing: string[] = [];
  const anomalies: string[] = [];
  for (const c of cards) {
    for (const u of c.extracted.units) conditions.add(`单位：${u}`);
    for (const cond of c.extracted.conditions) conditions.add(cond);
    if (!c.locator.sectionQuote) missing.push(c.id);
    if (c.unknowns.length > 0) anomalies.push(c.id);
  }
  return { count: cards.length, sharedConditions: [...conditions], missing, anomalies, requiresAck: cards.length > 1 };
}

export function batchConfirm(state: LocusState, ids: string[], ack: boolean): LocusState {
  const preview = batchPreview(state, ids);
  if (preview.requiresAck && !ack) throw new AppError(422, "批量确认前必须先呈现共享条件/缺项/异常并勾选确认。");
  let s = state;
  for (const id of ids) s = reviewCard(s, id, { audit: "confirm" });
  return s;
}

/** 任务采用/排除：独立维度；采用须已确认且有定位；一卡可被多任务引用。 */
export function upsertAdoption(
  state: LocusState,
  input: { cardId: string; subquestionId: string; decision: "adopt" | "exclude"; reason?: string },
): { state: LocusState; adoption: AdoptionRecord } {
  const card = state.cards.find((c) => c.id === input.cardId);
  if (!card) throw new AppError(404, `证据卡不存在：${input.cardId}`);
  if (!state.subquestions.some((q) => q.id === input.subquestionId)) throw new AppError(404, `子问题不存在：${input.subquestionId}`);
  if (input.decision !== "adopt" && input.decision !== "exclude") throw new AppError(422, "采用决定只能是 adopt / exclude。");
  // 新壳不能整壳采用（§4.6.8：不得把壳与其知识项算两份证据）；排除该壳仍允许，用于清理候选。
  if (input.decision === "adopt") assertLegacyCardConsumerUsable(card, "任务采用");
  const reason = (input.reason ?? "").trim();
  if (input.decision === "adopt" && (card.audit !== "confirm" || !card.locator.sectionQuote)) {
    throw new AppError(422, "不足以正式采用：核对未确认或缺少原文定位（可先暂存搜索，不用于正式判断）。");
  }
  if (input.decision === "exclude" && !reason) throw new AppError(422, "任务排除必须填写简短原因。");
  const existing = state.adoptions.find((a) => a.cardId === input.cardId && a.subquestionId === input.subquestionId);
  if (existing) {
    const diffs: [string, string, string][] = [];
    if (existing.decision !== input.decision) diffs.push(["decision", existing.decision, input.decision]);
    if (reason !== existing.reason) diffs.push(["reason", existing.reason, reason]);
    if (existing.cardRevision !== card.revision) diffs.push(["cardRevision", String(existing.cardRevision), String(card.revision)]);
    const nextRev = existing.revision + (diffs.length ? 1 : 0);
    const history = [...existing.history];
    for (const [field, before, after] of diffs) history.push({ revision: nextRev, at: now(), field, before, after, reason });
    const adoption: AdoptionRecord = { ...existing, decision: input.decision, reason, cardRevision: card.revision, revision: nextRev, history, updatedAt: now() };
    return { state: { ...state, adoptions: state.adoptions.map((a) => (a.id === adoption.id ? adoption : a)) }, adoption };
  }
  const adoption: AdoptionRecord = {
    id: `adp_${randomUUID()}`, cardId: card.id, subquestionId: input.subquestionId, decision: input.decision, reason,
    cardRevision: card.revision, revision: 1, history: [], createdAt: now(), updatedAt: now(),
  };
  return { state: { ...state, adoptions: [...state.adoptions, adoption] }, adoption };
}

/** 命名映射：原名保留，依据必填；禁止仅按同名自动合并（LIT09）。 */
export function createMapping(state: LocusState, input: { original: string; mapped: string; basis: string; topicId?: string }): { state: LocusState; mapping: NameMappingRecord } {
  const original = (input.original ?? "").trim();
  const mapped = (input.mapped ?? "").trim();
  const basis = (input.basis ?? "").trim();
  if (!original || !mapped) throw new AppError(422, "原名与映射名均不能为空。");
  if (!basis) throw new AppError(422, "命名映射必须有来源依据；禁止仅按同名自动合并。");
  if (input.topicId && !state.topics.some((t) => t.id === input.topicId)) throw new AppError(404, `课题不存在：${input.topicId}`);
  const mapping: NameMappingRecord = { id: `map_${randomUUID()}`, topicId: input.topicId || undefined, original, mapped, basis, createdAt: now() };
  return { state: { ...state, mappings: [...state.mappings, mapping] }, mapping };
}

/**
 * 条件差异/分歧比较：仅已确认证据卡可入；固定卡 revision 与全部输入口径；
 * 不自动合并/平均；追加式新快照，不覆盖旧结论（LIT10）。
 */
export function createComparison(
  state: LocusState,
  input: { topicId: string; subquestionId?: string; cardIds: string[]; filters?: string[]; conversions?: string[]; exclusions?: string[]; note?: string },
): { state: LocusState; comparison: ComparisonRecord } {
  if (!state.topics.some((t) => t.id === input.topicId)) throw new AppError(404, `课题不存在：${input.topicId}`);
  if (input.subquestionId && !state.subquestions.some((q) => q.id === input.subquestionId && q.topicId === input.topicId)) throw new AppError(404, "子问题不存在或不属于该课题。");
  const ids = input.cardIds ?? [];
  if (ids.length === 0) throw new AppError(422, "比较至少选择一张证据卡。");
  const cards = ids.map((id) => {
    const c = state.cards.find((x) => x.id === id);
    if (!c) throw new AppError(404, `证据卡不存在：${id}`);
    assertLegacyCardConsumerUsable(c, "比较");
    if (c.audit !== "confirm") throw new AppError(422, `证据卡 ${id} 未确认，不能进入正式比较（先核对）。`);
    if (state.assets.find((a) => a.id === c.assetId)?.topicId !== input.topicId) throw new AppError(422, `证据卡 ${id} 不属于该课题。`);
    return c;
  });
  const mappings = state.mappings.filter((m) => !m.topicId || m.topicId === input.topicId);
  const entries: ComparisonEntry[] = [];
  for (const c of cards) {
    const fields = Object.entries(c.extracted.fields);
    const unit = c.extracted.units.length === 1 ? c.extracted.units[0] : "";
    if (fields.length === 0) {
      entries.push({ cardId: c.id, cardRevision: c.revision, originalName: "(原文片段)", mappedName: "(原文片段)", value: c.rawText, unit, conditions: c.extracted.conditions });
      continue;
    }
    for (const [name, value] of fields) {
      const m = mappings.find((x) => x.original === name);
      entries.push({ cardId: c.id, cardRevision: c.revision, originalName: name, mappedName: m?.mapped ?? name, value, unit, conditions: c.extracted.conditions });
    }
  }
  const byName = new Map<string, ComparisonEntry[]>();
  for (const e of entries) byName.set(e.mappedName, [...(byName.get(e.mappedName) ?? []), e]);
  const groups: ComparisonGroup[] = [...byName.entries()].map(([name, es]) => {
    const unresolved: string[] = [];
    for (const e of es) {
      const card = cards.find((c) => c.id === e.cardId)!;
      if (card.unknowns.length > 0) unresolved.push(`卡 ${e.cardId} 有缺项：${card.unknowns.join("、")}`);
      if (!e.unit) unresolved.push(`卡 ${e.cardId}「${e.originalName}」单位未明`);
      if (card.extracted.units.length > 1) unresolved.push(`卡 ${e.cardId} 多单位未与字段关联`);
      if (card.secondaryCitation) unresolved.push(`卡 ${e.cardId} 为综述转引（二手），不计独立证据`);
    }
    let divergence: ComparisonGroup["divergence"] = "single";
    if (es.length > 1) {
      const values = new Set(es.map((e) => e.value));
      const condSets = new Set(es.map((e) => [...e.conditions].sort().join("|")));
      divergence = values.size > 1 ? "value_diff" : condSets.size > 1 ? "conditions_diff" : "consistent";
    }
    return { name, entries: es, divergence, unresolved: [...new Set(unresolved)] };
  });
  const filters = input.filters ?? [];
  const conversions = input.conversions ?? [];
  const exclusions = input.exclusions ?? [];
  const mappingIds = mappings.map((m) => m.id);
  const dataRevision = contentHash(JSON.stringify({ entries, filters, conversions, exclusions, mappingIds }));
  const comparison: ComparisonRecord = {
    id: `cmp_${randomUUID()}`, topicId: input.topicId, subquestionId: input.subquestionId || undefined,
    snapshot: { dataRevision, filters, conversions, exclusions, mappingIds, pinnedAt: now() },
    groups, reviewFlags: [], note: input.note ?? "", createdAt: now(),
  };
  return { state: { ...state, comparisons: [...state.comparisons, comparison] }, comparison };
}

// ── 路径②：实验数据（保留表格结构）─────────────────────────
/** 格式 profile：解析规则只在声明的 profile 内生效；auto 仅判定一次，可人工 override。 */
export type FormatProfile = "plain-table" | "enzymeML-blocks";

export function detectProfile(rows: string[][]): FormatProfile {
  const blocks = splitBlocks(rows);
  if (blocks.length > 1 || blocks.some((b) => b.title)) return "enzymeML-blocks";
  const cleaned = (blocks[0]?.rows ?? []).filter((r) => r.filter((c) => c.trim() !== "").length >= 2);
  return autoHeaderLevels(cleaned, 0) === 2 ? "enzymeML-blocks" : "plain-table";
}

/**
 * 导入 CSV/TSV → **一张或多张表格**（保留行列结构），供按表/列核对。
 * profile：plain-table（单表矩形）/ enzymeML-blocks（标题行+分块+合并表头+标记行）/ 默认 auto 判定。
 */
export function importMeasurements(state: LocusState, input: { name: string; csv: string; topicId?: string; headerRows?: 1 | 2 | "auto"; profile?: FormatProfile | "auto"; origin?: "user" | "public" | "reconstructed" }): ImportResult {
  const name = input.name ?? "";
  assertCsvName(name);
  const text = stripBom(input.csv ?? "");
  assertTextual(text);
  const asset = makeAsset("measurement", name, text, input.topicId);
  assertUniqueHash(state, asset.fingerprint!);
  // 分隔符判定：首行无 ,/\t → 视为仪器导出等非表格格式（解析器未配置），明确拒绝，不硬解析成垃圾表。
  const delim = detectDelimiter(asset.text);
  if (!delim) throw new AppError(422, "首行未发现分隔符（可能是带前置标题的 CSV 或仪器导出格式）。请移除标题行、或用带表头在首行的 CSV/TSV。");
  const rows = parseCsv(asset.text, delim);
  if (rows.length < 2) throw new AppError(422, "表格至少需要表头 + 一行数据。");
  // 整文件可能叠放多张表：按标题行/空行分块，每块独立识别表头与数据行。
  const profile = input.profile === "plain-table" || input.profile === "enzymeML-blocks" ? input.profile : detectProfile(rows);
  const parsed = (profile === "plain-table"
    ? [{ title: null as string | null, ...analyseTable(rows, input.headerRows ?? "auto") }]
    : splitBlocks(rows).map((b) => ({ title: b.title, ...analyseTable(b.rows, input.headerRows ?? "auto") }))
  ).filter((b) => b.body.length > 0);
  if (parsed.length === 0) throw new AppError(422, "解析后没有可核对的数据行（可能只有表头或章节标记）。");
  const tables = parsed.map((b, i) => {
    const suffix = b.title ? ` · ${b.title}` : "";
    const idx = parsed.length > 1 ? ` (${i + 1}/${parsed.length})` : "";
    const table: MeasurementTableRecord = {
      id: `tbl_${randomUUID()}`,
      assetId: asset.id,
      name: `${asset.name}${suffix}${idx}`,
      columns: b.columns,
      rows: b.body,
      columnMeta: b.columns.map<ColumnMeta>((cname) => ({ name: cname, unit: "", decision: "unreviewed" })),
      markerRows: b.markerRows,
      origin: input.origin === "public" || input.origin === "reconstructed" ? input.origin : undefined,
      note: "",
      revision: 1,
      history: [],
      createdAt: now(),
      updatedAt: now(),
    };
    return table;
  });
  const created = tables.reduce((n, t) => n + t.rows.length, 0);
  return { state: { ...state, assets: [...state.assets, asset], tables: [...state.tables, ...tables] }, asset, created };
}

export interface TablePatch {
  columnUpdates?: { index: number; unit?: string; decision?: ColumnMeta["decision"] }[];
  cellUpdates?: { row: number; col: number; value: string }[];
  note?: string;
  reason?: string;
}

/** 按表/列核对表格：写修订历史；**改单元格数值必须给原因**。 */
export function reviewTable(state: LocusState, id: string, patch: TablePatch): LocusState {
  const idx = state.tables.findIndex((t) => t.id === id);
  if (idx < 0) throw new AppError(404, `表格不存在：${id}`);
  const cur = state.tables[idx];
  const reason = (patch.reason ?? "").trim();
  const cellUpdates = patch.cellUpdates ?? [];
  if (cellUpdates.length > 0 && !reason) throw new AppError(422, "修改单元格数值必须填写简短原因。");

  const diffs: [string, string, string][] = [];
  const columnMeta = cur.columnMeta.map((m) => ({ ...m }));
  for (const u of patch.columnUpdates ?? []) {
    const m = columnMeta[u.index];
    if (!m) throw new AppError(422, `列索引无效：${u.index}`);
    if (u.unit !== undefined && u.unit !== m.unit) { diffs.push([`col[${u.index}].unit`, m.unit, u.unit]); (columnMeta[u.index] as { unit: string }).unit = u.unit; }
    if (u.decision !== undefined && u.decision !== m.decision) { diffs.push([`col[${u.index}].decision`, m.decision, u.decision]); (columnMeta[u.index] as { decision: ColumnMeta["decision"] }).decision = u.decision; }
  }
  const rows = cur.rows.map((r) => r.slice());
  for (const c of cellUpdates) {
    const before = rows[c.row]?.[c.col];
    if (before === undefined) throw new AppError(422, `单元格越界：r${c.row},c${c.col}`);
    if (before !== c.value) { diffs.push([`cell[${c.row}][${c.col}]`, before, c.value]); rows[c.row][c.col] = c.value; }
  }
  if (patch.note !== undefined && patch.note !== cur.note) diffs.push(["note", cur.note, patch.note]);

  const nextRev = cur.revision + (diffs.length ? 1 : 0);
  const history: RevisionEntry[] = [...cur.history];
  for (const [field, before, after] of diffs) history.push({ revision: nextRev, at: now(), field, before, after, reason });

  const next: MeasurementTableRecord = {
    ...cur,
    rows,
    columnMeta,
    note: patch.note ?? cur.note,
    revision: nextRev,
    history,
    updatedAt: now(),
  };
  const tables = state.tables.slice();
  tables[idx] = next;
  return { ...state, tables };
}

// ── 原件回查 ────────────────────────────────────────────────
export interface SourceView {
  asset: AssetRecord;
  points: { id: string; kind: "card" | "table"; locate: string }[];
}

export function sourceView(state: LocusState, assetId: string): SourceView {
  const asset = state.assets.find((a) => a.id === assetId);
  if (!asset) throw new AppError(404, `素材不存在：${assetId}`);
  const points: SourceView["points"] = [];
  for (const c of state.cards) if (c.assetId === assetId) points.push({ id: c.id, kind: "card", locate: c.locator.sectionQuote });
  for (const t of state.tables) if (t.assetId === assetId) points.push({ id: t.id, kind: "table", locate: `表格《${t.name}》 ${t.rows.length} 行 × ${t.columns.length} 列` });
  return { asset, points };
}
