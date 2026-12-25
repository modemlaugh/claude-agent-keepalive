#!/usr/bin/env bash
# opens one issue for a claude code version on which checks failed. the
# workflow .github/workflows/new-claude-code.yml runs it, with its own token.
#
# usage: bin/report-version.sh <version> <url of the run> <failed check>...
#   a failed check is start, plugin-validator, marketplace-validator,
#   plugin-tests or install-check.
#
# it opens none when the workflow has opened an issue with the same title
# before, open or closed. so each version gets one issue at most. an issue
# of another account does not count.
#
# env: GITHUB_REPOSITORY (owner/name), and GH_TOKEN for gh.
#
# exit status: 0 when an issue was opened or was there, 1 when gh failed, 2
# when an argument is wrong. then nothing was sent to github.
set -euo pipefail

refuse() {
  echo "report-version: $1" >&2
  exit 2
}

[ $# -ge 3 ] || refuse 'usage: bin/report-version.sh <version> <url of the run> <failed check>...'
version=$1
run=$2
shift 2
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || refuse 'the version is not three numbers with dots'
[ -n "$run" ] || refuse 'the url of the run is empty'
[ -n "${GITHUB_REPOSITORY:-}" ] || refuse 'GITHUB_REPOSITORY is not set'

# the names come from the job that ran the new version: only known ones pass,
# and the text of the issue is written here.
checks=''
for name in "$@"; do
  # shellcheck disable=SC2016 # the backticks are the issue's
  case $name in
    start) text='its start (`claude --version` names the version)' ;;
    plugin-validator) text='the plugin validator (`claude plugin validate agent-keepalive`)' ;;
    marketplace-validator) text='the marketplace validator (`claude plugin validate .`)' ;;
    plugin-tests) text="the plugin's tests (\`claude plugin test agent-keepalive\`)" ;;
    install-check) text='the install check (`bin/test-install.sh`)' ;;
    *) refuse "not a check of the workflow: $name" ;;
  esac
  checks+="- $text"$'\n'
done

title="Claude Code $version: checks fail"

# the search only narrows the list: it matches words, not a whole title.
# github-actions is the account of a workflow's token.
titles=$(gh issue list --repo "$GITHUB_REPOSITORY" --app github-actions --state all \
  --search "$version in:title" --limit 1000 --json title --jq '.[].title') || exit 1
while IFS= read -r line; do
  if [ "$line" = "$title" ]; then
    echo "there is an issue already: $title"
    exit 0
  fi
done <<<"$titles"

gh issue create --repo "$GITHUB_REPOSITORY" --title "$title" --body "On Claude Code $version, these checks of the plugin failed:

$checks
The run: $run

The workflow checks this version again every six hours, but only while it is the newest one on npm. It opens no second issue for it. A fault of the network can fail the install check. To check this version again, start the workflow by hand with $version: only a run that names $version says something about it." || exit 1
