// Optional: Node >=22 and installed Chromium/Edge, no npm/browser downloads.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createStaticServer } from "./serve.mjs";

const executable = process.env.WEBRTC_BROWSER ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const profile = await mkdtemp(join(tmpdir(), "webrtc-member2-browser-"));
const server = createStaticServer();
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
let browser, pageCDP, browserCDP;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function connectCDP(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error("DevTools open timeout")); }, 5000);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("DevTools connection failed")); }, { once: true });
  });
  let sequence = 0; const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data), handler = pending.get(message.id);
    if (handler) {
      pending.delete(message.id); clearTimeout(handler.timer);
      message.error ? handler.reject(new Error(message.error.message)) : handler.resolve(message.result);
    }
  });
  socket.addEventListener("close", () => {
    for (const handler of pending.values()) { clearTimeout(handler.timer); handler.reject(new Error("DevTools closed")); }
    pending.clear();
  });
  return {
    socket,
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error("DevTools timeout: " + method)); }, 8000);
        pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
      });
    }
  };
}
try {
  let spawnError, exitInfo, diagnostics = "";
  browser = spawn(executable, ["--headless=new", "--inprivate", "--incognito", "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-extensions",
    "--remote-debugging-port=0", "--user-data-dir=" + profile, "--autoplay-policy=no-user-gesture-required",
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--mute-audio", "about:blank"], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  browser.on("error", error => { spawnError = error; });
  browser.on("exit", (code, signal) => { exitInfo = { code, signal }; });
  browser.stderr.on("data", data => { diagnostics = (diagnostics + data).slice(-2000); });
  let endpoint;
  for (let i = 0; i < 150; i++) {
    if (spawnError) throw spawnError;
    try { endpoint = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).trim().split("\n"); break; } catch {}
    await delay(100);
  }
  if (!endpoint) throw new Error("Browser did not expose local DevTools endpoint: " + JSON.stringify(exitInfo) + " " + diagnostics);
  const port = endpoint[0].trim();
  browserCDP = await connectCDP("ws://127.0.0.1:" + port + endpoint[1].trim());
  // Use a new private context/explicit target, never the profile's startup tabs.
  const { browserContextId } = await browserCDP.send("Target.createBrowserContext");
  const { targetId } = await browserCDP.send("Target.createTarget", { url: "about:blank", browserContextId });
  const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  pageCDP = await connectCDP(targets.find(t => t.id === targetId).webSocketDebuggerUrl);
  await pageCDP.send("Page.enable");
  await pageCDP.send("Page.navigate", { url: origin + "/tests/browser.html" });
  let result, progress;
  for (let i = 0; i < 900; i++) {
    const response = await pageCDP.send("Runtime.evaluate", {
      expression: "({result:window.__webrtcResult,progress:window.__webrtcProgress})", returnByValue: true
    });
    const value = response.result?.value;
    if (value?.progress && value.progress !== progress) { progress = value.progress; console.log("Browser: " + progress); }
    result = value?.result; if (result) break; await delay(100);
  }
  if (!result) throw new Error("Browser test exceeded 90s.");
  await mkdir(new URL("../docs/validation/", import.meta.url), { recursive: true });
  await writeFile(new URL("../docs/validation/browser-latest.json", import.meta.url), JSON.stringify({ testedAtUTC: new Date().toISOString(), ...result }, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
} finally {
  await browserCDP?.send("Browser.close").catch(() => {});
  pageCDP?.socket.close(); browserCDP?.socket.close(); browser?.kill();
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  // Verify the computed target before recursive cleanup on Windows.
  const target = resolve(profile), allowed = resolve(tmpdir()) + sep;
  if (target.startsWith(allowed) && target.split(sep).at(-1).startsWith("webrtc-member2-browser-")) {
    await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}
