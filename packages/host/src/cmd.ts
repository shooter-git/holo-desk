/** Running a .cmd file through cmd.exe, with its arguments, safely. Only Node's own modules here. */

/**
 * A command line for `cmd.exe` running a .cmd file with arguments, given verbatim: `/s /c ""file" args"`,
 * so a path with spaces, `&` or `(` survives cmd's own quote rules (plain `/c` loses it at the first space
 * once an argument is quoted too). A `%` is refused: cmd would read it as a variable, quoted or not.
 */
export function cmdLine(file: string, args: readonly string[]): string {
  const unsafe = [file, ...args].find((a) => /[%\r\n]/.test(a)) ?? (file.includes('"') ? file : undefined);
  if (unsafe !== undefined) throw new Error(`cmd can't be given this safely: ${unsafe}`);
  const quote = (a: string) => (/[\s&()^|<>"]/.test(a) || a === '' ? `"${a.replace(/"/g, '""')}"` : a);
  return `/d /s /c "${[`"${file}"`, ...args.map(quote)].join(' ')}"`;
}
