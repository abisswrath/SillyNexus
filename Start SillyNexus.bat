@echo off
setlocal
title SillyNexus
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
where node >nul 2>nul
if errorlevel 1 (
  echo  Installing Node.js automatically, please wait...
  winget install -e --id OpenJS.NodeJS.LTS --silent --accept-source-agreements --accept-package-agreements
  set "PATH=%ProgramFiles%\nodejs;%PATH%"
)
where node >nul 2>nul
if errorlevel 1 (
  echo  Could not install Node.js automatically. Install the LTS version from the page that opens, then run this again.
  start "" https://nodejs.org
  pause
  exit /b 1
)
set "NODE_MAJOR="
for /f "tokens=1 delims=v." %%v in ('node -v 2^>nul') do set "NODE_MAJOR=%%v"
if not defined NODE_MAJOR (
  echo  Could not determine Node.js version. Please install Node.js 24 or newer from https://nodejs.org
  start "" https://nodejs.org
  pause
  exit /b 1
)
echo %NODE_MAJOR%| findstr /r "^[0-9][0-9]*$" >nul
if errorlevel 1 (
  echo  Could not parse Node.js version. Please install Node.js 24 or newer from https://nodejs.org
  start "" https://nodejs.org
  pause
  exit /b 1
)
if %NODE_MAJOR% LSS 24 (
  echo  Node.js 24 or newer is required. Please update it from https://nodejs.org
  start "" https://nodejs.org
  pause
  exit /b 1
)

rem Started from here, the app can restart itself (updates, other-device settings): it exits with code 75 and this loop starts it again.
rem SN_BUILD tells the app that it has just been built from these files
set "SILLYNEXUS_LAUNCHER=1"
set "SN_OPENED="

:run
set "SN_BUILD="
set "SN_UPDATE="
if exist ".update-pending" (
  echo  Installing the update, this takes a minute...
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 goto install_failed
  set "SN_UPDATE=1"
  set "SN_BUILD=1"
)
if not exist "node_modules\" (
  echo  First run: installing components, this takes a minute...
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 goto install_failed
  set "SN_BUILD=1"
)
if not exist "dist\index.html" set "SN_BUILD=1"

if defined SN_BUILD (
  echo  Preparing the app...
  call npx.cmd vite build --logLevel error
  if errorlevel 1 goto build_failed
)
if defined SN_UPDATE if exist ".update-pending" del ".update-pending"

set "SN_BAT=%~f0"
set "SN_DIR=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$d=[Environment]::GetFolderPath('Desktop'); $l=Join-Path $d 'SillyNexus.lnk'; if(-not (Test-Path $l)){$s=(New-Object -ComObject WScript.Shell).CreateShortcut($l); $s.TargetPath=$env:SN_BAT; $s.WorkingDirectory=$env:SN_DIR; $s.Save(); Write-Host ' Desktop shortcut created.'}"
set "SN_PORT=5173"
if exist ".env.local" (
  for /f "usebackq tokens=1,* delims==" %%a in (".env.local") do (
    for /f "tokens=1" %%k in ("%%a") do (
      if /i "%%k"=="PORT" for /f "tokens=1" %%p in ("%%~b") do set "SN_PORT=%%p"
    )
  )
)
if defined PORT set "SN_PORT=%PORT%"
echo !SN_PORT!>nul 2>nul
powershell -NoProfile -Command "$p=$env:SN_PORT; if($p -match '^[0-9]{1,5}$' -and [int]$p -ge 1 -and [int]$p -le 65535){exit 0}else{exit 1}"
if errorlevel 1 set "SN_PORT=5173"

echo.
echo  SillyNexus is starting. Keep this window open while you play.
echo  Close it to stop the app.
echo.
if not defined SN_OPENED start "" cmd /c "timeout /t 2 >nul & start "" http://127.0.0.1:%SN_PORT%"
set "SN_OPENED=1"
(
  node server/index.ts
  if errorlevel 75 if not errorlevel 76 (
    echo.
    echo  Restarting SillyNexus...
    echo.
    goto run
  )
)
rem Keep the brackets: Windows reads all lines between them at once, so an update can replace this file while the app runs.
rem Launchers up to 0.21 have none and go on at byte 3445 of the new file, which has to be the start of the line after "node".
rem When you change something above, change the comment about code 75 by as many characters. A test checks it.
echo.
echo  SillyNexus stopped.
pause
exit /b

:install_failed
echo.
echo  The components could not be installed. Check your internet connection, then start SillyNexus again.
echo  Your stories are safe.
pause
exit /b 1

:build_failed
echo.
echo  The app could not be prepared; the lines above say why. Start SillyNexus again.
echo  If it fails again, download the latest release and unzip it over this folder. Your stories are safe.
pause
exit /b 1
