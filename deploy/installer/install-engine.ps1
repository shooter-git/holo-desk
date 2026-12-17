# HO[LO] Engine on its own, for you alone (no administrator): for a computer that plays a studio
# elsewhere through it, or that offers its installed plugins to one. In PowerShell:
#
#   irm https://github.com/shooter-git/holo-desk/releases/latest/download/install-engine.ps1 | iex
#
# To have it offer this computer's plugins to a studio from when you sign in, name the studio first:
#
#   $env:HOLO_SERVE = 'https://studio.example:47801'
#   irm https://github.com/shooter-git/holo-desk/releases/latest/download/install-engine.ps1 | iex
#
# It reads what the latest release offers (holo-release.json) and downloads HO[LO] Engine for this
# computer, checked against its sha256, into %LOCALAPPDATA%\HOLO\engine (where the full installer puts it),
# and adds HO[LO] Engine to the Start menu. With HOLO_SERVE it then has it start when you sign in, serving
# that studio (holo-engine --serve <it> --start-at-sign-in; HOLO_ENGINE_NAME names this computer there),
# and starts it now: approve it in that studio's Settings > Other devices. It keeps itself up to date from
# then on. Run it again to repair it.
#
# Settings, for testing: HOLO_HOME (where it goes), HOLO_RELEASE_BASE (another release's folder). Plain
# ASCII, and no `exit`: it runs in your window.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $arch = $env:PROCESSOR_ARCHITEW6432
  if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
  $platform = switch ($arch) { 'AMD64' { 'win32-x64' } 'ARM64' { 'win32-arm64' } default { $null } }
  $holoHome = if ($env:HOLO_HOME) { $env:HOLO_HOME } else { Join-Path $env:LOCALAPPDATA 'HOLO' }
  $base = if ($env:HOLO_RELEASE_BASE) { $env:HOLO_RELEASE_BASE } else { 'https://github.com/shooter-git/holo-desk/releases/latest/download/' }
  if (-not $base.EndsWith('/')) { $base += '/' }
  $serve = $env:HOLO_SERVE
  $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
  $versionName = '^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$'

  # https only, except from this computer itself (a release served from a folder here)
  function Test-Allowed([string]$url) {
    $uri = [Uri]$url
    ($uri.Scheme -eq 'https') -or ($uri.Scheme -eq 'http' -and @('127.0.0.1', 'localhost', '[::1]') -contains $uri.Host)
  }
  function Resolve-Name([string]$url) {
    $whole = if ($url -match '^https?://') { $url } else { $base + $url }
    if (-not (Test-Allowed $whole)) { throw "a download isn't on https: $whole" }
    $whole
  }
  # downloaded whole (never sent on to plain http), and kept only when its sha256 is the release's
  function Get-Checked([string]$url, [string]$out, [string]$sha256) {
    & $curl -fsSL --proto-redir =https --retry 3 --retry-delay 2 -o $out $url
    if ($LASTEXITCODE -ne 0) { throw "couldn't download $url" }
    if ($sha256 -ne 'none') {
      if ($sha256 -notmatch '^[0-9a-fA-F]{64}$') { throw "the release doesn't say what $url should be" }
      $got = (Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash
      if ($got -ne $sha256.ToUpper()) {
        Remove-Item -LiteralPath $out -Force
        throw "$url isn't what the release says it is (its checksum doesn't match)"
      }
    }
  }

  try {
    if (-not $platform) { throw "this installer is for 64-bit Windows (this computer is $arch)" }
    if (-not (Test-Path -LiteralPath $curl)) { throw 'it needs Windows 10 (version 1803) or later' }
    if ($serve -and $serve -notmatch '^https?://') { throw "HOLO_SERVE isn't a studio's address: $serve" }
    Write-Host 'Installing HO[LO] Engine, for you alone (no administrator needed)'
    $dir = Join-Path $holoHome 'engine'
    $engine = Join-Path $dir 'holo-engine.exe'
    $tmp = Join-Path $env:TEMP ('holo-engine-install-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
      $described = $base + 'holo-release.json'
      if (-not (Test-Allowed $described)) { throw "releases are read over https only: $base" }
      Get-Checked $described (Join-Path $tmp 'holo-release.json') 'none'
      $release = Get-Content -Raw -LiteralPath (Join-Path $tmp 'holo-release.json') | ConvertFrom-Json
      if ($release.format -ne 'holo-release' -or $release.version -notmatch $versionName) {
        throw "the release's description isn't one this installer can read"
      }
      $version = $release.version
      $engineFile = $null
      if ($release.engine -and $release.engine.files) { $engineFile = $release.engine.files.$platform }
      if (-not $engineFile) { throw "HO[LO] $version has no HO[LO] Engine for this computer ($platform)" }
      New-Item -ItemType Directory -Force -Path $dir | Out-Null

      # one started from here stops first: it's replaced (and started again below when it serves)
      $running = @(Get-Process -Name 'holo-engine' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $engine })
      if ($running.Count) {
        Write-Host '  Stopping the HO[LO] Engine running from there'
        $running | Stop-Process -Force
        Start-Sleep -Seconds 1
      }
      $here = $null
      if (Test-Path -LiteralPath $engine) { $here = (Get-FileHash -LiteralPath $engine -Algorithm SHA256).Hash }
      if ($here -ne $engineFile.sha256.ToUpper()) {
        Write-Host "  HO[LO] Engine $version"
        Get-Checked (Resolve-Name $engineFile.url) (Join-Path $tmp 'holo-engine.exe') $engineFile.sha256
        # (one still running elsewhere can be moved aside, not replaced; it's removed once it isn't)
        Get-ChildItem -LiteralPath $dir -Filter '*.old' -ErrorAction SilentlyContinue |
          Remove-Item -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $engine) {
          Move-Item -LiteralPath $engine -Destination ("$engine." + [guid]::NewGuid().ToString('N') + '.old')
        }
        Move-Item -LiteralPath (Join-Path $tmp 'holo-engine.exe') -Destination $engine
      } else {
        Write-Host "  HO[LO] Engine $version (here already)"
      }
    } finally {
      Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }

    # the Start menu's HO[LO] Engine (the name the full installer gives it)
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut(
      (Join-Path ([Environment]::GetFolderPath('Programs')) 'HO[LO] Engine.lnk'))
    $shortcut.TargetPath = $engine
    $shortcut.WorkingDirectory = $dir
    $shortcut.Description = "HO[LO] Desk's sound and MIDI, native, on the device you play on"
    $shortcut.Save()

    if ($serve) {
      $engineArgs = @('--serve', $serve)
      if ($env:HOLO_ENGINE_NAME) { $engineArgs += @('--name', $env:HOLO_ENGINE_NAME) }
      & $engine @engineArgs '--start-at-sign-in'
      if ($LASTEXITCODE -ne 0) { throw "HO[LO] Engine couldn't be set to start when you sign in" }
      Write-Host 'If Windows asks whether HO[LO] Engine may use private networks, allow it: studios'' HO[LO] Engines on'
      Write-Host 'this network then play its plugins live.'
    } else {
      Write-Host "HO[LO] Engine is in the Start menu ($engine). Start it, then open HO[LO] Desk in the browser."
    }
    $global:LASTEXITCODE = 0
  } catch {
    Write-Host ''
    Write-Host "HO[LO] Engine wasn't installed: $($_.Exception.Message)" -ForegroundColor Red
    $global:LASTEXITCODE = 1
  }
}
