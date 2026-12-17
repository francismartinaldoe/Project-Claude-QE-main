---
name: ngcs_qe-run-tests
description: Run the NexQA HIVE unit test suite and summarise results — pass/fail counts, failing test names, and suggested fixes.
allowed-tools: Bash(npm test) Bash(node *)
---

## Run NexQA HIVE unit tests

Use the Bash tool to run the tests from the project root:

```bash
npm test
```

## Instructions

Summarise the test results:
1. How many passed / failed / total
2. List any failing test names and their error messages
3. If all pass, confirm with a one-liner
4. If any fail, suggest the most likely fix
