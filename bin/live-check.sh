#!/bin/sh
# the live check: real headless claude code sessions, to see that the pings of
# the plugin in this checkout still keep a waiting helper's prompt cache.
#
# usage: CLAUDE_CONFIG_DIR=<folder with a login> bin/live-check.sh [<claude binary>]
#
# it takes about 10 minutes and costs at most 5 dollars in API prices.
# bin/live-check.py starts the sessions and judges their numbers.
#
# exit status: 0 when every check passed, 1 when one failed or was not
# measured, 2 when it did not start.
#
# needs: claude, python3.
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
exec python3 -I "$here/live-check.py" "$@"
