@echo off
setlocal
cd /d "%~dp0"
set NODE=node
if exist "%~dp0bin\node.exe" set NODE="%~dp0bin\node.exe"
%NODE% truckplayer-radio.js %*
