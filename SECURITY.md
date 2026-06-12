# Security

## Threat model

`app.js` runs a local web server on your PC. `run.js` opens a real browser and logs into your D365 environment. This document explains exactly what is and isn't safe.

## What is secure by design

**Network binding — localhost only.**
The server listens on `127.0.0.1:4517`, not `0.0.0.0`. No other machine on your network, VPN, or the internet can reach it. This is hardcoded and cannot be changed by configuration.

**No credentials stored.**
The tool never sees, asks for, or saves your Entra ID / Microsoft 365 password or MFA codes. Login is handled entirely by a real browser window. What is saved to `.auth-profile/` is a browser session state — exactly like staying logged in to a website in Chrome.

**No data leaves your machine except to D365.**
There is no telemetry, no cloud backend, no license server. The only outbound connections are your D365 environment (during login and test runs) and the npm registry (only during `setup.bat`, once).

**Path traversal blocked.**
The server validates that any file it serves from `results/` stays inside that folder. Requests like `/results/../../run.js` receive a 403.

**Testdef files are ephemeral.**
When you trigger a run from the browser, the testdef is written to `runs-tmp/`, used, and immediately deleted. It is not persisted by the server.

## Risks you should understand

### `.auth-profile/` is a live D365 session
Anyone who copies this folder can log into your D365 environment as you, from any machine, until the session expires.

- Keep it only inside your local `d365-tester` folder.
- Do **not** sync to OneDrive, SharePoint, or any shared/team drive.
- Do **not** include it in zip files you share with colleagues.
- When finished testing permanently, delete the folder to revoke the session.

### No app-level authentication
Any process running on your PC while `app.bat` is open can call `http://127.0.0.1:4517` and trigger a test run. Do not run `app.bat` on a shared server or a machine where other users have active sessions. Run it on your own workstation only.

### Test runs create real records in D365
The runner does not mock anything. It creates actual records in whatever environment you point it at. Always use a sandbox environment with a regular data refresh — never point `--env` at a production environment.

### The D365 account used matters
The session runs as whatever account you logged in with. That account can do anything it has permission to do in D365. Use a dedicated test service account with only the permissions the tested process requires.

## Recommendations

| Action | Why |
|---|---|
| Use a dedicated D365 test service account | Limits blast radius; easy to revoke |
| Add `.auth-profile/` to `.gitignore` | Prevents accidental credential leak if using Git |
| Run `app.bat` on your own workstation only | Prevents other local processes from triggering runs |
| Point only at a sandbox with data refresh | Keeps test records isolated from real data |
| Delete `.auth-profile/` before sharing the folder | Each person must do their own login |
| Close `app.bat` when not actively testing | Minimises the window of exposure |

## What this tool is not

This is a local automation tool — not a production multi-user web application. The security profile is closer to a browser extension you control than a web service. The localhost-only binding enforces that boundary technically, not just by policy.

If a shared team server deployment is ever needed, the additions required would be: HTTPS with a certificate, an API key or Windows authentication check, and binding to the server's internal IP only.
