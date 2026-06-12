#!/usr/bin/env node
/* ============================================================================
 * app.js — D365 F&O Regression Tester · Application server
 *
 * Serves the Test Designer in your browser and runs tests from it.
 *   node app.js          → opens http://127.0.0.1:4517
 *
 * Zero dependencies (built-in http only). run.js is spawned as a child
 * process, so the Designer↔Runner contract stays the testdef JSON.
 * ==========================================================================*/
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn, exec } = require("child_process");
const crypto = require("crypto");

const PORT = 4517;
const ROOT = __dirname;
const URL_FILE = path.join(ROOT, "d365-url.txt");
const CMP_FILE = path.join(ROOT, "d365-company.txt");
const TMP_DIR = path.join(ROOT, "runs-tmp");

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript",
  ".css": "text/css", ".json": "application/json",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml",
};

/* ------------------------------ run registry ----------------------------- */
const runs = new Map(); // id -> { lines:[], clients:[], done, code, report }
let activeRun = null;

function readCfg() {
  const read = f => { try { return fs.readFileSync(f, "utf8").trim(); } catch { return ""; } };
  const env = read(URL_FILE);
  return { env: /^https?:\/\//i.test(env) ? env : "", cmp: read(CMP_FILE) || "USMF" };
}

function startRun({ testdef, dryRun, headed, cases }) {
  if (activeRun && !runs.get(activeRun).done)
    return { error: "A run is already in progress — wait for it to finish." };
  const cfg = readCfg();
  if (!dryRun && !cfg.env)
    return { error: "No D365 URL saved yet — set it in the Environment box and Save." };

  fs.mkdirSync(TMP_DIR, { recursive: true });
  const id = crypto.randomBytes(6).toString("hex");
  const tdPath = path.join(TMP_DIR, id + ".testdef.json");
  fs.writeFileSync(tdPath, JSON.stringify(testdef, null, 2));

  const args = ["run.js", tdPath, "--no-open"];
  if (dryRun) args.push("--dry-run");
  else {
    args.push("--env", cfg.env, "--cmp", cfg.cmp);
    if (headed) args.push("--headed");
  }
  (cases || []).forEach(c => args.push("--case", c));

  const rec = { lines: [], clients: [], done: false, code: null, report: null };
  runs.set(id, rec);
  activeRun = id;

  const child = spawn(process.execPath, args, { cwd: ROOT });
  const onData = (buf) => {
    for (const raw of buf.toString().split(/\r?\n/)) {
      if (!raw.trim()) continue;
      const m = /Report:\s+(.+report\.html)/.exec(raw);
      if (m) rec.report = m[1].replace(/\\/g, "/");
      push(rec, { type: "line", text: raw });
    }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("close", (code) => {
    rec.done = true; rec.code = code;
    push(rec, { type: "end", code, report: rec.report });
    rec.clients.forEach(res => res.end());
    rec.clients = [];
    fs.unlink(tdPath, () => {});
  });
  return { id };
}

function push(rec, evt) {
  rec.lines.push(evt);
  const data = "data: " + JSON.stringify(evt) + "\n\n";
  rec.clients.forEach(res => res.write(data));
}

/* ------------------------------ http server ------------------------------ */
function json(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}
function readBody(req, cb) {
  let body = "", over = false;
  req.on("data", c => { body += c; if (body.length > 10 * 1024 * 1024) { over = true; req.destroy(); } });
  req.on("end", () => {
    if (over) return cb(new Error("Request too large"));
    try { cb(null, body ? JSON.parse(body) : {}); } catch (e) { cb(e); }
  });
}
function serveFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream" });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  const p = u.pathname;

  if (req.method === "GET" && (p === "/" || p === "/designer.html"))
    return serveFile(res, path.join(ROOT, "designer.html"));

  // results (reports + screenshots), traversal-safe
  if (req.method === "GET" && p.startsWith("/results/")) {
    const file = path.normalize(path.join(ROOT, decodeURIComponent(p)));
    if (!file.startsWith(path.join(ROOT, "results"))) { res.writeHead(403); return res.end(); }
    return serveFile(res, file);
  }

  if (req.method === "GET" && p === "/api/status") {
    const cfg = readCfg();
    return json(res, 200, { ok: true, env: cfg.env, cmp: cfg.cmp,
      running: !!(activeRun && !runs.get(activeRun).done) });
  }

  if (req.method === "GET" && p === "/api/runs") {
    let list = [];
    try {
      list = fs.readdirSync(path.join(ROOT, "results"))
        .filter(d => fs.existsSync(path.join(ROOT, "results", d, "report.html")))
        .sort().reverse().slice(0, 15)
        .map(d => ({ id: d, report: "results/" + d + "/report.html" }));
    } catch {}
    return json(res, 200, list);
  }

  if (req.method === "POST" && p === "/api/config") {
    return readBody(req, (err, body) => {
      if (err) return json(res, 400, { error: err.message });
      if (body.env != null) {
        if (!/^https?:\/\/.+/i.test(body.env)) return json(res, 400, { error: "URL must start with https://" });
        fs.writeFileSync(URL_FILE, body.env.trim().replace(/\/+$/, ""));
      }
      if (body.cmp != null && String(body.cmp).trim())
        fs.writeFileSync(CMP_FILE, String(body.cmp).trim());
      return json(res, 200, readCfg());
    });
  }

  if (req.method === "POST" && p === "/api/login") {
    const cfg = readCfg();
    if (!cfg.env) return json(res, 400, { error: "Save the environment URL first." });
    const child = spawn(process.execPath, ["run.js", "--login", "--env", cfg.env], { cwd: ROOT });
    let out = "";
    child.stdout.on("data", d => out += d);
    child.on("close", code => console.log("[login] exited " + code + "\n" + out));
    return json(res, 200, { ok: true });
  }

  if (req.method === "POST" && p === "/api/run") {
    return readBody(req, (err, body) => {
      if (err) return json(res, 400, { error: err.message });
      if (!body.testdef || !Array.isArray(body.testdef.steps))
        return json(res, 400, { error: "Body must include a testdef." });
      const r = startRun(body);
      return r.error ? json(res, 409, r) : json(res, 200, r);
    });
  }

  const sse = /^\/api\/run\/([a-f0-9]+)\/stream$/.exec(p);
  if (req.method === "GET" && sse) {
    const rec = runs.get(sse[1]);
    if (!rec) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache", "Connection": "keep-alive" });
    rec.lines.forEach(evt => res.write("data: " + JSON.stringify(evt) + "\n\n"));
    if (rec.done) return res.end();
    rec.clients.push(res);
    req.on("close", () => { rec.clients = rec.clients.filter(c => c !== res); });
    return;
  }

  res.writeHead(404); res.end("Not found");
});

server.listen(PORT, "127.0.0.1", () => {
  const url = "http://127.0.0.1:" + PORT;
  console.log("\nD365 Regression Tester is running:  " + url);
  console.log("Keep this window open while you work. Close it to stop.\n");
  const cmd = process.platform === "win32" ? `start "" "${url}"`
            : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
});
server.on("error", (e) => {
  if (e.code === "EADDRINUSE")
    console.error("\nPort " + PORT + " is already in use — is the app already running?\n" +
      "Check your browser for http://127.0.0.1:" + PORT);
  else console.error(e.message);
  process.exit(1);
});
