@echo off
setlocal
title WorldForge - demo
node "%~dp0..\app\scripts\open-site.mjs" demo
if errorlevel 1 (
  pause
  exit /b 1
)
