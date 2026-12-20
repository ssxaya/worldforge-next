@echo off
setlocal
title WorldForge - latest
node "%~dp0..\app\scripts\open-site.mjs" latest
if errorlevel 1 (
  pause
  exit /b 1
)
