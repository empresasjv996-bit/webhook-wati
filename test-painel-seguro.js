/* =========================================================
   QGC TEAM by JV - Testes da blindagem do painel
   Executar: node test-painel-seguro.js
   ---------------------------------------------------------
   1. segundo fator (vetores oficiais do RFC 6238);
   2. impressão digital da senha (revogação de sessão);
   3. limitador de requisições por IP;
   4. conferência estática do index.js/front: se alguém apagar
      uma proteção sem perceber, este teste quebra.
   ========================================================= */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const seguranca = require('./login-seguranca');

let testes = 0;

function ok(condicao, rotulo) {
    testes += 1;
    assert.ok(condicao, rotulo);
}

function igual(recebido, esperado, rotulo) {
    testes += 1;
    assert.strictEqual(recebido, esperado, `${rotulo}: esperado ${JSON.stringify(esperado)}, veio ${JSON.stringify(recebido)}`);
}

// --- 1. TOTP: vetores do RFC 6238 (SHA1, segredo de teste) ---------------
/* O RFC usa o segredo ASCII "12345678901234567890", que em base32 é
   GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ. Os códigos de 8 dígitos do RFC
   (94287082 em T=59) truncados para 6 dão 287082. */
const SEGREDO_RFC = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

igual(seguranca.base32Codificar(Buffer.from('12345678901234567890')), SEGREDO_RFC, 'base32 do segredo do RFC');
igual(seguranca.codigoTotp(SEGREDO_RFC, 59000), '287082', 'TOTP em T=59s');
igual(seguranca.codigoTotp(SEGREDO_RFC, 1111111109000), '081804', 'TOTP em T=1111111109s');
igual(seguranca.codigoTotp(SEGREDO_RFC, 1234567890000), '005924', 'TOTP em T=1234567890s');

// --- 2. TOTP: verificação, janela e código repetido ----------------------
const quando = 1700000000000; // instante fixo
const codigoAgora = seguranca.codigoTotp(SEGREDO_RFC, quando);

ok(seguranca.verificarCodigoTotp(SEGREDO_RFC, codigoAgora, { agora: quando }).ok, 'aceita o código do instante');
ok(seguranca.verificarCodigoTotp(SEGREDO_RFC, codigoAgora, { agora: quando + 30000 }).ok, 'aceita ±30s (relógio do celular)');
igual(seguranca.verificarCodigoTotp(SEGREDO_RFC, codigoAgora, { agora: quando + 120000 }).ok, false, 'recusa código de 2 min atrás');
igual(seguranca.verificarCodigoTotp(SEGREDO_RFC, '12345', { agora: quando }).ok, false, 'recusa código com menos de 6 dígitos');
igual(seguranca.verificarCodigoTotp(SEGREDO_RFC, '', { agora: quando }).ok, false, 'recusa código vazio');
igual(seguranca.verificarCodigoTotp('', codigoAgora, { agora: quando }).ok, false, 'recusa segredo vazio');
igual(seguranca.verificarCodigoTotp('!!!!', codigoAgora, { agora: quando }).ok, false, 'recusa segredo inválido');

const verificador = seguranca.criarVerificadorTotp({ agora: () => quando });
const primeiroUso = verificador.conferir('admin@qgcteam.com', SEGREDO_RFC, codigoAgora);
ok(primeiroUso.ok, 'primeiro uso do código');
const repetido = verificador.conferir('admin@qgcteam.com', SEGREDO_RFC, codigoAgora);
igual(repetido.ok, false, 'mesmo código não entra duas vezes');
ok(repetido.repetido === true, 'repetição é identificada');

// --- 3. Segredo gerado tem tamanho e formato de uso ----------------------
const segredoNovo = seguranca.gerarSegredoTotp();
ok(/^[A-Z2-7]{32}$/.test(segredoNovo), `segredo base32 de 20 bytes (veio ${segredoNovo})`);
igual(seguranca.base32Decodificar(segredoNovo).length, 20, 'segredo volta com 20 bytes');
ok(seguranca.urlOtpauth({ segredo: segredoNovo, email: 'admin@qgcteam.com' }).startsWith('otpauth://totp/'), 'URL otpauth gerada');

// --- 4. Impressão digital da senha ---------------------------------------
const hash1 = 'scrypt$abc$123';
igual(seguranca.impressaoDaSenha(hash1), seguranca.impressaoDaSenha(hash1), 'impressão é estável');
ok(seguranca.impressaoDaSenha(hash1) !== seguranca.impressaoDaSenha('scrypt$abc$124'), 'senha diferente = impressão diferente');
igual(seguranca.impressaoDaSenha('').length, 0, 'sem hash devolve vazio (sessão inválida)');
igual(seguranca.impressaoDaSenha(hash1).length, 16, 'impressão curta (cabe no token)');
igual(seguranca.impressaoDaSenha('123456'), 'legado', 'senha antiga em texto puro não vira hash no token');

// --- 5. Limitador de requisições -----------------------------------------
let relogio = 5000000;
const limite = seguranca.criarLimitadorDeRequisicoes({
    janelaMs: 60000,
    maximo: 3,
    limpezaMs: 0,
    agora: () => relogio
});

ok(limite.consumir('203.0.113.7').liberado, '1ª requisição liberada');
ok(limite.consumir('203.0.113.7').liberado, '2ª requisição liberada');
ok(limite.consumir('203.0.113.7').liberado, '3ª requisição liberada');

const estourou = limite.consumir('203.0.113.7');
igual(estourou.liberado, false, '4ª requisição bloqueada');
ok(estourou.esperarMs > 0, 'bloqueio informa o tempo de espera');

relogio += 61000;
ok(limite.consumir('203.0.113.7').liberado, 'janela nova libera de novo');
ok(limite.consumir('198.51.100.1').liberado, 'outro IP tem balde próprio');

// --- 6. Conferência estática do servidor ---------------------------------
const raiz = __dirname;
const ler = (arquivo) => fs.readFileSync(path.join(raiz, arquivo), 'utf8');
const index = ler('index.js');
const loginHtml = ler('login.html');
const loginJs = ler('login.js');
const app = ler('app.js');
const colaborador = ler('colaborador.js');

/* 6.1 CSP das páginas do painel */
ok(index.includes('CSP_PAINEL'), 'CSP do painel definida');
ok(index.includes("base-uri 'none'"), 'CSP bloqueia <base>');
ok(index.includes("frame-ancestors 'none'"), 'CSP bloqueia iframe (clickjacking)');
ok(index.includes("form-action 'self'"), 'CSP bloqueia form para fora');
ok(index.includes("connect-src 'self'"), 'CSP limita conexões ao próprio domínio');
ok(index.includes('PAGINAS_DO_PAINEL'), 'CSP aplicada nas páginas do painel');

/* 6.2 Sessão com impressão digital */
ok(index.includes('impressao: loginSeguranca.impressaoDaSenha(usuario.senha_hash)'), 'token leva a impressão da senha');
ok(index.includes('function motivoDaSessaoInvalida'), 'existe a checagem da sessão');
ok(index.includes("if (!atual) return 'usuário não existe mais'"), 'sessão morre se o usuário sumiu');
ok(index.includes("if (!atual.ativo) return 'usuário desativado'"), 'sessão morre se o usuário foi desativado');
ok(index.includes('decodificado.impressao !== atual.impressao'), 'sessão morre ao trocar a senha');
ok(index.includes('decodificado.role !== atual.role'), 'sessão morre ao mudar o papel');
ok(index.includes('esquecerCacheDeSessao(alvo.email)'), 'cache de sessão cai ao alterar o usuário');
ok(/const atual = await usuarioDaSessao\(decodificado\.email\);\s*\n\s*if \(motivoDaSessaoInvalida/.test(index), 'a página do painel também confere a sessão');

/* 6.3 Limite de requisições e cache */
ok(index.includes('limiteDaApi.consumir'), '/api tem limite por IP');
ok(index.includes("res.setHeader('Cache-Control', 'no-store')"), 'resposta de API sem cache');
ok(index.includes('limiteDoWebhook.consumir'), '/webhook tem limite por IP');
ok(index.includes("res.setHeader('Retry-After'"), 'bloqueio informa Retry-After');

/* 6.4 Segundo fator no login */
ok(index.includes('segundoFatorExigido'), 'login chama o segundo fator');
ok(index.includes('precisaCodigo: true'), 'login avisa quando falta o código');
ok(index.includes('verificadorTotp.conferir'), 'código é conferido com trava de repetição');
ok(index.includes('TOTP_SEGREDO'), 'segredo do 2FA vem do ambiente');
ok(loginHtml.includes('id="codigo"'), 'tela de login tem o campo do código');
ok(loginJs.includes('dados.precisaCodigo'), 'tela mostra o campo só quando o servidor pede');
ok(loginJs.includes('corpo.codigo = codigo'), 'tela envia o código');
ok(fs.existsSync(path.join(raiz, 'gerar-2fa.js')), 'script gerador do segredo 2FA existe');

/* 6.5 Senha de exemplo no boot */
ok(index.includes('conferirSenhasDeExemplo'), 'boot confere senha de exemplo');
ok(index.includes('senhasDeExemploEmUso'), 'health mostra contas com senha de exemplo');

/* 6.6 XSS: mensagem do WhatsApp continua escapada nos dois painéis */
ok(app.includes('escaparHtml(msg.texto)'), 'painel do admin escapa o texto da mensagem');
ok(colaborador.includes('escaparHtml(msg.texto)'), 'painel do colaborador escapa o texto da mensagem');
ok(/function escaparHtml[\s\S]{0,400}&quot;/.test(app), 'escaparHtml cobre aspas (contexto de atributo)');

/* 6.7 O acesso de emergência do login não pode voltar */
ok(!/senha\s*===\s*['"]123456['"]/.test(index), 'nenhuma senha fixa comparada no login');
ok(index.includes('MENSAGEM_LOGIN_INVALIDO'), 'erro de login é uniforme (não enumera conta)');
ok(!index.includes("role: 'admin' : 'colaborador'"), 'papel nunca é decidido por fallback no login');

console.log(`test-painel-seguro: ${testes} verificações OK`);

