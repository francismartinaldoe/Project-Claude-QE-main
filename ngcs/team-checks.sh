#!/usr/bin/env bash
# ngcs/team-checks.sh
#
# Called by central /ngcs_tech-update for each cloned team repo.
# Exit 0 = all checks passed.
# Output lines are collected and grouped under the team name in the update report.

TEAM_NAME="CentralQE"
SKILL_PREFIX="ngcs_qe-"

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
COMMANDS_DIR="$REPO_ROOT/.claude/commands"
ERRORS=0

echo "── $TEAM_NAME team checks ──────────────────────────"

# ── Check 1: Skill validator on all team skills ───────────────────────────────
if [ -d "$COMMANDS_DIR" ]; then
    SKILL_COUNT=0
    for skill in "$COMMANDS_DIR"/${SKILL_PREFIX}*.md; do
        [ -f "$skill" ] || continue
        SKILL_COUNT=$((SKILL_COUNT + 1))
        # Basic structural checks: file must have a PURPOSE comment and be non-empty
        if ! grep -q "PURPOSE" "$skill" 2>/dev/null; then
            echo "  WARN: $skill — missing PURPOSE comment"
        fi
    done
    if [ "$SKILL_COUNT" -eq 0 ]; then
        echo "  INFO: No team skills found matching ${SKILL_PREFIX}*.md"
    else
        echo "  OK: $SKILL_COUNT skill(s) found with prefix '$SKILL_PREFIX'"
    fi
else
    echo "  WARN: .claude/commands/ directory not found"
    ERRORS=$((ERRORS + 1))
fi

# ── Check 2: CLAUDE.md present and has Team Identity section ─────────────────
if [ -f "$REPO_ROOT/CLAUDE.md" ]; then
    if grep -q "Team Identity" "$REPO_ROOT/CLAUDE.md"; then
        echo "  OK: CLAUDE.md present with Team Identity section"
    else
        echo "  WARN: CLAUDE.md present but Team Identity section not found — fill in the template"
    fi
else
    echo "  FAIL: CLAUDE.md missing"
    ERRORS=$((ERRORS + 1))
fi

# ── Check 3: README.md present ────────────────────────────────────────────────
if [ -f "$REPO_ROOT/README.md" ]; then
    echo "  OK: README.md present"
else
    echo "  WARN: README.md missing"
fi

# ── Check 4: NexQA HIVE knowledge file present ───────────────────────────────
if [ -f "$REPO_ROOT/ngcs/knowledge/nexqa-hive.md" ]; then
    echo "  OK: NexQA HIVE knowledge file present"
else
    echo "  WARN: ngcs/knowledge/nexqa-hive.md missing"
fi

# ── Check 5: NexQA HIVE required skills present ──────────────────────────────
for skill in ngcs_qe-install-tcgenerate ngcs_qe-launch-tcgenerate-nexqa ngcs_qe-run-tests ngcs_qe-check-config ngcs_qe-request; do
    if [ -f "$COMMANDS_DIR/${skill}.md" ]; then
        echo "  OK: ${skill}.md present"
    else
        echo "  WARN: ${skill}.md missing from .claude/commands/"
        ERRORS=$((ERRORS + 1))
    fi
done

# ── Result ────────────────────────────────────────────────────────────────────
if [ "$ERRORS" -gt 0 ]; then
    echo "  RESULT: $ERRORS error(s) found — fix before next prompt"
    exit 1
fi

echo "  RESULT: All checks passed"
exit 0
