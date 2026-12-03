/* =========================================================
   QGC TEAM by JV - Testes da segurança do login
   Executar: node test-login-seguranca.js
   ========================================================= */

const assert = require('assert');
const seguranca = require('./login-seguranca');
const { gerarHash, verificarSenha } = require('./senha');

let testes = 0;

function senhaForte(senha, contexto, esperado, rotulo) {
    const resultado = seguranca.senhaAceitavel(senha, contexto);
    testes += 1;
    assert.strictEqual(resultado.ok, esperado, `${rotulo}: esperado ok=${esperado}, veio ${JSON.stringify(resultado)}`);
    if (!esperado) assert.ok(resultado.motivo, `${rotulo}: senha recusada precisa explicar o motivo`);
}

// --- política de senha ---------------------------------------------------
senhaForte('123456', {}, false, 'senha do seed antigo');
senhaForte('12345678', {}, false, 'sequência numérica comum');
senhaForte('abcdefgh', {}, false, 'sequência de letras');
senhaForte('aaaaaaaa', {}, false, 'mesmo caractere repetido');
senhaForte('curta', {}, false, 'abaixo do mínimo');
senhaForte('x'.repeat(seguranca.TAMANHO_MAXIMO + 1), {}, false, 'acima do teto (protege o scrypt)');
senhaForte('Admin Master', { email: 'admin@qgcteam.com', nome: 'Admin Master' }, true, 'senha decente');
senhaForte('admin@qgcteam.com', { email: 'admin@qgcteam.com' }, false, 'senha igual ao e-mail');
senhaForte('claudio', { email: 'colaborador@qgcteam.com', nome: 'Claudio' }, false, 'senha igual ao nome');
senhaForte('Qgc#Painel2026', {}, true, 'senha com símbolos');

// --- limitador de tentativas --------------------------------------------
let agora = 1000000; // relógio controlado, sem depender do tempo real
const limitador = seguranca.criarLimitadorDeTentativas({
    maxPorEmail: 3,
    maxPorIp: 5,
    janelaMs: 60000,
    bloqueioBaseMs: 10000,
    bloqueioMaxMs: 60000,
    limpezaMs: 0,
    agora: () => agora
});

const alvo = { email: 'Admin@QgcTeam.com', ip: '203.0.113.9' };
assert.deepStrictEqual(limitador.verificar(alvo), { liberado: true, esperarMs: 0 });
testes += 1;

for (let i = 0; i < 3; i += 1) limitador.registrarFalha(alvo);

const bloqueado = limitador.verificar(alvo);
assert.strictEqual(bloqueado.liberado, false, 'devia bloquear depois de 3 erros na mesma conta');
assert.ok(bloqueado.esperarMs > 0, 'bloqueio precisa informar quanto falta');
testes += 1;

// e-mail é comparado sem diferenciar maiúsculas
assert.strictEqual(limitador.verificar({ email: 'admin@qgcteam.com', ip: '198.51.100.1' }).liberado, false);
testes += 1;

// outro IP, outra conta: continua liberado
assert.strictEqual(limitador.verificar({ email: 'outro@qgcteam.com', ip: '198.51.100.7' }).liberado, true);
testes += 1;

// passou o tempo de bloqueio
agora += 11000;
assert.strictEqual(limitador.verificar(alvo).liberado, true, 'bloqueio deve expirar');
testes += 1;

// sucesso zera a conta daquele e-mail
limitador.registrarFalha({ email: 'vendedor@qgcteam.com', ip: '192.0.2.5' });
limitador.registrarFalha({ email: 'vendedor@qgcteam.com', ip: '192.0.2.5' });
limitador.registrarSucesso({ email: 'vendedor@qgcteam.com' });
limitador.registrarFalha({ email: 'vendedor@qgcteam.com', ip: '192.0.2.5' });
assert.strictEqual(limitador.verificar({ email: 'vendedor@qgcteam.com', ip: '192.0.2.5' }).liberado, true);
testes += 1;

// limite por IP (varrendo e-mails diferentes, o teto de 5 vale para o IP)
const ipVarredura = '203.0.113.200';
for (let i = 0; i < 5; i += 1) limitador.registrarFalha({ email: `conta${i}@qgcteam.com`, ip: ipVarredura });
assert.strictEqual(limitador.verificar({ email: 'qualquer@qgcteam.com', ip: ipVarredura }).liberado, false);
testes += 1;

// o contador do IP não é zerado por um login válido
limitador.registrarSucesso({ email: 'qualquer@qgcteam.com' });
assert.strictEqual(limitador.verificar({ email: 'novo@qgcteam.com', ip: ipVarredura }).liberado, false);
testes += 1;

// limpeza não explode e mantém o mapa pequeno
const mapa = seguranca.criarLimitadorDeTentativas({ limpezaMs: 0, agora: () => agora });
for (let i = 0; i < 50; i += 1) mapa.registrarFalha({ email: `lixo${i}@x.com`, ip: `10.0.0.${i % 250}` });
mapa.limpar();
assert.ok(mapa.estatisticas().emails <= 50);
testes += 1;

// --- tempo constante quando o e-mail não existe -------------------------
assert.strictEqual(seguranca.consumirTempoDeHash('qualquer coisa'), false);
testes += 1;

const inicio = process.hrtime.bigint();
seguranca.consumirTempoDeHash('qualquer coisa');
const decorridoMs = Number(process.hrtime.bigint() - inicio) / 1e6;
assert.ok(decorridoMs >= 1, `o hash falso precisa custar tempo de scrypt (levou ${decorridoMs.toFixed(2)} ms)`);
testes += 1;

// --- IP do cliente ------------------------------------------------------
assert.strictEqual(seguranca.ipDoCliente({ ip: '::ffff:203.0.113.7' }), '203.0.113.7');
assert.strictEqual(seguranca.ipDoCliente({ ip: '198.51.100.4' }), '198.51.100.4');
assert.strictEqual(seguranca.ipDoCliente({}), 'desconhecido');
testes += 3;

// --- checagem de origem (CSRF) -----------------------------------------
const host = 'webhook-wati.onrender.com';
assert.strictEqual(seguranca.origemPermitida({ method: 'GET', headers: {} }), true);
assert.strictEqual(seguranca.origemPermitida({ method: 'POST', headers: { origin: `https://${host}`, host } }), true);
assert.strictEqual(seguranca.origemPermitida({ method: 'POST', headers: { origin: 'https://site-malicioso.com', host } }), false);
assert.strictEqual(seguranca.origemPermitida({ method: 'POST', headers: { 'sec-fetch-site': 'cross-site', host } }), false);
assert.strictEqual(seguranca.origemPermitida({ method: 'POST', headers: { 'sec-fetch-site': 'same-origin', host } }), true);
// script (curl/webhook) não manda Origin: não pode ser tratado como CSRF
assert.strictEqual(seguranca.origemPermitida({ method: 'POST', headers: { host } }), true);
testes += 6;

// --- origem atrás de proxy / domínio próprio -----------------------------
// porta no Origin e Host sem porta (ou o contrário) é o mesmo host
assert.strictEqual(
    seguranca.origemPermitida({ method: 'POST', headers: { origin: `https://${host}:443`, host } }),
    true
);
assert.strictEqual(
    seguranca.origemPermitida({ method: 'POST', headers: { origin: `https://${host}`, host: `${host}:10000` } }),
    true
);
// same-site (www, subdomínio do mesmo domínio) do próprio host passa
assert.strictEqual(
    seguranca.origemPermitida({ method: 'POST', headers: { origin: `https://${host}`, host, 'sec-fetch-site': 'same-site' } }),
    true
);
// same-site de outro host continua barrado
assert.strictEqual(
    seguranca.origemPermitida({ method: 'POST', headers: { origin: 'https://outro.onrender.com', host, 'sec-fetch-site': 'same-site' } }),
    false
);
// domínio próprio encaminhado pelo proxy do Render
assert.strictEqual(
    seguranca.origemPermitida({
        method: 'POST',
        headers: { origin: 'https://painel.qgcteam.com.br', host: 'interno:10000', 'x-forwarded-host': 'painel.qgcteam.com.br' }
    }),
    true
);
// "Origin: null" sem marca de same-origin (iframe sandbox / página local): recusa
assert.strictEqual(seguranca.origemPermitida({ method: 'POST', headers: { origin: 'null', host } }), false);
// WebView de app / proxy de antivírus manda "Origin: null" mas o navegador
// classifica a requisição como same-origin: é a nossa própria página
assert.strictEqual(
    seguranca.origemPermitida({ method: 'POST', headers: { origin: 'null', host, 'sec-fetch-site': 'same-origin' } }),
    true
);
assert.strictEqual(
    seguranca.origemPermitida({ method: 'POST', headers: { origin: 'NULL', host, 'sec-fetch-site': 'same-origin' } }),
    true
);
assert.strictEqual(
    seguranca.origemPermitida({ method: 'POST', headers: { origin: 'null', host, 'sec-fetch-site': 'cross-site' } }),
    false
);
assert.strictEqual(
    seguranca.origemPermitida({ method: 'POST', headers: { origin: 'null', host, 'sec-fetch-site': 'same-site' } }),
    false
);
testes += 10;

// --- diagnóstico da recusa ----------------------------------------------
const detalhe = seguranca.descreverOrigem({
    method: 'POST',
    headers: { origin: 'https://site-malicioso.com', host, 'x-forwarded-host': 'painel.qgcteam.com.br' }
});
assert.ok(detalhe.indexOf('origin=https://site-malicioso.com') >= 0, 'detalhe mostra o Origin recebido');
assert.ok(detalhe.indexOf(`host=${host}`) >= 0, 'detalhe mostra o Host recebido');
assert.ok(detalhe.indexOf('x-forwarded-host=painel.qgcteam.com.br') >= 0, 'detalhe mostra o host do proxy');
assert.ok(
    detalhe.indexOf('hosts-aceitos=') >= 0 && detalhe.indexOf(host) >= 0,
    'detalhe lista os hosts aceitos'
);
testes += 4;

// --- senha.js -----------------------------------------------------------
const hash = gerarHash('Qgc#Painel2026');
assert.strictEqual(verificarSenha('Qgc#Painel2026', hash), true);
assert.strictEqual(verificarSenha('errada', hash), false);
testes += 2;

// senha legada em texto puro continua entrando (importação antiga)
assert.strictEqual(verificarSenha('senhaantiga', 'senhaantiga'), true);
assert.strictEqual(verificarSenha('outra', 'senhaantiga'), false);
testes += 2;

// --- sessão -------------------------------------------------------------
assert.strictEqual(seguranca.DURACAO_SESSAO, '8h');
testes += 1;

console.log(`OK - ${testes} verificações de segurança do login passaram.`);

