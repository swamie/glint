#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.."
known=tools/known-failures.txt
limit=300

browser_1="keep-edits playback big-project plugin-update transitions rotate record topbar"
browser_2="keep-plain theme-preset export-settings suggestions loop rename-title keylabel"
browser_3="theme-sweep party text-mask theme window snap gametray dragout bug-report version-names sounds-page"
browser_4="heal ov-panel plugin-code glow text-align-ui cancel-export tour canvas-transform replace fullscreen-popups store-ui changelog number-box viewer-header capture-page settings-pages update-ui plugin-hang pagelog theme-builder theme-upgrade"
plugins_1="vertical subtitles party stream nativeRecTest"
plugins_2="recFixesTest recordTest recSettingsTest obsTest previewTest webTest"
plugins_3="dockTest dockKeepTest modTest alertLayTest outOfSightTest heldTest signInTest vfTest"
plugins_4="sourcesTest recPageTest multiTest ytChatTest keystrokes studioTest linux"
groups="server node contract browser-1 browser-2 browser-3 browser-4 plugins-1 plugins-2 plugins-3 plugins-4 preview"
runs_in_parts="plugins preview-export"
jam_tests="party party-native plugins:party share:party"
no_jam=$(node tools/music-jam.js) || exit 2

has() { case " $1 " in *" $2 "*) return 0;; *) return 1;; esac; }
part_skipped() { [ -z "$no_jam" ] || ! grep -qxF "$no_jam" "$1" || echo "  ($no_jam)"; }
jam_test() { [ -n "$no_jam" ] && has "$jam_tests" "$1"; }
needs_browser() { grep -qE 'require\("(playwright|\./shot-page\.js)"\)' "$1"; }
node_tests() {
  local f n
  for f in tools/*-test.js; do
    n=$(basename "$f" -test.js)
    needs_browser "$f" || has "$runs_in_parts" "$n" || echo "$n"
  done
}
browser_tests() {
  local part="browser_$1" f n
  echo "${!part}"
  [ "$1" = 4 ] || return 0
  [ -z "$no_jam" ] || echo party-native
  for f in tools/*-test.js; do
    n=$(basename "$f" -test.js)
    needs_browser "$f" && ! has "$runs_in_parts $browser_1 $browser_2 $browser_3 $browser_4" "$n" && echo "$n"
  done
  return 0
}
plugin_tests() {
  local part="plugins_$1" n
  echo "${!part}"
  [ "$1" = 4 ] || return 0
  for n in $(sed -n 's/^.*process\.env\.ONLY\.split.*await ({ \(.*\) })\[name\].*$/\1/p' tools/plugins-test.js | tr -d ,); do
    has "$plugins_1 $plugins_2 $plugins_3 $plugins_4" "$n" || echo "$n"
  done
}
list() {
  case $1 in
    server) for f in server/share/test/*.test.mjs; do echo "share:$(basename "$f" .test.mjs)"; done
            [ -z "$no_jam" ] || echo share:party
            sed -n 's/^class \([A-Za-z]*Test\)(.*/polls:\1/p' server/polls/test_polls.py ;;
    node) node_tests; echo "editmodel-fuzz e2e-scenarios" ;;
    contract) echo "names mock-contract i18n:ko i18n:el" ;;
    browser-*) browser_tests "${1#browser-}" ;;
    preview) node tools/preview-export-test.js --help | sed -n 's/^Parts: //p' | tr -d , | tr ' ' '\n' | sed 's/^/preview:/' ;;
    plugins-*) plugin_tests "${1#plugins-}" | tr ' ' '\n' | sed '/^$/d;s/^/plugins:/' ;;
  esac | tr '\n' ' '
}
command_of() {
  case $1 in
    share:*) echo "node server/share/test/${1#share:}.test.mjs" ;;
    polls:*) echo "python3 -m unittest test_polls.${1#polls:}" ;;
    plugins:*) echo "env ONLY=${1#plugins:} node tools/plugins-test.js" ;;
    preview:*) echo "node tools/preview-export-test.js ${1#preview:} --work $out/preview-export" ;;
    editmodel-fuzz) echo "node tools/editmodel-fuzz.js 200" ;;
    e2e-scenarios) echo "node tools/e2e-scenarios.js $out/scenarios tools/testdata/editmodel-0136.js" ;;
    names) echo "node tools/names-check.js" ;;
    mock-contract) echo "node tools/mock-check.js" ;;
    i18n:*) echo "node tools/i18n-check.js ui ${1#i18n:} --check" ;;
    *) echo "node tools/$1-test.js" ;;
  esac
}
checks_in() {
  local n
  n=$(grep -cE '^(PASS|ok)([^a-zA-Z]|$)' "$1")
  [ "$n" -gt 0 ] || n=$(sed -nE 's/^(.*[^0-9/])?([0-9]+)(\/[0-9]+)?( checks)? passed.*$/\2/p; s/^Ran ([0-9]+) tests?.*$/\1/p; s/^[0-9]+ checks: ([0-9]+) ok,.*$/\1/p' "$1" | tail -1)
  echo "${n:-0}"
}
known_line() { grep -E "^$1 *\| *$2 *\|" "$known" | { if [ -n "$no_jam" ]; then grep -v "Music Jam"; else cat; fi; } | head -1; }
field() { cut -d'|' -f"$2" <<<"$1" | sed 's/^ *//;s/ *$//'; }
note() { [ -z "${GITHUB_ACTIONS:-}" ] || echo "::$1::$2"; }

if [ "${1:-}" = --list ]; then
  for g in $groups; do echo "$g: $(list "$g")"; done
  exit 0
fi
want=""
for a in "${@:-all}"; do
  case $a in
    all) want="$want $groups" ;;
    browser|plugins) for i in 1 2 3 4; do want="$want $a-$i"; done ;;
    *) has "$groups" "$a" || { echo "There is no group \"$a\". The groups: $groups browser plugins"; exit 2; }; want="$want $a" ;;
  esac
done

keep=${GLINT_TEST_OUT:-}
out=${keep:-$(mktemp -d)}
mkdir -p "$out"
out=$(cd "$out" && pwd)
[ -n "$keep" ] || trap 'rm -rf "$out"' EXIT
export TMPDIR="$out/tmp"; mkdir -p "$TMPDIR"

free_port() { local i; for i in $(seq 60); do (exec 3<>/dev/tcp/127.0.0.1/4173) 2>/dev/null || return 0; sleep 1; done; echo "port 4173 is taken"; return 1; }
in_browser() {
  if [ -n "${GLINT_TEST_LOCK:-}" ]; then exec 8>"$GLINT_TEST_LOCK"; flock 8; fi
  free_port && t0=$SECONDS && "$@" 8>&-
  local r=$?
  [ -z "${GLINT_TEST_LOCK:-}" ] || exec 8>&-
  return $r
}
bad=0; summary=""
line() { echo "$1"; summary="$summary$1"$'\n'; }
judge() {
  local test=$1 exit_code=$2 secs=$3 log="$out/$1.txt" n fails k wanted why rest
  n=$(checks_in "$log")
  fails=$(grep -E '^ {0,2}(FAIL|not ok) ' "$log")
  k=$(known_line "$test" fails)
  wanted=$(field "$k" 3); why=$(field "$k" 4)
  if [ "$exit_code" -eq 0 ] && [ -z "$fails" ] && [ "$n" -gt 0 ]; then
    if [ -z "$k" ]; then line "  ok     $test  $n checks, ${secs}s$(part_skipped "$log")"
    else line "  FIXED  $test  passes now, $n checks: take it out of $known ($why)"; note warning "$test passes now: take it out of $known"; fi
    checked=$((checked + n)); return
  fi
  if [ -n "$k" ] && [ "$exit_code" -ne 124 ] && [ -n "$fails" ]; then
    rest=$(sed -E 's/^ *(FAIL|not ok) +//' <<<"$fails" | awk -v w="$wanted" 'BEGIN { m = split(w, a, " ; ") } { for (i = 1; i <= m; i++) if (index($0, a[i]) == 1) next; print }')
    if [ -z "$rest" ]; then line "  known  $test  $n checks pass, known failure: $why"; checked=$((checked + n)); return; fi
  fi
  bad=$((bad + 1))
  if [ "$exit_code" -eq 124 ]; then line "  FAILED $test  no end after ${limit}s"
  elif [ "$n" -eq 0 ] && [ -z "$fails" ]; then line "  FAILED $test  it checked nothing (exit $exit_code)"
  else line "  FAILED $test  exit $exit_code, $(grep -c . <<<"$fails") checks failed, $n passed"; fi
  note error "$test failed"
  echo "  ---- the end of its output"; tail -n 40 "$log" | cut -c1-600 | sed 's/^/  | /'; echo "  ----"
}
run_group() {
  local g=$1 t k t0 r cmd dir pids=()
  checked=0
  line "$g"
  if [[ $g == browser-* || $g == plugins-* ]] && [ ! -f tools/player_test.mp4 ]; then
    ffmpeg -v error -y -f lavfi -i testsrc2=s=1280x720:r=30:d=20 -f lavfi -i sine=f=440:d=20 -c:v libvpx-vp9 -b:v 1M -deadline realtime -cpu-used 8 -c:a libopus -shortest tools/player_test.mp4 \
      || { line "  FAILED the test video could not be made (ffmpeg)"; bad=$((bad + 1)); return; }
  fi
  for t in $(list "$g"); do
    if jam_test "$t"; then line "  $no_jam ($t)"; continue; fi
    k=$(known_line "$t" skip)
    if [ -n "$k" ]; then line "  skip   $t  $(field "$k" 4)"; continue; fi
    cmd=$(command_of "$t")
    dir=.; [[ $t != polls:* ]] || dir=server/polls
    if [[ $t == polls:* ]]; then
      ( t0=$SECONDS; cd "$dir" && timeout -k 5 $limit $cmd >"$out/$t.txt" 2>&1; echo "$? $((SECONDS - t0))" >"$out/$t.end" ) &
      pids+=("$!:$t"); continue
    fi
    t0=$SECONDS
    if [[ $g == browser-* || $g == plugins-* || $g == preview ]]; then in_browser timeout -k 5 $limit $cmd >"$out/$t.txt" 2>&1
    else timeout -k 5 $limit $cmd >"$out/$t.txt" 2>&1; fi
    r=$?
    judge "$t" "$r" $((SECONDS - t0))
  done
  for t in ${pids[@]+"${pids[@]}"}; do wait "${t%%:*}"; judge "${t#*:}" $(cat "$out/${t#*:}.end"); done
  if [ "$checked" -eq 0 ]; then line "  FAILED $g checked nothing"; bad=$((bad + 1)); fi
  line "  $checked checks"
}
started=$SECONDS
for g in $want; do run_group "$g"; done
echo
echo "== Summary, $((SECONDS - started))s =="
printf '%s' "$summary"
[ -z "${GITHUB_STEP_SUMMARY:-}" ] || printf '```\n%s```\n' "$summary" >>"$GITHUB_STEP_SUMMARY"
if [ "$bad" -gt 0 ]; then echo "$bad FAILED"; exit 1; fi
echo "all passed"
