@echo off
REM Skyward - Windows launcher. Double-click this file.
REM First run installs its own Python environment; later runs just start.
setlocal EnableExtensions EnableDelayedExpansion
title Skyward
cd /d "%~dp0"

set "HOST=127.0.0.1"
set "PORT=8000"
if "%PORT%"=="0" set "PORT=8000"
set "VENV=.venv"

echo.
echo   Skyward - live ATC radar
echo   ========================
echo.

REM ---------------------------------------------------------------- Python
set "PY="
where py >nul 2>nul && set "PY=py -3"
if not defined PY (
  where python >nul 2>nul && set "PY=python"
)
if not defined PY (
  echo   Python 3 is required and couldn't be found.
  echo.
  echo   Opening the free download page. Install Python, then double-click
  echo   Skyward.bat again - tick "Add python.exe to PATH" in the installer.
  echo.
  start "" "https://www.python.org/downloads/windows/"
  pause
  exit /b 1
)
%PY% -c "import sys; raise SystemExit(0 if sys.version_info >= (3,9) else 1)" >nul 2>nul
if errorlevel 1 (
  echo   Your Python is older than 3.9. Install the current version, then try again.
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

"%VENV%\Scripts\python.exe" -c "import fastapi, uvicorn, httpx, numpy" >nul 2>nul
if errorlevel 1 (
  echo   Installing components - a few minutes on the first run...
  "%VENV%\Scripts\python.exe" -m pip install -q --upgrade pip
  "%VENV%\Scripts\python.exe" -m pip install -q -r requirements.txt
  if errorlevel 1 (
    echo.
    echo   Installing dependencies failed. Check your internet connection,
    echo   then double-click Skyward.bat again.
    pause
    exit /b 1
  )
)

REM ------------------------------------------------------- already running?
curl -s -o nul -m 2 "http://%HOST%:%PORT%/api/status" >nul 2>nul
if not errorlevel 1 (
  echo   Skyward is already running - opening it in your browser.
  start "" "http://%HOST%:%PORT%/radar"
  timeout /t 2 >nul
  exit /b 0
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
where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo   Note: ffmpeg isn't installed - the ATC transcript needs it.
  where winget >nul 2>nul
  if not errorlevel 1 (
    echo   Installing ffmpeg with winget...
    winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements >nul 2>nul
  )
)

echo.
echo   Skyward is starting at http://%HOST%:%PORT%/radar
echo   Keep this window open while you use it. Close it to stop Skyward.
echo.

start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep 3; Start-Process 'http://%HOST%:%PORT%/radar'"
"%VENV%\Scripts\python.exe" -m uvicorn backend.main:app --host %HOST% --port %PORT%

echo.
echo   Skyward has stopped. You can close this window.
pause
