#!/bin/sh
# HO[LO] Engine on its own, for you alone (no administrator): for a computer that plays a studio
# elsewhere through it, or that offers its installed plugins to one. Linux or macOS, in a terminal:
#
#   curl -fsSL https://github.com/shooter-git/holo-desk/releases/latest/download/install-engine.sh | sh
#
# To have it offer this computer's plugins to a studio from when you sign in, name the studio:
#
#   curl -fsSL https://github.com/shooter-git/holo-desk/releases/latest/download/install-engine.sh |
#     HOLO_SERVE=https://studio.example:47801 sh
#
# It reads what the latest release offers (holo-release.json) and downloads HO[LO] Engine for this
# computer, checked against its sha256, into ~/.local/share/holo/engine (where the full installer puts it
# on Linux). With HOLO_SERVE it then has it start when you sign in, serving that studio (holo-engine
# --serve <it> --start-at-sign-in: an autostart entry on Linux, a LaunchAgent on macOS; HOLO_ENGINE_NAME
# names this computer there), and starts it now: approve it in that studio's Settings > Other devices. It
# keeps itself up to date from then on. Run it again to repair it.
#
# Settings, for testing: HOLO_HOME (where it goes), HOLO_RELEASE_BASE (another release's folder). POSIX
# sh. Everything is in functions run on the last line, so a download cut short runs nothing; it reads
# nothing from its input (that's the script).
set -eu

say() { printf '%s\n' "$*"; }
fail() {
  printf '\nHO[LO] Engine was not installed: %s\n' "$*" >&2
  exit 1
}

# https only, except from this computer itself by its address and a port (a release served from a
# folder here): no user part (http://127.0.0.1:1@elsewhere/ is elsewhere)
allowed() {
  case $1 in
    *@*) return 1 ;;
    https://*) return 0 ;;
    http://127.0.0.1:*/*) rest=${1#http://127.0.0.1:} ;;
    http://localhost:*/*) rest=${1#http://localhost:} ;;
    http://\[::1\]:*/*) rest=${1#http://\[::1\]:} ;;
    *) return 1 ;;
  esac
  # (what follows the address is a port, then the path)
  case ${rest%%/*} in
    '' | *[!0-9]*) return 1 ;;
    *) return 0 ;;
  esac
}

# a release's file by its name (beside the description) or its whole url, into $whole
resolve() {
  case $1 in
    http://* | https://*) whole=$1 ;;
    *) whole="$base$1" ;;
  esac
  allowed "$whole" || fail "a download isn't on https: $whole"
}

# downloaded whole, and kept only when its sha256 is the release's (one is always needed)
get_checked() {
  printf '%s' "$3" | grep -Eq '^[0-9a-fA-F]{64}$' || fail "the release doesn't say what $1 should be"
  fetch "$1" "$2" || fail "couldn't download $1"
  got=$(sha_of "$2")
  want=$(printf '%s' "$3" | tr 'A-F' 'a-f')
  if [ "$got" != "$want" ]; then
    rm -f "$2"
    fail "$1 isn't what the release says it is (its checksum doesn't match)"
  fi
}

# the zip's one file, to $2: unzip where there is one, else Python's (every Mac has unzip)
unzip_one() {
  if command -v unzip >/dev/null 2>&1; then
    unzip -p "$1" >"$2"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
names = [n for n in z.namelist() if not n.endswith("/")]
if len(names) != 1: sys.exit("the zip has %d files where one was expected" % len(names))
sys.stdout.buffer.write(z.read(names[0]))' "$1" >"$2"
  else
    fail 'it needs unzip (or python3) to unpack HO[LO] Engine'
  fi
}

# a HO[LO] Engine started from that file stops (it's replaced, and started again when it serves)
stop_running() {
  command -v pgrep >/dev/null 2>&1 || return 0
  for pid in $(pgrep -f -- "$1" 2>/dev/null || true); do
    case $(ps -o args= -p "$pid" 2>/dev/null || true) in
      "$1" | "$1 "*)
        say '  Stopping the HO[LO] Engine running from there'
        kill "$pid" 2>/dev/null || true
        ;;
    esac
  done
}

main() {
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) fail "this installer is for Linux and macOS (this computer runs $(uname -s))" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) platform=$os-x64 ;;
    aarch64 | arm64) platform=$os-arm64 ;;
    *) fail "this installer is for 64-bit Intel/AMD or ARM computers (this one is $(uname -m))" ;;
  esac

  if command -v curl >/dev/null 2>&1; then
    fetch() { curl -fsSL --proto-redir =https --retry 3 --retry-delay 2 -o "$2" "$1"; }
  elif command -v wget >/dev/null 2>&1; then
    fetch() { wget -q --tries=3 -O "$2" "$1"; }
  else
    fail 'it needs curl or wget to download HO[LO] Engine'
  fi
  # (read from its input: a file's name is never part of what it prints)
  if command -v sha256sum >/dev/null 2>&1; then
    sha_of() { sha256sum <"$1" | cut -d' ' -f1; }
  elif command -v shasum >/dev/null 2>&1; then
    sha_of() { shasum -a 256 <"$1" | cut -d' ' -f1; }
  else
    fail 'it needs sha256sum (or shasum) to check what it downloads'
  fi

  holo_home=${HOLO_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/holo}
  base=${HOLO_RELEASE_BASE:-https://github.com/shooter-git/holo-desk/releases/latest/download/}
  case $base in */) ;; *) base="$base/" ;; esac
  serve=${HOLO_SERVE:-}
  case $serve in
    '' | http://* | https://*) ;;
    *) fail "HOLO_SERVE isn't a studio's address: $serve" ;;
  esac

  say 'Installing HO[LO] Engine, for you alone (no administrator needed)'
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/holo-engine-install.XXXXXX") || fail "can't make a folder to download into"
  trap 'rm -rf "$tmp"' EXIT

  described="${base}holo-release.json"
  allowed "$described" || fail "releases are read over https only: $base"
  fetch "$described" "$tmp/holo-release.json" || fail "couldn't download $described"
  # (read as plain text, its key order fixed by tools/release-manifest.mjs: the version first, the
  # Engine's downloads last)
  flat=$(tr -d ' \t\r\n' <"$tmp/holo-release.json")
  case $flat in *'"format":"holo-release"'*) ;; *) fail "the release's description isn't one this installer can read" ;; esac
  version=$(printf '%s' "$flat" | sed -n 's/^{"format":"holo-release","version":"\([0-9A-Za-z][0-9A-Za-z.+_-]*\)".*/\1/p')
  [ -n "$version" ] || fail "the release's description isn't one this installer can read"
  case $flat in *'"engine":'*) ;; *) fail "HO[LO] $version has no HO[LO] Engine downloads" ;; esac
  engine_part=${flat#*\"engine\":}
  entry=$(printf '%s' "$engine_part" | sed -n "s/.*\"$platform\":{\"url\":\"\([^\"]*\)\",\"sha256\":\"\([0-9a-fA-F]*\)\".*/\1 \2/p")
  [ -n "$entry" ] || fail "HO[LO] $version has no HO[LO] Engine for this computer ($platform)"
  engine_sha=$(printf '%s' "${entry#* }" | tr 'A-F' 'a-f')

  dir="$holo_home/engine"
  engine="$dir/holo-engine"
  mkdir -p "$dir"
  stop_running "$engine"
  here=$([ -f "$engine.sha256" ] && cat "$engine.sha256" || true)
  if [ ! -x "$engine" ] || [ "$here" != "$engine_sha" ]; then
    say "  HO[LO] Engine $version"
    resolve "${entry% *}"
    get_checked "$whole" "$tmp/holo-engine.zip" "$engine_sha"
    unzip_one "$tmp/holo-engine.zip" "$tmp/holo-engine" || fail "couldn't unpack $whole"
    [ -s "$tmp/holo-engine" ] || fail "couldn't unpack $whole"
    chmod 755 "$tmp/holo-engine"
    # (in place whole: beside it first, then renamed over it)
    cp "$tmp/holo-engine" "$engine.part"
    mv -f "$engine.part" "$engine"
    printf '%s\n' "$engine_sha" >"$engine.sha256"
  else
    say "  HO[LO] Engine $version (here already)"
  fi

  if [ -n "$serve" ]; then
    set -- --serve "$serve"
    if [ -n "${HOLO_ENGINE_NAME:-}" ]; then set -- "$@" --name "$HOLO_ENGINE_NAME"; fi
    "$engine" "$@" --start-at-sign-in </dev/null || fail "HO[LO] Engine couldn't be set to start when you sign in"
  else
    say "HO[LO] Engine is at $engine: start it in a terminal, then open HO[LO] Desk in the browser."
  fi
}

main
exit 0
