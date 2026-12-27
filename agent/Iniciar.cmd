@echo off
title Inercia - Assetto Corsa LAN
echo [INERCIA] Iniciando agente LAN...
cd /d "%~dp0" || goto done
if not exist ".venv\Scripts\python.exe" (
  echo [ERROR] Falta Python en .venv. Ejecuta Configurar.cmd con el archivo .env del bot.
  goto done
)
if not exist ".env" echo [AVISO] No hay .env local. Se usaran las variables de Windows.
".venv\Scripts\python.exe" -u lan.py
:done
echo [INERCIA] Agente detenido.
pause
