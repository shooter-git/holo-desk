# HO[LO] Desk's installer for Windows: for you alone, with no administrator. In PowerShell:
#
#   irm https://github.com/shooter-git/holo-desk/releases/latest/download/install.ps1 | iex
#
# It reads what the latest release offers (holo-release.json) and downloads Node, HO[LO] Desk and
# HO[LO] Engine, each checked against its sha256, into %LOCALAPPDATA%\HOLO. Then `holo host install`
# sets the rest up: HO[LO] starts when you sign in; the Start menu has HO[LO] Desk and HO[LO] Engine;
# Settings > Apps lists it (its Uninstall keeps your songs unless you say otherwise); `holo` works in a
# new terminal. It opens the studio when it's done. Run it again to update or repair HO[LO].
#
# Settings, for testing: HOLO_HOME (where it goes), HOLO_RELEASE_BASE (another release's folder),
# HOLO_INSTALL_NO_OPEN (don't open the studio). Plain ASCII, and no `exit`: it runs in your window.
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
  $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
  $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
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
  # unpacked whole or not at all: into <dir>.part, then renamed
  function Expand-Whole([string]$archive, [string]$dir, [int]$strip) {
    $part = "$dir.part"
    if (Test-Path -LiteralPath $part) { Remove-Item -LiteralPath $part -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $part | Out-Null
    if ($strip -gt 0) { & $tar -xf $archive -C $part "--strip-components=$strip" } else { & $tar -xf $archive -C $part }
    if ($LASTEXITCODE -ne 0) {
      Remove-Item -LiteralPath $part -Recurse -Force
      throw "couldn't unpack $archive"
    }
    if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
    Move-Item -LiteralPath $part -Destination $dir
  }

  try {
    if (-not $platform) { throw "this installer is for 64-bit Windows (this computer is $arch)" }
    if (-not (Test-Path -LiteralPath $curl) -or -not (Test-Path -LiteralPath $tar)) { throw 'it needs Windows 10 (version 1803) or later' }
    Write-Host 'Installing HO[LO] Desk, for you alone (no administrator needed)'
    $tmp = Join-Path $env:TEMP ('holo-install-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
      $described = $base + 'holo-release.json'
      if (-not (Test-Allowed $described)) { throw "releases are read over https only: $base" }
      Get-Checked $described (Join-Path $tmp 'holo-release.json') 'none'
      $release = Get-Content -Raw -LiteralPath (Join-Path $tmp 'holo-release.json') | ConvertFrom-Json
      if ($release.format -ne 'holo-release' -or $release.version -notmatch $versionName -or $release.node.version -notmatch $versionName) {
        throw "the release's description isn't one this installer can read"
      }
      $version = $release.version
      $nodeVersion = $release.node.version
      # a HO[LO] running here stops first: nothing of its own (an update, its clean-up) works in the same
      # folders meanwhile, and what's in use can be replaced
      $holo = Join-Path $holoHome 'bin\holo.cmd'
      if (Test-Path -LiteralPath $holo) {
        Write-Host '  Stopping the HO[LO] running now'
        # as best it can: a copy whose files are damaged (what running this again repairs) can't say
        # anything but an error, which Windows PowerShell would otherwise take as this script's own
        $before = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try { & $holo host stop 2>&1 | Out-Null } catch { }
        $ErrorActionPreference = $before
      }
      foreach ($d in 'node', 'versions', 'engine') { New-Item -ItemType Directory -Force -Path (Join-Path $holoHome $d) | Out-Null }

      $nodeDir = Join-Path $holoHome "node\$nodeVersion"
      if (-not (Test-Path -LiteralPath (Join-Path $nodeDir 'node.exe'))) {
        $nodeFile = $release.node.files.$platform
        if (-not $nodeFile) { throw "HO[LO] $version has no Node for this computer ($platform)" }
        Write-Host "  Node $nodeVersion"
        Get-Checked (Resolve-Name $nodeFile.url) (Join-Path $tmp 'node.zip') $nodeFile.sha256
        Expand-Whole (Join-Path $tmp 'node.zip') $nodeDir 1
      }

      $versionDir = Join-Path $holoHome "versions\$version"
      $here = $null
      try { $here = (Get-Content -Raw -LiteralPath (Join-Path $versionDir 'release.json') | ConvertFrom-Json).version } catch { }
      if ($here -ne $version) {
        Write-Host "  HO[LO] Desk $version"
        Get-Checked (Resolve-Name $release.bundle.url) (Join-Path $tmp 'holo-desk.tar.gz') $release.bundle.sha256
        Expand-Whole (Join-Path $tmp 'holo-desk.tar.gz') $versionDir 0
      }

      $engineFile = $null
      if ($release.engine -and $release.engine.files) { $engineFile = $release.engine.files.$platform }
      if ($engineFile) {
        $engine = Join-Path $holoHome 'engine\holo-engine.exe'
        $engineHere = $null
        if (Test-Path -LiteralPath $engine) { $engineHere = (Get-FileHash -LiteralPath $engine -Algorithm SHA256).Hash }
        if ($engineHere -ne $engineFile.sha256.ToUpper()) {
          Write-Host '  HO[LO] Engine'
          Get-Checked (Resolve-Name $engineFile.url) (Join-Path $tmp 'holo-engine.exe') $engineFile.sha256
          # a HO[LO] Engine that's running can be moved aside, not replaced; it's removed once it isn't
          Get-ChildItem -LiteralPath (Join-Path $holoHome 'engine') -Filter '*.old' -ErrorAction SilentlyContinue |
            ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
          if (Test-Path -LiteralPath $engine) {
            Move-Item -LiteralPath $engine -Destination ("$engine." + [guid]::NewGuid().ToString('N') + '.old')
          }
          Move-Item -LiteralPath (Join-Path $tmp 'holo-engine.exe') -Destination $engine
        }
      }
    } finally {
      Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }

    # the rest is HO[LO]'s own: the sign-in task, the Start menu, Installed apps, PATH; then it starts
    $homeBefore = $env:HOLO_HOME
    $env:HOLO_HOME = $holoHome
    $install = @('host', 'install', '--version', $version, '--node', $nodeVersion)
    if ($env:HOLO_INSTALL_NO_OPEN) { $install += '--no-open' }
    & (Join-Path $nodeDir 'node.exe') --require (Join-Path $versionDir 'packages\host\src\loader.cjs') `
      --disable-warning=ExperimentalWarning (Join-Path $versionDir 'packages\cli\src\main.ts') @install
    $code = $LASTEXITCODE
    $env:HOLO_HOME = $homeBefore
    if ($code -ne 0 -and $code -ne 2) { throw 'setting it up failed (above)' }
    # the studio's window in front of this one: opened from a terminal by a browser starting cold (a new
    # computer), Windows leaves it behind the terminal. This window had the last keystroke, so it may hand
    # the front to another; the studio's title ends with HO[LO] Desk
    if (-not $env:HOLO_INSTALL_NO_OPEN) {
      try {
        $shell = New-Object -ComObject WScript.Shell
        for ($i = 0; $i -lt 30; $i++) {
          if ($shell.AppActivate('HO[LO] Desk')) { break }
          Start-Sleep -Milliseconds 500
        }
      } catch { }
    }
    # `holo` in this window too, not only in new ones
    $bin = Join-Path $holoHome 'bin'
    if (($env:Path -split ';') -notcontains $bin) { $env:Path = "$env:Path;$bin" }
    $global:LASTEXITCODE = 0
  } catch {
    Write-Host ''
    Write-Host "HO[LO] Desk wasn't installed: $($_.Exception.Message)" -ForegroundColor Red
    $global:LASTEXITCODE = 1
  }
}
