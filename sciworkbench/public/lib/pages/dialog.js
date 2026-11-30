import { esc } from "../views.js";

export function workbenchDialog(title, content) {
  const dialog = document.getElementById("workbench-dialog");
  dialog.innerHTML = '<header><h2 id="workbench-dialog-title">' + esc(title) +
    '</h2><button type="button" class="quiet" data-workbench-close aria-label="关闭窗口">关闭</button></header>' +
    '<div class="workbench-dialog-body">' + content + '</div>';
  if (!dialog.open) dialog.showModal();
  return dialog;
}
globalThis.document?.getElementById("workbench-dialog")?.addEventListener("click", (event) => {
  if (event.target.closest("[data-workbench-close]")) event.currentTarget.close();
  if (event.target.closest(".tbl-open,[data-kernel-row]")) event.currentTarget.close();
});
