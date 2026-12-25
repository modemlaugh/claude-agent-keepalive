#!/bin/sh
# Tests the push hook (.githooks/pre-push). Each case builds a throwaway clone
# and a local bare repository as its remote, in a temporary folder, and runs
# a real "git push", so that git runs the hook with the refs on stdin. Nothing
# reaches the network.
#
# The secrets are fabricated for each run: made-up tokens and AWS-format keys,
# and private keys generated for the test. The scanner's report is never
# printed. The type check is stubbed (bin/typecheck.sh exits 0 in each clone).
#
# Needs: git, trufflehog, ssh-keygen, zip, tar, gzip, iconv.
# Run: bin/test-pre-push.sh. PRE_PUSH_HOOK=<file> tests another copy of the hook.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
hook=${PRE_PUSH_HOOK:-$here/../.githooks/pre-push}
[ -f "$hook" ] || {
  echo "test-pre-push: no hook at $hook" >&2
  exit 2
}
hook=$(CDPATH='' cd -- "$(dirname -- "$hook")" && pwd -P)/$(basename -- "$hook")

for tool in git trufflehog ssh-keygen zip tar gzip iconv; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "test-pre-push: $tool is not installed" >&2
    exit 2
  }
done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# The tests set their own identity and configuration; the user's do not apply.
GIT_CONFIG_GLOBAL=/dev/null
GIT_CONFIG_NOSYSTEM=1
GIT_AUTHOR_NAME='test'
GIT_AUTHOR_EMAIL=test@example.invalid
GIT_COMMITTER_NAME='test'
GIT_COMMITTER_EMAIL=test@example.invalid
export GIT_CONFIG_GLOBAL GIT_CONFIG_NOSYSTEM GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL \
  GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL

passed=0
failed=0
n=0

# --- fabricated secrets ---------------------------------------------------

random() { # $1 alphabet, $2 length
  LC_ALL=C tr -dc "$1" </dev/urandom | head -c "$2"
}

token() { # a made-up GitHub token
  printf 'ghp_%s' "$(random 'A-Za-z0-9' 36)"
}

aws_id() { # a made-up AWS access key id
  printf 'AKIA%s' "$(random 'A-Z2-7' 16)"
}

aws_secret() { # a made-up AWS secret access key
  random 'A-Za-z0-9' 40
}

new_key() { # $1 file, then ssh-keygen's key options: a key made for the test
  f=$1
  shift
  rm -f "$f" "$f.pub"
  ssh-keygen -q "$@" -N '' -C test -f "$f" >/dev/null
  rm -f "$f.pub"
}

gcp_json() { # $1 a PKCS#8 key file: a service-account file that holds it
  key=$(awk '{ printf "%s\\n", $0 }' "$1")
  printf '{\n  "type": "service_account",\n  "project_id": "test-project-123456",\n'
  printf '  "private_key_id": "%s",\n' "$(random 'a-f0-9' 40)"
  printf '  "private_key": "%s",\n' "$key"
  printf '  "client_email": "test@test-project-123456.iam.gserviceaccount.com",\n'
  printf '  "client_id": "%s",\n' "$(random '0-9' 21)"
  printf '  "auth_uri": "https://accounts.google.com/o/oauth2/auth",\n'
  printf '  "token_uri": "https://oauth2.googleapis.com/token"\n}\n'
}

# --- repositories ---------------------------------------------------------

# A fresh case: $c is its folder; the bare remote is $c/origin.git; the clone
# is $c/clone (the working folder from here on), with the hook under test on
# and a "main" branch already on the remote.
new_case() {
  n=$((n + 1))
  c="$tmp/$n"
  mkdir -p "$c/hooks"
  cp "$hook" "$c/hooks/pre-push"
  chmod +x "$c/hooks/pre-push"
  git init -q --bare "$c/origin.git"
  git init -q -b main "$c/clone"
  cd "$c/clone"
  git config commit.gpgsign false
  git config core.hooksPath "$c/hooks"
  mkdir bin
  printf '#!/bin/sh\nexit 0\n' >bin/typecheck.sh
  cp "$here/check-private.sh" "$here/check-private.py" bin/
  chmod +x bin/typecheck.sh
  echo base >README
  git add bin/typecheck.sh README
  git commit -q -m base
  git remote add origin "$c/origin.git"
  git push -q --no-verify origin main
}

commit_file() { # $1 file, $2 message: commits the file as it is
  git add -- "$1"
  git commit -q -m "$2"
}

remove_file() { # $1 file
  git rm -q -- "$1"
  git commit -q -m "remove $1"
}

# A second clone of the remote, which moves the branch $1 on the remote.
push_from_elsewhere() {
  rm -rf "$c/other"
  git clone -q "$c/origin.git" "$c/other" 2>/dev/null
  git -C "$c/other" config commit.gpgsign false
  git -C "$c/other" checkout -q "$1"
  echo elsewhere >>"$c/other/README"
  git -C "$c/other" commit -q -am elsewhere
  git -C "$c/other" push -q --no-verify origin "$1"
}

# --- expectations ---------------------------------------------------------

# expect <refused|private|unread|passes> <case name> <git push arguments...>
# "unread" also needs the refusal to name the file $unread and the commit $in.
expect() {
  want=$1
  name=$2
  shift 2
  status=0
  git push "$@" >"$c/push.out" 2>"$c/push.err" || status=$?
  if [ "$want" = private ]; then
    ok=0
    if [ "$status" -ne 0 ] && grep -q '^pre-push: private pattern check failed' "$c/push.err"; then
      ok=1
    fi
  elif [ "$want" = unread ]; then
    ok=0
    if [ "$status" -ne 0 ] && grep -q '^pre-push: TruffleHog did not check everything' "$c/push.err" &&
      grep -qF "pre-push: TruffleHog could not read all of commit $in " "$c/push.err" &&
      grep -qF "): $unread" "$c/push.err"; then
      ok=1
    fi
  elif [ "$want" = refused ]; then
    if [ "$status" -ne 0 ] && grep -q '^pre-push: TruffleHog found a secret' "$c/push.err"; then
      ok=1
    else
      ok=0
    fi
  else
    if [ "$status" -eq 0 ] && grep -q '^pre-push: TruffleHog scanned' "$c/push.err"; then
      ok=1
    else
      ok=0
    fi
  fi
  if [ "$ok" -eq 1 ]; then
    passed=$((passed + 1))
    echo "ok   $name ($want)"
  else
    failed=$((failed + 1))
    echo "FAIL $name: expected $want, push exit $status"
    # only the hook's own lines, which name commits and files, not secrets
    grep '^pre-push:' "$c/push.err" | sed 's/^/     /' || true
  fi
}

# --- cases ----------------------------------------------------------------

# A clean new branch, and a clean update.
new_case
git checkout -q -b feature/clean
echo one >one && commit_file one 'one'
expect passes 'clean push of a new branch' origin feature/clean
echo two >two && commit_file two 'two'
expect passes 'clean update' origin feature/clean

# A one-line secret in a commit below the tip.
new_case
git checkout -q -b fix/token
printf 'token = %s\n' "$(token)" >config && commit_file config 'add config'
remove_file config
expect refused 'one-line secret in a non-tip commit' origin fix/token

# A one-line secret in the commit message.
new_case
git checkout -q -b fix/message
echo one >one && git add one && git commit -q -m "one: $(token)"
expect refused 'secret in a commit message' origin fix/message

# Each kind of private key that TruffleHog finds in a file, added then
# removed (A1). (It does not find an EC key in the PEM form.)
for kind in rsa-pem openssh-ed25519 openssh-rsa openssh-ecdsa pkcs8 gcp-json; do
  new_case
  git checkout -q -b "fix/$kind"
  case $kind in
    rsa-pem) new_key key -t rsa -b 2048 -m PEM ;;
    openssh-ed25519) new_key key -t ed25519 ;;
    openssh-rsa) new_key key -t rsa -b 2048 ;;
    openssh-ecdsa) new_key key -t ecdsa -b 256 ;;
    pkcs8) new_key key -t rsa -b 2048 -m PKCS8 ;;
    gcp-json)
      new_key "$c/k" -t rsa -b 2048 -m PKCS8
      gcp_json "$c/k" >key
      ;;
  esac
  commit_file key "add a $kind key"
  remove_file key
  expect refused "private key ($kind), added then removed" origin "fix/$kind"
done

# A private key in the tip commit (A1).
new_case
git checkout -q -b fix/key-tip
new_key deploy_key -t rsa -b 2048 -m PEM
commit_file deploy_key 'add a deploy key'
expect refused 'private key in the tip commit' origin fix/key-tip

# A secret whose parts come in two commits: the scan needs the whole file.
new_case
git checkout -q -b fix/split
printf '[default]\naws_access_key_id = %s\n' "$(aws_id)" >credentials
commit_file credentials 'add the key id'
printf 'aws_secret_access_key = %s\n' "$(aws_secret)" >>credentials
commit_file credentials 'add the secret'
remove_file credentials
expect refused 'secret completed by a later commit' origin fix/split

# Files that git's diff shows as binary (A2): each holds a one-line token,
# added then removed.
for kind in nul zip tar-gz attribute-minus-diff attribute-binary big-file utf-16; do
  new_case
  git checkout -q -b "fix/$kind"
  line="token = $(token)"
  file=data
  case $kind in
    nul) { printf '%s\n' "$line"; printf 'x\000y\n'; } >data ;;
    zip)
      mkdir "$c/z" && printf '%s\n' "$line" >"$c/z/config"
      (cd "$c/z" && zip -q ../data.zip config)
      cp "$c/data.zip" data.zip
      file=data.zip
      ;;
    tar-gz)
      mkdir "$c/z" && printf '%s\n' "$line" >"$c/z/config"
      tar -czf data.tar.gz -C "$c/z" config
      file=data.tar.gz
      ;;
    attribute-minus-diff)
      printf 'data -diff\n' >.gitattributes && git add .gitattributes
      printf '%s\n' "$line" >data
      ;;
    attribute-binary)
      printf 'data binary\n' >.gitattributes && git add .gitattributes
      printf '%s\n' "$line" >data
      ;;
    big-file)
      git config core.bigFileThreshold 1k
      { seq 1 1000; printf '%s\n' "$line"; } >data
      ;;
    utf-16) printf '%s\n' "$line" | iconv -f UTF-8 -t UTF-16LE >data ;;
  esac
  commit_file "$file" "add $file ($kind)"
  remove_file "$file"
  expect refused "binary file ($kind), added then removed" origin "fix/$kind"
done

# What TruffleHog does not check, or sees and leaves out, with exit 0 (#79).

# A file that starts like a gzip file and is none: only TruffleHog's log says
# that it was not read.
new_case
git checkout -q -b fix/unread
{ printf '\037\213\000'; printf 'token = %s\n' "$(token)"; } >'my data'
commit_file 'my data' 'add data'
unread='my data'
in=$(git rev-parse HEAD)
remove_file 'my data'
expect unread 'file that TruffleHog cannot read, added then removed' origin fix/unread

# An archive that it does not finish in time: the real scanner, with a time
# limit that no archive can keep.
new_case
git checkout -q -b fix/unfinished
mkdir "$c/z" "$c/bin" && printf 'token = %s\n' "$(token)" >"$c/z/config"
tar -czf data.tar.gz -C "$c/z" config
commit_file data.tar.gz 'add an archive'
unread=data.tar.gz
in=$(git rev-parse HEAD)
cat >"$c/bin/trufflehog" <<EOF
#!/bin/sh
for arg; do
  shift
  case \$arg in --archive-timeout=*) ;; *) set -- "\$@" "\$arg" ;; esac
done
exec '$(command -v trufflehog)' "\$@" --archive-timeout=1ns
EOF
chmod +x "$c/bin/trufflehog"
path=$PATH
PATH="$c/bin:$PATH"
expect unread 'archive that TruffleHog does not finish in time' origin fix/unfinished
PATH=$path

# Lines in its log that are about no file: on a very busy computer it cannot
# always clean up its temporary files. The real scanner, with these lines.
new_case
git checkout -q -b feature/busy
mkdir "$c/bin"
echo one >one && commit_file one 'one'
cat >"$c/bin/trufflehog" <<EOF
#!/bin/sh
'$(command -v trufflehog)' "\$@" || exit
for what in temp temporary; do
  printf '{"level":"error","logger":"trufflehog","msg":"error cleaning %s artifacts","error":"error getting jobs PIDs: cannot allocate memory"}\n' "\$what" >&2
done
EOF
chmod +x "$c/bin/trufflehog"
path=$PATH
PATH="$c/bin:$PATH"
expect passes 'clean push when TruffleHog cannot clean up after itself' origin feature/busy
PATH=$path

# Archives in archives: past its own limit of depth it says nothing.
new_case
git checkout -q -b fix/nested
mkdir "$c/z" && printf 'token = %s\n' "$(token)" >"$c/z/0"
for depth in 1 2 3 4 5 6 7 8; do
  tar -czf "$c/z/$depth" -C "$c/z" "$((depth - 1))"
done
cp "$c/z/8" data.tar.gz
commit_file data.tar.gz 'add nested archives'
remove_file data.tar.gz
expect refused 'secret in eight nested archives, added then removed' origin fix/nested

# A secret that it takes for a false positive, for a word in it.
new_case
git checkout -q -b fix/filtered
printf 'token = ghp_%sEXAMPLE\n' "$(random 'A-Z0-9' 29)" >config && commit_file config 'add config'
remove_file config
expect refused 'secret with a common word in it' origin fix/filtered

# A commit that only another remote has (A3): a new branch to origin.
new_case
git init -q --bare "$c/private.git"
git remote add private "$c/private.git"
git checkout -q -b fix/private
printf 'token = %s\n' "$(token)" >config && commit_file config 'add config'
git push -q --no-verify private fix/private
remove_file config
expect refused "new branch: a commit that only another remote's refs hold" origin fix/private:refs/heads/fix/public

# The same, when the remote's old commit is not here (A3).
new_case
git init -q --bare "$c/private.git"
git remote add private "$c/private.git"
git push -q --no-verify origin main:refs/heads/topic
push_from_elsewhere topic
git checkout -q -b topic
printf 'token = %s\n' "$(token)" >config && commit_file config 'add config'
git push -q --no-verify private topic
remove_file config
expect refused "absent old commit: a commit that only another remote's refs hold" --force origin topic

# The destination's tracking refs, when it pushes to another URL: they track
# the fetch URL, not the push URL.
new_case
git init -q --bare "$c/push.git"
git checkout -q -b fix/pushurl
printf 'token = %s\n' "$(token)" >config && commit_file config 'add config'
git push -q --no-verify origin fix/pushurl
git config remote.origin.pushurl "$c/push.git"
remove_file config
expect refused 'push URL other than the fetch URL' origin fix/pushurl:refs/heads/fix/pushed

# Several refs at once: one clean, one with a secret below its tip.
new_case
git checkout -q -b clean
echo one >one && commit_file one 'one'
git checkout -q -b dirty main
printf 'token = %s\n' "$(token)" >config && commit_file config 'add config'
remove_file config
expect refused 'several refs, one with a secret' origin clean dirty

# A force update: the branch on the remote is rewritten.
new_case
git checkout -q -b topic
echo old >old && commit_file old 'old'
git push -q --no-verify origin topic
git reset -q --hard main
printf 'token = %s\n' "$(token)" >config && commit_file config 'add config'
remove_file config
expect refused 'force update' --force origin topic

# A remote's old commit that is not here.
new_case
git push -q --no-verify origin main:refs/heads/topic
push_from_elsewhere topic
git checkout -q -b topic
printf 'token = %s\n' "$(token)" >config && commit_file config 'add config'
remove_file config
expect refused 'absent old commit' --force origin topic

# A merge of a branch that added and removed a secret.
new_case
git checkout -q -b side
printf 'token = %s\n' "$(token)" >config && commit_file config 'add config'
remove_file config
git checkout -q main
echo one >one && commit_file one 'one'
git merge -q --no-ff -m 'merge side' side
expect refused 'merge of a branch with a secret' origin main

# A merge commit that adds a secret itself.
new_case
git checkout -q -b side
echo side >side && commit_file side 'side'
git checkout -q main
echo one >one && commit_file one 'one'
git merge -q --no-ff --no-commit side >/dev/null 2>&1
printf 'token = %s\n' "$(token)" >config && git add config
git commit -q -m 'merge side'
expect refused 'merge commit that adds a secret' origin main

# A new annotated tag over a secret, in a file whose name has a space.
new_case
git checkout -q -b tagged
printf 'token = %s\n' "$(token)" >'my config' && commit_file 'my config' 'add config'
remove_file 'my config'
git tag -a -m 'a release' v0.0.1
expect refused 'new annotated tag' origin v0.0.1

# A deletion.
new_case
printf 'token = %s\n' "$(token)" >config && commit_file config 'add config'
git push -q --no-verify origin main:refs/heads/old
expect passes 'deletion of a branch' origin --delete old

# A secret already on the remote: removing it, editing the file around it,
# and a new branch from it all pass.
new_case
{ echo 'first line'; printf 'token = %s\n' "$(token)"; echo 'last line'; } >config
commit_file config 'add config'
git push -q --no-verify origin main
git checkout -q -b edit
echo 'another line' >>config && commit_file config 'edit config, not its secret'
expect passes 'edit of a file whose secret is already on the remote' origin edit
git checkout -q -b branch main
echo one >one && commit_file one 'one'
expect passes 'new branch from a commit whose secret is already on the remote' origin branch
git checkout -q main
grep -v '^token' config >config.new && mv config.new config
commit_file config 'remove the token'
expect passes 'commit that only removes a secret already on the remote' origin main

new_case
git checkout -q -b pattern
echo one >one && commit_file one 'one'
printf '%s@%s\n' madeup real.invalid >data
commit_file data 'add pattern'
expect private 'private pattern on new branch' origin pattern
git push -q --no-verify origin main:refs/heads/pattern
expect private 'private pattern on update' origin pattern
git push -q --no-verify origin pattern
expect passes 'delete branch with private pattern' origin --delete pattern

# Each new commit is checked: a later commit that removes the address does not
# unpublish it. The same for each ref of one push, whichever git names first.
new_case
git checkout -q -b removed
echo one >one && commit_file one 'one'
printf '%s@%s\n' madeup real.invalid >data
commit_file data 'add pattern'
echo safe >data && commit_file data 'remove pattern'
expect private 'private pattern added, then removed' origin removed
git checkout -q -b clean main
echo two >two && commit_file two 'two'
expect private 'two refs, the first with a private pattern' origin removed clean
expect private 'two refs, the second with a private pattern' origin clean removed
git push -q --no-verify origin main:refs/heads/removed
expect private 'private pattern added, then removed, on update' origin removed

# An annotated tag over a commit that the remote has: its message and its
# tagger are published too.
new_case
git tag -a -m "release by $(printf '%s@%s' madeup real.invalid)" v1
expect private 'private pattern in the message of a tag' origin v1
git tag -a -m 'release' v2 v1
expect private 'private pattern in a tag under a tag' origin v2
GIT_COMMITTER_EMAIL=$(printf '%s@%s' madeup real.invalid) git tag -a -m 'release' v3
expect private "private pattern in a tagger's address" origin v3
git tag -a -m 'release' v0
expect private 'two tags, the first with a private pattern' origin v1 v0
expect private 'two tags, the second with a private pattern' origin v0 v1

# The tag does not read its commit again: the remote has it already.
new_case
printf '%s@%s\n' madeup real.invalid >data
commit_file data 'add pattern'
git push -q --no-verify origin main
git tag -a -m 'release' v1
expect passes 'clean tag over a published commit' origin v1

echo "test-pre-push: $passed passed, $failed failed"
[ "$failed" -eq 0 ]
