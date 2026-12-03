/* =========================================================
   QGC TEAM by JV - Gerador do segundo fator (2FA)
   ---------------------------------------------------------
   Uso:
     node gerar-2fa.js                 -> segredo para o admin
     node gerar-2fa.js email@dominio   -> segredo para aquele e-mail

   Passos:
     1. rode este script;
     2. abra o link otpauth:// no celular (ou digite o segredo
        no Google Authenticator / Authy / 1Password);
     3. copie as duas linhas de Environment para o Render;
     4. faça o deploy e entre com senha + código de 6 dígitos.

   O segredo NUNCA vai para o repositório: só para o Environment
   do Render. Quem tem o segredo gera os códigos.
   ========================================================= */

'use strict';

const { gerarSegredoTotp, codigoTotp, urlOtpauth } = require('./login-seguranca');

const email = process.argv[2] || 'admin@qgcteam.com';
const segredo = gerarSegredoTotp(20);
const agora = Date.now();

console.log('');
console.log('==================================================');
console.log(' SEGUNDO FATOR (TOTP) - QGC TEAM');
console.log('==================================================');
console.log(` Conta........: ${email}`);
console.log(` Segredo......: ${segredo}`);
console.log(` Código agora.: ${codigoTotp(segredo, agora)} (muda a cada 30s)`);
console.log('');
console.log(' Link para o autenticador:');
console.log(' ' + urlOtpauth({ segredo, email, emissor: 'QGC TEAM' }));
console.log('');
console.log(' Cole no Environment do Render:');
console.log(` TOTP_SEGREDO=${segredo}`);
console.log(` TOTP_EMAILS=${email}`);
console.log('');
console.log(' Depois do deploy, o login desse e-mail pede senha + código.');
console.log(' Guarde o segredo: sem ele, o código não pode ser gerado.');
console.log('==================================================');
console.log('');
