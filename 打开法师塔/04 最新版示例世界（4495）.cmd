@echo off
setlocal
title WorldForge - sample
node "%~dp0..\app\scripts\open-site.mjs" sample
if errorlevel 1 (
  pause
  exit /b 1
)
