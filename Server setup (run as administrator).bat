@echo off
setlocal
rem One-time setup for using this computer as an always-on HomeFlix server.
rem   1. Lets phones reach HomeFlix, but ONLY through Tailscale and your own home network (never the open internet).
rem   2. Stops the computer from going to sleep while it is plugged in, and makes closing the lid do nothing while plugged in.
rem Right-click this file and choose "Run as administrator".

net session >nul 2>nul
if errorlevel 1 (
  echo This needs administrator rights.
  echo Close this window, right-click the file, and choose "Run as administrator".
  pause & exit /b 1
)

echo.
echo [1/2] Opening HomeFlix's door for Tailscale and your home network only...
netsh advfirewall firewall delete rule name="HomeFlix server" >nul 2>nul
netsh advfirewall firewall add rule name="HomeFlix server" dir=in action=allow protocol=TCP localport=38245 profile=any remoteip=100.64.0.0/10,LocalSubnet >nul
if errorlevel 1 (echo   FAILED to add the firewall rule.) else (echo   Done.)

echo.
echo [2/2] Keeping the computer awake while plugged in...
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
rem Lid close action, plugged in: 0 = do nothing
powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0
powercfg /setactive SCHEME_CURRENT
echo   Done. (The screen can still turn off. The computer stays on.)

echo.
echo All set. Keep the laptop plugged in. You can close this window.
pause
