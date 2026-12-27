@echo off
cd /d "%~dp0" || exit /b 1
if "%~1"=="" (
  echo Arrastra el archivo .env original del bot sobre Configurar.cmd.
  goto done
)
py -3.13 -m venv .venv || goto done
".venv\Scripts\python.exe" -m pip install -r requirements.txt || goto done
".venv\Scripts\python.exe" import_env.py "%~f1"
:done
pause
