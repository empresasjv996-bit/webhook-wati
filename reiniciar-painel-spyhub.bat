@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title QGC TEAM - Reiniciar painel (SpyHub)

rem ============================================================
rem  Duplo clique: reinicia o painel local na mesma porta.
rem  Para o node que estiver escutando em PORT (3100 por padrao),
rem  fecha o Chrome dedicado do SpyHub e sobe tudo de novo pelo
rem  abrir-painel-spyhub.bat (MODO DEMO, credenciais do .env).
rem  Use depois de mexer no .env / spyhub.js.
rem ============================================================

if not defined PORT set "PORT=3100"

echo.
echo ============================================================
echo  Reiniciando o painel na porta %PORT% ...
echo  Endereco : http://localhost:%PORT%/login
echo ============================================================
echo.

rem --- encerra o processo que estiver escutando nesta porta ---
for /f "tokens=5" %%A in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do (
    echo [i] encerrando processo %%A
    taskkill /F /PID %%A >nul 2>&1
)

rem --- fecha o Chrome dedicado (o seu Chrome normal nao e afetado) ---
node spyhub.js fechar >nul 2>&1

rem --- espera a porta liberar ---
powershell -NoProfile -Command "for ($i = 0; $i -lt 40; $i++) { if (-not (Get-NetTCPConnection -State Listen -LocalPort %PORT% -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 250 }" >nul 2>&1

endlocal & call "%~dp0abrir-painel-spyhub.bat"
