/*
 * QGC TEAM by JV - Testes da lista de campanhas enviadas
 *
 * Garante a organização pedida para a tela Campanhas:
 *   - as campanhas já enviadas ficam separadas por colaborador (quem enviou);
 *   - o select "Analisar envios de" mostra um colaborador por vez;
 *   - o cartão mostra a hora do envio e uma lista só de estatísticas da campanha
 *     (enviados, entregues, lidos, falhas, fila) no pé do cartão;
 *   - o painel de cima resume enviados, entregues, lidos e falhas do filtro.
 *
 * Roda com: node test-campanhas-colaborador.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const raiz = __dirname;
const dormir = (ms) => new Promise((resolver) => setTimeout(resolver, ms));

/* ---------------- DOM falso (só o que a tela usa) ---------------- */

const elementos = {};

function elemento(id) {
    if (elementos[id]) return elementos[id];

    const dados = {
        id,
        value: '',
        textContent: '',
        options: [],
        dataset: {},
        children: [],
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        querySelectorAll: () => [],
        querySelector: () => null,
        appendChild(filho) { this.children.push(filho); },
        setAttribute() {},
        remove() {}
    };

    let html = '';
    Object.defineProperty(dados, 'innerHTML', {
        get: () => html,
        set: (valor) => {
            html = String(valor);

            // o select é montado por innerHTML: as opções viram dados do elemento
            const opcoes = [];
            const padrao = /<option value="([^"]*)"/g;
            let achado;
            while ((achado = padrao.exec(html))) opcoes.push({ value: achado[1] });
            if (opcoes.length) dados.options = opcoes;
        }
    });

    elementos[id] = dados;
    return dados;
}

/* ---------------- API falsa: campanhas já enviadas ---------------- */

const campanhas = [
    {
        id: 1, nome: 'Promoção Novembro', mensagem: 'Olá {{nome}}, temos novidade',
        canal: 'template', template_nome: 'promo_novembro', status: 'concluida',
        total: 10, enviados: 10, falhas: 0, entregues: 8, lidos: 5,
        criado_por_email: 'ana@qgcteam.com', criado_por_nome: 'Ana',
        criado_em: '2026-12-01T14:30:00.000Z'
    },
    {
        id: 2, nome: 'Reativação', mensagem: 'Oi, tudo bem?', canal: 'texto', status: 'ativa',
        total: 20, enviados: 5, falhas: 1, entregues: 3, lidos: 1, pendentes: 2,
        criado_por_email: 'bruno@qgcteam.com', criado_por_nome: 'Bruno',
        criado_em: '2026-12-02T09:00:00.000Z'
    },
    {
        id: 3, nome: 'Antiga sem autor', mensagem: 'Oi', canal: 'texto', status: 'concluida',
        total: 4, enviados: 4, falhas: 0, entregues: 0, lidos: 0,
        vendedor_email: 'carla@qgcteam.com', vendedor_nome: 'Carla',
        criado_em: '2026-11-20T10:00:00.000Z'
    }
];

/* Números oficiais da Wati por campanha (é o que /api/campanhas/wati devolve). */
const estatisticasFalsas = {
    configurada: true,
    atualizado_em: '2026-12-03T12:00:00.000Z',
    broadcasts: 1,
    erro: '',
    campanhas: {
        1: { total: 10, enviados: 10, entregues: 9, lidos: 7, falhas: 0, pendentes: 0, parados: 0, broadcasts: 1, nomes: ['Promo_o_Novembro'] }
    }
};

async function fetchFalso(url) {
    const endereco = String(url);

    // a rota da Wati vem antes: o começo do endereço é o mesmo de /api/campanhas
    if (endereco.indexOf('/api/campanhas/wati') === 0) return { ok: true, json: async () => estatisticasFalsas };
    if (endereco.indexOf('/api/campanhas') === 0) return { ok: true, json: async () => campanhas };

    return { ok: true, json: async () => [] };
}

const documento = {
    readyState: 'loading', // evita iniciarPainel() no fim do app.js
    addEventListener() {},
    getElementById: elemento,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => elemento('novo-' + Math.random())
};

const contexto = {
    document: documento,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: fetchFalso,
    URLSearchParams,
    alert: () => {},
    confirm: () => true,
    Notification: function Notification() {},
    EventSource: function EventSource() { this.close = () => {}; },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { reload() {} }
};

contexto.window = contexto;
contexto.globalThis = contexto;

vm.createContext(contexto);
vm.runInContext(fs.readFileSync(path.join(raiz, 'app.js'), 'utf8'), contexto, { filename: 'app.js' });

const gruposNaLista = (html) => (String(html).match(/class="campanha-grupo"/g) || []).length;

/* Valor de um item da lista de estatísticas do cartão ("Lidos" -> "7"). */
const valorEstatistica = (html, rotulo) => {
    const achado = new RegExp('<span>' + rotulo + '</span>\\s*<strong>([^<]*)</strong>').exec(String(html));
    return achado ? achado[1] : null;
};

(async () => {
    /* ---------- 1. Lista completa: agrupada por colaborador ---------- */
    await contexto.carregarCampanhas();
    await dormir(10);

    const lista = elemento('campanhas-lista');
    const filtro = elemento('filtro-campanhas-autor');

    assert.strictEqual(gruposNaLista(lista.innerHTML), 3, 'uma seção por colaborador que enviou campanha');
    assert.ok(lista.innerHTML.indexOf('👤 Ana') >= 0, 'colaborador que enviou aparece como seção');
    assert.ok(lista.innerHTML.indexOf('👤 Bruno') >= 0, 'segundo colaborador aparece como seção');
    assert.ok(
        lista.innerHTML.indexOf('👤 Carla') >= 0,
        'campanha antiga (sem autor) cai no vendedor para não ficar sem dono'
    );
    assert.ok(/🕒 Enviada em \d{2}\/\d{2}/.test(lista.innerHTML), 'cartão mostra a hora do envio');

    /* ---------- 1b. Uma lista só de estatísticas, no pé de cada campanha ---------- */
    const cartoes = String(lista.innerHTML).split('class="campanha-card"').slice(1);
    assert.strictEqual(cartoes.length, 3, 'um cartão por campanha');
    assert.strictEqual(
        (String(lista.innerHTML).match(/class="campanha-estatisticas"/g) || []).length, 3,
        'cada cartão tem a sua lista de estatísticas'
    );

    const cartaoNovembro = cartoes.find((pedaco) => pedaco.indexOf('Promoção Novembro') >= 0) || '';
    const cartaoReativacao = cartoes.find((pedaco) => pedaco.indexOf('Reativação') >= 0) || '';

    /* com a Wati respondendo, os números oficiais mandam no cartão */
    assert.strictEqual(valorEstatistica(cartaoNovembro, 'Enviados'), '10/10', 'enviados/total no cartão');
    assert.strictEqual(valorEstatistica(cartaoNovembro, 'Entregues'), '9', 'entregues vieram da Wati');
    assert.strictEqual(valorEstatistica(cartaoNovembro, 'Lidos'), '7', 'lidos vieram da Wati');
    assert.strictEqual(valorEstatistica(cartaoNovembro, 'Falhas'), '0', 'falhas vieram da Wati');
    assert.ok(cartaoNovembro.indexOf('📡 Wati') >= 0, 'selo diz que os números vieram da Wati');

    /* sem resposta da Wati, a mesma lista cai para os eventos do webhook */
    assert.strictEqual(valorEstatistica(cartaoReativacao, 'Lidos'), '1', 'sem Wati, valem os lidos do webhook');
    assert.strictEqual(valorEstatistica(cartaoReativacao, 'Entregues'), '3', 'sem Wati, valem os entregues do webhook');
    assert.strictEqual(valorEstatistica(cartaoReativacao, 'Na fila'), '2', 'quem está na fila aparece na lista');
    assert.ok(cartaoReativacao.indexOf('>Webhook<') >= 0, 'selo Webhook quando não há números da Wati');

    /* a lista é única: não sobraram as duas linhas separadas de antes */
    assert.strictEqual(String(lista.innerHTML).indexOf('campanha-numeros'), -1, 'sem a linha antiga do webhook');
    assert.strictEqual(/class="campanha-wati"/.test(String(lista.innerHTML)), false, 'sem a linha antiga da Wati');

    assert.ok(
        elemento('campanhas-wati-selo').textContent.indexOf('1 campanha(s) com estatística') >= 0,
        'selo diz quantas campanhas a Wati confirmou'
    );

    /* filtro com um item por colaborador + "todos" */
    assert.ok(filtro.innerHTML.indexOf('>Todos os colaboradores</option>') >= 0, 'opção "Todos" no select');
    assert.ok(filtro.innerHTML.indexOf('Ana (1)') >= 0, 'quantidade de campanhas no rótulo do colaborador');
    assert.deepStrictEqual(
        filtro.options.map((opcao) => opcao.value),
        ['', 'ana@qgcteam.com', 'bruno@qgcteam.com', 'carla@qgcteam.com'],
        'um colaborador por linha + "todos" (ordem alfabética)'
    );

    /* estatísticas de cima com todas as campanhas */
    assert.strictEqual(elemento('resumo-campanhas').textContent, '3', 'total de campanhas no resumo');
    assert.strictEqual(elemento('resumo-enviados').textContent, '19', 'enviados somados no resumo');
    assert.strictEqual(elemento('resumo-entregues').textContent, '11', 'entregues somados no resumo');
    assert.strictEqual(elemento('resumo-lidos').textContent, '6', 'lidos somados no resumo');
    assert.strictEqual(elemento('resumo-falhas').textContent, '1', 'falhas somadas no resumo');

    /* ---------- 2. Colaborador escolhido: só as campanhas dele ---------- */
    contexto.filtrarCampanhasPorAutor('bruno@qgcteam.com');

    assert.strictEqual(gruposNaLista(lista.innerHTML), 0,
        'com um colaborador escolhido não repete o cabeçalho de grupo');
    assert.ok(lista.innerHTML.indexOf('Reativação') >= 0, 'mostra a campanha do colaborador escolhido');
    assert.ok(lista.innerHTML.indexOf('Promoção Novembro') === -1, 'esconde a campanha de outro colaborador');
    assert.strictEqual(elemento('resumo-campanhas').textContent, '1', 'resumo acompanha o filtro (campanhas)');
    assert.strictEqual(elemento('resumo-enviados').textContent, '5', 'resumo acompanha o filtro (enviados)');
    assert.strictEqual(elemento('resumo-lidos').textContent, '1', 'resumo acompanha o filtro (lidos)');

    /* campanha antiga encontrada pelo vendedor (sem autor) */
    contexto.filtrarCampanhasPorAutor('carla@qgcteam.com');
    assert.ok(lista.innerHTML.indexOf('Antiga sem autor') >= 0, 'filtro também acha campanha antiga pelo vendedor');

    /* colaborador sem campanha: aviso claro */
    contexto.filtrarCampanhasPorAutor('ninguem@qgcteam.com');
    assert.ok(
        lista.innerHTML.indexOf('Nenhuma campanha enviada por esse colaborador') >= 0,
        'colaborador sem campanha tem aviso próprio'
    );

    /* ---------- 3. Voltando para "Todos" ---------- */
    contexto.filtrarCampanhasPorAutor('');
    assert.strictEqual(gruposNaLista(lista.innerHTML), 3, 'volta a separar por colaborador');
    assert.strictEqual(elemento('resumo-campanhas').textContent, '3', 'resumo volta ao total');

    /* ---------- 4. Guardas de código (HTML, banco, CSS) ---------- */
    const html = fs.readFileSync(path.join(raiz, 'index.html'), 'utf8');
    assert.ok(/id="filtro-campanhas-autor"/.test(html), 'select do filtro está no index.html');
    assert.ok(/onchange="filtrarCampanhasPorAutor\(this\.value\)"/.test(html), 'select chama filtrarCampanhasPorAutor');
    assert.ok(/id="campanhas-resumo"/.test(html), 'painel de estatísticas está no index.html');
    ['resumo-campanhas', 'resumo-enviados', 'resumo-entregues', 'resumo-lidos', 'resumo-falhas']
        .forEach((id) => assert.ok(html.indexOf('id="' + id + '"') >= 0, 'indicador ' + id + ' está no index.html'));
    assert.ok(html.indexOf('Analisar envios de') >= 0, 'rótulo do filtro explica o que ele faz');
    assert.ok(/id="filtro-campanha-id"/.test(html), 'select "Ver campanha" está no index.html');
    assert.ok(/onchange="filtrarCampanhaPorId\(this\.value\)"/.test(html), 'select da campanha chama filtrarCampanhaPorId');
    assert.ok(html.indexOf('Ver campanha') >= 0, 'rótulo do select de campanha está no index.html');
    assert.ok(html.indexOf('campanhas-wati-selo') >= 0, 'selo com o estado da Wati está no index.html');
    assert.ok(html.indexOf('Atualizar Wati') >= 0, 'botão para atualizar os números da Wati está no index.html');

    const app = fs.readFileSync(path.join(raiz, 'app.js'), 'utf8');
    ['autorDaCampanha', 'resumoDasCampanhas', 'atualizarResumoCampanhas', 'carregarAutoresCampanhas',
        'filtrarCampanhasPorAutor', 'renderizarCampanhas', 'campanhasVisiveis', 'opcoesCampanhaFiltro',
        'carregarCampanhaFiltro', 'filtrarCampanhaPorId', 'carregarEstatisticasWati'].forEach((funcao) => {
        assert.ok(new RegExp('function ' + funcao + '\\(').test(app), 'app.js tem ' + funcao + '()');
    });
    assert.ok(app.indexOf("fetch('/api/campanhas/wati'") >= 0, 'app.js busca os números na rota da Wati');

    const banco = fs.readFileSync(path.join(raiz, 'db.js'), 'utf8');
    assert.ok(banco.indexOf('c.criado_por_email, c.criado_por_nome') >= 0,
        'listarCampanhas do Postgres devolve quem enviou');
    assert.ok(/COALESCE\(ev\.lidos, 0\)::int AS lidos/.test(banco), 'Postgres soma os lidos vindos do webhook');
    assert.ok(/entregues: resumo\.entregues\.size/.test(banco) && /apelidos\(c\.nome\)/.test(banco),
        'modo demo soma os entregues da campanha pelo nome e pelo rótulo do broadcast');

    const css = fs.readFileSync(path.join(raiz, 'style.css'), 'utf8');
    assert.ok(/\.campanhas-resumo\s*\{/.test(css), 'estilo do painel de estatísticas');
    assert.ok(/\.resumo-chip\b/.test(css), 'estilo dos indicadores do resumo');
    assert.ok(/\.campanha-grupo\s*\{/.test(css), 'estilo do cabeçalho por colaborador');
    assert.ok(/\.campanha-meta\s*\{/.test(css), 'estilo da linha de autor/hora do envio');
    assert.ok(/\.campanha-estatisticas\s*\{/.test(css), 'estilo da lista de estatísticas da campanha');
    assert.ok(/\.campanha-estatistica\b/.test(css), 'estilo de cada número da lista');
    assert.ok(/\.selo-wati\s*\{/.test(css), 'estilo do selo da Wati');
    assert.ok(/\.filtro-campanhas-linha\s*\{/.test(css), 'estilo da linha com os dois filtros');

    /* ---------- 5. Banco em modo demo: entregues/lidos por campanha ---------- */
    const moduloDb = require(path.join(raiz, 'db.js'));

    if (moduloDb.modoDemo) {
        const criada = await moduloDb.criarCampanha({
            nome: 'Promoção JV 03/12',
            mensagem: 'Oi',
            canal: 'texto',
            contatos: [{ telefone: '5511999990001' }, { telefone: '5511999990002' }],
            criadoPorEmail: 'ana@qgcteam.com',
            criadoPorNome: 'Ana'
        });

        /* A Wati devolve o nome do broadcast higienizado ("promo_o_jv_03_12"):
           o evento tem que casar com a campanha mesmo assim. */
        await moduloDb.registrarEventoWati({
            tipo: 'delivered', telefone: '5511999990001', campanha: 'promo_o_jv_03_12'
        });
        await moduloDb.registrarEventoWati({
            tipo: 'read', telefone: '5511999990001', campanha: 'promo_o_jv_03_12'
        });
        await moduloDb.registrarEventoWati({
            tipo: 'delivered', telefone: '5511999990002', campanha: 'Promoção JV 03/12'
        });

        const enviada = (await moduloDb.listarCampanhas()).find((campanha) => campanha.id === criada.id);

        assert.ok(enviada, 'campanha criada aparece na lista do banco');
        assert.strictEqual(enviada.entregues, 2,
            'entregues somam pelo nome da campanha e pelo nome do broadcast na Wati');
        assert.strictEqual(enviada.lidos, 1, 'lidos somam pelo nome do broadcast');
        assert.strictEqual(enviada.pendentes, 2, 'pendentes vêm dos envios ainda na fila');
    }

    /* ---------- 6. Escolher qual campanha ver ---------- */
    const selectCampanha = elemento('filtro-campanha-id');

    assert.deepStrictEqual(
        selectCampanha.options.map((opcao) => opcao.value),
        ['', '1', '2', '3'],
        'select da campanha: "todas" + uma linha por campanha enviada'
    );
    assert.ok(selectCampanha.innerHTML.indexOf('Todas as campanhas (3)') >= 0, 'rótulo diz quantas campanhas existem');
    assert.ok(selectCampanha.innerHTML.indexOf('Reativação (5/20)') >= 0, 'opção mostra enviados/total da campanha');

    contexto.filtrarCampanhaPorId('1');

    assert.strictEqual(gruposNaLista(lista.innerHTML), 0, 'só a campanha escolhida: sem cabeçalho de grupo');
    assert.ok(lista.innerHTML.indexOf('Promoção Novembro') >= 0, 'mostra a campanha escolhida');
    assert.ok(lista.innerHTML.indexOf('Reativação') === -1, 'esconde as outras campanhas');
    assert.strictEqual(elemento('resumo-campanhas').textContent, '1', 'resumo passa a mostrar 1 campanha');
    assert.strictEqual(elemento('resumo-enviados').textContent, '10', 'resumo acompanha a campanha escolhida');
    assert.strictEqual(elemento('resumo-lidos').textContent, '5', 'resumo segue os números do webhook');

    /* o select de campanha respeita o colaborador escolhido */
    contexto.filtrarCampanhaPorId('');
    contexto.filtrarCampanhasPorAutor('bruno@qgcteam.com');
    assert.deepStrictEqual(
        elemento('filtro-campanha-id').options.map((opcao) => opcao.value),
        ['', '2'],
        'com um colaborador escolhido, o select lista só as campanhas dele'
    );

    /* campanha de outro colaborador: aviso em vez de tela vazia sem explicação */
    contexto.filtrarCampanhaPorId('1');
    assert.ok(
        lista.innerHTML.indexOf('Essa campanha não está mais na lista') >= 0,
        'campanha fora do filtro do colaborador avisa'
    );

    contexto.filtrarCampanhaPorId('');
    contexto.filtrarCampanhasPorAutor('');
    assert.strictEqual(gruposNaLista(lista.innerHTML), 3, 'volta para a visão geral por colaborador');

    console.log('OK - campanhas enviadas separadas por colaborador, com hora do envio e estatísticas de enviados/lidos.');
})();
