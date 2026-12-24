#!/bin/sh
# Type-checks the plugin (hooks, types and tests) and the live check's probe
# against the engine's type declarations, claude-code.d.ts.
#
# CI cannot run this: the declarations exist only on a machine where Claude
# Code has loaded its plugin-authoring skill in a logged-in session. Run it
# before each push; .githooks/pre-push does.
#
# The declarations are found, newest Claude Code version first, in
#   /private/tmp/claude-<uid>/bundled-skills/<version>/*/plugin-authoring/types/
# or at the path in CLAUDE_CODE_TYPES (the file itself, or its folder).
#
# Exit status: tsc's, or 2 when the check cannot run (no declarations, no tsc).
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
plugin="$root/agent-keepalive"

find_types() {
  if [ -n "${CLAUDE_CODE_TYPES:-}" ]; then
    if [ -d "$CLAUDE_CODE_TYPES" ]; then
      candidate="$CLAUDE_CODE_TYPES/claude-code.d.ts"
    else
      candidate="$CLAUDE_CODE_TYPES"
    fi
    if [ -f "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
    echo "typecheck: CLAUDE_CODE_TYPES is set but names no file: $CLAUDE_CODE_TYPES" >&2
    return 1
  fi
  skills="/private/tmp/claude-$(id -u)/bundled-skills"
  if [ ! -d "$skills" ]; then
    return 1
  fi
  versions=$(
    for dir in "$skills"/*/; do
      dir=${dir%/}
      printf '%s\n' "${dir##*/}"
    done | sort -t . -k 1,1nr -k 2,2nr -k 3,3nr
  )
  for version in $versions; do
    # a version can have several folders: take the most recently written file.
    newest=''
    for candidate in "$skills/$version"/*/plugin-authoring/types/claude-code.d.ts; do
      if [ -f "$candidate" ] && { [ -z "$newest" ] || [ "$candidate" -nt "$newest" ]; }; then
        newest=$candidate
      fi
    done
    if [ -n "$newest" ]; then
      printf '%s\n' "$newest"
      return 0
    fi
  done
  return 1
}

if ! types=$(find_types); then
  cat >&2 <<MSG
typecheck: cannot find claude-code.d.ts, the engine's type declarations.
They exist only where Claude Code has loaded its plugin-authoring skill in a
logged-in session, under /private/tmp/claude-<uid>/bundled-skills/. Start such a
session once, or set CLAUDE_CODE_TYPES to the path of claude-code.d.ts.
MSG
  exit 2
fi

tsc="$root/node_modules/.bin/tsc"
if [ ! -x "$tsc" ]; then
  echo "typecheck: $tsc is missing. Run: npm ci" >&2
  exit 2
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# the paths go in as JSON strings: refuse the two characters that need escaping.
for path in "$types" "$plugin"; do
  case $path in
    *\"* | *\\*)
      echo "typecheck: a path holds a quote or a backslash: $path" >&2
      exit 2
      ;;
  esac
done

cat >"$work/tsconfig.json" <<JSON
{
  "compilerOptions": {
    "target": "es2023",
    "lib": ["es2023"],
    "types": [],
    "module": "esnext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noEmit": true,
    "jsx": "react",
    "jsxFactory": "h",
    "jsxFragmentFactory": "Fragment"
  },
  "include": [
    "$types",
    "$plugin/hooks/**/*",
    "$plugin/types/**/*",
    "$plugin/tests/**/*",
    "$root/bin/live-check/probe/hooks/**/*"
  ]
}
JSON

status=0
"$tsc" -p "$work/tsconfig.json" || status=$?
exit "$status"
