@echo off
cd /d "%~dp0"
if exist "runtime\node.exe" goto portable
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"
if errorlevel 1 (
  echo Instala Node.js 22 o superior desde https://nodejs.org/
  pause
  exit /b 1
)
if not exist "node_modules\tiktok-live-connector\package.json" (
  call npm install --no-audit --no-fund
  if errorlevel 1 echo Puedes usar la app. Para la conexion directa a TikTok, vuelve a ejecutar npm install.
)
node server.mjs --open
pause
exit /b

:portable
"runtime\node.exe" server.mjs --open
pause
