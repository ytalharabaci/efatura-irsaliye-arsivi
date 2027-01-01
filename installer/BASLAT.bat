@echo off
rem e-Fatura / e-Irsaliye Arsivi - programi acar ve paneli tarayicida gosterir
title e-Fatura Arsivi
cd /d "%~dp0"
echo Program calisiyor. Bu pencereyi kapatirsaniz program da kapanir.
(node --experimental-sqlite --no-warnings baslat.js --tarayici || pause) & exit /b
