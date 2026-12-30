@echo off
setlocal EnableExtensions
title TruckPlayer Update
set "HERE=%~dp0"
set "NODE=node"
if exist "%HERE%radio\bin\node.exe" set "NODE=%HERE%radio\bin\node.exe"
if not exist "%HERE%radio\update.js" (
  echo [TruckPlayer] radio\update.js is missing - install the updater first.
  pause
  exit /b 1
)
"%NODE%" "%HERE%radio\update.js" %*
set "RC=%ERRORLEVEL%"
echo.
pause
exit /b %RC%
