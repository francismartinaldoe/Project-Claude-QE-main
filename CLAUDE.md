@../../NGCSClaude/CLAUDE.md

# NGCS CentralQE — Team Claude Context

---

## Team Identity

| Field | Value |
|-------|-------|
| Team name | CentralQE |
| Workstream | Quality Engineering |
| Skill prefix | `ngcs_qe-` |
| GitHub repo | `NGCS/NGCSClaude-QE` |
| Team repo admin | [Name] (C5303820) |

---

## Team Scope

This team owns the Central QE workstream — QA tooling, test case generation, and quality engineering capabilities for the NGCS programme. The primary tool is **NexQA HIVE**, a local Node.js app that connects to SAP Jira and Claude AI to automatically generate professional test cases as Excel workbooks.

This repo contains both the **Claude skills** and the **NexQA HIVE app code** — clone once and everything is ready.

---

## Team-Specific Skills

| Skill | Command | Purpose |
|-------|---------|---------|
| Install NexQA HIVE | `/ngcs_qe-install-tcgenerate` | One-time setup: Node.js, npm deps, config.json, Jira MCP |
| Start NexQA HIVE | `/ngcs_qe-launch-tcgenerate-nexqa` | Start the NexQA HIVE server and open the browser |
| Run tests | `/ngcs_qe-run-tests` | Run the NexQA HIVE unit test suite |
| Check config | `/ngcs_qe-check-config` | Validate config.json for NexQA HIVE |
| Team request | `/ngcs_qe-request` | Raise a request in this team's GitHub Issues |

---

## Key Contacts

| Role | Name | User-ID |
|------|------|---------|
| Team Repo Admin | [Name] | C5303820 |
| Team Core Member | [Name] | C5303820 |

---

## Team Knowledge

- `ngcs/knowledge/nexqa-hive.md` — NexQA HIVE app reference (architecture, config, auth paths, skills)

---

## Request Routing Keywords

Keywords: test case generation, NexQA HIVE, QA, quality engineering, Jira TC, Excel workbook, test automation, regression testing, functional testing

---

## NexQA HIVE — App

### What this project is

NexQA HIVE is a local Node.js web app that generates QA test cases as Excel workbooks. A user enters a Jira Feature ID (or up to 5), the server fetches the issue data via the SAP Jira MCP server, then calls the Claude CLI (`claude -p`) as a subprocess to generate test cases in JSON. The JSON is written into a styled `.xlsx` file using `xlsx-js-style` and `jszip`.

### Commands

```bash
# Install dependencies
npm install

# Start the server (then open http://localhost:3131)
node src/server.js

# Run unit tests
npm test
```

On Windows, `start.bat` double-click launches the server.

### Architecture

```
Browser (ui/index.html)
  → POST /generate (SSE stream)
  → server.js fetches Jira via runClaude() + MCP tool
  → server.js generates TCs via runClaude() (pure Claude, no tools)
  → server.js optionally reviews/refines TCs via runClaude()
  → Excel built in-memory (xlsx-js-style + jszip patch)
  → POST /download or /save-dialog writes the file
```

### Key files

| File | Purpose |
|------|---------|
| `src/server.js` | HTTP server, all API routes, SSE streaming, Claude subprocess, Excel builder |
| `src/generate_tc.js` | Standalone CLI TC generator (no web server) |
| `ui/index.html` | Single-file browser UI |
| `prompts.md` | All Claude prompt templates, parsed at runtime |
| `config.json` | Runtime config — port, model, Jira/Confluence settings, auth credentials |

### Auth paths

| Path | Claude auth | Jira auth |
|------|-------------|-----------|
| SAP Hyperspace | Hyperspace proxy | MCP OAuth |
| OAuth | `claude login` | MCP OAuth |
| API Key | `claude.apiKey` in config.json | `jira.personalAccessToken` in config.json |

### TC generation modes

- **Standard** — full coverage, uses `tc-generate` prompt
- **Concise** — brief format, uses `tc-generate-concise` prompt
- **Dual/Both** — runs both in parallel, produces a two-sheet Excel

### Important constraints

- `config.json` is gitignored — never commit it. Copy from `config.json.example`.
- `.bat` files must be written via `Node.js fs.writeFileSync` with `'ascii'` encoding — never use Edit/Write tools for `.bat` files
- No Unicode characters in `.bat` files
- All tests must pass after any change to `server.js` or `generate_tc.js`
