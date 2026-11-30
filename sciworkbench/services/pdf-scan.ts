import { spawn } from "node:child_process";
import { AppError } from "./app.ts";

const renderPage = `import sys
import pypdfium2 as pdfium
pdf = pdfium.PdfDocument(sys.stdin.buffer.read())
page = pdf[int(sys.argv[1]) - 1]
scale = min(2.2, 1550 / max(page.get_size()))
page.render(scale=scale).to_pil().save(sys.stdout.buffer, format="PNG")
`;

export function pdfPageImage(bytes: Uint8Array, page: number): Promise<string> {
  if (!Number.isInteger(page) || page < 1 || page > 2000) throw new AppError(422, "请输入有效的 PDF 页码。");
  const executable = process.env.LOCUS_PYTHON_EXECUTABLE || (process.platform === "win32" ? "python" : "python3");
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ["-I", "-c", renderPage, String(page)], {
      stdio: ["pipe", "pipe", "ignore"], windowsHide: true, timeout: 10000,
    });
    const chunks: Buffer[] = [];
    let length = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      length += chunk.length;
      if (length > 5 * 1024 * 1024) child.kill();
      else chunks.push(chunk);
    });
    child.stdin.on("error", () => {});
    child.on("error", () => reject(new AppError(503, "无法启动 PDF 转图环境。")));
    child.on("close", (code) => {
      if (code !== 0 || !length) reject(new AppError(422, "该页无法转图，请检查页码与 Python pypdfium2 环境。"));
      else resolve("data:image/png;base64," + Buffer.concat(chunks).toString("base64"));
    });
    child.stdin.end(bytes);
  });
}

