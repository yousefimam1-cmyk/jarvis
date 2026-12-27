@echo off
rem Sends new songs from Music\Slade's Picks to Jarvis until the PC restarts. JARVIS_SONGS_STOP.bat stops it.
py -3 "%~dp0jarvis_songs.py" --background
if not "%SLADE_HUB%"=="1" pause
