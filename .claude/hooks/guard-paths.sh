#!/bin/bash
# Blocks agent edits to founder-owned files. Exit 2 = blocked, with the reason sent back to Claude.
# The founder edits these by hand or in a session started with INSPA_FOUNDER=1.
[ "$INSPA_FOUNDER" = "1" ] && exit 0
INPUT=$(cat)
FILE_PATH=$(printf '%s' "$INPUT" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("tool_input",{}).get("file_path",""))' 2>/dev/null)
FILE_PATH="${FILE_PATH//\\//}"
[ -z "$FILE_PATH" ] && exit 0
# Judge the path relative to the checkout that holds it (#567): engineer worktrees live under
# <repo>/.claude/worktrees/, so the absolute path always contains /.claude/ even for ordinary lane files.
# Walk up to the nearest directory that exists (a new file's folder may not exist yet), ask git for its root,
# and fall back to the project directory when git can't tell.
DIR=$(dirname "$FILE_PATH")
while [ ! -d "$DIR" ] && [ "$DIR" != "/" ] && [ "$DIR" != "." ]; do DIR=$(dirname "$DIR"); done
ROOT=$(git -C "$DIR" rev-parse --show-toplevel 2>/dev/null)
[ -z "$ROOT" ] && ROOT="${CLAUDE_PROJECT_DIR:-}"
REL="$FILE_PATH"
[ -n "$ROOT" ] && REL="${FILE_PATH#"$ROOT"/}"
case "/$REL" in
  */LICENSE|/CLAUDE.md|/docs/architecture.md|/docs/ownership.md|/.claude/*)
    echo "Blocked: $FILE_PATH is founder-owned. Comment on the platform ticket with the change you need." >&2
    exit 2 ;;
esac
exit 0
