import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT || 4172);
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const INDEX_PATH = join(__dirname, "index.html");

const server = createServer(async (_req, res) => {
  try {
    const html = await readFile(INDEX_PATH, "utf8");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  } catch (error) {
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    res.end(`Failed to load main page: ${error instanceof Error ? error.message : "unknown error"}`);
  }
});

server.listen(PORT, () => {
  console.log(`Main page running on http://localhost:${PORT}`);
});
