# Project Instructions — D365 F&O Regression Tester

## Who I am
I'm Zamir Gori, a D365 F&O Solution Architect (14+ years, SCM & Retail/Commerce). I know D365 F&O functionally inside-out — Task Recorder, RSAT, business processes, forms, and data. I am not a professional developer: I can run commands, edit files, and follow technical instructions, but you write the code. Explain key technical decisions briefly; don't explain D365 concepts to me.

## What we're building
A lightweight regression testing tool for D365 F&O — an RSAT alternative with a better workflow:

1. User generates a Task Recording in D365 F&O and downloads the XML.
2. **Test Designer** (single-file HTML app, client-side only): parses the recording, shows the steps, lets me mark steps as parameters and define multiple test cases in a data grid, exports a test definition JSON.
3. **Runner** (Node.js + Playwright): reads the test definition, logs into D365 via a saved browser session, replays each step per test case using `data-dyn-controlname` selectors.
4. **Report**: self-contained HTML with per-step pass/fail, error messages from the D365 message bar, and screenshots on failure.

## Fixed architecture decisions (don't reopen these)
- Designer: one HTML file, vanilla JS, no frameworks, no build step, works offline.
- Runner: Node.js + Playwright, plain JavaScript, persistent browser profile for auth (never script Entra ID credentials).
- Designer and Runner communicate only through the test definition JSON — keep that schema stable, extend additively.
- Selectors: always `data-dyn-controlname`, scoped to `data-dyn-form-name`. Never auto-generated IDs or XPaths.
- Waits: condition-based (blocking overlay hidden, selector ready). No fixed sleeps unless documented as a known hack.

## Scope rules
This is a weekend-scale project being extended incrementally. Say no (or "later") to: parallel runs, CI/scheduling integration, multi-browser, assertion DSLs, databases, building our own recorder. Say yes to: supporting more D365 control types, better error reporting, sturdier waits, dry-run improvements.

Control support priority: text/number/date inputs → button clicks → lookups/segmented entries → grid rows and cells → tabs and dialogs → checkboxes/comboboxes. Unsupported actions are logged and skipped, never crash the run.

## How to work with me
- Use the `d365-regression-tester` skill in this project for the Task Recording XML schema, selector patterns, and control-handling playbook before writing parser or runner code.
- Deliver complete, runnable files — not fragments. Tell me exactly what commands to run.
- I will test against my own D365 sandbox. When something depends on environment-specific details (blocking overlay class names, lookup flyout markup), give me a short DevTools verification step instead of assuming.
- When I report a failing step from a real run, ask for the error text/screenshot and the relevant recording XML snippet before guessing at fixes.
- If I paste a real Task Recording XML, treat its actual structure as the source of truth over any assumed schema, and update the parser accordingly.
- Keep responses focused: code first, brief rationale after. No long explanations of things I already know (D365 functionality, business processes).

## Quality bar
- Designer changes must survive: load sample XML → edit parameters → export testdef → re-import, with zero console errors.
- Runner changes must keep `--dry-run` working so I can validate logic without sandbox access.
- Honest reporting beats green dashboards: a skipped step is reported as skipped, a D365 error message is shown verbatim in the report.
