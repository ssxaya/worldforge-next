@echo off
setlocal
title WorldForge - preview
node "%~dp0..\app\scripts\open-site.mjs" preview
if errorlevel 1 (
  pause
  exit /b 1
)
