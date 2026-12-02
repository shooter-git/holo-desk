#!/bin/sh
# HO[LO] Desk's installer for Linux: for you alone, with no administrator. In a terminal:
#
#   sh -c 'if command -v curl >/dev/null; then curl -fsSL "$0"; else wget -qO- "$0"; fi | sh' \
#     https://github.com/shooter-git/holo-desk/releases/latest/download/install.sh
#
# (curl, or wget where there's no curl; `curl -fsSL <that address> | sh` and `wget -qO- <it> | sh` do the same.)
#
# It reads what the latest release offers (holo-release.json) and downloads Node, HO[LO] Desk and
# HO[LO] Engine, each checked against its sha256, into ~/.local/share/holo. Then `holo host install`
# sets the rest up: HO[LO] starts when you sign in (a systemd user service); your apps have HO[LO] Desk
# and HO[LO] Engine; `holo` works in a terminal (a new one: when ~/.local/bin isn't on the PATH yet, two
# marked lines in ~/.bashrc and ~/.zshrc put it there). It opens the studio when it's done. Run it again to
# update or repair HO[LO]; `holo host uninstall` takes it off (your songs stay unless you say otherwise).
#
# Settings, for testing: HOLO_HOME (where it goes), HOLO_RELEASE_BASE (another release's folder),
# HOLO_INSTALL_NO_OPEN (don't open the studio). POSIX sh. Everything is in functions run on the last
# line, so a download cut short runs nothing; it reads nothing from its input (that's the script).
set -eu

say() { printf '%s\n' "$*"; }
fail() {
  printf '\nHO[LO] Desk was not installed: %s\n' "$*" >&2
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

# unpacked whole or not at all: into <dir>.part, then renamed
expand_whole() {
  rm -rf "$2.part"
  mkdir -p "$2.part"
  if ! tar -xzf "$1" -C "$2.part" --strip-components="$3"; then
    rm -rf "$2.part"
    fail "couldn't unpack $1"
  fi
  rm -rf "$2"
  mv "$2.part" "$2"
}

# whether a folder is empty, or holds only what HO[LO] keeps in its own (install/host.ts's list)
holo_folder() {
  [ -d "$1" ] || return 0
  for f in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    case ${f##*/} in
      bin | node | versions | engine | agent | agent-keys.json | logs | downloads | data | creations | current | \
        trial | state.json | host.json | host.sock | stopping | settled | holo.env | holo.ico | holo.png | *.tmp | \
        *.part) ;;
      *) return 1 ;;
    esac
  done
  return 0
}

main() {
  case "$(uname -s)" in
    Linux) ;;
    Darwin) fail 'this installer is for Linux; HO[LO] for macOS comes next' ;;
    *) fail "this installer is for Linux (this computer runs $(uname -s))" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) platform=linux-x64 ;;
    aarch64 | arm64) platform=linux-arm64 ;;
    *) fail "this installer is for 64-bit Intel/AMD or ARM computers (this one is $(uname -m))" ;;
  esac
  # Node's builds for Linux need glibc: Alpine and other musl systems can't run them
  if [ -f /etc/alpine-release ] || { command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi musl; }; then
    fail "this Linux uses musl (Alpine, say), which Node's builds don't run on: use Docker there"
  fi

  if command -v curl >/dev/null 2>&1; then
    fetch() { curl -fsSL --proto-redir =https --retry 3 --retry-delay 2 -o "$2" "$1"; }
  elif command -v wget >/dev/null 2>&1; then
    fetch() { wget -q --tries=3 -O "$2" "$1"; }
  else
    fail 'it needs curl or wget to download HO[LO]'
  fi
  # (read from its input: a file's name is never part of what it prints)
  if command -v sha256sum >/dev/null 2>&1; then
    sha_of() { sha256sum <"$1" | cut -d' ' -f1; }
  elif command -v shasum >/dev/null 2>&1; then
    sha_of() { shasum -a 256 <"$1" | cut -d' ' -f1; }
  else
    fail 'it needs sha256sum (or shasum) to check what it downloads'
  fi
  command -v tar >/dev/null 2>&1 || fail 'it needs tar to unpack HO[LO]'

  holo_home=${HOLO_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/holo}
  base=${HOLO_RELEASE_BASE:-https://github.com/shooter-git/holo-desk/releases/latest/download/}
  case $base in */) ;; *) base="$base/" ;; esac
  # a folder of HO[LO]'s own: uninstalling removes what's HO[LO]'s in it
  holo_folder "$holo_home" || fail "$holo_home holds other things: give HO[LO] a folder of its own (HOLO_HOME)"
  mkdir -p "$holo_home"
  # its real path, as HO[LO]'s own commands see it (bin/holo resolves links), so they agree
  holo_home=$(cd -P -- "$holo_home" && pwd) || fail "can't use $holo_home"

  say 'Installing HO[LO] Desk, for you alone (no administrator needed)'
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/holo-install-XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  trap 'rm -rf "$tmp"; exit 130' INT TERM

  described="${base}holo-release.json"
  allowed "$described" || fail "releases are read over https only: $base"
  fetch "$described" "$tmp/holo-release.json" || fail "couldn't download $described"
  # Node first, from the description read as plain text (its key order is fixed:
  # tools/release-manifest.mjs); then Node itself reads the rest
  flat=$(tr -d ' \t\r\n' <"$tmp/holo-release.json")
  case $flat in *'"format":"holo-release"'*) ;; *) fail "the release's description isn't one this installer can read" ;; esac
  node_part=${flat#*\"node\":\{}
  node_part=${node_part%%\"engine\":*}
  node_version=$(printf '%s' "$node_part" | sed -n 's/^"version":"\([0-9A-Za-z][0-9A-Za-z.+_-]*\)".*/\1/p')
  node_entry=$(printf '%s' "$node_part" | sed -n "s/.*\"$platform\":{\"url\":\"\([^\"]*\)\",\"sha256\":\"\([0-9a-fA-F]*\)\".*/\1 \2/p")
  [ -n "$node_version" ] || fail "the release's description isn't one this installer can read"
  [ -n "$node_entry" ] || fail "this release has no Node for this computer ($platform)"

  # (a HO[LO] running here keeps running while this downloads: `holo host install` stops it, then)
  mkdir -p "$holo_home/node" "$holo_home/versions" "$holo_home/engine"
  node_dir="$holo_home/node/$node_version"
  node="$node_dir/bin/node"
  if [ ! -x "$node" ]; then
    say "  Node $node_version"
    resolve "${node_entry% *}"
    get_checked "$whole" "$tmp/node.tar.gz" "${node_entry#* }"
    expand_whole "$tmp/node.tar.gz" "$node_dir" 1
  fi
  "$node" --version >/dev/null 2>&1 </dev/null || fail "Node $node_version doesn't run on this computer"

  # the rest of the description, read by Node: shell words for the bundle and HO[LO] Engine
  "$node" -e '
    const fs = require("node:fs");
    const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const name = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;
    if (r.format !== "holo-release" || !name.test(String(r.version)) || !r.bundle?.url) process.exit(3);
    const e = r.engine?.files?.[process.argv[2]];
    const q = (s) => "\x27" + String(s).replace(/\x27/g, "\x27\\\x27\x27") + "\x27";
    console.log(`version=${q(r.version)}`);
    console.log(`bundle_url=${q(r.bundle.url)}; bundle_sha=${q(r.bundle.sha256)}`);
    console.log(`engine_url=${q(e?.url ?? "")}; engine_sha=${q(e?.sha256 ?? "")}`);
  ' "$tmp/holo-release.json" "$platform" >"$tmp/release.sh" </dev/null ||
    fail "the release's description isn't one this installer can read"
  . "$tmp/release.sh"

  version_dir="$holo_home/versions/$version"
  here=$("$node" -e 'try { console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version) } catch {}' \
    "$version_dir/release.json" </dev/null)
  if [ "$here" != "$version" ]; then
    say "  HO[LO] Desk $version"
    resolve "$bundle_url"
    get_checked "$whole" "$tmp/holo-desk.tar.gz" "$bundle_sha"
    expand_whole "$tmp/holo-desk.tar.gz" "$version_dir" 0
  fi

  engine_zip=
  if [ -n "$engine_url" ]; then
    engine="$holo_home/engine/holo-engine"
    engine_here=$([ -f "$engine.sha256" ] && cat "$engine.sha256" || true)
    if [ ! -x "$engine" ] || [ "$engine_here" != "$engine_sha" ]; then
      say '  HO[LO] Engine'
      resolve "$engine_url"
      get_checked "$whole" "$tmp/holo-engine.zip" "$engine_sha"
      engine_zip="$tmp/holo-engine.zip"
    fi
  fi

  # the rest is HO[LO]'s own: a running copy stopped, starting at sign-in, the apps menu, the holo
  # command; then it starts
  set -- host install --version "$version" --node "$node_version"
  if [ -n "$engine_zip" ]; then set -- "$@" --engine-zip "$engine_zip"; fi
  if [ -n "${HOLO_INSTALL_NO_OPEN:-}" ]; then set -- "$@" --no-open; fi
  code=0
  HOLO_HOME=$holo_home "$node" --require "$version_dir/packages/host/src/loader.cjs" \
    --disable-warning=ExperimentalWarning "$version_dir/packages/cli/src/main.ts" "$@" </dev/null || code=$?
  case $code in
    0 | 2) ;;
    *) fail 'setting it up failed (above)' ;;
  esac
  # (HO[LO] Engine's checksum kept, so it isn't downloaded again unless it changes; not when anything failed)
  if [ -n "$engine_zip" ] && [ "$code" = 0 ] && [ -x "$holo_home/engine/holo-engine" ]; then
    printf '%s\n' "$engine_sha" >"$holo_home/engine/holo-engine.sha256"
  fi
}

main
exit 0
