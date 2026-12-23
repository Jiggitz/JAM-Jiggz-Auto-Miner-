@echo off
setlocal
cd /d "%~dp0"
if not exist "signing\paths.local.bat" (
  echo Missing signing\paths.local.bat. Copy signing\paths.example.bat and set the paths.
  exit /b 1
)
call "signing\paths.local.bat"
set "JAM_SIGN=1"
call npm ci || exit /b 1
call npm test || exit /b 1
call npm run dist || exit /b 1
echo.
echo Signed installer is in the dist folder.
