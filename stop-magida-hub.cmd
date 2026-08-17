@echo off
echo Stopping Magida Store Hub...
taskkill /F /IM node.exe /FI "WINDOWTITLE eq Magida Server*" 2>nul
echo Done.
