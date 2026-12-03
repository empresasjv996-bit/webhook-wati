'use strict';
/* =========================================================
   Testes do Motor de Verificação SpyHub.

   Duas camadas:
     1. parser puro (spyhub-parser.js) — CPF, blocos do dump,
        CSV com aspas, dedupe, ignorados e exportações;
     2. integração da tela — rotas em /api/spyhub, HTML, app.js
        e CSS, garantindo que o painel chama o backend certo.
   Nenhum acesso real ao app.spyhub.io é feito aqui.
   ========================================================= */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const parser = require('./spyhub-parser');
const spyhub = require('./spyhub');

const ler = (arquivo) => fs.readFileSync(path.join(__dirname, arquivo), 'utf8');

/* ---------- CPF: dígito verificador e formatação ---------- */

assert.strictEqual(parser.validarCpf('529.982.247-25'), true, 'CPF válido com máscara');
assert.strictEqual(parser.validarCpf('52998224725'), true, 'CPF válido sem máscara');
assert.strictEqual(parser.validarCpf('111.444.777-35'), true, 'outro CPF válido');
assert.strictEqual(parser.validarCpf('529.982.247-24'), false, 'dígito verificador errado é recusado');
assert.strictEqual(parser.validarCpf('111.111.111-11'), false, 'CPF repetido é recusado');
assert.strictEqual(parser.validarCpf('5299822472'), false, 'CPF com 10 dígitos é recusado');
assert.strictEqual(parser.validarCpf(''), false, 'CPF vazio é recusado');

assert.strictEqual(parser.formatarCpf('52998224725'), '529.982.247-25', 'formata CPF');
assert.strictEqual(parser.formatarCnpj('21420227000166'), '21.420.227/0001-66', 'formata CNPJ');
assert.strictEqual(parser.normalizarChave('Final visível'), 'final_visivel', 'normaliza rótulo com acento');
assert.strictEqual(parser.apenasDigitos('(19) 99220-0906'), '19992200906', 'só os dígitos do telefone');
assert.strictEqual(parser.finalDe('55 (**) ***** 0906'), '0906', 'últimos 4 dígitos de telefone mascarado');

console.log('OK - spyhub: CPF (dígito verificador, máscara, repetidos) e utilitários');

/* ---------- leitura de um bloco do dump ---------- */

const BLOCO_VALIDO = [
    'CNPJ: 21420227000166',
    'Razao Social: ACOUGUE E MERCEARIA SAO JOAO LTDA',
    'Nome Fantasia: MERCEARIA SAO JOAO',
    '--- DADOS DA EMPRESA ---',
    'Logradouro: RUA DAS FLORES, 100',
    'Bairro: CENTRO',
    'Cidade: CAMPINAS',
    'CEP: 13010-000',
    'Tel Empresa 1: (19) 3272-2219',
    '--- DADOS DA PERSONA ---',
    'CPF Persona: 529.982.247-25',
    'Nome Persona: JOAO DA SILVA',
    'Telefones:',
    '(19) 99220-0906',
    '(19) 3272-2219',
    'Telefone cadastro: 55 (**) ***** 0906',
    'Final visivel: 0906'
].join('\n');

const campos = parser.lerCampos(BLOCO_VALIDO);

assert.strictEqual(campos.razao_social, 'ACOUGUE E MERCEARIA SAO JOAO LTDA',
    'título de seção não entra no valor do campo anterior');
assert.strictEqual(campos.cpf_persona, '529.982.247-25', 'CPF Persona lido');
assert.strictEqual(campos.final_visivel, '0906', 'Final visivel lido');
assert.ok(campos.telefones.indexOf('99220-0906') >= 0, 'Telefones multilinha preservados');
assert.ok(campos.telefones.indexOf('3272-2219') >= 0, 'todos os telefones do bloco entram');

console.log('OK - spyhub: leitura de campos do dump (seções e telefones multilinha)');

/* ---------- blocos: com e sem a linha de ===== ---------- */

const BLOCO_INVALIDO = [
    'CNPJ: 11222333000181',
    'Razao Social: EMPRESA TESTE',
    'CPF Persona: 111.111.111-11',
    'Final visivel: 1234'
].join('\n');

const BLOCO_SEM_FINAL = [
    'CNPJ: 11222333000181',
    'Razao Social: OUTRA EMPRESA',
    'CPF Persona: 111.444.777-35',
    'Telefone cadastro: 55 19 98888-7777'
].join('\n');

const DUMP_COM_SEPARADOR = [BLOCO_VALIDO, '============================================',
    BLOCO_INVALIDO, '============================================', BLOCO_SEM_FINAL].join('\n');

const blocos = parser.separarBlocos(DUMP_COM_SEPARADOR);
assert.strictEqual(blocos.length, 3, 'dump com ===== vira 3 blocos');
assert.ok(blocos[0].indexOf('529.982.247-25') >= 0, 'primeiro bloco preservado');
assert.ok(!/=====/.test(blocos[1]), 'linha de separador não fica no bloco');

const DUMP_COLADO = [BLOCO_VALIDO, BLOCO_SEM_FINAL].join('\n');
assert.strictEqual(parser.separarBlocos(DUMP_COLADO).length, 2,
    'dump sem separador quebra no próximo CNPJ depois do CPF Persona');

assert.strictEqual(parser.separarBlocos('texto solto\nsem nenhum campo').length, 0,
    'bloco sem CNPJ/CPF Persona é descartado');

console.log('OK - spyhub: separação de blocos (=====, dump colado, lixo)');

/* ---------- dump -> registros ---------- */

const doDump = parser.registrosDoDump(DUMP_COM_SEPARADOR);

assert.strictEqual(doDump.formato, 'dump', 'formato identificado como dump');
assert.strictEqual(doDump.registros.length, 2, 'dois registros válidos no dump');
assert.strictEqual(doDump.ignorados.length, 1, 'CPF repetido cai nos ignorados');
assert.ok(/inválido/i.test(doDump.ignorados[0].motivo), 'motivo do ignorado explica o CPF inválido');

const primeiro = doDump.registros[0];

assert.strictEqual(primeiro.cpf, '52998224725', 'CPF só com dígitos');
assert.strictEqual(primeiro.cpfFormatado, '529.982.247-25', 'CPF formatado para a tela');
assert.strictEqual(primeiro.nome, 'JOAO DA SILVA', 'nome da persona vem de "Nome Persona"');
assert.strictEqual(primeiro.cnpjFormatado, '21.420.227/0001-66', 'CNPJ formatado');
assert.deepStrictEqual(primeiro.finais, ['0906'], 'final vem de "Final visivel"');
assert.strictEqual(primeiro.razaoSocial, 'ACOUGUE E MERCEARIA SAO JOAO LTDA', 'razão social do bloco');
assert.strictEqual(primeiro.nomeFantasia, 'MERCEARIA SAO JOAO', 'nome fantasia do bloco');
assert.strictEqual(primeiro.telefoneDesmascarado, '(19) 3272-2219', 'telefone da empresa como desmascarado');
assert.strictEqual(primeiro.endereco, 'RUA DAS FLORES, 100, CENTRO, CAMPINAS, 13010-000',
    'endereço montado de logradouro/bairro/cidade/cep');
assert.ok(primeiro.ficha.indexOf('CPF Persona: 529.982.247-25') >= 0, 'ficha completa preservada');

assert.deepStrictEqual(doDump.registros[1].finais, ['7777'],
    'sem "Final visivel", usa o fim de "Telefone cadastro"');
assert.strictEqual(doDump.registros[1].cpfFormatado, '111.444.777-35', 'segundo CPF válido');

const repetido = parser.registrosDoDump([BLOCO_VALIDO, BLOCO_VALIDO].join('\n=====\n'));
assert.strictEqual(repetido.registros.length, 1, 'mesmo CPF/final não entra duas vezes');
assert.strictEqual(repetido.ignorados[0].motivo, 'Registro repetido', 'repetido é marcado como tal');

/* nome: rótulo genérico funciona e "Nome da mae" não é confundido com a persona */
const BLOCO_NOME_GENERICO = [
    'CNPJ: 11222333000181',
    'CPF Persona: 111.444.777-35',
    'Nome: MARIA SOUZA',
    'Nome da mae: ANA SOUZA',
    'Final visivel: 1234'
].join('\n');

const comNome = parser.registrosDoDump(BLOCO_NOME_GENERICO);
assert.strictEqual(comNome.registros.length, 1, 'bloco com "Nome:" continua válido');
assert.strictEqual(comNome.registros[0].nome, 'MARIA SOUZA', '"Nome:" genérico é aceito como nome da persona');
assert.ok(comNome.registros[0].nome.indexOf('ANA') === -1, '"Nome da mae" não entra como nome da persona');

const semNome = parser.registrosDoDump(BLOCO_INVALIDO.replace('111.111.111-11', '111.444.777-35'));
assert.strictEqual(semNome.registros[0].nome, '', 'bloco sem nome fica com nome vazio (não inventa valor)');

console.log('OK - spyhub: dump -> registros (final, nome, endereço, ficha, dedupe)');

/* ---------- CSV ---------- */

const CSV = [
    'cnpj;cpf;razao_social;nome_fantasia;telefone_desmascarado;endereco;final',
    '21.420.227/0001-66;529.982.247-25;"ACOUGUE; MERCEARIA";MERCEARIA;"(19) 99220-0906";"RUA A, 10, CENTRO";0906',
    '21.420.227/0001-66;529.982.247-25;REPETIDA;REPETIDA;11999999999;RUA B;0906',
    '11.222.333/0001-81;111.111.111-11;INVALIDA;INVALIDA;11999999999;RUA C;4321'
].join('\r\n');

assert.strictEqual(parser.pareceCsv(CSV), true, 'CSV com cabeçalho reconhecido');
assert.strictEqual(parser.pareceCsv(DUMP_COM_SEPARADOR), false, 'dump não é confundido com CSV');
assert.strictEqual(parser.detectarSeparador('a;b;c'), ';', 'separador ponto e vírgula');

const doCsv = parser.registrosDoCsv(CSV);

assert.strictEqual(doCsv.formato, 'csv', 'formato csv');
assert.strictEqual(doCsv.registros.length, 1, 'uma linha válida depois do dedupe');
assert.strictEqual(doCsv.registros[0].razaoSocial, 'ACOUGUE; MERCEARIA',
    'aspas duplas preservam o separador dentro da célula');
assert.strictEqual(doCsv.registros[0].telefoneDesmascarado, '(19) 99220-0906', 'telefone desmascarado do CSV');
assert.deepStrictEqual(doCsv.registros[0].finais, ['0906'], 'final do CSV');
assert.strictEqual(doCsv.ignorados.length, 2, 'repetido + CPF inválido ignorados');

const CSV_COM_VIRGULA = [
    'cpf,telefone_cadastro,razao_social',
    '11144477735,55 19 98888-7777,"EMPRESA, COM VIRGULA"'
].join('\n');

const csvVirgula = parser.registrosDoCsv(CSV_COM_VIRGULA);
assert.strictEqual(csvVirgula.registros.length, 1, 'CSV com vírgula aceito');
assert.strictEqual(csvVirgula.registros[0].razaoSocial, 'EMPRESA, COM VIRGULA', 'vírgula dentro de aspas');
assert.deepStrictEqual(csvVirgula.registros[0].finais, ['7777'], 'final veio do telefone_cadastro');

/* coluna nome no CSV (aceita "nome", "nome_persona" e "nome_completo") */
const CSV_COM_NOME = [
    'cnpj;cpf;nome;telefone_cadastro;razao_social',
    '21.420.227/0001-66;529.982.247-25;JOAO DA SILVA;55 19 98888-7777;ACOUGUE'
].join('\n');

const csvNome = parser.registrosDoCsv(CSV_COM_NOME);
assert.strictEqual(csvNome.registros.length, 1, 'CSV com coluna nome aceito');
assert.strictEqual(csvNome.registros[0].nome, 'JOAO DA SILVA', 'coluna nome do CSV vira registro.nome');

const CSV_NOME_COMPLETO = [
    'cpf;nome_completo;final',
    '11144477735;MARIA SOUZA;1234'
].join('\n');

assert.strictEqual(parser.registrosDoCsv(CSV_NOME_COMPLETO).registros[0].nome, 'MARIA SOUZA',
    'cabeçalho "nome_completo" também alimenta registro.nome');

console.log('OK - spyhub: CSV (aspas, vírgula, dedupe, final alternativo, coluna nome)');

/* ---------- parseEntrada ---------- */

const entradaDump = parser.parseEntrada(DUMP_COM_SEPARADOR);
assert.strictEqual(entradaDump.formato, 'dump', 'parseEntrada detecta dump');
assert.strictEqual(entradaDump.total, 2, 'total do dump');
assert.strictEqual(entradaDump.ignoradosTotal, 1, 'ignorados do dump');

const entradaCsv = parser.parseEntrada(CSV);
assert.strictEqual(entradaCsv.formato, 'csv', 'parseEntrada detecta CSV');
assert.strictEqual(entradaCsv.total, 1, 'total do CSV');

const entradaVazia = parser.parseEntrada('   ');
assert.strictEqual(entradaVazia.formato, 'vazio', 'entrada vazia marcada como vazio');
assert.strictEqual(entradaVazia.total, 0, 'vazio não gera registros');

console.log('OK - spyhub: parseEntrada escolhe dump/CSV/vazio');

/* ---------- exportações ---------- */

const aprovado = Object.assign({}, primeiro, { razaoSocial: 'ACOUGUE; MERCEARIA' });
const csv = parser.csvDeAprovados([aprovado]);

assert.deepStrictEqual(parser.COLUNAS_APROVADOS,
    ['cnpj', 'cpf_persona', 'nome', 'razao_social', 'nome_fantasia', 'telefone_desmascarado', 'endereco'],
    'ordem das colunas do CSV de aprovados (nome logo depois do CPF)');
assert.ok(csv.startsWith('cnpj;cpf_persona;nome;razao_social;nome_fantasia;telefone_desmascarado;endereco\r\n'),
    'cabeçalho do CSV de aprovados');
assert.ok(csv.indexOf('21.420.227/0001-66;529.982.247-25;JOAO DA SILVA;ACOUGUE, MERCEARIA') >= 0,
    'CSV traz o nome da persona e troca ";" do texto por "," para não quebrar colunas');
assert.ok(csv.indexOf('RUA DAS FLORES') >= 0, 'endereço exportado');
assert.ok(csv.endsWith('\r\n'), 'CSV termina com quebra de linha');

const csvSemNome = parser.csvDeAprovados([{ cpfFormatado: '529.982.247-25', razaoSocial: 'X' }]);
assert.ok(csvSemNome.indexOf('529.982.247-25;;X;') >= 0, 'sem nome, a célula fica vazia (colunas alinhadas)');

const txt = parser.txtDeReprovados([{ cpfFormatado: '529.982.247-25', finais: ['0906'], motivo: 'Nenhum telefone', ficha: BLOCO_VALIDO }]);
assert.ok(txt.startsWith('### 529.982.247-25 - finais 0906 - Nenhum telefone'), 'cabeçalho do TXT de reprovados');
assert.ok(txt.indexOf('CPF Persona: 529.982.247-25') >= 0, 'TXT mantém a ficha completa');

const txtComRetorno = parser.txtDeReprovados([{
    cpfFormatado: '529.982.247-25', finais: ['0906'], motivo: 'Nenhum telefone', ficha: BLOCO_VALIDO,
    retorno: 'Nenhum resultado\nencontrado'
}]);
assert.ok(txtComRetorno.indexOf('Retorno do site: Nenhum resultado encontrado') >= 0,
    'TXT guarda o retorno do site numa linha só (sem quebrar a ficha)');

console.log('OK - spyhub: exportações CSV (aprovados) e TXT (reprovados)');

/* ---------- motor: estado sem abrir o Chrome ---------- */

const situacao = spyhub.status();
assert.strictEqual(typeof situacao.navegador, 'boolean', 'status.navegador é booleano');
assert.strictEqual(typeof situacao.credenciais, 'boolean', 'status.credenciais é booleano');
assert.strictEqual(typeof situacao.headless, 'boolean', 'status.headless é booleano');
assert.strictEqual(situacao.ocupado, false, 'nenhum job rodando nos testes');
assert.strictEqual(situacao.porta, Number(process.env.CDP_PORT_SPYHUB || 9226), 'porta do Chrome dedicado');
assert.ok(/spyhub\.io/.test(situacao.urlBusca), 'status informa a URL de busca');

assert.strictEqual(typeof spyhub.iniciar, 'function', 'iniciar exportado');
assert.strictEqual(typeof spyhub.instantaneo, 'function', 'instantaneo exportado');
assert.strictEqual(spyhub.instantaneo('nao-existe'), null, 'instantaneo devolve null para id desconhecido');

assert.throws(() => spyhub.iniciar([]), /Nenhum registro/, 'iniciar sem registros falha na hora');

const codigoSpyhub = ler('spyhub.js');
assert.ok(!/require\(['"]puppeteer/.test(codigoSpyhub), 'motor usa CDP puro (sem puppeteer)');

/* credenciais nunca no código: compara com o .env sem embutir os valores aqui
   (o .env fica fora do git; se não existir na máquina, o teste só pula) */
const caminhoEnv = path.join(__dirname, '.env');
const segredosEnv = fs.existsSync(caminhoEnv)
    ? (fs.readFileSync(caminhoEnv, 'utf8').match(/^\s*SPYHUB_(?:USUARIO|SENHA)\s*=\s*(.+)$/gim) || [])
        .map((linha) => linha.slice(linha.indexOf('=') + 1).trim().replace(/^["']|["']$/g, ''))
        .filter((valor) => valor.length >= 3)
    : [];

segredosEnv.forEach((segredo) => {
    assert.ok(codigoSpyhub.indexOf(segredo) === -1,
        'credencial do .env nunca aparece no código-fonte');
});

assert.ok(codigoSpyhub.indexOf('SPYHUB_USUARIO') >= 0 && codigoSpyhub.indexOf('SPYHUB_SENHA') >= 0,
    'motor lê as credenciais do .env');
assert.ok(codigoSpyhub.indexOf('CDP_PORT_SPYHUB') >= 0, 'porta própria do SpyHub');
assert.ok(codigoSpyhub.indexOf('qgc-painel-spyhub') >= 0, 'perfil de Chrome próprio (não briga com o extrator)');

console.log('OK - spyhub: status() e motor sem Chrome/credenciais no código');

/* ---------- CLI: soltar o socket ao terminar ---------- */

let socketFechado = false;
spyhub.encerrarCli({ fechar() { socketFechado = true; } });
assert.strictEqual(socketFechado, true, 'encerrarCli fecha o socket CDP aberto');
assert.doesNotThrow(() => spyhub.encerrarCli(), 'encerrarCli sem conexão não lança');
assert.ok(/finally\s*\{\s*[\s\S]*?encerrarCli\(\)/.test(codigoSpyhub),
    'principal() chama encerrarCli no finally (CLI não fica pendurado)');

console.log('OK - spyhub: CLI solta o socket CDP ao terminar (não fica pendurado)');

/* ---------- casamento do telefone com os 4 finais ---------- */

const telefones = spyhub.extrairTelefones(
    'Telefones: (19) 3272-2219 / (19) 99220-0906 / 5519992200906 / (19) *****-0906 / CPF 529.982.247-25'
);

assert.ok(telefones.some((item) => item.final === '0906' && item.mascarado === false),
    'extrai telefone completo terminando em 0906');
assert.ok(telefones.some((item) => item.mascarado === true), 'reconhece telefone mascarado');

assert.strictEqual(
    spyhub.acharTelefoneComFinal('Telefones: (19) 3272-2219 (19) 99220-0906', '0906', '52998224725').bruto,
    '(19) 99220-0906',
    'aprova quando algum telefone termina nos 4 dígitos'
);
assert.strictEqual(
    spyhub.acharTelefoneComFinal('Nenhum resultado encontrado', '0906', '52998224725'),
    null,
    'sem telefone no texto = não encontrado'
);
assert.strictEqual(
    spyhub.acharTelefoneComFinal('CPF 529.982.247-25', '4725', '52998224725'),
    null,
    'o próprio CPF não conta como telefone'
);
assert.ok(
    spyhub.acharTelefoneComFinal('Telefone cadastro: 55 (**) ***** 0906', '0906', '52998224725'),
    'telefone mascarado terminando nos dígitos também aprova'
);

console.log('OK - spyhub: casamento do telefone com os 4 finais (máscara e CPF excluídos)');

/* ---------- diferença de texto: só o que a consulta acrescentou ---------- */

const BASE_TELA = 'SPY HUB\nPessoa Fisica\nEssa consulta retorna telefones e emails.\nCONSULTAR';
const TELA_DEPOIS = BASE_TELA + '\nNenhum resultado encontrado para o CPF informado';

assert.strictEqual(
    spyhub.textoNovoDepois(TELA_DEPOIS, BASE_TELA),
    'Nenhum resultado encontrado para o CPF informado',
    'textoNovoDepois ignora as instruções fixas da tela'
);
assert.strictEqual(
    spyhub.textoNovoDepois(TELA_DEPOIS, '').indexOf('Pessoa Fisica') >= 0,
    true,
    'sem base, o texto inteiro é considerado novo'
);

console.log('OK - spyhub: diferença de texto (evita "não encontrado" das instruções)');

/* ---------- módulos de consulta: troca automática quando a cota estoura ---------- */

assert.ok(spyhub.MODULOS.length >= 8,
    'os oito módulos curados sempre entram (o mapa do painel pode acrescentar mais)');

/* a ordem curada é o padrão; `SPYHUB_MODULOS_URLS` (ambiente ou .env) pode trocá-la,
   então esta conferência neutraliza a variável (lista vazia) e olha a lista curada */
const modulosUrlAntes = process.env.SPYHUB_MODULOS_URLS;

process.env.SPYHUB_MODULOS_URLS = ' ';
const ordemCurada = spyhub.montarModulos([]);
if (modulosUrlAntes === undefined) delete process.env.SPYHUB_MODULOS_URLS;
else process.env.SPYHUB_MODULOS_URLS = modulosUrlAntes;

assert.deepStrictEqual(ordemCurada.slice(0, 8).map((modulo) => modulo.url), [
    'https://app.spyhub.io/search/tracker',
    'https://app.spyhub.io/search/cpf-top',
    'https://app.spyhub.io/search/localize',
    'https://app.spyhub.io/search/completa',
    'https://app.spyhub.io/search/cadsus',
    'https://app.spyhub.io/search/pessoa-fisica',
    'https://app.spyhub.io/search/avancada-pro',
    'https://app.spyhub.io/search/avancada'
], 'ordem curada: tracker -> cpf-top -> localize -> completa -> cadsus -> pessoa-fisica -> avancada-pro -> avancada');
assert.strictEqual(ordemCurada[0].id, 'tracker',
    'na lista curada o Tracker é o primeiro (é o que devolve o número certo)');
assert.strictEqual(ordemCurada[5].id, 'pessoa-fisica',
    'a P.Física de verdade (/search/pessoa-fisica) entra como módulo de CPF');
assert.strictEqual(ordemCurada[5].porNome, false,
    'P.Física consulta por CPF (a aba 2 da tela), não pela busca por nome');
assert.strictEqual(ordemCurada[7].id, 'avancada',
    'a busca por NOME (/search/avancada) fica por último, como reserva');

/* a fila viva (MODULOS) é a mesma que montarModulos() monta com a ordem configurada */
assert.deepStrictEqual(spyhub.MODULOS.map((modulo) => modulo.url),
    spyhub.montarModulos().map((modulo) => modulo.url),
    'fila do motor segue a ordem configurada (SPYHUB_MODULOS_URLS no .env ou no ambiente)');
assert.deepStrictEqual(spyhub.MODULOS.filter((modulo) => modulo.porNome).map((modulo) => modulo.id).sort(),
    ['avancada', 'avancada-pro'], 'só os módulos sem CPF entram na reserva por nome');

const situacaoModulos = spyhub.status();
assert.ok(situacaoModulos.modulos.length >= 3, 'status lista os módulos (curados + mapa)');
assert.strictEqual(situacaoModulos.modulos[0].ativo, true, 'o primeiro módulo começa ativo');
assert.ok(/^\d+\/\d+$/.test(situacaoModulos.moduloQuota), 'status informa a cota do módulo ativo (selo X/Y)');

assert.deepStrictEqual(spyhub.quotaDoTexto('Consultas usadas 12/100'), { usadas: 12, total: 100 },
    'lê o selo usadas/total');
assert.strictEqual(spyhub.quotaDoTexto('Data 01/02/2024 sem selo'), null,
    'data 01/02 não é confundida com selo de cota');
assert.strictEqual(spyhub.quotaDoTexto('03/12/2026 00:24'), null,
    'o relógio do topo (dd/mm/aaaa) não vira selo 3/12');
const RELOGIO_COM_SALDO = ['03/12/2026 00:24', 'SALDO', '0 / 100'].join(String.fromCharCode(10));
assert.deepStrictEqual(spyhub.quotaDoTexto(RELOGIO_COM_SALDO), { usadas: 0, total: 100 },
    'com a data descartada, o selo de verdade (0/100) é o escolhido');
assert.strictEqual(spyhub.quotaDoTexto('sem selo nenhum'), null, 'sem selo devolve null');

/* tela com os três selos (como a lista de módulos do print): cada um acha o seu */
const TELA_MODULOS = [
    '100 / 100', 'CONSULTA P.FÍSICA',
    '0 / 100', 'CONSULTA TRACKER',
    '0 / 100', 'CONSULTA CPF TOP'
].join('\n');

const moduloTracker = spyhub.MODULOS.find((modulo) => modulo.id === 'tracker');
const moduloCpfTop = spyhub.MODULOS.find((modulo) => modulo.id === 'cpf-top');
const moduloReserva = spyhub.MODULOS.find((modulo) => modulo.id === 'pessoa-fisica');

assert.ok(moduloTracker && moduloCpfTop && moduloReserva, 'Tracker, CPF TOP e P.Física continuam na fila');
assert.strictEqual(moduloReserva.porNome, false,
    'P.Física na fila é consulta por CPF (não é mais a busca por nome)');

assert.deepStrictEqual(spyhub.quotaDoTexto(TELA_MODULOS, moduloTracker.chaves), { usadas: 0, total: 100 },
    'Tracker lê o próprio selo (0/100), não o 100/100 do vizinho');
assert.deepStrictEqual(spyhub.quotaDoTexto(TELA_MODULOS, moduloCpfTop.chaves), { usadas: 0, total: 100 },
    'CPF TOP lê o próprio selo (0/100)');
assert.deepStrictEqual(spyhub.quotaDoTexto(TELA_MODULOS, moduloReserva.chaves), { usadas: 100, total: 100 },
    'P.Física lê o próprio selo (100/100) da lista "CONSULTA P.FÍSICA"');

/* cada módulo novo procura o próprio nome no selo */
assert.deepStrictEqual(spyhub.quotaDoTexto('5 / 12\nCONSULTA LOCALIZE', ['consulta localize']), { usadas: 5, total: 12 },
    'selo da Consulta Localize é lido pelo próprio nome');
assert.deepStrictEqual(spyhub.quotaDoTexto('7 / 12\nCONSULTA CADSUS', ['consulta cadsus']), { usadas: 7, total: 12 },
    'selo da Consulta CADSUS é lido pelo próprio nome');
assert.deepStrictEqual(spyhub.quotaDoTexto('9 / 12\nCONSULTA P.FÍSICA PRO', ['consulta p.fisica pro']), { usadas: 9, total: 12 },
    'P.Física PRO não é confundida com a P.Física simples');

assert.strictEqual(spyhub.textoIndicaLimite('Você atingiu o limite de consultas diárias'), true,
    'aviso de limite na página é reconhecido');
assert.strictEqual(spyhub.textoIndicaLimite('Limite de 100 consultas por dia'), false,
    'texto de ajuda com a palavra limite não marca o módulo como esgotado');

const modulosDoMotor = spyhub.modulosDoMotor();
assert.strictEqual(modulosDoMotor.length, spyhub.MODULOS.length, 'motor guarda o estado de cada módulo');

/* estourou um módulo: o próximo da fila assume; todos estourados: a consulta para */
modulosDoMotor.forEach((modulo) => spyhub.liberarModulo(modulo, null));
spyhub.esgotarModulo(modulosDoMotor[0], 'selo 100/100');

const restantes = spyhub.modulosDisponiveis().map((modulo) => modulo.id);
assert.strictEqual(restantes[0], modulosDoMotor[1].id, 'módulo no limite -> o próximo da fila assume');
assert.strictEqual(restantes.length, modulosDoMotor.length - 1, 'a fila perde só o módulo esgotado');

modulosDoMotor.forEach((modulo) => spyhub.esgotarModulo(modulo, 'selo 100/100'));
assert.deepStrictEqual(spyhub.modulosDisponiveis(), [],
    'sem módulo livre a consulta para (não fica batendo à toa)');
assert.strictEqual(spyhub.modulosDisponiveis(Date.now() + 11 * 60 * 1000).length, modulosDoMotor.length,
    'passado o tempo de revalidação, os módulos voltam para a fila');

/* o selo lido na tela manda no contador */
modulosDoMotor.forEach((modulo) => spyhub.liberarModulo(modulo, null));
const motorTracker = modulosDoMotor.find((modulo) => modulo.id === 'tracker');
spyhub.atualizarCota(motorTracker, 'CONSULTA TRACKER 5 / 100');
assert.strictEqual(motorTracker.usadas, 5, 'selo da tela atualiza o contador do módulo');
spyhub.atualizarCota(motorTracker, 'sem selo na tela');
assert.strictEqual(motorTracker.usadas, 6, 'sem selo na tela, conta +1 consulta');

/* limpa o estado compartilhado para os próximos testes */
modulosDoMotor.forEach((modulo) => {
    modulo.usadas = 0;
    modulo.esgotado = false;
    modulo.motivo = '';
    modulo.verificadoEm = 0;
});

assert.ok(codigoSpyhub.indexOf('/search/tracker') >= 0 && codigoSpyhub.indexOf('/search/cpf-top') >= 0,
    'motor conhece os três módulos do SpyHub');
assert.ok(codigoSpyhub.indexOf('function consultarNoModulo') >= 0
    && codigoSpyhub.indexOf('trocando para o próximo módulo') >= 0,
    'motor repete o CPF no próximo módulo quando a cota estoura');

console.log('OK - spyhub: módulos (100 por URL) com troca automática quando a cota estoura');

/* ---------- mapa dos módulos do painel (spyhub-modulos.json) ---------- */

const MAPA_TESTE = [
    {
        id: 'tracker',
        nome: 'Consulta Tracker',
        url: 'https://app.spyhub.io/search/tracker',
        chaves: ['consulta tracker'],
        selo: '12/12',
        aceitaCpf: true
    },
    {
        id: 'avancada',
        nome: 'Consulta P.Física',
        url: 'https://app.spyhub.io/search/avancada',
        chaves: ['consulta p.fisica'],
        selo: '1/12',
        aceitaCpf: false
    },
    {
        id: 'veiculos',
        nome: 'Consulta Veículos',
        url: 'https://app.spyhub.io/search/veiculos',
        chaves: ['consulta veiculos'],
        selo: '0/12',
        aceitaCpf: true
    }
];

/* a ordem pode vir do .env/ambiente; este bloco confere a LISTA CURADA, então
   neutraliza a variável (lista vazia) sem tocar no .env da máquina */
const modulosUrlAmbiente = process.env.SPYHUB_MODULOS_URLS;

process.env.SPYHUB_MODULOS_URLS = ' ';

const montadoDoMapa = spyhub.montarModulos(MAPA_TESTE);

assert.deepStrictEqual(montadoDoMapa.slice(0, 3).map((modulo) => modulo.id), ['tracker', 'cpf-top', 'localize'],
    'a lista curada continua na frente, na ordem do motor');
assert.strictEqual(montadoDoMapa.length, 9, 'módulo novo que o painel mostrou entra no fim da fila');
assert.strictEqual(montadoDoMapa[8].id, 'veiculos', 'módulo descoberto é usado na troca automática');
assert.strictEqual(montadoDoMapa[8].url, 'https://app.spyhub.io/search/veiculos', 'URL do módulo descoberto');
assert.strictEqual(montadoDoMapa[0].selo, '12/12', 'selo do mapa vai para o módulo');
assert.strictEqual(montadoDoMapa[0].semCpf, false, 'módulo com CPF não é marcado como só-nome');
assert.strictEqual(montadoDoMapa.find((modulo) => modulo.id === 'avancada').semCpf, true,
    'módulo que só consulta por NOME é marcado pelo mapa');
assert.strictEqual(montadoDoMapa.find((modulo) => modulo.id === 'avancada').porNome, true,
    'módulo só-nome entra na reserva por nome em vez de ser descartado');
assert.deepStrictEqual(spyhub.cotaDoSelo('3/12'), { usadas: 3, total: 12 }, 'selo 3/12 vira cota numérica');
assert.strictEqual(spyhub.cotaDoSelo(''), null, 'sem selo, cota desconhecida');

if (modulosUrlAmbiente === undefined) delete process.env.SPYHUB_MODULOS_URLS;
else process.env.SPYHUB_MODULOS_URLS = modulosUrlAmbiente;

/* ---------- ordem vinda do .env (sem dotenv nem `set` antes de iniciar) ---------- */

const pastaEnv = fs.mkdtempSync(path.join(os.tmpdir(), 'spyhub-env-'));
const cwdOriginal = process.cwd();

fs.writeFileSync(path.join(pastaEnv, '.env'),
    'SPYHUB_MODULOS_URLS=https://app.spyhub.io/search/pessoa-fisica,https://app.spyhub.io/search/tracker\n',
    'utf8');

process.chdir(pastaEnv);
delete process.env.SPYHUB_MODULOS_URLS;

const ordemDoEnv = spyhub.montarModulos([]);

process.chdir(cwdOriginal);
fs.unlinkSync(path.join(pastaEnv, '.env'));
fs.rmdirSync(pastaEnv);

assert.deepStrictEqual(ordemDoEnv.map((modulo) => modulo.id), ['pessoa-fisica', 'tracker'],
    'SPYHUB_MODULOS_URLS do .env manda na ordem do motor (P.Física antes do Tracker)');
assert.strictEqual(ordemDoEnv[0].nome, 'Consulta P.Física', 'URL do .env herda o nome curado');
assert.strictEqual(ordemDoEnv[0].porNome, false, 'P.Física na frente consulta por CPF (aba 2 da tela)');
assert.strictEqual(ordemDoEnv[1].porNome, false, 'Tracker segue como busca por CPF');
assert.strictEqual(ordemDoEnv.length, 2, 'lista do .env também fecha a fila de módulos');

const arquivoMapa = path.join(os.tmpdir(), 'spyhub-mapa-teste-' + process.pid + '.json');

spyhub.gravarMapa(MAPA_TESTE, arquivoMapa);

const mapaLido = spyhub.lerMapa(arquivoMapa);

assert.strictEqual(mapaLido.length, 3, 'mapa gravado volta com os três módulos');
assert.strictEqual(mapaLido[2].aceitaCpf, true, 'aceitaCpf sobrevive ao JSON');
assert.strictEqual(mapaLido[1].aceitaCpf, false, 'módulo só-nome continua marcado ao reler');
assert.deepStrictEqual(mapaLido[0].chaves, ['consulta tracker'], 'chaves do selo sobrevivem ao JSON');

fs.unlinkSync(arquivoMapa);
assert.strictEqual(spyhub.lerMapa(arquivoMapa), null, 'sem arquivo de mapa, montarModulos usa a lista curada');

assert.strictEqual(typeof spyhub.EXPRESSAO_MENU, 'string', 'leitura do menu é exportada como texto');
assert.doesNotThrow(() => new Function('return ' + spyhub.EXPRESSAO_MENU), 'EXPRESSAO_MENU compila na página');
assert.ok(spyhub.EXPRESSAO_MENU.indexOf('a[href]') >= 0 && spyhub.EXPRESSAO_MENU.indexOf('search') >= 0,
    'leitura do menu procura os links /search/<módulo>');
assert.ok(/async function mapearModulos\(\)/.test(codigoSpyhub), 'motor sabe mapear os módulos do painel');
assert.strictEqual(typeof spyhub.EXPRESSAO_LINKS, 'string', 'listagem de links do painel é exportada');
assert.doesNotThrow(() => new Function('return ' + spyhub.EXPRESSAO_LINKS), 'EXPRESSAO_LINKS compila na página');
assert.strictEqual(typeof spyhub.EXPRESSAO_ROTAS, 'string', 'varredura de rotas /search/<slug> é exportada');
assert.doesNotThrow(() => new Function('return ' + spyhub.EXPRESSAO_ROTAS), 'EXPRESSAO_ROTAS compila na página');
assert.ok(spyhub.EXPRESSAO_ROTAS.indexOf('document.scripts') >= 0,
    'varredura de rotas lê os bundles JS do painel (módulo fora do menu)');
assert.ok(spyhub.EXPRESSAO_ROTAS.indexOf('getEntriesByType') >= 0,
    'varredura de rotas vê também o chunk carregado sob demanda (performance)');
assert.strictEqual(typeof spyhub.EXPRESSAO_TITULO, 'string', 'título da tela do módulo é exportado');
assert.doesNotThrow(() => new Function('return ' + spyhub.EXPRESSAO_TITULO), 'EXPRESSAO_TITULO compila na página');
assert.strictEqual(typeof spyhub.candidatosDeModulos, 'function', 'motor junta as pistas de módulo');
assert.strictEqual(typeof spyhub.resumirOrigens, 'function', 'motor resume de onde veio cada candidato');
assert.strictEqual(spyhub.resumirOrigens([{ origem: 'curado' }, { origem: 'menu' }, { origem: 'menu' }]),
    'curado: 1, menu: 2', 'resumo das origens conta por fonte');
assert.ok(codigoSpyhub.indexOf("comando === 'mapear'") >= 0, 'CLI tem o comando mapear');
assert.ok(codigoSpyhub.indexOf('node spyhub.js mapear') >= 0, 'ajuda do CLI cita o mapear');
assert.ok(codigoSpyhub.indexOf('function cotaDoSelo') >= 0, 'total real do plano vem do selo do mapa');

/* ---------- busca por NOME (módulos sem CPF: avancada-pro e avancada) ---------- */

assert.deepStrictEqual(spyhub.partesDaData('12/03/1985'), { dia: '12', mes: '03', ano: '1985' },
    'data brasileira vira dia/mês/ano');
assert.deepStrictEqual(spyhub.partesDaData('1985-03-12'), { dia: '12', mes: '03', ano: '1985' },
    'data ISO vira dia/mês/ano');
assert.deepStrictEqual(spyhub.partesDaData('1985'), { dia: '', mes: '', ano: '1985' },
    'só o ano alimenta o campo ANO do avancada-pro');
assert.strictEqual(spyhub.partesDaData('sem data'), null, 'sem data legível devolve null');

const REGISTRO_NOME = {
    cpf: '12345678909',
    cpfFormatado: '123.456.789-09',
    nome: 'Maria  da Silva',
    nascimento: '12/03/1985',
    cidade: 'Campinas',
    finais: ['0906']
};

assert.deepStrictEqual(spyhub.valoresDoNome({ camposNome: ['nome', 'ano', 'mes', 'cidade'] }, REGISTRO_NOME), [
    { campo: 'nome', valor: 'Maria da Silva' },
    { campo: 'ano', valor: '1985' },
    { campo: 'mes', valor: '03' },
    { campo: 'cidade', valor: 'Campinas' }
], 'avancada-pro recebe nome + ano + mês + cidade');

assert.deepStrictEqual(
    spyhub.valoresDoNome({ camposNome: ['nome', 'nascimento', 'cidade'] }, REGISTRO_NOME).map((item) => item.campo),
    ['nome', 'nascimento', 'cidade'],
    'avancada recebe nome + nascimento + cidade'
);

assert.deepStrictEqual(spyhub.valoresDoNome({ camposNome: [] }, { nome: 'Joao Souza' }),
    [{ campo: 'nome', valor: 'Joao Souza' }], 'sem campos mapeados, tenta só o nome');

assert.deepStrictEqual(
    spyhub.valoresDoNome({ camposNome: ['nome', 'nascimento'] }, { nome: '', nascimento: '1985-03-12' }),
    [{ campo: 'nascimento', valor: '12/03/1985' }],
    'registro sem nome não preenche o campo principal (o módulo é pulado)'
);

assert.deepStrictEqual(Object.keys(spyhub.SELETORES_CAMPO_NOME).sort(),
    ['ano', 'cidade', 'mes', 'nascimento', 'nome'],
    'seletores da busca por nome cobrem os campos das duas telas');

assert.strictEqual(spyhub.RE_SEM_RESULTADO.test('Nenhum registro encontrado'), true,
    'retorno "Nenhum registro encontrado" da busca por nome conta como sem resultado');
assert.strictEqual(spyhub.RE_SEM_RESULTADO.test('Nenhum resultado para os filtros informados'), true,
    'retorno "Nenhum resultado" continua reconhecido');
assert.strictEqual(spyhub.RE_SEM_RESULTADO.test('MARIA DA SILVA SANTOS\\n(19) *****-0906'), false,
    'resultado com telefone mascarado não é tratado como vazio');

assert.ok(codigoSpyhub.indexOf('async function consultarPorNome') >= 0,
    'motor consulta pelo nome quando o módulo não tem CPF');
assert.ok(codigoSpyhub.indexOf("falha.codigo === 'sem-nome'") >= 0,
    'registro sem nome pula o módulo por nome sem gastar crédito');
assert.ok(codigoSpyhub.indexOf('camposNomeVisiveis') >= 0 && codigoSpyhub.indexOf('aceitaNome') >= 0,
    'mapear grava se a tela aceita nome e o que ela pede');
assert.ok(codigoSpyhub.indexOf("comando === 'nome'") >= 0 && codigoSpyhub.indexOf('async function conferirCampoNome') >= 0,
    'CLI tem `nome` (confere o preenchimento do nome sem clicar em CONSULTAR)');

console.log('OK - spyhub: busca por nome (avancada/avancada-pro) como reserva de cota');

console.log('OK - spyhub: mapa dos módulos do painel (selo, aceita CPF e troca automática)');

/* ---------- tela bloqueada pelo Cloudflare e aba CPF ---------- */

const TELA_CLOUDFLARE = [
    'app.spyhub.io',
    'Executando verificação de segurança',
    'Este site utiliza um serviço de segurança para proteção contra bots maliciosos.',
    'Ray ID: a60994f1e8e861cc',
    'Desempenho e segurança da Cloudflare'
].join('\n');

assert.strictEqual(spyhub.paginaBloqueada(TELA_CLOUDFLARE), true,
    'tela "Executando verificação de segurança" é reconhecida como bloqueio do Cloudflare');
assert.strictEqual(spyhub.paginaBloqueada('Um momento…'), true, 'interstício "Um momento..." bloqueia');
assert.strictEqual(spyhub.paginaBloqueada('Just a moment...'), true, 'interstício em inglês bloqueia');
assert.strictEqual(spyhub.paginaBloqueada('CONSULTA TRACKER\nCPF\nCONSULTAR'), false,
    'tela normal do SpyHub não é confundida com bloqueio');
assert.strictEqual(spyhub.paginaBloqueada(''), false, 'texto vazio não bloqueia');
assert.ok(spyhub.PADRAO.esperaDesafio >= 5000, 'há espera configurável para o desafio do Cloudflare');

/* O CPF só pode ser digitado em campo de CPF: no Tracker a aba abria em NOME e o
   número ia para "NOME OU RAZÃO SOCIAL". */
assert.ok(codigoSpyhub.indexOf('A aba CPF não abriu') >= 0,
    'motor para quando a aba CPF não abre (não digita o CPF no nome)');
assert.ok(/ERROS_FATAIS = \[[^\]]*'aba-cpf'/.test(codigoSpyhub),
    'aba CPF que não abre é erro fatal (não queima a lista inteira)');
assert.ok(codigoSpyhub.indexOf('EXPRESSAO_CAMPO_CPF') >= 0
    && codigoSpyhub.indexOf('CLIQUE_ABA_CPF') >= 0,
    'aba CPF é clicada e confirmada pelo campo de CPF visível');
assert.ok(codigoSpyhub.indexOf('jaNaTelaDoModulo') >= 0,
    'motor não recarrega a página quando já está na tela do módulo');

/* Cloudflare no meio da lista: o job tenta liberar a sessão e repete o registro
   em vez de derrubar a verificação inteira (antes, 1 desafio = 0/40 e job morto) */
assert.ok(/job\.resgates < MAX_RESGATES/.test(codigoSpyhub),
    'desafio do Cloudflare no meio da lista repete o mesmo registro (resgate)');
assert.ok(/const MAX_RESGATES = Math\.max\(0, Number\(process\.env\.SPYHUB_RESGATES_CLOUDFLARE/.test(codigoSpyhub),
    'quantos resgates o job pode tentar é configurável (SPYHUB_RESGATES_CLOUDFLARE)');
assert.ok(/resgates: 0/.test(codigoSpyhub), 'job começa com o contador de resgates zerado');

/* o JS que roda na página da aba CPF tem de compilar: um `await` fora de async já
   deixou o clique mudo (o motor caía no campo NOME sem avisar) */
['EXPRESSAO_CAMPO_CPF', 'EXPRESSAO_ABA_CPF', 'CLIQUE_ABA_CPF'].forEach((nome) => {
    const codigo = spyhub[nome];

    assert.strictEqual(typeof codigo, 'string', nome + ' é exportado como texto');
    assert.doesNotThrow(() => new Function('return ' + codigo), nome + ' compila na página');
});

assert.ok(/^\(async \(\) => \{/.test(spyhub.CLIQUE_ABA_CPF),
    'clique da aba CPF é async (usa await na espera do painel)');
assert.ok(spyhub.CLIQUE_ABA_CPF.indexOf('#li_module_pf_cpf a') >= 0,
    'clique usa o id real da aba CPF do Tracker (#li_module_pf_cpf)');
assert.ok(spyhub.CLIQUE_ABA_CPF.indexOf('radioPf') >= 0,
    'clique garante PESSOA FISICA marcada antes de abrir a aba CPF');

/* campo de CPF na tela mas "não encontrado": o campo ficou desabilitado /
   somente-leitura depois de uma consulta que não voltou (o print do painel
   mostrava "Campos visíveis: input, input, [name=cpf]") */
assert.doesNotThrow(() => new Function('return ' + spyhub.EXPRESSAO_CAMPOS),
    'retrato dos campos (EXPRESSAO_CAMPOS) compila na página');
assert.ok(codigoSpyhub.indexOf('el.removeAttribute("disabled")') >= 0
    && codigoSpyhub.indexOf('el.removeAttribute("readonly")') >= 0,
    'campo travado é liberado antes de digitar (não para em campo-busca)');
assert.ok(codigoSpyhub.indexOf('const renderizado = (el) =>') >= 0,
    'segunda passada acha campo visível mesmo com opacidade/estado estranho');
assert.ok(codigoSpyhub.indexOf('async function diagnosticarCampos(cdp)') >= 0,
    'erro de campo-busca mostra o estado de cada campo');
assert.ok(codigoSpyhub.indexOf("comando === 'campos'") >= 0
    && codigoSpyhub.indexOf("node spyhub.js campos") >= 0,
    'CLI tem `campos` (diagnóstico do campo sem digitar nem consultar)');

/* /search/avancada é busca por NOME: nada de digitar CPF lá (gastava consulta
   procurando o CPF como se fosse nome). A P.Física de verdade é pessoa-fisica,
   que abre a aba CPF igual ao Tracker. */
assert.ok(codigoSpyhub.indexOf("caminho: '/search/pessoa-fisica'") >= 0,
    'P.Física aponta para /search/pessoa-fisica (tela que tem a aba CPF)');
assert.ok(codigoSpyhub.indexOf("'sem-cpf'") >= 0,
    'tela sem campo de CPF devolve o código sem-cpf');
assert.ok(/falha\.codigo === 'sem-cpf'/.test(codigoSpyhub)
    && codigoSpyhub.indexOf('página não aceita consulta por CPF (só nome)') >= 0,
    'módulo que só consulta por nome é marcado e o CPF segue para o próximo');

console.log('OK - spyhub: bloqueio do Cloudflare e aba CPF (o CPF não vai mais para o nome)');

/* ---------- integração: rotas, tela e CSS ---------- */

const servidor = ler('index.js');
const rotas = ler(path.join('routes', 'contatos-spyhub.js'));
const html = ler('index.html');
const app = ler('app.js');
const estilos = ler('style.css');
const exemploEnv = ler('.env.exemplo');

assert.ok(servidor.indexOf("require('./routes/contatos-spyhub')") >= 0, 'index.js carrega as rotas do SpyHub');
assert.ok(servidor.indexOf("app.use('/api/spyhub'") >= 0, 'rotas montadas em /api/spyhub');

assert.ok(rotas.indexOf("router.post('/verificar'") >= 0, 'POST /verificar existe');
assert.ok(rotas.indexOf("router.get('/jobs/:id'") >= 0, 'GET /jobs/:id existe');
assert.ok(rotas.indexOf("router.get('/jobs/:id/aprovados.csv'") >= 0, 'exportação CSV no servidor');
assert.ok(rotas.indexOf("router.get('/jobs/:id/reprovados.txt'") >= 0, 'exportação TXT no servidor');
assert.ok(rotas.indexOf("router.post('/fechar'") >= 0, 'POST /fechar existe');
assert.ok(rotas.indexOf('exigirAdmin') >= 0, 'todas as rotas passam pela autenticação de admin');
assert.ok(rotas.indexOf('sem-registros') < 0 || rotas.indexOf("'sem-chrome'") >= 0,
    'rota trata a falta de Chrome');
assert.ok(rotas.indexOf('parseEntrada') >= 0, 'parser roda no backend');

assert.ok(html.indexOf('id="view-spyhub"') >= 0, 'tela Verificação SpyHub existe');
assert.ok(html.indexOf('data-view="spyhub"') >= 0, 'botão no menu leva para a tela');
assert.ok(html.indexOf('id="spyhub-texto"') >= 0, 'caixa para colar a lista');
assert.ok(html.indexOf('id="spyhub-arquivo"') >= 0, 'upload do arquivo .txt/.csv');
assert.ok(html.indexOf('onclick="executarVerificacaoSpyhub()"') >= 0, 'botão Executar Verificação');
assert.ok(html.indexOf('id="tabela-spyhub-aprovados"') >= 0, 'tabela de aprovados');
assert.ok(html.indexOf('<th>Nome</th>') >= 0, 'tabela de aprovados tem a coluna Nome');
assert.ok(app.indexOf("escaparHtml(item.nome || '')") >= 0, 'app.js mostra o nome do aprovado na tabela');
assert.ok(html.indexOf('id="lista-spyhub-reprovados"') >= 0, 'lista de reprovados');
assert.ok(html.indexOf('onclick="baixarSpyhubAprovados()"') >= 0, 'botão de exportar aprovados');
assert.ok(html.indexOf('onclick="baixarSpyhubReprovados()"') >= 0, 'botão de exportar reprovados');

['executarVerificacaoSpyhub', 'carregarArquivoSpyhub', 'verificarSpyhubStatus', 'renderizarSpyhub',
    'acompanharSpyhub', 'baixarSpyhubAprovados', 'baixarSpyhubReprovados', 'limparSpyhub'].forEach((nome) => {
        assert.ok(app.indexOf('function ' + nome) >= 0, 'app.js define ' + nome);
    });

assert.ok(app.indexOf("'/api/spyhub/verificar'") >= 0, 'app.js envia a lista para /api/spyhub/verificar');
assert.ok(app.indexOf("'/api/spyhub/jobs/'") >= 0, 'app.js acompanha o job por polling');
assert.ok(app.indexOf("spyhub: 'Verificação SpyHub'") >= 0, 'título da tela no mapa de navegação');
assert.ok(app.indexOf("if (view === 'spyhub') verificarSpyhubStatus(true);") >= 0, 'tela checa o Chrome ao abrir');
assert.ok(app.indexOf('dados.moduloAtivo') >= 0 && app.indexOf('spyhubSituacao.modulo') >= 0,
    'app.js mostra o módulo ativo (e a cota) no status da tela');
assert.ok(codigoSpyhub.indexOf("modulo: resultado.modulo || ''") >= 0,
    'motor grava no aprovado qual módulo respondeu (auditoria da cota)');

assert.ok(estilos.indexOf('.spyhub-log') >= 0, 'CSS do log');
assert.ok(estilos.indexOf('.spyhub-linha.ok') >= 0, 'CSS das linhas aprovadas');
assert.ok(estilos.indexOf('.spyhub-ficha') >= 0, 'CSS das fichas reprovadas');
assert.ok(estilos.indexOf('.spyhub-texto') >= 0, 'CSS da caixa de entrada');

assert.ok(exemploEnv.indexOf('SPYHUB_USUARIO') >= 0 && exemploEnv.indexOf('SPYHUB_SENHA') >= 0,
    '.env.exemplo documenta as credenciais do SpyHub');
assert.ok(exemploEnv.indexOf('CDP_PORT_SPYHUB') >= 0, '.env.exemplo documenta a porta própria');
assert.ok(exemploEnv.indexOf('SPYHUB_MODULOS_URLS') >= 0, '.env.exemplo documenta a lista de módulos');

console.log('OK - spyhub: rota /api/spyhub, tela, handlers, CSS e .env.exemplo');

/* ---------- rotas de verdade (router chamado sem abrir porta) ---------- */

const criarRotasSpyhub = require('./routes/contatos-spyhub');

(async () => {
    /* admin liberado de propósito: aqui só testamos a lógica das rotas.
       Sem servidor HTTP: em Windows com proxy/firewall o loopback falha
       de forma intermitente (ETIMEDOUT) e o teste ficaria instável. */
    const router = criarRotasSpyhub({ exigirAdmin: (req, res, next) => next() });

    const chamarRota = (metodo, caminho, corpo) => new Promise((ok, falhar) => {
        const req = { method: metodo, url: caminho, originalUrl: caminho, body: corpo || {}, headers: {}, query: {}, params: {} };
        const res = {
            statusCode: 200,
            cabecalhos: {},
            corpo: undefined,
            status(codigo) { this.statusCode = codigo; return this; },
            setHeader(nome, valor) { this.cabecalhos[String(nome).toLowerCase()] = valor; },
            json(dados) { this.corpo = dados; ok({ status: this.statusCode, corpo: dados, cabecalhos: this.cabecalhos }); },
            send(dados) { this.corpo = dados; ok({ status: this.statusCode, corpo: dados, cabecalhos: this.cabecalhos }); },
            end() { ok({ status: this.statusCode, corpo: this.corpo, cabecalhos: this.cabecalhos }); }
        };

        Promise.resolve(router.handle(req, res, () => ok({ status: 404, corpo: {} }))).catch(falhar);
    });

    const status = await chamarRota('GET', '/status');
    assert.strictEqual(status.status, 200, 'GET /status responde 200');
    assert.strictEqual(status.corpo.success, true, 'GET /status marca success');
    assert.strictEqual(typeof status.corpo.navegador, 'boolean', 'GET /status informa o Chrome');
    assert.strictEqual(typeof status.corpo.credenciais, 'boolean', 'GET /status informa as credenciais');

    const vazio = await chamarRota('POST', '/verificar', {});
    assert.strictEqual(vazio.status, 400, 'lista vazia responde 400');

    const semRegistro = await chamarRota('POST', '/verificar', { texto: 'texto sem CPF nem CNPJ' });
    assert.strictEqual(semRegistro.status, 400, 'texto sem registros responde 400');
    assert.ok(/Nenhum registro/i.test(semRegistro.corpo.message), 'mensagem explica que não há registros');

    const grande = await chamarRota('POST', '/verificar', { texto: 'x'.repeat(2 * 1024 * 1024 + 10) });
    assert.strictEqual(grande.status, 413, 'lista acima de 2 MB responde 413');
    assert.ok(/muito grande/i.test(grande.corpo.message), 'mensagem pede para dividir a lista');

    const jobInexistente = await chamarRota('GET', '/jobs/00000000-0000-0000-0000-000000000000');
    assert.strictEqual(jobInexistente.status, 404, 'job desconhecido responde 404');

    const csvInexistente = await chamarRota('GET', '/jobs/nao-existe/aprovados.csv');
    assert.strictEqual(csvInexistente.status, 404, 'exportação de job desconhecido responde 404');

    /* EXPRESSAO_ROTAS roda na página: além do HTML e dos <script>, precisa ver o
       chunk carregado sob demanda (performance.getEntriesByType) — é onde mora a
       rota de um módulo que não aparece no menu. */
    const rodarRotas = new Function('document', 'location', 'window', 'performance', 'fetch',
        'return ' + spyhub.EXPRESSAO_ROTAS);
    const origemRotas = 'https://app.spyhub.io';
    const baixadosRotas = [];
    const rotasDaPagina = await rodarRotas(
        {
            documentElement: { innerHTML: '<a href="/search/tracker">Tracker</a>' },
            scripts: [{ src: origemRotas + '/app.js' }]
        },
        { origin: origemRotas },
        { performance: { getEntriesByType: () => [] } },
        {
            getEntriesByType: () => [
                { name: origemRotas + '/app.js' },
                { name: origemRotas + '/chunks/localize.9f2.js?v=3' },
                { name: 'https://cdn.outro.com/lib.js' },
                { name: origemRotas + '/logo.png' }
            ]
        },
        (src) => {
            baixadosRotas.push(src);

            const corpo = src.indexOf('localize') >= 0 ? 'path: "/search/localize"' : 'nada';

            return Promise.resolve({ text: () => Promise.resolve(corpo) });
        }
    );

    assert.deepStrictEqual(rotasDaPagina, ['localize', 'tracker'],
        'varredura de rotas acha o módulo do chunk lazy e ignora CDN/imagem');
    assert.deepStrictEqual(baixadosRotas, [origemRotas + '/app.js', origemRotas + '/chunks/localize.9f2.js?v=3'],
        'bundle que já é <script> não é baixado de novo pela lista de recursos');
    console.log('OK - spyhub: rotas /search/<slug> saem do HTML, dos bundles e dos chunks lazy');

    console.log('OK - spyhub: rotas /status, /verificar e /jobs/:id respondem como esperado');
    console.log('\nTodos os testes do SpyHub passaram.');
})().catch((falha) => {
    console.error(falha);
    process.exit(1);
});




