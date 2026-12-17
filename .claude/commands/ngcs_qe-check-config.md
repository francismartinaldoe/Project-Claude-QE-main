---
name: ngcs_qe-check-config
description: Read config.json and validate all required fields for NexQA HIVE — auth mode, port, model, Jira settings.
allowed-tools: Read Bash(node *) Bash(pwd)
---

## Current NexQA HIVE config.json

First, detect the project root by running `pwd` and capturing the output as PROJECT_ROOT (trim trailing whitespace, convert backslashes to forward slashes).

Then run:

!`node -e "const p=process.argv[1];const c=require(p+'/config.json');console.log(JSON.stringify({server:c.server,claude:{model:c.claude?.model,timeout:c.claude?.timeoutSeconds,hasApiKey:!!c.claude?.apiKey},jira:{mcpServerName:c.jira?.mcpServerName,baseUrl:c.jira?.baseUrl,hasPAT:!!c.jira?.personalAccessToken,maxIssues:c.jira?.maxIssuesPerRun}},null,2))" "$(pwd)" 2>&1`

## Instructions

Validate the config and report:
1. **Auth mode** — API Key (apiKey set) or OAuth (apiKey blank)
2. **Port** — is it set and in the 3131-3140 range?
3. **Model** — is it a valid Claude model name?
4. **Jira** — mcpServerName and baseUrl present?
5. **Issues** — flag anything missing or misconfigured
