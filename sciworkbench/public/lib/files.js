import { esc } from "./views.js";
import { exerciseUrl } from "./api.js";

const types = {
  document: [".pdf,.docx,.md,.markdown,.txt,.text", "PDF、Word、Markdown、TXT"],
  table: [".xlsx,.csv,.tsv", "Excel、CSV、TSV"],
  image: [".png,.jpg,.jpeg,.webp", "PNG、JPG、WebP"],
  instrument: [".csv,.tsv,.xlsx,.txt,.text,.md,.markdown", "Excel、CSV、TSV、TXT、Markdown"],
  result: [".csv,.tsv,.xlsx,.pdf,.docx,.json,.txt,.md,.png,.jpg,.jpeg,.webp", "数据表、PDF、Word、文本或图片"],
};

export function filePicker(id, type, { multiple = false, attrs = "", title = "选择文件" } = {}) {
  const [accept, label] = types[type];
  return `<div class="locus-upload" data-file-picker>
    <label class="locus-drop" for="${id}"><span class="locus-drop-mark" aria-hidden="true">↑</span>
      <span><strong data-file-choose>${esc(title)}</strong><small>或拖到这里 · ${label}</small></span></label>
    <input class="locus-file-input" type="file" data-file-title="${esc(title)}" id="${id}" accept="${accept}" ${multiple ? "multiple" : ""} ${attrs}>
    <p data-file-name aria-live="polite" hidden></p><p class="action-feedback" role="status"></p>
  </div>`;
}

export function clearFile(input) {
  if (!input) return;
  input.value = "";
  paintSelection(input);
}

function paintSelection(input) {
  const host = input.closest("[data-file-picker]");
  if (!host) return;
  const names = [...input.files].map((file) => `${file.name} · ${Number((file.size / 1024).toFixed(1))} KB`);
  const list = host.querySelector("[data-file-name]");
  host.querySelector("[data-file-choose]").textContent = names.length ? "更换文件" : input.dataset.fileTitle || "选择文件";
  list.hidden = !names.length;
  list.textContent = names.join("，");
}

export function readDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("文件无法读取，请重新选择。"));
    reader.readAsDataURL(file);
  });
}
export async function readBase64(file) { return (await readDataUrl(file)).split(",", 2)[1]; }

export function originalLink(asset, page) {
  if (!asset?.originalId) return "";
  const url = exerciseUrl("/api/originals/" + encodeURIComponent(asset.originalId));
  return page
    ? `<a class="mini-act" href="${esc(url)}?view=1#page=${Number(page)}" target="_blank" rel="noopener">PDF 第 ${Number(page)} 页 ↗</a>`
    : `<a class="mini-act" href="${esc(url)}" download>下载原件</a>`;
}
export function sourceLocation(asset, quote) {
  const offset = quote ? asset?.text?.indexOf(quote) : -1;
  if (offset == null || offset < 0 || asset.text.indexOf(quote, offset + 1) >= 0) return originalLink(asset);
  const block = asset.documentBlocks?.find((part) => part.start <= offset && part.end >= offset + quote.length);
  if (block?.origin.kind === "pdf-page") return originalLink(asset, block.origin.page);
  if (block?.origin.kind === "docx-paragraph") return `<span class="hint">Word 第 ${block.origin.paragraphIndex + 1} 段</span> ${originalLink(asset)}`;
  return originalLink(asset);
}

if (typeof document !== "undefined") {
  document.addEventListener("change", (event) => {
    if (event.target.matches?.(".locus-file-input")) paintSelection(event.target);
  });
  for (const type of ["dragover", "dragleave", "drop"]) {
    document.addEventListener(type, (event) => {
      const zone = event.target.closest?.(".locus-drop");
      if (!zone || (type !== "dragleave" && !event.dataTransfer?.types.includes("Files"))) return;
      event.preventDefault();
      zone.classList.toggle("drag-in", type === "dragover");
      if (type !== "drop") return;
      const input = zone.parentElement.querySelector(".locus-file-input");
      if (input.disabled) return;
      const files = new DataTransfer();
      const selected = [...event.dataTransfer.files];
      if (!selected.length) return;
      for (const file of (input.multiple ? selected : selected.slice(0, 1))) files.items.add(file);
      input.files = files.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
}
