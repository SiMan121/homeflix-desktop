@echo off
setlocal enabledelayedexpansion
rem Drag one or more movie files onto this file. It makes "... (fixed).mkv" next to each one with the same picture
rem and sound every player understands. The originals are never changed.
rem The picture is copied, not re-made. The time is almost all reading and writing the big file, so:
rem   - an SSD is far faster than a USB or spinning drive
rem   - several files at once is faster on an SSD (it asks you)

rem ---- worker mode: fix ONE file in its own window ----
if /i "%~1"=="/one" (
  call :findff
  call :fix "%~2" "%~3"
  echo.
  echo Finished. This window closes in 5 seconds.
  timeout /t 5 >nul
  exit /b
)

call :findff
if not defined FF (
  echo Could not find ffmpeg. Install HomeFlix first, or install ffmpeg.
  pause & exit /b 1
)
if "%~1"=="" (
  echo Drag movie files onto this file instead of double-clicking it.
  pause & exit /b 1
)

set "TRACK=0"
set /p TRACK=Which sound track? Press Enter for the first one (0), or type 1, 2... :

set "COUNT=0"
for %%A in (%*) do set /a COUNT+=1
set "PAR=N"
if !COUNT! GTR 1 (
  echo.
  echo You dropped !COUNT! files. If they are on an SSD, doing them at the same time is much faster.
  echo If they are on a USB or old spinning drive, say N.
  set /p PAR=Do them at the same time? Y or N [N]:
)

if /i "!PAR!"=="Y" (
  for %%A in (%*) do start "Fixing %%~nxA" cmd /c ""%~f0" /one "%%~fA" !TRACK!"
  echo Started !COUNT! windows. Each one closes when it is done.
  timeout /t 6 >nul
  exit /b
)

:next
if "%~1"=="" goto done
call :fix "%~f1" !TRACK!
shift
goto next

:done
echo.
echo All done. Click the refresh button in HomeFlix, play the "(fixed)" files, and delete the old ones when you're happy.
pause
exit /b

:fix
echo.
echo Fixing: %~nx1
"%FF%" -y -hide_banner -loglevel error -stats -i "%~f1" -map 0:v:0 -map 0:a:%~2 -c:v copy -c:a aac -b:a 192k -ac 2 -ar 48000 -sn -dn -map_chapters -1 "%~dpn1 (fixed).mkv"
if errorlevel 1 (echo FAILED for %~nx1) else (echo Done: %~n1 ^(fixed^).mkv)
exit /b

:findff
set "FF="
if exist "%LOCALAPPDATA%\Programs\HomeFlix\resources\app.asar.unpacked\node_modules\ffmpeg-static\ffmpeg.exe" set "FF=%LOCALAPPDATA%\Programs\HomeFlix\resources\app.asar.unpacked\node_modules\ffmpeg-static\ffmpeg.exe"
if not defined FF if exist "%ProgramFiles%\HomeFlix\resources\app.asar.unpacked\node_modules\ffmpeg-static\ffmpeg.exe" set "FF=%ProgramFiles%\HomeFlix\resources\app.asar.unpacked\node_modules\ffmpeg-static\ffmpeg.exe"
if not defined FF where ffmpeg >nul 2>nul && set "FF=ffmpeg"
exit /b
