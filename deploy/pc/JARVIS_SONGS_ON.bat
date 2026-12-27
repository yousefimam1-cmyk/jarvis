@echo off
rem Sends new songs from Music\Slade's Picks to Jarvis. Starts now and with Windows. JARVIS_SONGS_OFF.bat stops it.
setlocal
set "PY="
set "FIND=import sys,os;print(os.path.join(os.path.dirname(sys.executable),'pythonw.exe'))"
for /f "delims=" %%P in ('py -3 -c "%FIND%" 2^>nul') do set "PY=%%P"
if not defined PY for /f "delims=" %%P in ('python -c "%FIND%" 2^>nul') do set "PY=%%P"
if not defined PY (echo FAILED Python was not found & pause & exit /b 1)
if not exist "%PY%" (echo FAILED %PY% is missing & pause & exit /b 1)
set "S=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Jarvis songs.bat"
> "%S%" echo @echo off
>> "%S%" echo start "" /low "%PY%" "%~dp0jarvis_songs.py"
if not exist "%S%" (echo FAILED could not write the Startup file & pause & exit /b 1)
explorer.exe "%S%"
ping -n 6 127.0.0.1 >nul
echo --- log
type "%LOCALAPPDATA%\JarvisSongs\log.txt" 2>nul
echo DONE Jarvis songs is on
copy /y "%LOCALAPPDATA%\JarvisSongs\log.txt" "%~dp0jarvis_songs_status.txt" >nul 2>&1
if not "%SLADE_HUB%"=="1" pause
