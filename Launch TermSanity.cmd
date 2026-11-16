@echo off
setlocal
if exist "%LOCALAPPDATA%\TermSanity\termsanity.exe" (
  start "" "%LOCALAPPDATA%\TermSanity\termsanity.exe"
  exit /b
)
if exist "%~dp0src-tauri\target\release\termsanity.exe" (
  start "" "%~dp0src-tauri\target\release\termsanity.exe"
  exit /b
)
echo Build TermSanity first: npm install, then npm run dist.
pause
