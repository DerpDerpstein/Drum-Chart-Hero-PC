@echo off
rem Starts Drum Chart Hero PC at http://localhost:47615/ (needed so Chrome can list all audio outputs).
rem Keep the window that opens; close it when you're done.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
