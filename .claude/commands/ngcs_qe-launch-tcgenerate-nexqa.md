---
name: ngcs_qe-launch-tcgenerate-nexqa
description: Start the NexQA HIVE server and open the browser. Automatically re-authenticates Jira MCP if the token is expired. Server shuts down within 30s after you close all browser tabs.
allowed-tools: Bash(node *) Bash(claude *) Bash(cmd *) Bash(powershell *) Bash(pwd) Read
---

## NexQA HIVE — Start Server

Work through each step in order. Print a clear `[OK]` or `[FAIL]` status after every step.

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

---

### Step 1 — Check prerequisites

Read `<PROJECT_ROOT>/config.json`.

- If it does not exist → print:
  ```
  [FAIL] config.json not found.
  Run /ngcs_qe-install-tcgenerate first to complete setup.
  ```
  **STOP.**

Extract `server.port` from the JSON. Remember this as PORT.
Extract `jira.mcpServerName` from the JSON. Remember this as JIRA_MCP_NAME (default: `sap-jira-prod` if blank).

Print: `[OK] config.json found — port <PORT>`

---

### Step 2 — Check Jira MCP status

Run:
```
claude mcp list
```

Capture the full output. Do NOT print the raw output.

Parse the output to determine:
- Is `<JIRA_MCP_NAME>` listed at all?
- If listed, does the line contain "Needs authentication"?

**Case A — Not listed:**
Print `[SKIP] Jira MCP (<JIRA_MCP_NAME>) not installed — skipping Jira setup.` and go directly to Step 4.

**Case B — Listed and already authenticated** (no "Needs authentication" on its line):
Print `[OK] Jira MCP (<JIRA_MCP_NAME>) is authenticated — no action needed.` and go directly to Step 4.

**Case C — Listed but needs authentication:**
Print:
```
[INFO] Jira MCP (<JIRA_MCP_NAME>) is installed but needs authentication.
Attempting automatic authentication...
```
Go to Step 3.

**Case D — Listed, auth status unclear:**
Ask the user:
```
Jira MCP (<JIRA_MCP_NAME>) is installed. Do you want to connect it?
  • Yes — enables Jira Feature ID input and fetches story details
  • No  — skip; you can still generate TCs from Custom Context
```
- If the user answers **no** → print `[SKIP] Jira MCP skipped.` and go directly to Step 4.
- If the user answers **yes** (or presses Enter) → go to Step 3.

---

### Step 3 — Authenticate Jira MCP

Track AUTH_ATTEMPTS = 0. Maximum attempts = 2.

**Attempt loop** (repeat at most 2 times):

1. Increment AUTH_ATTEMPTS.

2. Try the fast-track command:
   ```
   claude mcp auth <JIRA_MCP_NAME>
   ```
   - If a browser opens:
     - Wait for the OAuth flow to complete in the browser.
     - After completion, verify by re-running `claude mcp list` and checking whether "Needs authentication" is still present for `<JIRA_MCP_NAME>`.
     - If authenticated → print `[OK] Jira MCP authenticated successfully.` and go to Step 4.
     - If still showing "Needs authentication" and AUTH_ATTEMPTS < 2 → loop back to step 1.
   - If the subcommand is not recognised or no browser opens → go to step 3 (manual flow).

3. Print EXACTLY (substituting the attempt number):
   ```
   [INFO] Auto-authentication unavailable — manual steps required (attempt <N> of 2):

     1. In THIS Claude Code session, type:  /mcp
     2. Select "<JIRA_MCP_NAME>" from the list
     3. Choose "Re-authenticate"
     4. Log in with your SAP credentials in the browser
     5. After the browser redirects back, say "done" here
        (or say "skip" to continue without Jira)
   ```

4. Wait for the user to reply:
   - If "done" (or similar):
     - Re-run `claude mcp list` and check `<JIRA_MCP_NAME>` status.
     - If no longer showing "Needs authentication" → print `[OK] Jira MCP authenticated.` and go to Step 4.
     - If still showing "Needs authentication" and AUTH_ATTEMPTS < 2 → print `[WARN] Still showing unauthenticated — retrying...` and loop back to step 1.
   - If "skip" (or no/cancel/later) → print `[SKIP] Jira MCP auth skipped.` and go to Step 4.
   - If AUTH_ATTEMPTS = 2 and still failing → print:
     ```
     [WARN] Could not authenticate Jira MCP after 2 attempts.
     The app will start but the Jira pill will show RED.
     Fix: type /mcp → Re-authenticate, then refresh the browser.
     ```
     Go to Step 4.

---

### Step 4 — Start the server and open the browser

**First, check if the server is already running** — replace `<PORT>` with the actual port:
```
node -e "const http=require('http');http.get('http://localhost:<PORT>/health',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>console.log(d))}).on('error',e=>console.log('NOT_RUNNING'))"
```

- If the response contains `"ok":true` → the server is already running. Print `[INFO] Server already running — restarting for a clean session.`
  Kill the existing process on that port:
  ```
  node -e "const http=require('http');http.get('http://localhost:<PORT>/shutdown',()=>{}).on('error',()=>{})"
  ```
  Then wait 3 seconds:
  ```
  node -e "setTimeout(()=>{},3000)"
  ```
- If the response is `NOT_RUNNING` → no existing server, continue directly to spawning.

**Start the server as a background process:**
```
node -e "const {spawn}=require('child_process');const p=spawn(process.execPath,['src/server.js'],{cwd:'<PROJECT_ROOT>',detached:true,stdio:'ignore'});p.on('error',function(e){console.error('ERR:'+e.message)});p.unref();setTimeout(function(){console.log('started')},500)"
```

Wait 3 seconds for the server to initialise:
```
node -e "setTimeout(()=>{},3000)"
```

Confirm the server is up — replace `<PORT>` with the actual port:
```
node -e "const http=require('http');http.get('http://localhost:<PORT>/health',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>console.log(d))}).on('error',e=>console.log('ERROR:'+e.message))"
```

- If the response contains `"ok":true` → server is up, continue.
- If it errors → wait 2 more seconds and retry once.
- If still failing → print:
  ```
  [FAIL] Server did not start. Check for errors by reading <PROJECT_ROOT>/data/server.log.
  ```
  **STOP.**

Open the browser — replace `<PORT>` with the actual port:
```
node -e "const {exec}=require('child_process');exec('start http://localhost:<PORT>',{shell:'cmd.exe'},function(e){if(e)console.error('ERR:'+e.message);else console.log('OK')})"
```
If the above returns `ERR:` or the browser does not open, fall back to:
```
powershell -Command "Start-Process 'http://localhost:<PORT>'"
```

Print:
```
╔══════════════════════════════════════════╗
║   NexQA HIVE — Server Started!          ║
╠══════════════════════════════════════════╣
║                                          ║
║   URL : http://localhost:<PORT>          ║
║                                          ║
║   The browser should open automatically.║
║   Close all browser tabs to stop the    ║
║   server automatically (~30 seconds).   ║
║                                          ║
╚══════════════════════════════════════════╝
```

---

### Step 5 — Verify Jira MCP authentication (only if Jira was not skipped)

If Jira was skipped (not installed or user chose No) → print `[SKIP] Jira check skipped.` **DONE.**

Otherwise, wait 2 seconds then call the check endpoint — replace `<PORT>`:
```
node -e "const http=require('http');http.get('http://localhost:<PORT>/check-jira',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>console.log(d))}).on('error',e=>console.log('ERROR:'+e.message))"
```

Parse the JSON response:

- If `"ok":true` → print `[OK] Jira MCP connected — ready to generate test cases.` **DONE.**
- If `"authFailed":true` or `"ok":false`:
  1. Print: `[INFO] Jira token still not valid — attempting auto re-authentication...`
  2. Run: `claude mcp auth <JIRA_MCP_NAME>`
     - If browser opens and completes → wait 5 seconds → re-run the `/check-jira` check.
     - If subcommand not recognised → print manual fallback:
       ```
       [INFO] Please re-authenticate manually:
         1. Type /mcp in this session
         2. Select "<JIRA_MCP_NAME>" → Re-authenticate
         3. Log in with SAP credentials in the browser
         4. Say "done" here when complete
       ```
       After user confirms → re-run the `/check-jira` check.
  3. After retry:
     - If `"ok":true` → print `[OK] Jira MCP re-authenticated — ready.` **DONE.**
     - If still failing → print:
       ```
       [WARN] Jira MCP still not authenticated.
       The app is running at http://localhost:<PORT> but the Jira pill will show RED.
       You can still generate TCs using Custom Context.
       Fix: complete /mcp → Re-authenticate, then refresh the browser.
       ```
- If `ERROR:` (server unreachable) → print `[WARN] Could not reach /check-jira — server may still be starting. Refresh the browser in a few seconds.`
