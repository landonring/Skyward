# Skyward installer for Windows.
#
#   irm https://github.com/landonring/Skyward/releases/latest/download/install-windows.ps1 | iex
#
# Downloads Skyward-windows.zip from the newest GitHub release, checks its
# SHA-256 against the release's SHA256SUMS, installs it under
# %LOCALAPPDATA%\Programs\Skyward, adds Desktop and Start Menu shortcuts and
# opens it. Saved data and the Python environment stay in place on update.
#
# Run a saved copy directly for options:
#   .\install-windows.ps1 [-Version 2.0.0] [-InstallDir DIR] [-NoLaunch]
#   .\install-windows.ps1 -Uninstall

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

$Version = ""
$InstallDir = ""
$NoLaunch = $false
$Uninstall = $false
for ($i = 0; $i -lt $args.Count; $i++) {
  switch ([string]$args[$i]) {
    "-Version"    { $i++; if ($i -lt $args.Count) { $Version = [string]$args[$i] } else { throw "-Version needs a value" } }
    "-InstallDir" { $i++; if ($i -lt $args.Count) { $InstallDir = [string]$args[$i] } else { throw "-InstallDir needs a value" } }
    "-NoLaunch"   { $NoLaunch = $true }
    "-Uninstall"  { $Uninstall = $true }
    default       { throw "Unknown option: $($args[$i])" }
  }
}

$Repo = "landonring/Skyward"
if (-not $InstallDir) { $InstallDir = Join-Path $env:LOCALAPPDATA "Programs\Skyward" }
$DesktopLink = Join-Path ([Environment]::GetFolderPath("Desktop")) "Skyward.lnk"
$StartMenuLink = Join-Path ([Environment]::GetFolderPath("Programs")) "Skyward.lnk"
$UserAgent = "Skyward-Installer"

function Step([string]$Message) { Write-Host "  $Message" }
function Fail([string]$Message) { throw $Message }

function Stop-InstalledSkyward([string]$Folder) {
  # Stop the running server (the venv launcher or its Python child) and the
  # Skyward.bat console window, so files can be replaced or removed cleanly.
  $stopped = 0
  try {
    $targets = @()
    $targets += Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
      Where-Object {
        ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($Folder, [StringComparison]::OrdinalIgnoreCase)) -or
        ($_.CommandLine -and $_.CommandLine -like "*uvicorn*backend.main:app*")
      }
    $targets += Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" -ErrorAction SilentlyContinue |
      Where-Object {
        $_.CommandLine -and
        $_.CommandLine.IndexOf($Folder, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
        $_.CommandLine -like "*Skyward.bat*"
      }
    foreach ($Proc in $targets) {
      Stop-Process -Id $Proc.ProcessId -Force -ErrorAction SilentlyContinue
      $stopped++
    }
  } catch { }
  if ($stopped -gt 0) { Start-Sleep -Milliseconds 800 }
}

function Remove-Shortcuts {
  foreach ($Link in @($DesktopLink, $StartMenuLink)) {
    if (Test-Path $Link) { Remove-Item -Path $Link -Force -ErrorAction SilentlyContinue }
  }
}

$Tmp = ""
try {
  if ($Uninstall) {
    Step "Removing Skyward..."
    Stop-InstalledSkyward $InstallDir
    Remove-Shortcuts
    if (Test-Path $InstallDir) {
      try {
        Remove-Item -Path $InstallDir -Recurse -Force
      } catch {
        Fail "Could not remove $InstallDir. Close any open Skyward window and run this again."
      }
      Step "Removed $InstallDir (including saved data and history)."
    } else {
      Step "No Skyward install was found in $InstallDir."
    }
    Step "Skyward was uninstalled."
    return
  }

  if ($Version) {
    $CleanVersion = $Version -replace '^[vV]', ''
    $BaseUrl = "https://github.com/$Repo/releases/download/v$CleanVersion"
  } else {
    $BaseUrl = "https://github.com/$Repo/releases/latest/download"
  }

  $Tmp = Join-Path ([IO.Path]::GetTempPath()) ("skyward-" + [Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $Tmp -Force | Out-Null

  Step "Downloading Skyward-windows.zip..."
  $ZipPath = Join-Path $Tmp "Skyward-windows.zip"
  try {
    Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/Skyward-windows.zip" -OutFile $ZipPath -UserAgent $UserAgent
  } catch {
    Fail "Could not download Skyward-windows.zip from GitHub. Check your internet connection and try again. ($($_.Exception.Message))"
  }

  Step "Verifying SHA-256..."
  try {
    $SumResponse = Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/SHA256SUMS" -UserAgent $UserAgent
  } catch {
    Fail "Could not download SHA256SUMS from GitHub. Check your internet connection and try again. ($($_.Exception.Message))"
  }
  if ($SumResponse.Content -is [byte[]]) {
    $SumText = [Text.Encoding]::UTF8.GetString($SumResponse.Content)
  } else {
    $SumText = [string]$SumResponse.Content
  }
  $Expected = ""
  foreach ($Line in ($SumText -split "`r?`n")) {
    $Bits = @($Line.Trim() -split "\s+")
    if ($Bits.Count -eq 2 -and ($Bits[1] -replace '^\*', '') -eq "Skyward-windows.zip") {
      $Expected = $Bits[0].ToLowerInvariant()
    }
  }
  if (-not $Expected) { Fail "The release has no SHA256SUMS entry for Skyward-windows.zip." }
  $Actual = (Get-FileHash -Path $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($Actual -ne $Expected) { Fail "The download did not match the published checksum. Run the command again." }
  Step "Checksum matches."

  Step "Installing to $InstallDir..."
  $Extract = Join-Path $Tmp "unzipped"
  Expand-Archive -Path $ZipPath -DestinationPath $Extract -Force
  $Source = Join-Path $Extract "Skyward"
  if (-not (Test-Path (Join-Path $Source "Skyward.bat"))) {
    Fail "The package is missing Skyward.bat."
  }
  Stop-InstalledSkyward $InstallDir
  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  # Copy over the old files but keep .venv and backend\cache (saved history).
  foreach ($Item in Get-ChildItem -Path $Source -Force) {
    $Dest = Join-Path $InstallDir $Item.Name
    if ($Item.PSIsContainer) {
      if (-not (Test-Path $Dest)) { New-Item -ItemType Directory -Path $Dest -Force | Out-Null }
      Copy-Item -Path (Join-Path $Item.FullName "*") -Destination $Dest -Recurse -Force
    } else {
      Copy-Item -Path $Item.FullName -Destination $Dest -Force
    }
  }

  Step "Adding Desktop and Start Menu shortcuts..."
  $Shell = New-Object -ComObject WScript.Shell
  foreach ($Link in @($DesktopLink, $StartMenuLink)) {
    $Folder = Split-Path -Parent $Link
    if (-not (Test-Path $Folder)) { New-Item -ItemType Directory -Path $Folder -Force | Out-Null }
    $Shortcut = $Shell.CreateShortcut($Link)
    $Shortcut.TargetPath = Join-Path $InstallDir "Skyward.bat"
    $Shortcut.WorkingDirectory = $InstallDir
    $Shortcut.Description = "Skyward - live ATC radar"
    $Shortcut.Save()
  }

  if (-not $NoLaunch) {
    Step "Starting Skyward..."
    Start-Process -FilePath (Join-Path $InstallDir "Skyward.bat") -WorkingDirectory $InstallDir
  }
  Write-Host ""
  Step "Installed. Open Skyward from the Desktop or Start Menu shortcut."
  Write-Host ""
} catch {
  Write-Host ""
  Write-Host "  ERROR: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host ""
} finally {
  if ($Tmp -and (Test-Path $Tmp)) { Remove-Item -Path $Tmp -Recurse -Force -ErrorAction SilentlyContinue }
}
