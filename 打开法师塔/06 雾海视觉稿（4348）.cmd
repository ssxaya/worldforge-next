@echo off
setlocal
title WorldForge - fog
node "%~dp0..\app\scripts\open-site.mjs" fog
if errorlevel 1 (
  pause
  exit /b 1
)
