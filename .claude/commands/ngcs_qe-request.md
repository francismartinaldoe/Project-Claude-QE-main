# Skill: /ngcs_qe-request
#
# PURPOSE: Raise a team-specific request directly in this team's GitHub Issues.
# Skips routing — use this when you know the request belongs to CentralQE.
# For requests that may belong to central or another team, use /ngcs_tech-request instead.

Collect the following details from the user in sequence:

1. **Title** — one-line summary of the request
2. **Description** — what is needed and why (business context, current pain point)
3. **Type** — choose one:
   - New skill
   - New agent
   - Knowledge update
   - Change to existing skill/agent
   - Other
4. **Priority** — Very High / High / Medium / Low

Once all details are collected, confirm with the user:
> "I will create a GitHub Issue in **NGCS/NGCSClaude-QE** with the above details. Confirm?"

On confirmation, create the issue:

```bash
GH_HOST=github.tools.sap gh issue create \
  --repo NGCS/NGCSClaude-QE \
  --title "[TYPE] TITLE" \
  --body "BODY" \
  --label "ngcs-request,type:TYPE_LABEL"
```

Label mapping:
- New skill → `type:slash-command`
- New agent → `type:agent`
- Knowledge update → `type:knowledge-update`
- Change → `type:change`
- Other → `type:other`

After creating the issue, show the user the issue URL.
