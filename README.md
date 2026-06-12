# D365 F&O Regression Tester

A lightweight, open-source regression testing tool for **Microsoft Dynamics 365 Finance & Operations** — a practical alternative to RSAT with a simpler workflow and no Azure DevOps dependency.

Built by [Zamir Gori](https://www.linkedin.com/in/zamirgori) — D365 F&O Solution Architect (14+ years, SCM & Retail/Commerce).

---

## What it does

Standard regression testing in D365 F&O requires RSAT, Azure DevOps, and a complex setup. This tool cuts that down to three steps:

1. **Record** — generate a Task Recording in D365 F&O and download the XML (you already know how to do this).
2. **Design** — open `designer.html`, drop the recording on it, mark which fields are parameters, fill in your test data grid, export a `testdef.json`.
3. **Run** — the runner replays every test case in a real browser against your D365 sandbox, then produces a pass/fail report with screenshots on failure.

No Azure DevOps. No Excel files. No Visual Studio. Runs on your laptop.

---

## Architecture

```
Task Recording XML
       │
       ▼
┌─────────────────┐        testdef.json        ┌──────────────────┐
│  designer.html  │ ─────────────────────────► │     run.js       │
│  (Test Designer)│                            │  (Playwright     │
│  Single HTML    │ ◄───────────────────────── │   Runner)        │
│  works offline  │        re-import           └──────────────────┘
└─────────────────┘                                     │
                                                        ▼
                                               ┌──────────────────┐
                                               │  report.html     │
                                               │  per-step result │
                                               │  + screenshots   │
                                               └──────────────────┘

app.js ties everything together as a local web application.
```

### Files

| File | Purpose |
|---|---|
| `designer.html` | Single-file Test Designer — parses Task Recording XML, parameterization UI, test case grid, exports testdef. Works offline by double-clicking. |
| `run.js` | Node.js + Playwright runner — reads testdef, replays steps against D365 F&O using `data-dyn-controlname` selectors, writes HTML report. |
| `app.js` | Local web server — serves the Designer in your browser, runs tests from it with live output streaming, links to past reports. Zero npm dependencies. |
| `app.bat` | Double-click to start the app (Windows). |
| `setup.bat` | One-time setup — checks for Node.js, installs Playwright. |
| `1-login.bat` | One-time interactive D365 login — saves your browser session. |
| `2-check-plan.bat` | Drag a testdef onto this to see exactly what will run, without touching D365. |
| `3-run-tests.bat` | Drag a testdef onto this to run it. |

---

## How it works technically

### Test Designer (`designer.html`)
- Parses Task Recording XML using the browser's native `DOMParser` — no libraries.
- Resolves form names via the recording's `FormContexts` map and extracts canonical values from lookup annotations (so fields like "Vendor account" that were selected via a flyout still expose a clean typed value for parameterization).
- Classifies each step by action type: `SetValue`, `LookupSetValue`, `Click`, `Navigate`, `OpenLookup`, `LookupSelectRowIndex`, `LookupConfirmRow`, `CloseForm`.
- Exports a stable `testdef.json` schema that the runner consumes. Imports the same file back for editing.
- When served by `app.js`, a **Run panel** appears — environment config, sign-in, run controls, live output, report links.

### Runner (`run.js`)
- Uses **Playwright** with a persistent browser profile for authentication — you log in once interactively (MFA included), and the session is reused. Credentials are never scripted or stored.
- Selectors always use `data-dyn-controlname` scoped to `data-dyn-form-name` — stable across D365 updates, no fragile XPaths or auto-generated IDs.
- Before executing, builds an **action plan** per test case that resolves lookup patterns intelligently:
  - *Typed lookups* (vendor, item group, etc.): types the value directly, accepts the flyout match, skips the recorded in-flyout plumbing.
  - *Row-index lookups*: opens the flyout with `Alt+↓`, selects row N (flagged as fragile in the report — re-record by typing the value to make these reliable).
- All waits are condition-based: waits for D365's blocking overlay to clear, not fixed sleeps.
- Reads the D365 message bar after each step — a D365 validation error fails the step with the exact error text in the report.
- `--dry-run` mode prints the full action plan without launching a browser, so you can validate before touching the sandbox.

### App server (`app.js`)
- Binds to `127.0.0.1` only — not accessible from any other machine.
- Spawns `run.js` as a child process and streams output to the browser via **Server-Sent Events**.
- No npm dependencies — built entirely on Node.js built-in modules (`http`, `fs`, `path`, `crypto`, `child_process`).

---

## Quickstart

### Prerequisites
- Windows 10/11
- [Node.js LTS](https://nodejs.org) (the setup script will prompt you if it's missing)

### Setup (one time, ~10 minutes)

```
1. Download and extract this repo as a zip, or clone it.
2. Double-click  setup.bat
   (installs Playwright and downloads the Chromium browser)
3. Double-click  app.bat
   (starts the app, opens your browser)
4. In the Run section of the app:
   - Paste your D365 sandbox URL and click Save
   - Click "Sign in to D365..." and log in normally (MFA included)
```

### Running tests

```
1. In D365 F&O, create a Task Recording and download the XML.
2. Drop the XML onto the designer (top of the app page).
3. Tick which fields should be parameters.
4. Fill in the test case grid — TC01 is pre-filled with recorded values.
5. Click "Check plan" to see the action plan without touching D365.
6. Click "Run tests" — watch the browser replay your process.
7. Report opens automatically when the run finishes.
```

### CLI (optional)

```bash
# Dry run — validate without a browser
node run.js my-process.testdef.json --dry-run

# Run a specific test case
node run.js my-process.testdef.json \
  --env https://yourenv.sandbox.operations.dynamics.com \
  --cmp USMF --case TC01 --headed

# First-time login
node run.js --login --env https://yourenv.sandbox.operations.dynamics.com
```

---

## Supported D365 control types

| Control | Status |
|---|---|
| Text / number / date inputs | ✅ Full support |
| Button and menu-item clicks | ✅ Full support |
| Lookup / segmented entry (typed value) | ✅ Full support |
| Lookup by row index | ⚠️ Works but fragile — re-record by typing the value |
| Grid: new row + cell values | 🔜 Next priority |
| Tabs / FastTabs / dialogs | 🔜 Planned |
| Checkboxes / comboboxes | 🔜 Planned |

Unsupported actions are logged and skipped — the runner never crashes on an unknown step.

---

## Security

- **Localhost only** — the app server binds to `127.0.0.1`. No other machine can reach it.
- **No credentials stored** — login is done through a real browser window. Only a session cookie is saved (in `.auth-profile/`). Treat this folder like a password — don't sync it to OneDrive or shared drives.
- **No telemetry** — nothing leaves your machine except connections to your D365 environment and npm (during setup only).
- **Use a dedicated test service account** in D365 with only the permissions the tested process needs.
- **Sandbox only** — the runner creates real records. Never point it at a production environment.

See [SECURITY.md](SECURITY.md) for full details.

---

## Roadmap

- [ ] Grid row creation + cell editing
- [ ] Tab / FastTab / drop dialog support
- [ ] Checkbox and combobox support
- [ ] Assertion steps (verify a field value after a run)
- [ ] Multi-process testdef chaining
- [ ] Dark mode in the Designer 😄

---

## Licence

MIT — free to use, modify, and share.

---

## About

Built as a practical weekend tool by a D365 F&O Solution Architect who got tired of RSAT's setup overhead. If it's useful to you, feel free to open issues or PRs.
