#!/usr/bin/env node
/* =========================================================
   QGC TEAM by JV - Motor de Verificação SpyHub
   ---------------------------------------------------------
   Pilota https://app.spyhub.io via Chrome/CDP (mesmo esquema
   do extrator.js, sem puppeteer):

     1. abre UM Chrome dedicado (porta/perfil próprios) e faz
        login com SPYHUB_USUARIO / SPYHUB_SENHA;
     2. para cada registro do parser (CPF + 4 finais), entra no
        módulo de consulta (tracker -> cpf-top -> avancada),
        preenche o CPF e espera o resultado; cada módulo tem cota
        própria de 100 consultas: quando um estoura, o MESMO CPF é
        repetido no módulo seguinte (o selo X/100 da página é lido
        antes de cada consulta);
     3. varre o DOM procurando um telefone que termine nos 4
        dígitos pedidos (com ou sem máscara);
     4. ENCONTRADO -> aprovados; senão / erro -> reprovados com a
        ficha original intacta;
     5. devolve progresso (log) e resultados para o painel por
        polling em GET /api/spyhub/jobs/:id.

   Uso CLI (teste na máquina que tem Chrome):
     node spyhub.js testar listas/spyhub.txt
     node spyhub.js analisar listas/spyhub.txt   (só o parser)
     node spyhub.js status
     node spyhub.js fechar

   Credenciais NUNCA ficam no código: use o .env
   (SPYHUB_USUARIO / SPYHUB_SENHA).
   ========================================================= */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const navegador = require('./navegador');
const parser = require('./spyhub-parser');

const URL_BASE = String(process.env.SPYHUB_URL || 'https://app.spyhub.io').replace(/\/+$/, '');
const URL_LOGIN = process.env.SPYHUB_LOGIN_URL || (URL_BASE + '/login');

/* Módulos de consulta do SpyHub. Cada URL tem a PRÓPRIA cota (100 consultas):
   quando o selo chega a 100/100 (ou o site avisa do limite), o motor repete o
   mesmo CPF no módulo seguinte — a verificação não para nem reprova por isso.
   A ORDEM importa: o Tracker é o que devolve o número certo; o /search/avancada
   ficou por último, só como reserva de cota. */
const MODULOS_PADRAO = [
    {
        id: 'tracker',
        nome: 'Consulta Tracker',
        caminho: '/search/tracker',
        chaves: ['consulta tracker', 'tracker']
    },
    {
        id: 'cpf-top',
        nome: 'Consulta CPF TOP',
        caminho: '/search/cpf-top',
        chaves: ['consulta cpf top', 'cpf top', 'cpf-top']
    },
    {
        id: 'localize',
        nome: 'Consulta Localize',
        caminho: '/search/localize',
        chaves: ['consulta localize', 'localize']
    },
    {
        id: 'completa',
        nome: 'Consulta Completa',
        caminho: '/search/completa',
        chaves: ['consulta completa', 'completa']
    },
    {
        id: 'cadsus',
        nome: 'Consulta CADSUS',
        caminho: '/search/cadsus',
        chaves: ['consulta cadsus', 'cadsus', 'consulta sus']
    },
    /* A P.Física do painel é /search/pessoa-fisica — a tela abre na aba NOME, mas
       o CPF fica na aba 2 (NOME | NOME IDENTICO | CPF | TITULO); quem clica é o
       abrirAbaCpf. Antes esta lista apontava a P.Física para /search/avancada, que
       é OUTRA tela e só aceita NOME (nascimento/estado/cidade) — por isso a
       consulta saía sempre como "busca por nome". */
    {
        id: 'pessoa-fisica',
        nome: 'Consulta P.Física',
        caminho: '/search/pessoa-fisica',
        chaves: ['consulta pessoa fisica', 'consulta p.fisica', 'pessoa fisica']
    },
    /* os dois últimos não têm campo de CPF: entram como reserva na busca por
       NOME, quando o registro trouxe o nome da persona (ver valoresDoNome) */
    {
        id: 'avancada-pro',
        nome: 'Consulta P.Física PRO',
        caminho: '/search/avancada-pro',
        chaves: ['consulta p.fisica pro', 'p.fisica pro', 'p fisica pro', 'avancada-pro'],
        porNome: true
    },
    {
        id: 'avancada',
        nome: 'Consulta Avançada',
        caminho: '/search/avancada',
        chaves: ['consulta avancada', 'consulta avancada pf', 'avancada'],
        porNome: true
    }
];

/* Mapa aprendido do painel (spyhub-modulos.json): `node spyhub.js mapear` lê o
   menu do SpyHub e grava TODOS os módulos de consulta com o selo X/Y e se a tela
   aceita CPF. O motor usa esse mapa na troca automática quando um módulo estoura
   a cota — inclusive módulos novos que não estão na lista curada acima. Módulo
   que só consulta por NOME entra marcado e é pulado sem gastar clique/consulta. */
const CAMINHO_MAPA = process.env.SPYHUB_MODULOS_MAPA
    ? path.resolve(process.env.SPYHUB_MODULOS_MAPA)
    : path.join(__dirname, 'spyhub-modulos.json');

function lerMapa(caminho) {
    const arquivo = caminho || CAMINHO_MAPA;

    try {
        if (!fs.existsSync(arquivo)) return null;

        const dados = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
        const modulos = Array.isArray(dados)
            ? dados
            : (dados && Array.isArray(dados.modulos) ? dados.modulos : []);

        /* só o que dá para usar: url http(s) e sem repetir o mesmo caminho */
        const vistos = {};

        return modulos.filter((modulo) => {
            const url = String((modulo && modulo.url) || '').replace(/\/+$/, '');

            if (!/^https?:/i.test(url) || vistos[url.toLowerCase()]) return false;

            vistos[url.toLowerCase()] = true;
            modulo.url = url;

            return true;
        });
    } catch (falha) {
        return null;
    }
}

function gravarMapa(modulos, caminho) {
    const arquivo = caminho || CAMINHO_MAPA;
    const lista = (Array.isArray(modulos) ? modulos : []).map((modulo) => ({
        id: String(modulo.id || ''),
        nome: String(modulo.nome || ''),
        url: String(modulo.url || ''),
        chaves: Array.isArray(modulo.chaves) ? modulo.chaves : [],
        selo: String(modulo.selo || ''),
        aceitaCpf: modulo.aceitaCpf === true,
        aceitaNome: modulo.aceitaNome === true,
        camposNome: Array.isArray(modulo.camposNome) ? modulo.camposNome.map(String) : [],
        observacao: String(modulo.observacao || '')
    }));

    fs.writeFileSync(arquivo, JSON.stringify({
        atualizadoEm: new Date().toISOString(),
        origem: 'node spyhub.js mapear',
        modulos: lista
    }, null, 2) + '\n', 'utf8');

    return arquivo;
}

/* chaves do selo: o nome do módulo no menu é o que aparece ao lado do X/Y */
function chavesDoNome(nome, url) {
    const limpo = semAcento(String(nome || '')).toLowerCase().replace(/\s+/g, ' ').trim();
    const trecho = String(url || '').replace(/\/+$/, '').split('/').pop().toLowerCase();
    const chaves = [];

    if (limpo) chaves.push(limpo);
    if (trecho && limpo.indexOf(trecho) < 0) chaves.push(trecho);

    return chaves;
}

/* SPYHUB_MODULOS_URLS=https://.../search/tracker,https://.../search/cpf-top
   manda na ordem dada (o nome/chaves do selo seguem a URL); SPYHUB_BUSCA_URL
   (antigo) troca só a URL do 1º módulo. */
/* acha o módulo padrão pela URL (o último trecho do caminho), para manter o
   nome e as chaves do selo mesmo quando a ordem vem trocada no .env */
function moduloPorUrl(url) {
    const trecho = String(url || '').replace(/\/+$/, '').split('/').pop().toLowerCase();
    if (!trecho) return null;

    return MODULOS_PADRAO.find((modulo) => modulo.caminho === '/' + trecho)
        || MODULOS_PADRAO.find((modulo) => trecho.indexOf(modulo.id) >= 0)
        || null;
}

function montarModulos(mapa) {
    const aprendidos = Array.isArray(mapa) ? mapa : (lerMapa() || []);
    const normalizar = (url) => String(url || '').replace(/\/+$/, '').toLowerCase();
    const achadoNoMapa = (url) => aprendidos.find((item) => normalizar(item.url) === normalizar(url)) || null;

    /* o mapa manda no selo e no "aceita CPF"; a lista curada manda na ordem/nome */
    const enriquecer = (modulo) => {
        const achado = achadoNoMapa(modulo.url);
        const camposDoMapa = (achado && Array.isArray(achado.camposNome)) ? achado.camposNome : [];

        return Object.assign({}, modulo, {
            selo: (achado && achado.selo) || modulo.selo || '',
            semCpf: Boolean(achado && achado.aceitaCpf === false),
            porNome: modulo.porNome === true
                || Boolean(achado && achado.aceitaNome === true),
            camposNome: (camposDoMapa.length ? camposDoMapa.slice() : (modulo.camposNome || [])),
            origem: achado ? 'mapa' : 'padrao'
        });
    };

    /* a ordem pode vir do ambiente (rodada à mão) ou do .env — o mesmo arquivo
       das credenciais, lido na hora: assim o painel e o CLI respeitam a ordem
       sem precisar de `set` antes de iniciar */
    const lista = String(process.env.SPYHUB_MODULOS_URLS || lerEnv().SPYHUB_MODULOS_URLS || '')
        .split(/[,;\s]+/)
        .map((url) => url.trim())
        .filter(Boolean);

    if (lista.length) {
        return lista.map((url, indice) => {
            const limpa = url.replace(/\/+$/, '');
            const padrao = moduloPorUrl(limpa) || MODULOS_PADRAO[indice] || {};

            return enriquecer({
                id: padrao.id || ('modulo-' + (indice + 1)),
                nome: padrao.nome || ('Módulo ' + (indice + 1)),
                url: limpa,
                chaves: (padrao.chaves || chavesDoNome(padrao.nome, limpa)).slice(),
                /* a lista do .env também preserva a busca por nome dos módulos
                   que a tela mostrou sem campo de CPF */
                porNome: padrao.porNome === true,
                camposNome: Array.isArray(padrao.camposNome) ? padrao.camposNome.slice() : []
            });
        });
    }

    const modulos = MODULOS_PADRAO.map((modulo) => ({
        id: modulo.id,
        nome: modulo.nome,
        url: URL_BASE + modulo.caminho,
        chaves: modulo.chaves.slice(),
        porNome: modulo.porNome === true,
        camposNome: Array.isArray(modulo.camposNome) ? modulo.camposNome.slice() : []
    }));

    if (process.env.SPYHUB_BUSCA_URL) {
        modulos[0] = Object.assign({}, modulos[0], {
            url: String(process.env.SPYHUB_BUSCA_URL).replace(/\/+$/, '')
        });
    }

    /* módulos que o painel mostrou e a lista curada não conhece entram no fim:
       é a reserva de cota que o mapa descobriu (ex.: P.Jurídica, Veículos) */
    aprendidos.forEach((item) => {
        const url = String(item.url || '').replace(/\/+$/, '');

        if (!/^https?:/i.test(url)) return;
        if (modulos.some((modulo) => modulo.url.toLowerCase() === url.toLowerCase())) return;

        modulos.push({
            id: item.id || url.split('/').pop().toLowerCase(),
            nome: item.nome || item.id || url,
            url,
            chaves: (Array.isArray(item.chaves) && item.chaves.length
                ? item.chaves
                : chavesDoNome(item.nome, url)),
            /* módulo que o painel mostrou sem CPF continua na fila pelo NOME */
            porNome: item.aceitaNome === true,
            camposNome: Array.isArray(item.camposNome) ? item.camposNome.slice() : []
        });
    });

    return modulos.map(enriquecer);
}

const MODULOS = montarModulos();

/* compatibilidade: quem já usava URL_BUSCA (erros/status) segue funcionando */
const URL_BUSCA = MODULOS[0].url;

const PORTA = Number(process.env.CDP_PORT_SPYHUB || 9226);
const PERFIL = path.join(os.tmpdir(), 'qgc-painel-spyhub');

/* cota de cada módulo (100 no SpyHub) e tempo para revalidar um módulo marcado
   como esgotado — se a cota renovar, ele volta sozinho para a fila */
const COTA_MODULO = Math.max(1, Number(process.env.SPYHUB_COTA_MODULO || 100));
const REVALIDAR_MS = Math.max(60000, Number(process.env.SPYHUB_REVALIDAR_MODULO_MS || 600000));

const PADRAO = {
    tentativas: Math.max(1, Number(process.env.SPYHUB_TENTATIVAS || 3)),
    intervalo: Math.max(0, Number(process.env.SPYHUB_INTERVALO_MS || 1200)),
    esperaResultado: Math.max(5000, Number(process.env.SPYHUB_ESPERA_RESULTADO || 25000)),
    esperaLogin: Math.max(10000, Number(process.env.SPYHUB_ESPERA_LOGIN || 40000)),
    /* paciência com a verificação do Cloudflare ("Um momento..."): ela costuma
       passar sozinha quando a sessão é válida */
    esperaDesafio: Math.max(5000, Number(process.env.SPYHUB_ESPERA_DESAFIO || 45000)),
    limite: Math.max(1, Number(process.env.SPYHUB_MAX_REGISTROS || 500))
};

const MAX_LOG = 800;

/* selo "3/12" do mapa -> números da cota (o total real do plano do usuário) */
function cotaDoSelo(selo) {
    const achado = /(\d{1,4})\s*\/\s*(\d{1,4})/.exec(String(selo || ''));
    if (!achado) return null;

    const usadas = Number(achado[1]);
    const total = Number(achado[2]);

    if (!(total >= 1) || usadas > total) return null;

    return { usadas, total };
}

/* Estado inicial de um módulo: usa o selo do mapa (quando existe) e já deixa
   marcado o módulo que a tela mostrou sem campo de CPF (só NOME). Módulo só-nome
   (avancada/avancada-pro) continua na fila como reserva e é consultado pelo NOME
   da persona — antes ele era descartado e a cota dele ficava sem uso. */
function moduloInicial(modulo) {
    const cota = cotaDoSelo(modulo.selo);
    const semCpf = modulo.semCpf === true;
    const porNome = semCpf && modulo.porNome === true;
    const fora = semCpf && !porNome;

    return {
        id: modulo.id,
        nome: modulo.nome,
        url: modulo.url,
        chaves: modulo.chaves,
        semCpf,
        porNome,
        camposNome: Array.isArray(modulo.camposNome) ? modulo.camposNome.slice() : [],
        esgotado: fora || Boolean(cota && cota.usadas >= cota.total),
        usadas: cota ? cota.usadas : 0,
        total: cota ? cota.total : COTA_MODULO,
        motivo: fora
            ? 'página sem campo de CPF (só nome)'
            : (cota && cota.usadas >= cota.total ? 'selo ' + cota.usadas + '/' + cota.total : ''),
        verificadoEm: fora ? Date.now() : 0
    };
}

const estado = {
    job: null,
    cdp: null,
    processo: null,
    iniciando: null,
    /* por que o clique na aba CPF falhou (entra na mensagem de erro do job) */
    erroAbaCpf: '',
    /* cota de cada módulo em memória (o número real vem do selo da página) */
    modulos: MODULOS.map(moduloInicial)
};

function esperar(ms) {
    return new Promise((resolver) => setTimeout(resolver, ms));
}

/* ---------- credenciais (.env, sem nunca passar pelo front) ---------- */

function lerEnv() {
    const valores = {};
    const arquivo = path.join(process.cwd(), '.env');

    if (!fs.existsSync(arquivo)) return valores;

    fs.readFileSync(arquivo, 'utf8').split(/\r?\n/).forEach((linha) => {
        const achado = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(linha);
        if (!achado) return;

        let valor = achado[2].trim();
        const aspas = (valor.startsWith('"') && valor.endsWith('"')) || (valor.startsWith("'") && valor.endsWith("'"));
        if (aspas && valor.length >= 2) valor = valor.slice(1, -1);

        valores[achado[1]] = valor;
    });

    return valores;
}

function credenciais() {
    const arquivo = lerEnv();
    return {
        usuario: process.env.SPYHUB_USUARIO || arquivo.SPYHUB_USUARIO || '',
        senha: process.env.SPYHUB_SENHA || arquivo.SPYHUB_SENHA || ''
    };
}

function erro(mensagem, codigo) {
    const falha = new Error(mensagem);
    falha.codigo = codigo || 'spyhub';
    return falha;
}

/* ---------- módulos de consulta e cota (100 por URL) ---------- */

const COM_ACENTO = 'áàãâäéèêëíìîïóòõôöúùûüçÁÀÃÂÄÉÈÊËÍÌÎÏÓÒÕÔÖÚÙÛÜÇ';
const SEM_ACENTO = 'aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC';

/* Minúsculo e sem acento SEM mudar o tamanho do texto (os índices do selo
   continuam valendo para achar o X/100 que pertence a cada módulo). */
function semAcento(valor) {
    return String(valor == null ? '' : valor).replace(
        /[áàãâäéèêëíìîïóòõôöúùûüçÁÀÃÂÄÉÈÊËÍÌÎÏÓÒÕÔÖÚÙÛÜÇ]/g,
        (letra) => SEM_ACENTO.charAt(COM_ACENTO.indexOf(letra))
    );
}

/* Todos os selos "usadas/total" plausíveis do texto.
   total < 10 é descartado para não confundir com data (01/02) e o selo que
   continua com "/ano" (03/12/2026, o relógio do topo da página) também sai:
   era ele que fazia o mapa gravar "3/12" em todos os módulos. */
function quotasDoTexto(texto) {
    const bruto = String(texto || '');
    const regex = /\b(\d{1,3})\s*\/\s*(\d{1,3})\b/g;
    const achados = [];
    let achado;

    while ((achado = regex.exec(bruto)) !== null) {
        const usadas = Number(achado[1]);
        const total = Number(achado[2]);
        const fim = achado.index + achado[0].length;

        if (!(total >= 10 && total <= 1000)) continue;
        if (usadas > total) continue;
        /* dd/mm/aaaa: o que vem depois do "mm" é o ano, não outra cota */
        if (bruto.charAt(fim) === '/') continue;

        achados.push({ usadas, total, inicio: achado.index, fim });
    }

    return achados;
}

/* Posição do nome/chave do módulo no texto (sem acento, sem mudar tamanho). */
function acharAncora(texto, chaves) {
    const procurado = semAcento(texto).toLowerCase();
    let ancora = null;

    /* a 1ª chave encontrada vence: título completo antes dos apelidos curtos */
    (Array.isArray(chaves) ? chaves : [chaves]).forEach((chave) => {
        if (ancora) return;

        const alvo = semAcento(String(chave == null ? '' : chave)).toLowerCase().trim();
        if (alvo.length < 3) return;

        const posicao = procurado.indexOf(alvo);
        if (posicao >= 0) ancora = { inicio: posicao, fim: posicao + alvo.length };
    });

    return ancora;
}

/* Cota do módulo. A tela pode listar todos os módulos, cada um com o seu selo
   (cards: selo ao lado do nome); então fica com o selo mais perto do NOME do
   módulo — e, no empate, com o que vem antes do nome. Sem o nome na tela,
   devolve o maior selo (o mais perto de estourar). */
function quotaDoTexto(texto, chaves) {
    const achados = quotasDoTexto(texto);
    if (!achados.length) return null;
    if (achados.length === 1) return { usadas: achados[0].usadas, total: achados[0].total };

    const ancora = acharAncora(texto, chaves);
    let melhor = null;
    let escolhido = null;

    if (ancora) {
        achados.forEach((item) => {
            const antes = item.fim <= ancora.inicio;
            const depois = item.inicio >= ancora.fim;
            let distancia = 0;

            if (antes) distancia = ancora.inicio - item.fim;
            else if (depois) distancia = item.inicio - ancora.fim;

            /* x2 + 1: empate fica com o selo que vem antes do nome */
            const peso = (distancia * 2) + (antes ? 0 : 1);

            if (!melhor || peso < melhor) {
                melhor = peso;
                escolhido = item;
            }
        });
    } else {
        escolhido = achados.reduce((atual, item) => (item.usadas > atual.usadas ? item : atual));
    }

    return { usadas: escolhido.usadas, total: escolhido.total };
}

/* Aviso de cota estourada na própria página (antes de consultar): bem restrito,
   porque "limite de 100 consultas por dia" em texto de ajuda não é esgotamento. */
const RE_LIMITE_PAGINA = /limite de consultas (atingido|excedido|esgotado)|atingiu o limite|limite (di[aá]rio )?(atingido|esgotado|excedido)|consultas (esgotadas|indispon[ií]veis)|sem cr[eé]ditos?|saldo insuficiente|plano expirado/i;

/* Mesma ideia, mas no texto que a consulta acrescentou à tela (aí a menção ao
   limite é do site, não da ajuda). */
const RE_LIMITE_CONSULTA = /limite de consultas|limite di[aá]rio|limite atingido|atingiu o limite|sem cr[eé]dito|saldo insuficiente|plano expirado|consultas esgotadas|consultas indispon[ií]veis/i;

/* Retorno de "nada encontrado" — vale para CPF (Tracker/CPF TOP) e para a busca
   por nome, que às vezes responde "Nenhum registro encontrado". */
const RE_SEM_RESULTADO = /nenhum resultado|nenhum registro|n[aã]o (foi )?encontrad|nada encontrad|sem resultado|n[aã]o localizad/i;

function textoIndicaLimite(texto) {
    return RE_LIMITE_PAGINA.test(String(texto || ''));
}

function moduloAtivo() {
    return estado.modulos.find((modulo) => !modulo.esgotado) || null;
}

/* Módulos na ordem de uso. Se todos estiverem marcados, devolve vazio — a não
   ser que já tenha passado tempo suficiente para revalidar (a cota renova). */
function modulosDisponiveis(agora) {
    const livres = estado.modulos.filter((modulo) => !modulo.esgotado);
    if (livres.length) return livres;

    const quando = Number(agora) || Date.now();
    const podeRevalidar = estado.modulos.every((modulo) => !modulo.verificadoEm
        || (quando - modulo.verificadoEm) >= REVALIDAR_MS);

    return podeRevalidar ? estado.modulos.slice() : [];
}

function esgotarModulo(modulo, motivo) {
    modulo.esgotado = true;
    modulo.verificadoEm = Date.now();
    modulo.motivo = String(motivo == null ? '' : motivo).slice(0, 200);
}

function liberarModulo(modulo, quota) {
    modulo.esgotado = false;
    modulo.motivo = '';
    modulo.verificadoEm = 0;

    if (quota) {
        modulo.usadas = quota.usadas;
        modulo.total = quota.total;
    }
}

/* Atualiza o selo do módulo com o texto da tela (antes ou depois de consultar). */
function atualizarCota(modulo, texto) {
    const quota = quotaDoTexto(texto, modulo.chaves);

    if (quota) {
        modulo.usadas = Math.max(modulo.usadas, quota.usadas);
        modulo.total = quota.total;

        if (quota.usadas >= quota.total) esgotarModulo(modulo, 'selo ' + quota.usadas + '/' + quota.total);
        return quota;
    }

    if (!modulo.esgotado) modulo.usadas = Math.min(modulo.total, modulo.usadas + 1);

    return null;
}

function descreverModulos() {
    const ativo = moduloAtivo();

    return estado.modulos.map((modulo) => ({
        id: modulo.id,
        nome: modulo.nome,
        url: modulo.url,
        esgotado: modulo.esgotado,
        usadas: modulo.usadas,
        total: modulo.total,
        motivo: modulo.motivo,
        porNome: modulo.porNome === true,
        ativo: Boolean(ativo && ativo.id === modulo.id)
    }));
}

/* ---------- Chrome dedicado + CDP ---------- */

async function esperarDevtools(tentativas) {
    const total = tentativas || 80;

    for (let i = 0; i < total; i += 1) {
        try {
            const resposta = await fetch('http://127.0.0.1:' + PORTA + '/json/version');
            if (resposta.ok) return await resposta.json();
        } catch (falha) { /* ainda subindo */ }

        await esperar(250);
    }

    throw erro('O Chrome não abriu a porta de depuração ' + PORTA + '.', 'sem-chrome');
}

async function acharPagina() {
    for (let i = 0; i < 40; i += 1) {
        try {
            const alvos = await (await fetch('http://127.0.0.1:' + PORTA + '/json/list')).json();
            const pagina = alvos.find((alvo) => alvo.type === 'page' && alvo.webSocketDebuggerUrl);
            if (pagina) return pagina;
        } catch (falha) { /* tenta de novo */ }

        await esperar(250);
    }

    throw erro('Nenhuma aba aberta para conectar.', 'sem-chrome');
}

function conectarCdp(urlWebsocket) {
    return new Promise((resolver, rejeitar) => {
        const socket = new WebSocket(urlWebsocket);
        const pendentes = new Map();
        let sequencia = 0;

        socket.addEventListener('error', () => rejeitar(erro('Falha ao conectar no DevTools do Chrome.', 'sem-chrome')));

        socket.addEventListener('open', () => {
            resolver({
                enviar(metodo, parametros) {
                    const id = ++sequencia;

                    return new Promise((ok, falhou) => {
                        const vigia = setTimeout(() => {
                            if (!pendentes.delete(id)) return;
                            falhou(erro('O navegador não respondeu ao comando ' + metodo + ' (45s).', 'timeout-cdp'));
                        }, 45000);

                        pendentes.set(id, {
                            ok: (valor) => { clearTimeout(vigia); ok(valor); },
                            falhou: (falha) => { clearTimeout(vigia); falhou(falha); }
                        });

                        socket.send(JSON.stringify({ id, method: metodo, params: parametros || {} }));
                    });
                },
                fechar() {
                    try {
                        socket.close();
                    } catch (falha) { /* já fechado */ }
                }
            });
        });

        socket.addEventListener('message', (evento) => {
            let mensagem;
            try {
                mensagem = JSON.parse(evento.data);
            } catch (falha) {
                return;
            }

            const pendente = mensagem.id && pendentes.get(mensagem.id);
            if (!pendente) return;

            pendentes.delete(mensagem.id);
            if (mensagem.error) pendente.falhou(erro(mensagem.error.message, 'cdp'));
            else pendente.ok(mensagem.result);
        });
    });
}

async function cdpVivo(cdp) {
    try {
        await Promise.race([
            cdp.enviar('Runtime.evaluate', { expression: '1', returnByValue: true }),
            new Promise((_, rejeitar) => setTimeout(() => rejeitar(erro('ping timeout', 'timeout-cdp')), 5000))
        ]);
        return true;
    } catch (falha) {
        return false;
    }
}

/* Sobe o Chrome do SpyHub (porta/perfil próprios, não briga com o extrator). */
async function abrir() {
    if (estado.cdp && await cdpVivo(estado.cdp)) return estado.cdp;

    estado.cdp = null;
    if (estado.iniciando) return estado.iniciando;

    estado.iniciando = (async () => {
        const binario = navegador.acharNavegador();
        if (!binario) {
            throw erro('Chrome/Edge não encontrado nesta máquina. A verificação automática só roda onde '
                + 'existe navegador (defina CHROME_PATH ou rode o script local).', 'sem-chrome');
        }

        fs.mkdirSync(PERFIL, { recursive: true });

        console.log('[spyhub] abrindo Chrome dedicado (' + PERFIL + ')'
            + (navegador.modoHeadless() ? ' em modo headless' : ''));

        estado.processo = spawn(binario, navegador.flagsNavegador({
            porta: PORTA,
            perfil: PERFIL,
            url: URL_LOGIN
        }), { stdio: 'ignore' });

        estado.processo.on('exit', () => {
            estado.processo = null;
        });

        await esperarDevtools();
        const pagina = await acharPagina();
        const cdp = await conectarCdp(pagina.webSocketDebuggerUrl);

        await cdp.enviar('Page.enable');
        await cdp.enviar('DOM.enable');

        estado.cdp = cdp;
        return cdp;
    })().finally(() => {
        estado.iniciando = null;
    });

    return estado.iniciando;
}

/* ---------- conversa com a página ---------- */

const MARCADOR = 'data-spyhub-alvo';

async function avaliar(cdp, expressao) {
    const resposta = await cdp.enviar('Runtime.evaluate', {
        expression: expressao,
        returnByValue: true,
        awaitPromise: true
    });

    if (resposta.exceptionDetails) {
        throw erro(resposta.exceptionDetails.text || 'erro ao executar na página', 'cdp');
    }

    return resposta.result ? resposta.result.value : undefined;
}

async function navegar(cdp, url) {
    try {
        await cdp.enviar('Page.navigate', { url });
    } catch (falha) {
        /* navegação abortada (download/redirect) não invalida a sessão */
    }

    await esperarPronto(cdp);
}

async function esperarPronto(cdp, limiteMs) {
    const limite = Date.now() + (limiteMs || 30000);

    while (Date.now() < limite) {
        try {
            const estadoPagina = await avaliar(cdp,
                '({ pronto: document.readyState, corpo: Boolean(document.body) })');

            if (estadoPagina && estadoPagina.pronto === 'complete' && estadoPagina.corpo) {
                await esperarDomQuieto(cdp, 600, 8000);
                return true;
            }
        } catch (falha) { /* página trocando */ }

        await esperar(400);
    }

    return false;
}

/* Espera o DOM parar de mudar (SPA/hidratação) antes de digitar/clicar. */
async function esperarDomQuieto(cdp, quietoMs, limiteMs) {
    const quieto = quietoMs || 700;
    const limite = limiteMs || 15000;

    try {
        return await avaliar(cdp, 'new Promise((ok) => {' +
            ' const limite = setTimeout(() => ok(true), ' + limite + ');' +
            ' let observador = null;' +
            ' const parar = () => { clearTimeout(limite); if (observador) observador.disconnect(); ok(true); };' +
            ' let quieto = setTimeout(parar, ' + quieto + ');' +
            ' observador = new MutationObserver(() => {' +
            '   clearTimeout(quieto);' +
            '   quieto = setTimeout(parar, ' + quieto + ');' +
            ' });' +
            ' observador.observe(document.body, { childList: true, subtree: true, characterData: true });' +
            '})');
    } catch (falha) {
        return false;
    }
}

async function textoPagina(cdp) {
    return String(await avaliar(cdp, 'document.body ? document.body.innerText : ""') || '')
        .replace(/[ \t]+/g, ' ')
        .trim();
}

/* Marca o primeiro elemento visível da lista de seletores com o atributo
   data-spyhub-alvo, para os próximos comandos mexerem no elemento certo.
   Campo desabilitado/somente-leitura também serve: o atributo é solto. Isso
   acontecia depois de uma consulta que não voltava — o [name=cpf] estava na
   tela (visível) e o job parava com "Campo de busca de CPF não encontrado". */
async function marcarPrimeiro(cdp, seletores) {
    return String(await avaliar(cdp, '(() => {' +
        ' const seletores = ' + JSON.stringify(seletores) + ';' +
        ' document.querySelectorAll("[' + MARCADOR + ']").forEach((el) => el.removeAttribute("' + MARCADOR + '"));' +
        ' const visivel = (el) => {' +
        '   if (!el) return false;' +
        '   const estilo = window.getComputedStyle(el);' +
        '   if (estilo.display === "none" || estilo.visibility === "hidden" || estilo.opacity === "0") return false;' +
        '   const caixa = el.getBoundingClientRect();' +
        '   return caixa.width > 0 && caixa.height > 0;' +
        ' };' +
        /* visível de verdade: nenhum pai escondido (a aba inativa é display:none)
           e com área na tela — ignora opacidade, que fica em 0 na animação da aba */
        ' const renderizado = (el) => {' +
        '   if (!el) return false;' +
        '   for (let no = el; no && no.nodeType === 1; no = no.parentElement) {' +
        '     const estilo = window.getComputedStyle(no);' +
        '     if (estilo.display === "none" || estilo.visibility === "hidden") return false;' +
        '   }' +
        '   const caixa = el.getBoundingClientRect();' +
        '   return caixa.width > 0 && caixa.height > 0;' +
        ' };' +
        ' const liberar = (el) => {' +
        '   if (el.disabled) { try { el.disabled = false; el.removeAttribute("disabled"); } catch (falha) {} }' +
        '   if (el.readOnly) { try { el.readOnly = false; el.removeAttribute("readonly"); } catch (falha) {} }' +
        ' };' +
        ' const rotulo = (el) => ((el.getAttribute("aria-label") || "") + " " + (el.getAttribute("placeholder") || "")' +
        '   + " " + (el.getAttribute("name") || "") + " " + (el.type || ""));' +
        ' const marcar = (el, seletor) => {' +
        '   liberar(el);' +
        '   el.setAttribute("' + MARCADOR + '", "1");' +
        '   try { el.scrollIntoView({ block: "center" }); } catch (falha) {}' +
        '   return seletor + " | " + rotulo(el);' +
        ' };' +
        /* 1ª passada: campo habilitado e visível (o caso normal) */
        ' for (const seletor of seletores) {' +
        '   let lista = [];' +
        '   try { lista = Array.from(document.querySelectorAll(seletor)); } catch (falha) { continue; }' +
        '   const alvo = lista.find((el) => !el.disabled && visivel(el));' +
        '   if (alvo) return marcar(alvo, seletor);' +
        ' }' +
        /* 2ª passada: visível de verdade (campo travado/desabilitado no meio da
           animação da aba também serve — o atributo é solto antes de digitar) */
        ' for (const seletor of seletores) {' +
        '   let lista = [];' +
        '   try { lista = Array.from(document.querySelectorAll(seletor)); } catch (falha) { continue; }' +
        '   const alvo = lista.find(renderizado);' +
        '   if (alvo) return marcar(alvo, seletor);' +
        ' }' +
        ' return "";' +
        '})()') || '');
}

/* Preenche o elemento marcado como React/Vue esperam (setter nativo + eventos). */
async function preencherMarcado(cdp, texto) {
    const preencheu = await avaliar(cdp, '(() => {' +
        ' const el = document.querySelector("[' + MARCADOR + ']");' +
        ' if (!el) return false;' +
        ' const texto = ' + JSON.stringify(String(texto)) + ';' +
        ' el.focus();' +
        ' if (el.isContentEditable) {' +
        '   el.textContent = texto;' +
        '   el.dispatchEvent(new InputEvent("input", { bubbles: true, data: texto }));' +
        '   return true;' +
        ' }' +
        ' const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;' +
        ' const descritor = Object.getOwnPropertyDescriptor(proto, "value");' +
        ' if (descritor && descritor.set) descritor.set.call(el, texto);' +
        ' else el.value = texto;' +
        ' el.dispatchEvent(new Event("input", { bubbles: true }));' +
        ' el.dispatchEvent(new Event("change", { bubbles: true }));' +
        ' return true;' +
        '})()');

    if (!preencheu) return false;

    const valor = String(await avaliar(cdp, '(() => {' +
        ' const el = document.querySelector("[' + MARCADOR + ']");' +
        ' return el ? (el.value != null ? el.value : (el.textContent || "")) : "";' +
        '})()') || '');

    if (valor.indexOf(String(texto)) === -1) {
        await cdp.enviar('Input.insertText', { text: String(texto) });
    }

    await teclar(cdp, 'Tab');
    await esperar(250);

    return true;
}

async function teclar(cdp, tecla) {
    const codigo = tecla === 'Enter' ? 13 : (tecla === 'Tab' ? 9 : 0);
    const comum = { key: tecla, code: tecla, windowsVirtualKeyCode: codigo, nativeVirtualKeyCode: codigo };

    await cdp.enviar('Input.dispatchKeyEvent', Object.assign({ type: 'rawKeyDown' }, comum));

    if (tecla === 'Enter') {
        await cdp.enviar('Input.dispatchKeyEvent', Object.assign({ type: 'char', text: '\r', unmodifiedText: '\r' }, comum));
    }

    await cdp.enviar('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, comum));
}

/* Clica no primeiro elemento cujo texto casa com o padrão (regex, sem case). */
async function clicarPorTexto(cdp, padrao) {
    return Boolean(await avaliar(cdp, '(() => {' +
        ' const regex = new RegExp(' + JSON.stringify(padrao) + ', "i");' +
        ' const visivel = (el) => {' +
        '   const caixa = el.getBoundingClientRect();' +
        '   return caixa.width > 0 && caixa.height > 0;' +
        ' };' +
        ' const alvos = Array.from(document.querySelectorAll("button, [role=button], input[type=submit], a"));' +
        ' const alvo = alvos.find((el) => !el.disabled && visivel(el)' +
        '   && regex.test(((el.innerText || el.value || el.getAttribute("aria-label") || "") + "").trim()));' +
        ' if (!alvo) return false;' +
        ' try { alvo.scrollIntoView({ block: "center" }); } catch (falha) {}' +
        ' alvo.click();' +
        ' return true;' +
        '})()'));
}

async function existe(cdp, expressao) {
    try {
        return Boolean(await avaliar(cdp, expressao));
    } catch (falha) {
        return false;
    }
}

async function esperarPor(cdp, expressao, tentativas, intervalo) {
    for (let i = 0; i < tentativas; i += 1) {
        if (await existe(cdp, expressao)) return true;
        await esperar(intervalo || 500);
    }

    return false;
}

/* ---------- login ---------- */

const SELETORES_USUARIO = [
    'input[name="email"]',
    'input[type="email"]',
    'input[autocomplete="username"]',
    'input[name="login"]',
    'input[name="username"]',
    'input[placeholder*="mail" i]',
    'input[placeholder*="usu" i]',
    'input[placeholder*="login" i]',
    'input[type="text"]'
];

async function preencherLogin(cdp) {
    const cred = credenciais();

    const campoUsuario = await marcarPrimeiro(cdp, SELETORES_USUARIO);
    if (!campoUsuario) throw erro('Campo de usuário não encontrado na tela de login do SpyHub.', 'campo-login');
    if (!await preencherMarcado(cdp, cred.usuario)) {
        throw erro('Não consegui preencher o usuário do SpyHub.', 'campo-login');
    }

    const campoSenha = await marcarPrimeiro(cdp, ['input[type="password"]']);
    if (!campoSenha) throw erro('Campo de senha não encontrado na tela de login do SpyHub.', 'campo-login');
    if (!await preencherMarcado(cdp, cred.senha)) {
        throw erro('Não consegui preencher a senha do SpyHub.', 'campo-login');
    }

    await esperar(300);

    /* submit: botão do formulário da senha, senão botão de texto entrar/acessar */
    const clicou = await avaliar(cdp, '(() => {' +
        ' const senha = document.querySelector("input[type=password]");' +
        ' const escopo = (senha && (senha.form || senha.closest("form"))) || document;' +
        ' const nome = (b) => ((b.innerText || b.value || b.getAttribute("aria-label") || "") + "").trim();' +
        ' const botoes = Array.from(escopo.querySelectorAll("button, [role=button], input[type=submit]"));' +
        ' const uteis = botoes.filter((b) => !b.disabled && /entrar|acessar|login|continuar|sign in|log in/i.test(nome(b)));' +
        ' const alvo = uteis[0] || escopo.querySelector("button[type=submit], input[type=submit]");' +
        ' if (!alvo) return false;' +
        ' try { alvo.scrollIntoView({ block: "center" }); } catch (falha) {}' +
        ' alvo.click();' +
        ' return true;' +
        '})()');

    if (!clicou) await teclar(cdp, 'Enter');

    return true;
}

/* Garante sessão no SpyHub. Se o perfil do Chrome já tem cookie válido,
   nem aparece o formulário — e não precisa logar de novo. */
async function garantirLogin(cdp) {
    const cred = credenciais();

    if (!cred.usuario || !cred.senha) {
        throw erro('Defina SPYHUB_USUARIO e SPYHUB_SENHA no .env para a verificação automática.', 'sem-credenciais');
    }

    await navegar(cdp, URL_LOGIN);
    await esperarDomQuieto(cdp);

    const formulario = await esperarPor(cdp, 'Boolean(document.querySelector(\'input[type="password"]\'))', 24, 500);
    if (!formulario) return cdp;

    for (let tentativa = 1; tentativa <= 3; tentativa += 1) {
        console.log('[spyhub] login (tentativa ' + tentativa + ')');
        await preencherLogin(cdp);

        const saiu = await esperarPor(cdp, '!document.querySelector(\'input[type="password"]\')',
            Math.ceil(PADRAO.esperaLogin / 500), 500);

        if (saiu) {
            await esperarDomQuieto(cdp);
            console.log('[spyhub] login concluído.');
            return cdp;
        }

        const texto = await textoPagina(cdp);

        if (/senha (inv|incorret)|credencia|usu[aá]rio (inv|n[aã]o)|login inv|dados incorret/i.test(texto)) {
            throw erro('Login no SpyHub recusado. Confira SPYHUB_USUARIO/SPYHUB_SENHA no .env.', 'login-recusado');
        }

        await esperar(1500);
    }

    throw erro('O login no SpyHub não concluiu (o formulário continua na tela).', 'login');
}

/* ---------- busca de pessoa física ---------- */

const SELETORES_BUSCA = [
    '#tab_cpf input[name="cpf"]',
    '#tab_cpf input[type="text"]',
    'input[name="cpf"]',
    'input[placeholder*="cpf" i]',
    'input[name*="cpf" i]',
    'input[id*="cpf" i]',
    'input[aria-label*="cpf" i]',
    'input[placeholder*="documento" i]',
    'input[inputmode="numeric"]',
    'input[type="tel"]',
    'input[placeholder*="pesquis" i]',
    'input[placeholder*="buscar" i]',
    'input[type="search"]',
    'input[name*="search" i]',
    'input[name*="query" i]',
    'input[aria-label*="pesquis" i]',
    'input[type="text"]'
];

/* A tela de pessoa física abre na aba NOME; CPF fica em outra aba. No Tracker e
   no CPF TOP a barra é NOME | CPF | ÓBITO | PERFIL | PARTICIPAÇÕES | SITUAÇÃO e
   o item CPF é um <a> DENTRO do <li> — clicar no <li> não troca a aba, o CPF ia
   para o campo NOME e a consulta era perdida. Aqui clicamos no elemento mais
   interno com o texto CPF e esperamos o campo de CPF ficar visível. */
const SELETORES_ABA_CPF = [
    /* ids reais do Tracker/CPF TOP (conferidos no HTML do site) */
    '#li_module_pf_cpf a',
    'a[href="#tab_pf_cpf"]',
    '[data-module="pf_cpf"]',
    '#li_module_cpf a',
    'a[href="#tab_cpf"]',
    '[data-module="cpf"]',
    '#tab_cpf-tab',
    '[aria-controls="tab_cpf"]'
];

/* Identidade do campo de CPF visível ('' quando nenhum está na tela). */
const EXPRESSAO_CAMPO_CPF = '(() => {' +
    ' const visivel = (el) => {' +
    '   if (!el) return false;' +
    '   const estilo = window.getComputedStyle(el);' +
    '   if (estilo.display === "none" || estilo.visibility === "hidden") return false;' +
    '   const caixa = el.getBoundingClientRect();' +
    '   return caixa.width > 0 && caixa.height > 0;' +
    ' };' +
    ' const identidade = (el) => (((el.getAttribute("name") || "") + " " + (el.id || "")' +
    '   + " " + (el.getAttribute("placeholder") || "") + " " + (el.getAttribute("aria-label") || "")) + "");' +
    ' const campo = Array.from(document.querySelectorAll("input, textarea"))' +
    '   .find((el) => visivel(el) && /cpf/i.test(identidade(el)));' +
    ' if (!campo) return "";' +
    ' return (campo.id ? "#" + campo.id : campo.tagName.toLowerCase())' +
    '   + (campo.getAttribute("name") ? " [name=" + campo.getAttribute("name") + "]" : "");' +
    '})()';

/* Lista as abas/itens de texto CPF visíveis (para o erro explicar a tela). */
const EXPRESSAO_ABA_CPF = '(() => {' +
    ' const visivel = (el) => {' +
    '   if (!el) return false;' +
    '   const estilo = window.getComputedStyle(el);' +
    '   if (estilo.display === "none" || estilo.visibility === "hidden") return false;' +
    '   const caixa = el.getBoundingClientRect();' +
    '   return caixa.width > 0 && caixa.height > 0;' +
    ' };' +
    ' const texto = (el) => ((el.innerText || el.textContent || "") + "").replace(/\\s+/g, " ").trim();' +
    ' return Array.from(document.querySelectorAll("a, button, [role=tab], li, span, div"))' +
    '   .filter((el) => visivel(el) && /^cpf(\\s|\\/|\\*|$)/i.test(texto(el)) && texto(el).length <= 14)' +
    '   .map(texto).slice(0, 4);' +
    '})()';

/* Clica na aba CPF e só dá por aberto quando o campo de CPF aparece. */
const CLIQUE_ABA_CPF = '(async () => {' +
    ' const espera = (ms) => new Promise((ok) => setTimeout(ok, ms));' +
    ' const visivel = (el) => {' +
    '   if (!el) return false;' +
    '   const estilo = window.getComputedStyle(el);' +
    '   if (estilo.display === "none" || estilo.visibility === "hidden") return false;' +
    '   const caixa = el.getBoundingClientRect();' +
    '   return caixa.width > 0 && caixa.height > 0;' +
    ' };' +
    ' const identidade = (el) => (((el.getAttribute("name") || "") + " " + (el.id || "")' +
    '   + " " + (el.getAttribute("placeholder") || "") + " " + (el.getAttribute("aria-label") || "")) + "");' +
    ' const campoCpf = () => Array.from(document.querySelectorAll("input, textarea"))' +
    '   .find((el) => visivel(el) && /cpf/i.test(identidade(el)));' +
    ' /* o Tracker tem PESSOA FISICA / PESSOA JURIDICA: sem PF marcado as abas' +
    '    são outras e o CPF não tem onde entrar */' +
    ' const radioPf = document.querySelector("input[name=tipo][value=PF], input[name=tipo][value=pf]");' +
    ' if (radioPf && !radioPf.checked) {' +
    '   try { radioPf.click(); } catch (falha) {}' +
    '   await espera(600);' +
    ' }' +
    ' if (campoCpf()) return "ok:ja-aberta";' +
    ' const clicar = (el) => {' +
    '   try { el.scrollIntoView({ block: "center" }); } catch (falha) {}' +
    '   el.click();' +
    ' };' +
    ' const esperarCampo = async (rotulo) => {' +
    '   for (let i = 0; i < 10; i += 1) {' +
    '     await espera(300);' +
    '     if (campoCpf()) return "ok:" + rotulo;' +
    '   }' +
    '   return "";' +
    ' };' +
    ' const texto = (el) => ((el.innerText || el.textContent || "") + "").replace(/\\s+/g, " ").trim();' +
    ' /* 1) seletores conhecidos da aba CPF */' +
    ' for (const seletor of ' + JSON.stringify(SELETORES_ABA_CPF) + ') {' +
    '   let lista = [];' +
    '   try { lista = Array.from(document.querySelectorAll(seletor)); } catch (falha) { continue; }' +
    '   const alvo = lista.find(visivel);' +
    '   if (!alvo) continue;' +
    '   clicar(alvo);' +
    '   const aberta = await esperarCampo(seletor);' +
    '   if (aberta) return aberta;' +
    ' }' +
    ' /* 2) plano B: item cujo texto é CPF (o <li> não troca de aba: usa o <a>) */' +
    ' const itens = Array.from(document.querySelectorAll("li, a, button, [role=tab]"))' +
    '   .filter((el) => visivel(el) && /^cpf(\\s|\\/|\\*|$)/i.test(texto(el)) && texto(el).length <= 14);' +
    ' for (const item of itens) {' +
    '   clicar(item.querySelector("a") || item);' +
    '   const aberta = await esperarCampo("texto:" + texto(item));' +
    '   if (aberta) return aberta;' +
    ' }' +
    ' return "";' +
    '})()';

/* Identidade do campo de CPF na tela ('' quando não há nenhum visível). */
async function campoCpfVisivel(cdp) {
    try {
        return String(await avaliar(cdp, EXPRESSAO_CAMPO_CPF) || '');
    } catch (falha) {
        return '';
    }
}

/* Abre a aba CPF. Devolve '' quando o campo de CPF não aparece — quem chamou
   AVISA e para; nunca digitamos o CPF no primeiro campo de texto (era o NOME). */
async function abrirAbaCpf(cdp) {
    estado.erroAbaCpf = '';

    let resposta = '';

    try {
        resposta = String(await avaliar(cdp, CLIQUE_ABA_CPF) || '');
    } catch (falha) {
        estado.erroAbaCpf = 'erro na página: ' + falha.message;
    }

    if (resposta) {
        /* o painel pode re-renderizar depois do clique: confirma pela tela */
        await esperarPor(cdp, EXPRESSAO_CAMPO_CPF, 10, 300);
        estado.erroAbaCpf = '';
        return resposta;
    }

    /* explicar o motivo em vez de só dizer "não abriu" */
    const abas = await avaliar(cdp, EXPRESSAO_ABA_CPF).catch(() => []);

    if (!estado.erroAbaCpf) {
        estado.erroAbaCpf = (Array.isArray(abas) && abas.length)
            ? 'achei o item CPF na tela (' + abas.join(' | ') + ') mas o clique não abriu o campo de CPF'
            : 'não achei o item CPF na barra de abas';
    }

    return '';
}

/* Clica no CONSULTAR do painel do CPF (há um botão por aba, quase todos ocultos). */
async function clicarConsultarCpf(cdp) {
    const clicou = Boolean(await avaliar(cdp, '(() => {' +
        ' const visivel = (el) => {' +
        '   if (!el || el.disabled) return false;' +
        '   const caixa = el.getBoundingClientRect();' +
        '   return caixa.width > 0 && caixa.height > 0;' +
        ' };' +
        ' const painel = document.querySelector("#tab_cpf");' +
        ' const escopos = painel ? [painel, document] : [document];' +
        ' for (const escopo of escopos) {' +
        '   const botoes = Array.from(escopo.querySelectorAll(\'button, [role="button"], input[type="submit"], a\'));' +
        '   const alvo = botoes.find((el) => visivel(el)' +
        '     && /consultar|buscar|pesquisar/i.test(((el.innerText || el.value || el.getAttribute("aria-label") || "") + "").trim()));' +
        '   if (alvo) {' +
        '     try { alvo.scrollIntoView({ block: "center" }); } catch (falha) {}' +
        '     alvo.click();' +
        '     return true;' +
        '   }' +
        ' }' +
        ' return false;' +
        '})()'));

    if (!clicou) await teclar(cdp, 'Enter');

    return clicou;
}

const EXPRESSAO_SENHA = 'Boolean(document.querySelector(\'input[type="password"]\'))';
const EXPRESSAO_SEM_SENHA = '!document.querySelector(\'input[type="password"]\')';

/* Só conta como "pronto" quando existe campo VISÍVEL (o esqueleto da SPA tem
   inputs ocultos e o teste antigo passava antes da tela montar). */
const EXPRESSAO_FORMULARIO_BUSCA = '(() => {' +
    ' const visivel = (el) => {' +
    '   if (!el) return false;' +
    '   const caixa = el.getBoundingClientRect();' +
    '   return caixa.width > 0 && caixa.height > 0;' +
    ' };' +
    ' return visivel(document.querySelector("#li_module_pf_cpf a"))' +
    '   || visivel(document.querySelector("#li_module_cpf a"))' +
    '   || visivel(document.querySelector(\'#tab_cpf input[name="cpf"]\'))' +
    '   || Array.from(document.querySelectorAll("input, textarea")).some(visivel);' +
    '})()';

/* Cloudflare: quando o site acha que é bot, o Chrome fica parado em
   "Executando verificação de segurança" ("Um momento...") e nenhuma consulta
   acontece. O texto é bem específico para não confundir com a página do SpyHub. */
const TEXTO_DESAFIO = /executando verifica|verifica[cç][aã]o de seguran|um momento[.…]|just a moment|checking your browser|ray id|contra bots maliciosos|cf-browser-verification/i;

function paginaBloqueada(texto) {
    return TEXTO_DESAFIO.test(String(texto || ''));
}

/* Texto da tela sem deixar a navegação (recarga) estourar o laço. */
async function textoSemErro(cdp) {
    try {
        return await textoPagina(cdp);
    } catch (falha) {
        return '';
    }
}

/* Espera a verificação do Cloudflare terminar (ela costuma passar sozinha quando
   a sessão é válida). true = liberou. */
async function esperarDesafio(cdp, limiteMs) {
    const limite = Math.max(1000, Number(limiteMs || PADRAO.esperaDesafio));
    const inicio = Date.now();
    let texto = '';

    while (Date.now() - inicio < limite) {
        await esperar(1500);

        texto = await textoSemErro(cdp);
        if (texto && !paginaBloqueada(texto)) return true;
    }

    return Boolean(texto) && !paginaBloqueada(texto);
}

/* A aba já está na tela do módulo COM o formulário pronto? (evita recarregar a
   página a cada CPF, que é o que mais chama a atenção do Cloudflare) */
async function jaNaTelaDoModulo(cdp, alvo) {
    let atual = '';

    try {
        atual = String(await avaliar(cdp, 'location.href') || '');
    } catch (falha) {
        return false;
    }

    const limpar = (endereco) => String(endereco || '')
        .split('#')[0].split('?')[0].replace(/\/+$/, '').toLowerCase();

    if (!atual || limpar(atual) !== limpar(alvo)) return false;

    return existe(cdp, EXPRESSAO_FORMULARIO_BUSCA);
}

/* Abre a tela de um módulo; se a sessão caiu (login no meio do caminho), refaz.
   `recarregar` força a navegação mesmo já estando na tela certa (formulário
   travado, por exemplo). */
async function garantirSessaoBusca(cdp, url, recarregar) {
    const alvo = url || URL_BUSCA;

    /* já está na tela certa: não recarrega (mais rápido e menos Cloudflare) */
    if (!recarregar && await jaNaTelaDoModulo(cdp, alvo) && !paginaBloqueada(await textoSemErro(cdp))) {
        return alvo;
    }

    await navegar(cdp, alvo);
    await esperarDomQuieto(cdp);

    if (await existe(cdp, EXPRESSAO_SENHA)) {
        await garantirLogin(cdp);
        await navegar(cdp, alvo);
        await esperarDomQuieto(cdp);
    }

    if (paginaBloqueada(await textoSemErro(cdp))) {
        await esperarDesafio(cdp);

        /* uma recarga depois da espera resolve quando a verificação já passou */
        if (paginaBloqueada(await textoSemErro(cdp))) {
            await navegar(cdp, alvo);
            await esperarDomQuieto(cdp);
            await esperarDesafio(cdp);
        }

        if (paginaBloqueada(await textoSemErro(cdp))) {
            throw erro('O SpyHub está pedindo verificação do Cloudflare ("Executando verificação de segurança"). '
                + 'Abra a janela do Chrome, espere a verificação terminar (ou clique em Verificar) e rode de novo. '
                + 'Nada foi consultado, nenhum crédito foi gasto.', 'captcha');
        }
    }

    await esperarPor(cdp, EXPRESSAO_FORMULARIO_BUSCA, 40, 500);

    return alvo;
}

/* Nomes dos campos visíveis: entra no erro para não precisar abrir o Chrome. */
async function descreverCampos(cdp) {
    try {
        const lista = await avaliar(cdp, '(() => {' +
            ' const visivel = (el) => {' +
            '   const caixa = el.getBoundingClientRect();' +
            '   return caixa.width > 0 && caixa.height > 0;' +
            ' };' +
            ' return Array.from(document.querySelectorAll("input, textarea")).filter(visivel).slice(0, 5)' +
            '   .map((el) => el.id ? ("#" + el.id)' +
            '     : (el.getAttribute("name") ? ("[name=" + el.getAttribute("name") + "]") : el.tagName.toLowerCase()));' +
            '})()');

        return Array.isArray(lista) ? lista.join(', ') : '';
    } catch (falha) {
        return '';
    }
}

/* Retrato dos campos da tela: se o motor não marca nenhum, o erro mostra o
   motivo (desabilitado, somente leitura, escondido, sem área). */
const EXPRESSAO_CAMPOS = '(() => {' +
    ' const dentro = (el) => {' +
    '   for (let no = el; no && no.nodeType === 1; no = no.parentElement) {' +
    '     const estilo = window.getComputedStyle(no);' +
    '     if (estilo.display === "none" || estilo.visibility === "hidden") return false;' +
    '   }' +
    '   return true;' +
    ' };' +
    ' return Array.from(document.querySelectorAll("input, textarea")).slice(0, 12).map((el) => {' +
    '   const caixa = el.getBoundingClientRect();' +
    '   const identidade = ((el.getAttribute("name") || "") + " " + (el.id || "")' +
    '     + " " + (el.getAttribute("placeholder") || "") + " " + (el.getAttribute("aria-label") || "")) + "";' +
    '   return {' +
    '     nome: el.id ? ("#" + el.id)' +
    '       : (el.getAttribute("name") ? ("[name=" + el.getAttribute("name") + "]") : el.tagName.toLowerCase()),' +
    '     tipo: el.type || el.tagName.toLowerCase(),' +
    '     largura: Math.round(caixa.width),' +
    '     altura: Math.round(caixa.height),' +
    '     visivel: dentro(el) && caixa.width > 0 && caixa.height > 0,' +
    '     desabilitado: Boolean(el.disabled),' +
    '     somenteLeitura: Boolean(el.readOnly),' +
    '     opacidade: String(window.getComputedStyle(el).opacity || ""),' +
    '     cpf: /cpf/i.test(identidade)' +
    '   };' +
    ' })' +
    '})();'

/* Lista os campos para o log: "2 visível(is): [name=cpf] (cpf) 220x38, ..." */
async function diagnosticarCampos(cdp) {
    let lista = [];

    try {
        lista = await avaliar(cdp, EXPRESSAO_CAMPOS) || [];
    } catch (falha) {
        return 'não consegui ler os campos (' + falha.message + ')';
    }

    if (!Array.isArray(lista) || !lista.length) return 'nenhum input/textarea na tela';

    const visiveis = lista.filter((campo) => campo.visivel);

    const detalhe = (campo) => campo.nome
        + (campo.cpf ? ' (cpf)' : ' (' + campo.tipo + ')')
        + (campo.desabilitado ? ' DESABILITADO' : '')
        + (campo.somenteLeitura ? ' SOMENTE-LEITURA' : '')
        + (campo.opacidade && campo.opacidade !== '1' ? ' opacidade=' + campo.opacidade : '')
        + ' ' + campo.largura + 'x' + campo.altura;

    if (!visiveis.length) {
        return 'nenhum campo visível — ' + lista.length + ' escondido(s): '
            + lista.map(detalhe).join(', ');
    }

    return visiveis.length + ' visível(is): ' + visiveis.map(detalhe).join(', ')
        + (lista.length > visiveis.length ? ' | ' + (lista.length - visiveis.length) + ' escondido(s)' : '');
}

/* Rótulos dos botões visíveis (diagnóstico dos módulos novos). */
async function descreverBotoes(cdp) {
    try {
        const lista = await avaliar(cdp, '(() => {' +
            ' const visivel = (el) => {' +
            '   const caixa = el.getBoundingClientRect();' +
            '   return caixa.width > 0 && caixa.height > 0;' +
            ' };' +
            ' return Array.from(document.querySelectorAll("button, [role=button], input[type=submit], a"))' +
            '   .filter(visivel)' +
            '   .map((el) => ((el.innerText || el.value || el.getAttribute("aria-label") || "") + "").trim())' +
            '   .filter((texto) => texto && texto.length <= 40)' +
            '   .slice(0, 12);' +
            '})()');

        return Array.isArray(lista) ? lista : [];
    } catch (falha) {
        return [];
    }
}

/* Lê o selo "usadas/100" do módulo antes de consultar: módulo estourado é
   marcado na hora (economiza uma consulta perdida) e módulo renovado volta. */
async function conferirCota(cdp, modulo) {
    let texto = '';

    try {
        texto = await textoPagina(cdp);
    } catch (falha) {
        return null;
    }

    const quota = quotaDoTexto(texto, modulo.chaves);

    if (quota && quota.usadas >= quota.total) {
        modulo.usadas = quota.usadas;
        modulo.total = quota.total;
        esgotarModulo(modulo, 'selo ' + quota.usadas + '/' + quota.total);
    } else if (quota) {
        liberarModulo(modulo, quota);
    } else if (textoIndicaLimite(texto)) {
        esgotarModulo(modulo, 'aviso de limite na página');
    }

    return quota;
}

/* Marca o campo de busca, digita o CPF e dispara a pesquisa. */
/* Campos da busca por NOME (módulos sem CPF: avancada-pro e avancada). A tela do
   avancada-pro pede nome + ano + mês + cidade; a da avancada pede nome +
   nascimento + cidade. O que o registro não tiver é simplesmente pulado. */
const SELETORES_CAMPO_NOME = {
    nome: ['input[name="nome"]', 'input[name="nome_persona"]', 'input[placeholder*="NOME"]'],
    nascimento: ['input[name="nascimento"]', 'input[name="data_nascimento"]'],
    ano: ['input[name="ano"]', 'input[name="nascimento_ano"]'],
    mes: ['input[name="mes"]', 'input[name="nascimento_mes"]'],
    cidade: ['input[name="cidade"]', 'input[placeholder*="CIDADE"]']
};

/* "12/03/1985", "1985-03-12" ou "1985" -> dia/mês/ano para os campos do site. */
function partesDaData(valor) {
    const texto = String(valor || '').trim();
    let achado = /(\d{2})\/(\d{2})\/(\d{4})/.exec(texto);

    if (achado) return { dia: achado[1], mes: achado[2], ano: achado[3] };

    achado = /(\d{4})-(\d{2})-(\d{2})/.exec(texto);
    if (achado) return { dia: achado[3], mes: achado[2], ano: achado[1] };

    achado = /^(\d{2})\/(\d{2})\/(\d{2,4})$/.exec(texto);
    if (achado) return { dia: achado[1], mes: achado[2], ano: achado[3] };

    achado = /^(\d{2})\/(\d{4})$/.exec(texto);
    if (achado) return { dia: '', mes: achado[1], ano: achado[2] };

    achado = /^(\d{4})$/.exec(texto);
    if (achado) return { dia: '', mes: '', ano: achado[1] };

    return null;
}

/* Valores que o registro oferece para a busca por nome: nome sempre; cidade,
   nascimento (ou ano/mês) quando o módulo pede na tela e o dump/CSV trouxe. */
function valoresDoNome(modulo, registro) {
    const campos = (Array.isArray(modulo.camposNome) && modulo.camposNome.length)
        ? modulo.camposNome
        : ['nome'];
    const data = partesDaData(registro && registro.nascimento);
    const cidade = parser.limpar((registro && registro.cidade) || '');
    const valores = [];
    const juntar = (campo, valor) => {
        const limpo = parser.limpar(valor);
        if (limpo) valores.push({ campo, valor: limpo });
    };

    campos.forEach((campo) => {
        if (campo === 'nome') juntar('nome', (registro && registro.nome) || '');
        else if (campo === 'nascimento' && data) {
            juntar('nascimento', [data.dia, data.mes, data.ano].filter(Boolean).join('/'));
        } else if (campo === 'ano' && data) juntar('ano', data.ano);
        else if (campo === 'mes' && data) juntar('mes', data.mes);
        else if (campo === 'cidade') juntar('cidade', cidade);
    });

    return valores;
}

async function marcarCampoNome(cdp, campo) {
    const seletores = SELETORES_CAMPO_NOME[campo] || [];

    if (!seletores.length) return '';

    return marcarPrimeiro(cdp, seletores);
}

async function prepararBusca(cdp, valor, modulo) {
    let campo = '';

    /* o SpyHub abre em NOME; sem trocar para a aba CPF o texto iria para o campo errado.
       A SPA pode re-renderizar depois do clique, então tenta algumas vezes. */
    for (let tentativa = 0; tentativa < 3 && !campo; tentativa += 1) {
        if (tentativa) await esperar(700);

        /* 3ª tentativa: formulário travado (campo desabilitado depois de uma
           consulta que não voltou) costuma liberar com uma recarga do módulo */
        if (tentativa === 2) {
            await garantirSessaoBusca(cdp, (modulo && modulo.url) || URL_BUSCA, true);
            await esperar(600);
        }

        await abrirAbaCpf(cdp);
        campo = await marcarPrimeiro(cdp, SELETORES_BUSCA);
    }

    if (!campo) {
        const detalhe = await diagnosticarCampos(cdp);
        throw erro('Campo de busca de CPF não encontrado em ' + ((modulo && modulo.url) || URL_BUSCA)
            + ' (o layout mudou?). Campos: ' + detalhe, 'campo-busca');
    }

    /* guarda final: o CPF SÓ entra em campo de CPF. No Tracker a tela abre na aba
       NOME — antes o número ia para "NOME OU RAZÃO SOCIAL" e a consulta era perdida. */
    if (!/cpf/i.test(campo)) {
        const abas = await avaliar(cdp, EXPRESSAO_ABA_CPF).catch(() => []);
        const lista = (Array.isArray(abas) && abas.length) ? ' Abas CPF na tela: ' + abas.join(' | ') + '.' : '';

        if (Array.isArray(abas) && abas.length) {
            throw erro('A aba CPF não abriu em ' + ((modulo && modulo.url) || URL_BUSCA)
                + ': o campo marcado é o de nome (' + campo.trim() + '), então o CPF iria para o nome '
                + 'e a consulta não foi feita (nenhum crédito gasto).'
                + (estado.erroAbaCpf ? ' Erro no clique: ' + estado.erroAbaCpf + '.' : '')
                + lista, 'aba-cpf');
        }

        throw erro('A tela ' + ((modulo && modulo.url) || URL_BUSCA)
            + ' não tem campo de CPF — página não aceita consulta por CPF (só nome). '
            + 'Campo visível: ' + campo.trim() + '. Nada foi digitado (nenhum crédito gasto).', 'sem-cpf');
    }

    const info = await avaliar(cdp, '(() => {' +
        ' const el = document.querySelector("[' + MARCADOR + ']");' +
        ' if (!el) return { maxlength: 0 };' +
        ' const max = el.getAttribute("maxlength");' +
        ' return { maxlength: max ? Number(max) : 0 };' +
        '})()') || { maxlength: 0 };

    const comMascara = Number(info.maxlength || 0) >= 14;

    if (!await preencherMarcado(cdp, valor)) {
        throw erro('Não consegui digitar o CPF no campo de busca.', 'campo-busca');
    }

    /* foto da tela antes de consultar: o resultado é o que aparecer depois */
    const textoBase = await textoPagina(cdp);

    await clicarConsultarCpf(cdp);

    await esperar(500);

    return { comMascara, campo, textoBase };
}

/* ---------- leitura dos telefones ---------- */

const RE_TELEFONE_MASCARADO = /\(?\d{2}\)?[\s.-]*[\*•]{2,}[\s.-]*(?:\d{0,5}[\s.-]*)?\d{4}/g;
const RE_TELEFONE_FORMATADO = /(?:\+?55[\s.-]*)?\(?\d{2}\)?[\s.-]*\d{4,5}[\s.-]*\d{4}/g;
const RE_TELEFONE_CRU = /\b\d{12,13}\b/g;

/* Extrai números de telefone do texto da página (com ou sem máscara). */
function extrairTelefones(texto) {
    const bruto = String(texto || '');
    const achados = [];
    const vistos = new Set();

    const adicionar = (valor, minimo) => {
        const limpo = parser.limpar(valor);
        const digitos = parser.apenasDigitos(limpo);

        if (digitos.length < (minimo || 8) || digitos.length > 13) return;
        if (vistos.has(digitos)) return;

        vistos.add(digitos);
        achados.push({ bruto: limpo, digitos, final: digitos.slice(-4), mascarado: /[\*•]/.test(limpo) });
    };

    const varrer = (regex, minimo) => {
        let achado;
        regex.lastIndex = 0;
        while ((achado = regex.exec(bruto)) !== null) adicionar(achado[0], minimo);
    };

    varrer(RE_TELEFONE_MASCARADO, 6);
    varrer(RE_TELEFONE_FORMATADO, 8);
    varrer(RE_TELEFONE_CRU, 12);

    return achados;
}

/* Procura um telefone que termine nos 4 dígitos pedidos. Ignora o próprio
   CPF pesquisado (11 dígitos) e aceita máscara tipo "(19) *****-0906". */
function acharTelefoneComFinal(texto, final4, cpf) {
    const final = parser.apenasDigitos(final4).slice(-4);
    if (final.length !== 4) return null;

    const cpfDigitos = parser.apenasDigitos(cpf);
    const telefones = extrairTelefones(texto);
    const achado = telefones.find((telefone) => telefone.digitos !== cpfDigitos
        && telefone.digitos.slice(-4) === final);

    if (achado) return achado;

    /* Plano B: máscara que o regex não fechou por causa de espaços quebrados. */
    const regex = new RegExp('(?:[\\*•]{2,})[\\s.-]*\\d{0,4}[\\s.-]*' + final, 'g');
    const mascara = regex.exec(String(texto || ''));
    if (mascara) return { bruto: mascara[0], digitos: final, final, mascarado: true };

    return null;
}

/* Linhas que só existem depois da consulta (o rodapé/instruções da tela ficam de fora). */
function textoNovoDepois(texto, base) {
    const antigas = new Set(String(base || '').split('\n').map((linha) => linha.trim()).filter(Boolean));
    return String(texto || '')
        .split('\n')
        .map((linha) => linha.trim())
        .filter((linha) => linha && !antigas.has(linha))
        .join('\n');
}

/* Espera o resultado da busca estabilizar (SPA carrega em pedaços). */
async function esperarResultadoBusca(cdp, cpf, final4, textoBase) {
    const inicio = Date.now();
    let ultimo = '';
    let estavel = 0;

    while (Date.now() - inicio < PADRAO.esperaResultado) {
        await esperar(600);

        let texto;
        try {
            texto = await textoPagina(cdp);
        } catch (falha) {
            continue;
        }

        if (/captcha|n[aã]o sou um rob|verifique que voc|cloudflare/i.test(texto)) {
            throw erro('O SpyHub pediu captcha/verificação. Resolva na janela do Chrome e rode de novo.', 'captcha');
        }

        if (RE_LIMITE_CONSULTA.test(texto)) {
            throw erro('O módulo do SpyHub informou limite de consultas/créditos.', 'limite');
        }

        if (/sess[aã]o expirada|fa[cç]a login novamente/i.test(texto)) {
            throw erro('A sessão do SpyHub expirou durante a verificação.', 'sessao');
        }

        /* só o que apareceu DEPOIS do clique conta: a tela inicial também
           tem textos com "não encontrado" nas instruções. */
        const novo = textoNovoDepois(texto, textoBase);

        const temTelefone = Boolean(acharTelefoneComFinal(novo, final4, cpf));
        const temCpf = novo.replace(/\D/g, '').indexOf(cpf) !== -1;
        const semResultado = RE_SEM_RESULTADO.test(novo);

        if (temTelefone || temCpf || semResultado) {
            if (texto === ultimo) estavel += 1;
            else {
                estavel = 0;
                ultimo = texto;
            }

            if (estavel >= 1) return texto;
            continue;
        }

        ultimo = texto;
        estavel = 0;
    }

    throw erro('Tempo esgotado esperando o resultado do CPF ' + parser.formatarCpf(cpf) + '.', 'timeout-resultado');
}

/* Consulta UM registro DENTRO de um módulo: abre a tela, digita o CPF e classifica. */
async function consultarNoModulo(cdp, modulo, registro, final4) {
    /* módulo que não tem campo de CPF (avancada/avancada-pro): a consulta é pelo
       NOME da persona, com os campos que a tela pede (ano/mês, nascimento, cidade) */
    if (modulo.porNome) return consultarPorNome(cdp, modulo, registro, final4);

    await garantirSessaoBusca(cdp, modulo.url);
    await conferirCota(cdp, modulo);

    if (modulo.esgotado) {
        throw erro('Módulo ' + modulo.nome + ' sem consultas disponíveis ('
            + modulo.usadas + '/' + modulo.total + (modulo.motivo ? ': ' + modulo.motivo : '') + ').', 'limite');
    }

    const tentativa = await prepararBusca(cdp, registro.cpf, modulo);
    let base = tentativa.textoBase;
    let texto = await esperarResultadoBusca(cdp, registro.cpf, final4, base);

    /* Alguns inputs exigem a máscara: se o site reclamou do formato, repete. */
    if (!tentativa.comMascara && !acharTelefoneComFinal(texto, final4, registro.cpf)
        && /cpf inv[aá]lido|formato inv[aá]lido|documento inv[aá]lido|d[ií]gitos inv[aá]lidos/i.test(texto)) {
        await garantirSessaoBusca(cdp, modulo.url);
        const nova = await prepararBusca(cdp, registro.cpfFormatado, modulo);
        base = nova.textoBase;
        texto = await esperarResultadoBusca(cdp, registro.cpf, final4, base);
    }

    /* a consulta foi gasta de verdade: atualiza o selo do módulo */
    atualizarCota(modulo, texto);

    /* olha primeiro o que a consulta acrescentou à tela; se nada mudou, a página inteira */
    const novo = textoNovoDepois(texto, base) || texto;
    const telefone = acharTelefoneComFinal(novo, final4, registro.cpf);

    if (telefone) {
        return {
            encontrado: true,
            telefone: telefone.bruto,
            telefoneDigitos: telefone.digitos,
            modulo: modulo.nome,
            moduloId: modulo.id,
            texto
        };
    }

    const semResultado = RE_SEM_RESULTADO.test(novo);

    return {
        encontrado: false,
        motivo: semResultado
            ? 'SpyHub não retornou resultado para este CPF'
            : 'Nenhum telefone terminando em ' + final4,
        /* trecho do retorno do site: ajuda a conferir a reprovação sem abrir o Chrome */
        retorno: parser.limpar(novo).slice(0, 400),
        modulo: modulo.nome,
        moduloId: modulo.id,
        texto
    };
}

/* Consulta um registro pelo NOME nos módulos sem campo de CPF (avancada-pro e
   avancada). Digita o nome e os dados que a tela pede, clica em CONSULTAR e
   procura o telefone com o final pedido. Sem nome no registro nada é digitado
   (código sem-nome) e o CPF segue para o próximo módulo — nenhum crédito gasto. */
async function consultarPorNome(cdp, modulo, registro, final4) {
    const valores = valoresDoNome(modulo, registro);
    const nome = valores.find((item) => item.campo === 'nome');

    if (!nome || nome.valor.length < 3) {
        throw erro('Módulo ' + modulo.nome + ' só consulta por NOME e este registro não trouxe '
            + 'um nome usável. Nada foi digitado (nenhum crédito gasto).', 'sem-nome');
    }

    await garantirSessaoBusca(cdp, modulo.url);
    await conferirCota(cdp, modulo);

    if (modulo.esgotado) {
        throw erro('Módulo ' + modulo.nome + ' sem consultas disponíveis ('
            + modulo.usadas + '/' + modulo.total + (modulo.motivo ? ': ' + modulo.motivo : '') + ').', 'limite');
    }

    const preenchidos = [];

    for (const item of valores) {
        const campo = await marcarCampoNome(cdp, item.campo);

        if (!campo) {
            /* campo opcional que não está na tela: segue com os outros */
            if (item.campo !== 'nome') continue;

            throw erro('Campo de NOME não encontrado em ' + modulo.url
                + ' (o layout mudou?). Campos: ' + await diagnosticarCampos(cdp), 'campo-nome');
        }

        if (!await preencherMarcado(cdp, item.valor)) {
            throw erro('Não consegui digitar o ' + item.campo + ' na busca por nome de '
                + modulo.nome + '.', 'campo-nome');
        }

        preenchidos.push(item.campo);
    }

    const textoBase = await textoPagina(cdp);

    await clicarConsultarCpf(cdp);
    await esperar(500);

    let texto;

    try {
        texto = await esperarResultadoBusca(cdp, registro.cpf, final4, textoBase);
    } catch (falha) {
        /* busca por nome devolve lista/“nenhum resultado”: o timeout aqui não pode
           derrubar o job — a consulta pode ter sido gasta, então o selo é relido */
        if (falha.codigo !== 'timeout-resultado') throw falha;

        texto = await textoPagina(cdp).catch(() => textoBase);
    }

    /* a consulta foi gasta de verdade: atualiza o selo do módulo */
    atualizarCota(modulo, texto);

    const novo = textoNovoDepois(texto, textoBase) || texto;
    const telefone = acharTelefoneComFinal(novo, final4, registro.cpf);

    if (telefone) {
        return {
            encontrado: true,
            telefone: telefone.bruto,
            telefoneDigitos: telefone.digitos,
            modulo: modulo.nome,
            moduloId: modulo.id,
            porNome: true,
            campos: preenchidos,
            texto
        };
    }

    const semResultado = RE_SEM_RESULTADO.test(novo);

    return {
        encontrado: false,
        motivo: semResultado
            ? 'SpyHub não retornou resultado para o nome ' + nome.valor
            : 'Nenhum telefone terminando em ' + final4 + ' na busca por nome',
        /* trecho do retorno do site: ajuda a conferir a reprovação sem abrir o Chrome */
        retorno: parser.limpar(novo).slice(0, 400),
        modulo: modulo.nome,
        moduloId: modulo.id,
        porNome: true,
        campos: preenchidos,
        texto
    };
}

/* Consulta UM registro trocando de módulo quando a cota estoura: o MESMO CPF é
   repetido no módulo seguinte (a consulta recusada pelo limite não gasta crédito). */
async function consultarRegistro(registro, job) {
    const final4 = registro.finais[0];
    const cdp = await abrir();
    const disponiveis = modulosDisponiveis();

    if (!disponiveis.length) {
        throw erro('Todos os módulos do SpyHub estão indisponíveis ('
            + estado.modulos.map((modulo) => modulo.nome + ': '
                + (modulo.motivo || (modulo.usadas + '/' + modulo.total))).join(' | ')
            + '). Espere a cota renovar ou rode "node spyhub.js mapear" para conferir os selos. '
            + 'Nenhum CPF foi consultado (nenhum crédito gasto).', 'limite');
    }

    if (job && disponiveis[0] !== estado.modulos[0]) {
        log(job, 'info', 'Usando o módulo ' + disponiveis[0].nome + ' (o anterior estourou a cota).');
    }

    for (const modulo of disponiveis) {
        try {
            return await consultarNoModulo(cdp, modulo, registro, final4);
        } catch (falha) {
            /* módulo que só consulta por nome (/search/avancada): nada foi
               digitado nem gasto — marca o módulo e repete o CPF no próximo */
            if (falha.codigo === 'sem-cpf') {
                esgotarModulo(modulo, 'página não aceita consulta por CPF (só nome)');

                if (job) {
                    log(job, 'aviso', 'Módulo ' + modulo.nome
                        + ' não tem campo de CPF (só nome) -> repetindo o CPF no próximo módulo.');
                }

                continue;
            }

            /* módulo só-nome sem nome no registro: pula sem marcar o módulo
               (a cota dele continua valendo para os outros registros) */
            if (falha.codigo === 'sem-nome') {
                if (job) {
                    log(job, 'aviso', 'Módulo ' + modulo.nome
                        + ' só consulta por nome e este registro não tem nome -> repetindo o CPF no próximo módulo.');
                }

                continue;
            }

            /* módulo só-nome com a tela alterada (sem o campo NOME) */
            if (falha.codigo === 'campo-nome') {
                esgotarModulo(modulo, 'busca por nome indisponível na tela');

                if (job) {
                    log(job, 'aviso', 'Módulo ' + modulo.nome
                        + ' sem campo de NOME utilizável -> repetindo o CPF no próximo módulo.');
                }

                continue;
            }

            if (falha.codigo !== 'limite') throw falha;

            /* cota estourada: marca o módulo e repete o CPF no próximo */
            esgotarModulo(modulo, falha.message);

            if (job) {
                log(job, 'aviso', 'Módulo ' + modulo.nome + ' no limite ('
                    + modulo.usadas + '/' + modulo.total + ') -> trocando para o próximo módulo.');
            }
        }
    }

    throw erro('Nenhum módulo do SpyHub aceitou a consulta agora ('
        + estado.modulos.map((modulo) => modulo.nome + ': '
            + (modulo.motivo || (modulo.usadas + '/' + modulo.total))).join(' | ')
        + '). Espere a cota renovar ou rode "node spyhub.js modulos" para ver os selos. '
        + 'O CPF atual não foi consultado (nenhum crédito gasto).', 'limite');
}

/* ---------- job: fila sequencial de registros ---------- */

function log(job, tipo, mensagem) {
    job.log.push({
        quando: new Date().toISOString(),
        tipo,
        mensagem: String(mensagem == null ? '' : mensagem).slice(0, 500)
    });

    if (job.log.length > MAX_LOG) job.log.splice(0, job.log.length - MAX_LOG);
}

/* aba-cpf é fatal: sem a aba CPF o CPF iria para o campo de NOME (consulta
   perdida). sem-cpf NÃO entra aqui: o módulo só-por-nome é pulado e o mesmo CPF
   segue para o próximo módulo. */
const ERROS_FATAIS = ['sem-chrome', 'sem-credenciais', 'login-recusado', 'captcha', 'limite',
    'login', 'campo-login', 'aba-cpf'];

/* Quantas vezes o job pode parar para resolver o Cloudflare antes de desistir:
   o desafio no meio da lista não pode jogar fora os CPFs já consultados. */
const MAX_RESGATES = Math.max(0, Number(process.env.SPYHUB_RESGATES_CLOUDFLARE || 2));


/* Cria o job e devolve o id; o processamento segue em background (polling). */
function iniciar(registros) {
    if (estado.job && estado.job.status === 'rodando') {
        throw erro('Já existe uma verificação em andamento. Aguarde terminar.', 'ocupado');
    }

    const lista = (Array.isArray(registros) ? registros : []).slice(0, PADRAO.limite);
    if (!lista.length) throw erro('Nenhum registro válido para verificar.', 'sem-registros');

    const job = {
        id: crypto.randomUUID(),
        status: 'rodando',
        total: lista.length,
        feitos: 0,
        aprovados: [],
        reprovados: [],
        log: [],
        erro: '',
        /* quantas vezes o job já parou para resolver o Cloudflare (ver MAX_RESGATES) */
        resgates: 0,
        iniciadoEm: new Date().toISOString(),
        finalizadoEm: null
    };

    estado.job = job;
    processar(job, lista);

    return { id: job.id, total: job.total };
}

async function reiniciarConexaoSePreciso() {
    if (estado.cdp && !await cdpVivo(estado.cdp)) {
        try {
            estado.cdp.fechar();
        } catch (falha) { /* já fechado */ }

        estado.cdp = null;
    }
}

/* Retry com espera crescente: 3 tentativas por CPF antes de reprovar. */
async function comRetry(job, registro, acao) {
    let ultima = null;

    for (let tentativa = 1; tentativa <= PADRAO.tentativas; tentativa += 1) {
        try {
            return await acao();
        } catch (falha) {
            ultima = falha;
            log(job, 'erro', registro.cpfFormatado + ': tentativa ' + tentativa + '/'
                + PADRAO.tentativas + ' falhou (' + falha.message + ')');

            if (ERROS_FATAIS.indexOf(falha.codigo) !== -1) throw falha;

            await reiniciarConexaoSePreciso();
            await esperar(1200 * tentativa);
        }
    }

    throw ultima;
}

async function processar(job, registros) {
    try {
        const ativo = moduloAtivo();

        log(job, 'info', 'Verificação iniciada: ' + registros.length + ' registro(s).');
        log(job, 'info', 'Módulos: ' + estado.modulos.map((modulo) => modulo.nome + ' ('
            + modulo.usadas + '/' + modulo.total + (modulo.esgotado ? ', esgotado' : '') + ')').join(' | ')
            + (ativo ? ' -> usando ' + ativo.nome + '.' : ' -> todos esgotados.'));

        for (const registro of registros) {
            const rotulo = registro.cpfFormatado + ' (final ' + registro.finais.join('/') + ')';
            log(job, 'info', 'Consultando ' + rotulo + '...');

            let resultado = null;

            try {
                resultado = await comRetry(job, registro, () => consultarRegistro(registro, job));
            } catch (primeira) {
                /* Cloudflare no meio da lista: espera a verificação passar e repete o
                   MESMO registro — derrubar o job aqui jogaria fora os já consultados */
                if (primeira.codigo === 'captcha' && job.resgates < MAX_RESGATES) {
                    job.resgates += 1;
                    log(job, 'aviso', 'Cloudflare pediu verificação: liberando a sessão (resgate '
                        + job.resgates + '/' + MAX_RESGATES + ') ...');

                    let liberou = false;

                    try {
                        liberou = await liberarSessao();
                    } catch (semLiberar) {
                        log(job, 'aviso', 'Não deu para liberar a sessão: ' + semLiberar.message);
                    }

                    if (liberou) {
                        log(job, 'info', 'Sessão liberada — repetindo ' + rotulo + '.');

                        try {
                            resultado = await comRetry(job, registro, () => consultarRegistro(registro, job));
                        } catch (segunda) {
                            primeira.message = segunda.message;
                            primeira.codigo = segunda.codigo;
                        }
                    }
                }

                if (!resultado) {
                    job.reprovados.push(Object.assign({}, registro, { motivo: primeira.message }));
                    log(job, 'erro', 'ERRO ' + rotulo + ' - ' + primeira.message);

                    if (ERROS_FATAIS.indexOf(primeira.codigo) !== -1) {
                        job.status = 'erro';
                        job.erro = primeira.message;
                        log(job, 'erro', 'Verificação interrompida: ' + primeira.message);
                        return;
                    }
                }
            }

            if (resultado && resultado.encontrado) {
                job.aprovados.push({
                    cnpj: registro.cnpj,
                    cnpjFormatado: registro.cnpjFormatado,
                    cpf: registro.cpf,
                    cpfFormatado: registro.cpfFormatado,
                    nome: registro.nome,
                    razaoSocial: registro.razaoSocial,
                    nomeFantasia: registro.nomeFantasia,
                    telefoneDesmascarado: registro.telefoneDesmascarado || resultado.telefone,
                    telefoneEncontrado: resultado.telefone,
                    endereco: registro.endereco,
                    finais: registro.finais.slice(),
                    modulo: resultado.modulo || '',
                    ficha: registro.ficha
                });
                log(job, 'ok', 'APROVADO ' + rotulo + ' - telefone ' + resultado.telefone
                    + (resultado.modulo ? ' [' + resultado.modulo + ']' : ''));
            } else if (resultado) {
                job.reprovados.push(Object.assign({}, registro, {
                    motivo: resultado.motivo,
                    retorno: resultado.retorno || '',
                    modulo: resultado.modulo || ''
                }));
                log(job, 'aviso', 'REPROVADO ' + rotulo + ' - ' + resultado.motivo
                    + (resultado.modulo ? ' [' + resultado.modulo + ']' : ''));
            }

            job.feitos += 1;

            if (PADRAO.intervalo) await esperar(PADRAO.intervalo);
        }

        job.status = 'concluido';
        log(job, 'ok', 'Fim: ' + job.aprovados.length + ' aprovado(s), '
            + job.reprovados.length + ' reprovado(s).');
    } catch (falha) {
        job.status = 'erro';
        job.erro = falha.message;
        log(job, 'erro', 'Falha geral: ' + falha.message);
    } finally {
        job.finalizadoEm = new Date().toISOString();
    }
}

/* ---------- estado para a tela ---------- */

function instantaneo(id) {
    const job = estado.job;
    if (!job) return null;
    if (id && job.id !== id) return null;

    return {
        id: job.id,
        status: job.status,
        total: job.total,
        feitos: job.feitos,
        progresso: job.total ? Math.round((job.feitos / job.total) * 100) : 0,
        aprovados: job.aprovados,
        reprovados: job.reprovados,
        log: job.log,
        erro: job.erro,
        iniciadoEm: job.iniciadoEm,
        finalizadoEm: job.finalizadoEm
    };
}

function status() {
    const binario = navegador.acharNavegador();
    const conectado = Boolean(estado.cdp);
    const cred = credenciais();
    const ativo = moduloAtivo();
    const modulos = descreverModulos();

    return {
        navegador: Boolean(binario),
        chrome: conectado,
        motivo: navegador.motivoIndisponivel(binario, conectado),
        headless: navegador.modoHeadless(),
        ocupado: Boolean(estado.job && estado.job.status === 'rodando'),
        porta: PORTA,
        jobId: estado.job ? estado.job.id : '',
        credenciais: Boolean(cred.usuario && cred.senha),
        urlBusca: URL_BUSCA,
        moduloAtivo: ativo ? ativo.nome : '',
        moduloQuota: ativo ? (ativo.usadas + '/' + ativo.total) : '',
        modulos
    };
}

function fechar() {
    if (estado.processo && estado.processo.pid) {
        navegador.encerrarProcesso(estado.processo.pid);
    }

    try {
        if (estado.cdp) estado.cdp.fechar();
    } catch (falha) { /* já fechado */ }

    estado.processo = null;
    estado.cdp = null;
}

/* Depois de um comando de CLI, solta o socket CDP e o processo filho do Chrome
   (sem matar a janela) para o Node terminar. Sem isso, `node spyhub.js testar`
   imprime o resultado, grava os arquivos e fica pendurado segurando a conexão. */
function encerrarCli(alvo) {
    const cdp = alvo || estado.cdp;

    try {
        if (cdp) cdp.fechar();
    } catch (falha) { /* já fechado */ }

    if (!alvo) estado.cdp = null;

    if (estado.processo && typeof estado.processo.unref === 'function') {
        estado.processo.unref();
    }
}

/* ---------- CLI de teste ---------- */

async function acompanharConsole(id) {
    let vistos = 0;

    while (true) {
        const job = instantaneo(id);
        if (!job) throw new Error('Job não encontrado.');

        job.log.slice(vistos).forEach((linha) => {
            console.log('[' + linha.quando.slice(11, 19) + '] ' + linha.mensagem);
        });
        vistos = job.log.length;

        if (job.status !== 'rodando') {
            console.log('\nAprovados: ' + job.aprovados.length + ' | Reprovados: ' + job.reprovados.length);
            console.log(JSON.stringify({
                status: job.status,
                erro: job.erro,
                aprovados: job.aprovados,
                reprovados: job.reprovados.map((item) => ({
                    cpf: item.cpfFormatado,
                    finais: item.finais,
                    motivo: item.motivo,
                    retorno: item.retorno || ''
                }))
            }, null, 2));

            /* mesmos arquivos que o painel exporta, para conferir offline */
            const arquivoCsv = path.join(process.cwd(), 'aprovados-spyhub.csv');
            const arquivoTxt = path.join(process.cwd(), 'reprovados-spyhub.txt');

            fs.writeFileSync(arquivoCsv, '\uFEFF' + parser.csvDeAprovados(job.aprovados), 'utf8');
            fs.writeFileSync(arquivoTxt, parser.txtDeReprovados(job.reprovados), 'utf8');

            console.log('\nArquivos: ' + arquivoCsv + ' | ' + arquivoTxt);
            return job;
        }

        await esperar(1500);
    }
}

/* Links de módulo do SpyHub (menu lateral): cada /search/<slug> vira um módulo
   no mapa. O nome vem do texto do link; o resto (selo e campo de CPF) é lido
   depois, visitando cada módulo. */
const EXPRESSAO_MENU = [
    '(() => {',
    ' const vistos = {};',
    ' const lista = [];',
    ' const limpar = (valor) => String(valor == null ? "" : valor).replace(/\\s+/g, " ").trim();',
    ' Array.from(document.querySelectorAll("a[href]")).forEach((el) => {',
    '   let href = "";',
    '   try { href = String(el.href || el.getAttribute("href") || ""); } catch (falha) { return; }',
    '   if (!/\\/search\\/[a-z0-9._-]+/i.test(href)) return;',
    '   const url = href.split("#")[0].split("?")[0].replace(/\\/+$/, "");',
    '   const trecho = url.slice(url.lastIndexOf("/") + 1).toLowerCase();',
    '   if (!trecho || vistos[trecho]) return;',
    '   vistos[trecho] = true;',
    '   lista.push({',
    '     id: trecho,',
    '     nome: limpar(el.innerText || el.textContent || "").slice(0, 60) || trecho,',
    '     url,',
    '     pai: limpar((el.parentElement && (el.parentElement.id || el.parentElement.className)) || "").slice(0, 60)',
    '   });',
    ' });',
    ' return lista;',
    '})()'
].join('\n');

/* Todos os links internos do painel (caminho + texto): serve para conferir se
   existe alguma tela de consulta fora de /search/ que o mapa deveria incluir. */
const EXPRESSAO_LINKS = [
    '(() => {',
    ' const vistos = {};',
    ' const lista = [];',
    ' const texto = (el) => String(el.innerText || el.textContent || "").trim().slice(0, 60);',
    ' Array.from(document.querySelectorAll("a[href]")).forEach((el) => {',
    '   let caminho = "";',
    '   try {',
    '     const u = new URL(el.href);',
    '     if (u.origin === location.origin) caminho = "/" + u.pathname.split("/").filter(Boolean).join("/");',
    '   } catch (falha) { return; }',
    '   if (!caminho || caminho === "/" || vistos[caminho]) return;',
    '   vistos[caminho] = true;',
    '   lista.push({ caminho, texto: texto(el) });',
    ' });',
    ' return lista.slice(0, 120);',
    '})()'
].join('\n');

/* Rotas de consulta que a SPA conhece, inclusive as que o menu não mostra hoje
   (grupo fechado, plano diferente): varre o HTML da página e os bundles JS do
   próprio painel atrás de "/search/<slug>". Assim o mapa enxerga módulo
   escondido, que é reserva de cota — e não só os três que aparecem no menu. */
const EXPRESSAO_ROTAS = [
    '(() => {',
    ' const achados = {};',
    ' const guardar = (texto) => {',
    '   const fonte = String(texto || "");',
    '   const re = /\\/search\\/([a-z0-9._-]{2,30})/gi;',
    '   let achado = re.exec(fonte);',
    '   while (achado) { achados[String(achado[1]).toLowerCase()] = true; achado = re.exec(fonte); }',
    ' };',
    ' guardar(document.documentElement ? document.documentElement.innerHTML : "");',
    ' const recursos = (window.performance && performance.getEntriesByType)',
    '   ? performance.getEntriesByType("resource") : [];',
    ' const vistos = {};',
    ' const fontes = Array.from(document.scripts || []).map((el) => el.src)',
    '   .concat(recursos.map((item) => (item && item.name) || ""))',
    '   .map((src) => String(src || ""))',
    '   .filter((src, indice, lista) => lista.indexOf(src) === indice)',
    '   .filter((src) => {',
    '     if (!src || src.indexOf(location.origin) !== 0) return false;',
    '     const limpo = src.toLowerCase().split("?")[0].split("#")[0];',
    '     return limpo.slice(-3) === ".js" || limpo.slice(-5) === ".json";',
    '   })',
    ' return Promise.all(fontes.slice(0, 30).map((src) => fetch(src).then((r) => r.text()).catch(() => "")))',
    '   .then((textos) => { textos.forEach(guardar); return Object.keys(achados).sort(); });',
    '})()'
].join('\n');

/* Título real da tela (h1..h4 ou <title>): é o nome que ancora o selo X/Y do
   módulo descoberto pelo código, que ainda não tem nome no menu. */
const EXPRESSAO_TITULO = '(function () {'
    + ' const h = document.querySelector("h1, h2, h3, h4");'
    + ' const texto = (h && h.innerText) || document.title || "";'
    + ' return String(texto).replace(/\\s+/g, " ").trim().slice(0, 60);'
    + '})()';

/* Nomes dos campos visíveis (name=...): diz se a tela aceita CPF ou NOME e, no
   caso do nome, se ela pede nascimento / ano+mês / cidade (busca por nome). */
const EXPRESSAO_NOMES = '(function () {' +
    ' const visivel = (el) => {' +
    '   if (el.disabled) return false;' +
    '   const caixa = el.getBoundingClientRect();' +
    '   return caixa.width > 0 && caixa.height > 0;' +
    ' };' +
    ' const nomes = Array.from(document.querySelectorAll("input[name], select[name]"))' +
    '   .filter(visivel).map((el) => String(el.getAttribute("name") || "").toLowerCase());' +
    ' return Array.from(new Set(nomes)).slice(0, 30);' +
    '})()';

const CAMPOS_NOME_CONHECIDOS = ['nome', 'nascimento', 'ano', 'mes', 'cidade'];

/* Quais campos da busca por nome estão na tela agora (nome, ano/mês, cidade). */
async function camposNomeVisiveis(cdp) {
    const nomes = await avaliar(cdp, EXPRESSAO_NOMES).catch(() => []);
    const lista = Array.isArray(nomes) ? nomes : [];

    return CAMPOS_NOME_CONHECIDOS.filter((campo) => lista.indexOf(campo) !== -1);
}

/* Diagnóstico dos módulos: abre cada URL, mostra o selo X/100, os campos, as abas
   CPF e os botões visíveis. NÃO consulta ninguém (não gasta crédito) — serve para
   ver qual módulo está disponível e como o layout de cada um está hoje. */
async function diagnosticarModulos() {
    const cdp = await abrir();
    await garantirLogin(cdp);

    const saida = [];

    for (const modulo of estado.modulos) {
        await garantirSessaoBusca(cdp, modulo.url, true);

        const texto = await textoSemErro(cdp);
        const quota = quotaDoTexto(texto, modulo.chaves);

        if (quota) {
            modulo.usadas = quota.usadas;
            modulo.total = quota.total;
            modulo.esgotado = quota.usadas >= quota.total;
        }

        const abasCpf = await avaliar(cdp, EXPRESSAO_ABA_CPF).catch(() => []);
        let campoCpf = await campoCpfVisivel(cdp);

        /* a tela abre na aba NOME: clica no CPF para conferir se o campo existe */
        if (!campoCpf && Array.isArray(abasCpf) && abasCpf.length) {
            await abrirAbaCpf(cdp);
            campoCpf = await campoCpfVisivel(cdp);
        }

        saida.push({
            id: modulo.id,
            nome: modulo.nome,
            url: modulo.url,
            selo: quota ? (quota.usadas + '/' + quota.total) : 'não encontrado',
            esgotado: modulo.esgotado,
            porNome: modulo.porNome === true,
            avisoDeLimite: textoIndicaLimite(texto),
            desafio: paginaBloqueada(texto),
            abasCpf: Array.isArray(abasCpf) ? abasCpf : [],
            campoCpf: campoCpf || 'não',
            camposNome: await camposNomeVisiveis(cdp),
            campos: await diagnosticarCampos(cdp),
            botoes: await descreverBotoes(cdp)
        });
    }

    console.log(JSON.stringify(saida, null, 2));
    return saida;
}

/* Junta todas as pistas de módulo do painel: a lista curada (sempre primeiro —
   o Tracker é quem devolve o número certo), os links /search/<slug> do menu e as
   rotas que só aparecem no HTML/bundles da SPA. Devolve na ordem de uso, com a
   origem de cada candidato. */
async function candidatosDeModulos(cdp) {
    const menu = await avaliar(cdp, EXPRESSAO_MENU).catch(() => []);
    const rotas = await avaliar(cdp, EXPRESSAO_ROTAS).catch(() => []);
    const lista = [];
    const vistos = {};

    console.log('[spyhub] pistas do painel: menu ' + (Array.isArray(menu) ? menu.length : 0)
        + ' link(s) /search | código ' + (Array.isArray(rotas) ? rotas.length : 0) + ' rota(s)'
        + (Array.isArray(rotas) && rotas.length ? ' -> ' + rotas.join(', ') : ''));

    const juntar = (id, nome, url, origem) => {
        const limpa = String(url || '').replace(/\/+$/, '');
        const chave = limpa.toLowerCase();

        if (!/^https?:/i.test(limpa) || vistos[chave]) return;

        vistos[chave] = true;
        lista.push({
            id: String(id || limpa.split('/').pop().toLowerCase()),
            nome: String(nome || id || limpa).slice(0, 60),
            url: limpa,
            origem
        });
    };

    MODULOS.forEach((modulo) => juntar(modulo.id, modulo.nome, modulo.url, 'curado'));
    (Array.isArray(menu) ? menu : []).forEach((item) => juntar(item.id, item.nome, item.url, 'menu'));
    (Array.isArray(rotas) ? rotas : []).forEach((slug) => {
        juntar(slug, 'Consulta ' + String(slug).replace(/[-_]+/g, ' '),
            URL_BASE + '/search/' + slug, 'codigo');
    });

    return lista;
}

function resumirOrigens(lista) {
    const contagem = {};

    (Array.isArray(lista) ? lista : []).forEach((item) => {
        const origem = item.origem || 'outro';
        contagem[origem] = (contagem[origem] || 0) + 1;
    });

    return Object.keys(contagem).map((origem) => origem + ': ' + contagem[origem]).join(', ');
}

/* Mapeia TODOS os módulos de consulta que o painel oferece hoje: lê o menu do
   SpyHub, visita cada módulo e grava nome, URL, selo X/Y e se a tela aceita CPF
   em spyhub-modulos.json. É esse mapa que o motor usa para trocar de módulo
   quando um estoura a cota. Não consulta ninguém (0 crédito). */
async function mapearModulos() {
    const cdp = await abrir();
    await garantirLogin(cdp);
    await garantirSessaoBusca(cdp, URL_BUSCA, true);

    const ordenados = await candidatosDeModulos(cdp);

    console.log('[spyhub] candidatos de módulo: ' + ordenados.length
        + ' (' + resumirOrigens(ordenados) + ')');

    ordenados.filter((item) => item.origem !== 'curado')
        .forEach((item) => console.log('  [' + item.origem + '] ' + item.nome + ' -> ' + item.url));


    /* outros links do painel: prova se existe consulta fora de /search/ */
    const links = await avaliar(cdp, EXPRESSAO_LINKS).catch(() => []);
    const outros = (Array.isArray(links) ? links : [])
        .filter((item) => String(item.caminho || '').indexOf('/search/') !== 0);

    if (outros.length) {
        console.log('[spyhub] outros links do painel (não são consulta por CPF):');
        outros.slice(0, 25).forEach((item) => console.log('  ' + item.caminho
            + (item.texto ? ' | ' + item.texto : '')));
    }

    const mapa = [];

    for (const modulo of ordenados) {
        if (mapa.length >= 30) break;

        const entrada = {
            id: modulo.id,
            nome: modulo.nome,
            url: modulo.url,
            chaves: chavesDoNome(modulo.nome, modulo.url),
            selo: '',
            aceitaCpf: false,
            aceitaNome: false,
            camposNome: [],
            observacao: ''
        };

        try {
            await garantirSessaoBusca(cdp, modulo.url, true);

            const texto = await textoSemErro(cdp);
            const bloqueado = paginaBloqueada(texto);

            /* módulo descoberto no código ainda vem com nome de slug: o título
               real da tela é que ancora o selo X/Y */
            if (modulo.origem === 'codigo' && !bloqueado) {
                const titulo = await avaliar(cdp, EXPRESSAO_TITULO).catch(() => '');

                if (titulo) {
                    entrada.nome = String(titulo).slice(0, 60);
                    entrada.chaves = chavesDoNome(entrada.nome, modulo.url);
                }
            }

            const quota = quotaDoTexto(texto, entrada.chaves);

            if (quota) entrada.selo = quota.usadas + '/' + quota.total;

            if (bloqueado) entrada.observacao = 'Cloudflare na tela';
            else if (textoIndicaLimite(texto)) entrada.observacao = 'aviso de limite na página';

            /* rota que não existe: a SPA cai em outra tela — não entra no mapa */
            const caminho = String(await avaliar(cdp, 'location.pathname').catch(() => '') || '');
            const slug = String(modulo.url).split('/').pop().toLowerCase();
            const ficou = caminho.replace(/\/+$/, '').split('/').pop().toLowerCase() === slug;

            if (!ficou && !bloqueado) {
                console.log('  [fora] ' + entrada.nome + ' -> ' + modulo.url
                    + ' | a tela abriu em ' + (caminho || '(outra)'));
                continue;
            }

            let campo = await campoCpfVisivel(cdp);

            /* a tela abre na aba NOME: clica no CPF para ver se existe */
            if (!campo) {
                const abas = await avaliar(cdp, EXPRESSAO_ABA_CPF).catch(() => []);

                if (Array.isArray(abas) && abas.length) {
                    await abrirAbaCpf(cdp);
                    campo = await campoCpfVisivel(cdp);
                }
            }

            entrada.aceitaCpf = Boolean(campo);

            /* a mesma tela diz se a busca é por NOME e o que ela pede
               (nascimento ou ano+mês, cidade) — vira a reserva por nome */
            const camposNome = await camposNomeVisiveis(cdp);
            entrada.camposNome = camposNome;
            entrada.aceitaNome = !entrada.aceitaCpf && camposNome.indexOf('nome') !== -1;

            if (!entrada.aceitaCpf && !entrada.observacao) {
                entrada.observacao = entrada.aceitaNome
                    ? 'sem CPF: busca por nome (' + camposNome.join(', ') + ')'
                    : 'sem campo de CPF/NOME reconhecido (não entra na troca)';
            }

            console.log('  ' + (entrada.aceitaCpf ? '[CPF ]' : (entrada.aceitaNome ? '[nome]' : '[?   ]'))
                + ' ' + entrada.nome
                + ' -> ' + entrada.url + ' | selo ' + (entrada.selo || 'não encontrado')
                + (entrada.aceitaNome ? ' | campos nome: ' + entrada.camposNome.join(', ') : '')
                + (entrada.observacao ? ' | ' + entrada.observacao : ''));
        } catch (falha) {
            entrada.observacao = String(falha.message || '').slice(0, 160);
            console.log('  [erro] ' + entrada.nome + ' -> ' + modulo.url + ' | ' + falha.message);

            if (falha.codigo === 'captcha') throw falha;
        }

        mapa.push(entrada);
    }

    const arquivo = gravarMapa(mapa);
    const comCpf = mapa.filter((item) => item.aceitaCpf).map((item) => item.nome);
    const porNome = mapa.filter((item) => !item.aceitaCpf && item.aceitaNome).map((item) => item.nome);
    const semCpf = mapa.filter((item) => !item.aceitaCpf && !item.aceitaNome).map((item) => item.nome);

    console.log('\nMapa salvo em ' + arquivo);
    console.log('Troca automática: ' + (comCpf.join(' -> ') || '(nenhum módulo com CPF)')
        + (porNome.length ? ' | reserva por nome: ' + porNome.join(' -> ') : '')
        + (semCpf.length ? ' | pulando: ' + semCpf.join(', ') : ''));
    console.log('Reinicie o painel para o motor carregar o mapa novo. Nenhum crédito foi usado.');

    return mapa;
}

/* Espera o Cloudflare liberar e para no 1º módulo. Não consulta (0 crédito). */
async function liberarSessao() {
    const cdp = await abrir();
    await garantirLogin(cdp);
    await navegar(cdp, URL_BUSCA);
    await esperarDomQuieto(cdp);

    let texto = await textoSemErro(cdp);

    for (let rodada = 1; rodada <= 3 && paginaBloqueada(texto); rodada += 1) {
        console.log('[spyhub] verificação do Cloudflare na tela (rodada ' + rodada + '/3) — esperando...');
        await esperarDesafio(cdp);
        texto = await textoSemErro(cdp);

        if (!paginaBloqueada(texto)) break;

        await navegar(cdp, URL_BUSCA);
        await esperarDomQuieto(cdp);
        texto = await textoSemErro(cdp);
    }

    if (paginaBloqueada(texto)) {
        console.log('O Cloudflare continua pedindo verificação. Abra a janela do Chrome, '
            + 'conclua a verificação e rode de novo (nenhum crédito foi usado).');
        return false;
    }

    console.log('Sessão liberada: ' + URL_BUSCA + ' abriu sem verificação (nenhum crédito usado).');
    return true;
}

/* Foto da tela atual (ou da url): URL, desafio, campos, abas CPF, botões e iframes.
   Salva debug-spyhub.png/txt. NÃO consulta (0 crédito). */
async function diagnosticarPagina(url) {
    const cdp = await abrir();
    await garantirLogin(cdp);

    const alvo = url || '';

    if (alvo) await garantirSessaoBusca(cdp, alvo, true);

    let atual = '';
    try {
        atual = String(await avaliar(cdp, 'location.href') || '');
    } catch (falha) { /* aba trocando */ }

    const texto = await textoSemErro(cdp);
    const abas = await avaliar(cdp, EXPRESSAO_ABA_CPF).catch(() => []);
    const iframes = await avaliar(cdp, 'Array.from(document.querySelectorAll("iframe")).map((el) => el.src || "(sem src)").slice(0, 5)')
        .catch(() => []);

    console.log('URL: ' + (atual || alvo || '(sem url)'));
    console.log('Desafio do Cloudflare: ' + (paginaBloqueada(texto) ? 'SIM (tela "Um momento...")' : 'não'));
    console.log('Campo de CPF visível: ' + ((await campoCpfVisivel(cdp)) || 'não'));
    console.log('Abas CPF na tela: ' + ((Array.isArray(abas) && abas.join(' | ')) || 'nenhuma'));
    console.log('Campos: ' + await diagnosticarCampos(cdp));
    console.log('Botões: ' + (((await descreverBotoes(cdp)) || []).join(' | ') || 'nenhum'));
    console.log('Iframes: ' + ((Array.isArray(iframes) && iframes.join(' | ')) || 'nenhum'));
    console.log('Texto (300): ' + texto.slice(0, 300).split('\n').join(' | '));

    try {
        const captura = await cdp.enviar('Page.captureScreenshot', { format: 'png' });

        if (captura && captura.data) {
            fs.writeFileSync(path.join(process.cwd(), 'debug-spyhub.png'), Buffer.from(captura.data, 'base64'));
            fs.writeFileSync(path.join(process.cwd(), 'debug-spyhub.txt'), texto, 'utf8');
            console.log('Print: debug-spyhub.png | texto: debug-spyhub.txt');
        }
    } catch (falha) {
        console.log('Não consegui salvar o print: ' + falha.message);
    }

    return true;
}

/* Testa a troca para a aba CPF (sem digitar e sem consultar). */
async function experimentarAbaCpf(url) {
    const cdp = await abrir();
    await garantirLogin(cdp);

    const alvo = url || URL_BUSCA;
    await garantirSessaoBusca(cdp, alvo);

    const antes = await campoCpfVisivel(cdp);
    const abas = await avaliar(cdp, EXPRESSAO_ABA_CPF).catch(() => []);
    const clique = await abrirAbaCpf(cdp);
    const depois = await campoCpfVisivel(cdp);

    console.log('URL: ' + alvo);
    console.log('Desafio do Cloudflare: ' + (paginaBloqueada(await textoSemErro(cdp)) ? 'SIM' : 'não'));
    console.log('Abas CPF na tela: ' + ((Array.isArray(abas) && abas.join(' | ')) || 'nenhuma'));
    console.log('Campo de CPF antes: ' + (antes || 'não'));
    console.log('Clique na aba: ' + (clique || 'não abriu'));
    console.log('Campo de CPF depois: ' + (depois || 'não'));
    if (estado.erroAbaCpf) console.log('Motivo: ' + estado.erroAbaCpf);
    console.log(depois
        ? 'OK: a aba CPF abriu (nenhum crédito usado).'
        : 'PARADO: a aba CPF não abriu — o motor devolveria aba-cpf sem digitar o CPF.');

    return Boolean(depois);
}

/* Por que o campo não foi marcado: estado de cada campo da tela. */
async function conferirCampos(url) {
    const cdp = await abrir();
    await garantirLogin(cdp);

    const alvo = url || URL_BUSCA;
    await garantirSessaoBusca(cdp, alvo);

    console.log('URL: ' + alvo);
    console.log('Desafio do Cloudflare: ' + (paginaBloqueada(await textoSemErro(cdp)) ? 'SIM' : 'não'));
    console.log('Campos: ' + await diagnosticarCampos(cdp));
    console.log('Campo de CPF visível: ' + ((await campoCpfVisivel(cdp)) || 'não'));
    console.log('O motor marcaria: ' + ((await marcarPrimeiro(cdp, SELETORES_BUSCA)) || 'NENHUM'));

    return true;
}

/* Confere ONDE o CPF seria digitado — sem clicar em CONSULTAR (não gasta consulta).
   É o teste do bug "CPF no campo do nome". */
async function conferirCampo(cpf, url) {
    const cdp = await abrir();
    await garantirLogin(cdp);

    const alvo = url || URL_BUSCA;
    await garantirSessaoBusca(cdp, alvo);

    const valor = parser.apenasDigitos(cpf || '') || '52998224725';
    const campoCpfAntes = await campoCpfVisivel(cdp);

    if (!campoCpfAntes) await abrirAbaCpf(cdp);

    const campo = await marcarPrimeiro(cdp, SELETORES_BUSCA);
    const abas = await avaliar(cdp, EXPRESSAO_ABA_CPF).catch(() => []);

    console.log('URL: ' + alvo);
    console.log('Desafio do Cloudflare: ' + (paginaBloqueada(await textoSemErro(cdp)) ? 'SIM' : 'não'));
    console.log('Campo de CPF visível antes: ' + (campoCpfAntes || 'não'));
    console.log('Abas CPF na tela: ' + ((Array.isArray(abas) && abas.join(' | ')) || 'nenhuma'));
    console.log('Campo escolhido: ' + (campo || 'NENHUM'));
    console.log('Parece campo de CPF: ' + (/cpf/i.test(campo) ? 'sim' : 'não'));

    if (!campo) {
        console.log('PARADO: nenhum campo marcado (o motor devolveria campo-busca).');
        return false;
    }

    if (!/cpf/i.test(campo)) {
        console.log('PARADO: o CPF NÃO seria digitado aqui (o motor pararia antes de consultar).');
        return false;
    }

    await preencherMarcado(cdp, valor);

    const digitado = String(await avaliar(cdp, '(() => {' +
        ' const el = document.querySelector("[' + MARCADOR + ']");' +
        ' return el ? (el.value || "") : "";' +
        '})()') || '');

    console.log('Valor no campo: "' + digitado + '" (esperado ' + valor + ')');
    console.log(digitado.indexOf(valor) >= 0
        ? 'OK: o CPF entrou no campo certo. CONSULTAR não foi clicado (nenhum crédito usado).'
        : 'ATENÇÃO: o valor não confere com o CPF.');

    /* limpa o campo para não deixar CPF pendurado na tela */
    await preencherMarcado(cdp, '');

    return digitado.indexOf(valor) >= 0;
}

/* Confere ONDE o nome seria digitado nos módulos de busca por NOME — sem clicar em
   CONSULTAR (não gasta consulta). Uso:
   node spyhub.js nome "FULANO DA SILVA" [url] [nascimento] [cidade] */
async function conferirCampoNome(nome, url, nascimento, cidade) {
    const cdp = await abrir();
    await garantirLogin(cdp);

    const alvo = url || 'https://app.spyhub.io/search/avancada';
    await garantirSessaoBusca(cdp, alvo);

    const naTela = await camposNomeVisiveis(cdp);
    const modulo = { nome: 'diagnóstico', url: alvo, camposNome: (naTela && naTela.length) ? naTela : ['nome'] };
    const valores = valoresDoNome(modulo, { nome, nascimento, cidade });

    console.log('URL: ' + alvo);
    console.log('Desafio do Cloudflare: ' + (paginaBloqueada(await textoSemErro(cdp)) ? 'SIM' : 'não'));
    console.log('Campos de nome na tela: ' + ((naTela && naTela.join(' | ')) || 'nenhum'));
    console.log('Seria preenchido: ' + (valores.map((item) => item.campo + '="' + item.valor + '"').join(' | ') || 'nada'));

    if (!valores.length) {
        console.log('PARADO: o registro não tem nome usável (o motor devolveria sem-nome sem digitar nada).');
        return false;
    }

    const preenchidos = [];

    for (const item of valores) {
        const campo = await marcarCampoNome(cdp, item.campo);

        if (!campo) continue;
        if (!await preencherMarcado(cdp, item.valor)) continue;

        preenchidos.push(item.campo);
    }

    const lidos = await avaliar(cdp, '(() => {' +
        ' const saida = {};' +
        ' Array.from(document.querySelectorAll("input, select")).forEach((el) => {' +
        '   const rotulo = String(el.getAttribute("name") || el.getAttribute("placeholder") || "").toLowerCase();' +
        '   if (rotulo) saida[rotulo] = String(el.value || "");' +
        ' });' +
        ' return saida;' +
        '})()').catch(() => ({}));

    console.log('Campos preenchidos: ' + (preenchidos.join(' | ') || 'nenhum'));
    console.log('Valores na tela: ' + (JSON.stringify(lidos) || '{}'));

    /* limpa o que foi digitado para não deixar nome pendurado na tela */
    for (const item of valores) {
        const campo = await marcarCampoNome(cdp, item.campo);

        if (campo) await preencherMarcado(cdp, '');
    }

    const falhou = valores.filter((item) => preenchidos.indexOf(item.campo) === -1);

    console.log(falhou.length
        ? 'ATENÇÃO: não preenchi ' + falhou.map((item) => item.campo).join(', ') + ' (campo fora da tela ou layout novo).'
        : 'OK: o nome entrou nos campos certos. CONSULTAR não foi clicado (nenhum crédito usado).');

    return falhou.length === 0;
}

async function principal() {
    try {
        const comando = process.argv[2];
        const caminho = process.argv[3];

        if (comando === 'status') {
            console.log(JSON.stringify(status(), null, 2));
            return;
        }

        if (comando === 'modulos') {
            await diagnosticarModulos();
            return;
        }

        if (comando === 'mapear') {
            await mapearModulos();
            return;
        }

        if (comando === 'pagina' || comando === 'tela') {
            await diagnosticarPagina(caminho);
            return;
        }

        if (comando === 'aba') {
            await experimentarAbaCpf(caminho);
            return;
        }

        if (comando === 'campo') {
            await conferirCampo(caminho, process.argv[4]);
            return;
        }

        if (comando === 'nome') {
            await conferirCampoNome(caminho, process.argv[4], process.argv[5], process.argv[6]);
            return;
        }

        if (comando === 'campos') {
            await conferirCampos(caminho);
            return;
        }

        if (comando === 'liberar') {
            await liberarSessao();
            return;
        }

        if (comando === 'fechar') {
            fechar();
            console.log('Chrome do SpyHub fechado.');
            return;
        }

        if ((comando === 'analisar' || comando === 'testar') && caminho) {
            const analise = parser.parseEntrada(fs.readFileSync(caminho, 'utf8'));

            console.log('Formato: ' + analise.formato + ' | registros: ' + analise.total
                + ' | ignorados: ' + analise.ignoradosTotal);

            if (comando === 'analisar') {
                console.log(JSON.stringify({
                    registros: analise.registros.map((item) => ({
                        cpf: item.cpfFormatado,
                        nome: item.nome,
                        finais: item.finais,
                        nascimento: item.nascimento,
                        cidade: item.cidade,
                        cnpj: item.cnpjFormatado,
                        empresa: item.nomeFantasia,
                        telefone: item.telefoneDesmascarado
                    })),
                    ignorados: analise.ignorados
                }, null, 2));
                return;
            }

            if (!analise.total) return;

            const { id } = iniciar(analise.registros);
            await acompanharConsole(id);
            return;
        }

        console.log([
            'Motor de Verificação SpyHub (QGC TEAM by JV).',
            '',
            'Uso:',
            '  node spyhub.js testar <arquivo.txt|csv>   verifica de verdade e mostra o JSON',
            '  node spyhub.js analisar <arquivo>         só o parser (não abre o Chrome)',
            '  node spyhub.js modulos                    selo X/Y, campos, abas CPF e botões de cada módulo',
            '  node spyhub.js mapear                     descobre TODOS os módulos do painel e grava o mapa da troca automática',
            '  node spyhub.js pagina [url]              tela atual (ou a url): campos, abas CPF e print (debug-spyhub.png)',
            '  node spyhub.js aba [url]                  testa a troca para a aba CPF (não gasta consulta)',
            '  node spyhub.js campo [cpf] [url]          digita o CPF e mostra o campo escolhido (não consulta)',
            '  node spyhub.js campos [url]               estado de cada campo (desabilitado/oculto) sem digitar',
            '  node spyhub.js nome "FULANO DA SILVA" [url] [nascimento] [cidade]   preenche a busca por nome (não consulta)',
            '  node spyhub.js liberar                    abre o 1º módulo e espera o Cloudflare liberar',
            '  node spyhub.js status                     estado do Chrome/sessão/credenciais',
            '  node spyhub.js fechar                     fecha o Chrome dedicado',
            '',
            'Módulos (cada URL tem a própria cota): ' + estado.modulos.map((modulo) => modulo.nome
                + ' (' + (modulo.semCpf ? 'só nome' : modulo.usadas + '/' + modulo.total) + ')').join(' | '),
            'Quando um estoura a cota, o mesmo CPF é consultado no próximo automaticamente.',
            '`node spyhub.js mapear` atualiza o mapa (spyhub-modulos.json) com os módulos que o painel oferece hoje.',
            '',
            'No painel, os endpoints são POST /api/spyhub/verificar e GET /api/spyhub/jobs/:id.'
        ].join('\n'));
    } finally {
        /* o trabalho terminou: solta o socket (senão o Node fica vivo para sempre) */
        encerrarCli();
    }
}

module.exports = {
    iniciar,
    instantaneo,
    status,
    fechar,
    encerrarCli,
    credenciais,
    extrairTelefones,
    acharTelefoneComFinal,
    textoNovoDepois,
    /* tela bloqueada pelo Cloudflare (testável sem abrir o Chrome) */
    paginaBloqueada,
    /* JS gerado para a aba CPF: o teste compila as expressões (pega erro de sintaxe) */
    EXPRESSAO_CAMPO_CPF,
    EXPRESSAO_ABA_CPF,
    CLIQUE_ABA_CPF,
    EXPRESSAO_CAMPOS,
    /* módulos e cota (testável sem abrir o Chrome) */
    quotaDoTexto,
    quotasDoTexto,
    textoIndicaLimite,
    descreverModulos,
    modulosDoMotor: () => estado.modulos,
    modulosDisponiveis,
    esgotarModulo,
    liberarModulo,
    atualizarCota,
    /* mapa dos módulos do painel (spyhub-modulos.json) — troca automática na cota */
    CAMINHO_MAPA,
    lerMapa,
    gravarMapa,
    montarModulos,
    chavesDoNome,
    cotaDoSelo,
    EXPRESSAO_MENU,
    EXPRESSAO_LINKS,
    EXPRESSAO_ROTAS,
    EXPRESSAO_TITULO,
    EXPRESSAO_NOMES,
    candidatosDeModulos,
    resumirOrigens,
    /* busca por NOME (módulos sem CPF: avancada/avancada-pro) */
    partesDaData,
    valoresDoNome,
    camposNomeVisiveis,
    SELETORES_CAMPO_NOME,
    RE_SEM_RESULTADO,
    PADRAO,
    URL_LOGIN,
    URL_BUSCA,
    MODULOS
};

if (require.main === module) {
    principal().catch((falha) => {
        console.error('Erro: ' + falha.message);
        process.exitCode = 1;
    });
}
