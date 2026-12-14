import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { runAgent } from "./lib/agent.mjs";

const PORT = process.env.PORT || 8793;
const statePath = process.env.SENJA_STATE || new URL("./state.json", import.meta.url).pathname;

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/api/run") {
      const wallet = url.searchParams.get("wallet");
      const r = await runAgent({ address: wallet || null, demo: !wallet, statePath });
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(r));
    }
    const html = await readFile(new URL("./public/index.html", import.meta.url));
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  } catch (e) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: String(e.message || e) }));
  }
}).listen(PORT, () => console.log(`Senja Penjaga http://localhost:${PORT}`));
