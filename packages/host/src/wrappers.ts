/**
 * The two small scripts in an installed copy's bin/ folder, which never change with an update (each
 * reads the `current` pointer when it runs):
 *   holo(.cmd)       the `holo` command: the current version's CLI, with the loader and holo.env;
 *   holo-host(.cmd)  started at sign-in: the current version's supervisor. Exit 75 means "start me
 *                    again" (an update switched versions); a crash while a new version is on trial puts
 *                    the old one back and starts that; 0 means stopped.
 * No absolute paths in them (%~dp0, $0): the folder can be anywhere, its name in any language.
 */

/** The supervisor's "start me again" (an update switched `current`). */
export const RESTART_CODE = 75;

const NODE = { win32: '%HOLO_HOME%\\node\\%N%\\node.exe', posix: '$HOLO_HOME/node/$N/bin/node' };
const LOADER = {
  win32: '%HOLO_HOME%\\versions\\%V%\\packages\\host\\src\\loader.cjs',
  posix: '$HOLO_HOME/versions/$V/packages/host/src/loader.cjs',
};

/** cmd: HOLO_HOME from the script's own folder, and V, N from `current`. */
const CMD_HOME = 'for %%I in ("%~dp0..") do set "HOLO_HOME=%%~fI"';
const CMD_READ = [
  'set "V=" & set "N="',
  'for /f "usebackq tokens=1,2" %%a in ("%HOLO_HOME%\\current") do (set "V=%%a" & set "N=%%b")',
];

/** sh: HOLO_HOME from the script's own folder (through any links to it, ~/.local/bin/holo say). */
const SH_HOME = [
  'f=$0',
  'while [ -L "$f" ]; do l=$(readlink -- "$f") || break; case $l in /*) f=$l ;; *) f=$(dirname -- "$f")/$l ;; esac; done',
  'HOLO_HOME=$(CDPATH= cd -- "$(dirname -- "$f")/.." && pwd -P) || exit 1',
  'export HOLO_HOME',
];
/** sh: V, N from `current` (a last line without its newline still counts). */
const SH_READ = 'V=; N=; { read -r V N || [ -n "$V" ]; } 2>/dev/null < "$HOLO_HOME/current"';

export function holoCmd(): string {
  return [
    '@echo off',
    'rem HO[LO] Desk: the holo command (written by its installer; an update may rewrite it)',
    'setlocal',
    CMD_HOME,
    ...CMD_READ,
    "if not defined V (echo HO[LO] isn't installed properly here: run its installer again 1>&2 & exit /b 1)",
    `"${NODE.win32}" --require "${LOADER.win32}" --env-file-if-exists="%HOLO_HOME%\\holo.env" --disable-warning=ExperimentalWarning "%HOLO_HOME%\\versions\\%V%\\packages\\cli\\src\\main.ts" %*`,
    '',
  ].join('\r\n');
}

/**
 * At sign-in. After the supervisor ends: a `stopping` marker (a stop that had to end it by force) ends
 * this too; 75 starts it again (a second on, so nothing can spin); 0 ends; anything else puts back the
 * version on trial, if there is one, and starts that.
 */
export function holoHostCmd(): string {
  return [
    '@echo off',
    'rem HO[LO] Desk: starts HO[LO] at sign-in (written by its installer; an update may rewrite it)',
    'setlocal',
    CMD_HOME,
    ':run',
    ...CMD_READ,
    'if not defined V exit /b 1',
    `"${NODE.win32}" --require "${LOADER.win32}" --disable-warning=ExperimentalWarning "%HOLO_HOME%\\versions\\%V%\\packages\\host\\src\\main.ts" run`,
    'set "CODE=%errorlevel%"',
    'if exist "%HOLO_HOME%\\stopping" (del /f /q "%HOLO_HOME%\\stopping" >nul 2>&1 & exit /b 0)',
    `if "%CODE%"=="${RESTART_CODE}" (ping -n 2 127.0.0.1 >nul & goto run)`,
    'if "%CODE%"=="0" exit /b 0',
    // only once the old version is really back (a trial file that can't be moved ends this, rather than spin)
    'if exist "%HOLO_HOME%\\trial" move /y "%HOLO_HOME%\\trial" "%HOLO_HOME%\\current" >nul && (ping -n 2 127.0.0.1 >nul & goto run)',
    'exit /b %CODE%',
    '',
  ].join('\r\n');
}

export function holoSh(): string {
  return [
    '#!/bin/sh',
    '# HO[LO] Desk: the holo command (written by its installer; an update may rewrite it)',
    ...SH_HOME,
    `${SH_READ} || { echo "HO[LO] isn't installed properly here: run its installer again" >&2; exit 1; }`,
    `exec "${NODE.posix}" --require "${LOADER.posix}" --env-file-if-exists="$HOLO_HOME/holo.env" --disable-warning=ExperimentalWarning "$HOLO_HOME/versions/$V/packages/cli/src/main.ts" "$@"`,
    '',
  ].join('\n');
}

/**
 * As holoHostCmd. The supervisor runs in the background so a TERM, INT or HUP sent to this script (a
 * service manager stopping it) goes on to it; stopped that way, this ends once it has.
 */
export function holoHostSh(): string {
  return [
    '#!/bin/sh',
    '# HO[LO] Desk: starts HO[LO] at sign-in (written by its installer; an update may rewrite it)',
    ...SH_HOME,
    'pid=; stopped=',
    'trap \'stopped=1; [ -n "$pid" ] && kill -TERM "$pid" 2>/dev/null\' TERM INT HUP',
    'while :; do',
    `  ${SH_READ} || exit 1`,
    `  "${NODE.posix}" --require "${LOADER.posix}" --disable-warning=ExperimentalWarning "$HOLO_HOME/versions/$V/packages/host/src/main.ts" run &`,
    '  pid=$!',
    '  wait "$pid"; code=$?',
    '  while kill -0 "$pid" 2>/dev/null; do wait "$pid"; code=$?; done',
    '  pid=',
    '  [ -n "$stopped" ] && exit 0',
    '  if [ -f "$HOLO_HOME/stopping" ]; then rm -f "$HOLO_HOME/stopping"; exit 0; fi',
    `  if [ "$code" -eq ${RESTART_CODE} ]; then sleep 1; continue; fi`,
    '  [ "$code" -eq 0 ] && exit 0',
    '  if [ -f "$HOLO_HOME/trial" ] && mv -f "$HOLO_HOME/trial" "$HOLO_HOME/current"; then sleep 1; continue; fi',
    '  exit "$code"',
    'done',
    '',
  ].join('\n');
}

/** The bin/ files for a platform: name → contents. */
export function wrappers(platform: NodeJS.Platform = process.platform): Record<string, string> {
  return platform === 'win32'
    ? { 'holo.cmd': holoCmd(), 'holo-host.cmd': holoHostCmd() }
    : { holo: holoSh(), 'holo-host': holoHostSh() };
}
