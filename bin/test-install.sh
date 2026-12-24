#!/bin/sh
# Tests the install and update route of a released version.
#
#   bin/test-install.sh <version tag> [--fault changed|missing|version|stuck]
#
# 1. installs from the marketplace on GitHub, which serves `stable`, and
#    compares every installed file with the tag. then turns the plugin off and
#    on, for the user and for one project, and removes it.
# 2. loads the version before the tag from a clone, with --plugin-dir.
# 3. updates from that version to the tag, with a local copy of the repository
#    as the marketplace.
#
# It needs git, python3, claude and the network. It needs no login and makes no
# model call. It writes only in a temporary folder of its own, which it removes.
# --fault plants one fault in the local copy of step 3: the script must then
# fail.
#
# Exit status: 0 when all is as expected, 1 at the first difference, 2 when it
# cannot start.
set -eu

name=agent-keepalive
market=claude-agent-keepalive
plugin=$name@$market
repo=modemlaugh/claude-agent-keepalive
url=https://github.com/$repo.git

usage() {
  echo "usage: bin/test-install.sh <version tag> [--fault changed|missing|version|stuck]" >&2
  exit 2
}
step() { echo "test-install: $*"; }
fail() {
  echo "test-install: FAIL: $*" >&2
  exit 1
}

fault=''
case $# in
  1) ;;
  3)
    [ "$2" = --fault ] || usage
    case $3 in
      changed | missing | version | stuck) fault=$3 ;;
      *) usage ;;
    esac
    ;;
  *) usage ;;
esac
tag=$1
printf '%s\n' "$tag" | grep -Eqx 'v[0-9]+\.[0-9]+\.[0-9]+' || usage
for tool in git python3 claude; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "test-install: $tool is not on PATH" >&2
    exit 2
  }
done

work=$(mktemp -d "${TMPDIR:-/tmp}/test-install.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
# claude names folders by their real path.
work=$(CDPATH='' cd -- "$work" && pwd -P)
mkdir "$work/home" "$work/tmp" "$work/project" "$work/elsewhere"
# the claude configuration in use: empty at first.
config=$work/config-github
mkdir "$config"

# runs a command that sees nothing of the caller's environment but PATH: no
# login, no settings, and its own files under $work.
isolated() {
  env -i PATH="$PATH" HOME="$work/home" TMPDIR="$work/tmp" CLAUDE_CODE_TMPDIR="$work/tmp" \
    CLAUDE_CONFIG_DIR="$config" DISABLE_AUTOUPDATER=1 \
    GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 "$@"
}
# the same, for a command that must succeed: its output shows only when not.
must() {
  out=$(isolated "$@" 2>&1) || {
    printf '%s\n' "$out" >&2
    fail "this command failed: $*"
  }
}
# the same, from the project's folder.
in_project() { (cd "$work/project" && must "$@"); }

# the plugin's installed entries as this folder sees them, one on each line:
# scope, version and folder, with tabs between them.
entries() {
  isolated claude plugin list --json >"$work/list.json"
  python3 -I -c 'import json, sys
for p in json.load(open(sys.argv[1])):
    if p["id"] == sys.argv[2]:
        print(p["scope"], p["version"], p["installPath"], sep="\t")' "$work/list.json" "$plugin"
}

# compares the plugin installed for the user with the tag $1 of the repository
# on GitHub. sets `folder` to where it is.
check_installed() {
  want=${1#v}
  found=$(entries)
  tab=$(printf '\t')
  line=$(printf '%s\n' "$found" | grep "^user$tab") || fail "$plugin is not installed for the user"
  version=$(printf '%s\n' "$line" | cut -f 2)
  folder=$(printf '%s\n' "$line" | cut -f 3)
  [ "$version" = "$want" ] || fail "the installed version is $version, not $want"
  rm -rf "$work/installed"
  cp -R "$folder" "$work/installed"
  # claude code's own mark, no file of the plugin.
  rm -rf "$work/installed/.in_use"
  differences=$(cd "$work" && diff -rq "tags/$1/$name" installed) || {
    printf '%s\n' "$differences" >&2
    fail "the installed files differ from tag $1 (tags/$1 is the tag, installed is the plugin)"
  }
}

# starts a headless session in folder $2, with any further flags, and fails
# unless it loads exactly $1: "<source> <version> <folder>", or "" for no
# agent-keepalive at all. with no login the session ends at once, but its start
# event names each plugin that it loaded, and each that it could not load.
check_loaded() {
  want=$1
  dir=$2
  shift 2
  (cd "$dir" && isolated claude -p hello --output-format stream-json --verbose "$@" </dev/null) \
    >"$work/session.jsonl" 2>"$work/session.err" || true
  got=$(python3 -I -c 'import json, sys
starts = [e for e in map(json.loads, open(sys.argv[1])) if e.get("subtype") == "init"]
if not starts:
    sys.exit("no start event")
for p in starts[0].get("plugins", []):
    if p["name"] == sys.argv[2]:
        print(p["source"], p.get("version"), p["path"])
for e in starts[0].get("plugin_errors", []):
    if e.get("plugin", "").split("@")[0] == sys.argv[2]:
        print("error:", e.get("message"))' "$work/session.jsonl" "$name") || {
    cat "$work/session.jsonl" "$work/session.err" >&2
    fail "the headless session gave no start event"
  }
  [ "$got" = "$want" ] || fail "a session in $dir loaded '$got', not '$want'"
}

step "$(isolated claude --version), $tag"
must git clone --quiet --bare "$url" "$work/origin"
new_commit=$(isolated git -C "$work/origin" rev-parse --verify --quiet "refs/tags/$tag^{commit}") ||
  fail "there is no tag $tag on GitHub"
stable=$(isolated git -C "$work/origin" rev-parse --verify --quiet "refs/heads/stable^{commit}") ||
  fail "there is no branch stable on GitHub"
[ "$stable" = "$new_commit" ] || fail "stable is at $stable, not at tag $tag ($new_commit)"
# the next lower version tag.
previous=$(isolated git -C "$work/origin" tag -l |
  grep -Ex 'v[0-9]+\.[0-9]+\.[0-9]+' |
  sort -t . -k 1.2,1n -k 2,2n -k 3,3n |
  awk -v tag="$tag" '$0 == tag { print last } { last = $0 }')
[ -n "$previous" ] || fail "there is no version tag before $tag"
for t in "$previous" "$tag"; do
  mkdir -p "$work/tags/$t"
  must git -C "$work/origin" archive --output="$work/tags/$t.tar" "$t" "$name"
  tar -xf "$work/tags/$t.tar" -C "$work/tags/$t"
done

step "install from GitHub, compare with $tag"
must claude plugin marketplace add "$repo"
must claude plugin install "$plugin"
check_installed "$tag"
installed="$plugin ${tag#v} $folder"

step "off and on, for the user"
check_loaded "$installed" "$work/elsewhere"
must claude plugin disable "$plugin" --scope user
check_loaded '' "$work/elsewhere"
must claude plugin enable "$plugin" --scope user
check_loaded "$installed" "$work/elsewhere"

step "off and on, for one project"
must git init --quiet "$work/project"
in_project claude plugin disable "$plugin" --scope project
check_loaded '' "$work/project"
check_loaded "$installed" "$work/elsewhere"
in_project claude plugin enable "$plugin" --scope project
check_loaded "$installed" "$work/project"

step "remove"
in_project claude plugin uninstall "$plugin"
# the project can have an entry of its own, which needs its own removal.
left=$(cd "$work/project" && entries)
if [ -n "$left" ]; then
  in_project claude plugin uninstall "$plugin" --scope project
fi
left=$(cd "$work/project" && entries)
[ -z "$left" ] || fail "after its removal the plugin is still installed: $left"
check_loaded '' "$work/project"
check_loaded '' "$work/elsewhere"

step "go back: load $previous from a clone, with --plugin-dir"
must git clone --quiet --branch "$previous" "$url" "$work/back"
check_loaded "$name@inline ${previous#v} $work/back/$name" "$work/elsewhere" \
  --plugin-dir "$work/back/$name"

step "update from $previous to $tag, from a local copy of the repository"
copy=$work/copy
must git clone --quiet "$work/origin" "$copy"
# what `stable` moves to: the tag, or for a fault a commit made from it.
moved=$new_commit
if [ -n "$fault" ]; then
  step "planted fault: $fault"
fi
case $fault in
  changed | missing | version)
    must git -C "$copy" checkout --quiet "$tag"
    case $fault in
      changed) echo '// a planted fault' >>"$copy/$name/hooks/register.ts" ;;
      missing) rm "$copy/$name/skills/$name/SKILL.md" ;;
      version)
        manifest=$copy/$name/.claude-plugin/plugin.json
        sed 's/"version": *"[^"]*"/"version": "999.0.0"/' "$manifest" >"$work/manifest"
        cp "$work/manifest" "$manifest"
        ;;
    esac
    must git -C "$copy" -c user.name=test -c user.email=test@example.invalid \
      commit --quiet --all --message "a planted fault"
    moved=$(isolated git -C "$copy" rev-parse HEAD)
    must git -C "$copy" checkout --quiet main
    ;;
esac
must git -C "$copy" branch --force stable "refs/tags/$previous^{commit}"
# the copy's marketplace takes the plugin from the copy, not from GitHub.
sed "s|\"$url\"|\"file://$copy\"|" "$copy/.claude-plugin/marketplace.json" >"$work/marketplace"
grep -qF "\"file://$copy\"" "$work/marketplace" || fail "marketplace.json does not name $url"
cp "$work/marketplace" "$copy/.claude-plugin/marketplace.json"

config=$work/config-update
mkdir "$config"
must claude plugin marketplace add "$copy"
must claude plugin install "$plugin"
check_installed "$previous"
if [ "$fault" != stuck ]; then
  must git -C "$copy" branch --force stable "$moved"
fi
must claude plugin marketplace update "$market"
must claude plugin update "$plugin"
check_installed "$tag"

step "PASS: $tag installs, and updates from $previous"
