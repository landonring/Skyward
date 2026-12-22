@echo off
REM Skyward - Windows launcher. Double-click this file.
REM First run installs its own Python environment; later runs just start.
setlocal EnableExtensions EnableDelayedExpansion
title Skyward
cd /d "%~dp0"

if not defined HOST set "HOST=127.0.0.1"
if not defined PORT set "PORT=8000"
if "%PORT%"=="0" set "PORT=8000"
set "VENV=.venv"

REM Python writes UTF-8 so log lines never crash on old Windows consoles.
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"

echo.
echo   Skyward - live ATC radar
echo   ========================
echo.

REM ---------------------------------------------------------------- Python
set "PY="
REM Try the py launcher, then python, then python3. Each must really run and
REM be 3.9+ - the Windows Store "python" alias is not a real Python.
for %%C in ("py -3" "python" "python3") do (
  if not defined PY (
    %%~C -c "import sys; raise SystemExit(0 if sys.version_info >= (3,9) else 1)" >nul 2>nul
    if not errorlevel 1 set "PY=%%~C"
  )
)
if not defined PY (
  echo   Skyward needs Python 3.9 or newer, and it wasn't found.
  echo.
  echo   Opening the free download page. Install Python, then double-click
  echo   Skyward.bat again - tick "Add python.exe to PATH" in the installer.
  echo.
  start "" "https://www.python.org/downloads/windows/"
  pause
  exit /b 1
)

REM ------------------------------------------------------------ environment
if not exist "%VENV%\Scripts\python.exe" (
  echo   Setting up Skyward for the first time...
  %PY% -m venv "%VENV%"
)
"%VENV%\Scripts\python.exe" -c "import sys" >nul 2>nul
if errorlevel 1 (
  echo   Repairing the Python environment...
  rmdir /s /q "%VENV%"
  %PY% -m venv "%VENV%"
)
if not exist "%VENV%\Scripts\python.exe" (
  echo   Couldn't create the Python environment. See the messages above.
  pause
  exit /b 1
)

"%VENV%\Scripts\python.exe" -c "import fastapi, uvicorn, httpx, numpy, sgp4" >nul 2>nul
if errorlevel 1 (
  echo   Installing components - a few minutes on the first run...
  "%VENV%\Scripts\python.exe" -m pip install -q --upgrade pip
  "%VENV%\Scripts\python.exe" -m pip install -q -r requirements.txt
  if errorlevel 1 (
    echo   Retrying without the optional speech-to-text engine...
    findstr /V /I "faster-whisper" requirements.txt > "%TEMP%\skyward-requirements.txt"
    "%VENV%\Scripts\python.exe" -m pip install -q -r "%TEMP%\skyward-requirements.txt"
    if errorlevel 1 (
      del "%TEMP%\skyward-requirements.txt" >nul 2>nul
      echo.
      echo   Installing dependencies failed. Check your internet connection,
      echo   then double-click Skyward.bat again.
      pause
      exit /b 1
    )
    echo   Note: live ATC transcripts are off until faster-whisper installs.
  )
  del "%TEMP%\skyward-requirements.txt" >nul 2>nul
)

REM ------------------------------------------------------------------ ffmpeg
REM imageio-ffmpeg ships an ffmpeg binary with the Python packages, so only
REM ask winget for one when neither it nor a system ffmpeg is present.
if not exist "%VENV%\Lib\site-packages\imageio_ffmpeg" (
  where ffmpeg >nul 2>nul
  if errorlevel 1 (
    echo   Note: ffmpeg isn't installed - live ATC transcripts need it.
    where winget >nul 2>nul
    if not errorlevel 1 (
      echo   Installing ffmpeg with winget...
      winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements >nul 2>nul
      if errorlevel 1 echo   ffmpeg install didn't finish - transcripts stay off until it is installed.
    )
  )
)

REM ------------------------------------------------------- already running?
where curl >nul 2>nul
if not errorlevel 1 (
  curl -s -o nul -m 2 "http://%HOST%:%PORT%/api/status" >nul 2>nul
  if not errorlevel 1 (
    echo   Skyward is already running - opening it in your browser.
    start "" "http://%HOST%:%PORT%/radar"
    timeout /t 2 >nul
    exit /b 0
  )
)

REM ------------------------------------------------------------ free port?
set /a TRIES=0
:portcheck
powershell -NoProfile -Command "try{$l=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,%PORT%);$l.Start();$l.Stop();exit 0}catch{exit 1}" >nul 2>nul
if errorlevel 1 (
  set /a PORT+=1
  set /a TRIES+=1
  if !TRIES! lss 10 goto portcheck
)

REM ------------------------------------------------------------------ run
echo.
echo   Skyward is starting at http://%HOST%:%PORT%/radar
echo   Keep this window open while you use it. Close it to stop Skyward.
echo.

REM Open the browser only after the server answers, so the first page load
REM never lands on "can't reach this site" while Python is still starting.
start "" powershell -NoProfile -WindowStyle Hidden -Command "for($i=0;$i -lt 120;$i++){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri 'http://%HOST%:%PORT%/api/status' -TimeoutSec 2; if($r.StatusCode -eq 200){ break } } catch {}; Start-Sleep -Milliseconds 500 }; Start-Process 'http://%HOST%:%PORT%/radar'"
"%VENV%\Scripts\python.exe" -m uvicorn backend.main:app --host %HOST% --port %PORT%

echo.
echo   Skyward has stopped. You can close this window.
pause
