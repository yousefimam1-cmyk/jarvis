@echo off
rem Stops sending songs to Jarvis.
py -3 "%~dp0jarvis_songs.py" --stop
if not "%SLADE_HUB%"=="1" pause
