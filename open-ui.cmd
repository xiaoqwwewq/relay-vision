@echo off
chcp 65001 >nul
node "%~dp0scripts\open-ui.mjs" %*
if errorlevel 1 pause
