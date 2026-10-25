@echo off
setlocal
title ORULINK Launcher
chcp 65001 >nul
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-orulink.ps1" %*
if errorlevel 1 (
  echo.
  echo ORULINK startup failed. See the message above.
  pause
  exit /b 1
)
exit /b 0
