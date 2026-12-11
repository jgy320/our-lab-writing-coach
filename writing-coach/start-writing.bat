@echo off
REM Our Lab Writing Coach - starts the server and opens the browser (Desktop shortcut target)
REM WC_PORT=port (default 8123) / WC_APPWIN=1 opens an Edge app window without address bar and tabs
cd /d "%~dp0"
if not defined WC_PORT set "WC_PORT=8123"
start "writing-coach (%WC_PORT%)" /min node "%~dp0server.cjs"
timeout /t 2 >nul
if "%WC_APPWIN%"=="1" (
  start "" msedge --app=http://localhost:%WC_PORT%
) else (
  start "" "http://localhost:%WC_PORT%"
)
