#!/usr/bin/env node
/* ============================================================================
 * run.js — D365 F&O Regression Tester · Runner
 *
 * Usage:
 *   node run.js <testdef.json> [options]        replay test cases
 *   node run.js --login --env <url>             one-time interactive login
 *
 * Options:
 *   --env <url>      D365 base URL, e.g. https://acme.sandbox.operations.dynamics.com
 *   --cmp <company>  Legal entity (default: USMF)
 *   --case <id>      Run a single test case (e.g. --case TC01). Repeatable.
 *   --headed         Show the browser (default: headless)
 *   --dry-run        Print the resolved action plan; no browser, no env needed
 *   --timeout <ms>   Per-step timeout (default: 30000)
 *
 * Playwright is only required for real runs — dry-run works without it.
 * ==========================================================================*/
"use strict";
const fs = require("fs");
const path = require("path");

/* ---------------------------------------------------------------------------
 * CONFIG — environment-specific selectors live here, nowhere else.
 * Verify each against YOUR environment (DevTools steps in the comments) and
 * adjust if your version differs.
 * -------------------------------------------------------------------------*/
const CONFIG = {
  // Blocking overlays shown while D365 processes. Verify: trigger a save in
  // D365, in DevTools Elements search "blocking" and note the visible class.
  blockers: [
    ".blocking-container:not(.hidden)",
    ".shell-loading-indicator",
    "[data-dyn-role='Shell'] .processing",
  ],
  // Lookup flyout container. Verify: open any lookup, inspect the popup root.
  lookupFlyout: "[data-dyn-role='Lookup'], .lookup-popup, .lookupDock",
  // Rows inside a lookup flyout grid. Verify: inspect a row inside the popup.
  lookupRow: "[role='row']:not(:has([role='columnheader']))",
  // Message bar entries + how an error entry is recognized.
  // Verify: cause a validation error, inspect the message bar item classes.
  messageItem: ".messageBar-message, [data-dyn-role='MessageBar'] li",
  messageErrorMark: /error|severe/i, // tested against the item's class list
  authProfileDir: ".auth-profile",
  stepTimeout: 30000,
};

/* ------------------------------- CLI ------------------------------------ */
function parseArgs(argv) {
  const a = { cases: [], timeout: CONFIG.stepTimeout };
  for (let i = 2; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--env") a.env = argv[++i];
    else if (t === "--cmp") a.cmp = argv[++i];
    else if (t === "--case") a.cases.push(argv[++i]);
    else if (t === "--headed") a.headed = true;
    else if (t === "--dry-run") a.dryRun = true;
    else if (t === "--login") a.login = true;
    else if (t === "--no-open") a.noOpen = true;
    else if (t === "--timeout") a.timeout = parseInt(argv[++i], 10);
    else if (!t.startsWith("--") && !a.testdef) a.testdef = t;
    else { console.error("Unknown argument: " + t); process.exit(2); }
  }
  return a;
}

/* --------------------------- testdef loading ---------------------------- */
function loadTestdef(file) {
  let def;
  try { def = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { die("Cannot read testdef \"" + file + "\": " + e.message); }
  const errs = [];
  if (!Array.isArray(def.steps) || !def.steps.length) errs.push("testdef has no steps.");
  if (!Array.isArray(def.testCases) || !def.testCases.length) errs.push("testdef has no test cases.");
  const ids = new Set();
  (def.testCases || []).forEach((tc) => {
    if (!tc.id || !String(tc.id).trim()) errs.push("A test case has an empty id.");
    if (ids.has(tc.id)) errs.push("Duplicate test case id \"" + tc.id + "\".");
    ids.add(tc.id);
  });
  const paramKeys = (def.steps || []).filter(s => s.isParameter).map(s => s.paramKey);
  (def.testCases || []).forEach(tc => paramKeys.forEach(k => {
    if (!String((tc.values || {})[k] ?? "").trim())
      errs.push("Test case \"" + tc.id + "\": missing value for parameter \"" + k + "\".");
  }));
  if (errs.length) die("testdef validation failed:\n  - " + errs.join("\n  - "));
  return def;
}
function die(msg) { console.error("\n✗ " + msg); process.exit(1); }

/* --------------------------- plan builder -------------------------------
 * Turns testdef steps into executable ops for one test case, resolving
 * parameter values and deciding which recorded lookup plumbing to skip:
 *  - LookupSetValue → type the value directly; the recorded in-flyout steps
 *    (LookupConfirmRow / CloseForm) right after it are auto-skipped.
 *  - OpenLookup followed by LookupSelectRowIndex → open flyout + click row N.
 *  - OpenLookup whose value is typed later (recorded as open→close→SetValue)
 *    → the open/close pair is auto-skipped; the SetValue does the work.
 * -------------------------------------------------------------------------*/
function buildPlan(def, tc) {
  const val = (s) => s.isParameter ? tc.values[s.paramKey] : s.recordedValue;
  const ops = [];
  const steps = def.steps;
  let i = 0;
  while (i < steps.length) {
    const s = steps[i];
    const base = { step: s, value: null };

    if (s.action === "Navigate") {
      ops.push({ ...base, op: "navigate", detail: "?mi=" + (s.menuItemName || "") });
      i++; continue;
    }
    if (s.action === "Click") {
      ops.push({ ...base, op: "click", detail: ctrlSel(s) });
      i++; continue;
    }
    if (s.action === "SetValue") {
      ops.push({ ...base, op: "setValue", value: val(s), detail: ctrlSel(s) + " input" });
      i++; continue;
    }
    if (s.action === "LookupSetValue") {
      ops.push({ ...base, op: "lookupSetValue", value: val(s), detail: ctrlSel(s) + " input" });
      i++;
      // auto-skip the recorded in-flyout plumbing that typing makes redundant
      while (i < steps.length && steps[i].isLookupForm &&
             ["LookupConfirmRow", "CloseForm", "LookupSelectRowIndex"].includes(steps[i].action)) {
        ops.push({ step: steps[i], op: "auto-skip", detail: "handled by typing the value" });
        i++;
      }
      continue;
    }
    if (s.action === "OpenLookup") {
      // collect the consecutive in-flyout steps that follow
      let j = i + 1;
      const group = [];
      while (j < steps.length && steps[j].isLookupForm) { group.push(steps[j]); j++; }
      const rowStep = group.find(g => g.action === "LookupSelectRowIndex");
      const typedLater = j < steps.length && steps[j].action === "SetValue" &&
                         steps[j].controlName === s.controlName;
      if (rowStep) {
        ops.push({ ...base, op: "openLookup", detail: ctrlSel(s) + " (focus + Alt+ArrowDown)" });
        for (const g of group) {
          if (g === rowStep)
            ops.push({ step: g, op: "selectLookupRow", value: val(g),
              detail: "flyout row #" + val(g) + "  [fragile: depends on lookup sort order]" });
          else
            ops.push({ step: g, op: "auto-skip", detail: "row click selects and confirms" });
        }
      } else if (typedLater) {
        ops.push({ ...base, op: "auto-skip", detail: "value is typed in a later step" });
        for (const g of group)
          ops.push({ step: g, op: "auto-skip", detail: "value is typed in a later step" });
      } else {
        ops.push({ ...base, op: "openLookup", detail: ctrlSel(s) + " (focus + Alt+ArrowDown)" });
        for (const g of group)
          ops.push({ step: g, op: "unsupported", detail: "no value and no row index recorded" });
      }
      i = j; continue;
    }
    if (["LookupConfirmRow", "LookupSelectRowIndex", "CloseForm"].includes(s.action)) {
      // reached only when not consumed by a LookupSetValue/OpenLookup group
      if (s.action === "LookupSelectRowIndex")
        ops.push({ ...base, op: "selectLookupRow", value: val(s), detail: "flyout row #" + val(s) });
      else if (s.action === "CloseForm")
        ops.push({ ...base, op: "closeForm", detail: "Escape" });
      else
        ops.push({ ...base, op: "auto-skip", detail: "selection already applied" });
      i++; continue;
    }
    ops.push({ ...base, op: "unsupported", detail: "action \"" + s.action + "\" not implemented — will be skipped" });
    i++;
  }
  return ops;
}

const formSel = (f) => `[data-dyn-form-name="${f}"]`;
function ctrlSel(s) {
  if (!s.controlName) return formSel(s.formName);
  return s.formName && !s.isLookupForm
    ? `${formSel(s.formName)} [data-dyn-controlname="${s.controlName}"]`
    : `[data-dyn-controlname="${s.controlName}"]`;
}

/* ------------------------------ dry run --------------------------------- */
function printDryRun(def, testCases, cmp) {
  console.log("\nDRY RUN — " + def.name + "  (" + testCases.length + " test case" +
    (testCases.length === 1 ? "" : "s") + ", company " + cmp + ")");
  let fragile = 0, unsupported = 0;
  for (const tc of testCases) {
    console.log("\n── " + tc.id + " " + "─".repeat(Math.max(4, 60 - tc.id.length)));
    const plan = buildPlan(def, tc);
    plan.forEach((p, n) => {
      const tag = p.op === "auto-skip" ? "  ~" : p.op === "unsupported" ? "  !" : String(n + 1).padStart(3);
      const v = p.value != null ? "  = " + JSON.stringify(p.value) : "";
      console.log(`${tag}  ${p.op.padEnd(16)} ${(p.step.label || p.step.controlName || "").padEnd(28)}${v}`);
      console.log(`      ${p.detail}`);
      if (p.op === "selectLookupRow") fragile++;
      if (p.op === "unsupported") unsupported++;
    });
  }
  console.log("\nLegend:  ~ auto-skipped (redundant when typing values)   ! skipped as unsupported");
  if (fragile) console.log("⚠ " + fragile + " row-index lookup selection(s) — fragile; re-record by typing the value if possible.");
  if (unsupported) console.log("⚠ " + unsupported + " unsupported step(s) will be reported as skipped.");
  console.log("✓ Plan is valid. Run without --dry-run to execute.\n");
}

/* --------------------------- browser engine ----------------------------- */
async function waitForIdle(page) {
  for (const sel of CONFIG.blockers) {
    await page.locator(sel).first().waitFor({ state: "hidden", timeout: CONFIG.stepTimeout })
      .catch(() => {});
  }
  await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
}

async function readNewMessages(page, seen) {
  const out = [];
  const items = page.locator(CONFIG.messageItem);
  const n = await items.count().catch(() => 0);
  for (let i = 0; i < n; i++) {
    const el = items.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;
    const text = (await el.textContent().catch(() => "") || "").trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const cls = (await el.getAttribute("class").catch(() => "")) || "";
    out.push({ text, isError: CONFIG.messageErrorMark.test(cls) });
  }
  return out;
}

const EXECUTORS = {
  async navigate(page, p, ctx) {
    const url = `${ctx.env}/?cmp=${encodeURIComponent(ctx.cmp)}&mi=${encodeURIComponent(p.step.menuItemName)}`;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.locator("[data-dyn-form-name]").first().waitFor({ timeout: 60000 });
    await waitForIdle(page);
  },
  async click(page, p) {
    await page.locator(ctrlSel(p.step)).first().click({ timeout: CONFIG.stepTimeout });
    await waitForIdle(page);
  },
  async setValue(page, p) {
    const input = page.locator(ctrlSel(p.step) + " input").first();
    await input.waitFor({ state: "visible", timeout: CONFIG.stepTimeout });
    await input.click();
    await input.fill("");
    await input.type(String(p.value), { delay: 20 });
    await input.press("Tab");
    await waitForIdle(page);
  },
  async lookupSetValue(page, p) {
    const input = page.locator(ctrlSel(p.step) + " input").first();
    await input.waitFor({ state: "visible", timeout: CONFIG.stepTimeout });
    await input.click();
    await input.fill("");
    await input.type(String(p.value), { delay: 30 });
    const flyout = page.locator(CONFIG.lookupFlyout).first();
    if (await flyout.isVisible().catch(() => false)) {
      await page.keyboard.press("Enter"); // accept highlighted match
    }
    await input.press("Tab");
    await waitForIdle(page);
  },
  async openLookup(page, p) {
    const input = page.locator(ctrlSel(p.step) + " input").first();
    await input.waitFor({ state: "visible", timeout: CONFIG.stepTimeout });
    await input.click();
    await page.keyboard.press("Alt+ArrowDown"); // standard D365 open-lookup key
    await page.locator(CONFIG.lookupFlyout).first()
      .waitFor({ state: "visible", timeout: CONFIG.stepTimeout });
  },
  async selectLookupRow(page, p) {
    const flyout = page.locator(CONFIG.lookupFlyout).first();
    await flyout.waitFor({ state: "visible", timeout: CONFIG.stepTimeout });
    const row = flyout.locator(CONFIG.lookupRow).nth(parseInt(p.value, 10) - 1);
    await row.waitFor({ state: "visible", timeout: CONFIG.stepTimeout });
    const link = row.locator("a, [role='link']").first();
    if (await link.count() > 0) await link.click(); else await row.click();
    await waitForIdle(page);
  },
  async closeForm(page) {
    await page.keyboard.press("Escape");
    await waitForIdle(page);
  },
};

async function runBrowser(def, testCases, args) {
  let chromium;
  try { ({ chromium } = require("playwright")); }
  catch { die("Playwright is not installed. Run:  npm i playwright && npx playwright install chromium"); }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = path.join("results", stamp);
  fs.mkdirSync(outDir, { recursive: true });

  const context = await chromium.launchPersistentContext(CONFIG.authProfileDir, {
    headless: !args.headed && !args.login,
    viewport: { width: 1600, height: 900 },
  });

  const results = [];
  try {
    for (const tc of testCases) {
      const page = await context.newPage();
      const caseResult = { id: tc.id, steps: [], started: Date.now() };
      results.push(caseResult);
      const seenMessages = new Set();
      const plan = buildPlan(def, tc);
      console.log("\n▶ " + tc.id);
      let aborted = false;

      for (const p of plan) {
        const rec = {
          seq: p.step.seq, label: p.step.label || p.step.controlName,
          op: p.op, value: p.value, detail: p.detail,
          status: "pass", error: null, messages: [], ms: 0, screenshot: null,
        };
        caseResult.steps.push(rec);

        if (aborted) { rec.status = "not-run"; continue; }
        if (p.op === "auto-skip") { rec.status = "auto"; continue; }
        if (p.op === "unsupported") { rec.status = "skipped"; console.log("  ! skipped  " + rec.label); continue; }

        const t0 = Date.now();
        try {
          // detect a session that bounced to Entra login
          if (page.url().includes("login.microsoftonline.com"))
            throw new Error("Session expired — run:  node run.js --login --env " + args.env);
          await EXECUTORS[p.op](page, p, { env: args.env, cmp: args.cmp });
          rec.messages = await readNewMessages(page, seenMessages);
          const err = rec.messages.find(m => m.isError);
          if (err) throw new Error("D365 error: " + err.text);
          console.log("  ✓ " + p.op.padEnd(16) + rec.label + (p.value != null ? "  = " + p.value : ""));
        } catch (e) {
          rec.status = "fail";
          rec.error = e.message;
          rec.screenshot = `${tc.id}-step${p.step.seq}.png`;
          await page.screenshot({ path: path.join(outDir, rec.screenshot) }).catch(() => {});
          console.log("  ✗ " + rec.label + " — " + e.message);
          aborted = true; // remaining steps of this case are not-run
        } finally {
          rec.ms = Date.now() - t0;
        }
      }
      caseResult.duration = Date.now() - caseResult.started;
      await page.close().catch(() => {});
    }
  } finally {
    await context.close().catch(() => {});
  }

  const reportPath = path.join(outDir, "report.html");
  fs.writeFileSync(reportPath, renderReport(def, results, args));
  const failed = results.filter(r => r.steps.some(s => s.status === "fail")).length;
  console.log("\n" + (failed ? "✗ " + failed + " of " + results.length + " test case(s) failed"
                             : "✓ all " + results.length + " test case(s) passed"));
  console.log("Report: " + reportPath + "\n");
  if (!args.noOpen) { // open the report in the default browser
    const abs = path.resolve(reportPath);
    const cmd = process.platform === "win32" ? `start "" "${abs}"`
              : process.platform === "darwin" ? `open "${abs}"` : `xdg-open "${abs}"`;
    require("child_process").exec(cmd, () => {});
  }
  process.exit(failed ? 1 : 0);
}

/* ----------------------------- login mode ------------------------------- */
async function interactiveLogin(args) {
  let chromium;
  try { ({ chromium } = require("playwright")); }
  catch { die("Playwright is not installed. Run:  npm i playwright && npx playwright install chromium"); }
  const context = await chromium.launchPersistentContext(CONFIG.authProfileDir, {
    headless: false, viewport: { width: 1600, height: 900 },
  });
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(args.env, { waitUntil: "domcontentloaded", timeout: 120000 });
  console.log("\nA browser window is open. Sign in to D365 (MFA included).");
  console.log("Waiting until the app shell loads…");
  await page.locator("[data-dyn-form-name], .modulesPane, #shell").first()
    .waitFor({ timeout: 300000 })
    .catch(() => die("Timed out waiting for D365 to load after login."));
  console.log("✓ Session saved to " + CONFIG.authProfileDir + "/ — future runs reuse it.\n");
  await context.close();
}

/* ------------------------------- report --------------------------------- */
const escHtml = (s) => String(s ?? "").replace(/[&<>"]/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]));

function renderReport(def, results, args) {
  const totalSteps = results.reduce((n, r) => n + r.steps.length, 0);
  const counts = { pass: 0, fail: 0, skipped: 0, auto: 0, "not-run": 0 };
  results.forEach(r => r.steps.forEach(s => counts[s.status]++));
  const failedCases = results.filter(r => r.steps.some(s => s.status === "fail")).length;
  const STATUS = {
    pass: ["✓", "#2f6f3e", "pass"], fail: ["✗", "#b3261e", "FAIL"],
    skipped: ["!", "#b45309", "skipped"], auto: ["~", "#8a98a3", "auto"],
    "not-run": ["·", "#8a98a3", "not run"],
  };
  const caseHtml = results.map(r => {
    const failed = r.steps.some(s => s.status === "fail");
    return `<details ${failed ? "open" : ""}><summary>
      <span class="cs ${failed ? "bad" : "good"}">${failed ? "✗" : "✓"}</span>
      <strong>${escHtml(r.id)}</strong>
      <span class="m">${(r.duration / 1000).toFixed(1)}s</span></summary>
      <table><tr><th>seq</th><th></th><th>step</th><th>op</th><th>value</th><th>ms</th><th>detail</th></tr>
      ${r.steps.map(s => {
        const [icon, color, label] = STATUS[s.status];
        return `<tr class="${s.status}">
          <td class="m">${s.seq}</td>
          <td style="color:${color};font-weight:700">${icon} ${label}</td>
          <td>${escHtml(s.label)}</td>
          <td class="m">${escHtml(s.op)}</td>
          <td class="m">${s.value != null ? escHtml(s.value) : ""}</td>
          <td class="m">${s.ms || ""}</td>
          <td class="d">${escHtml(s.error || s.detail || "")}
            ${s.messages.map(m => `<div class="msg ${m.isError ? "e" : ""}">${escHtml(m.text)}</div>`).join("")}
            ${s.screenshot ? `<div><a href="${s.screenshot}"><img src="${s.screenshot}" alt="failure screenshot"></a></div>` : ""}
          </td></tr>`;
      }).join("")}
      </table></details>`;
  }).join("\n");

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escHtml(def.name)} — run report</title>
<style>
 body{font:14px/1.5 -apple-system,"Segoe UI",system-ui,sans-serif;color:#1a232c;background:#f4f6f5;margin:0;padding:26px;}
 h1{font-size:18px;margin:0 0 4px}
 .sub{color:#5b6b78;font-size:13px;margin-bottom:18px}
 .cards{display:flex;gap:12px;margin-bottom:20px;flex-wrap:wrap}
 .card{background:#fff;border:1px solid #dde3e6;border-radius:8px;padding:10px 18px;min-width:110px}
 .card .k{font-size:11px;text-transform:uppercase;letter-spacing:.5px;color:#8a98a3}
 .card .v{font-size:20px;font-weight:700}
 .card.bad .v{color:#b3261e}.card.good .v{color:#2f6f3e}
 details{background:#fff;border:1px solid #dde3e6;border-radius:8px;margin-bottom:12px;overflow:hidden}
 summary{padding:10px 16px;cursor:pointer;display:flex;gap:10px;align-items:baseline}
 .cs{font-weight:800}.cs.bad{color:#b3261e}.cs.good{color:#2f6f3e}
 table{border-collapse:collapse;width:100%;font-size:13px}
 th{font-size:11px;text-transform:uppercase;color:#5b6b78;text-align:left;padding:6px 10px;border-bottom:1px solid #dde3e6;background:#fafbfb}
 td{padding:6px 10px;border-bottom:1px solid #eaeeef;vertical-align:top}
 .m{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;color:#5b6b78}
 .d{color:#5b6b78;font-size:12.5px;max-width:420px}
 tr.fail td{background:#fbeae9}
 .msg{font-family:ui-monospace,monospace;font-size:12px;background:#f2f4f4;border-radius:4px;padding:2px 6px;margin-top:4px}
 .msg.e{background:#fbeae9;color:#b3261e}
 img{max-width:480px;border:1px solid #dde3e6;border-radius:6px;margin-top:6px;display:block}
</style></head><body>
<h1>${escHtml(def.name)}</h1>
<div class="sub">${escHtml(args.env || "")} · cmp ${escHtml(args.cmp)} · ${new Date().toLocaleString()}</div>
<div class="cards">
 <div class="card ${failedCases ? "bad" : "good"}"><div class="k">Test cases</div><div class="v">${results.length - failedCases}/${results.length} passed</div></div>
 <div class="card"><div class="k">Steps</div><div class="v">${totalSteps}</div></div>
 <div class="card good"><div class="k">Passed</div><div class="v">${counts.pass}</div></div>
 <div class="card ${counts.fail ? "bad" : ""}"><div class="k">Failed</div><div class="v">${counts.fail}</div></div>
 <div class="card"><div class="k">Skipped / auto</div><div class="v">${counts.skipped + counts.auto}</div></div>
</div>
${caseHtml}
</body></html>`;
}

/* -------------------------------- main ----------------------------------- */
(async function main() {
  const args = parseArgs(process.argv);
  args.cmp = args.cmp || "USMF";

  if (args.login) {
    if (!args.env) die("--login requires --env <d365-base-url>");
    return interactiveLogin(args);
  }
  if (!args.testdef) die("Usage: node run.js <testdef.json> [--env <url>] [--cmp USMF] [--case TC01] [--headed] [--dry-run]");

  const def = loadTestdef(args.testdef);
  let testCases = def.testCases;
  if (args.cases.length) {
    testCases = def.testCases.filter(tc => args.cases.includes(tc.id));
    if (!testCases.length) die("No test cases match: " + args.cases.join(", "));
  }

  if (args.dryRun) return printDryRun(def, testCases, args.cmp);

  if (!args.env) die("Real runs require --env <d365-base-url> (or use --dry-run).");
  args.env = args.env.replace(/\/+$/, "");
  await runBrowser(def, testCases, args);
})().catch(e => die(e.stack || e.message));
