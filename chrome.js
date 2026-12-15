/* Used by the audits: drives a headless Chrome over its own debugging port. No packages, Node 22 or newer (built-in WebSocket). */
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), child = require("child_process");
const USUAL = [process.env.CHROME, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium",
  (process.env.PROGRAMFILES || "C:\\Program Files") + "\\Google\\Chrome\\Application\\chrome.exe", (process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)") + "\\Google\\Chrome\\Application\\chrome.exe", (process.env.LOCALAPPDATA || "") + "\\Google\\Chrome\\Application\\chrome.exe", (process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)") + "\\Microsoft\\Edge\\Application\\msedge.exe"];
const find = () => USUAL.filter(Boolean).find(p => { try { return fs.existsSync(p); } catch (e) { return false; } });

async function launch() {
  const exe = find(); if (!exe) throw new Error("Chrome was not found. Set CHROME=/path/to/chrome and run the audit again."); if (typeof WebSocket === "undefined") throw new Error("This needs Node 22 or newer.");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codex-chrome-")), flags = ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + home, "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update", "--disable-extensions", "--disable-sync", "--mute-audio",
    "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",   // nothing leaves this computer; the audits answer for the outside world themselves
    "--disable-ipc-flooding-protection"];                          // Chrome ignores more than 200 address changes in 10 seconds; the audit steps faster than any reader
  if (process.getuid && process.getuid() === 0) flags.push("--no-sandbox");
  const proc = child.spawn(exe, flags.concat("about:blank"), { stdio: ["ignore", "ignore", "pipe"] });
  const url = await new Promise((yes, no) => { let t = ""; const late = setTimeout(() => no(new Error("Chrome did not start: " + t.slice(0, 300))), 20000); proc.stderr.on("data", d => { t += d; const m = /DevTools listening on (ws:\S+)/.exec(t); if (m) { clearTimeout(late); yes(m[1]); } }); proc.on("exit", c => no(new Error("Chrome stopped with code " + c + ": " + t.slice(0, 300)))); });
  const ws = new WebSocket(url); await new Promise((yes, no) => { ws.onopen = yes; ws.onerror = () => no(new Error("No connection to Chrome.")); });
  let id = 0; const waiting = new Map(), hears = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (w) m.error ? w.no(new Error(w.what + ": " + m.error.message)) : w.yes(m.result); } else if (m.sessionId && hears.has(m.sessionId)) hears.get(m.sessionId)(m.method, m.params); };
  ws.onclose = () => { const left = Array.from(waiting.values()); waiting.clear(); left.forEach(w => w.no(new Error(w.what + ": Chrome closed the connection"))); };   // it may hang up before it has answered
  const send = (method, params, sessionId) => new Promise((yes, no) => { const n = ++id; waiting.set(n, { yes: yes, no: no, what: method }); ws.send(JSON.stringify({ id: n, method: method, params: params || {}, sessionId: sessionId })); });
  const version = (await send("Browser.getVersion")).product;

  // one page in a browser context of its own: no cache, no storage, nothing left over from the page before
  async function open(o) {
    o = o || {}; const ctx = o.context || (await send("Target.createBrowserContext")).browserContextId, target = (await send("Target.createTarget", { url: "about:blank", browserContextId: ctx, width: o.width || 1440, height: o.height || 900 })).targetId, s = (await send("Target.attachToTarget", { targetId: target, flatten: true })).sessionId;
    const page = { errors: [], requests: [], context: ctx }, cmd = (m, p) => send(m, p, s);
    hears.set(s, (m, p) => {
      if (m === "Runtime.exceptionThrown") page.errors.push("page error: " + ((p.exceptionDetails.exception || {}).description || p.exceptionDetails.text).split("\n").slice(0, 2).join(" "));
      else if (m === "Runtime.consoleAPICalled" && /error|warning|assert/.test(p.type)) page.errors.push("console " + p.type + ": " + p.args.map(a => a.value || a.description || "").join(" "));
      else if (m === "Log.entryAdded" && /error|warning/.test(p.entry.level)) page.errors.push("log " + p.entry.level + ": " + p.entry.text + " " + (p.entry.url || ""));
      else if (m === "Network.requestWillBeSent" && !/^data:/.test(p.request.url)) page.requests.push({ url: p.request.url, at: p.timestamp });
      else if (m === "Fetch.requestPaused") { const r = o.answer && o.answer(p.request.url); if (r) cmd("Fetch.fulfillRequest", { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: r.type }], body: r.body }); else cmd("Fetch.failRequest", { requestId: p.requestId, errorReason: "NameNotResolved" }); }
    });
    await Promise.all([cmd("Page.enable"), cmd("Runtime.enable"), cmd("Log.enable"), cmd("Network.enable")]); await cmd("Emulation.setDeviceMetricsOverride", { width: o.width || 1440, height: o.height || 900, deviceScaleFactor: 1, mobile: false });
    if (o.offline) await cmd("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); if (o.answer) await cmd("Fetch.enable", { patterns: [{ urlPattern: "https://*" }] });
    if (o.clipboard) await send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], browserContextId: ctx }).catch(() => {});
    page.go = url => cmd("Page.navigate", { url: url }); page.cmd = cmd;
    page.eval = async (f, arg) => { const r = await cmd("Runtime.evaluate", { expression: typeof f === "function" ? "(" + f + ")(" + JSON.stringify(arg === undefined ? null : arg) + ")" : f, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text); return r.result.value; };
    page.until = async (f, arg, ms) => { const end = Date.now() + (ms || 8000); for (;;) { let v = null; try { v = await page.eval(f, arg); } catch (e) { if (Date.now() > end) throw e; } if (v) return v; if (Date.now() > end) throw new Error("waited too long for " + String(f).slice(0, 120)); await new Promise(r => setTimeout(r, 15)); } };
    page.shot = async file => fs.writeFileSync(file, Buffer.from((await cmd("Page.captureScreenshot", { format: "png" })).data, "base64"));
    page.close = async keepContext => { hears.delete(s); await send("Target.closeTarget", { targetId: target }); if (!keepContext) await send("Target.disposeBrowserContext", { browserContextId: ctx }); };
    return page;
  }
  const close = async () => { try { await send("Browser.close"); } catch (e) { /* gone already */ } await new Promise(r => { const t = setTimeout(() => { proc.kill(); r(); }, 3000); if (proc.exitCode !== null) { clearTimeout(t); r(); } else proc.on("exit", () => { clearTimeout(t); r(); }); }); try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { /* the system cleans its temp folder */ } };
  return { open: open, close: close, version: version, exe: exe };
}
module.exports = { launch: launch, find: find };
