#!/usr/bin/env bash
# Installs the packed screw-bugs in the folder $1 for the user, updates it to the one in $2 and
# uninstalls it, checking each step; with the link service where there is a service manager. It
# writes to the user's home folder: run it in CI, or with HOME (and npm_config_cache) set to a
# temporary folder.
set -euo pipefail
first=$1 newer=$2
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
served=$work/packages
mkdir "$served"
cp "$first"/*.tgz "$served"
node "$here/npm-registry.mjs" "$served" 48731 &
registry=$!
site=
# Whatever happened, nothing stays installed or running.
trap 'kill $registry $site; screw-bugs uninstall > /dev/null 2>&1 || true' EXIT
export npm_config_registry=http://127.0.0.1:48731 SCREW_BUGS_REPORT_HOST=127.0.0.1
export PATH=$HOME/.local/bin:$PATH
fail() {
  echo "FAILED: $1" >&2
  exit 1
}
status_of() { curl -s -m 5 -o /dev/null -w '%{http_code}' "$1" || true; }
field() { node -p "JSON.parse(require('fs').readFileSync('$1', 'utf8')).$2"; }

if [ "$(uname)" = Linux ] && ! systemctl --user show --property=Version > /dev/null 2>&1; then
  expected=unavailable
else
  expected=on
fi

# A project with a run to give links to: the smallest ledger a report is written from.
mkdir -p "$work/project" && cd "$work/project"
until curl -s -o /dev/null http://127.0.0.1:48731/screw-bugs; do sleep 0.2; done
npx -y screw-bugs@latest install --keep-links --json > "$work/install.json" ||
  { cat "$work/install.json"; fail "install"; }
state=$(field "$work/install.json" links.state)
test "$state" = "$expected" || fail "the link service is $state, expected $expected"
command -v screw-bugs
screw-bugs --version
screw-bugs doctor

mkdir "$work/site" && echo '<title>Hi</title><h1>Hello</h1>' > "$work/site/index.html"
node -e '
  require("http").createServer((_, r) => {
    r.setHeader("content-type", "text/html");
    r.end(require("fs").readFileSync(process.argv[1]));
  }).listen(48732, "127.0.0.1")' "$work/site/index.html" &
site=$!
sleep 1
screw-bugs init --json > /dev/null
screw-bugs run --url http://127.0.0.1:48732/ --trigger local-agent --prompt "Check the page" \
  --json > "$work/run.json" || { cat "$work/run.json"; fail "run"; }
url=$(field "$work/run.json" reportUrl)
echo "report: $url"
test "$(status_of "$url")" = 200 || fail "the report does not open"
if [ "$expected" = on ]; then
  case $url in *:42*) ;; *) fail "the link is not the link service's" ;; esac
  # Killed, it comes back by itself, at the same address.
  pkill -KILL -f "__serve-links $HOME"
  for _ in $(seq 100); do
    test "$(status_of "$url")" = 200 && break
    sleep 0.2
  done
  test "$(status_of "$url")" = 200 || fail "the link did not come back"
fi

cp "$newer"/*.tgz "$served"
screw-bugs update
screw-bugs --version | grep -F 999.0.0 || fail "update"
test "$(status_of "$url")" = 200 || fail "the link stopped with the update"
screw-bugs update | grep -F 'newest version' || fail "update again"

screw-bugs uninstall
hash -r
test ! -e "$HOME/.local/bin/screw-bugs" || fail "the command is still there"
if [ "$expected" = on ]; then
  test "$(status_of "$url")" = 000 || fail "the link service still runs"
fi
test -d .screw-bugs/runs || fail "the runs are gone"
echo "User install: everything passed (link service: $expected)."
