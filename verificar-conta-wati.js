#!/usr/bin/env node
/* =========================================================
   QGC TEAM by JV - Conferir a conta da Wati
   ---------------------------------------------------------
   Antes de trocar as variáveis no Render (ver TROCA-CONTA-WATI.md),
   mostra a qual conta um token pertence, usando as MESMAS chamadas
   do painel (Canais -> Testar conexão, templates e broadcasts):

     node verificar-conta-wati.js          # lê .env / ambiente
     node verificar-conta-wati.js --token=eyJ... --endpoint=https://live-mt-server.wati.io/5511999999999
     node verificar-conta-wati.js --token=... --host=... --tenant=... --numero=...
     node verificar-conta-wati.js --json   # saída para colar em outro chat

   Não grava nada e nunca imprime o token inteiro: só o começo, o fim e
   o tamanho. Tempo limite de 20s por chamada, igual ao servidor.
   ========================================================= */

'use strict';

const fs = require('fs');
const path = require('path');

const TEMPO_LIMITE_MS = 20000;
const HOST_PADRAO = 'https://live-mt-server.wati.io';

function lerArgs(argv) {
    const args = { json: false, ajuda: false };

    for (let i = 0; i < argv.length; i += 1) {
        const item = String(argv[i] || '');
        if (!item.startsWith('--')) continue;

        const igual = item.indexOf('=');

        if (igual > -1) {
            args[item.slice(2, igual).toLowerCase()] = item.slice(igual + 1);
            continue;
        }

        const chave = item.slice(2).toLowerCase();
        const proximo = argv[i + 1];

        if (chave === 'json' || chave === 'help') {
            args[chave === 'help' ? 'ajuda' : chave] = true;
            continue;
        }

        if (proximo && !String(proximo).startsWith('--')) {
            args[chave] = String(proximo);
            i += 1;
        } else {
            args[chave] = '';
        }
    }

    return args;
}

/* Só as chaves WATI_* do .env: o arquivo também tem DATABASE_URL e
   outros segredos que não interessam aqui. */
function lerEnv(arquivo) {
    const mapa = {};

    try {
        const texto = fs.readFileSync(arquivo, 'utf8');

        texto.split(/\r?\n/).forEach((linha) => {
            const limpa = linha.trim();
            if (!limpa || limpa.startsWith('#')) return;

            const igual = limpa.indexOf('=');
            if (igual < 1) return;

            const chave = limpa.slice(0, igual).trim();
            if (!/^WATI_/i.test(chave)) return;

            let valor = limpa.slice(igual + 1).trim();
            const entreAspas = (valor.startsWith('"') && valor.endsWith('"'))
                || (valor.startsWith("'") && valor.endsWith("'"));
            if (entreAspas && valor.length > 1) valor = valor.slice(1, -1);

            mapa[chave] = valor;
        });
    } catch (erro) {
        /* sem .env: segue com as variáveis do ambiente */
    }

    return mapa;
}

function mascarar(token) {
    const texto = String(token || '');
    if (!texto) return '(vazio)';
    if (texto.length <= 12) return texto.slice(0, 2) + '...' + texto.slice(-2);
    return texto.slice(0, 8) + '...' + texto.slice(-4) + ' (' + texto.length + ' caracteres)';
}

function limparUrl(valor) {
    return String(valor || '').trim().replace(/\/+$/, '');
}

/* Aceita o endpoint inteiro (`https://servidor/5511999999999`) e separa
   em host + tenant, que é o formato das variáveis do Render. */
function separarEndpoint(valor) {
    const texto = limparUrl(valor);
    if (!texto) return { host: '', tenant: '' };

    try {
        const url = new URL(texto.includes('://') ? texto : 'https://' + texto);
        const partes = url.pathname.split('/').filter(Boolean);
        return { host: url.protocol + '//' + url.host, tenant: partes.length ? partes[0] : '' };
    } catch (erro) {
        return { host: texto, tenant: '' };
    }
}

async function chamar(base, caminho, token) {
    const inicio = Date.now();
    const controle = new AbortController();
    const limite = setTimeout(() => controle.abort(), TEMPO_LIMITE_MS);

    try {
        const resposta = await fetch(base + caminho, {
            headers: { Authorization: 'Bearer ' + token },
            signal: controle.signal
        });
        const texto = await resposta.text();
        const tempoMs = Date.now() - inicio;

        let dados = null;
        try { dados = texto ? JSON.parse(texto) : null; } catch (erro) { dados = null; }

        return { ok: resposta.ok, status: resposta.status, tempoMs, dados, bruto: texto.slice(0, 200) };
    } catch (erro) {
        return {
            ok: false,
            status: 0,
            tempoMs: Date.now() - inicio,
            dados: null,
            bruto: erro.name === 'AbortError' ? 'tempo esgotado (' + (TEMPO_LIMITE_MS / 1000) + 's)' : erro.message
        };
    } finally {
        clearTimeout(limite);
    }
}

/* A Wati muda o nome da lista conforme o endpoint; pega o primeiro total
   que aparecer e, se não achar, conta o primeiro array de objetos. */
function totalDe(dados) {
    if (!dados || typeof dados !== 'object') return null;

    const chaves = ['total', 'total_count', 'totalCount', 'count', 'totalItems'];
    for (let i = 0; i < chaves.length; i += 1) {
        if (typeof dados[chaves[i]] === 'number') return dados[chaves[i]];
    }

    const listas = ['messageTemplates', 'broadcasts', 'broadcast_list', 'contact_list', 'contacts', 'data', 'items'];
    for (let i = 0; i < listas.length; i += 1) {
        if (Array.isArray(dados[listas[i]])) return dados[listas[i]].length;
    }

    return null;
}

function textoDoErro(resultado) {
    const dados = resultado && resultado.dados;

    if (dados && typeof dados === 'object') {
        const mensagem = dados.message || dados.error || dados.info;
        if (typeof mensagem === 'string' && mensagem.trim()) return mensagem.trim();
    }

    return (resultado && resultado.bruto) || 'sem detalhe';
}

async function principal() {
    const args = lerArgs(process.argv.slice(2));

    if (args.ajuda) {
        console.log('Uso: node verificar-conta-wati.js [--token=...] [--endpoint=... | --host=... --tenant=...] [--numero=...] [--json]');
        console.log('');
        console.log('  --token     token da API (padrão: WATI_TOKEN do .env/ambiente)');
        console.log('  --endpoint  URL completa da API, ex.: https://live-mt-server.wati.io/5511999999999');
        console.log('  --host      servidor, ex.: https://live-mt-server.wati.io');
        console.log('  --tenant    id da conta no fim da URL (padrão: o número)');
        console.log('  --numero    WhatsApp conectado, só dígitos (padrão: WATI_NUMERO)');
        console.log('  --json      imprime o resultado em JSON');
        return 0;
    }

    const env = Object.assign(lerEnv(path.join(__dirname, '.env')), process.env);
    const doEndpoint = separarEndpoint(args.endpoint || args.url || '');

    const token = String(args.token || env.WATI_TOKEN || '').trim();
    const numero = String(args.numero || env.WATI_NUMERO || '').trim();
    const host = limparUrl(args.host || doEndpoint.host || env.WATI_HOST || HOST_PADRAO);
    const tenant = String(args.tenant || doEndpoint.tenant || env.WATI_TENANT || numero).trim();

    const problema = !token
        ? 'Informe o token: --token=... (ou WATI_TOKEN no ambiente/.env).'
        : (!tenant ? 'Informe o tenant: --tenant=... ou --endpoint=https://servidor/tenant.' : '');

    if (problema) {
        console.error('Faltou dado. ' + problema);
        console.error('Uso: node verificar-conta-wati.js --token=... --endpoint=https://live-mt-server.wati.io/5511999999999');
        return 2;
    }

    const base = host + '/' + tenant;
    const conexao = await chamar(base, '/api/v1/getContacts?pageSize=1', token);
    const templates = await chamar(base, '/api/ext/v3/messageTemplates?page_number=1&page_size=1', token);
    const broadcasts = await chamar(base, '/api/ext/v3/broadcasts?page_number=1&page_size=1', token);

    const resumo = {
        host,
        tenant,
        numero: numero || null,
        token: mascarar(token),
        conexao: {
            ok: conexao.ok,
            status: conexao.status,
            tempoMs: conexao.tempoMs,
            erro: conexao.ok ? null : textoDoErro(conexao)
        },
        templates: {
            ok: templates.ok,
            status: templates.status,
            total: totalDe(templates.dados),
            erro: templates.ok ? null : textoDoErro(templates)
        },
        broadcasts: {
            ok: broadcasts.ok,
            status: broadcasts.status,
            total: totalDe(broadcasts.dados),
            erro: broadcasts.ok ? null : textoDoErro(broadcasts)
        }
    };

    resumo.avisos = [];

    if (numero && tenant !== numero) {
        resumo.avisos.push('tenant (' + tenant + ') diferente do número conectado (' + numero + '): confirme qual é o certo.');
    }
    if (resumo.numero === null) {
        resumo.avisos.push('Número conectado não informado: preencha WATI_NUMERO com o WhatsApp da conta.');
    }
    if (!conexao.ok && (conexao.status === 401 || conexao.status === 403)) {
        resumo.avisos.push('Token recusado: confira se copiou o token desta conta e se o tenant da URL é o dela.');
    }
    if (!conexao.ok && conexao.status === 404) {
        resumo.avisos.push('Tenant não encontrado: o id no fim da URL provavelmente não é o dessa conta.');
    }

    if (args.json) {
        resumo.paraOCampo = { WATI_HOST: host, WATI_TENANT: tenant, WATI_NUMERO: numero || '' };
        console.log(JSON.stringify(resumo, null, 2));
        return conexao.ok ? 0 : 1;
    }

    console.log('Conta conferida (segredos mascarados)');
    console.log('  host .... ' + host);
    console.log('  tenant .. ' + tenant);
    console.log('  número .. ' + (numero || '(não informado)'));
    console.log('  token ... ' + resumo.token);
    console.log('');

    console.log('Conexão — GET /api/v1/getContacts (o mesmo teste do painel)');
    console.log(conexao.ok
        ? '  OK ' + conexao.status + ' em ' + conexao.tempoMs + ' ms — token e tenant batem.'
        : '  FALHOU ' + (conexao.status || '-') + ' em ' + conexao.tempoMs + ' ms — ' + textoDoErro(conexao));
    console.log('');

    console.log('Templates — GET /api/ext/v3/messageTemplates');
    console.log(templates.ok
        ? '  OK ' + templates.status + ' — total: ' + (resumo.templates.total === null ? '(não informado)' : resumo.templates.total)
        : '  FALHOU ' + (templates.status || '-') + ' — ' + textoDoErro(templates));
    console.log('');

    console.log('Broadcasts — GET /api/ext/v3/broadcasts');
    console.log(broadcasts.ok
        ? '  OK ' + broadcasts.status + ' — total: ' + (resumo.broadcasts.total === null ? '(não informado)' : resumo.broadcasts.total)
        : '  FALHOU ' + (broadcasts.status || '-') + ' — ' + textoDoErro(broadcasts));
    console.log('');

    if (resumo.avisos.length) {
        console.log('Avisos');
        resumo.avisos.forEach((aviso) => console.log('  - ' + aviso));
        console.log('');
    }

    console.log('Para colar no Render (Environment deste serviço):');
    console.log('  WATI_HOST=' + host);
    console.log('  WATI_TENANT=' + tenant);
    console.log('  WATI_NUMERO=' + (numero || '(número conectado nessa conta)'));
    console.log('  WATI_TOKEN=(o mesmo token passado aqui — não fica escrito no histórico)');

    return conexao.ok ? 0 : 1;
}

principal()
    .then((codigo) => process.exit(codigo))
    .catch((erro) => {
        console.error('Falha inesperada: ' + (erro && erro.message ? erro.message : erro));
        process.exit(1);
    });


