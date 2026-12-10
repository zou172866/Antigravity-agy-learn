param(
  [string]$RootDir = "",
  [string]$ShortcutName = "Agy Learn",
  [string]$DesktopDir = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($RootDir)) {
  $RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
} else {
  $RootDir = (Resolve-Path $RootDir).Path
}

if ([string]::IsNullOrWhiteSpace($DesktopDir)) {
  $DesktopDir = [Environment]::GetFolderPath("Desktop")
}

if ([string]::IsNullOrWhiteSpace($DesktopDir) -or -not (Test-Path -LiteralPath $DesktopDir)) {
  throw "Desktop directory not found: $DesktopDir"
}

$vbsPath = Join-Path $RootDir "scripts\launch-hidden.vbs"
if (-not (Test-Path -LiteralPath $vbsPath)) {
  throw "Hidden launcher not found: $vbsPath"
}

$wscriptPath = Join-Path $env:SystemRoot "System32\wscript.exe"
if (-not (Test-Path -LiteralPath $wscriptPath)) {
  $wscriptPath = "wscript.exe"
}

function Resolve-IconLocation {
  param([string]$BaseDir)
  $customIco = Join-Path $BaseDir "assets\agy-learn.ico"
  if (Test-Path -LiteralPath $customIco) {
    return "$customIco,0"
  }
  $edgeCandidates = @(
    (Join-Path ${env:ProgramFiles(x86)} "Microsoft\Edge\Application\msedge.exe"),
    (Join-Path $env:ProgramFiles "Microsoft\Edge\Application\msedge.exe")
  )
  foreach ($candidate in $edgeCandidates) {
    if (-not [string]::IsNullOrWhiteSpace($candidate) -and (Test-Path -LiteralPath $candidate)) {
      return "$candidate,0"
    }
  }
  $shell32 = Join-Path $env:SystemRoot "System32\shell32.dll"
  if (Test-Path -LiteralPath $shell32) {
    return "$shell32,13"
  }
  return "$wscriptPath,0"
}

$lnkPath = Join-Path $DesktopDir "$ShortcutName.lnk"
$wsh = New-Object -ComObject WScript.Shell
$shortcut = $wsh.CreateShortcut($lnkPath)
$shortcut.TargetPath = $wscriptPath
$shortcut.Arguments = "`"$vbsPath`""
$shortcut.WorkingDirectory = $RootDir
$shortcut.WindowStyle = 7
$shortcut.Description = "agy-learn - Local Visual AI Learning Tutor (http://127.0.0.1:4719)"
$shortcut.IconLocation = Resolve-IconLocation -BaseDir $RootDir
$shortcut.Save()

Write-Output ("Created shortcut: " + $lnkPath)
