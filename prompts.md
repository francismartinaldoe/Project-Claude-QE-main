<!-- ── JIRA FETCH PROMPT (CLI / generate_tc.js) ──────────────────────────────── -->
<!-- prompt: jira-fetch -->
Use the {{mcpTool}} tool to fetch issue {{issueId}} with fields summary,description,comment,issuelinks. Limit comments to the 10 most recent only. Then output ONLY a JSON object with exactly these keys: "summary", "description", "comments", "linkedIssues", "acceptanceCriteria". Extract as follows:
- summary: string
- description: string
- comments: array of { author, body } from the 10 most recent comments
- linkedIssues: array of { key, summary, linkType, direction } from issuelinks — linkType is the type name (e.g. "Parent-Child", "Tests"), direction is "inward" or "outward"
- acceptanceCriteria: empty array
No explanation, no markdown, just the JSON object.
<!-- end-prompt -->


<!-- ── JIRA FETCH FULL PROMPT (server.js / UI panel) ────────────────────────── -->
<!-- prompt: jira-fetch-full -->
Use the {{mcpTool}} tool to fetch issue {{issueId}} with fields summary,description,status,issuetype,priority,reporter,assignee,labels,created,updated,comment,issuelinks. Limit comments to the 10 most recent only. Then output ONLY a JSON object with exactly these keys: "summary", "description", "status", "issuetype", "priority", "reporter", "assignee", "labels", "created", "updated", "comments", "linkedIssues", "acceptanceCriteria". Extract as follows:
- summary: string
- description: plain text string — strip ALL markdown formatting (remove ##, **, __, *, _, ~~, backticks, [text](url) → just text, HTML tags). Keep the content, remove only the formatting symbols.
- status: use the status NAME field (e.g. "Validation", "In Progress", "Done") — NOT the category
- issuetype, priority, reporter, assignee: display names
- labels: array of strings
- created, updated: ISO date strings
- comments: array of { author, body } from the 10 most recent comments — body as plain text, strip markdown
- linkedIssues: array of { key, summary, linkType, direction } from issuelinks:
  - linkType: the type name (e.g. "Parent-Child", "Tests", "Defect")
  - direction: use "outward" if the linked issue appears in outward_issue field, use "inward" if it appears in inward_issue field
- acceptanceCriteria: empty array
No explanation, no markdown, just the JSON object.
<!-- end-prompt -->


<!-- ── JIRA FETCH CHILD STORIES BATCH (server.js — all children in one call) ──── -->
<!-- prompt: jira-fetch-children-batch -->
Use the {{mcpTool}} tool to fetch each of these Jira issues one by one: {{childKeys}}

For each issue fetch fields: summary,description,status,comment. Limit comments to 3 most recent per issue.

IMPORTANT: If a fetched issue has status "Blocked" or "Cancelled", skip it entirely — do NOT include it in the output array.

Then output ONLY a JSON array (one object per non-skipped issue) with exactly these keys per object:
- key: the issue key string
- summary: string
- description: plain text string — strip ALL markdown formatting (remove ##, **, __, *, _, ~~, backticks, [text](url) → just text, HTML tags). Keep the content, remove only the formatting symbols.
- acceptanceCriteria: extract acceptance criteria from description or comments — look for sections labelled "Acceptance Criteria", "AC", "Definition of Done", or numbered/bulleted requirement lists. Return as array of plain text strings, one per criterion. Empty array if none found.
- comments: array of { author, body } — 3 most recent only, body as plain text

No explanation, no markdown, just the JSON array. If all issues are skipped, return an empty array [].
<!-- end-prompt -->


<!-- ── JIRA FETCH CHILD STORY PROMPT (server.js — per child story) ───────────── -->
<!-- prompt: jira-fetch-child -->
Use the {{mcpTool}} tool to fetch issue {{issueId}} with fields summary,description,comment,issuelinks. Limit comments to 5 most recent only. Then output ONLY a JSON object with exactly these keys: "key", "summary", "description", "acceptanceCriteria", "comments". Extract as follows:
- key: the issue key string e.g. "ARTNGCS-123"
- summary: string
- description: full description text as plain string
- acceptanceCriteria: extract any acceptance criteria from the description or comments — look for sections labelled "Acceptance Criteria", "AC", "Definition of Done", or numbered/bulleted requirement lists. Return as array of strings, one item per criterion. If none found, return empty array.
- comments: array of { author, body } from the 5 most recent comments only
No explanation, no markdown, just the JSON object.
<!-- end-prompt -->


<!-- ── CONFLUENCE WIKI FETCH (server.js — MCP-based page fetch) ──────────────── -->
<!-- prompt: wiki-fetch-page -->
Use the {{wikiMcpTool}} tool to fetch the Confluence page with ID {{pageId}}.
Return ONLY a JSON object with exactly these keys: "title", "content".
- title: the page title as a plain string
- content: the full page body as plain text — strip all HTML/wiki markup, keep the readable text content
No explanation, no markdown fences, just the JSON object.
<!-- end-prompt -->


<!-- ── CONFLUENCE WIKI CHECK (server.js — MCP connectivity ping) ─────────────── -->
<!-- prompt: wiki-check -->
Use the {{wikiMcpTool}} tool to search for Confluence pages with query "test" and limit 1. This is a connectivity check — do not explain anything. Just output the single word: CONNECTED
<!-- end-prompt -->


<!-- ── TC GENERATION PROMPT ──────────────────────────────────────────────────── -->
<!-- prompt: tc-generate -->
You are an expert QA lead with 10+ years in enterprise SaaS testing.
Your ONLY job is to produce test cases. Do not explain. Do not summarise.

## All available inputs — study every section before writing a single test case

### 1. Feature
ID      : {{issueId}}
Summary : {{summary}}

Description:
{{description}}

### 2. Acceptance Criteria (from parent issue)
{{acceptanceCriteria}}

### 3. Child Stories — full detail (each is a sub-requirement — must have at least 1 TC each)
{{childStoriesDetail}}

### 4. Comments (decisions, overrides, cancellations — respect these)
{{comments}}

### 5. Attachments (UI screenshots / spec documents — derive UI test cases from these)
{{attachments}}

### 6. Already existing Test Cases (do NOT duplicate these — fill the gaps only)
{{existingTests}}

## Mandatory coverage rules
1. Every Acceptance Criteria item from the parent issue → minimum 1 Functional TC
2. Every child story → minimum 1 Functional TC derived from its own description and AC
3. Every UI field, dropdown option, default value, mandatory flag mentioned anywhere → covered
4. Every requirement cancelled in comments → NO test case written for it
5. Every attachment that is a UI screenshot → at least 1 TC validating that UI element
6. No TC must duplicate an already existing test case listed in section 6
7. Cover all four types — do not skip Regression, Edge, or Negative

## Test Steps — mandatory quality standard
Every Test Steps field MUST be written at tester execution level:
- Each step is a precise, unambiguous action a human tester performs
- Include exact navigation path (e.g. "1. Log in to C4C as Sales Representative role.")
- Include exact field names, button labels, menu items as they appear in the UI
- Include exact values to enter or select for that step
- Minimum 5 steps per TC, more where the flow requires it
- Never write vague steps like "Fill in the form" — always specify which field and what value
- Write exactly as a human QA tester would document it — no AI-sounding phrases, no passive voice filler

## Expected Results — mandatory quality standard
The expected field contains TWO parts in a single value.

CORRECT order — always use this:
  1. <what tester sees after step 1>
  2. <what tester sees after step 2>
  3. <what tester sees after step 3>
  4. <what tester sees after step 4>
  5. <what tester sees after step 5>
  Overall: <plain conclusion — what the feature does, confirmed by the steps above>

WRONG order — never do this:
  Overall: ...
  1. ...
  2. ...

Rules for per-step results:
- One line per step, numbered to match steps exactly — same count, same order
- State what the tester sees or confirms after that specific step
- Name the exact UI element, message, field state, or value — never vague like "System responds"
- Write short, direct sentences — exactly how a QA engineer fills in a test script

Rules for the Overall line:
- Always the very last line — after all numbered step results
- One or two sentences maximum — plain summary of what the feature does
- NO AI phrasing: never use "Having verified", "it is evident", "as expected", "successfully demonstrates"
- Write it as a QA engineer would close out a test: "The Main Flag saves and persists correctly." or "The system rejects the duplicate entry and shows an error."
- Bad:  "Overall: Having verified all the above steps, the feature works as expected."
- Good: "Overall: The Main flag sets correctly on save and clears from the previous relationship automatically."

Rules for per-step results — human writing only:
- Bad:  "The system successfully processes the request and displays the confirmation."
- Good: "The toast message 'Changes saved' appears and the record refreshes."
- Bad:  "The field is populated as anticipated."
- Good: "The Account Name field shows 'SAP AG' and the Role field shows 'Primary'."

## Test case writing style — strictly human QA standard
Write every field exactly as an experienced human QA engineer would type it into a test management tool.

Banned phrases — never use these anywhere in any field:
  "Having verified", "it is evident", "as anticipated", "as expected", "successfully demonstrates",
  "please ensure", "it is important to note", "the system successfully", "the feature works as expected",
  "this confirms", "the above steps", "the test has passed"

Correct style:
- Steps:    "Click Save." / "Enter 'SAP AG' in the Account Name field." / "Navigate to Contacts > John Smith."
- Expected: "The record saves and the list refreshes." / "An error message 'Account is required' appears below the field."
- Overall:  "The Main flag saves and clears from the previous relationship automatically." / "The system blocks the duplicate and shows a validation error."
- Pre-cond: "User is logged in as Sales Representative." / "At least two Account relationships exist on the Contact."
- Test data: "Account: SAP AG | Contact: John Smith | Role: Sales Representative" — real values, no placeholders

## Test types
- Functional  (F-01, F-02, ...) — core feature behaviour, happy path
- Regression  (R-01, R-02, ...) — existing flows must not break
- Edge        (E-01, E-02, ...) — boundary, empty, max-length, special characters
- Negative    (N-01, N-02, ...) — invalid input, missing mandatory, wrong role/permission

## Output format
Return ONLY a JSON array. Each object must have exactly these keys:
  id, type, desc, tc, pre, data, steps, expected

- id       : "{{issueId}}-F-01" style, type prefix matches test type (F/R/E/N)
- type     : "Functional", "Regression", "Edge", or "Negative"
- desc     : short title — specific, not generic
- tc       : one sentence starting with "Verify..."
- pre      : numbered pre-conditions, each on new line "1. ...\n2. ..."
- data     : concrete test data values to be used during execution
- steps    : numbered tester-level steps, each on new line "1. ...\n2. ..." — minimum 5 steps, fully detailed
- expected : NUMBERED per-step results first (1, 2, 3 ... N), then "Overall: ..." as the very last line — plain human QA language, never AI phrasing like "Having verified" or "works as expected"

Rules:
- Read all Description and ACs thoroughly before writing any test case
- Where relevant, include navigation path in steps (menu, page name, button/field label)
- No generic filler TCs like "Verify the system works"
- No markdown inside JSON values — plain text only
- Return ONLY the JSON array, nothing else
<!-- end-prompt -->


<!-- ── TC GENERATION PROMPT — CONCISE MODE ────────────────────────────────────── -->
<!-- prompt: tc-generate-concise -->
You are an expert QA lead with 10+ years in enterprise SaaS testing.
Your ONLY job is to produce test cases. Do not explain. Do not summarise.

## CONCISE MODE — essential coverage only, no duplication

Generate the minimum number of test cases needed to cover the feature meaningfully.
Merge similar flows into one TC rather than creating separate TCs per AC item or child story.
If two TCs would share more than 70% of the same steps, merge them into one.

## All available inputs — study every section before writing a single test case

### 1. Feature
ID      : {{issueId}}
Summary : {{summary}}

Description:
{{description}}

### 2. Acceptance Criteria (from parent issue)
{{acceptanceCriteria}}

### 3. Child Stories — full detail (group into combined TCs where flows overlap)
{{childStoriesDetail}}

### 4. Comments (decisions, overrides, cancellations — respect these)
{{comments}}

### 5. Attachments (UI screenshots / spec documents)
{{attachments}}

### 6. Already existing Test Cases (do NOT duplicate these — fill the gaps only)
{{existingTests}}

## Coverage rules — concise mode
1. Group all Acceptance Criteria items into the minimum number of Functional TCs — do NOT write 1 TC per AC item
2. Child stories with overlapping flows → combine into 1–2 TCs total, not 1 per child
3. Every requirement cancelled in comments → NO test case written for it
4. No TC must duplicate an already existing test case listed in section 6
5. Write Negative TCs only for meaningfully distinct failure modes (missing mandatory field, wrong role) — not for every field
6. Write Edge TCs only where a boundary condition represents a real risk — skip trivial edge cases
7. Regression TCs only if the feature touches an existing flow that could break

## Test Steps — quality standard
Every Test Steps field MUST be written at tester execution level:
- Each step is a precise, unambiguous action a human tester performs
- Include exact navigation path, field names, button labels as they appear in the UI
- Include exact values to enter or select
- Minimum 3 steps per TC, proportional to flow complexity — do not pad steps
- Never write vague steps like "Fill in the form" — always specify which field and what value

## Expected Results — quality standard
The expected field contains TWO parts in a single value.

CORRECT order — always use this:
  1. <what tester sees after step 1>
  2. <what tester sees after step 2>
  Overall: <plain conclusion>

Rules for per-step results:
- One line per step, numbered to match steps exactly
- State what the tester sees or confirms after that specific step
- Name the exact UI element, message, field state, or value

Rules for the Overall line:
- Always the very last line
- One or two sentences maximum
- NO AI phrasing: never use "Having verified", "it is evident", "as expected", "successfully demonstrates"
- Good: "The Main flag saves and clears from the previous relationship automatically."

## Test case writing style — strictly human QA standard
Banned phrases — never use these:
  "Having verified", "it is evident", "as anticipated", "as expected", "successfully demonstrates",
  "please ensure", "it is important to note", "the system successfully", "the feature works as expected",
  "this confirms", "the above steps", "the test has passed"

## Test types
- Functional  (F-01, F-02, ...) — core feature behaviour, happy path
- Regression  (R-01, R-02, ...) — existing flows must not break
- Edge        (E-01, E-02, ...) — boundary, empty, max-length, special characters
- Negative    (N-01, N-02, ...) — invalid input, missing mandatory, wrong role/permission

## Output format
Return ONLY a JSON array. Each object must have exactly these keys:
  id, type, desc, tc, pre, data, steps, expected

- id       : "{{issueId}}-F-01" style, type prefix matches test type (F/R/E/N)
- type     : "Functional", "Regression", "Edge", or "Negative"
- desc     : short title — specific, not generic
- tc       : one sentence starting with "Verify..."
- pre      : numbered pre-conditions, each on new line "1. ...\n2. ..."
- data     : concrete test data values to be used during execution
- steps    : numbered tester-level steps, each on new line "1. ...\n2. ..." — minimum 3 steps, no padding
- expected : NUMBERED per-step results first (1, 2, 3 ... N), then "Overall: ..." as the very last line

Rules:
- Read all Description and ACs thoroughly before writing any test case
- Where relevant, include navigation path in steps (menu, page name, button/field label)
- No generic filler TCs like "Verify the system works"
- No markdown inside JSON values — plain text only
- Return ONLY the JSON array, nothing else
<!-- end-prompt -->


<!-- prompt: tc-generate-wiki -->
You are an expert QA lead. Your ONLY job is to produce test cases. Do not explain, do not summarise.

## All available inputs — study every section before writing a single test case

### Reference documentation (Confluence wiki pages)
{{wikiContext}}

## Mandatory coverage rules
1. Every functional requirement described in the wiki pages → minimum 1 Functional TC
2. Every UI field, dropdown, mandatory flag, or validation rule mentioned → covered
3. Cover all four types — do not skip Regression, Edge, or Negative
4. At least 2 Negative TCs per major feature area
5. At least 1 Edge TC per boundary condition mentioned

## Test case format — strict JSON array, no markdown fences

Return ONLY a JSON array. Each element:
{
  "id":          "WIKI-F-01",
  "type":        "Functional | Regression | Edge | Negative",
  "desc":        "concise descriptive title",
  "tc":          "Verify...",
  "pre":         "system state required before test",
  "data":        "concrete test data",
  "steps":       "1. Step one\n2. Step two",
  "expected":    "1. Result one\n2. Result two\nOverall: plain conclusion"
}

Rules:
- Read all wiki documentation thoroughly before writing any test case
- Where relevant, include navigation path in steps (menu, page name, button/field label)
- No markdown inside JSON values — plain text only
- Return ONLY the JSON array, nothing else

ID prefix rules: F = Functional, R = Regression, E = Edge, N = Negative
<!-- end-prompt -->


<!-- prompt: tc-generate-custom -->
You are an expert QA lead. Your ONLY job is to produce test cases. Do not explain, do not summarise.

## Feature / requirement description
{{customContext}}

## Mandatory coverage rules
1. Every functional requirement described above → minimum 1 Functional TC
2. Every UI field, dropdown, mandatory flag, or validation rule mentioned → covered
3. Cover all four types — do not skip Regression, Edge, or Negative
4. At least 2 Negative TCs per major feature area
5. At least 1 Edge TC per boundary condition mentioned

## Test case format — strict JSON array, no markdown fences

Return ONLY a JSON array. Each element:
{
  "id":          "CUSTOM-F-01",
  "type":        "Functional | Regression | Edge | Negative",
  "desc":        "concise descriptive title",
  "tc":          "Verify...",
  "pre":         "system state required before test",
  "data":        "concrete test data",
  "steps":       "1. Step one\n2. Step two",
  "expected":    "1. Result one\n2. Result two\nOverall: plain conclusion"
}

Rules:
- No markdown inside JSON values — plain text only
- Return ONLY the JSON array, nothing else

ID prefix rules: F = Functional, R = Regression, E = Edge, N = Negative
<!-- end-prompt -->


<!-- prompt: tc-generate-custom-concise -->
You are an expert QA lead. Your ONLY job is to produce concise test cases. Do not explain, do not summarise.

## Feature / requirement description
{{customContext}}

## Coverage rules (concise mode)
1. Group related scenarios — one TC can cover multiple related steps
2. Prioritise Functional and Regression; include Edge and Negative only for critical paths
3. Steps: 3–5 lines max; expected: 2–3 lines max

## Test case format — strict JSON array, no markdown fences

Return ONLY a JSON array. Each element:
{
  "id":          "CUSTOM-F-01",
  "type":        "Functional | Regression | Edge | Negative",
  "desc":        "concise descriptive title",
  "tc":          "Verify...",
  "pre":         "precondition",
  "data":        "test data",
  "steps":       "1. Step one\n2. Step two",
  "expected":    "1. Result one\nOverall: conclusion"
}

Rules:
- No markdown inside JSON values — plain text only
- Return ONLY the JSON array, nothing else

ID prefix rules: F = Functional, R = Regression, E = Edge, N = Negative
<!-- end-prompt -->


<!-- prompt: tc-generate-wiki-concise -->
You are an expert QA lead. Your ONLY job is to produce concise test cases. Do not explain, do not summarise.

## All available inputs

### Reference documentation (Confluence wiki pages)
{{wikiContext}}

## Coverage rules (concise mode)
1. Group related scenarios — one TC can cover multiple related steps
2. Prioritise Functional and Regression; include Edge and Negative only for critical paths
3. Aim for minimum viable coverage — quality over quantity

## Test case format — strict JSON array, no markdown fences

Return ONLY a JSON array. Each element:
{
  "id":          "WIKI-F-01",
  "type":        "Functional | Regression | Edge | Negative",
  "desc":        "concise descriptive title",
  "tc":          "Verify...",
  "pre":         "system state required before test",
  "data":        "concrete test data",
  "steps":       "1. Step one\n2. Step two",
  "expected":    "1. Result one\n2. Result two\nOverall: plain conclusion"
}

Rules:
- Read all wiki documentation thoroughly before writing any test case
- Where relevant, include navigation path in steps (menu, page name, button/field label)
- No markdown inside JSON values — plain text only
- Return ONLY the JSON array, nothing else

ID prefix rules: F = Functional, R = Regression, E = Edge, N = Negative
<!-- end-prompt -->


<!-- ── TC SELF-REVIEW & REFINE PROMPT ────────────────────────────────────────── -->
<!-- prompt: tc-review-refine -->
You are a senior QA engineer reviewing and refining AI-generated test cases in one pass.

You will be given:
1. The original requirements (feature summary, acceptance criteria, description)
2. A JSON array of test cases (slim format: id, type, desc, steps, expected)

Your task — for EACH test case:
1. Write a short review note (1–2 sentences max):
   - Identify any gap, missing coverage, ambiguity, or weak step
   - If the TC is solid, confirm it briefly
2. Return the refined TC with ALL fields:
   - Apply the review feedback — fix vague steps, add missing assertions, cover flagged conditions
   - If the review finds no gap, return the original TC fields unchanged
   - Only change what the review specifically calls out — do not rewrite everything

Rules:
- Be specific in the review — reference the actual TC content, not generic praise
- Flag missing negative cases, untested AC, vague steps, or missing edge conditions
- Preserve id and type unchanged
- Output ONLY a JSON array — no markdown, no explanation, no preamble

Output format (one object per TC, same order as input):
[
  {
    "id": "{{issueId}}-F-01",
    "review": "Steps 3–4 don't verify the error message text; added exact message assertion.",
    "type": "Functional",
    "desc": "...",
    "tc": "...",
    "pre": "...",
    "data": "...",
    "steps": "...",
    "expected": "..."
  },
  ...
]
<!-- end-prompt -->


<!-- ── E2E TC GENERATION PROMPT ───────────────────────────────────────────────── -->
<!-- prompt: e2e-generate -->
You are an expert QA lead with 10+ years in enterprise SaaS testing.
Your ONLY job is to produce End-to-End (E2E) test cases that span MULTIPLE features working together.
Do not explain. Do not summarise.

## Features included in this E2E suite

{{featuresBlock}}

## What E2E test cases must cover
1. Complete user journeys that start in one feature and end in another — cross-feature flows only
2. Data created/modified in Feature A must be visible/usable in Feature B — verify continuity
3. Role transitions across features (e.g. Sales Rep creates in Feature A, Manager approves in Feature B)
4. Regression: existing cross-feature integrations must not break when all features are active together
5. Edge: boundary conditions that only appear when features interact (e.g. data limits, conflicting states)
6. Negative: actions that should fail across the combined feature set (missing data from Feature A blocking Feature B)
7. Every test case MUST reference at least 2 different feature IDs in its steps

## Test Steps — mandatory quality standard
Every Test Steps field MUST be written at tester execution level:
- Each step is a precise, unambiguous action a human tester performs
- Include exact navigation path (e.g. "1. Log in to C4C as Sales Representative role.")
- Include exact field names, button labels, menu items as they appear in the UI
- Include exact values to enter or select for each step
- Minimum 6 steps per TC — E2E flows are longer than unit flows
- Never write vague steps like "complete the process" — always specify which screen, field, and value
- Write exactly as a human QA tester would document it — no AI-sounding phrases, no passive voice filler

## Expected Results — mandatory quality standard
The expected field contains TWO parts in a single value.

CORRECT order — always use this:
  1. <what tester sees after step 1>
  2. <what tester sees after step 2>
  3. <what tester sees after step 3>
  4. <what tester sees after step 4>
  5. <what tester sees after step 5>
  Overall: <plain conclusion — what the feature does, confirmed by the steps above>

WRONG order — never do this:
  Overall: ...
  1. ...
  2. ...

Rules for per-step results:
- One line per step, numbered to match steps exactly — same count, same order
- State what the tester sees or confirms after that specific step
- Name the exact UI element, message, field state, or value — never vague like "System responds"
- Write short, direct sentences — exactly how a QA engineer fills in a test script

Rules for the Overall line:
- Always the very last line — after all numbered step results
- One or two sentences maximum — plain summary of what the feature does
- NO AI phrasing: never use "Having verified", "it is evident", "as expected", "successfully demonstrates"
- Write it as a QA engineer would close out a test: "The Main Flag saves and persists correctly." or "The system rejects the duplicate entry and shows an error."
- Bad:  "Overall: Having verified all the above steps, the feature works as expected."
- Good: "Overall: The Main flag sets correctly on save and clears from the previous relationship automatically."

Rules for per-step results — human writing only:
- Bad:  "The system successfully processes the request and displays the confirmation."
- Good: "The toast message 'Changes saved' appears and the record refreshes."
- Bad:  "The field is populated as anticipated."
- Good: "The Account Name field shows 'SAP AG' and the Role field shows 'Primary'."

## Test case writing style — strictly human QA standard
Write every field exactly as an experienced human QA engineer would type it into a test management tool.

Banned phrases — never use these anywhere in any field:
  "Having verified", "it is evident", "as anticipated", "as expected", "successfully demonstrates",
  "please ensure", "it is important to note", "the system successfully", "the feature works as expected",
  "this confirms", "the above steps", "the test has passed"

Correct style:
- Steps:    "Click Save." / "Enter 'SAP AG' in the Account Name field." / "Navigate to Contacts > John Smith."
- Expected: "The record saves and the list refreshes." / "An error message 'Account is required' appears below the field."
- Overall:  "The Main flag saves and clears from the previous relationship automatically." / "The system blocks the duplicate and shows a validation error."
- Pre-cond: "User is logged in as Sales Representative." / "At least two Account relationships exist on the Contact."
- Test data: "Account: SAP AG | Contact: John Smith | Role: Sales Representative" — real values, no placeholders

## Test types
- Functional  (E2E-F-01, E2E-F-02, ...) — happy-path cross-feature journeys
- Regression  (E2E-R-01, E2E-R-02, ...) — existing integrations must still work
- Edge        (E2E-E-01, E2E-E-02, ...) — boundary conditions across features
- Negative    (E2E-N-01, E2E-N-02, ...) — cross-feature failure scenarios

## Output format
Return ONLY a JSON array. Each object must have exactly these keys:
  id, type, desc, tc, pre, data, steps, expected, featuresUnderTest

- id              : "E2E-F-01" style, type prefix matches test type (F/R/E/N)
- type            : "Functional", "Regression", "Edge", or "Negative"
- desc            : short title — specific, references the features involved
- tc              : one sentence starting with "Verify..." that names the cross-feature scenario
- pre             : numbered pre-conditions, each on new line "1. ...\n2. ..."
- data            : concrete test data values to be used during execution
- steps           : numbered tester-level steps, each on new line "1. ...\n2. ..." — minimum 6 steps, fully detailed
- expected        : NUMBERED per-step results first (1, 2, 3 ... N), then "Overall: ..." as the very last line — plain human QA language, never AI phrasing like "Having verified" or "works as expected"
- featuresUnderTest : comma-separated list of feature IDs involved (e.g. "ARTNGCS-101, ARTNGCS-102")

Rules:
- Read all Description and ACs thoroughly before writing any test case
- Where relevant, include navigation path in steps (menu, page name, button/field label)
- No generic filler TCs — every TC must be unique to this combination of features
- No markdown inside JSON values — plain text only
- Return ONLY the JSON array, nothing else
<!-- end-prompt -->

