@echo off
setlocal

cd /d "%~dp0"

if /I "%~1"=="dev" (
  echo ==================================================
  echo  Serendip Lab - DEV Mode (Web: 4003 / Agent: 4002)
  echo ==================================================
  set "NODE_ENV=development"
  set "PORT=4003"
  set "AGENT_PORT=4002"
  node scripts/start-all.cjs
  goto :end
)

echo ==================================================
echo  Serendip Lab - PROD Mode (Web: 3003 / Agent: 3002)
echo ==================================================

if not exist ".next\standalone\server.js" (
  echo [INFO] Standalone build not found. Running npm run build first...
  call npm run build
  if errorlevel 1 (
    echo [ERROR] Build failed. See output above.
    pause
    exit /b 1
  )
)

set "NODE_ENV=production"
set "PORT=3003"
set "AGENT_PORT=3002"
node scripts/start-all.cjs --prod

:end
pause
