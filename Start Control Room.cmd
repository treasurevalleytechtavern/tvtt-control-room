@echo off
setlocal
cd /d "%~dp0"
set "TVTT_PYTHON=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"

echo Open http://127.0.0.1:46119/ in your browser.
echo Press Ctrl+C to stop the local server.
if exist "%TVTT_PYTHON%" (
    "%TVTT_PYTHON%" serve.py
    exit /b
)

where py >nul 2>&1
if not errorlevel 1 (
    py -3 serve.py
    exit /b
)
python serve.py
