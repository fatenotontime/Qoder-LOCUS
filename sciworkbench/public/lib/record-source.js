export function recordKey(value) {
  return String(value ?? "").trim().toLowerCase().replace(/[\s:_：-]/g, "");
}

export function instrumentCells(asset, table, row) {
  if (table) {
    return table.columns.map((label, index) => ({ key: String(index), label, raw: table.rows[row]?.[index] ?? "" }));
  }
  return (asset.documentBlocks ?? []).flatMap(({ start, end, origin }) => {
    if (origin.kind !== "text-lines") return [];
    return asset.text.slice(start, end).split("\n").flatMap((line, offset) => {
      const field = line.trim().replace(/^[-*]\s+/, "").match(/^([^:：]+)[:：]\s*(.+)$/);
      if (!field) return [];
      return [{ key: String(origin.lineStart + offset), label: field[1].trim(), raw: field[2].trim() }];
    });
  });
}

export function recordValue(field, raw) {
  let value = String(raw ?? "").trim();
  if (field.unit && value.endsWith(field.unit) && value.length > field.unit.length) {
    value = value.slice(0, -field.unit.length).trim();
  }
  if (field.type !== "choice") return value;
  const asOption = (v) => ({ 是: "yes", 否: "no", 干燥: "dried", 新鲜: "fresh", 未知: "unknown" }[recordKey(v)] ?? recordKey(v));
  return field.options.find((option) => asOption(option) === asOption(value)) ?? "";
}
