#!/bin/sh
# Regression tests for declaration checking and committed push tips.
# Uses real TypeScript and engine declarations; the secret scanner is stubbed.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Find declarations with the same discovery rules as the checker, without
# embedding a machine-specific path in this test.
if ! "$root/bin/typecheck.sh" >"$work/baseline" 2>&1; then
  if grep -q 'cannot find claude-code.d.ts' "$work/baseline"; then
    echo 'SKIP: declaration and push-tip cases did not run: engine declarations unavailable.'
    exit 0
  fi
  cat "$work/baseline" >&2
  exit 1
fi
GIT_CONFIG_GLOBAL=/dev/null
GIT_CONFIG_NOSYSTEM=1
GIT_AUTHOR_NAME='test'
GIT_AUTHOR_EMAIL=test@example.invalid
GIT_COMMITTER_NAME='test'
GIT_COMMITTER_EMAIL=test@example.invalid
export GIT_CONFIG_GLOBAL GIT_CONFIG_NOSYSTEM GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL
mkdir -p "$work/tools" "$work/repo/bin"
printf '#!/bin/sh\nexit 0\n' >"$work/tools/trufflehog"
chmod +x "$work/tools/trufflehog"
PATH="$work/tools:$PATH"
export PATH
cp "$root/bin/typecheck.sh" "$root/bin/check-private.sh" "$root/bin/check-private.py" "$work/repo/bin/"
cp -R "$root/agent-keepalive" "$work/repo/"
ln -s "$root/node_modules" "$work/repo/node_modules"
git init -q -b main "$work/repo"
cd "$work/repo"
git config commit.gpgsign false
git config core.hooksPath "$root/.githooks"
git add bin agent-keepalive
git commit -q --no-verify -m base
base=$(git rev-parse HEAD)
git init -q --bare "$work/remote.git"
git remote add origin "$work/remote.git"
git push -q --no-verify origin main
passed=0
failed=0
expect() {
  want=$1
  label=$2
  shift 2
  status=0
  "$@" >"$work/result" 2>&1 || status=$?
  ok=0
  if [ "$want" = pass ] && [ "$status" -eq 0 ]; then ok=1; fi
  if [ "$want" = fail ] && [ "$status" -ne 0 ] && grep -q 'error TS' "$work/result"; then ok=1; fi
  if [ "$ok" -eq 1 ]; then
    echo "ok   $label"
    passed=$((passed + 1))
  else
    echo "FAIL $label (exit $status, expected $want)"
    cat "$work/result"
    failed=$((failed + 1))
  fi
}
printf '\nexport type Broken = NoSuchType;\n' >>agent-keepalive/types/index.d.ts
expect fail 'error in plugin declaration' bin/typecheck.sh
git checkout -q -- agent-keepalive/types/index.d.ts
git checkout -q -b broken
printf '\nexport const broken: number = "wrong";\n' >>agent-keepalive/hooks/core/index.ts
git add agent-keepalive/hooks/core/index.ts
git commit -q --no-verify -m broken
expect fail 'erroneous committed tip' git push origin broken
git show "$base:agent-keepalive/hooks/core/index.ts" >agent-keepalive/hooks/core/index.ts
expect fail 'erroneous tip with unstaged fix' git push origin broken:refs/heads/unstaged
git checkout -q -- agent-keepalive/hooks/core/index.ts
git checkout -q main
expect fail 'erroneous tip from another checkout' git push origin broken:refs/heads/other
printf '\nexport const broken: number = "wrong";\n' >>agent-keepalive/hooks/core/index.ts
expect pass 'clean tip with unstaged error' git push origin main:refs/heads/clean
git checkout -q -- agent-keepalive/hooks/core/index.ts
expect fail 'multiple tips including error' git push origin main:refs/heads/clean-multi broken:refs/heads/broken-multi
git tag -a -m broken broken-tag broken
expect fail 'annotated tag with error' git push origin broken-tag
git push -q --no-verify origin main:refs/heads/delete-me
printf '\nexport const broken: number = "wrong";\n' >>agent-keepalive/hooks/core/index.ts
expect pass 'deletion with unstaged error' git push origin --delete delete-me
git checkout -q -- agent-keepalive/hooks/core/index.ts
for group in hooks types tests; do
  git checkout -q -B "export-ignored-$group" "$base"
  case $group in
    types) hidden="agent-keepalive/$group/archive-hidden.d.ts" ;;
    *) hidden="agent-keepalive/$group/archive-hidden.ts" ;;
  esac
  printf 'export type Broken = NoSuchType;\n' >"$hidden"
  printf '%s export-ignore\n' "$hidden" >.gitattributes
  git add .gitattributes "$hidden"
  git commit -q --no-verify -m 'export-ignored type error'
  expect fail "export-ignored error in $group" git push origin "HEAD:refs/heads/export-ignored-$group"
done
echo "test-typecheck: $passed passed, $failed failed"
[ "$failed" -eq 0 ]
