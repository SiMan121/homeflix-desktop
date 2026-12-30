@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Get it from https://nodejs.org and try again. & pause & exit /b 1)
echo Installing build tools. The first time takes a few minutes...
call npm install || goto :fail
echo.
echo Building the HomeFlix installer...
call npm run dist || goto :fail
echo.
echo Done! Your installer is in the "dist" folder.
explorer dist
pause
exit /b 0

:fail
echo.
echo Something went wrong. If you saw "Cannot create symbolic link", turn on Developer Mode
echo in Windows Settings (System, then For developers) and run build.bat again.
pause
exit /b 1
