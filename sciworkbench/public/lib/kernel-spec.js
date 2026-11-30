// 工作台允许的内核模板。字段角色绑定到当前数据表。
export const KERNEL_RECIPES = ["paired_values", "series"];

export function flotationSpec(table) {
  const labels = ["item", "fresh_float_days", "dried_float_days"];
  if (!labels.every((label) => table.columns.includes(label))) return null;
  return { recipe: "paired_values", tableId: table.id, item: labels[0], before: labels[1], after: labels[2], unit: "天" };
}

export function extensionCountSpec(table) {
  const column = (label) => table.columns.find((name) => name === label || name.replace(/^field_\d+\s+/, "") === label);
  const item = column("配对标识"), before = column("鲜样静水漂浮数"), after = column("鲜样扰动漂浮数");
  if (!item || !before || !after) return null;
  return { recipe: "paired_values", tableId: table.id, item, before, after, unit: table.columnMeta?.[table.columns.indexOf(before)]?.unit || "个" };
}

export function supportedKernelSpec(table) {
  return flotationSpec(table) ?? extensionCountSpec(table);
}
