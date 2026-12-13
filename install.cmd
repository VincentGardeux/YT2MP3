@echo off
setlocal
rem Let Windows PowerShell load its own modules even when started from PowerShell 7.
set "PSModulePath="
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0native\setup.ps1" %*
if errorlevel 1 (
  echo Setup failed. Check the message above.
  pause
  exit /b 1
)
pause
