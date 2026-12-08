@echo off
chcp 65001 >nul
cd /d "D:\클로드\stock-secretary"
"C:\Users\pc\AppData\Local\Programs\Python\Python314\python.exe" eth_watch.py >> reports\eth_log.txt 2>&1
