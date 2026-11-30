import { randomUUID } from "node:crypto";
import type { LocusState } from "../store.ts";
import { AppError } from "./app.ts";
import { DATABASE_TYPES, DARWIN_TOPIC, DARWIN_DATABASE, EXTENSION_TABLE, suggestedDatabases } from "../public/lib/research-database.js";

type Source = ReturnType<typeof import("../public/lib/research-database.js").extensionSource>;
export type ResearchDatabase = {
  id: string;
  topicId: string;
  name: string;
  type: keyof typeof DATABASE_TYPES;
  rows: Array<{ id: string; fields: Record<string, string>; status: "pending" | "confirmed" | "excluded"; source: object; importId?: string; review?: { at: string; decision: string } }>;
  imports: Array<{ id: string; at: string; sourceId: string; sourceRevision: number; sourceHash: string; start: number; end: number; model: string; raw: string }>;
};

export function makeResearchDatabase(state: LocusState, body: Record<string, unknown>): ResearchDatabase {
  const topicId = String(body.topicId ?? "");
  const type = String(body.type ?? "") as ResearchDatabase["type"];
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
  if (!state.topics.some((topic) => topic.id === topicId) || !Object.hasOwn(DATABASE_TYPES, type) || !name) {
    throw new AppError(422, "请填写数据库名称、选择用途和课题。");
  }
  return { id: randomUUID(), topicId, name, type, rows: [], imports: [] };
}

export function getResearchDatabase(state: LocusState, id: string, extension?: Source): ResearchDatabase {
  const topicId = state.researchDatabases?.find((db) => db.id === id)?.topicId ??
    (id === DARWIN_DATABASE ? DARWIN_TOPIC : "");
  const db = suggestedDatabases(state, topicId, extension).find((db) => db.id === id);
  if (!db) throw new AppError(404, "找不到该数据库。");
  return db as ResearchDatabase;
}

export function researchDatabaseSource(state: LocusState, db: ResearchDatabase, id: string, extension?: Source) {
  const table = id === EXTENSION_TABLE && db.topicId === DARWIN_TOPIC ? extension :
    state.tables.find((table) => table.id === id && state.assets.some((asset) => asset.id === table.assetId && asset.topicId === db.topicId));
  if (!table) throw new AppError(404, "原表不存在，或不属于这个课题。");
  return table;
}

export function saveResearchDatabase(state: LocusState, db: ResearchDatabase): LocusState {
  return { ...state, researchDatabases: [...(state.researchDatabases ?? []).filter((entry) => entry.id !== db.id), db] };
}

export function reviewResearchRows(db: ResearchDatabase, input: Record<string, unknown>): ResearchDatabase {
  const { ids, decision } = input;
  if (!Array.isArray(ids) || !ids.length || ids.length > 300 || !ids.every((id) => typeof id === "string") ||
      decision !== "confirmed" && decision !== "excluded") throw new AppError(422, "请勾选待审行，再选择确认或排除。");
  const wanted = new Set(ids);
  if (db.rows.filter((row) => wanted.has(row.id) && row.status === "pending").length !== wanted.size) {
    throw new AppError(409, "有些行已处理，请刷新后重新选择。");
  }
  const at = new Date().toISOString();
  return { ...db, rows: db.rows.map((row) => wanted.has(row.id) ? { ...row, status: decision, review: { at, decision } } : row) };
}

