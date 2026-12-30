@echo off
setlocal
cd /d "%~dp0"
node "%~dp0scripts\ensure-electron-binary.mjs" --install
if errorlevel 1 exit /b %errorlevel%
cd /d "%~dp0packages\desktop"
start "" "%~dp0packages\desktop\node_modules\electron\dist\electron.exe" "%~dp0packages\desktop\out\main\index.js"
