/* =========================================================
   QGC TEAM by JV - Senhas
   ---------------------------------------------------------
   Hash com scrypt (nativo do Node, sem dependência extra).
   Formato salvo no banco:  scrypt$<salt>$<hash>
   ========================================================= */

'use strict';

const crypto = require('crypto');

const TAMANHO = 64;

function gerarHash(senha) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(String(senha || ''), salt, TAMANHO).toString('hex');
    return `scrypt$${salt}$${hash}`;
}

function verificarSenha(senha, armazenado) {
    if (!armazenado) return false;

    const partes = String(armazenado).split('$');
    if (partes.length !== 3 || partes[0] !== 'scrypt') {
        // compatibilidade com senha em texto puro (importação antiga).
        // Compara em tempo constante: `===` vaza o tamanho do prefixo correto
        // para quem mede o tempo da resposta.
        const digitada = Buffer.from(String(senha || ''));
        const guardada = Buffer.from(String(armazenado));
        if (digitada.length !== guardada.length) return false;
        return crypto.timingSafeEqual(digitada, guardada);
    }

    const [, salt, hash] = partes;
    try {
        const calculado = crypto.scryptSync(String(senha || ''), salt, TAMANHO);
        const esperado = Buffer.from(hash, 'hex');
        if (calculado.length !== esperado.length) return false;
        return crypto.timingSafeEqual(calculado, esperado);
    } catch (erro) {
        return false;
    }
}

module.exports = { gerarHash, verificarSenha };
