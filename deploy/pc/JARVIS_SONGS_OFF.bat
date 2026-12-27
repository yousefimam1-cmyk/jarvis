@echo off
rem Stops sending songs to Jarvis, now and at the next start of Windows.
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Jarvis songs.bat" 2>nul
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter 'name=''pythonw.exe''' | Where-Object { $_.CommandLine -like '*jarvis_songs.py*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
echo DONE Jarvis songs is off
