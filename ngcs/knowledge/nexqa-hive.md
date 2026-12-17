# NexQA HIVE — Team Knowledge Reference

## What it is

NexQA HIVE is a local Node.js web app that generates QA test cases as Excel workbooks.
A user enters a Jira Feature ID (or up to 5), the server fetches the issue data via the
SAP Jira MCP server, then calls the Claude CLI (`claude -p`) as a subprocess to generate
test cases in JSON. The JSON is written into a styled `.xlsx` file.

## App location

The app can be cloned/extracted to any folder. Open Claude Code inside that folder and run the skills — they detect the project root automatically via `pwd`.

## How to use (skills)

| Task | Command |
|------|---------|
| First-time setup | `/ngcs_qe-install-tcgenerate` |
| Start the app | `/ngcs_qe-launch-tcgenerate-nexqa` |
| Run unit tests | `/ngcs_qe-run-tests` |
| Validate config | `/ngcs_qe-check-config` |

## Starting manually

```bash
cd "<your-project-folder>"
node src/server.js
# Then open http://localhost:3131
```

Or double-click `start.bat` on Windows.

## Architecture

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

## Config fields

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

**Notable flags:**
- `claude.dumpReview` — writes raw review-refine response to `data/review_dump.txt`
- `claude.reviewDescriptionCap` — caps description length sent to review step (0 = unlimited)
- `confluence.dumpWikiContent` — dumps fetched wiki pages to `data/wiki_dump.txt`

## Auth paths

| Path | Who | Claude auth | Jira auth |
|------|-----|-------------|-----------|
| **A — SAP Hyperspace** | SAP VDI users | Hyperspace proxy | MCP OAuth |
| **B — OAuth** | Anyone with Claude account | `claude login` | MCP OAuth |
| **C — API Key** | No Claude account | `claude.apiKey` in config | `jira.personalAccessToken` in config |

## TC generation modes

- **Standard** — full coverage, uses `tc-generate` prompt
- **Concise** — brief format, uses `tc-generate-concise` prompt
- **Dual/Both** — runs both in parallel, produces a two-sheet Excel

For multi-issue runs (2–5 IDs), per-issue TCs are generated in parallel, then a separate
E2E sheet is generated across all features.

## Status endpoints

| Endpoint | Purpose |
|----------|---------|
| `GET /health` | Server liveness — returns `{"ok":true}` |
| `GET /check-jira` | Jira MCP auth status |
| `GET /check-claude` | Claude CLI availability |
| `GET /check-confluence` | Confluence MCP auth status |

## Running tests

```bash
cd "<your-project-folder>"
npm test
```

Covers: `extractPrompt`, `safeParseJSON`, `extractJSON`, `formatForPrompt`, history helpers,
`buildSheet`, HTTP endpoint smoke tests. Jest timeout is 15s.

## Important constraints

- `config.json` is gitignored — never commit it
- `.bat` files must be written via `Node.js fs.writeFileSync` with `'ascii'` encoding
- No Unicode characters in `.bat` files
- All tests must pass after any change to `server.js` or `generate_tc.js`
