# NexQA HIVE — Skills Reference

This repo provides the following Claude Code skills for the **CentralQE** team (`ngcs_qe-` prefix).

---

## Skills

| Skill | Command | Purpose |
|-------|---------|---------|
| Install | `/ngcs_qe-install-tcgenerate` | One-time setup — Node.js, npm deps, config.json, Jira MCP OAuth |
| Start | `/ngcs_qe-launch-tcgenerate-nexqa` | Start the NexQA HIVE server and open the browser |
| Run tests | `/ngcs_qe-run-tests` | Run the unit test suite and summarise pass/fail results |
| Check config | `/ngcs_qe-check-config` | Validate config.json — auth mode, port, model, Jira settings |
| Team request | `/ngcs_qe-request` | Raise a request in this team's GitHub Issues |

---

## Typical workflow

```
1. /ngcs_qe-install-tcgenerate    ← run once after cloning
2. /ngcs_qe-launch-tcgenerate-nexqa  ← start the app each session
3. /ngcs_qe-check-config          ← diagnose config issues
4. /ngcs_qe-run-tests             ← Unit Test verify after code changes
```

---

## Skill files

All skills live in `.claude/commands/` and follow the Claude Code skill frontmatter format:

```
---
name: ngcs_qe-<slug>
description: <one-line description shown in skill picker>
allowed-tools: <whitelist of permitted tools>
---
```

To add a skill: create a new `.md` file in `.claude/commands/`, name it `ngcs_qe-<what-it-does>.md`, then run `/ngcs_tech-skill-validator` before committing.

---

## App overview

NexQA HIVE is a local Node.js web app (`src/server.js`) that fetches Jira issues via the SAP Jira MCP server and calls `claude -p` as a subprocess to generate test cases as styled `.xlsx` workbooks.

Key files: `src/server.js`, `src/generate_tc.js`, `ui/index.html`, `prompts.md`, `config.json`

Full reference: `ngcs/knowledge/nexqa-hive.md`
