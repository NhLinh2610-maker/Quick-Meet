import test from "node:test";
import assert from "node:assert/strict";
import { createStaticServer } from "../scripts/serve.mjs";

test("demo pages/assets/docs load; unsupported files and traversal remain blocked", async () => {
  const server = createStaticServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    for (const path of ["/", "/demo/main.js", "/demo/style.css", "/demo/room.html", "/demo/room.js", "/src/index.js", "/docs/SIGNALING.md"]) {
      const response = await fetch(base + path); assert.equal(response.status, 200, path); await response.text();
    }
    const forbidden = await fetch(base + "/.git/config"); assert.equal(forbidden.status, 403); await forbidden.text();
    const traversal = await fetch(base + "/..%5c..%5cprivate.js"); assert.equal(traversal.status, 403); await traversal.text();
  } finally { await new Promise(resolve => server.close(resolve)); }
});
