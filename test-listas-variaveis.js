/* Testes do formato "lista por variáveis" ({{1}}, {{2}}...).
   Roda com: node test-listas-variaveis.js  — não abre o servidor. */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/* ---------- app.js (importação no navegador) ---------- */
function elementoFalso() {
    return {
        classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
        style: {},
        dataset: {},
        value: '',
        innerHTML: '',
        appendChild() {},
        removeChild() {},
        click() {},
        setAttribute() {},
        addEventListener() {},
        querySelector() { return elementoFalso(); },
        querySelectorAll() { return []; }
    };
}

function carregarApp() {
    const documento = {
        readyState: 'loading', // evita iniciarPainel() no fim do arquivo
        addEventListener() {},
        getElementById() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        createElement() { return elementoFalso(); },
        body: { appendChild() {}, removeChild() {} }
    };

    const janela = {
        fetch: async () => ({ ok: false, status: 0, json: async () => ({}) }),
        location: { href: '' }
    };

    const contexto = {
        window: janela,
        document: documento,
        localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
        location: janela.location,
        navigator: { userAgent: 'node' },
        console,
        setTimeout, clearTimeout, setInterval, clearInterval,
        fetch: janela.fetch,
        Blob: function Blob() {},
        URL: { createObjectURL() { return ''; }, revokeObjectURL() {} },
        EventSource: function EventSource() {},
        Notification: { permission: 'default', requestPermission: async () => 'default' },
        AudioContext: function AudioContext() {}
    };

    vm.createContext(contexto);
    vm.runInContext(fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8'), contexto, { filename: 'app.js' });
    return contexto;
}

const app = carregarApp();
const noApp = (codigo) => vm.runInContext(codigo, app);
/* Objetos criados dentro do vm têm outro protótipo; compara pelo JSON. */
const limpo = (valor) => JSON.parse(JSON.stringify(valor));

/* Cabeçalhos aceitos para variável */
assert.strictEqual(noApp(`chaveVariavelColuna('{{1}}')`), '1');
assert.strictEqual(noApp(`chaveVariavelColuna('{{ nome }}')`), 'nome');
assert.strictEqual(noApp(`chaveVariavelColuna('var1')`), '1');
assert.strictEqual(noApp(`chaveVariavelColuna('variavel_2')`), '2');
assert.strictEqual(noApp(`chaveVariavelColuna('Nome')`), '');
assert.strictEqual(noApp(`chaveVariavelColuna('cnpj')`), '');

/* Leitura do CSV com cabeçalho de variáveis */
const tabela = noApp(`lerTabelaCsv('telefone;{{1}};{{2}}\\n5511999999999;João;12.345.678/0001-90')`);
assert.deepStrictEqual(limpo(tabela.colunas), ['telefone', '{{1}}', '{{2}}']);
assert.strictEqual(tabela.linhas.length, 1);

/* Montagem dos contatos: variáveis separadas dos atributos */
const contatos = noApp(`
    tabelaLista = {
        colunas: ['telefone', '{{1}}', '{{2}}', 'CNPJ'],
        linhas: [
            ['5511999999999', 'João da Silva', '12.345.678/0001-90', 'empresa-x'],
            ['5511888888888', 'Maria Souza', '98.765.432/0001-10', 'empresa-y'],
            ['123', 'Inválido', '', '']
        ],
        mapa: ['telefone', 'variavel', 'variavel', 'cnpj'],
        custom: ['', '', '', ''],
        variaveis: ['', '1', '2', '']
    };
    montarContatosDaLista();
`);

assert.strictEqual(contatos.length, 2);
assert.deepStrictEqual(limpo(contatos[0].variaveis), { 1: 'João da Silva', 2: '12.345.678/0001-90' });
assert.strictEqual(contatos[0].atributos.cnpj, 'empresa-x');
assert.strictEqual(contatos[0].telefone, '5511999999999');
assert.deepStrictEqual(limpo(contatos[1].variaveis), { 1: 'Maria Souza', 2: '98.765.432/0001-10' });

/* Lista antiga (sem variáveis) continua funcionando */
const antigos = noApp(`
    tabelaLista = {
        colunas: ['telefone', 'Nome'],
        linhas: [['5511999999999', 'Ana']],
        mapa: ['telefone', 'nome'],
        custom: ['', '']
    };
    montarContatosDaLista();
`);
assert.strictEqual(antigos[0].nome, 'Ana');
assert.deepStrictEqual(limpo(antigos[0].variaveis), {});

/* Variável nome também alimenta o campo nome do contato */
const comNome = noApp(`
    tabelaLista = {
        colunas: ['telefone', '{{nome}}'],
        linhas: [['5511999999999', 'Carlos']],
        mapa: ['telefone', 'variavel'],
        custom: ['', ''],
        variaveis: ['', 'nome']
    };
    montarContatosDaLista();
`);
assert.strictEqual(comNome[0].nome, 'Carlos');
assert.deepStrictEqual(limpo(comNome[0].variaveis), { nome: 'Carlos' });

/* Prévia da campanha mostra {{1}} em vez de "1" */
const preview = noApp(`
    mapaVariaveisCampanha = {
        '1': { origem: 'atributo', valor: '1' },
        '2': { origem: 'fixo', valor: 'QGC TEAM by JV' }
    };
    montarPreviewTemplate({ corpo: 'Olá {{1}}, sobre {{2}}.', variaveis: ['1', '2'] });
`);
assert.strictEqual(preview, 'Olá «{{1}}», sobre QGC TEAM by JV.');

console.log('OK - importação no formato de listas por variáveis');

/* ---------- Consultar CPF: arquivo local rende só CPFs ---------- */
const doArquivo = limpo(noApp(`
    cpfsDeTexto([
        'CPF Persona:            256.255.598-80',
        'CPF colado:             21970056851',
        'CPF com máscara:        357.409.008-08',
        'CNPJ:                   26.526.968/0001-40',
        'CEP:                    09820-020',
        'Telefone:               (11) 98765-4321',
        'CPF repetido:           256.255.598-80',
        'Data:                   11/11/2016'
    ].join('\\n'))
`));

assert.deepStrictEqual(doArquivo, [
    '25625559880',
    '21970056851',
    '35740900808'
]);

/* CPF com pontos e hífen também entra sozinho */
assert.deepStrictEqual(limpo(noApp(`cpfsDeTexto('384.545.288-90')`)), ['38454528890']);

console.log('OK - leitura de arquivo na consulta de CPF aproveita só CPFs');

/* ---------- index.js (resolução no envio) ---------- */
const { valorDoContato } = require('./index.js');

assert.strictEqual(
    valorDoContato({ telefone: '5511999999999', nome: '', atributos: {}, variaveis: { 1: 'João' } }, '1'),
    'João'
);
assert.strictEqual(
    valorDoContato({ telefone: '5511999999999', variaveis: { 1: 'João' } }, '{{1}}'),
    'João'
);
assert.strictEqual(
    valorDoContato({ telefone: '5511999999999', nome: '', variaveis: { nome: 'Maria' } }, 'nome'),
    'Maria'
);
assert.strictEqual(
    valorDoContato({ telefone: '5511999999999', nome: 'Ana', variaveis: { nome: 'Maria' } }, 'nome'),
    'Ana'
);
assert.strictEqual(
    valorDoContato({ telefone: '5511999999999', atributos: { cnpj: '12.345.678/0001-90' } }, 'cnpj'),
    '12.345.678/0001-90'
);
assert.strictEqual(
    valorDoContato({ telefone: '5511999999999', atributos: { 1: 'atributo' }, variaveis: { 1: 'variável' } }, '1'),
    'variável'
);
assert.strictEqual(
    valorDoContato({ telefone: '5511999999999', atributos: {} }, '1'),
    ''
);

console.log('OK - resolução das variáveis no envio da campanha');

/* ---------- cole em qualquer formato -> formato de envio ---------- */

const organizar = (texto) => limpo(noApp('organizarListaBruta(' + JSON.stringify(texto) + ')'));
const comoTexto = (texto) => noApp('textoDaListaOrganizada(organizarListaBruta(' + JSON.stringify(texto) + '))');

/* O que cada célula parece ser */
assert.strictEqual(noApp(`tipoDaCelula('(11) 96666-5544')`), 'telefone');
assert.strictEqual(noApp(`tipoDaCelula('+55 11 96666-5544')`), 'telefone');
assert.strictEqual(noApp(`tipoDaCelula('5511999999999')`), 'telefone');
assert.strictEqual(noApp(`tipoDaCelula('256.255.598-80')`), 'cpf');
assert.strictEqual(noApp(`tipoDaCelula('12.345.678/0001-90')`), 'cnpj');
assert.strictEqual(noApp(`tipoDaCelula('12600-040')`), 'cep');
assert.strictEqual(noApp(`tipoDaCelula('ana@exemplo.com')`), 'email');
assert.strictEqual(noApp(`tipoDaCelula('João da Silva')`), 'texto');
assert.strictEqual(noApp(`tipoDaCelula('02/12/2025')`), 'outro');

/* Telefone no padrão da Wati: só dígitos, DDI 55 */
assert.strictEqual(noApp(`telefoneDaLista('(11) 96666-5544')`), '5511966665544');
assert.strictEqual(noApp(`telefoneDaLista('11 96666-5544')`), '5511966665544');
assert.strictEqual(noApp(`telefoneDaLista('011 96666-5544')`), '5511966665544');
assert.strictEqual(noApp(`telefoneDaLista('+55 11 96666-5544')`), '5511966665544');
assert.strictEqual(noApp(`telefoneDaLista('(11) 3255-4433')`), '551132554433');
assert.strictEqual(noApp(`telefoneDaLista('(11) 3255-443')`), '');
assert.strictEqual(noApp(`telefoneDaLista('12.345.678/0001-90')`), '');
assert.strictEqual(noApp(`telefoneDaLista('256.255.598-80')`), '');

/* 1) Já está no formato: mantém o cabeçalho e as colunas como estão */
let saida = organizar('telefone;{{1}};{{2}}\n5511999999999;João da Silva;12.345.678/0001-90');
assert.deepStrictEqual(saida.cabecalho, ['telefone', '{{1}}', '{{2}}']);
assert.deepStrictEqual(saida.linhas, [['5511999999999', 'João da Silva', '12.345.678/0001-90']]);
assert.strictEqual(saida.ignoradas, 0);
assert.strictEqual(saida.duplicados, 0);

/* 2) Nome e telefone na mesma linha, com - e , — sem cabeçalho */
saida = organizar('João da Silva - (11) 96666-5544\nMaria Souza, 11 97777-3333');
assert.deepStrictEqual(saida.cabecalho, ['telefone', 'nome']);
assert.deepStrictEqual(saida.linhas, [
    ['5511966665544', 'João da Silva'],
    ['5511977773333', 'Maria Souza']
]);

/* 3) Excel com Tab e cabeçalho fora de ordem: telefone vai para a 1ª coluna */
saida = organizar('Nome\tTelefone\tE-mail\nAna Paula\t(21) 98888-1111\tana@exemplo.com');
assert.deepStrictEqual(saida.cabecalho, ['telefone', 'Nome', 'E-mail']);
assert.deepStrictEqual(saida.linhas, [['5521988881111', 'Ana Paula', 'ana@exemplo.com']]);

/* 4) DDI, 9º dígito e formatos diferentes do mesmo número: um contato só */
saida = organizar('+55 11 96666-5544\n5511966665544\n11966665544\nsem telefone aqui');
assert.deepStrictEqual(saida.linhas, [['5511966665544']]);
assert.strictEqual(saida.duplicados, 2);
assert.strictEqual(saida.ignoradas, 1);

/* 5) Linha em bloco com CPF ao lado do telefone: CPF não vira telefone */
saida = organizar('256.255.598-80;João da Silva;(11) 96666-5544;12.345.678/0001-90');
assert.deepStrictEqual(saida.cabecalho, ['telefone', 'cpf', 'nome', 'cnpj']);
assert.deepStrictEqual(saida.linhas, [['5511966665544', '256.255.598-80', 'João da Silva', '12.345.678/0001-90']]);

/* 6) Coluna extra sem nome nem cara conhecida vira variável {{1}}, {{2}}… */
saida = organizar('(11) 96666-5544;Rua das Flores, 100;São Paulo');
assert.deepStrictEqual(saida.cabecalho, ['telefone', 'nome', '{{1}}']);

/* 6b) Formatos misturados na mesma lista: o nome de cada linha não se perde */
saida = organizar([
    'João da Silva - (11) 96666-5544',
    'Maria Souza, 11 97777-3333',
    '+55 21 98888-1111;Ana Paula;ana@exemplo.com',
    '31966665544'
].join('\n'));
assert.deepStrictEqual(saida.cabecalho, ['telefone', 'nome', 'email']);
assert.deepStrictEqual(saida.linhas, [
    ['5511966665544', 'João da Silva', ''],
    ['5511977773333', 'Maria Souza', ''],
    ['5521988881111', 'Ana Paula', 'ana@exemplo.com'],
    ['5531966665544', '', '']
]);
assert.strictEqual(saida.duplicados, 0);

/* 7) Converter de novo não muda nada (rodar duas vezes é seguro) */
const umaVez = comoTexto('telefone;Nome\n(11) 96666-5544;João da Silva\n(21) 98888-1111;Ana Paula');
assert.strictEqual(comoTexto(umaVez), umaVez);
assert.strictEqual(umaVez.split('\n')[0], 'telefone;Nome');

/* 8) Linha vazia, cabeçalho sozinho e texto sem telefone não quebram */
assert.strictEqual(comoTexto(''), '');
assert.strictEqual(comoTexto('telefone;nome;cnpj'), '');
assert.strictEqual(organizar('nada de número aqui\noutra linha qualquer').linhas.length, 0);

/* 9) A tela tem a caixa "qualquer formato" e o botão que chama a conversão */
const htmlListas = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const estilosListas = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8');
const codigoListas = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');

assert.ok(htmlListas.includes('id="lista-bruta"'), 'caixa de texto "qualquer formato" na tela Listas');
assert.ok(htmlListas.includes('onclick="organizarLista()"'), 'botão "Deixar no formato de envio"');
assert.ok(htmlListas.includes('id="lista-texto"'), 'caixa do formato de envio continua na tela');
assert.ok(codigoListas.includes('function organizarListaBruta('), 'app.js converte a lista colada');
assert.ok(codigoListas.includes("'lista-bruta'"), 'Limpar zera a caixa "qualquer formato"');
assert.ok(estilosListas.includes('.lista-bruta'), 'style.css estiliza a caixa "qualquer formato"');

console.log('OK - cola em qualquer formato e devolve telefone;nome;{{1}};{{2}}');


