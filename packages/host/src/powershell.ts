/**
 * The environment for Windows PowerShell (5.1, powershell.exe) started from HO[LO]: as this one, without
 * PSModulePath. Started from a PowerShell 7 window (or anything it started), the path would be 7's, and
 * 5.1 then can't load its own commands (Get-FileHash, for one). Without it, 5.1 makes its own. Only
 * Node's own modules here.
 */
export function windowsPowerShellEnv(
  extra: Record<string, string> = {},
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, ...extra };
  for (const key of Object.keys(out)) if (key.toUpperCase() === 'PSMODULEPATH') delete out[key];
  return out;
}
