---
name: ngcs_qe-install-tcgenerate
description: One-time setup for NexQA HIVE — checks Node.js, installs npm dependencies, writes config.json, registers Jira MCP (OAuth). Run once after cloning. Self-heals common failures automatically.
allowed-tools: Bash(node *) Bash(npm install*) Bash(npm cache*) Bash(claude *) Bash(claude mcp add *) Bash(winget *) Bash(pwd) Read Write
---

## NexQA HIVE — First-Time Setup

**Before starting:** If the status bar shows "manual mode on", press `Shift+Tab` once to switch to "accept edits" mode. This prevents permission prompts during setup.

Work through each step in order. Self-heal failures automatically before reporting them. Print a clear `[OK]`, `[SKIP]`, or `[FAIL]` status line after every step.

---

### Step 0 — Detect project root

Run:
```
pwd
```

Capture the output as PROJECT_ROOT (trim any trailing whitespace or newline). Normalise the path for Node.js:
- Convert backslashes to forward slashes
- If the path starts with `/c/` (Git Bash style), convert to `C:/` (e.g. `/c/Users/foo/project` → `C:/Users/foo/project`)

Print: `[INFO] Project root: <PROJECT_ROOT>`

Verify the project exists:
```
node -e "const fs=require('fs');console.log(fs.existsSync('<PROJECT_ROOT>/package.json')?'FOUND':'MISSING')"
```

- If `MISSING` → print:
  ```
  [FAIL] NexQA HIVE project not found at <PROJECT_ROOT>
  Ensure you have opened Claude Code inside the NexQA HIVE project folder, then re-run.
  ```
  **STOP.**

Print: `[OK] Project found`

---

### Step 1 — Check Node.js

Run:
```
node --version
```

Parse the major version number from the output (e.g. `v20.11.0` → `20`).

- If the command succeeds and major version ≥ 18 → print `[OK] Node.js {version}` and continue.
- If Node.js is missing or version < 18:
  1. Print `[INFO] Node.js not found or too old — attempting install via winget...`
  2. Run: `winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements`
  3. Re-run `node --version` to verify.
  4. If still not available → print:
     ```
     [FAIL] Node.js could not be installed automatically.
     Manual fix: https://nodejs.org/en/download  (choose LTS)
     Or run:    winget install OpenJS.NodeJS.LTS
     After installing, re-run /ngcs_qe-install-tcgenerate.
     ```
     **STOP.**

---

### Step 2 — Install npm dependencies

Run:
```
cd "<PROJECT_ROOT>" && npm install
```

- If it succeeds → print `[OK] npm dependencies installed` and continue.
- If it fails:
  1. Print `[INFO] npm install failed — clearing cache and retrying...`
  2. Run: `npm cache clean --force`
  3. Retry: `cd "<PROJECT_ROOT>" && npm install`
  4. If it fails again → print the full error output and:
     ```
     [FAIL] npm install could not complete. Check your internet connection and retry.
     ```
     **STOP.**

---

### Step 3 — Create config.json

Check whether `<PROJECT_ROOT>/config.json` already exists:
```
node -e "const fs=require('fs');console.log(fs.existsSync('<PROJECT_ROOT>/config.json')?'EXISTS':'MISSING')"
```

- If `EXISTS` → print `[SKIP] config.json already exists — skipping creation.` and go to Step 4.
- If `MISSING`:
  1. Find a free port by running:
     ```
     node -e "const net=require('net');let p=3131;(function t(){const s=net.createServer();s.listen(p,()=>{s.close(()=>process.stdout.write(String(p)))}).on('error',()=>{p++;if(p<=3140)t();else process.stdout.write('3131')})})()"
     ```
     Capture the printed number as FREE_PORT.
  2. Check whether `<PROJECT_ROOT>/config.json.example` exists:
     ```
     node -e "const fs=require('fs');console.log(fs.existsSync('<PROJECT_ROOT>/config.json.example')?'EXISTS':'MISSING')"
     ```
     - If `EXISTS` → copy it as the base:
       ```
       node -e "const fs=require('fs');let c=JSON.parse(fs.readFileSync('<PROJECT_ROOT>/config.json.example','utf8'));c.server.port=<FREE_PORT>;fs.writeFileSync('<PROJECT_ROOT>/config.json',JSON.stringify(c,null,2));console.log('OK')"
       ```
       Print: `[OK] config.json created from config.json.example (port <FREE_PORT>)`
     - If `MISSING` → write the default template:
       Write the following JSON to `<PROJECT_ROOT>/config.json`, replacing the port value with FREE_PORT:
       ```json
       {
         "server": { "port": 3131 },
         "claude": {
           "model": "claude-sonnet-4-6",
           "timeoutSeconds": 1800,
           "apiKey": "",
           "dumpReview": false,
           "reviewDescriptionCap": 0
         },
         "jira": {
           "mcpServerName": "sap-jira-prod",
           "maxChildFetch": 20,
           "maxIssuesPerRun": 5,
           "baseUrl": "https://jira.tools.sap",
           "personalAccessToken": ""
         },
         "confluence": {
           "mcpServerName": "sap-confluence",
           "maxChildDepth": 2,
           "dumpWikiContent": false
         }
       }
       ```
       Print: `[OK] config.json written from default template (port <FREE_PORT>)`

---

### Step 4 — Jira MCP setup (optional)

Run `claude mcp list` and capture the output. Do NOT print the raw output or narrate results.

Parse the list into server names and their authentication status. For each server, note whether the output contains "Needs authentication" next to its name.

**If no servers are registered at all**, print EXACTLY:
```
Step 4 — Jira MCP Setup

No MCP servers are currently registered.

  - Type "new" to register a new Jira MCP server
  - Type "skip" to skip Jira MCP setup (you can add it later)
```

**If servers are registered**, print EXACTLY (substituting the actual numbered list, appending "[authenticated]" or "[needs auth]" based on status):
```
Step 4 — Jira MCP Setup

The following MCP servers are currently registered:
  1. <server-name> [authenticated]
  2. <server-name> [needs auth]
  ...

Which MCP server is your Jira instance?
  - Type the number or name from the list above to use an existing server
  - Type "new" to register a new Jira MCP server
  - Type "skip" to skip Jira MCP setup (you can add it later)
```

Wait for the user's reply:
- If the user types a **number or name** matching an entry in the list:
  1. Set MCP_NAME to that server name.
  2. Read `<PROJECT_ROOT>/config.json`, update `jira.mcpServerName` to MCP_NAME, write it back.
  3. Print `[OK] Jira MCP configured and saved to config.json.`
  4. **Check the auth status of MCP_NAME from the earlier `claude mcp list` output:**
     - If MCP_NAME shows "Needs authentication" → go to Step 5 (authentication required).
     - If MCP_NAME appears to be authenticated (no "Needs authentication" next to it) → print `[OK] Jira MCP already authenticated — skipping auth step.` and go to Step 6.
- If the user types **"new"** → go to Step 4a.
- If the user types **"skip"** (or no/later/n) → print `[SKIP] Jira MCP setup skipped.` and go to Step 6.

---

### Step 4a — Collect new Jira MCP server details

Print EXACTLY:
```
Enter Jira MCP server details (press Enter to use defaults):
  Name [sap-jira-prod]:
  URL  [https://mcp.jira.tools.sap/mcp]:
```

- If the user presses Enter or types nothing for a field → use the default value shown in brackets.
- Capture inputs as MCP_NAME and MCP_URL.

---

### Step 4b — Register new Jira MCP server

Run silently:
```
claude mcp add <MCP_NAME> --transport http <MCP_URL> --scope project
```

- If that errors, retry without `--scope project`:
  ```
  claude mcp add <MCP_NAME> --transport http <MCP_URL>
  ```
- Run `claude mcp list` to verify — do NOT print the raw output.
  - If MCP_NAME now appears:
    1. Update `<PROJECT_ROOT>/config.json` — set `jira.mcpServerName` to MCP_NAME.
    2. Print `[OK] Jira MCP server registered and saved to config.json.`
    3. Print EXACTLY:
```
[INFO] MCP server registered. You MUST restart this Claude Code session before authenticating.

  Steps:
    1. Close this Claude Code window completely
    2. Reopen Claude Code in this project folder
    3. Run /ngcs_qe-install-tcgenerate again — setup will resume from the authentication step

Restart now and re-run the command to continue.
```
    **STOP.**
  - If it still does not appear → print EXACTLY:
```
[WARN] Could not register Jira MCP automatically.
You can add it manually: In Claude Code → /mcp → Add Server → HTTP/SSE
Continuing setup without Jira MCP...
```
    Set JIRA_MCP_SKIPPED=true and go to Step 6.

---

### Step 5 — Authenticate Jira MCP via OAuth

Track AUTH_ATTEMPTS = 0. Maximum attempts = 2. If JIRA_MCP_SKIPPED is true, skip this step entirely.

**First, verify whether authentication is actually needed** by re-running:
```
claude mcp list
```
Parse the output. If MCP_NAME is listed WITHOUT "Needs authentication" → print `[OK] Jira MCP already authenticated.` and go to Step 6.

**Attempt loop** (repeat at most 2 times):

1. Increment AUTH_ATTEMPTS.

2. Print: `[INFO] Jira MCP authentication required — attempting automatically...`

3. Try the fast-track command:
   ```
   claude mcp auth ${MCP_NAME}
   ```
   - If the command runs and a browser window opens:
     - Wait for the OAuth flow to complete in the browser.
     - After it completes (or the user reports it completed), re-run `claude mcp list` and check MCP_NAME's status.
     - If MCP_NAME is no longer showing "Needs authentication" → print `[OK] Jira MCP authenticated successfully.` and go to Step 6.
     - If still showing "Needs authentication" and AUTH_ATTEMPTS < 2 → loop back to step 1.
   - If the subcommand is not recognised or no browser opens → go to step 4 (manual flow).

4. Print EXACTLY (substituting the attempt number):
   ```
   [INFO] Auto-authentication unavailable — manual steps required (attempt <N> of 2):

   Please complete these steps NOW:
     1. In THIS Claude Code session, type:  /mcp
     2. Select your Jira MCP server from the list
     3. Choose "Authenticate" (or "Re-authenticate")
     4. A browser window will open — log in with your SAP credentials
     5. After the browser redirects back, type "done" here to continue
        (or type "skip" to skip Jira MCP and continue setup)
   ```

5. Wait for the user to reply:
   - If "done" (or similar):
     - Re-run `claude mcp list` and check MCP_NAME's status.
     - If MCP_NAME is no longer showing "Needs authentication" → print `[OK] Jira MCP authenticated successfully.` and go to Step 6.
     - If still showing "Needs authentication" and AUTH_ATTEMPTS < 2 → print `[WARN] Still showing unauthenticated — retrying...` and loop back to step 1.
   - If "skip" (or no/cancel/later) → print `[SKIP] Jira MCP auth skipped by user.` and go to Step 6.
   - If AUTH_ATTEMPTS = 2 and still failing → print:
     ```
     [WARN] Jira MCP authentication did not complete after 2 attempts.
     You can authenticate later via /mcp in Claude Code.
     Continuing setup...
     ```
     Go to Step 6.

---

### Step 6 — Done

Print:
```
╔══════════════════════════════════════════╗
║   NexQA HIVE — Setup Complete!          ║
╠══════════════════════════════════════════╣
║                                          ║
║   All steps completed successfully.     ║
║                                          ║
║   Next step: Run /ngcs_qe-launch-tcgenerate-nexqa   ║
║   to launch the app.                    ║
║                                          ║
╚══════════════════════════════════════════╝
```
