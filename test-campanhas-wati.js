/*
 * QGC TEAM by JV - Testes do cruzamento com a Wati
 *
 * O painel "Campanhas enviadas" mostra os números do webhook e, ao lado, os
 * números oficiais da Wati (enviados, entregues, lidos, falhas). Este teste
 * garante:
 *   - a leitura das estatísticas que a Wati devolve em /api/ext/v3/broadcasts/{id};
 *   - o casamento pelo nome (a Wati guarda o broadcast higienizado, com "_");
 *   - a soma de campanhas repetidas com o mesmo nome, sem contar duas vezes;
 *   - a rota /api/campanhas/wati registrada antes de /api/campanhas.
 *
 * Roda com: node test-campanhas-wati.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
    estatisticasBroadcastWati,
    chaveNomeBroadcast,
    indexarBroadcastsWati,
    vincularEstatisticasWati,
    rotuloBroadcastWati
} = require('./index');

/* ---------- 1. Estatísticas de uma campanha da Wati ---------- */

const completa = estatisticasBroadcastWati({
    id: 'b1',
    name: 'Promo_o_JV_03_12',
    statistics: {
        total_recipients: 100,
        total_pending: 2,
        total_queued: 3,
        total_sending: 1,
        total_sent: 90,
        total_delivered: 80,
        total_read: 60,
        total_failed: 6,
        total_stopped: 1
    }
});

assert.strictEqual(completa.total, 100, 'total de destinatários da campanha');
assert.strictEqual(completa.enviados, 90, 'enviados vêm de total_sent');
assert.strictEqual(completa.entregues, 80, 'entregues vêm de total_delivered');
assert.strictEqual(completa.lidos, 60, 'lidos vêm de total_read');
assert.strictEqual(completa.falhas, 6, 'falhas vêm de total_failed');
assert.strictEqual(completa.pendentes, 6, 'pendentes somam pending + queued + sending');
assert.strictEqual(completa.parados, 1, 'parados vêm de total_stopped');

const vazia = estatisticasBroadcastWati({ id: 'b2', name: 'Sem numeros' });
assert.deepStrictEqual(
    vazia,
    { total: 0, enviados: 0, entregues: 0, lidos: 0, falhas: 0, pendentes: 0, parados: 0 },
    'campanha sem statistics (ou com texto solto) não vira NaN'
);
assert.deepStrictEqual(
    estatisticasBroadcastWati({ statistics: { total_sent: '12', total_delivered: null, total_read: 'abc' } }),
    { total: 0, enviados: 12, entregues: 0, lidos: 0, falhas: 0, pendentes: 0, parados: 0 },
    'números em texto são convertidos; lixo vira 0'
);

/* ---------- 2. Nome do broadcast: mesma higienização do envio ---------- */

assert.strictEqual(
    chaveNomeBroadcast('Promoção JV 03/12'),
    rotuloBroadcastWati('Promoção JV 03/12').toLowerCase(),
    'a chave usada no painel é o mesmo rótulo que vai no broadcast da Wati'
);
assert.strictEqual(chaveNomeBroadcast('Promoção JV 03/12'), 'promo_o_jv_03_12', 'acento e espaço viram "_"');
assert.strictEqual(chaveNomeBroadcast('  Reativação  '), 'reativa_o', 'espaço nas pontas não atrapalha');

/* ---------- 3. Casamento campanha do painel x campanha da Wati ---------- */

const campanhas = [
    { id: 1, nome: 'Promoção JV 03/12' },
    { id: 2, nome: 'Reativação' },
    { id: 3, nome: 'Nunca foi para a Wati' }
];

const broadcasts = [
    { id: 'b1', name: 'Promo_o_JV_03_12', status: 'completed', statistics: { total_recipients: 10, total_sent: 10, total_delivered: 9, total_read: 7, total_failed: 1 } },
    /* mesmo nome de novo (envio repetido): soma, sem contar duas vezes */
    { id: 'b2', name: 'Promo_o_JV_03_12', status: 'completed', statistics: { total_recipients: 5, total_sent: 5, total_delivered: 5, total_read: 4, total_failed: 0 } },
    { id: 'b3', name: 'Reativa_o', status: 'processing', statistics: { total_recipients: 8, total_sent: 3, total_delivered: 2, total_read: 1, total_failed: 0, total_queued: 5 } }
];

const cruzado = vincularEstatisticasWati(campanhas, broadcasts);

assert.deepStrictEqual(Object.keys(cruzado).sort(), ['1', '2'], 'só as campanhas que existem na Wati entram');
assert.strictEqual(cruzado[1].enviados, 15, 'duas campanhas com o mesmo nome somam os enviados');
assert.strictEqual(cruzado[1].entregues, 14, 'entregues somados');
assert.strictEqual(cruzado[1].lidos, 11, 'lidos somados');
assert.strictEqual(cruzado[1].falhas, 1, 'falhas somadas');
assert.strictEqual(cruzado[1].total, 15, 'destinatários somados');
assert.strictEqual(cruzado[1].broadcasts, 2, 'quantas campanhas da Wati entraram na conta');
assert.deepStrictEqual(cruzado[1].nomes, ['Promo_o_JV_03_12'], 'nomes como a Wati mostra');
assert.strictEqual(cruzado[2].enviados, 3, 'campanha em andamento também aparece');
assert.strictEqual(cruzado[2].pendentes, 5, 'pendentes da fila da Wati');
assert.strictEqual(cruzado[3], undefined, 'campanha sem broadcast não inventa números');

/* nome igual escrito de outra forma (nome cru) também casa */
const cru = vincularEstatisticasWati(
    [{ id: 9, nome: 'Promoção JV 03/12' }],
    [{ id: 'bX', name: 'Promoção JV 03/12', statistics: { total_sent: 7 } }]
);
assert.strictEqual(cru[9].enviados, 7, 'nome cru, como digitado no painel, também casa');

/* o índice guarda o nome higienizado (é o que a Wati devolve) */
const indice = indexarBroadcastsWati([{ id: 'b1', name: 'Promo_o_JV_03_12' }]);
assert.ok(indice.get('promo_o_jv_03_12') && indice.get('promo_o_jv_03_12').get('b1'), 'índice guarda o nome higienizado');

assert.deepStrictEqual(vincularEstatisticasWati(campanhas, []), {}, 'sem campanhas na Wati, nada é cruzado');
assert.deepStrictEqual(vincularEstatisticasWati([], broadcasts), {}, 'sem campanhas no painel, nada é cruzado');

/* ---------- 4. Rota registrada antes da lista (senão "wati" vira :id) ---------- */

const servidor = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const posicaoWati = servidor.indexOf("app.get('/api/campanhas/wati'");
const posicaoLista = servidor.indexOf("app.get('/api/campanhas', exigirAdmin");

assert.ok(posicaoWati > 0, 'rota /api/campanhas/wati existe no index.js');
assert.ok(posicaoWati < posicaoLista, 'rota da Wati é registrada antes da rota da lista');
assert.ok(/\/api\/ext\/v3\/broadcasts\?page_number=/.test(servidor), 'lista as campanhas da Wati (GET /api/ext/v3/broadcasts)');
assert.ok(/api\/ext\/v3\/broadcasts\/\$\{encodeURIComponent\(chave\)\}/.test(servidor), 'busca o detalhe de cada campanha (onde vêm entregues/lidos)');
assert.ok(/vincularEstatisticasWati\(campanhas, wati\.itens\)/.test(servidor), 'a rota devolve os números cruzados por id de campanha');
assert.ok(/watiConfigurada\(\)/.test(servidor), 'a rota avisa quando a Wati não está configurada');

console.log('OK - estatísticas da Wati cruzadas com as campanhas do painel (enviados, entregues, lidos e falhas).');
