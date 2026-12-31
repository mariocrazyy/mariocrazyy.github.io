@echo off
rem Start TruckPlayer radio in background (no window). Edit radio.json for relay/room/name.
cd /d D:\@App\WestPlay\radio
wscript.exe //nologo "%~dp0start-radio-hidden.vbs"
