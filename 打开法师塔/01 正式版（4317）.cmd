@echo off
setlocal
title WorldForge - formal
node "%~dp0..\app\scripts\open-site.mjs" formal
if errorlevel 1 (
  pause
  exit /b 1
)
