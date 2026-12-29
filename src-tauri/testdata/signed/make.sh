#!/usr/bin/env bash
# TEST ONLY: these public keys must never be in signing_keys.rs (a test checks that).
# Needs minisign 2 (https://github.com/jedisct1/minisign/releases).
set -euo pipefail
cd "$(dirname "$0")"
minisign="${1:-minisign}"
keys=$(mktemp -d)
trap 'rm -rf "$keys"' EXIT
rm -f ./*.minisig ./*.pub
# No line ends in these two, so that a Windows checkout keeps their bytes.
printf 'TEST ONLY: stands for Glint-windows-x64.zip' > app.zip
printf '{ "schema": 1, "plugins": [], "retired": ["test-only"] }' > index.json
for k in in-use spare unknown; do
  "$minisign" -G -E -W -p "test-only-$k.pub" -s "$keys/$k" > /dev/null
done
sign() {
  "$minisign" -S ${5:-} -s "$keys/$1" -c "TEST ONLY" -t "$2" -x "$4" -m "$3" > /dev/null
}
app="Glint-windows-x64.zip"
sign in-use  "$app 2.8.0" app.zip app-2.8.0.minisig
sign in-use  "$app 2.7.9" app.zip app-2.7.9.minisig
sign spare   "$app 2.8.0" app.zip app-spare.minisig
sign unknown "$app 2.8.0" app.zip app-unknown.minisig
sign in-use  "$app 2.8.0" app.zip app-old-format.minisig -l
sign in-use  "plugins/index.json 2.8.0" app.zip app-as-index.minisig
sign in-use  "plugins/index.json 20270101120000" index.json index-1.minisig
sign in-use  "plugins/index.json 20270102120000" index.json index-2.minisig
sign spare   "plugins/index.json 20270103120000" index.json index-spare.minisig
sign unknown "plugins/index.json 20270104120000" index.json index-unknown.minisig
sign in-use  "$app 20270104120000" index.json index-as-app.minisig
sign in-use  "plugins/index.json tomorrow" index.json index-no-number.minisig
