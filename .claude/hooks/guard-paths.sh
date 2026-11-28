#!/bin/bash
# Blocks agent edits to founder-owned files. Exit 2 = blocked, with the reason sent back to Claude.
# The founder edits these by hand or in a session started with INSPA_FOUNDER=1.
[ "$INSPA_FOUNDER" = "1" ] && exit 0
INPUT=$(cat)
FILE_PATH=$(printf '%s' "$INPUT" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("tool_input",{}).get("file_path",""))' 2>/dev/null)
FILE_PATH="${FILE_PATH//\\//}"
case "$FILE_PATH" in
  */LICENSE|*/CLAUDE.md|*/docs/architecture.md|*/docs/ownership.md|*/.claude/*)
    echo "Blocked: $FILE_PATH is founder-owned. Comment on the platform ticket with the change you need." >&2
    exit 2 ;;
esac
exit 0
