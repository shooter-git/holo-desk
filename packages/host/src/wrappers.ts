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

export function holoCmd(): string {
  return [
    '@echo off',
    'rem HO[LO] Desk: the holo command (written by its installer; an update may rewrite it)',
    'setlocal',
    'for %%I in ("%~dp0..") do set "HOLO_HOME=%%~fI"',
    'set "V=" & set "N="',
    'for /f "usebackq tokens=1,2" %%a in ("%HOLO_HOME%\\current") do (set "V=%%a" & set "N=%%b")',
    "if not defined V (echo HO[LO] isn't installed properly here: run its installer again 1>&2 & exit /b 1)",
    `"${NODE.win32}" --require "%HOLO_HOME%\\versions\\%V%\\packages\\host\\src\\loader.cjs" --env-file="%HOLO_HOME%\\holo.env" --disable-warning=ExperimentalWarning "%HOLO_HOME%\\versions\\%V%\\packages\\cli\\src\\main.ts" %*`,
    '',
  ].join('\r\n');
}

export function holoHostCmd(): string {
  return [
    '@echo off',
    'rem HO[LO] Desk: starts HO[LO] at sign-in (written by its installer; an update may rewrite it)',
    'setlocal',
    'for %%I in ("%~dp0..") do set "HOLO_HOME=%%~fI"',
    ':run',
    'set "V=" & set "N="',
    'for /f "usebackq tokens=1,2" %%a in ("%HOLO_HOME%\\current") do (set "V=%%a" & set "N=%%b")',
    'if not defined V exit /b 1',
    `"${NODE.win32}" --require "%HOLO_HOME%\\versions\\%V%\\packages\\host\\src\\loader.cjs" --disable-warning=ExperimentalWarning "%HOLO_HOME%\\versions\\%V%\\packages\\host\\src\\main.ts" run`,
    'set "CODE=%errorlevel%"',
    `if "%CODE%"=="${RESTART_CODE}" goto run`,
    'if "%CODE%"=="0" exit /b 0',
    'if exist "%HOLO_HOME%\\trial" (move /y "%HOLO_HOME%\\trial" "%HOLO_HOME%\\current" >nul & goto run)',
    'exit /b %CODE%',
    '',
  ].join('\r\n');
}

export function holoSh(): string {
  return [
    '#!/bin/sh',
    '# HO[LO] Desk: the holo command (written by its installer; an update may rewrite it)',
    'HOLO_HOME=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd) || exit 1',
    'export HOLO_HOME',
    'read -r V N < "$HOLO_HOME/current" 2>/dev/null || { echo "HO[LO] isn\'t installed properly here: run its installer again" >&2; exit 1; }',
    `exec "${NODE.posix}" --require "$HOLO_HOME/versions/$V/packages/host/src/loader.cjs" --env-file="$HOLO_HOME/holo.env" --disable-warning=ExperimentalWarning "$HOLO_HOME/versions/$V/packages/cli/src/main.ts" "$@"`,
    '',
  ].join('\n');
}

export function holoHostSh(): string {
  return [
    '#!/bin/sh',
    '# HO[LO] Desk: starts HO[LO] at sign-in (written by its installer; an update may rewrite it)',
    'HOLO_HOME=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd) || exit 1',
    'export HOLO_HOME',
    'while :; do',
    '  read -r V N < "$HOLO_HOME/current" 2>/dev/null || exit 1',
    `  "${NODE.posix}" --require "$HOLO_HOME/versions/$V/packages/host/src/loader.cjs" --disable-warning=ExperimentalWarning "$HOLO_HOME/versions/$V/packages/host/src/main.ts" run`,
    '  code=$?',
    `  [ "$code" -eq ${RESTART_CODE} ] && continue`,
    '  [ "$code" -eq 0 ] && exit 0',
    '  if [ -f "$HOLO_HOME/trial" ]; then mv -f "$HOLO_HOME/trial" "$HOLO_HOME/current" && continue; fi',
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
