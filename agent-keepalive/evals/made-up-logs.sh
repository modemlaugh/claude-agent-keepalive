#!/usr/bin/env bash
# makes up session logs for the case that calls it: made-up-logs.sh <count>
# they go where the plugin looks: the configuration folder of the eval run.
#
# `claude plugin eval` does not document where that folder is. this relies on
# what 2.1.358 does: it is `config`, beside the run's home. anywhere else this
# stops before it writes, so that it never touches the files of a person.
set -eu

run=$(cd "$HOME/.." && pwd -P)
config=$run/config
if [ "$(pwd -P)" != "$run/home/cwd" ] || [ ! -f "$config/.claude.json" ] || [ -e "$config/projects" ]; then
  echo 'not the folder of a new eval run: nothing was written' >&2
  exit 1
fi

mkdir -p "$config/projects/made-up"
# a plain file at the place of the folder for the run's own log: the run then
# writes no log, and the plugin counts the made-up logs alone.
: > "$config/projects/$(pwd -P | sed 's/[^A-Za-z0-9]/-/g')"

i=1
while [ "$i" -le "$1" ]; do
  # `look` takes names, sizes and dates only, so one short row is enough
  echo '{"type":"assistant"}' > "$config/projects/made-up/$i.jsonl"
  i=$((i + 1))
done
