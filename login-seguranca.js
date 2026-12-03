/* =========================================================
   QGC TEAM by JV - Segurança do login
   ---------------------------------------------------------
   Peças usadas pelo POST /api/login, sem dependência nova
   (o package.json é intencionalmente magro):

   - limitador de tentativas por e-mail e por IP;
   - limitador de requisições por IP (webhook e /api);
   - política de senha (NIST 800-63B simplificada);
   - impressão digital da senha (mata sessão ao trocar senha,
     desativar ou mudar o papel do usuário);
   - segundo fator TOTP (RFC 6238) para o login do admin;
   - IP real atrás do proxy do Render;
   - checagem de origem (CSRF) para métodos que alteram dados.

   O limitador vive na memória do processo, igual ao controle
   de presença do painel: o serviço roda em UMA instância no
   Render. Se um dia houver mais de uma, o contador precisa ir
   para o Postgres (anotado no SEGURANCA.md).
   ========================================================= */

'use strict';

const crypto = require('crypto');
const { gerarHash, verificarSenha } = require('./senha');

const TAMANHO_MINIMO = 8;
const TAMANHO_MAXIMO = 128;
const DURACAO_SESSAO = '8h';

/* Lista curta de senhas que aparecem em todo vazamento. Serve para barrar o
   seed antigo (`123456`) e o que o pessoal digita por hábito - a checagem
   contra base grande de vazamento exigiria rede e ficou fora de propósito. */
const SENHAS_COMUNS = new Set([
    '123456', '1234567', '12345678', '123456789', '1234567890', '0123456789',
    'senha', 'senha123', 'senha1234', 'password', 'password1', 'password123',
    'qwerty', 'qwerty123', 'abc123', 'abc12345', 'admin', 'admin123',
    'administrador', 'colaborador', 'vendedor', 'whatsapp', 'wati123',
    'qgc123', 'qgcteam', 'qgcteam123', 'iloveyou', 'mudar123', 'trocar123',
    '00000000', '11111111', '88888888', '1q2w3e4r', 'asdfghjk', 'zxcvbnm'
]);

function normalizar(valor) {
    if (valor === null || valor === undefined) return '';
    return String(valor).trim().toLowerCase();
}

/* Sequência pura do teclado/alfabeto (`abcdefgh`, `87654321`) conta como fraca. */
function ehSequencia(valor) {
    if (valor.length < 4) return false;

    let crescente = true;
    let decrescente = true;

    for (let i = 1; i < valor.length; i += 1) {
        const passo = valor.charCodeAt(i) - valor.charCodeAt(i - 1);
        if (passo !== 1) crescente = false;
        if (passo !== -1) decrescente = false;
        if (!crescente && !decrescente) return false;
    }

    return crescente || decrescente;
}

/* Mesmo caractere repetido (`aaaaaaaa`). */
function ehRepeticao(valor) {
    return valor.length >= 4 && /^(.)\1+$/.test(valor);
}

function senhaAceitavel(senha, contexto) {
    const ctx = contexto || {};
    const valor = senha === null || senha === undefined ? '' : String(senha);
    const minuscula = valor.toLowerCase();

    if (valor.length < TAMANHO_MINIMO) {
        return { ok: false, motivo: `A senha precisa ter pelo menos ${TAMANHO_MINIMO} caracteres.` };
    }

    /* Teto de tamanho: o scrypt custa CPU proporcional à entrada, então uma
       senha de 1 MB viraria negação de serviço barata. */
    if (valor.length > TAMANHO_MAXIMO) {
        return { ok: false, motivo: `A senha pode ter no máximo ${TAMANHO_MAXIMO} caracteres.` };
    }

    if (SENHAS_COMUNS.has(minuscula)) {
        return { ok: false, motivo: 'Essa senha é muito comum. Escolha uma senha diferente.' };
    }

    if (ehRepeticao(valor) || ehSequencia(minuscula)) {
        return { ok: false, motivo: 'Evite sequências ou letras repetidas (ex.: 11111111, abcdefgh).' };
    }

    /* Senha igual ao próprio e-mail/login é o primeiro palpite de qualquer
       ataque de força bruta direcionado. */
    const email = normalizar(ctx.email);
    const nome = normalizar(ctx.nome).replace(/\s+/g, '');
    const apelidos = [email, email ? email.split('@')[0] : '', nome].filter(Boolean);

    for (const apelido of apelidos) {
        if (apelido.length >= 4 && minuscula === apelido) {
            return { ok: false, motivo: 'A senha não pode ser igual ao e-mail ou ao nome do usuário.' };
        }
    }

    return { ok: true, motivo: '' };
}

function criarLimitadorDeTentativas(opcoes) {
    const cfg = Object.assign({
        maxPorEmail: 5,                        // 5 erros na mesma conta
        maxPorIp: 25,                          // teto mais folgado: IP compartilhado (escritório/VPN)
        janelaMs: 15 * 60 * 1000,              // a contagem zera após 15 min sem novos erros
        bloqueioBaseMs: 60 * 1000,             // 1 min no primeiro estouro...
        bloqueioMaxMs: 60 * 60 * 1000,         // ...dobrando até 1 h
        limpezaMs: 10 * 60 * 1000,
        maxChaves: 5000,
        agora: null
    }, opcoes || {});

    const relogio = typeof cfg.agora === 'function' ? cfg.agora : () => Date.now();
    const porEmail = new Map();
    const porIp = new Map();

    function entradaNova() {
        const agora = relogio();
        return { falhas: 0, inicio: agora, ultima: agora, bloqueadoAte: 0 };
    }

    /* Devolve a entrada só se ela ainda vale (dentro da janela ou bloqueada). */
    function entradaAtiva(entrada) {
        if (!entrada) return null;

        const agora = relogio();
        if (entrada.bloqueadoAte > agora) return entrada;
        if (agora - entrada.inicio <= cfg.janelaMs) return entrada;

        return null;
    }

    function esperaDe(entrada) {
        if (!entrada) return 0;
        const restante = entrada.bloqueadoAte - relogio();
        return restante > 0 ? restante : 0;
    }

    function anotarFalha(mapa, chave, limite) {
        if (!chave) return 0;

        let entrada = entradaAtiva(mapa.get(chave));
        if (!entrada) {
            entrada = entradaNova();
            mapa.set(chave, entrada);
        }

        entrada.falhas += 1;
        entrada.ultima = relogio();

        if (entrada.falhas >= limite) {
            const excedente = entrada.falhas - limite;
            const espera = Math.min(cfg.bloqueioBaseMs * Math.pow(2, excedente), cfg.bloqueioMaxMs);
            entrada.bloqueadoAte = entrada.ultima + espera;
        }

        return esperaDe(entrada);
    }

    function verificar(alvo) {
        const email = normalizar(alvo && alvo.email);
        const ip = normalizar(alvo && alvo.ip);

        const bloqueioEmail = esperaDe(entradaAtiva(porEmail.get(email)));
        const bloqueioIp = esperaDe(entradaAtiva(porIp.get(ip)));
        const esperarMs = Math.max(bloqueioEmail, bloqueioIp);

        return { liberado: esperarMs === 0, esperarMs };
    }

    function registrarFalha(alvo) {
        const email = normalizar(alvo && alvo.email);
        const ip = normalizar(alvo && alvo.ip);

        const bloqueioEmail = anotarFalha(porEmail, email, cfg.maxPorEmail);
        const bloqueioIp = anotarFalha(porIp, ip, cfg.maxPorIp);

        return { bloqueadoMs: Math.max(bloqueioEmail, bloqueioIp) };
    }

    /* Login certo zera a conta daquele e-mail. O contador do IP fica: quem
       tem uma senha válida não deve conseguir limpar o rastro de 200 erros. */
    function registrarSucesso(alvo) {
        const email = normalizar(alvo && alvo.email);
        if (email) porEmail.delete(email);
    }

    function limpar() {
        for (const mapa of [porEmail, porIp]) {
            for (const [chave, entrada] of mapa) {
                if (!entradaAtiva(entrada)) mapa.delete(chave);
            }
        }

        /* Rede de segurança contra memória crescendo sem limite (varredura
           trocando o cabeçalho do e-mail a cada requisição). */
        for (const mapa of [porEmail, porIp]) {
            if (mapa.size <= cfg.maxChaves) continue;

            const sobra = mapa.size - cfg.maxChaves;
            let removidos = 0;
            for (const chave of mapa.keys()) {
                mapa.delete(chave);
                removidos += 1;
                if (removidos >= sobra) break;
            }
        }
    }

    let timer = null;
    if (cfg.limpezaMs > 0) {
        timer = setInterval(limpar, cfg.limpezaMs);
        if (typeof timer.unref === 'function') timer.unref();
    }

    return {
        verificar,
        registrarFalha,
        registrarSucesso,
        limpar,
        parar() { if (timer) clearInterval(timer); },
        estatisticas() { return { emails: porEmail.size, ips: porIp.size }; }
    };
}

/* Hash descartável, gerado uma vez no boot. Serve para gastar o mesmo tempo
   de scrypt quando o e-mail NÃO existe - sem isso, resposta em 2 ms = conta
   inexistente e resposta em 90 ms = conta existente (enumeração por tempo). */
const HASH_FALSO = gerarHash(crypto.randomBytes(16).toString('hex'));

function consumirTempoDeHash(senha) {
    try {
        verificarSenha(String(senha === null || senha === undefined ? '' : senha), HASH_FALSO);
    } catch (erro) {
        /* o resultado é sempre falso; aqui só importa o custo do scrypt */
    }

    return false;
}

function ipDoCliente(req) {
    if (!req) return 'desconhecido';

    const bruto = req.ip || (req.socket && req.socket.remoteAddress) || '';
    return String(bruto).replace(/^::ffff:/, '') || 'desconhecido';
}

function descreverAgente(req) {
    const ua = req && req.headers ? req.headers['user-agent'] : '';
    return String(ua || 'sem user-agent').slice(0, 180);
}

/* Hosts que o app reconhece como ele mesmo: o Host da requisição, o que o proxy
   do Render encaminha (x-forwarded-host) e a URL pública do ambiente. A
   comparação é só pelo host - sem protocolo e sem porta - porque atrás do proxy
   o navegador pode mandar `Origin: https://host:443` enquanto o Host chega sem
   a porta (ou o contrário). Domínio próprio apontado para o Render entra por
   APP_URL/PUBLIC_URL/PANEL_URL/RENDER_EXTERNAL_URL, então ele também confere. */
function hostsConhecidos(req) {
    const hosts = new Set();
    const cabecalhos = (req && req.headers) || {};

    const adicionar = (valor) => {
        String(valor === null || valor === undefined ? '' : valor)
            .split(',')
            .map((pedaco) => pedaco.trim())
            .filter(Boolean)
            .forEach((item) => {
                try {
                    const alvo = new URL(item.includes('://') ? item : 'http://' + item);
                    if (alvo.hostname) hosts.add(alvo.hostname.toLowerCase());
                } catch (erro) {
                    const limpo = item.replace(/:\d+$/, '').toLowerCase();
                    if (limpo) hosts.add(limpo);
                }
            });
    };

    adicionar(cabecalhos.host);
    adicionar(cabecalhos['x-forwarded-host']);
    adicionar(process.env.APP_URL);
    adicionar(process.env.PUBLIC_URL);
    adicionar(process.env.PANEL_URL);
    adicionar(process.env.RENDER_EXTERNAL_URL);

    return hosts;
}

/* CSRF: navegador manda Sec-Fetch-Site (Chrome/Edge/Firefox/Safari atuais) e
   Origin em POST cross-site. Requisição sem esses cabeçalhos vem de script
   (curl, webhook da Wati) e não carrega cookie de outro site. */
function origemPermitida(req) {
    const metodo = String((req && req.method) || 'GET').toUpperCase();
    if (metodo === 'GET' || metodo === 'HEAD' || metodo === 'OPTIONS') return true;

    const cabecalhos = (req && req.headers) || {};

    /* cross-site é recusado direto. same-site não é ataque por si só (pode ser
       o www do próprio domínio ou um proxy): cai na conferência de host. */
    const fetchSite = String(cabecalhos['sec-fetch-site'] || '').toLowerCase();
    if (fetchSite === 'cross-site') return false;

    const origem = String(cabecalhos.origin || '').trim();
    if (!origem) return true;

    /* `Origin: null` com Sec-Fetch-Site same-origin é o que aparece quando a
       página roda num contexto de origem opaca - WebView de app (WhatsApp,
       Instagram, Facebook), extensão que reescreve cabeçalho ou antivírus com
       proxy HTTPS. O Sec-Fetch-Site é calculado pelo navegador e o JavaScript
       da página não consegue forjar, então ele ainda diz a verdade: a
       requisição saiu da nossa própria página. Site invasor chega como
       cross-site (barrado acima) e iframe em sandbox também vira cross-site,
       por isso liberar só esse par não abre CSRF. */
    if (origem.toLowerCase() === 'null') return fetchSite === 'same-origin';

    try {
        const alvo = new URL(origem);
        const hostDaOrigem = String(alvo.hostname || '').toLowerCase();
        return Boolean(hostDaOrigem) && hostsConhecidos(req).has(hostDaOrigem);
    } catch (erro) {
        return false;   // Origin com valor inválido
    }
}

/* Uma linha explicando por que a requisição foi recusada (log/retorno do erro).
   Serve para descobrir, em produção, se o problema é proxy, domínio ou aba
   antiga - sem expor cookie, token ou IP. */
function descreverOrigem(req) {
    const cabecalhos = (req && req.headers) || {};
    const hosts = Array.from(hostsConhecidos(req));

    return 'metodo=' + String((req && req.method) || 'GET')
        + ' origin=' + (cabecalhos.origin || '(nenhum)')
        + ' host=' + (cabecalhos.host || '(nenhum)')
        + ' x-forwarded-host=' + (cabecalhos['x-forwarded-host'] || '(nenhum)')
        + ' sec-fetch-site=' + (cabecalhos['sec-fetch-site'] || '(nenhum)')
        + ' hosts-aceitos=' + (hosts.length ? hosts.join(',') : '(nenhum)');
}

/* =========================================================
   IMPRESSÃO DA SENHA (revogação de sessão de verdade)
   ---------------------------------------------------------
   O token carrega um resumo do hash da senha no momento do
   login. Trocou a senha, desativou o usuário ou mudou o papel?
   A impressão não bate e a sessão morre na requisição seguinte.
   Fica no banco (dentro do próprio hash), então vale mesmo
   depois de reiniciar o Render - diferente da lista de
   revogados do logout, que é só memória.
   ========================================================= */
function impressaoDaSenha(hashDaSenha) {
    if (!hashDaSenha) return '';

    const valor = String(hashDaSenha);

    /* Senha antiga em texto puro não vai para o token: 64 bits do SHA-256 dela
       seriam força bruta viável para senha curta. A marca fixa já resolve o que
       interessa - detectar a troca, que regrava a senha em scrypt. */
    if (!valor.startsWith('scrypt$')) return 'legado';

    return crypto.createHash('sha256').update(valor).digest('hex').slice(0, 16);
}

/* =========================================================
   LIMITADOR DE REQUISIÇÕES (janela fixa, por IP)
   ---------------------------------------------------------
   Protege o que não tem login (webhook) e evita rajada em
   /api (varredura de contatos, tentativa de esgotar o pool).
   ========================================================= */
function criarLimitadorDeRequisicoes(opcoes) {
    const cfg = Object.assign({
        janelaMs: 60 * 1000,
        maximo: 300,
        maxChaves: 5000,
        limpezaMs: 5 * 60 * 1000,
        agora: null
    }, opcoes || {});

    const relogio = typeof cfg.agora === 'function' ? cfg.agora : () => Date.now();
    const baldes = new Map();

    function consumir(chave) {
        const id = normalizar(chave) || 'desconhecido';
        const agora = relogio();

        let balde = baldes.get(id);
        if (!balde || agora - balde.inicio >= cfg.janelaMs) {
            balde = { inicio: agora, contagem: 0 };
            baldes.set(id, balde);
        }

        balde.contagem += 1;

        const estourou = balde.contagem > cfg.maximo;
        return {
            liberado: !estourou,
            restante: Math.max(0, cfg.maximo - balde.contagem),
            esperarMs: estourou ? Math.max(1, cfg.janelaMs - (agora - balde.inicio)) : 0,
            limite: cfg.maximo,
            janelaMs: cfg.janelaMs
        };
    }

    function limpar() {
        const agora = relogio();
        for (const [chave, balde] of baldes) {
            if (agora - balde.inicio >= cfg.janelaMs) baldes.delete(chave);
        }

        if (baldes.size > cfg.maxChaves) {
            const sobra = baldes.size - cfg.maxChaves;
            let removidos = 0;
            for (const chave of baldes.keys()) {
                baldes.delete(chave);
                removidos += 1;
                if (removidos >= sobra) break;
            }
        }
    }

    let timer = null;
    if (cfg.limpezaMs > 0) {
        timer = setInterval(limpar, cfg.limpezaMs);
        if (typeof timer.unref === 'function') timer.unref();
    }

    return {
        consumir,
        limpar,
        parar() { if (timer) clearInterval(timer); },
        estatisticas() { return { chaves: baldes.size, maximo: cfg.maximo, janelaMs: cfg.janelaMs }; }
    };
}

/* =========================================================
   SEGUNDO FATOR (TOTP - RFC 6238, compatível com Google
   Authenticator, Authy, 1Password, Microsoft Authenticator)
   ---------------------------------------------------------
   Sem dependência nova: HMAC-SHA1 feito com o crypto do Node.
   O segredo fica em variável de ambiente (TOTP_SEGREDO), então
   não precisa de coluna nova no banco nem de tela de cadastro.
   ========================================================= */
const BASE32_ALFABETO = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decodificar(texto) {
    const limpo = String(texto || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
    if (!limpo) return Buffer.alloc(0);

    let bits = 0;
    let acumulado = 0;
    const saida = [];

    for (const caractere of limpo) {
        acumulado = (acumulado << 5) | BASE32_ALFABETO.indexOf(caractere);
        bits += 5;

        if (bits >= 8) {
            saida.push((acumulado >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }

    return Buffer.from(saida);
}

function base32Codificar(buffer) {
    let bits = 0;
    let acumulado = 0;
    let saida = '';

    for (const byte of buffer) {
        acumulado = (acumulado << 8) | byte;
        bits += 8;

        while (bits >= 5) {
            saida += BASE32_ALFABETO[(acumulado >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }

    if (bits > 0) saida += BASE32_ALFABETO[(acumulado << (5 - bits)) & 31];

    return saida;
}

function gerarSegredoTotp(bytes) {
    return base32Codificar(crypto.randomBytes(bytes || 20));
}

/* Comparação que não vaza o tempo de resposta (mesma ideia do senha.js). */
function iguaisEmTempoConstante(a, b) {
    const esquerda = Buffer.from(String(a), 'utf8');
    const direita = Buffer.from(String(b), 'utf8');
    if (esquerda.length !== direita.length) return false;
    return crypto.timingSafeEqual(esquerda, direita);
}

function codigoTotp(segredoBase32, quandoMs, opcoes) {
    const cfg = Object.assign({ passoMs: 30 * 1000, digitos: 6 }, opcoes || {});
    const chave = base32Decodificar(segredoBase32);
    if (!chave.length) return '';

    const contador = Math.floor(Number(quandoMs || Date.now()) / cfg.passoMs);
    const mensagem = Buffer.alloc(8);
    mensagem.writeUInt32BE(Math.floor(contador / 0x100000000), 0);
    mensagem.writeUInt32BE(contador % 0x100000000, 4);

    const hmac = crypto.createHmac('sha1', chave).update(mensagem).digest();
    const deslocamento = hmac[hmac.length - 1] & 0x0f;
    const binario = ((hmac[deslocamento] & 0x7f) << 24)
        | (hmac[deslocamento + 1] << 16)
        | (hmac[deslocamento + 2] << 8)
        | hmac[deslocamento + 3];

    return String(binario % Math.pow(10, cfg.digitos)).padStart(cfg.digitos, '0');
}

function verificarCodigoTotp(segredoBase32, codigo, opcoes) {
    const cfg = Object.assign({ janela: 1, passoMs: 30 * 1000, digitos: 6, agora: null }, opcoes || {});
    const relogio = typeof cfg.agora === 'function' ? cfg.agora : () => Number(cfg.agora || Date.now());

    const limpo = String(codigo || '').replace(/\D/g, '');
    if (limpo.length !== cfg.digitos) return { ok: false, contador: 0 };
    if (!base32Decodificar(segredoBase32).length) return { ok: false, contador: 0 };

    const base = Math.floor(relogio() / cfg.passoMs);

    /* ±1 passo tolera relógio do celular até 30s adiantado/atrasado. */
    for (let deslocamento = -cfg.janela; deslocamento <= cfg.janela; deslocamento += 1) {
        const contador = base + deslocamento;
        const esperado = codigoTotp(segredoBase32, contador * cfg.passoMs, cfg);
        if (iguaisEmTempoConstante(esperado, limpo)) return { ok: true, contador };
    }

    return { ok: false, contador: 0 };
}

/* Guarda o último passo aceito por usuário: o mesmo código não entra duas
   vezes (a janela de 30s dá tempo de reaproveitar um código visto na tela). */
function criarVerificadorTotp(opcoes) {
    const cfg = Object.assign({ janela: 1, passoMs: 30 * 1000, digitos: 6, agora: null }, opcoes || {});
    const ultimoPasso = new Map();

    function conferir(email, segredo, codigo) {
        const chave = normalizar(email);
        const resultado = verificarCodigoTotp(segredo, codigo, cfg);
        if (!resultado.ok) return resultado;

        const anterior = ultimoPasso.get(chave);
        if (anterior !== undefined && resultado.contador <= anterior) {
            return { ok: false, contador: resultado.contador, repetido: true };
        }

        ultimoPasso.set(chave, resultado.contador);
        return resultado;
    }

    return {
        conferir,
        esquecer(email) { ultimoPasso.delete(normalizar(email)); },
        tamanho() { return ultimoPasso.size; }
    };
}

function urlOtpauth(dados) {
    const cfg = dados || {};
    const emissor = cfg.emissor || 'QGC TEAM';
    const rotulo = encodeURIComponent(`${emissor}:${cfg.email || ''}`);
    const parametros = new URLSearchParams({
        secret: String(cfg.segredo || ''),
        issuer: emissor,
        algorithm: 'SHA1',
        digits: '6',
        period: '30'
    });

    return `otpauth://totp/${rotulo}?${parametros.toString()}`;
}

module.exports = {
    TAMANHO_MINIMO,
    TAMANHO_MAXIMO,
    DURACAO_SESSAO,
    senhaAceitavel,
    criarLimitadorDeTentativas,
    criarLimitadorDeRequisicoes,
    consumirTempoDeHash,
    impressaoDaSenha,
    gerarSegredoTotp,
    codigoTotp,
    verificarCodigoTotp,
    criarVerificadorTotp,
    urlOtpauth,
    base32Codificar,
    base32Decodificar,
    ipDoCliente,
    descreverAgente,
    origemPermitida,
    hostsConhecidos,
    descreverOrigem
};
