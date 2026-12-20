@echo off
setlocal
title WorldForge - archive
node "%~dp0..\app\scripts\open-site.mjs" archive
if errorlevel 1 (
  pause
  exit /b 1
)
