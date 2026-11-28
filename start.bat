@echo off
setlocal
echo Starting FThrustCheck Mission Control Server on http://localhost:8765/ ...
start "" cmd /c "timeout /t 1 /nobreak >nul & start http://localhost:8765/"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serve.ps1" -Port 8765
endlocal
