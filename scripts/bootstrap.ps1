# Bootstrap Pi on a fresh Windows machine with the pi-capsule setup.
#
# One-liner (fresh Win10/11, has winget + PowerShell 5.1):
#   irm https://raw.githubusercontent.com/zhugez/pi-capsule/master/scripts/bootstrap.ps1 | iex
#
# Or after cloning:  powershell -ExecutionPolicy Bypass -File .\scripts\bootstrap.ps1
#
# What it does: installs Git + Node LTS (winget) if missing, clones (or updates)
# zhugez/pi-capsule, then runs scripts/restore.ps1 which installs Bun, Pi,
# companion CLIs, syncs ~/.pi/agent config and home dotfiles.
#Requires -Version 5.1
param(
  [string]$Dir  = (Join-Path $HOME 'repos\pi-capsule'),
  [string]$Repo = 'https://github.com/zhugez/pi-capsule.git',
  [string]$Branch = 'master'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Has($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }

# Rebuild this session's PATH from Machine + User so freshly winget-installed
# tools are found without opening a new terminal.
function Update-SessionPath {
  $m = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $u = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($m, $u) | Where-Object { $_ }) -join ';'
}

function Winget-Install($id) {
  if (-not (Has 'winget')) {
    throw "winget not found. Install 'App Installer' from the Microsoft Store (or install Git/Node manually), then rerun."
  }
  Write-Host "installing $id ..."
  winget install -e --id $id --accept-package-agreements --accept-source-agreements --silent
  Update-SessionPath
}

Write-Host '== pi-capsule bootstrap =='

# 1. Prerequisites: Git and Node.js LTS.
if (-not (Has 'git'))  { Winget-Install 'Git.Git' }
if (-not (Has 'node')) { Winget-Install 'OpenJS.NodeJS.LTS' }
if (-not (Has 'git'))  { throw 'git still not on PATH. Open a new terminal and rerun.' }
if (-not (Has 'node')) { throw 'node still not on PATH. Open a new terminal and rerun.' }

# 2. Bun + Pi (the coding agent). restore.ps1 also does this idempotently.
$bunBin = Join-Path $(if ($env:BUN_INSTALL) { $env:BUN_INSTALL } else { Join-Path $HOME '.bun' }) 'bin'
if (-not (Has 'bun')) {
  Write-Host 'installing Bun ...'
  powershell -NoProfile -ExecutionPolicy Bypass -c 'irm bun.sh/install.ps1 | iex'
}
if ((Test-Path $bunBin) -and -not (($env:Path -split ';') -contains $bunBin)) { $env:Path = "$bunBin;$env:Path" }
if (-not (Has 'bun')) { throw 'bun still not on PATH. Open a new terminal and rerun.' }
if (-not (Has 'pi')) {
  Write-Host 'installing Pi (@earendil-works/pi-coding-agent) ...'
  bun add -g '@earendil-works/pi-coding-agent'
  $piBin = Join-Path $HOME '.local\bin'
  if ((Test-Path $piBin) -and -not (($env:Path -split ';') -contains $piBin)) { $env:Path = "$piBin;$env:Path" }
}

# 3. Clone or update the capsule.
if (Test-Path (Join-Path $Dir '.git')) {
  Write-Host "updating existing capsule at $Dir"
  git -C $Dir fetch --depth 1 origin $Branch
  git -C $Dir checkout $Branch
  git -C $Dir reset --hard "origin/$Branch"
} else {
  New-Item -ItemType Directory -Force -Path (Split-Path $Dir) | Out-Null
  Write-Host "cloning $Repo -> $Dir"
  git clone --branch $Branch --depth 1 $Repo $Dir
}

# 4. Run the full restore (companion CLIs, config, dotfiles; Bun/Pi already present).
$restore = Join-Path $Dir 'scripts\restore.ps1'
if (-not (Test-Path $restore)) { throw "restore.ps1 not found at $restore" }
Write-Host '== running restore.ps1 =='
& powershell -NoProfile -ExecutionPolicy Bypass -File $restore

Write-Host ''
Write-Host '== done =='
Write-Host 'Open a NEW terminal, then:  pi    (first run installs the npm:/git: packages, incl. pi-pulse)'
Write-Host 'Then /login for OAuth providers. For Antigravity Pool (agy is installed by restore): run  agy login'
