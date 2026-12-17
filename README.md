# NGCS Team Claude Workspace — CentralQE

---

## About this repo

This is a team-specific Claude workspace for the **CentralQE** team within the NGCS programme.
It extends the central [NGCSClaude](https://github.tools.sap/NGCS/NGCSClaude) workspace with
team-specific skills, agents, and knowledge.

The primary tool owned by this team is **NexQA HIVE** — an AI-powered test case generation app
that connects to SAP Jira and Claude AI to produce formatted Excel workbooks.

This repo contains both the **Claude skills** and the **NexQA HIVE app code** — clone once and everything is ready.

**Architecture reference:**
[NGCS Multi-Team Claude Architecture](https://github.tools.sap/NGCS/NGCSClaude/blob/main/ngcs/NGCS_MultiTeam_Architecture.html)

---

## How it works

Everyone opens `NGCSClaude/` in VSCode — this is the single workspace for all NGCS users.
Team-specific content (this repo) is cloned into `NGCSClaude/teams/NGCSClaude-QE/` (gitignored).
The git-sync hook in NGCSClaude auto-resets both the central repo and all repos under `teams/`
on every prompt. Central `CLAUDE.md` includes this repo's `CLAUDE.md` via an `@include` line.

```
C:/Users/.../ClaudeProj/
  NGCSClaude/                    ← everyone opens this in VSCode
    .claude/commands/            ← central skills
    ngcs/knowledge/              ← central knowledge
    CLAUDE.md                    ← @include → teams/NGCSClaude-QE/CLAUDE.md
    teams/
      NGCSClaude-QE/             ← this repo (gitignored, cloned by team members)
        .claude/commands/        ← team skills  (ngcs_qe-*)
        .claude/agents/          ← team agents
        ngcs/knowledge/          ← team knowledge (nexqa-hive.md)
        src/                     ← NexQA HIVE server source
        ui/                      ← NexQA HIVE browser UI
        CLAUDE.md                ← team-specific context
```

---

## Onboarding — team members

1. Ensure you have `NGCSClaude/` cloned and working (`/ngcs_tech-update` passes)
2. Clone this repo into the teams/ folder:
   ```bash
   cd ~/ClaudeProj/NGCSClaude/teams
   git clone https://github.tools.sap/NGCS/NGCSClaude-QE.git NGCSClaude-QE
   ```
3. On the next prompt, Claude will load team content automatically
4. To install and launch NexQA HIVE: run `/ngcs_qe-install-tcgenerate` then `/ngcs_qe-launch-tcgenerate-nexqa`

---

## Onboarding — new team repo (one-time, done by central core team)

1. **Team lead** forks `NGCSClaude-Template` → names it `NGCSClaude-QE`
2. **Team lead** sets GitHub access: Admin for themselves, Write for 1–2 team core members, Read for all others
3. **Team lead** notifies central core team: repo name + contact User-ID
4. **Central** makes one commit to NGCSClaude adding:
   - Entry in `git-sync-check.sh` TEAM_REPOS array
   - `@teams/NGCSClaude-QE/CLAUDE.md` to central `CLAUDE.md`

---

## Repo structure

```
.claude/
  commands/
    ngcs_qe-install-tcgenerate.md       ← one-time setup for NexQA HIVE
    ngcs_qe-launch-tcgenerate-nexqa.md  ← start the NexQA HIVE server
    ngcs_qe-run-tests.md                ← run unit test suite
    ngcs_qe-check-config.md             ← validate config.json
    ngcs_qe-request.md                  ← raise issues in this repo
  agents/
    nexqa-specialist.md                 ← NexQA HIVE codebase expert agent
ngcs/
  team-checks.sh                        ← called by /ngcs_tech-update for validation
  knowledge/
    nexqa-hive.md                       ← NexQA HIVE app reference knowledge
src/
  server.js                             ← HTTP server, routes, SSE, Claude subprocess, Excel builder
  generate_tc.js                        ← standalone CLI TC generator
  unit.test.js                          ← Jest unit test suite
ui/
  index.html                            ← single-file browser UI
prompts.md                              ← all Claude prompt templates (parsed at runtime)
config.json.example                     ← copy to config.json and fill in credentials
package.json                            ← npm scripts and dependencies
start.bat                               ← Windows double-click launcher
setup.bat                               ← Windows one-time setup helper
CLAUDE.md                               ← team context loaded into every session
.gitignore
README.md
```

---

## NexQA HIVE — Quick start

```bash
# 1. Copy and configure
cp config.json.example config.json
# Edit config.json — set model, Jira mcpServerName, and auth credentials

# 2. Install dependencies
npm install

# 3. Start the server
node src/server.js
# Then open http://localhost:3131 in your browser
```

On Windows, double-click `start.bat` to launch the server directly.

Or use the Claude skills: `/ngcs_qe-install-tcgenerate` → `/ngcs_qe-launch-tcgenerate-nexqa`

---

## Team core group

| Name | User-ID | Role |
|------|---------|------|
| [Team Lead] | C5303820 | Team Repo Admin + Write |
| [Team Core Member] | C5303820 | Write |

All other NGCS team members: Read only.

---

## Skills in this repo

| Skill | Command | Purpose |
|-------|---------|---------|
| Install | `/ngcs_qe-install-tcgenerate` | One-time setup — Node.js, npm, config.json, Jira MCP |
| Start | `/ngcs_qe-launch-tcgenerate-nexqa` | Start NexQA HIVE server and open browser |
| Run tests | `/ngcs_qe-run-tests` | Run unit test suite and summarise results |
| Check config | `/ngcs_qe-check-config` | Validate config.json fields |
| Team request | `/ngcs_qe-request` | Raise a request directly in this team's GitHub Issues |

---

## Adding skills

1. Create a `.md` file in `.claude/commands/` — name it `ngcs_qe-[what-it-does].md`
2. Follow the skill format from central (see `.claude/commands/` in NGCSClaude)
3. Run `/ngcs_tech-skill-validator` to validate before committing
4. Commit and push — team members get it on their next prompt automatically

---

## Raising requests

- **Team-specific request:** run `/ngcs_qe-request` — opens an issue in this repo
- **Central request:** run `/ngcs_tech-request` — routes to correct repo (central or team) based on content
