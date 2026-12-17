@echo off
setlocal enabledelayedexpansion
title NexQA HIVE - First-Time Setup

echo.
echo  ==========================================
echo       NexQA HIVE -- First-Time Setup
echo  ==========================================
echo.
echo  This will check your environment and create config.json.
echo  Run this once. After that, use start.bat every day.
echo.

REM - Extend PATH to cover standard Node.js install locations -
if exist "C:\Program Files\nodejs\node.exe"        set "PATH=C:\Program Files\nodejs;%PATH%"
if exist "%APPDATA%\nvm\nvm.exe"                   set "PATH=%APPDATA%\nvm;%PATH%"
if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"

REM - Step 1: Check Node.js -
echo  [1/5] Checking Node.js...
where node >nul 2>&1
if errorlevel 1 (
    echo.
    echo  [!] Node.js not found.
    echo.
    echo  Please install Node.js (v18 or higher^) using one of these:
    echo.
    echo    Option A ^(recommended^): Download installer
    echo      https://nodejs.org/en/download
    echo      - Choose the LTS version
    echo      - Accept all defaults during install
    echo.
    echo    Option B ^(one command^):
    echo      winget install OpenJS.NodeJS.LTS
    echo.
    echo  After installing Node.js:
    echo    1. Close this window
    echo    2. Open a NEW terminal window
    echo    3. Double-click setup.bat again
    echo.
    pause
    exit /b 1
)

for /f "tokens=*" %%V in ('node -e "process.stdout.write(process.version)" 2^>nul') do set NODE_VER=%%V
for /f "tokens=1 delims=." %%M in ("!NODE_VER:~1!") do set NODE_MAJOR=%%M
if !NODE_MAJOR! LSS 18 (
    echo.
    echo  [!] Node.js !NODE_VER! is too old. v18 or higher is required.
    echo.
    echo  Download the LTS version from: https://nodejs.org/en/download
    echo  After upgrading, re-run setup.bat.
    echo.
    pause
    exit /b 1
)
echo   OK  Node.js !NODE_VER! detected.

REM - Step 2: Check Claude CLI -
echo.
echo  [2/5] Checking Claude Code CLI...
where claude >nul 2>&1
if errorlevel 1 (
    echo.
    echo  [!] Claude Code CLI not found.
    echo.
    echo  Install it by opening a terminal and running:
    echo.
    echo    npm install -g @anthropic-ai/claude-code
    echo.
    echo  If that fails, try:
    echo    winget install Anthropic.ClaudeCode
    echo.
    echo  SAP users: follow docs\Installation_ClaudeCode_SAP.pptx instead.
    echo.
    echo  After installing, re-run setup.bat.
    echo.
    pause
    exit /b 1
)
for /f "tokens=*" %%V in ('claude --version 2^>nul') do set CLAUDE_VER=%%V
echo   OK  Claude Code CLI already installed: !CLAUDE_VER!
echo   INFO: No reinstall needed - skipping to next step.

REM - Step 3: Skip if config.json already exists -
if exist "config.json" (
    echo.
    echo  [3/5] config.json already exists - skipping creation.
    echo        To reconfigure, delete config.json and re-run setup.bat.
    goto :npm_install
)

REM - Step 3: Auth method -
echo.
echo  [3/5] Authentication Setup
echo  --------------------------------------------------
echo  How will you authenticate with Claude and Jira?
echo.
echo    A) OAuth ^(default^) - browser login, recommended for SAP/OAuth users
echo    B) API Key - paste keys into config.json, no browser login needed
echo.
set /p AUTH_CHOICE="  Choose A or B [A]: "
if "!AUTH_CHOICE!"=="" set AUTH_CHOICE=A
if /i "!AUTH_CHOICE!"=="b" goto :ask_apikey
goto :ask_jira_url

:ask_apikey
echo.
echo  Anthropic API Key ^(from console.anthropic.com^):
set /p CLAUDE_API_KEY="  claude.apiKey: "

echo.
echo  Jira Personal Access Token ^(from Jira Profile ^> Personal Access Tokens^):
set /p JIRA_PAT="  jira.personalAccessToken: "
goto :ask_jira_url

:ask_jira_url
REM - Step 4: Detect free port -
echo.
echo  [4/5] Scanning for a free port...
set FREE_PORT=
for %%P in (3131 3132 3133 3134 3135 3136 3137 3138 3139 3140) do (
    if "!FREE_PORT!"=="" (
        netstat -an | findstr /C:":%%P " >nul 2>&1
        if errorlevel 1 set FREE_PORT=%%P
    )
)
if not defined FREE_PORT (
    echo.
    echo  [!] All ports 3131-3140 are in use.
    echo  Free a port or edit config.json manually after setup.
    set FREE_PORT=3131
)
echo   OK  Port !FREE_PORT! is available.

REM - Step 5: Write config.json -
echo.
echo  [5/5] Writing config.json...

if /i "!AUTH_CHOICE!"=="b" (
    (
        echo {
        echo   "server": { "port": !FREE_PORT! },
        echo   "claude": {
        echo     "model": "claude-sonnet-4-6",
        echo     "timeoutSeconds": 1800,
        echo     "apiKey": "!CLAUDE_API_KEY!"
        echo   },
        echo   "jira": {
        echo     "mcpServerName": "sap-jira-prod",
        echo     "maxChildFetch": 20,
        echo     "maxIssuesPerRun": 5,
        echo     "baseUrl": "https://jira.tools.sap",
        echo     "personalAccessToken": "!JIRA_PAT!"
        echo   }
        echo }
    ) > config.json
) else (
    (
        echo {
        echo   "server": { "port": !FREE_PORT! },
        echo   "claude": {
        echo     "model": "claude-sonnet-4-6",
        echo     "timeoutSeconds": 1800,
        echo     "apiKey": ""
        echo   },
        echo   "jira": {
        echo     "mcpServerName": "sap-jira-prod",
        echo     "maxChildFetch": 20,
        echo     "maxIssuesPerRun": 5,
        echo     "baseUrl": "https://jira.tools.sap",
        echo     "personalAccessToken": ""
        echo   }
        echo }
    ) > config.json
)
echo   OK  config.json written.

:npm_install
REM - npm install -
echo.
echo  Installing app dependencies (first run takes 30-60 seconds^)...
echo.
call npm install
if errorlevel 1 (
    echo.
    echo  [ERROR] npm install failed. Check your internet connection and retry.
    echo.
    pause
    exit /b 1
)
echo.
echo   OK  Dependencies installed.

REM - Success -
echo.
echo  ==========================================
echo       Setup Complete!
echo  ==========================================
echo.
echo   App URL : http://localhost:!FREE_PORT!
echo.

if /i "!AUTH_CHOICE!"=="b" (
    echo  Auth: API Key mode configured.
    echo  Claude API Key and Jira PAT are saved in config.json.
    echo.
    echo  ==========================================
    echo   Jira MCP Setup ^(API Key mode^)
    echo  ==========================================
    echo.
    echo  Your .mcp.json already points to the Jira MCP server.
    echo  No extra MCP setup is needed for API Key mode.
    echo.
    echo  If Jira pill shows red, check that your PAT is valid:
    echo    - Open config.json
    echo    - Verify personalAccessToken is correct
    echo    - Restart the server via start.bat
    echo.
) else (
    echo  Auth: OAuth mode selected.
    echo.
    echo  ==========================================
    echo   REMAINING STEPS - Jira MCP Setup
    echo  ==========================================
    echo.
    echo  STEP A: Login to Claude
    echo  -----------------------------------------
    echo  For SAP users ^(Hyperspace^):
    echo    - Follow docs\Installation_ClaudeCode_SAP.pptx
    echo    - Hyperspace handles Claude auth automatically
    echo.
    echo  For local users:
    echo    1. Open a terminal in this folder
    echo    2. Run:  claude login
    echo    3. A browser will open - log in with your account
    echo.
    echo  STEP B: Add Jira MCP Server
    echo  -----------------------------------------
    echo  1. Open a terminal and run:  claude
    echo  2. Inside Claude, type:      /mcp
    echo  3. Select:  Add Server
    echo  4. Choose transport type:    HTTP/SSE
    echo  5. Enter Server Name:        sap-jira-prod
    echo  6. Enter Server URL:         https://mcp.jira.tools.sap/mcp
    echo  7. Press Enter to save
    echo.
    echo  STEP C: Authenticate Jira MCP
    echo  -----------------------------------------
    echo  1. After adding the server, Claude will prompt to authenticate
    echo  2. Click Authenticate - a browser window opens
    echo  3. Log in with your SAP SSO / corporate credentials
    echo  4. Grant the mcp scope permission
    echo  5. Browser redirects back - token is saved automatically
    echo.
    echo  STEP D: Verify
    echo  -----------------------------------------
    echo  1. Run /mcp again in Claude - sap-jira-prod should show connected
    echo  2. Start this app via start.bat
    echo  3. All 3 pills should be green
    echo.
    echo  Full guide: docs\MCP_SAP_JIRA_SETUP.md
    echo  SAP guide:  docs\Installation_ClaudeCode_SAP.pptx
    echo.
)

echo.
set /p START_NOW="  Start the app now? [Y/n]: "
if /i not "!START_NOW!"=="n" (
    start "" "%~dp0start.bat"
)

pause
endlocal
