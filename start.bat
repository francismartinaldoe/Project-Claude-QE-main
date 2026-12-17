@echo off
setlocal enabledelayedexpansion
title NexQA HIVE

cd /d "%~dp0"

if exist "C:\Program Files\nodejs\node.exe"        set "PATH=C:\Program Files\nodejs;%PATH%"
if exist "%APPDATA%\nvm\nvm.exe"                   set "PATH=%APPDATA%\nvm;%PATH%"
if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"

if not exist "src\server.js" (
    echo.
    echo  [ERROR] src\server.js not found.
    echo  Please run start.bat from the NexQA Hive folder.
    echo.
    pause
    exit /b 1
)

where node >nul 2>&1
if errorlevel 1 (
    echo.
    echo  [ERROR] Node.js is not installed or not on PATH.
    echo  Install: https://nodejs.org/en/download
    echo  Or run:  winget install OpenJS.NodeJS.LTS
    echo  Then close this window and run start.bat again.
    echo.
    pause
    exit /b 1
)

if not exist "config.json" (
    echo.
    echo  [ERROR] config.json not found. Run setup.bat first.
    echo.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo.
    echo  [INFO] Running npm install...
    echo.
    call npm install
    if errorlevel 1 (
        echo  [ERROR] npm install failed.
        pause
        exit /b 1
    )
)

for /f "tokens=*" %%P in ('node -e "process.stdout.write(String(require('./config.json').server.port))" 2^>nul') do set APP_PORT=%%P
if "!APP_PORT!"=="" (
    for /f "tokens=2 delims=:," %%P in ('findstr /i "\"port\"" config.json') do (
        if "!APP_PORT!"=="" (
            set APP_PORT=%%P
            set APP_PORT=!APP_PORT: =!
        )
    )
)
if "!APP_PORT!"=="" (
    echo  [ERROR] Could not read port from config.json.
    echo  Please check config.json has a valid server.port value.
    pause
    exit /b 1
)

echo.
echo  ==========================================
echo       NexQA HIVE -- TC Generator
echo  ==========================================
echo.
echo   Server starting on port !APP_PORT!...
echo   Browser will open automatically.
echo   Press Ctrl+C in this window to stop.
echo.

start /b cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:!APP_PORT!"

node src/server.js

echo.
echo  Server stopped.
echo.
pause
endlocal
