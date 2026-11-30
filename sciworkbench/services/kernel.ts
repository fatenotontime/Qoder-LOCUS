import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { contentHash, type AnalysisTaskRecord, type ContextSnapshot, type LocusState, type TableRecord } from "../store.ts";
import { AppError, makeAsset } from "./app.ts";
import { supportedKernelSpec } from "../public/lib/kernel-spec.js";

const SCRIPT_PATH = fileURLToPath(new URL("./kernel.py", import.meta.url));
const MAX_ROWS = 10_000;
const MAX_BYTES = 2 * 1024 * 1024;

export type KernelSpec = { recipe: "paired_values"; tableId: string; item: string; before: string; after: string; unit: string }
  | { recipe: "series"; tableId: string; x: string; y: string; unit: string };
type Observation = { kind: "exact" | "missing" | "unknown" | "immediate" | "lower" | "upper"; value: number | null; raw: string };
export interface KernelRun {
  readonly id: string;
  readonly at: string;
  readonly snapshot: ContextSnapshot;
  readonly source: { tableId: string; revision: number; assetId: string; hash: string };
  readonly spec: KernelSpec;
  readonly scriptHash: string;
  readonly python: string;
  readonly rows: { label: string; sourceRow: number; x: Observation; y: Observation; delta: number | null }[];
  readonly omitted: { sourceRow: number; reason: string }[];
}

function cellKind(raw: string) {
  const value = raw.trim();
  if (!value || ["-", "—", "NA", "N/A"].includes(value)) return "空缺";
  if (/^(?:[<>]=?|[≤≥])\s*[+-]?(?:\d+|\.\d)/.test(value)) return "边界值";
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value))) return "数字";
  return "文本或限定写法";
}

export function analysisTableProfile(state: LocusState, task: AnalysisTaskRecord) {
  const selected = new Set([...task.core, ...task.optional.filter((o) => o.included).map((o) => o.ref)]
    .filter((r) => r.kind === "table").map((r) => r.id));
  return state.tables.filter((table) => selected.has(table.id)).map((table) => ({
    tableId: table.id, revision: table.revision, name: table.name,
    rowCount: table.rows.length, columnCount: table.columns.length, profiledRows: Math.min(table.rows.length, 3000),
    columns: table.columns.slice(0, 64).map((name, index) => {
      const counts: Record<string, number> = {};
      const distinct = new Set<string>();
      for (let rowIndex = 0; rowIndex < Math.min(table.rows.length, 3000); rowIndex++) {
        const raw = table.rows[rowIndex][index] ?? "";
        const kind = cellKind(raw);
        counts[kind] = (counts[kind] ?? 0) + 1;
        if (distinct.size < 64 && raw.trim()) distinct.add(raw.trim().slice(0, 90));
      }
      return { name, unit: table.columnMeta[index]?.unit || null, counts, exampleValues: [...distinct].slice(0, 5) };
    }),
    supportedPreset: supportedKernelSpec(table),
  }));
}

export function validateKernelSpec(state: LocusState, task: AnalysisTaskRecord, candidate?: unknown): { spec: KernelSpec; table: TableRecord; rows: string[][] } {
  const tables = state.tables.filter((table) => task.core.some((ref) => ref.kind === "table" && ref.id === table.id));
  const proposed = candidate ?? tables.map(supportedKernelSpec).find(Boolean);
  if (!proposed || typeof proposed !== "object") throw new AppError(422, "请先选择核心数据表并取得支持 Python 的方法推荐。");
  const o = proposed as Record<string, unknown>;
  const table = tables.find((item) => item.id === o.tableId);
  if (!table) throw new AppError(422, "Python 模板只能读取本任务的核心数据表。");
  if (!table.rows.length || table.rows.length > MAX_ROWS) throw new AppError(422, "Python 模板需要 1–10000 行数据。");
  const column = (key: string) => {
    const name = o[key];
    if (typeof name !== "string" || table.columns.filter((c) => c === name).length !== 1) {
      throw new AppError(422, "推荐的字段不存在或表头有重名。");
    }
    return name;
  };
  const unit = typeof o.unit === "string" ? o.unit.trim().slice(0, 32) : "";
  let spec: KernelSpec;
  let cols: string[];
  if (o.recipe === "paired_values") {
    const item = column("item"), before = column("before"), after = column("after");
    spec = { recipe: "paired_values", tableId: table.id, item, before, after, unit };
    cols = [item, before, after];
    const a = table.columnMeta[table.columns.indexOf(before)]?.unit?.trim();
    const b = table.columnMeta[table.columns.indexOf(after)]?.unit?.trim();
    if (a && b && a !== b) throw new AppError(422, "两列单位不同，请先明确统一单位的处理方法。");
    if ((a || b) && !(unit === a || unit === b)) throw new AppError(422, "推荐单位与已知列单位不一致。");
  } else if (o.recipe === "series") {
    const x = column("x"), y = column("y");
    spec = { recipe: "series", tableId: table.id, x, y, unit };
    cols = [x, y];
    const declared = table.columnMeta[table.columns.indexOf(y)]?.unit?.trim();
    if (declared && unit !== declared) throw new AppError(422, "推荐单位和纵轴列的单位不一致。");
  } else {
    throw new AppError(422, "Python 模板未获支持。");
  }
  if (new Set(cols).size !== cols.length) throw new AppError(422, "模板需要互不相同的字段。");
  const positions = cols.map((c) => table.columns.indexOf(c));
  const rows = table.rows.map((row) => positions.map((index) => row[index] ?? ""));
  return { table, spec, rows };
}

export async function runPython(spec: KernelSpec, rows: string[][], report?: (stage: "python") => void): Promise<Pick<KernelRun, "scriptHash" | "python" | "rows" | "omitted">> {
  const input = JSON.stringify({ recipe: spec.recipe, rows });
  if (Buffer.byteLength(input) > MAX_BYTES) throw new AppError(413, "模板输入过大，请缩小数据表范围。");
  const scriptHash = contentHash(readFileSync(SCRIPT_PATH, "utf8").replace(/\r\n/g, "\n"));
  const executable = process.env.LOCUS_PYTHON_EXECUTABLE || (process.platform === "win32" ? "python" : "python3");
  return new Promise((resolve, reject) => {
    // 固定代码，输入走 stdin。隔离模式避免导入用户的 Python 包或配置。
    const child = spawn(executable, ["-I", "-X", "utf8", SCRIPT_PATH], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, timeout: 10000 });
    let output = "", bytes = 0;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (part: string) => {
      bytes += Buffer.byteLength(part);
      if (bytes > 8 * MAX_BYTES) { child.kill(); return; }
      output += part;
      const ready = /^LOCUS_PYTHON_READY\r?\n/.exec(output);
      if (ready) {
        output = output.slice(ready[0].length);
        report?.("python");
      }
    });
    child.stdin.on("error", () => {}); // 进程退出的原因统一通过 error / close 报告。
    child.on("error", () => reject(new AppError(503, "Python 内核不可用，请检查服务器的 Python 3 环境。")));
    child.on("close", (code) => {
      if (code !== 0) { reject(new AppError(422, "Python 模板运行未完成，请复核输入数据或稍后重试。")); return; }
      try {
        const parsed = JSON.parse(output);
        if (!Array.isArray(parsed.rows) || !Array.isArray(parsed.omitted) || !parsed.python) throw new Error();
        if (!parsed.rows.length) { reject(new AppError(422, "没有符合该模板的有效数据行，请检查字段选择和数据类型。")); return; }
        resolve({ ...parsed, scriptHash });
      } catch { reject(new AppError(502, "Python 内核运行回执不可读取。")); }
    });
    child.stdin.end(input, "utf8");
  });
}

export function kernelResultTable(state: LocusState, task: AnalysisTaskRecord, run: KernelRun) {
  const existing = state.tables.find((table) => table.kernelRun?.taskId === task.id && table.kernelRun?.runId === run.id);
  if (existing) return { state, table: existing };
  if (!run.rows.length) throw new AppError(422, "本次运行没有可登记的结果行。");
  const pair = run.spec.recipe === "paired_values";
  const columns = pair ? ["原表数据行", "对象", "处理前原值", "处理后原值", "差值"] : ["原表数据行", "横轴", "纵轴"];
  const rows = run.rows.map((row) => pair
    ? [String(row.sourceRow + 1), row.label, row.x.raw, row.y.raw, row.delta === null ? "" : String(row.delta)]
    : [String(row.sourceRow + 1), row.x.raw, row.y.raw]);
  const quote = (cell: string) => '"' + cell.replace(/"/g, '""') + '"';
  const csv = [columns, ...rows].map((row) => row.map(quote).join(",")).join("\n");
  const name = task.title + " · Python 结果";
  const asset = makeAsset("result", name + ".csv", csv, task.topicId);
  const table: TableRecord = {
    id: "tbl_" + randomUUID(), assetId: asset.id, name, columns, rows,
    columnMeta: columns.map((column, index) => ({
      name: column, decision: "unreviewed", unit: (pair ? index >= 2 : index === 2) ? run.spec.unit : "",
    })),
    note: "本次 Python 运行纳入的结果行" + (state.tables.find((entry) => entry.id === run.source.tableId)?.note.includes("教学模拟") ? " · 教学模拟" : ""),
    revision: 1, history: [],
    createdAt: asset.createdAt, updatedAt: asset.createdAt, kernelRun: { taskId: task.id, runId: run.id },
  };
  return { state: { ...state, assets: [...state.assets, asset], tables: [...state.tables, table] }, table };
}

export function exportKernelScript(state: LocusState, task: AnalysisTaskRecord, run: KernelRun): Buffer {
  const table = state.tables.find((item) => item.id === run.source.tableId && item.revision === run.source.revision);
  if (!table || table.assetId !== run.source.assetId ||
    contentHash(JSON.stringify([table.columns, table.rows])) !== run.source.hash) {
    throw new AppError(409, "本次运行的固定表版本当前不可用。");
  }
  const template = readFileSync(SCRIPT_PATH, "utf8").replace(/\r\n/g, "\n");
  if (contentHash(template) !== run.scriptHash) throw new AppError(409, "该次运行所用的 Python 模板当前不可用。");
  const { spec, rows } = validateKernelSpec(state, { ...task, core: run.snapshot.fragments.map(({ ref }) => ref).filter((ref) => ref.kind === "table") }, run.spec);
  return standaloneScript(template, spec, rows, run.source.hash);
}

export function previewKernelScript(state: LocusState, task: AnalysisTaskRecord, candidate: unknown) {
  const { spec, table, rows } = validateKernelSpec(state, task, candidate);
  const template = readFileSync(SCRIPT_PATH, "utf8").replace(/\r\n/g, "\n");
  const sourceHash = contentHash(JSON.stringify([table.columns, table.rows]));
  return { spec, sourceHash, sourceName: table.name, rowCount: rows.length,
    script: standaloneScript(template, spec, rows, sourceHash).toString("utf8") };
}

function standaloneScript(template: string, spec: KernelSpec, rows: string[][], sourceHash: string) {
  const data = Buffer.from(JSON.stringify({ recipe: spec.recipe, rows }), "utf8");
  if (data.length > MAX_BYTES) throw new AppError(413, "本次运行的输入超出脚本导出范围。");
  const prelude = "# -*- coding: utf-8 -*-\n" +
    "# LOCUS Python replication script. The selected input columns are included.\n" +
    "# Source fingerprint: " + sourceHash + "\n" +
    "# Template fingerprint: " + contentHash(template) + "\n" +
    "import base64\nimport io\nimport sys\n" +
    "sys.stdin = io.StringIO(base64.b64decode('" + data.toString("base64") + "').decode('utf-8'))\n" +
    "sys.stdout.reconfigure(encoding='utf-8')\n\n";
  return Buffer.from(prelude + template, "utf8");
}

export async function buildKernelRun(state: LocusState, task: AnalysisTaskRecord, snapshot: ContextSnapshot, candidate?: unknown, report?: (stage: "table" | "python") => void): Promise<KernelRun> {
  const { spec, table, rows } = validateKernelSpec(state, task, candidate);
  const original = state.assets.find((a) => a.id === table.assetId);
  if (!original) throw new AppError(409, "本次运行的数据表缺少原件。");
  report?.("table");
  const result = await runPython(spec, rows, report);
  return {
    id: "py_" + randomUUID(), at: new Date().toISOString(), snapshot, spec,
    source: { tableId: table.id, revision: table.revision, assetId: original.id, hash: contentHash(JSON.stringify([table.columns, table.rows])) },
    ...result,
  };
}
