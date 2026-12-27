@echo off
cd /d "%~dp0" || exit /b 1
".venv\Scripts\python.exe" lan.py
:done
pause
