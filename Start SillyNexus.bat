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
for /f "tokens=1 delims=v." %%v in ('node -v') do set NODE_MAJOR=%%v
if %NODE_MAJOR% LSS 24 (
  echo  Node.js 24 or newer is required. Please update it from https://nodejs.org
  start "" https://nodejs.org
  pause
  exit /b 1
)

rem Started from here, the app can restart itself (updates, other-device settings): it exits with code 75 and this loop starts it again.
set "SILLYNEXUS_LAUNCHER=1"
set "SN_OPENED="

:run
set "SN_BUILD="
if exist ".update-pending" (
  echo  Installing the update, this takes a minute...
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 ( echo  Install failed. & pause & exit /b 1 )
  del ".update-pending"
  set "SN_BUILD=1"
)
if not exist "node_modules\" (
  echo  First run: installing components, this takes a minute...
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 ( echo  Install failed. & pause & exit /b 1 )
  set "SN_BUILD=1"
)
if not exist "dist\index.html" set "SN_BUILD=1"

if defined SN_BUILD (
  echo  Preparing the app...
  call npx.cmd vite build --logLevel error
  if errorlevel 1 ( echo  Build failed. & pause & exit /b 1 )
)

set "SN_BAT=%~f0"
set "SN_DIR=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$d=[Environment]::GetFolderPath('Desktop'); $l=Join-Path $d 'SillyNexus.lnk'; if(-not (Test-Path $l)){$s=(New-Object -ComObject WScript.Shell).CreateShortcut($l); $s.TargetPath=$env:SN_BAT; $s.WorkingDirectory=$env:SN_DIR; $s.Save(); Write-Host ' Desktop shortcut created.'}"
set "SN_PORT=5173"
if exist ".env.local" (
  for /f "usebackq tokens=1,* delims==" %%a in (".env.local") do (
    if /i "%%a"=="PORT" for /f "tokens=1 delims= " %%p in ("%%~b") do set "SN_PORT=%%p"
  )
)
if defined PORT set "SN_PORT=%PORT%"

echo.
echo  SillyNexus is starting. Keep this window open while you play.
echo  Close it to stop the app.
echo.
if not defined SN_OPENED start "" cmd /c "timeout /t 2 >nul & start "" http://127.0.0.1:%SN_PORT%"
set "SN_OPENED=1"
node server/index.ts
if errorlevel 75 if not errorlevel 76 (
  echo.
  echo  Restarting SillyNexus...
  echo.
  goto run
)
echo.
echo  SillyNexus stopped.
pause
