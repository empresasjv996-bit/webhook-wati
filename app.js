/* =========================================================
   QGC TEAM by JV - Painel Administrativo
   Funções ativas: Conversas, Clientes, Listas, Ficha,
   tempo real (SSE), som, notificações e pesquisa.
   ========================================================= */

let clienteAtivo = null;
let clientesCache = [];
let filtroStatus = 'aguardando';
let filtroVendedorConversas = '';
let buscaAtual = '';
let fichaTelefone = null;
let sse = null;
let audioCtx = null;
let somAtivo = true;
let notificacoesAtivas = false;
let mudoAtivo = false;
let timerBusca = null;

/* Atalho para document.getElementById */
function $(id) { return document.getElementById(id); }

/* Escapa texto para não quebrar o HTML */
function escaparHtml(valor) {
    if (valor === null || valor === undefined) return '';
    return String(valor)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function apenasNumeros(valor) { return String(valor || '').replace(/\D/g, ''); }

function formatarTelefone(telefone) {
    const num = apenasNumeros(telefone);
    if (num.length === 13) return `+${num.slice(0, 2)} (${num.slice(2, 4)}) ${num.slice(4, 9)}-${num.slice(9)}`;
    if (num.length === 12) return `+${num.slice(0, 2)} (${num.slice(2, 4)}) ${num.slice(4, 8)}-${num.slice(8)}`;
    if (num.length === 11) return `(${num.slice(0, 2)}) ${num.slice(2, 7)}-${num.slice(7)}`;
    return num || telefone || '-';
}

function formatarData(valor) {
    if (!valor) return '';
    const data = new Date(valor);
    if (isNaN(data.getTime())) return '';
    return data.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/* O servidor pode devolver o motivo da recusa como texto ou como objeto
   (erros da Wati/Meta vêm aninhados). Sem isso a tela mostrava
   "[object Object]" e escondia a causa real da falha. */
function mensagemDoErro(dados, padrao) {
    const valores = dados ? [dados.message, dados.erro, dados.error, dados.aviso] : [];
    let mensagem = '';

    for (let i = 0; i < valores.length && !mensagem; i++) {
        const valor = valores[i];

        if (typeof valor === 'string' && valor.trim()) mensagem = valor.trim();
        else if (typeof valor === 'number') mensagem = String(valor);
        else if (valor && typeof valor === 'object') {
            try {
                const texto = JSON.stringify(valor);
                if (texto && texto !== '{}') mensagem = texto;
            } catch (erro) { /* cai no padrão */ }
        }
    }

    if (!mensagem) mensagem = padrao;

    /* A recusa de CSRF volta com `detalhe` (Origin, Host e hosts aceitos).
       Mostrar junto economiza a caça ao log do Render quando a aba está aberta
       em outro endereço (proxy, domínio próprio, preview antigo). */
    const detalhe = dados && typeof dados.detalhe === 'string' ? dados.detalhe.trim() : '';
    if (detalhe && mensagem.indexOf(detalhe) === -1) mensagem += ' (' + detalhe + ')';

    return mensagem;
}

/* Quem enviou: painel, campanha ou Wati (mensagens antigas não têm autor). */
function rotuloAutor(mensagem) {
    if (!mensagem || mensagem.direcao !== 'enviada') return '';

    const origem = String(mensagem.origem || '').toLowerCase();
    const autor = String(mensagem.autor_nome || '').trim();

    if (origem === 'campanha') return autor ? 'Campanha · ' + autor : 'Campanha';
    if (autor) return autor;
    if (origem === 'wati') return 'Wati';
    return 'Painel';
}

function iniciais(nome) {
    const limpo = String(nome || '?').trim();
    const partes = limpo.split(/\s+/).filter(Boolean);
    if (partes.length >= 2) return (partes[0][0] + partes[1][0]).toUpperCase();
    return limpo.substring(0, 2).toUpperCase();
}

/* Mensagem rápida no canto da tela */
function toast(mensagem, tipo) {
    let container = $('toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toast-container';
        container.className = 'toast-container';
        document.body.appendChild(container);
    }

    const item = document.createElement('div');
    item.className = 'toast' + (tipo ? ' ' + tipo : '');
    item.textContent = mensagem;
    container.appendChild(item);

    setTimeout(() => {
        item.classList.add('saindo');
        setTimeout(() => item.remove(), 300);
    }, 3200);
}

/* ---------------------------------------------------------
   NAVEGAÇÃO ENTRE AS TELAS
   --------------------------------------------------------- */
function irPara(view) {
    /* A antiga tela "Lista Suja" virou o fluxo único da tela Listas. */
    if (view === 'listasuja') view = 'listas';

    const titulos = {
        campanhas: 'Campanhas',
        wati: 'Atividade Wati',
        canais: 'Canais',
        logs: 'Logs',
        auditoria: 'Auditoria',
        cnpj: 'Consultar CNPJ',
        spyhub: 'Verificação SpyHub',
        usuarios: 'Usuários'
    };

    // Ao trocar de tela, para a atualização automática da Atividade Wati
    pararAtividadeWati();

    document.querySelectorAll('.view').forEach((secao) => secao.classList.add('oculto'));

    const painel = $('view-' + view);
    if (painel) {
        painel.classList.remove('oculto');
    } else {
        const generico = $('view-modulo');
        if (generico) {
            generico.classList.remove('oculto');
            const tituloModulo = $('modulo-titulo');
            if (tituloModulo) tituloModulo.textContent = titulos[view] || 'Módulo';
        }
    }

    document.querySelectorAll('.top-nav button').forEach((botao) => {
        botao.classList.toggle('active', botao.dataset.view === view);
    });

    // destaca o grupo do menu que contém a tela atual e fecha os submenus
    document.querySelectorAll('.nav-grupo').forEach((grupo) => {
        grupo.classList.toggle('nav-grupo-ativo', !!grupo.querySelector('button.active'));
    });
    fecharGruposNav();

    if (view === 'inicio') carregarDashboard();
    if (view === 'conversas') { carregarVendedoresConversas(); carregarConversas(true); }
    if (view === 'listas') carregarListas();
    if (view === 'spyhub') verificarSpyhubStatus(true);
    if (view === 'canais') { carregarCanais(); carregarWebhook(); }
    if (view === 'campanhas') { carregarVendedoresCampanha(); carregarListasCampanha(); carregarCampanhas(); alterarCanalCampanha(); }
    if (view === 'wati') iniciarAtividadeWati();
    if (view === 'logs') carregarLogs();
    if (view === 'auditoria') carregarAuditoria();
    if (view === 'usuarios') { carregarUsuarios(); iniciarAtualizacaoUsuarios(); }

    const conteudo = document.querySelector('.content');
    if (conteudo) conteudo.scrollTop = 0;
}

function irParaConversas() { irPara('conversas'); }
function mostrarListas() { irPara('listas'); }
function mostrarInicio() { irPara('inicio'); }

/* Leva o usuário até o painel de importação da tela Listas — usado quando
   outra tela preenche os contatos e manda para cá. */
function abrirImportacaoLista() {
    const painel = $('painel-importar');
    if (!painel) return;

    if (typeof painel.scrollIntoView === 'function') {
        painel.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
}

/* --- menu agrupado (Início e Listas diretos · Contatos · Envio · Sistema) --- */
function alternarGrupoNav(nome) {
    const alvo = document.querySelector('.nav-grupo[data-grupo="' + nome + '"]');
    const estavaAberto = !!(alvo && alvo.classList.contains('aberto'));

    fecharGruposNav();

    if (alvo && !estavaAberto) {
        alvo.classList.add('aberto');
        const gatilho = alvo.querySelector('.nav-grupo-btn');
        if (gatilho) gatilho.setAttribute('aria-expanded', 'true');
    }
}

function fecharGruposNav() {
    document.querySelectorAll('.nav-grupo.aberto').forEach((grupo) => {
        grupo.classList.remove('aberto');
        const gatilho = grupo.querySelector('.nav-grupo-btn');
        if (gatilho) gatilho.setAttribute('aria-expanded', 'false');
    });
}

function ligarMenuAgrupado() {
    document.addEventListener('click', (evento) => {
        if (!evento.target.closest('.nav-grupo')) fecharGruposNav();
    });

    document.addEventListener('keydown', (evento) => {
        if (evento.key === 'Escape') fecharGruposNav();
    });
}

/* ---------------------------------------------------------
   USUÁRIO LOGADO / SAIR
   --------------------------------------------------------- */
async function carregarUsuario() {
    try {
        const resposta = await fetch('/api/me');
        if (!resposta.ok) return;
        const dados = await resposta.json();
        const avatar = $('avatar-usuario');
        if (avatar && dados.nome) {
            avatar.textContent = dados.nome.charAt(0).toUpperCase();
            avatar.title = dados.nome + ' (' + dados.role + ')';
        }
    } catch (erro) { console.error('Erro ao carregar usuário:', erro); }
}

async function sair() {
    try { await fetch('/api/logout', { method: 'POST' }); } catch (erro) { /* ignora */ }
    window.location.href = '/login';
}

/* ---------------------------------------------------------
   BACKUP E LIMPEZA DO HISTÓRICO DE CONVERSAS (admin)
   --------------------------------------------------------- */
async function baixarBackupConversas() {
    try {
        const resposta = await fetch('/api/conversas/exportar');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const texto = await resposta.text();
        let total = 0;
        try {
            const dados = JSON.parse(texto);
            total = Array.isArray(dados.mensagens) ? dados.mensagens.length : 0;
        } catch (erro) { total = 0; }

        const carimbo = new Date().toISOString().replace(/[:.]/g, '-');
        const blob = new Blob([texto], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'conversas-' + carimbo + '.json';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);

        toast('Backup baixado: ' + total + ' mensagem(ns).');
    } catch (erro) {
        console.error('Erro ao baixar o backup:', erro);
        toast('Não foi possível gerar o backup das conversas.', 'erro');
    }
}

async function limparConversasDoPainel() {
    let resumo = null;
    try {
        const resposta = await fetch('/api/conversas/status');
        if (resposta.ok) resumo = await resposta.json();
    } catch (erro) { resumo = null; }

    const total = resumo && Number(resumo.mensagens) ? Number(resumo.mensagens) : 0;

    if (resumo && total === 0 && Number(resumo.eventosMensagem || 0) === 0) {
        toast('Não há conversas para limpar.');
        return;
    }

    const aviso = 'Isso vai apagar o histórico de TODAS as conversas'
        + (total ? ' (' + total + ' mensagem(ns))' : '')
        + '.\n\nOs textos de mensagens da Atividade Wati também serão apagados.'
        + '\nClientes, fichas, campanhas e auditoria serão mantidos.\n\nDeseja continuar?';

    if (!confirm(aviso)) return;

    const digitado = prompt('Digite LIMPAR (em maiúsculas) para confirmar a exclusão do histórico:');
    if (String(digitado || '').trim().toUpperCase() !== 'LIMPAR') {
        toast('Limpeza cancelada.');
        return;
    }

    try {
        const resposta = await fetch('/api/conversas/limpar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirmar: 'LIMPAR', incluirEventosWati: true })
        });

        const dados = await resposta.json().catch(() => ({}));
        if (!resposta.ok || !dados.success) {
            toast(dados.message || 'Não foi possível limpar as conversas.', 'erro');
            return;
        }

        toast('Histórico limpo: ' + (dados.mensagensRemovidas || 0) + ' mensagem(ns) removida(s).');
        clienteAtivo = null;
        fichaTelefone = null;
        fecharFicha();
        limparChat();
        carregarConversas();
        carregarDashboard();
    } catch (erro) {
        console.error('Erro ao limpar conversas:', erro);
        toast('Erro de conexão ao limpar as conversas.', 'erro');
    }
}

/* Reset completo dos dados de teste: clientes (com fichas), conversas e listas. */
async function limparDadosDoPainel() {
    let resumo = null;
    try {
        const resposta = await fetch('/api/dados/status');
        if (resposta.ok) resumo = await resposta.json();
    } catch (erro) { resumo = null; }

    const clientes = resumo ? Number(resumo.clientes || 0) : 0;
    const mensagens = resumo ? Number(resumo.mensagens || 0) : 0;
    const listas = resumo ? Number(resumo.listas || 0) : 0;

    if (resumo && clientes === 0 && mensagens === 0 && listas === 0) {
        toast('Não há clientes, conversas ou listas para limpar.');
        return;
    }

    const aviso = 'Isso vai apagar DEFINITIVAMENTE:\n'
        + '• ' + clientes + ' cliente(s), com as fichas de atendimento\n'
        + '• ' + mensagens + ' mensagem(ns) e as prévias das conversas\n'
        + '• ' + listas + ' lista(s) importada(s)\n'
        + '• os textos de mensagens da Atividade Wati\n\n'
        + 'Campanhas, usuários, canais e auditoria serão mantidos.\n\n'
        + 'Deseja continuar?';

    if (!confirm(aviso)) return;

    const digitado = prompt('Digite LIMPAR TUDO (em maiúsculas) para confirmar:');
    if (String(digitado || '').trim().toUpperCase() !== 'LIMPAR TUDO') {
        toast('Limpeza cancelada.');
        return;
    }

    try {
        const resposta = await fetch('/api/dados/limpar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirmar: 'LIMPAR TUDO', incluirEventosWati: true })
        });

        const dados = await resposta.json().catch(() => ({}));
        if (!resposta.ok || !dados.success) {
            toast(dados.message || 'Não foi possível limpar os dados.', 'erro');
            return;
        }

        toast('Dados limpos: ' + (dados.clientesRemovidos || 0) + ' cliente(s), '
            + (dados.mensagensRemovidas || 0) + ' mensagem(ns) e '
            + (dados.listasRemovidas || 0) + ' lista(s).');

        clienteAtivo = null;
        fichaTelefone = null;
        clientesCache = [];
        fecharFicha();
        limparChat();
        carregarVendedoresConversas();
        carregarConversas();
        carregarDashboard();
        if (typeof carregarListas === 'function') carregarListas();
        if (typeof carregarCampanhas === 'function') carregarCampanhas();
    } catch (erro) {
        console.error('Erro ao limpar os dados:', erro);
        toast('Erro de conexão ao limpar os dados.', 'erro');
    }
}

/* ---------------------------------------------------------
   DASHBOARD (cards + desempenho da equipe)
   --------------------------------------------------------- */
async function carregarDashboard() {
    try {
        const resposta = await fetch('/api/dashboard');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);
        const dados = await resposta.json();

        const conversas = $('total-conversas');
        if (conversas) conversas.textContent = (dados.conversasAtivas || 0) + ' conversa(s) ativa(s)';

        const totalClientes = $('total-clientes');
        if (totalClientes) totalClientes.textContent = (dados.clientes || 0) + ' cliente(s)';

        const totalListas = $('total-listas');
        if (totalListas) totalListas.textContent = (dados.listas || 0) + ' lista(s) · importar .txt';

        const totalMensagens = $('total-mensagens');
        if (totalMensagens) totalMensagens.textContent = 'Mensagens hoje: ' + (dados.mensagensHoje || 0);

        const totalCampanhas = $('total-campanhas');
        if (totalCampanhas) totalCampanhas.textContent = (dados.campanhasAtivas || 0) + ' em andamento';

        const totalEventosWati = $('total-eventos-wati');
        if (totalEventosWati) totalEventosWati.textContent = (dados.eventosWatiHoje || 0) + ' evento(s) hoje';
    } catch (erro) {
        console.error('Erro ao carregar o painel:', erro);
    }
}

/* ---------------------------------------------------------
   CONVERSAS
   --------------------------------------------------------- */
/* As duas filas da tela Conversas (substituíram Aguardando/Todos/Finalizados):
   - aguardando    = o cliente ainda não respondeu (lead de campanha, por ex.)
   - ativa         = o cliente já respondeu (conversa em andamento)
   O lead finalizado sai das duas filas — ele continua na tela Clientes. */
function filtrarConversas(status, botao) {
    filtroStatus = status === 'ativa' ? 'ativa' : 'aguardando';

    document.querySelectorAll('.filtros button').forEach((el) => {
        el.classList.toggle('active', botao ? el === botao : el.dataset.fila === filtroStatus);
    });

    carregarConversas(true);
}

/* o cliente já respondeu? (campo calculado no servidor em /api/clientes) */
function clienteJaRespondeu(cliente) {
    return !!(cliente && cliente.respondido);
}

function conversasDaFila() {
    const querRespondidos = filtroStatus === 'ativa';
    return clientesCache.filter((cliente) => clienteJaRespondeu(cliente) === querRespondidos);
}

function atualizarContadoresConversas() {
    const aguardando = $('contador-aguardando-admin');
    const ativa = $('contador-ativa-admin');
    if (!aguardando && !ativa) return;

    let totalAguardando = 0;
    let totalAtiva = 0;

    clientesCache.forEach((cliente) => {
        if (clienteJaRespondeu(cliente)) totalAtiva += 1;
        else totalAguardando += 1;
    });

    if (aguardando) aguardando.textContent = String(totalAguardando);
    if (ativa) ativa.textContent = String(totalAtiva);
}

function renderizarConversas() {
    const lista = $('contact-list');
    if (!lista) return;

    lista.innerHTML = '';
    atualizarContadoresConversas();

    const contatos = conversasDaFila();
    const naFila = new Set(contatos.map((c) => c.telefone));

    // A conversa aberta continua na lista mesmo quando muda de fila
    // (o cliente respondeu enquanto o atendente estava com ela aberta).
    if (clienteAtivo && !naFila.has(clienteAtivo.telefone)) {
        const aberto = clientesCache.find((c) => c.telefone === clienteAtivo.telefone);
        if (aberto) contatos.unshift(aberto);
    }

    // Cabeçalho da lista: nome da fila + quantos contatos estão nela.
    const tituloFila = $('lista-titulo-fila');
    if (tituloFila) tituloFila.textContent = filtroStatus === 'ativa' ? 'Conversa ativa' : 'Aguardando resposta';

    const totalFila = $('lista-total-fila');
    if (totalFila) totalFila.textContent = String(contatos.length);

    if (!contatos.length) {
        const aviso = filtroVendedorConversas
            ? 'Nenhuma conversa desse colaborador nesta fila.'
            : (filtroStatus === 'ativa' ? 'Nenhum cliente respondeu ainda.' : 'Ninguém aguardando resposta.');
        lista.innerHTML = '<p class="vazio">' + escaparHtml(aviso) + '</p>';
        return;
    }

    contatos.forEach((cliente) => {
        const item = document.createElement('div');
        const estaAtivo = clienteAtivo && clienteAtivo.telefone === cliente.telefone;
        item.className = 'contact-item' + (estaAtivo ? ' active' : '');
        item.dataset.telefone = cliente.telefone;

        const respondeu = clienteJaRespondeu(cliente);
        // Fixado = está aberto no chat, mas é da outra fila
        const fixado = !naFila.has(cliente.telefone);
        const etiqueta = fixado ? 'aberto' : (respondeu ? 'respondeu' : 'aguardando');
        const classeEtiqueta = fixado ? ' aberto' : (respondeu ? ' ativa' : '');

        item.onclick = () => abrirConversa(cliente.telefone);
        item.innerHTML = `
            <div class="avatar${estaAtivo ? ' avatar-ativo' : ''}">${escaparHtml(iniciais(cliente.nome))}</div>
            <div class="contact-info">
                <div class="contact-linha">
                    <h4>${escaparHtml(cliente.nome || 'Sem nome')}</h4>
                    <span class="tag-fila${classeEtiqueta}">${etiqueta}</span>
                </div>
                <p>${escaparHtml(cliente.mensagem || 'Sem mensagem')}</p>
                <small class="contact-owner">👤 ${escaparHtml(cliente.vendedor_nome || cliente.vendedor_email || 'Sem vendedor')}</small>
            </div>
        `;
        lista.appendChild(item);
    });
}

/* Colaboradores que já têm conversas na base (dono do lead).
   Alimenta o filtro "Analisar conversas de" — rota restrita ao admin.
   Recarrega a cada abertura da tela para os totais não ficarem velhos. */
async function carregarVendedoresConversas() {
    const select = $('filtro-conversas-vendedor');
    if (!select) return [];

    try {
        const resposta = await fetch('/api/clientes/vendedores');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const dados = await resposta.json();
        const colaboradores = Array.isArray(dados) ? dados : [];

        select.innerHTML = '<option value="">Todos os colaboradores</option>' + colaboradores.map((item) => {
            const nome = item.nome || item.email || 'Sem nome';
            const total = Number(item.total || 0);
            const rotulo = nome + (total ? ' (' + total + ')' : '');
            return `<option value="${escaparHtml(item.email)}">${escaparHtml(rotulo)}</option>`;
        }).join('');

        // mantém o colaborador escolhido, se ele continuar na lista
        const alvo = String(filtroVendedorConversas || '').trim().toLowerCase();
        const achado = colaboradores.find((item) => String(item.email || '').trim().toLowerCase() === alvo);
        select.value = achado ? achado.email : '';
        filtroVendedorConversas = achado ? achado.email : '';

        return colaboradores;
    } catch (erro) {
        console.error('Erro ao carregar colaboradores das conversas:', erro);
        select.innerHTML = '<option value="">Todos os colaboradores</option>';
        select.value = '';
        return [];
    }
}

/* Troca o colaborador analisado na tela Conversas. */
function filtrarConversasPorVendedor(email) {
    filtroVendedorConversas = String(email || '').trim();
    carregarConversas(true);
}

/* Botão Atualizar da tela Conversas: refaz a lista de colaboradores e os contatos. */
function atualizarConversas() {
    carregarVendedoresConversas();
    carregarConversas(true);
}

async function carregarConversas(manterSelecao) {
    const lista = $('contact-list');
    if (!lista) return;

    try {
        // As duas filas mostram só atendimento aberto: o lead finalizado sai
        // do painel (continua disponível na tela Clientes).
        const parametros = new URLSearchParams({
            status: 'ativos',
            busca: buscaAtual,
            limite: 200
        });

        // Filtro por colaborador (admin). Vazio = todos.
        if (filtroVendedorConversas) parametros.set('vendedor', filtroVendedorConversas);

        const resposta = await fetch('/api/clientes?' + parametros.toString());
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        clientesCache = await resposta.json();
        renderizarConversas();

        if (manterSelecao && clienteAtivo) {
            const aindaExiste = clientesCache.some((c) => c.telefone === clienteAtivo.telefone);
            if (aindaExiste) return;
        }

        const fila = conversasDaFila();
        if (fila.length) abrirConversa(fila[0].telefone);
        else limparChat();
    } catch (erro) {
        console.error('Erro ao carregar contatos:', erro);
        lista.innerHTML = '<p class="vazio">Erro ao buscar contatos no servidor.</p>';
    }
}

function limparChat() {
    clienteAtivo = null;
    const nome = $('chat-name');
    if (nome) nome.textContent = 'Nenhuma conversa';
    const status = $('chat-status');
    if (status) status.textContent = 'Selecione um contato';
    const avatar = $('chat-avatar');
    if (avatar) avatar.textContent = '?';
    const area = $('messages');
    if (area) {
        area.innerHTML = '<div class="vazio chat-vazio">'
            + '<span class="chat-vazio-icone" aria-hidden="true">💬</span>'
            + '<strong>Nenhuma conversa aberta</strong>'
            + '<small>Escolha um contato na lista ao lado para ver o histórico e responder.</small>'
            + '</div>';
    }
}

/* Rótulo do dia que abre cada bloco de mensagens: Hoje, Ontem ou a data. */
function rotuloDoDia(valor) {
    const data = new Date(valor);
    if (!valor || isNaN(data.getTime())) return '';

    const soODia = (referencia) => new Date(referencia.getFullYear(), referencia.getMonth(), referencia.getDate()).getTime();
    const diferenca = Math.round((soODia(new Date()) - soODia(data)) / 86400000);

    if (diferenca === 0) return 'Hoje';
    if (diferenca === 1) return 'Ontem';

    return data.toLocaleDateString('pt-BR');
}

/* Separador de dia no chat (só entra quando o dia muda). */
function separadorDoDia(rotulo) {
    const bloco = document.createElement('div');
    bloco.className = 'dia-separador';
    bloco.innerHTML = '<span>' + escaparHtml(rotulo) + '</span>';
    return bloco;
}

async function abrirConversa(telefone) {
    const encontrado = clientesCache.find((c) => c.telefone === telefone);
    const cliente = encontrado || { telefone, nome: 'Contato' };

    clienteAtivo = { telefone: cliente.telefone, nome: cliente.nome };

    document.querySelectorAll('.contact-item').forEach((el) => {
        el.classList.toggle('active', el.dataset.telefone === telefone);
    });

    const nome = $('chat-name');
    if (nome) nome.textContent = cliente.nome || 'Contato';
    const status = $('chat-status');
    if (status) status.textContent = formatarTelefone(telefone);
    const avatar = $('chat-avatar');
    if (avatar) avatar.textContent = iniciais(cliente.nome);

    await carregarMensagens(telefone);

    // Refaz a lista: a conversa aberta pode ter mudado de fila (o cliente
    // respondeu) e continua fixada no topo com a etiqueta "aberto".
    renderizarConversas();
}

async function carregarMensagens(telefone) {
    const area = $('messages');
    if (!area) return;

    try {
        const resposta = await fetch('/api/clientes/' + encodeURIComponent(telefone) + '/mensagens');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const mensagens = await resposta.json();
        area.innerHTML = '';

        if (!mensagens.length) {
            area.innerHTML = '<div class="vazio chat-vazio">'
                + '<span class="chat-vazio-icone" aria-hidden="true">🗒️</span>'
                + '<strong>Sem histórico ainda</strong>'
                + '<small>Quando a primeira mensagem chegar, ela aparece aqui.</small>'
                + '</div>';
            return;
        }

        let diaAnterior = '';

        mensagens.forEach((msg) => {
            const dia = rotuloDoDia(msg.criado_em);
            if (dia && dia !== diaAnterior) {
                area.appendChild(separadorDoDia(dia));
                diaAnterior = dia;
            }

            const bolha = document.createElement('div');
            bolha.className = 'message ' + (msg.direcao === 'enviada' ? 'sent' : 'received');
            const legenda = [rotuloAutor(msg), formatarData(msg.criado_em)].filter(Boolean).join(' · ');
            const imagem = msg.midia_id
                ? '<img class="mensagem-imagem" src="/api/midias/' + encodeURIComponent(msg.midia_id) + '" alt="Imagem enviada" loading="lazy">'
                : '';
            bolha.innerHTML = imagem + '<p>' + escaparHtml(msg.texto) + '</p><span>' + escaparHtml(legenda) + '</span>';
            area.appendChild(bolha);
        });

        area.scrollTop = area.scrollHeight;
    } catch (erro) {
        console.error('Erro ao carregar mensagens:', erro);
        area.innerHTML = '<p class="vazio">Erro ao carregar o histórico.</p>';
    }
}

function adicionarMensagemNaTela(direcao, texto, autor) {
    const area = $('messages');
    if (!area) return;

    const vazio = area.querySelector('.vazio');
    if (vazio) vazio.remove();

    // Primeira mensagem do dia abre um separador novo no chat.
    const rotulo = rotuloDoDia(new Date().toISOString());
    const separadores = area.querySelectorAll('.dia-separador');
    const ultimoRotulo = separadores.length ? separadores[separadores.length - 1].textContent.trim() : '';
    if (rotulo && rotulo !== ultimoRotulo) area.appendChild(separadorDoDia(rotulo));

    const bolha = document.createElement('div');
    bolha.className = 'message ' + (direcao === 'enviada' ? 'sent' : 'received');
    const legenda = [autor || '', formatarData(new Date().toISOString())].filter(Boolean).join(' · ');
    bolha.innerHTML = '<p>' + escaparHtml(texto) + '</p><span>' + escaparHtml(legenda) + '</span>';
    area.appendChild(bolha);
    area.scrollTop = area.scrollHeight;
}

/* Aviso curto de ticket vencido: o motivo técnico da Wati vai para o console,
   porque o texto completo é longo demais para um alert na tela. */
function avisarTicketVencido(detalhe) {
    if (detalhe) console.warn('Ticket vencido:', detalhe);

    const barra = document.querySelector('.template-bar');
    if (barra) {
        barra.classList.add('alerta');
        setTimeout(() => barra.classList.remove('alerta'), 6000);
    }

    alert('Ticket vencido: o WhatsApp só aceita texto livre se o cliente respondeu nas últimas 24h.\n\n'
        + 'Envie um template aprovado na barra "Ticket vencido?", acima do campo de mensagem. '
        + 'Se ele já recebeu o template, aguarde a resposta — é ela que libera o texto livre.');
}

async function enviarMensagem() {
    const input = $('message');
    if (!clienteAtivo) { toast('Selecione um contato primeiro.', 'erro'); return; }
    if (!input) return;

    const texto = input.value.trim();
    if (!texto) return;

    const botao = document.querySelector('.input-area .btn-enviar');
    if (botao) botao.disabled = true;

    try {
        const resposta = await fetch('/api/enviar-mensagem', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ telefone: clienteAtivo.telefone, mensagem: texto })
        });

        const dados = await resposta.json().catch(() => ({}));

        if (resposta.ok && dados.success) {
            input.value = '';
            adicionarMensagemNaTela('enviada', texto, 'Você');
        } else {
            const motivo = mensagemDoErro(dados, 'A Wati recusou o envio.');
            /* Janela de 24h fechada: aviso curto + destaque na barra do template. */
            if (dados.janelaFechada) {
                avisarTicketVencido(motivo);
                const select = $('select-template');
                if (select) select.focus();
            } else {
                toast(motivo, 'erro');
            }
        }
    } catch (erro) {
        console.error('Erro ao enviar mensagem:', erro);
        toast('Erro de conexão ao enviar a mensagem.', 'erro');
    } finally {
        if (botao) botao.disabled = false;
        input.focus();
    }
}

const sendMessage = enviarMensagem;

/* ---------------------------------------------------------
   ENVIAR IMAGEM (chat do admin)
   Mesma rota do painel do colaborador: o arquivo vai cru, com
   o telefone na query, e o texto digitado vira a legenda.
   --------------------------------------------------------- */
const LIMITE_IMAGEM_MB = 5;

async function enviarImagemSelecionada(campo) {
    const arquivo = campo && campo.files && campo.files[0];
    if (!arquivo) return;

    const limparCampo = () => { if (campo) campo.value = ''; };

    if (!clienteAtivo) {
        limparCampo();
        toast('Selecione um contato primeiro.', 'erro');
        return;
    }

    if (!/^image\/(jpeg|png|webp)$/i.test(arquivo.type || '')) {
        limparCampo();
        toast('Formato não aceito. Envie uma foto JPG, PNG ou WEBP.', 'erro');
        return;
    }

    if (arquivo.size > LIMITE_IMAGEM_MB * 1024 * 1024) {
        limparCampo();
        toast('A imagem passa de ' + LIMITE_IMAGEM_MB + ' MB. Reduza a foto antes de enviar.', 'erro');
        return;
    }

    const telefone = clienteAtivo.telefone;
    const input = $('message');
    const legenda = input ? input.value.trim() : '';
    const botao = document.querySelector('.input-area .btn-enviar');
    if (botao) botao.disabled = true;

    try {
        const parametros = new URLSearchParams({ telefone });
        if (legenda) parametros.set('legenda', legenda);
        if (arquivo.name) parametros.set('nome', arquivo.name);

        const resposta = await fetch('/api/enviar-imagem?' + parametros.toString(), {
            method: 'POST',
            headers: { 'Content-Type': arquivo.type },
            body: arquivo
        });

        const dados = await resposta.json().catch(() => ({}));

        if (resposta.ok && dados.success !== false) {
            if (input) input.value = '';
            await carregarMensagens(telefone);
            carregarConversas(true);
        } else {
            const motivo = mensagemDoErro(dados, 'A Wati recusou o envio da imagem.');
            if (dados.janelaFechada) {
                avisarTicketVencido(motivo);
                const select = $('select-template');
                if (select) select.focus();
            } else {
                toast(motivo, 'erro');
            }
        }
    } catch (erro) {
        console.error('Erro ao enviar imagem:', erro);
        toast('Erro de conexão ao enviar a imagem.', 'erro');
    } finally {
        limparCampo();
        if (botao) botao.disabled = false;
        if (input) input.focus();
    }
}

/* =========================================================
   REABRIR O TICKET COM TEMPLATE APROVADO
   Depois de 24h sem mensagem do cliente a Wati recusa texto
   livre ("Ticket has been expired"): um template reabre.
   ========================================================= */
let templatesReabertura = null;

async function carregarTemplatesReabertura() {
    if (templatesReabertura) return templatesReabertura;

    try {
        const resposta = await fetch('/api/templates-reabertura');
        if (resposta.status === 401) { window.location.href = '/login'; return []; }

        const dados = await resposta.json().catch(() => ({}));
        templatesReabertura = Array.isArray(dados.templates) ? dados.templates : [];
    } catch (erro) {
        console.error('Erro ao carregar os templates:', erro);
        templatesReabertura = [];
    }

    preencherSelectTemplates();
    return templatesReabertura;
}

function resumoTemplate(template) {
    const texto = String((template && template.corpo) || '').replace(/\s+/g, ' ').trim();
    return texto.length > 55 ? texto.substring(0, 52) + '...' : texto;
}

function preencherSelectTemplates() {
    const select = $('select-template');
    if (!select) return;

    const lista = templatesReabertura || [];
    const atual = select.value;

    select.innerHTML = '<option value="">'
        + (lista.length ? 'Reabrir ticket com template...' : 'Nenhum template aprovado na Wati')
        + '</option>'
        + lista.map((template, indice) => (
            '<option value="' + indice + '">' + escaparHtml(template.nome)
            + (template.idioma ? ' (' + escaparHtml(template.idioma) + ')' : '')
            + (resumoTemplate(template) ? ' — ' + escaparHtml(resumoTemplate(template)) : '')
            + '</option>'
        )).join('');

    if (atual && select.querySelector('option[value="' + atual + '"]')) select.value = atual;
}

/* Sugestão de valor por variável (nome do contato, telefone...). */
function sugestaoDaVariavel(variavel) {
    const chave = String(variavel || '').toLowerCase();
    const nome = (clienteAtivo && clienteAtivo.nome) || '';

    if (chave === 'nome' || chave === 'name' || chave === 'primeiro_nome' || chave === '1') return nome;
    if (chave === 'telefone' || chave === 'phone' || chave === 'numero') return (clienteAtivo && clienteAtivo.telefone) || '';

    return '';
}

async function enviarTemplateReabertura() {
    if (!clienteAtivo) { toast('Selecione um contato primeiro.', 'erro'); return; }

    const lista = await carregarTemplatesReabertura();

    if (!lista.length) {
        toast('Nenhum template aprovado encontrado na Wati.', 'erro');
        return;
    }

    const select = $('select-template');
    const template = lista[parseInt(select && select.value, 10)];

    if (!template) {
        toast('Escolha um template na lista "Reabrir ticket com template".', 'erro');
        return;
    }

    const variaveis = Array.isArray(template.variaveis) ? template.variaveis : [];
    const parametros = [];

    for (let i = 0; i < variaveis.length; i++) {
        const valor = prompt(
            'Valor de {{' + variaveis[i] + '}} no template ' + template.nome + ':',
            sugestaoDaVariavel(variaveis[i])
        );

        if (valor === null) return; // cancelou

        parametros.push(valor.trim());
    }

    const resumo = variaveis.length
        ? variaveis.map((variavel, i) => '{{' + variavel + '}} = ' + (parametros[i] || '(vazio)')).join('\n')
        : 'template sem variáveis';

    if (!confirm('Enviar "' + template.nome + '" para ' + clienteAtivo.nome + '?\n\n' + resumo
        + '\n\nSe ele já recebeu este template, não precisa reenviar: o texto livre só volta quando ele responder.')) return;

    const botao = document.querySelector('.btn-template');
    if (botao) botao.disabled = true;

    try {
        const resposta = await fetch('/api/enviar-template', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                telefone: clienteAtivo.telefone,
                template: template.nome,
                parametros
            })
        });

        const dados = await resposta.json().catch(() => ({}));
        if (!resposta.ok || dados.success === false) {
            throw new Error(mensagemDoErro(dados, 'A Wati recusou o template.'));
        }

        if (select) select.value = '';
        adicionarMensagemNaTela('enviada', dados.texto || template.nome, 'Você');
        toast('Template enviado. O texto livre libera quando o cliente responder.');
        carregarConversas();
    } catch (erro) {
        toast(mensagemDoErro(erro, 'Erro ao enviar o template.'), 'erro');
    } finally {
        if (botao) botao.disabled = false;
    }
}

async function finalizarAtendimento() {
    const telefone = clienteAtivo ? clienteAtivo.telefone : fichaTelefone;
    if (!telefone) { toast('Selecione um contato primeiro.', 'erro'); return; }
    if (!confirm('Finalizar o atendimento deste cliente?')) return;

    try {
        const resposta = await fetch('/api/finalizar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ telefone })
        });

        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        toast('Atendimento finalizado.');
        fecharFicha();
        // Some das duas filas: limpa a seleção antes de recarregar, senão o
        // lead finalizado ficaria fixado no topo como "aberto".
        clienteAtivo = null;
        limparChat();
        carregarConversas();
        carregarDashboard();
    } catch (erro) {
        console.error('Erro ao finalizar:', erro);
        toast('Não foi possível finalizar o atendimento.', 'erro');
    }
}

/* ---------------------------------------------------------
   CLIENTES (pesquisa usada pela lista de conversas)
   --------------------------------------------------------- */
function pesquisarClientes(valor) {
    buscaAtual = (valor || '').trim();
    clearTimeout(timerBusca);
    timerBusca = setTimeout(() => carregarConversas(true), 350);
}

/* FIM PARTE 6 */

/* =========================================================
   PARTE 7 - FICHA DO CLIENTE
   ========================================================= */

function preencherCampo(id, valor) {
    const campo = $(id);
    if (campo) campo.value = valor === null || valor === undefined ? '' : String(valor);
}

function abrirFicha(telefone) {
    const alvo = telefone || (clienteAtivo && clienteAtivo.telefone) || fichaTelefone;
    if (!alvo) { toast('Selecione um contato primeiro.', 'erro'); return; }

    fichaTelefone = alvo;

    const overlay = $('ficha-overlay');
    if (overlay) overlay.classList.remove('oculto');

    const empresa = $('ficha-empresa');
    if (empresa) {
        const nomeConhecido = clienteAtivo && clienteAtivo.telefone === alvo ? clienteAtivo.nome : '';
        empresa.textContent = nomeConhecido || formatarTelefone(alvo);
    }

    const telefoneEl = $('ficha-telefone');
    if (telefoneEl) telefoneEl.textContent = formatarTelefone(alvo);

    ['ficha-cnpj', 'ficha-socio', 'ficha-cpf', 'ficha-responsavel', 'ficha-outros'].forEach((id) => preencherCampo(id, ''));
    const listaAtributos = $('ficha-atributos');
    if (listaAtributos) listaAtributos.innerHTML = '<li><span>Carregando...</span></li>';

    carregarFicha(alvo);
}

async function carregarFicha(telefone) {
    try {
        const resposta = await fetch('/api/clientes/' + encodeURIComponent(telefone) + '/ficha');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const ficha = await resposta.json();
        if (fichaTelefone !== telefone) return;

        const empresa = $('ficha-empresa');
        if (empresa && ficha.nome) empresa.textContent = ficha.nome;

        const telefoneEl = $('ficha-telefone');
        if (telefoneEl) telefoneEl.textContent = formatarTelefone(ficha.telefone || telefone);

        preencherCampo('ficha-cnpj', ficha.cnpj);
        preencherCampo('ficha-socio', ficha.socio);
        preencherCampo('ficha-cpf', ficha.cpf);
        preencherCampo('ficha-responsavel', ficha.responsavel);

        const vendedor = $('ficha-vendedor');
        if (vendedor) {
            vendedor.textContent = ficha.vendedor_nome || ficha.vendedor_email || 'Sem vendedor';
        }

        const outros = Array.isArray(ficha.outros_socios) ? ficha.outros_socios : [];
        const linhas = outros.map((item) => {
            if (item && typeof item === 'object') return [item.nome, item.cpf].filter(Boolean).join(' - ');
            return String(item || '');
        }).filter(Boolean);

        const textarea = $('ficha-outros');
        if (textarea) textarea.value = linhas.join('\n');

        const listaAtributos = $('ficha-atributos');
        if (listaAtributos) {
            const atributos = (ficha.atributos && typeof ficha.atributos === 'object') ? ficha.atributos : {};
            const itens = Object.keys(atributos)
                .filter((chave) => atributos[chave])
                .map((chave) => '<li><span>' + escaparHtml(chave) + '</span><strong>' + escaparHtml(atributos[chave]) + '</strong></li>');

            listaAtributos.innerHTML = itens.length ? itens.join('') : '<li><span>Nenhum atributo importado</span></li>';
        }
    } catch (erro) {
        console.error('Erro ao carregar ficha:', erro);
        toast('Não foi possível carregar a ficha do cliente.', 'erro');
    }
}

function fecharFicha() {
    const overlay = $('ficha-overlay');
    if (overlay) overlay.classList.add('oculto');
}

async function salvarFicha() {
    if (!fichaTelefone) { toast('Abra a ficha de um cliente primeiro.', 'erro'); return; }

    const campoOutros = $('ficha-outros');
    const outros = (campoOutros ? campoOutros.value : '')
        .split(/\r?\n/)
        .map((linha) => linha.trim())
        .filter(Boolean);

    const dados = {
        cnpj: (($('ficha-cnpj') || {}).value || '').trim(),
        socio: (($('ficha-socio') || {}).value || '').trim(),
        cpf: (($('ficha-cpf') || {}).value || '').trim(),
        responsavel: (($('ficha-responsavel') || {}).value || '').trim(),
        outros_socios: outros
    };

    try {
        const resposta = await fetch('/api/clientes/' + encodeURIComponent(fichaTelefone) + '/ficha', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(dados)
        });

        const retorno = await resposta.json().catch(() => ({}));
        if (!resposta.ok || retorno.success === false) throw new Error(retorno.message || ('HTTP ' + resposta.status));

        toast('Ficha salva com sucesso.');
    } catch (erro) {
        console.error('Erro ao salvar ficha:', erro);
        toast('Não foi possível salvar a ficha.', 'erro');
    }
}

async function copiarFicha() {
    if (!fichaTelefone) { toast('Abra a ficha de um cliente primeiro.', 'erro'); return; }

    const valor = (id) => (($(id) || {}).value || '').trim();
    const textoEl = (id) => (($(id) || {}).textContent || '').trim();

    const linhas = [
        'FICHA - QGC TEAM by JV',
        'Empresa: ' + (textoEl('ficha-empresa') || '-'),
        'CNPJ: ' + (valor('ficha-cnpj') || '-'),
        'Sócio Mestre: ' + (valor('ficha-socio') || '-'),
        'CPF: ' + (valor('ficha-cpf') || '-'),
        'Telefone: ' + (textoEl('ficha-telefone') || formatarTelefone(fichaTelefone)),
        'Responsável: ' + (valor('ficha-responsavel') || '-')
    ];

    const outros = valor('ficha-outros');
    if (outros) {
        linhas.push('Outros sócios:');
        outros.split(/\r?\n/).map((linha) => linha.trim()).filter(Boolean).forEach((linha) => linhas.push('- ' + linha));
    }

    const texto = linhas.join('\n');

    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(texto);
        } else {
            const area = document.createElement('textarea');
            area.value = texto;
            area.style.position = 'fixed';
            area.style.opacity = '0';
            document.body.appendChild(area);
            area.select();
            document.execCommand('copy');
            area.remove();
        }
        toast('Ficha copiada para a área de transferência.');
    } catch (erro) {
        console.error('Erro ao copiar ficha:', erro);
        toast('Não foi possível copiar a ficha.', 'erro');
    }
}


/* =========================================================
   PARTE 8 - LISTAS (importar .txt / colar contatos)
   ========================================================= */

/* Campos que o mapa de colunas oferece (o mesmo nome vira atributo na Wati) */
const CAMPOS_LISTA = [
    { chave: 'telefone', rotulo: 'Telefone (obrigatório)' },
    { chave: 'nome', rotulo: 'Nome' },
    { chave: 'cnpj', rotulo: 'CNPJ → cnpj' },
    { chave: 'cpf', rotulo: 'CPF → cpf' },
    { chave: 'razao_social', rotulo: 'Razão social → razao_social' },
    { chave: 'ag_conta', rotulo: 'Agência / Conta → ag_conta' },
    { chave: 'socio', rotulo: 'Sócio → socio' },
    { chave: 'responsavel', rotulo: 'Responsável → responsavel' },
    { chave: 'nome_fantasia', rotulo: 'Nome fantasia → nome_fantasia' },
    { chave: 'situacao', rotulo: 'Situação → situacao' },
    { chave: 'porte', rotulo: 'Porte → porte' },
    { chave: 'capital_social', rotulo: 'Capital social → capital_social' },
    { chave: 'inicio_atividade', rotulo: 'Início atividade → inicio_atividade' },
    { chave: 'logradouro', rotulo: 'Logradouro → logradouro' },
    { chave: 'bairro', rotulo: 'Bairro → bairro' },
    { chave: 'cidade', rotulo: 'Cidade → cidade' },
    { chave: 'uf', rotulo: 'UF → uf' },
    { chave: 'cep', rotulo: 'CEP → cep' },
    { chave: 'tel_empresa_1', rotulo: 'Tel. empresa 1 → tel_empresa_1' },
    { chave: 'tel_empresa_2', rotulo: 'Tel. empresa 2 → tel_empresa_2' },
    { chave: 'email_empresa', rotulo: 'E-mail empresa → email_empresa' },
    { chave: 'nascimento', rotulo: 'Nascimento → nascimento' },
    { chave: 'nome_mae', rotulo: 'Nome da mãe → nome_mae' },
    { chave: 'sexo', rotulo: 'Sexo → sexo' },
    { chave: 'email', rotulo: 'E-mail → email' },
    { chave: 'endereco', rotulo: 'Endereço → endereco' },
    { chave: 'socios', rotulo: 'Sócios → socios' }
];

/* Colunas do cadastro da empresa que já têm nome de atributo pronto. */
const DESTINOS_CADASTRO = [
    'razao_social', 'nome_fantasia', 'situacao', 'porte', 'capital_social',
    'inicio_atividade', 'logradouro', 'bairro', 'cidade', 'uf', 'cep',
    'tel_empresa_1', 'tel_empresa_2', 'email_empresa', 'cpf', 'nascimento',
    'nome_mae', 'sexo', 'email', 'endereco', 'socios'
];

const MAPA_MEMORIA_CHAVE = 'qgc-mapa-lista';

let tabelaLista = null; // { colunas: [], linhas: [[...]], mapa: [], custom: [] }

/* "Razão Social" -> "razao_social" (mesmo padrão de atributo da Wati) */
function normalizarChave(texto) {
    return String(texto || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .substring(0, 40);
}

/* Variável do template a partir do cabeçalho da coluna:
   "{{1}}" -> "1" · "{{nome}}" -> "nome" · "var1"/"variavel_1" -> "1".
   É o que liga a coluna da planilha ao {{n}} usado na campanha. */
function chaveVariavelColuna(coluna) {
    const bruto = String(coluna || '').trim();
    if (!bruto) return '';

    let achado = bruto.match(/^\{\{\s*([^{}]+?)\s*\}\}$/);
    if (achado) return normalizarChave(achado[1]);

    achado = bruto.match(/^var(?:iavel)?[\s_-]*([a-zA-Z0-9_]+)$/i);
    if (achado) return normalizarChave(achado[1]);

    return '';
}

function separadorDoCsv(linha) {
    const candidatos = [';', ',', '\t'];
    let escolhido = ';';
    let maior = 0;

    candidatos.forEach((separador) => {
        const total = String(linha).split(separador).length - 1;
        if (total > maior) { maior = total; escolhido = separador; }
    });

    return escolhido;
}

/* Divide uma linha respeitando aspas ("Silva; Filho"). */
function dividirLinhaCsv(linha, separador) {
    const celulas = [];
    let atual = '';
    let dentroAspas = false;

    for (let i = 0; i < linha.length; i++) {
        const caractere = linha[i];

        if (caractere === '"') {
            if (dentroAspas && linha[i + 1] === '"') { atual += '"'; i++; }
            else dentroAspas = !dentroAspas;
            continue;
        }

        if (caractere === separador && !dentroAspas) {
            celulas.push(atual);
            atual = '';
            continue;
        }

        atual += caractere;
    }

    celulas.push(atual);
    return celulas.map((celula) => celula.trim());
}

function lerTabelaCsv(texto) {
    const linhas = String(texto || '')
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .map((linha) => linha.trim())
        .filter((linha) => linha.replace(/[;,\t\s]/g, '').length);

    if (!linhas.length) return null;

    const separador = separadorDoCsv(linhas[0]);
    const celulas = linhas.map((linha) => dividirLinhaCsv(linha, separador));
    const primeira = celulas[0];

    // Cabeçalho = primeira linha sem nenhum telefone.
    const temCabecalho = !primeira.some((celula) => apenasNumeros(celula).length >= 10);
    const colunas = primeira.map((celula, indice) => (temCabecalho && celula) ? celula : ('Coluna ' + (indice + 1)));
    const dados = temCabecalho ? celulas.slice(1) : celulas;

    return { colunas, linhas: dados.filter((linha) => linha.some((celula) => celula)) };
}

/* ---------------------------------------------------------
   COLE EM QUALQUER FORMATO -> FORMATO DE ENVIO
   ---------------------------------------------------------
   A caixa "cole a lista em qualquer formato" aceita texto de
   Excel, do WhatsApp, de banco, de PDF copiado… separado por
   ; Tab | , ou dois espaços, com ou sem cabeçalho, e devolve o
   formato que a tela envia:

       telefone;nome;{{1}};{{2}}

   Telefone só com dígitos e DDI 55, sem repetir, sempre na
   primeira coluna. Roda no navegador: nada vai para o servidor.
   --------------------------------------------------------- */

/* DDDs em uso no Brasil (ANATEL) — o mesmo conjunto de telefone.js. */
const DDD_DA_LISTA = /^(?:1[1-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])$/;

/* Palavras que aparecem no cabeçalho das listas. */
const PALAVRA_CABECALHO = /(telefone|phone|celular|whats|fone|n[uú]mero|numero|nome|name|contato|cliente|cpf|cnpj|e-?mail|razao|empresa|endereco|cidade|bairro|uf|cep|socio)/i;

/* CPF com dígito verificador válido. Serve só para não confundir um CPF de
   11 dígitos com telefone (DDD 11 + celular também dá 11 dígitos). */
function cpfComDigitoValido(valor) {
    const digitos = apenasNumeros(valor);
    if (!/^\d{11}$/.test(digitos) || /^(\d)\1{10}$/.test(digitos)) return false;

    const digito = (posicoes) => {
        let soma = 0;
        for (let i = 0; i < posicoes; i += 1) soma += parseInt(digitos[i], 10) * (posicoes + 1 - i);
        const resto = (soma * 10) % 11;
        return resto === 10 ? 0 : resto;
    };

    return digito(9) === parseInt(digitos[9], 10) && digito(10) === parseInt(digitos[10], 10);
}

/* Telefone no padrão da Wati: só dígitos, DDI 55 na frente.
   '' = não é telefone (CPF, CNPJ, CEP ou número pela metade). */
function telefoneDaLista(valor) {
    const digitos = apenasNumeros(valor).replace(/^0+/, '');

    // Já veio com DDI: 55 + DDD + 8 ou 9 dígitos.
    if (digitos.length === 12 || digitos.length === 13) {
        if (digitos.slice(0, 2) !== '55') return '';
        if (!DDD_DA_LISTA.test(digitos.slice(2, 4))) return '';
        return digitos;
    }

    // 10/11 dígitos = DDD + número (o 9º dígito fica para o "Verificar").
    if (digitos.length !== 10 && digitos.length !== 11) return '';
    if (!DDD_DA_LISTA.test(digitos.slice(0, 2))) return '';

    return '55' + digitos;
}

/* O que a célula parece ser: telefone, cpf, cnpj, email, cep, texto ou outro. */
function tipoDaCelula(valor) {
    const texto = String(valor == null ? '' : valor).replace(/\s+/g, ' ').trim();
    if (!texto) return '';

    const digitos = apenasNumeros(texto);
    // Tem cara de telefone digitado: (11) 96666-5544, 11 9 6666-5544, +55...
    const comMascara = /[()]/.test(texto) || /\d[\s.-]\d/.test(texto) || /^\+?55/.test(texto);

    if (telefoneDaLista(texto)) {
        // "João da Silva - (11) 96666-5544" é uma linha de texto com telefone
        // dentro (quem separa é o telefoneNoTexto), não uma célula de telefone.
        if (/[a-zA-ZÀ-ÿ]{3,}/.test(texto)) return 'texto';
        return (cpfComDigitoValido(texto) && !comMascara) ? 'cpf' : 'telefone';
    }

    if (cpfComDigitoValido(texto)) return 'cpf';
    if (/@/.test(texto)) return 'email';
    if (digitos.length === 14) return 'cnpj';
    if (/^\d{5}-?\d{3}$/.test(texto)) return 'cep';
    if (/[a-zA-ZÀ-ÿ]/.test(texto)) return 'texto';

    return 'outro';
}

/* Telefone quando a célula é só o número (com ou sem máscara).
   '' = a célula tem texto junto ("João - (11) 96666-5544"). */
function telefoneLimpo(valor) {
    const texto = String(valor == null ? '' : valor).trim();
    if (!texto) return '';
    if (!/^[\s+().\d-]+$/.test(texto)) return '';

    return telefoneDaLista(texto);
}

/* Separador da linha: o sinal que mais aparece. Sem nenhum, a linha
   inteira é uma célula ("João da Silva (11) 96666-5544"). */
function separadorDaLinha(linha) {
    let escolhido = '';
    let maior = 0;

    [';', '\t', '|', ','].forEach((separador) => {
        const total = String(linha).split(separador).length - 1;
        if (total > maior) { maior = total; escolhido = separador; }
    });

    return escolhido;
}

/* Células de uma linha: separador ; Tab | , ou dois espaços. */
function celulasDaLinha(linha) {
    const separador = separadorDaLinha(linha);

    if (separador) return dividirLinhaCsv(linha, separador);
    if (/\s{2,}/.test(linha)) return linha.split(/\s{2,}/).map((parte) => parte.trim());

    return [String(linha).trim()];
}

/* Tira telefone, data, e-mail, "Tel:" e a mensagem do export do WhatsApp,
   deixando só o nome que estava junto do número. */
function nomeSemTelefone(texto, telefone) {
    return String(texto || '')
        .split(telefone).join(' ')
        .replace(/\S+@\S+\.\S+/g, ' ')
        .replace(/\[\d{2}\/\d{2}\/\d{2,4}[^\]]*\]/g, ' ')
        .replace(/\b(tel|telefone|celular|whatsapp|whats|fone|contato)\b\.?\s*:?/gi, ' ')
        .replace(/:\s.*$/, ' ')
        .split(/[|;]+/).join(' ')
        .split(/\s+[-–—]+\s+/).join(' ')
        .replace(/\s{2,}/g, ' ')
        .replace(/^[\s\-–—:;,.()]+/, '')
        .replace(/[\s\-–—:;,.()]+$/, '')
        .trim();
}

/* Telefone perdido no meio do texto ("João da Silva - (11) 96666-5544").
   Devolve o telefone e o nome que sobrou; null quando não acha nada. */
function telefoneNoTexto(texto) {
    const bruto = String(texto || '');
    const achados = bruto.match(/\+?\d[\d\s().-]{7,}\d/g) || [];

    for (let i = 0; i < achados.length; i += 1) {
        const achado = achados[i];
        const telefone = telefoneDaLista(achado);
        if (!telefone) continue;

        // 11 dígitos que são um CPF válido e não têm cara de telefone.
        if (cpfComDigitoValido(achado) && !/[()+-]|\d[ .-]\d/.test(achado)) continue;

        return { telefone, nome: nomeSemTelefone(bruto, achado) };
    }

    return null;
}

/* Texto colado (qualquer formato) -> { cabecalho, linhas, ignoradas, duplicados }.
   linhas = uma linha por telefone, com o telefone na 1ª coluna. */
function organizarListaBruta(texto) {
    const resultado = { cabecalho: [], linhas: [], ignoradas: 0, duplicados: 0 };

    const cruas = String(texto || '')
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((linha) => linha.trim())
        .filter((linha) => linha && !/^[-=_*~•·|;\s]+$/.test(linha));

    if (!cruas.length) return resultado;

    const celulas = cruas.map((linha) => celulasDaLinha(linha));

    // 1) Cabeçalho = 1ª linha só com nomes de coluna (sem telefone nenhum).
    let cabecalho = null;
    const primeira = celulas[0];
    const ehCabecalho = !primeira.some((celula) => tipoDaCelula(celula) === 'telefone') &&
        primeira.every((celula) => apenasNumeros(celula).length < 10) &&
        primeira.some((celula) => PALAVRA_CABECALHO.test(celula));

    if (ehCabecalho) {
        cabecalho = primeira.slice();
        celulas.shift();
    }

    if (!celulas.length) return resultado;

    // 2) Onde está o telefone: a coluna com mais células que são só o número.
    const posicoes = celulas.map((linha) => {
        for (let i = 0; i < linha.length; i += 1) {
            if (telefoneLimpo(linha[i])) return i;
        }
        return -1;
    });

    const contagemPosicoes = {};
    posicoes.forEach((posicao) => {
        if (posicao >= 0) contagemPosicoes[posicao] = (contagemPosicoes[posicao] || 0) + 1;
    });

    let indiceTelefone = -1;
    Object.keys(contagemPosicoes).map(Number).forEach((posicao) => {
        if (indiceTelefone < 0 || contagemPosicoes[posicao] > contagemPosicoes[indiceTelefone]) indiceTelefone = posicao;
    });

    // 3) Uma linha por telefone: o telefone sai da linha e as outras células
    //    (nome, cpf, cnpj…) ficam na ordem em que estavam.
    const vistos = new Set();
    const registros = [];

    celulas.forEach((linha, indice) => {
        const posicao = posicoes[indice];
        let telefone = posicao >= 0 ? telefoneLimpo(linha[posicao]) : '';
        const extras = [];

        if (telefone) {
            linha.forEach((celula, i) => {
                if (i !== posicao) extras.push(celula);
            });
        } else {
            const achado = telefoneNoTexto(linha.filter(Boolean).join(', '));
            if (!achado) { resultado.ignoradas += 1; return; }

            telefone = achado.telefone;

            if (cabecalho) {
                // Tabela com cabeçalho: as outras células continuam valendo,
                // a que trazia o número no meio do texto fica só com o nome.
                let limpou = false;

                linha.forEach((celula) => {
                    const dentro = limpou ? null : telefoneNoTexto(celula);

                    if (!dentro || dentro.telefone !== telefone) {
                        if (celula) extras.push(celula);
                        return;
                    }

                    if (dentro.nome) extras.push(dentro.nome);
                    limpou = true;
                });

                if (!limpou && achado.nome) extras.unshift(achado.nome);
            } else if (achado.nome) {
                // Linha de texto livre (sem cabeçalho): o resto é o nome.
                extras.push(achado.nome);
            }
        }

        if (vistos.has(telefone)) { resultado.duplicados += 1; return; }
        vistos.add(telefone);

        registros.push({ telefone, extras });
    });

    if (!registros.length) return resultado;

    // 4) Colunas de apoio: todas menos a do telefone e as que ficaram vazias.
    const largura = registros.reduce((maior, registro) => Math.max(maior, registro.extras.length), 0);
    const colunas = [];

    for (let i = 0; i < largura; i += 1) {
        const vazia = registros.every((registro) => !String(registro.extras[i] == null ? '' : registro.extras[i]).trim());
        if (!vazia) colunas.push(i);
    }

    // Nome de cada coluna no cabeçalho original (o telefone sai da lista).
    const cabecalhoExtra = [];
    if (cabecalho) {
        cabecalho.forEach((nome, i) => {
            if (i !== indiceTelefone) cabecalhoExtra.push(nome);
        });
    }

    // Tipo de cada coluna (o que mais aparece) — só para nomear sem cabeçalho.
    const tipoDaColuna = {};
    colunas.forEach((indice) => {
        const contagem = {};

        registros.forEach((registro) => {
            const tipo = tipoDaCelula(registro.extras[indice]);
            if (tipo) contagem[tipo] = (contagem[tipo] || 0) + 1;
        });

        const tipos = Object.keys(contagem).sort((a, b) => contagem[b] - contagem[a]);
        tipoDaColuna[indice] = tipos[0] || '';
    });

    // 5) Cabeçalho do resultado: o do arquivo manda; sem ele, o conteúdo nomeia.
    const usados = new Set(['telefone']);
    let variaveis = 0;

    resultado.cabecalho = ['telefone'];

    colunas.forEach((indice) => {
        const doArquivo = String(cabecalhoExtra[indice] || '').trim();
        if (doArquivo && !usados.has(normalizarChave(doArquivo))) {
            usados.add(normalizarChave(doArquivo));
            resultado.cabecalho.push(doArquivo);
            return;
        }

        const tipo = tipoDaColuna[indice];
        const palpite = tipo === 'texto' ? 'nome' : tipo;
        if (palpite && palpite !== 'outro' && !usados.has(palpite)) {
            usados.add(palpite);
            resultado.cabecalho.push(palpite);
            return;
        }

        variaveis += 1;
        usados.add(String(variaveis));
        resultado.cabecalho.push('{{' + variaveis + '}}');
    });

    // 6) Linhas no formato de envio (; entre as colunas). A 1ª coluna é sempre
    //    o telefone já normalizado.
    resultado.linhas = registros.map((registro) => {
        const linha = [registro.telefone];

        colunas.forEach((indice) => {
            const valor = String(registro.extras[indice] == null ? '' : registro.extras[indice]);
            linha.push(valor.replace(/\s+/g, ' ').trim().split(';').join(','));
        });

        return linha;
    });

    return resultado;
}

/* Texto final no formato de envio (cabeçalho + linhas com ;). */
function textoDaListaOrganizada(resultado) {
    if (!resultado || !resultado.linhas || !resultado.linhas.length) return '';

    const linhas = [resultado.cabecalho.join(';')];
    resultado.linhas.forEach((linha) => linhas.push(linha.join(';')));

    return linhas.join('\n');
}

function lerMapaMemoria() {
    try {
        const bruto = window.localStorage.getItem(MAPA_MEMORIA_CHAVE);
        return bruto ? (JSON.parse(bruto) || {}) : {};
    } catch (erro) {
        return {};
    }
}

function gravarMapaMemoria() {
    if (!tabelaLista) return;

    try {
        const memoria = lerMapaMemoria();
        tabelaLista.colunas.forEach((coluna, indice) => {
            const chave = normalizarChave(coluna);
            const destino = tabelaLista.mapa[indice];
            if (chave && destino && destino !== 'custom' && destino !== 'variavel') memoria[chave] = destino;
        });
        window.localStorage.setItem(MAPA_MEMORIA_CHAVE, JSON.stringify(memoria));
    } catch (erro) { /* localStorage indisponível */ }
}

/* Adivinha o destino da coluna pelo nome e, quando não há nome, pelo conteúdo. */
function adivinharDestino(coluna, indice, linhas) {
    const chave = normalizarChave(coluna);

    if (chave) {
        if (DESTINOS_CADASTRO.indexOf(chave) >= 0) return chave;
        if (/cnpj/.test(chave)) return 'cnpj';
        if (/cpf/.test(chave)) return 'cpf';
        if (/(razao|social|empresa|fantasia|company)/.test(chave)) return 'razao_social';
        if (/(agencia|ag_conta|conta|banco)/.test(chave)) return 'ag_conta';
        if (/(socio|socios)/.test(chave)) return 'socio';
        if (/(responsavel|vendedor)/.test(chave)) return 'responsavel';
        if (/(telefone|phone|whats|celular|fone|numero|number)/.test(chave)) return 'telefone';
        if (/(nome|name|contato|cliente)/.test(chave)) return 'nome';
    }

    const amostras = linhas.slice(0, 6)
        .map((linha) => String(linha[indice] || '').trim())
        .filter(Boolean);

    if (!amostras.length) return '';

    const digitos = amostras.map((amostra) => apenasNumeros(amostra));
    if (digitos.every((numero) => numero.length >= 10 && numero.length <= 13)) return 'telefone';

    return '';
}

function analisarLista() {
    const campo = $('lista-texto');
    const tabela = lerTabelaCsv(campo ? campo.value : '');

    if (!tabela || !tabela.linhas.length) {
        toast('Cole os contatos ou envie o arquivo antes de analisar.', 'erro');
        return;
    }

    const memoria = lerMapaMemoria();
    tabela.variaveis = tabela.colunas.map((coluna) => chaveVariavelColuna(coluna));

    tabela.mapa = tabela.colunas.map((coluna, indice) => {
        // Cabeçalho {{1}}/{{2}} já define a variável: não precisa mapear à mão.
        if (tabela.variaveis[indice]) return 'variavel';

        const lembrado = memoria[normalizarChave(coluna)];
        // "custom" depende do nome digitado na hora, então não reaproveita.
        return (lembrado && lembrado !== 'custom') ? lembrado : adivinharDestino(coluna, indice, tabela.linhas);
    });
    tabela.custom = tabela.colunas.map(() => '');

    // Se ninguém ficou como telefone, pega a coluna que só tem números de telefone.
    if (!tabela.mapa.includes('telefone')) {
        const indice = tabela.colunas.findIndex((coluna, posicao) => {
            const amostras = tabela.linhas.slice(0, 6).map((linha) => apenasNumeros(linha[posicao]));
            return amostras.length && amostras.every((numero) => numero.length >= 10 && numero.length <= 13);
        });

        if (indice >= 0) tabela.mapa[indice] = 'telefone';
    }

    // Sem coluna de nome: a primeira coluna de texto que sobrou vira o nome
    // (cobre listas antigas no formato "telefone;nome" e cabeçalhos desconhecidos).
    if (!tabela.mapa.includes('nome')) {
        const indice = tabela.colunas.findIndex((coluna, posicao) => {
            if (tabela.mapa[posicao]) return false;

            const amostras = tabela.linhas.slice(0, 6)
                .map((linha) => String(linha[posicao] || '').trim())
                .filter(Boolean);

            return amostras.length > 0 && amostras.every((valor) =>
                /[a-zA-ZÀ-ÿ]/.test(valor) && apenasNumeros(valor).length < 10
            );
        });

        if (indice >= 0) tabela.mapa[indice] = 'nome';
    }

    tabelaLista = tabela;
    renderizarMapaLista();

    const painel = $('lista-mapeamento');
    if (painel) painel.classList.remove('oculto');

    const progresso = $('lista-progresso');
    if (progresso) progresso.textContent = '';
}

/* Converte o texto da caixa "qualquer formato" (ou o que já está na caixa de
   contatos) para o formato de envio, joga o resultado na caixa de contatos e
   já abre o vínculo de colunas. origem = nome do arquivo, quando veio de um. */
function organizarLista(origem) {
    const bruta = $('lista-bruta');
    const destino = $('lista-texto');
    const progresso = $('lista-progresso');
    const texto = String((bruta && bruta.value) || (destino && destino.value) || '').trim();

    if (!texto) {
        toast('Cole a lista antes de converter.', 'erro');
        return;
    }

    const resultado = organizarListaBruta(texto);

    if (!resultado.linhas.length) {
        const mensagem = 'Nenhum telefone encontrado. Confira se os números têm DDD.';
        toast(mensagem, 'erro');

        if (origem) {
            // Arquivo sem telefone: não deixa a lista anterior pronta para importar.
            if (destino) destino.value = '';

            const colunas = $('lista-colunas');
            if (colunas) colunas.innerHTML = '';

            const painel = $('lista-mapeamento');
            if (painel) painel.classList.add('oculto');

            tabelaLista = null;
        } else if (progresso) {
            progresso.textContent = mensagem;
        }

        return;
    }

    if (destino) destino.value = textoDaListaOrganizada(resultado);
    if (bruta && bruta !== destino) bruta.value = '';

    // Já mostra o vínculo das colunas, sem precisar clicar em "Analisar colunas".
    analisarLista();

    const partes = [resultado.linhas.length + ' contato(s) no formato de envio'];
    if (resultado.duplicados) partes.push(resultado.duplicados + ' repetido(s) removido(s)');
    if (resultado.ignoradas) partes.push(resultado.ignoradas + ' linha(s) sem telefone ignorada(s)');

    const mensagem = (origem ? origem + ': ' : '') + partes.join(' · ') + '.';
    if (progresso) progresso.textContent = mensagem;
    toast(mensagem);
}

function lerArquivoLista(input) {
    const arquivo = input && input.files && input.files[0];
    if (!arquivo) return;

    const leitor = new FileReader();

    leitor.onload = () => {
        // O arquivo entra na caixa "qualquer formato": pode vir com ; , Tab,
        // cabeçalho diferente, telefone com máscara… a conversão resolve.
        const bruta = $('lista-bruta');
        const campo = bruta || $('lista-texto');
        if (!campo) return;

        campo.value = String(leitor.result || '').trim();
        organizarLista(arquivo.name);
    };

    leitor.onerror = () => toast('Não foi possível ler o arquivo.', 'erro');
    leitor.readAsText(arquivo, 'UTF-8');
}

/* Modelo pronto do formato: telefone + variáveis {{1}}, {{2}}...
   O BOM (\uFEFF) mantém os acentos corretos quando abre no Excel. */
function baixarModeloLista() {
    const conteudo = [
        'telefone;{{1}};{{2}}',
        '5511999999999;João da Silva;12.345.678/0001-90',
        ''
    ].join('\r\n');

    try {
        const blob = new Blob(['\uFEFF' + conteudo], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');

        link.href = url;
        link.download = 'modelo-lista-variaveis.csv';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);

        toast('Modelo .csv baixado. Preencha e importe aqui.');
    } catch (erro) {
        toast('Não foi possível gerar o modelo .csv.', 'erro');
    }
}

function renderizarMapaLista() {
    const caixa = $('lista-colunas');
    if (!caixa || !tabelaLista) return;

    caixa.innerHTML = '';

    tabelaLista.colunas.forEach((coluna, indice) => {
        const exemplos = tabelaLista.linhas.slice(0, 3)
            .map((linha) => String(linha[indice] || '').trim())
            .filter(Boolean);

        const linha = document.createElement('div');
        linha.className = 'mapa-linha';

        const info = document.createElement('div');
        info.className = 'mapa-coluna';
        info.innerHTML = '<strong>' + escaparHtml(coluna) + '</strong>' +
            '<small>' + escaparHtml(exemplos.join(' · ') || 'sem exemplo') + '</small>';

        const seletor = document.createElement('select');
        seletor.className = 'form-control mapa-select';
        seletor.innerHTML = '<option value="">Ignorar coluna</option>' +
            CAMPOS_LISTA.map((campo) => `<option value="${campo.chave}">${escaparHtml(campo.rotulo)}</option>`).join('') +
            '<option value="variavel">Variável do template…</option>' +
            '<option value="custom">Atributo personalizado…</option>';
        seletor.value = tabelaLista.mapa[indice] || '';

        const personalizado = document.createElement('input');
        personalizado.className = 'form-control mapa-custom';
        personalizado.type = 'text';
        personalizado.placeholder = 'nome do atributo (ex.: ag_conta)';
        personalizado.value = tabelaLista.custom[indice] || '';
        personalizado.classList.toggle('oculto', seletor.value !== 'custom');

        const variavel = document.createElement('input');
        variavel.className = 'form-control mapa-custom mapa-variavel';
        variavel.type = 'text';
        variavel.placeholder = 'variável do template (ex.: 1)';
        variavel.value = (tabelaLista.variaveis && tabelaLista.variaveis[indice]) || '';
        variavel.classList.toggle('oculto', seletor.value !== 'variavel');

        seletor.onchange = () => {
            tabelaLista.mapa[indice] = seletor.value;
            personalizado.classList.toggle('oculto', seletor.value !== 'custom');
            variavel.classList.toggle('oculto', seletor.value !== 'variavel');

            if (seletor.value === 'custom' && !personalizado.value) {
                personalizado.value = normalizarChave(coluna);
                tabelaLista.custom[indice] = personalizado.value;
            }

            if (seletor.value === 'variavel' && !variavel.value) {
                variavel.value = chaveVariavelColuna(coluna);
                tabelaLista.variaveis[indice] = variavel.value;
            }

            atualizarResumoLista();
        };

        personalizado.oninput = () => {
            tabelaLista.custom[indice] = personalizado.value;
            atualizarResumoLista();
        };

        variavel.oninput = () => {
            tabelaLista.variaveis = tabelaLista.variaveis || [];
            tabelaLista.variaveis[indice] = variavel.value;
            atualizarResumoLista();
        };

        linha.appendChild(info);
        linha.appendChild(seletor);
        linha.appendChild(personalizado);
        linha.appendChild(variavel);
        caixa.appendChild(linha);
    });

    atualizarResumoLista();
}

function montarContatosDaLista() {
    if (!tabelaLista) return [];

    const vistos = new Set();
    const contatos = [];

    tabelaLista.linhas.forEach((linha) => {
        const contato = { telefone: '', nome: '', atributos: {}, variaveis: {} };

        tabelaLista.colunas.forEach((coluna, indice) => {
            const destino = tabelaLista.mapa[indice];
            const valor = String(linha[indice] || '').trim();
            if (!destino || !valor) return;

            if (destino === 'telefone') contato.telefone = apenasNumeros(valor);
            else if (destino === 'nome') contato.nome = valor;
            else if (destino === 'variavel') {
                // Guarda no formato { "1": "João", "2": "..." } — o mesmo
                // {{1}}/{{2}} do template, sem virar atributo da Wati.
                const informada = (tabelaLista.variaveis && tabelaLista.variaveis[indice]) || '';
                const variavel = normalizarChave(informada || chaveVariavelColuna(coluna));
                if (!variavel) return;

                contato.variaveis[variavel] = valor;
                if (variavel === 'nome' && !contato.nome) contato.nome = valor;
            } else if (destino === 'custom') {
                const atributo = normalizarChave(tabelaLista.custom[indice]);
                if (atributo) contato.atributos[atributo] = valor;
            } else {
                contato.atributos[destino] = valor;
            }
        });

        if (contato.telefone.length < 10 || vistos.has(contato.telefone)) return;
        vistos.add(contato.telefone);
        contatos.push(contato);
    });

    return contatos;
}

function atualizarResumoLista() {
    const resumo = $('lista-resumo');
    if (!resumo) return;

    const contatos = montarContatosDaLista();
    const atributos = new Set();
    const variaveis = new Set();

    contatos.forEach((contato) => {
        Object.keys(contato.atributos).forEach((nome) => atributos.add(nome));
        Object.keys(contato.variaveis || {}).forEach((nome) => variaveis.add(nome));
    });

    const listaAtributos = Array.from(atributos);
    const textoAtributos = listaAtributos.length
        ? ' · atributos: ' + listaAtributos.slice(0, 6).join(', ') + (listaAtributos.length > 6 ? '…' : '')
        : '';

    // Mostra {{1}}, {{2}}... com quantos contatos têm valor em cada variável.
    const listaVariaveis = Array.from(variaveis);
    const textoVariaveis = listaVariaveis.length
        ? ' · variáveis: ' + listaVariaveis.map((nome) => {
            const preenchidos = contatos.filter((contato) => contato.variaveis && contato.variaveis[nome]).length;
            return '{{' + nome + '}} (' + preenchidos + ')';
        }).join(', ')
        : '';

    resumo.innerHTML = '<strong>' + contatos.length + '</strong> contato(s) válido(s) de ' +
        (tabelaLista ? tabelaLista.linhas.length : 0) + ' linha(s)' + escaparHtml(textoAtributos + textoVariaveis) +
        (contatos.length ? '' : ' — escolha a coluna do telefone.');
}

/* Confere os telefones mapeados na API (/api/telefones/verificar) e troca a
   célula pelo número completo: 55 + DDD + número (com o 9º dígito quando é
   celular antigo). Inválidos ficam como estão e só entram na contagem. */
async function verificarNumerosLista() {
    if (!tabelaLista) { toast('Clique em "Analisar colunas" antes de verificar.', 'erro'); return; }

    const indice = tabelaLista.mapa.indexOf('telefone');
    if (indice < 0) { toast('Escolha a coluna do telefone antes de verificar.', 'erro'); return; }

    const telefones = tabelaLista.linhas.map((linha) => apenasNumeros(linha[indice]));
    if (!telefones.some(Boolean)) { toast('Nenhum telefone para verificar.', 'erro'); return; }

    const botao = document.querySelector('button[onclick="verificarNumerosLista()"]');
    if (botao) botao.disabled = true;

    const progresso = $('lista-progresso');
    if (progresso) progresso.textContent = 'Verificando ' + telefones.length + ' telefone(s)...';

    try {
        const resposta = await fetch('/api/telefones/verificar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ telefones })
        });

        const retorno = await resposta.json().catch(() => ({}));
        if (!resposta.ok || !retorno.success) throw new Error(retorno.message || ('HTTP ' + resposta.status));

        let completados = 0;
        (retorno.resultados || []).forEach((item, posicao) => {
            if (!item.valido) return;
            if (item.status === 'completado') completados += 1;
            if (tabelaLista.linhas[posicao]) tabelaLista.linhas[posicao][indice] = item.wati;
        });

        const resumo = retorno.resumo || {};
        const validos = (resumo.total || 0) - (resumo.invalidos || 0);

        atualizarResumoLista();

        const partes = [
            'Números verificados: ' + validos + ' válido(s)',
            completados + ' completado(s) com 9º dígito/DDI',
            (resumo.invalidos || 0) + ' inválido(s)'
        ];

        if (progresso) progresso.textContent = partes.join(' · ') + '.';
        toast(partes.join(' · '), resumo.invalidos ? 'erro' : undefined);
    } catch (erro) {
        if (progresso) progresso.textContent = erro.message || 'Não foi possível verificar os números.';
        toast(erro.message || 'Não foi possível verificar os números.', 'erro');
    } finally {
        if (botao) botao.disabled = false;
    }
}

/* ---------------------------------------------------------
   TELEFONES COLETADOS NA CONSULTA DE CNPJ
   Ficam prontos para copiar ou levar para a importação.
   --------------------------------------------------------- */
let telefonesColetados = [];


/* ---------------------------------------------------------
   VERIFICAÇÃO SPYHUB (CPF x 4 finais do telefone)
   Fluxo: cola/seleciona a lista -> POST /api/spyhub/verificar
   -> fila no servidor consulta o app.spyhub.io -> acompanha o
   job por polling e separa aprovados/reprovados.
   --------------------------------------------------------- */
let spyhubJob = null;
let spyhubTimer = null;
let spyhubSituacao = {
    conhecido: false,
    navegador: null,
    credenciais: null,
    headless: false,
    modulo: '',
    cota: ''
};

function pararAcompanhamentoSpyhub() {
    if (spyhubTimer) {
        clearTimeout(spyhubTimer);
        spyhubTimer = null;
    }
}

function horaCurtaSpyhub(quando) {
    const texto = String(quando || '');
    if (texto.length >= 19) return texto.slice(11, 19);

    return new Date().toLocaleTimeString('pt-BR');
}

function setLogSpyhub(mensagem, tipo) {
    const caixa = $('spyhub-log');
    if (!caixa) return;

    caixa.innerHTML = '<span class="spyhub-linha ' + escaparHtml(tipo || 'info') + '">'
        + escaparHtml(mensagem) + '</span>';
}

async function verificarSpyhubStatus(forcar) {
    if (spyhubSituacao.conhecido && !forcar) return spyhubSituacao;

    try {
        const resposta = await fetch('/api/spyhub/status');
        if (!resposta.ok) {
            const falhaHttp = new Error('status ' + resposta.status);
            falhaHttp.statusHttp = resposta.status;
            throw falhaHttp;
        }

        const dados = await resposta.json();
        spyhubSituacao = {
            conhecido: true,
            navegador: dados.navegador === true,
            credenciais: dados.credenciais === true,
            headless: Boolean(dados.headless),
            ocupado: Boolean(dados.ocupado),
            motivo: String(dados.motivo || ''),
            modulo: String(dados.moduloAtivo || ''),
            cota: String(dados.moduloQuota || ''),
            sessaoExpirada: false
        };
    } catch (falha) {
        /* 401 aqui é sessão vencida, não falta de Chrome: a tela precisa dizer a verdade. */
        spyhubSituacao = {
            conhecido: true,
            navegador: false,
            credenciais: false,
            headless: false,
            ocupado: false,
            motivo: '',
            modulo: '',
            cota: '',
            sessaoExpirada: (falha && falha.statusHttp === 401)
        };
    }

    renderizarStatusSpyhub();
    return spyhubSituacao;
}

function renderizarStatusSpyhub() {
    const alvo = $('spyhub-status');
    const aviso = $('spyhub-aviso');
    const botao = $('btn-spyhub-executar');
    if (!alvo) return;

    const navegador = spyhubSituacao.navegador;
    const credenciais = spyhubSituacao.credenciais;
    const sessaoExpirada = spyhubSituacao.sessaoExpirada === true;
    let texto = '';

    if (sessaoExpirada) {
        texto = '⚠ Sessão expirada: recarregue a página (Ctrl+F5) e entre de novo com a conta admin.';
    } else if (navegador === false) {
        texto = '⚠ Este servidor não tem Chrome: a verificação roda local pelo comando do node.';
    } else if (credenciais === false) {
        texto = '⚠ Configure SPYHUB_USUARIO e SPYHUB_SENHA no .env do servidor.';
    } else if (navegador === true) {
        texto = '✅ Chrome disponível' + (spyhubSituacao.headless ? ' (headless)' : ' (janela visível)') + '.'
            + (spyhubSituacao.modulo
                ? ' Módulo: ' + spyhubSituacao.modulo + (spyhubSituacao.cota ? ' (' + spyhubSituacao.cota + ')' : '') + '.'
                : '');
    }

    alvo.textContent = texto;

    if (aviso) {
        aviso.classList.toggle('oculto', !(sessaoExpirada || navegador === false));
        if (sessaoExpirada) {
            aviso.innerHTML = '<strong>Sessão expirada.</strong> <a href="/login">Entre de novo</a> e recarregue esta tela.';
        } else if (navegador === false) {
            aviso.innerHTML = '<strong>Sem Chrome neste servidor.</strong> No Render, o serviço precisa rodar como '
                + '<strong>Docker</strong> (Settings → Language/Runtime) para ter o Chromium. '
                + 'Enquanto isso, rode local: <code>node spyhub.js testar lista.txt</code>';
        }
    }

    /* O botão fica clicável de propósito: clicar mostra o motivo (toast) em vez de não fazer nada. */
    if (botao) {
        botao.disabled = false;
        botao.title = texto;
    }
}

function carregarArquivoSpyhub(input) {
    const arquivo = input && input.files && input.files[0];

    if (!arquivo) {
        toast('Nenhum arquivo selecionado.', 'erro');
        return;
    }

    if (arquivo.size > 2 * 1024 * 1024) {
        toast('Arquivo muito grande (limite de 2 MB).', 'erro');
        input.value = '';
        return;
    }

    const leitor = new FileReader();

    leitor.onload = () => {
        const caixa = $('spyhub-texto');
        if (caixa) caixa.value = String(leitor.result || '');
        toast('Arquivo carregado: ' + arquivo.name);
    };

    leitor.onerror = () => {
        toast('Não consegui ler o arquivo selecionado.', 'erro');
        input.value = '';
    };

    leitor.readAsText(arquivo, 'utf-8');
}

async function executarVerificacaoSpyhub() {
    const caixa = $('spyhub-texto');
    const texto = caixa ? caixa.value.trim() : '';

    if (!texto) {
        toast('Cole a lista bruta ou carregue um arquivo .txt/.csv.', 'erro');
        return;
    }

    const situacao = await verificarSpyhubStatus(true);

    if (situacao.sessaoExpirada) {
        renderizarStatusSpyhub();
        toast('Sessão expirada: recarregue a página e entre de novo.', 'erro');
        return;
    }

    if (situacao.navegador !== true) {
        renderizarStatusSpyhub();
        toast('Este servidor não tem Chrome (no Render, rode como Docker). Use o motor local.', 'erro');
        return;
    }

    if (situacao.credenciais !== true) {
        renderizarStatusSpyhub();
        toast('Faltam SPYHUB_USUARIO e SPYHUB_SENHA no servidor (Render → Environment).', 'erro');
        return;
    }

    pararAcompanhamentoSpyhub();
    spyhubJob = null;
    renderizarSpyhub(null);

    const botao = $('btn-spyhub-executar');
    const progresso = $('spyhub-progresso');
    if (botao) botao.disabled = true;
    if (progresso) progresso.textContent = 'Enviando a lista e montando a fila...';
    setLogSpyhub('Enviando a lista para o servidor...', 'info');

    try {
        const resposta = await fetch('/api/spyhub/verificar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ texto })
        });

        const retorno = await resposta.json().catch(() => ({}));

        if (!resposta.ok) {
            throw new Error(retorno.message || 'Falha ao iniciar a verificação.');
        }

        spyhubJob = {
            id: retorno.jobId,
            status: 'rodando',
            total: retorno.total,
            feitos: 0,
            progresso: 0,
            aprovados: [],
            reprovados: [],
            log: []
        };

        setLogSpyhub('Fila criada com ' + retorno.total + ' registro(s)'
            + (retorno.ignoradosTotal ? ' (' + retorno.ignoradosTotal + ' ignorado(s))' : '') + '.', 'info');

        if (progresso) progresso.textContent = 'Verificando ' + retorno.total + ' registro(s)...';
        acompanharSpyhub();
    } catch (falha) {
        setLogSpyhub(falha.message, 'erro');
        if (progresso) progresso.textContent = '';
        if (botao) botao.disabled = false;
        toast(falha.message, 'erro');
    }
}

async function acompanharSpyhub() {
    if (!spyhubJob || !spyhubJob.id) return;

    const progresso = $('spyhub-progresso');
    const botao = $('btn-spyhub-executar');

    try {
        const resposta = await fetch('/api/spyhub/jobs/' + encodeURIComponent(spyhubJob.id));
        const job = await resposta.json().catch(() => ({}));

        if (resposta.status === 404) {
            throw new Error('O servidor reiniciou e esta verificação foi perdida. Rode de novo.');
        }

        if (!resposta.ok) {
            throw new Error(job.message || 'Falha ao ler o progresso da verificação.');
        }

        spyhubJob = job;
        renderizarSpyhub(job);
    } catch (falha) {
        setLogSpyhub(falha.message, 'erro');
        if (progresso) progresso.textContent = 'Interrompido.';
        if (botao) botao.disabled = false;
        toast(falha.message, 'erro');
        return;
    }

    if (spyhubJob.status === 'rodando') {
        spyhubTimer = setTimeout(acompanharSpyhub, 1500);
        return;
    }

    if (botao) botao.disabled = false;

    if (spyhubJob.status === 'concluido') {
        toast('Verificação concluída: ' + spyhubJob.aprovados.length + ' aprovado(s), '
            + spyhubJob.reprovados.length + ' reprovado(s).');
    }
}

function renderizarSpyhub(job) {
    const log = $('spyhub-log');
    const resumo = $('spyhub-resumo');
    const corpo = $('tabela-spyhub-aprovados');
    const reprovados = $('lista-spyhub-reprovados');
    const progresso = $('spyhub-progresso');

    if (!job) {
        if (log) log.textContent = 'Aguardando a execução...';
        if (resumo) resumo.innerHTML = '';
        if (corpo) corpo.innerHTML = '<tr><td colspan="7" class="vazio">Nenhum aprovado ainda.</td></tr>';
        if (reprovados) reprovados.innerHTML = '<p class="mapa-ajuda">Nenhum reprovado.</p>';
        if (progresso) progresso.textContent = '';
        return;
    }

    const aprovados = Array.isArray(job.aprovados) ? job.aprovados : [];
    const recusados = Array.isArray(job.reprovados) ? job.reprovados : [];

    if (log) {
        const linhas = (job.log || []).map((linha) => '<span class="spyhub-linha ' + escaparHtml(linha.tipo || 'info') + '">'
            + escaparHtml('[' + horaCurtaSpyhub(linha.quando) + '] ' + (linha.mensagem || '')) + '</span>');

        log.innerHTML = linhas.join('') || '<span class="spyhub-linha info">Sem mensagens ainda.</span>';
        log.scrollTop = log.scrollHeight;
    }

    if (resumo) {
        resumo.innerHTML =
            '<div class="validar-card ok"><strong>' + aprovados.length + '</strong><span>Aprovados</span></div>'
            + '<div class="validar-card invalido"><strong>' + recusados.length + '</strong><span>Reprovados</span></div>'
            + '<div class="validar-card"><strong>' + (job.feitos || 0) + '/' + (job.total || 0) + '</strong><span>Processados</span></div>';
    }

    if (progresso) {
        const estado = job.status === 'concluido' ? ' — concluído'
            : job.status === 'erro' ? ' — interrompido: ' + (job.erro || 'erro')
                : job.status === 'cancelado' ? ' — cancelado' : '';

        progresso.textContent = (job.feitos || 0) + '/' + (job.total || 0) + ' (' + (job.progresso || 0) + '%)' + estado;
    }

    if (corpo) {
        corpo.innerHTML = aprovados.length
            ? aprovados.map((item) => '<tr>'
                + '<td>' + escaparHtml(item.cnpjFormatado || item.cnpj || '') + '</td>'
                + '<td>' + escaparHtml(item.cpfFormatado || item.cpf || '') + '</td>'
                + '<td>' + escaparHtml(item.nome || '') + '</td>'
                + '<td>' + escaparHtml(item.razaoSocial || '') + '</td>'
                + '<td>' + escaparHtml(item.nomeFantasia || '') + '</td>'
                + '<td>' + escaparHtml(item.telefoneDesmascarado || item.telefoneEncontrado || item.telefone || '') + '</td>'
                + '<td>' + escaparHtml(item.endereco || '') + '</td>'
                + '</tr>').join('')
            : '<tr><td colspan="7" class="vazio">Nenhum aprovado ainda.</td></tr>';
    }

    if (reprovados) {
        reprovados.innerHTML = recusados.length
            ? recusados.map((item) => '<details class="spyhub-ficha">'
                + '<summary>' + escaparHtml(item.cpfFormatado || item.cpf || 'sem CPF')
                + ' · final ' + escaparHtml((item.finais || []).join('/') || '-')
                + (item.razaoSocial || item.nomeFantasia ? ' · ' + escaparHtml(item.razaoSocial || item.nomeFantasia) : '')
                + ' · <em>' + escaparHtml(item.motivo || 'não encontrado') + '</em></summary>'
                + (item.retorno ? '<p class="mapa-ajuda spyhub-retorno">Retorno do site: '
                    + escaparHtml(item.retorno) + '</p>' : '')
                + '<pre>' + escaparHtml(item.ficha || '') + '</pre></details>').join('')
            : '<p class="mapa-ajuda">Nenhum reprovado.</p>';
    }
}

async function baixarSpyhubJob(caminho, extensao, rotulo) {
    if (!spyhubJob || !spyhubJob.id) {
        toast('Rode uma verificação antes de exportar.', 'erro');
        return;
    }

    try {
        const resposta = await fetch('/api/spyhub/jobs/' + encodeURIComponent(spyhubJob.id) + caminho);

        if (!resposta.ok) {
            const retorno = await resposta.json().catch(() => ({}));
            throw new Error(retorno.message || 'Falha ao exportar o arquivo.');
        }

        const blob = await resposta.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const carimbo = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');

        link.href = url;
        link.download = 'spyhub-' + rotulo + '-' + carimbo + '.' + extensao;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        toast('Exportação gerada.');
    } catch (falha) {
        toast(falha.message, 'erro');
    }
}

function baixarSpyhubAprovados() {
    return baixarSpyhubJob('/aprovados.csv', 'csv', 'aprovados');
}

function baixarSpyhubReprovados() {
    return baixarSpyhubJob('/reprovados.txt', 'txt', 'reprovados');
}

function limparSpyhub() {
    pararAcompanhamentoSpyhub();
    spyhubJob = null;

    const texto = $('spyhub-texto');
    if (texto) texto.value = '';

    const arquivo = $('spyhub-arquivo');
    if (arquivo) arquivo.value = '';

    renderizarSpyhub(null);

    const aviso = $('spyhub-aviso');
    if (aviso) aviso.classList.add('oculto');

    verificarSpyhubStatus(true);
}

/* ---------------------------------------------------------
   TELEFONES COLETADOS (via consulta de CNPJ)
   --------------------------------------------------------- */
function renderizarColetados() {
    const alvo = $('coletados-lista');
    if (!alvo) return;

    if (!telefonesColetados.length) {
        alvo.textContent = 'Nenhum telefone coletado ainda.';
        return;
    }

    alvo.textContent = telefonesColetados.join('  |  ');
}

async function copiarColetados() {
    if (!telefonesColetados.length) { toast('Nenhum telefone coletado.', 'erro'); return; }

    const texto = telefonesColetados.join('\n');

    try {
        await navigator.clipboard.writeText(texto);
        toast(telefonesColetados.length + ' telefone(s) copiado(s).');
    } catch (falha) {
        const area = document.createElement('textarea');
        area.value = texto;
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        document.body.removeChild(area);
        toast(telefonesColetados.length + ' telefone(s) copiado(s).');
    }
}

function usarColetadosNaLista() {
    if (!telefonesColetados.length) { toast('Nenhum telefone coletado para importar.', 'erro'); return; }

    const caixa = $('lista-texto');
    if (caixa) caixa.value = ['telefone'].concat(telefonesColetados).join('\n');

    irPara('listas');
    analisarLista();
    abrirImportacaoLista();
    toast(telefonesColetados.length + ' telefone(s) levado(s) para a importação de listas.');
}

function limparColetados() {
    telefonesColetados = [];
    renderizarColetados();
    toast('Coletados limpos.');
}

function adicionarColetado(wati, formatado) {
    if (!wati) { toast('Telefone não reconhecido como número do Brasil.', 'erro'); return; }

    if (!telefonesColetados.includes(wati)) {
        telefonesColetados.push(wati);
        renderizarColetados();
        toast('+' + (formatado || wati) + ' coletado.');
    } else {
        toast('Esse telefone já está na lista de coletados.', 'erro');
    }
}

/* ---------------------------------------------------------
   CONSULTA DE CNPJ (dados públicos da empresa)
   Puxa razão social, situação, endereço, telefone e e-mail da
   empresa na base pública da Receita (BrasilAPI/Minha Receita).
   O servidor descarta o CPF do sócio: o painel recebe só o que
   é da empresa. Nada é gravado no banco.
   --------------------------------------------------------- */
let consultaCnpj = [];

/* Limpa a consulta de CNPJ: caixa de texto, progresso e tabela de resultado. */
function limparConsultaCnpj() {
    const texto = $('cnpj-texto');
    if (texto) texto.value = '';

    const progresso = $('cnpj-progresso');
    if (progresso) progresso.textContent = '';

    consultaCnpj = [];
    renderizarCnpjValidacao();
}

async function consultarCnpjsValidacao() {
    const caixa = $('cnpj-texto');
    const progresso = $('cnpj-progresso');
    const botao = document.querySelector('button[onclick="consultarCnpjsValidacao()"]');

    const linhas = String(caixa ? caixa.value : '')
        .split(/[\r\n,;]+/)
        .map((linha) => linha.trim())
        .filter(Boolean);

    if (!linhas.length) { toast('Cole pelo menos um CNPJ para consultar.', 'erro'); return; }

    const unicos = Array.from(new Set(linhas.map((linha) => apenasNumeros(linha)).filter(Boolean)));
    if (!unicos.length) { toast('Nenhum CNPJ digitado.', 'erro'); return; }
    if (unicos.length > 20) {
        toast('Consulte no máximo 20 CNPJs por vez (você colou ' + unicos.length + ').', 'erro');
        return;
    }

    if (botao) botao.disabled = true;
    if (progresso) progresso.textContent = 'Consultando ' + unicos.length + ' CNPJ(s) na base pública...';

    try {
        const resposta = await fetch('/api/cnpj/consultar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cnpjs: unicos })
        });

        const retorno = await resposta.json().catch(() => ({}));
        if (!resposta.ok || !retorno.success) throw new Error(retorno.message || ('HTTP ' + resposta.status));

        consultaCnpj = retorno.resultados || [];
        renderizarCnpjValidacao();

        const resumo = retorno.resumo || {};
        const partes = [(resumo.ok || 0) + ' empresa(s) encontrada(s)'];
        if (resumo.comTelefone) partes.push(resumo.comTelefone + ' com telefone');

        const problemas = (resumo.naoEncontrados || 0) + (resumo.invalidos || 0) + (resumo.erros || 0);
        if (problemas) partes.push(problemas + ' sem retorno');

        if (progresso) progresso.textContent = partes.join(' · ') + '.';
        toast(partes.join(' · '), problemas ? 'erro' : undefined);
    } catch (erro) {
        if (progresso) progresso.textContent = erro.message || 'Não foi possível consultar os CNPJs.';
        toast(erro.message || 'Não foi possível consultar os CNPJs.', 'erro');
    } finally {
        if (botao) botao.disabled = false;
    }
}

function renderizarCnpjValidacao() {
    const corpo = $('tabela-cnpj');
    if (!corpo) return;

    if (!consultaCnpj.length) {
        corpo.innerHTML = '<tr><td colspan="6" class="vazio">Cole um CNPJ e clique em “Consultar CNPJ”.</td></tr>';
        return;
    }

    corpo.innerHTML = consultaCnpj.map((item, indice) => {
        if (item.status !== 'ok') {
            const etiqueta = item.status === 'invalido'
                ? 'CNPJ inválido'
                : (item.status === 'nao_encontrado' ? 'não encontrado' : 'falha na consulta');

            return '<tr>' +
                '<td>' + escaparHtml(item.original || item.cnpj || '-') + '</td>' +
                '<td colspan="4"><span class="status-badge status-nao-quis">' + etiqueta + '</span> ' +
                    escaparHtml(item.message || '') + '</td>' +
                '<td>-</td>' +
                '</tr>';
        }

        const telefones = item.telefones || [];
        const celulasTelefone = telefones.length
            ? telefones.map((telefone, posicao) => (telefone.wati
                ? '<button class="btn-mini" type="button" onclick="usarTelefoneCnpj(' + indice + ', ' + posicao + ')">↪ ' +
                    escaparHtml(telefone.formatado) + '</button>'
                : '<small>' + escaparHtml(telefone.formatado || telefone.numero) + ' (formato não reconhecido)</small>'
            )).join('<br>')
            : '<small>sem telefone publicado</small>';

        const detalhes = [
            item.endereco || '',
            item.cnaeDescricao ? 'CNAE ' + item.cnae + ' — ' + item.cnaeDescricao : ''
        ].filter(Boolean).map((texto) => '<br><small>' + escaparHtml(texto) + '</small>').join('');

        const temTelefone = telefones.some((telefone) => telefone.wati);

        return '<tr>' +
            '<td>' + escaparHtml(item.cnpjFormatado || item.cnpj || '-') +
                (item.fonte ? '<br><small>' + escaparHtml(item.fonte) + (item.cache ? ' · cache' : '') + '</small>' : '') +
                '</td>' +
            '<td><strong>' + escaparHtml(item.razaoSocial || '-') + '</strong>' +
                (item.nomeFantasia ? '<br><small>' + escaparHtml(item.nomeFantasia) + '</small>' : '') +
                detalhes + '</td>' +
            '<td>' + escaparHtml(item.situacao || '-') +
                (item.dataSituacao ? '<br><small>' + escaparHtml(item.dataSituacao) + '</small>' : '') + '</td>' +
            '<td>' + celulasTelefone + '</td>' +
            '<td>' + (item.email ? escaparHtml(item.email) : '-') + '</td>' +
            '<td>' + (temTelefone
                ? '<button class="btn-mini" type="button" onclick="usarTodosTelefonesCnpj(' + indice + ')">↪ Todos</button>'
                : '-') + '</td>' +
            '</tr>';
    }).join('');
}

function usarTelefoneCnpj(indice, posicao) {
    const empresa = consultaCnpj[indice];
    const telefone = empresa && empresa.telefones ? empresa.telefones[posicao] : null;

    if (!telefone || !telefone.wati) { toast('Telefone da empresa não reconhecido como número do Brasil.', 'erro'); return; }

    adicionarColetado(telefone.wati, telefone.formatado);
}

function usarTodosTelefonesCnpj(indice) {
    const empresa = consultaCnpj[indice];
    const watis = ((empresa && empresa.telefones) || [])
        .map((telefone) => telefone.wati)
        .filter(Boolean);

    if (!watis.length) { toast('Nenhum telefone publicado para essa empresa.', 'erro'); return; }

    watis.forEach((wati) => {
        if (!telefonesColetados.includes(wati)) telefonesColetados.push(wati);
    });

    renderizarColetados();
    toast(watis.length + ' telefone(s) da empresa coletado(s).');
}

/* Baixa as empresas consultadas em .csv (só campos da empresa). */
function baixarCnpjValidacao() {
    const empresas = consultaCnpj.filter((item) => item.status === 'ok');
    if (!empresas.length) { toast('Consulte pelo menos um CNPJ antes de baixar.', 'erro'); return; }

    const linhas = ['cnpj;razao_social;nome_fantasia;situacao;cnae;endereco;telefones;email'];

    empresas.forEach((item) => {
        const telefones = (item.telefones || [])
            .map((telefone) => telefone.wati || telefone.numero)
            .join(' ');

        linhas.push([
            item.cnpjFormatado || item.cnpj,
            item.razaoSocial,
            item.nomeFantasia,
            item.situacao,
            (item.cnae + ' ' + item.cnaeDescricao).trim(),
            item.endereco,
            telefones,
            item.email
        ].map((valor) => String(valor == null ? '' : valor).replace(/;/g, ',')).join(';'));
    });

    const blob = new Blob(['﻿' + linhas.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const carimbo = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');

    link.href = url;
    link.download = 'cnpj-' + carimbo + '.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    toast(empresas.length + ' empresa(s) no .csv.');
}


async function salvarLista() {
    const campoNome = $('lista-nome');
    const nome = (campoNome ? campoNome.value : '').trim();

    if (!tabelaLista) { toast('Clique em "Analisar colunas" antes de importar.', 'erro'); return; }
    if (!nome) { toast('Informe um nome para a lista.', 'erro'); return; }

    const contatos = montarContatosDaLista();
    if (!contatos.length) { toast('Nenhum telefone válido encontrado.', 'erro'); return; }

    const botao = document.querySelector('button[onclick="salvarLista()"]');
    if (botao) botao.disabled = true;

    const progresso = $('lista-progresso');
    const mostrarProgresso = (texto) => { if (progresso) progresso.textContent = texto; };

    try {
        mostrarProgresso('Gravando a lista...');

        const resposta = await fetch('/api/listas', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ nome, contatos })
        });

        const retorno = await resposta.json().catch(() => ({}));
        if (!resposta.ok || !retorno.success) throw new Error(retorno.message || ('HTTP ' + resposta.status));

        gravarMapaMemoria();

        const querWati = $('lista-enviar-wati') ? $('lista-enviar-wati').checked : false;
        let enviadosWati = null;
        let falhasWati = 0;
        let primeiroErroWati = '';

        if (querWati) {
            const tamanhoLote = 20;
            enviadosWati = 0;

            for (let inicio = 0; inicio < contatos.length; inicio += tamanhoLote) {
                const lote = contatos.slice(inicio, inicio + tamanhoLote);
                mostrarProgresso('Enviando para a Wati: ' + Math.min(inicio + tamanhoLote, contatos.length) + ' de ' + contatos.length + '...');

                const envio = await fetch('/api/wati/contatos', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ contatos: lote })
                });

                const resultado = await envio.json().catch(() => ({}));
                if (!envio.ok) throw new Error(resultado.message || ('HTTP ' + envio.status));

                enviadosWati += Number(resultado.enviados) || 0;
                falhasWati += Number(resultado.falhas) || 0;

                if (!primeiroErroWati && Array.isArray(resultado.resultados)) {
                    const comErro = resultado.resultados.find((item) => !item.ok && item.message);
                    if (comErro) primeiroErroWati = comErro.message;
                }
            }
        }

        const partes = ['Lista "' + nome + '" importada com ' + retorno.total + ' contato(s)'];

        if (retorno.novos || retorno.atualizados) {
            partes.push((retorno.novos || 0) + ' novo(s), ' + (retorno.atualizados || 0) + ' atualizado(s)');
        }
        if (enviadosWati !== null) {
            partes.push(falhasWati
                ? enviadosWati + ' na Wati, ' + falhasWati + ' com falha'
                : enviadosWati + ' enviado(s) para a Wati com atributos');
        }

        mostrarProgresso(partes.join(' · '));
        toast(partes.join(' · '), falhasWati ? 'erro' : undefined);

        if (falhasWati && primeiroErroWati) console.warn('Wati:', primeiroErroWati);

        if (campoNome) campoNome.value = '';
        const campoTexto = $('lista-texto');
        if (campoTexto) campoTexto.value = '';

        const arquivo = $('lista-arquivo');
        if (arquivo) arquivo.value = '';

        tabelaLista = null;
        const painel = $('lista-mapeamento');
        if (painel) painel.classList.add('oculto');

        carregarListas();
        carregarDashboard();
    } catch (erro) {
        console.error('Erro ao salvar lista:', erro);
        mostrarProgresso(erro.message || 'Não foi possível salvar a lista.');
        toast(erro.message || 'Não foi possível salvar a lista.', 'erro');
    } finally {
        if (botao) botao.disabled = false;
    }
}

async function carregarListas() {
    const corpo = $('tabela-listas');
    if (!corpo) return;

    try {
        const resposta = await fetch('/api/listas');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const listas = await resposta.json();
        corpo.innerHTML = '';

        if (!listas.length) {
            corpo.innerHTML = '<tr><td colspan="4" class="vazio">Nenhuma lista importada ainda.</td></tr>';
            return;
        }

        listas.forEach((lista) => {
            const linha = document.createElement('tr');
            linha.innerHTML = `
                <td>${escaparHtml(lista.nome || '-')}</td>
                <td>${escaparHtml(lista.total || 0)}</td>
                <td>${escaparHtml(formatarData(lista.criado_em) || '-')}</td>
                <td><button class="btn-mini danger" title="Excluir lista">🗑️</button></td>
            `;

            const botao = linha.querySelector('button');
            if (botao) botao.onclick = () => excluirLista(lista.id, lista.nome);

            corpo.appendChild(linha);
        });
    } catch (erro) {
        console.error('Erro ao carregar listas:', erro);
        corpo.innerHTML = '<tr><td colspan="4" class="vazio">Erro ao buscar listas no servidor.</td></tr>';
    }
}

async function excluirLista(id, nome) {
    if (!confirm('Excluir a lista "' + (nome || id) + '"?')) return;

    try {
        const resposta = await fetch('/api/listas/' + encodeURIComponent(id), { method: 'DELETE' });
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        toast('Lista excluída.');
        carregarListas();
        carregarDashboard();
    } catch (erro) {
        console.error('Erro ao excluir lista:', erro);
        toast('Não foi possível excluir a lista.', 'erro');
    }
}


/* =========================================================
   PARTE 9 - SOM, NOTIFICAÇÕES E MUDO
   ========================================================= */

function tocarSom() {
    if (!somAtivo || mudoAtivo) return;

    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;

        audioCtx = audioCtx || new AudioCtx();
        const osc = audioCtx.createOscillator();
        const ganho = audioCtx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, audioCtx.currentTime);
        osc.frequency.setValueAtTime(1180, audioCtx.currentTime + 0.12);

        ganho.gain.setValueAtTime(0.0001, audioCtx.currentTime);
        ganho.gain.exponentialRampToValueAtTime(0.18, audioCtx.currentTime + 0.02);
        ganho.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.35);

        osc.connect(ganho);
        ganho.connect(audioCtx.destination);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.4);
    } catch (erro) { /* navegador sem suporte a áudio */ }
}

function atualizarBotoesAudio() {
    const botaoSom = $('btn-som');
    if (botaoSom) {
        botaoSom.textContent = somAtivo ? '🔊' : '🔇';
        botaoSom.title = somAtivo ? 'Som de novas mensagens (ligado)' : 'Som de novas mensagens (desligado)';
    }

    const botaoNotif = $('btn-notif');
    if (botaoNotif) {
        botaoNotif.textContent = notificacoesAtivas ? '🔔' : '🔕';
        botaoNotif.title = notificacoesAtivas ? 'Notificações de desktop (ligadas)' : 'Notificações de desktop (desligadas)';
    }

    const botaoMudo = $('btn-mudo');
    if (botaoMudo) {
        botaoMudo.textContent = mudoAtivo ? '🔕' : '🔔';
        botaoMudo.title = mudoAtivo ? 'Silenciado (clique para ativar)' : 'Silenciar tudo';
    }
}

function toggleSom() {
    somAtivo = !somAtivo;
    if (somAtivo) tocarSom();
    atualizarBotoesAudio();
    toast(somAtivo ? 'Som de novas mensagens ativado.' : 'Som de novas mensagens desativado.');
}

function toggleMudo() {
    mudoAtivo = !mudoAtivo;
    atualizarBotoesAudio();
    toast(mudoAtivo ? 'Silenciado: sem sons e sem notificações.' : 'Sons e notificações liberados.');
}

function toggleNotificacoes() {
    if (!('Notification' in window)) {
        toast('Este navegador não suporta notificações.', 'erro');
        return;
    }

    if (notificacoesAtivas) {
        notificacoesAtivas = false;
        atualizarBotoesAudio();
        toast('Notificações desativadas.');
        return;
    }

    Notification.requestPermission().then((permissao) => {
        notificacoesAtivas = permissao === 'granted';
        atualizarBotoesAudio();
        if (notificacoesAtivas) toast('Notificações de desktop ativadas.');
        else toast('Permissão de notificação negada.', 'erro');
    }).catch(() => toast('Não foi possível solicitar permissão.', 'erro'));
}

function notificarDesktop(titulo, texto) {
    if (!notificacoesAtivas || mudoAtivo) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;

    try { new Notification(titulo, { body: texto }); }
    catch (erro) { /* ignora falha de notificação */ }
}


/* =========================================================
   PARTE 10 - TEMPO REAL (SSE) E INICIALIZAÇÃO
   ========================================================= */

function atualizarIndicadorSSE(conectado) {
    const indicador = $('sse-status');
    if (!indicador) return;

    indicador.textContent = conectado ? '● online' : '● reconectando...';
    indicador.classList.toggle('sse-online', conectado);
    indicador.classList.toggle('sse-offline', !conectado);
}

function jaMostradaNaTela(texto) {
    const area = $('messages');
    if (!area) return false;

    const bolhas = area.querySelectorAll('.message p');
    const ultima = bolhas[bolhas.length - 1];
    return !!ultima && ultima.textContent === String(texto);
}

function conectarSSE() {
    if (typeof EventSource === 'undefined') return;

    if (sse) sse.close();
    sse = new EventSource('/api/eventos');

    sse.onopen = () => atualizarIndicadorSSE(true);
    sse.onerror = () => atualizarIndicadorSSE(false);

    sse.addEventListener('conectado', () => atualizarIndicadorSSE(true));

    sse.addEventListener('mensagem', (evento) => {
        let dados = {};
        try { dados = JSON.parse(evento.data || '{}'); } catch (erro) { return; }
        if (!dados.telefone) return;

        const ehConversaAtiva = clienteAtivo && clienteAtivo.telefone === dados.telefone;

        if (dados.direcao === 'recebida') {
            tocarSom();
            notificarDesktop(dados.nome || formatarTelefone(dados.telefone), dados.texto || 'Nova mensagem');
        }

        if (ehConversaAtiva) {
            // Imagem: recarrega o histórico para aparecer a foto (não só o texto).
            if (dados.midiaId) carregarMensagens(dados.telefone);
            else if (!jaMostradaNaTela(dados.texto)) adicionarMensagemNaTela(dados.direcao, dados.texto);
        }

        carregarConversas(true);
        carregarDashboard();
    });

    sse.addEventListener('status', () => {
        carregarConversas(true);
        carregarDashboard();

        const overlay = $('ficha-overlay');
        if (fichaTelefone && overlay && !overlay.classList.contains('oculto')) carregarFicha(fichaTelefone);
    });

    sse.addEventListener('ficha', () => {
        const overlay = $('ficha-overlay');
        if (fichaTelefone && overlay && !overlay.classList.contains('oculto')) carregarFicha(fichaTelefone);
    });

    sse.addEventListener('lista', () => {
        carregarListas();
        carregarDashboard();
    });

    sse.addEventListener('campanha', () => {
        const painel = $('view-campanhas');
        if (painel && !painel.classList.contains('oculto')) carregarCampanhas();
        carregarDashboard();
    });

    // Histórico apagado por outro administrador
    sse.addEventListener('conversas', () => {
        clienteAtivo = null;
        fichaTelefone = null;
        fecharFicha();
        limparChat();
        carregarConversas();
        carregarDashboard();
    });

    // Lead novo direcionado para um vendedor (campanhas)
    sse.addEventListener('clientes', () => {
        carregarDashboard();
    });

    // Qualquer evento novo da Wati recarrega a tela Atividade Wati
    sse.addEventListener('wati', () => {
        const painel = $('view-wati');
        if (painel && !painel.classList.contains('oculto')) carregarAtividadeWati();

        const inicio = $('view-inicio');
        if (inicio && !inicio.classList.contains('oculto')) carregarDashboard();
    });
}

function iniciarPainel() {
    carregarUsuario();
    carregarDashboard();
    atualizarBotoesAudio();
    ligarMenuAgrupado();
    conectarSSE();
    carregarTemplatesReabertura();
    iniciarPresencaPainel();

    const campoMensagem = $('message');
    if (campoMensagem) {
        campoMensagem.addEventListener('keypress', (evento) => {
            if (evento.key === 'Enter') {
                evento.preventDefault();
                enviarMensagem();
            }
        });
    }
}

/* =========================================================
   PARTE 11 - CANAIS (WhatsApp / Wati)
   ========================================================= */

function rotuloCanal(canal) {
    if (canal.modoDemo) return { chave: 'demo', texto: 'Modo demo' };
    if (canal.ativo) return { chave: 'conectado', texto: 'Configurado' };
    return { chave: 'pendente', texto: 'Pendente' };
}

function cartaoCanal(canal) {
    const rotulo = rotuloCanal(canal);

    return `
        <div class="screen-panel canal-card">
            <div class="canal-head">
                <span class="canal-icone">🛠️</span>
                <div class="canal-titulo">
                    <h3>${escaparHtml(canal.nome || 'Canal')}</h3>
                    <small>${escaparHtml(canal.provedor || '—')}</small>
                </div>
                <span class="canal-status ${rotulo.chave}">${rotulo.texto}</span>
            </div>

            <div class="canal-dados">
                <div class="info-group"><label>Número</label><p>${escaparHtml(canal.numero || '—')}</p></div>
                <div class="info-group"><label>Tenant</label><p>${escaparHtml(canal.tenant || '—')}</p></div>
                <div class="info-group"><label>Host</label><p>${escaparHtml(canal.host || '—')}</p></div>
                <div class="info-group"><label>Token</label><p>${escaparHtml(canal.token || '—')}</p></div>
            </div>
        </div>`;
}

async function carregarCanais() {
    const container = $('canais-lista');
    if (!container) return;

    try {
        const resposta = await fetch('/api/canais');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const canais = await resposta.json();
        if (!Array.isArray(canais) || !canais.length) {
            container.innerHTML = '<div class="screen-panel"><p class="vazio">Nenhum canal configurado.</p></div>';
            return;
        }

        container.innerHTML = canais.map(cartaoCanal).join('');
    } catch (erro) {
        container.innerHTML = '<div class="screen-panel"><p class="vazio">Não foi possível carregar o canal.</p></div>';
        toast('Erro ao carregar canais.', 'erro');
    }
}

async function testarCanal(botao) {
    const textoOriginal = botao ? botao.textContent : '';
    if (botao) { botao.disabled = true; botao.textContent = 'Testando...'; }

    try {
        const resposta = await fetch('/api/canais/testar', { method: 'POST' });
        let dados = {};
        try { dados = await resposta.json(); } catch (erro) { dados = {}; }

        if (resposta.ok && dados.ok) {
            const extra = dados.tempoMs ? ` (${dados.tempoMs} ms)` : '';
            toast((dados.message || 'Conexão OK.') + extra);
        } else {
            toast(dados.message || 'Falha ao testar a conexão.', 'erro');
        }

        carregarCanais();
    } catch (erro) {
        toast('Erro ao testar o canal.', 'erro');
    } finally {
        if (botao) { botao.disabled = false; botao.textContent = textoOriginal; }
    }
}

/* ---------------------------------------------------------
   WEBHOOK SEGURO (token na URL do webhook)
   --------------------------------------------------------- */
let webhookAtual = null;

function renderizarWebhook(dados) {
    const status = $('webhook-status');
    const campo = $('webhook-url');
    const dica = $('webhook-dica');
    const botao = $('webhook-toggle');
    const atividade = $('webhook-atividade');
    if (!status || !campo || !dica || !botao) return;

    webhookAtual = dados || null;

    if (!dados) {
        status.textContent = 'Não foi possível carregar o estado do webhook.';
        status.className = 'webhook-status erro';
        campo.value = '';
        dica.textContent = 'Atualize a página ou tente novamente em instantes.';
        if (atividade) atividade.textContent = '';
        botao.disabled = true;
        botao.textContent = 'Indisponível';
        return;
    }

    if (dados.ativo) {
        status.textContent = dados.viaAmbiente
            ? 'Token exigido (definido no Environment do Render).'
            : 'Token exigido — webhook protegido.';
        status.className = 'webhook-status ativo';
    } else if (dados.temSegredo) {
        status.textContent = 'Token ainda não exigido — qualquer origem consegue chamar o webhook.';
        status.className = 'webhook-status pendente';
    } else {
        status.textContent = 'Sem segredo disponível para proteger o webhook.';
        status.className = 'webhook-status erro';
    }

    campo.value = dados.url || (dados.viaAmbiente ? 'Segredo definido no Render — a URL é /webhook?token=SEU_WEBHOOK_SECRET' : '');
    dica.textContent = dados.aviso || '';

    if (atividade) {
        if (dados.ultimoEvento) {
            atividade.textContent = `Último evento recebido: ${dados.ultimoEvento.tipo}` +
                ` · ${formatarData(dados.ultimoEvento.criado_em)}` +
                (dados.eventosHoje ? ` · ${dados.eventosHoje} evento(s) hoje` : '');
        } else {
            atividade.textContent = 'Nenhum evento recebido ainda — confira se a URL acima está cadastrada como webhook na Wati.';
        }
    }

    if (dados.viaAmbiente) {
        botao.disabled = true;
        botao.textContent = 'Definido no Render';
    } else {
        botao.disabled = false;
        botao.textContent = dados.ativo ? 'Desativar exigência' : 'Ativar exigência do token';
    }
}

async function carregarWebhook() {
    try {
        const resposta = await fetch('/api/webhook');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);
        renderizarWebhook(await resposta.json());
    } catch (erro) {
        renderizarWebhook(null);
    }
}

async function alternarWebhook(botao) {
    if (!webhookAtual) return;

    const ativar = !webhookAtual.ativo;
    const textoOriginal = botao ? botao.textContent : '';
    if (botao) { botao.disabled = true; botao.textContent = ativar ? 'Ativando...' : 'Desativando...'; }

    try {
        const resposta = await fetch('/api/webhook/ativar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ativo: ativar })
        });

        let dados = {};
        try { dados = await resposta.json(); } catch (erro) { dados = {}; }
        if (!resposta.ok) throw new Error(dados.message || 'Falha ao alterar o webhook.');

        renderizarWebhook(dados);
        toast(ativar ? 'Token do webhook ativado.' : 'Token do webhook desativado.');
    } catch (erro) {
        toast(erro.message || 'Erro ao alterar o webhook.', 'erro');
        if (botao) { botao.disabled = false; botao.textContent = textoOriginal; }
        carregarWebhook();
    }
}

async function copiarWebhook() {
    const campo = $('webhook-url');
    const texto = campo ? String(campo.value || '').trim() : '';

    if (!texto) { toast('Nenhuma URL disponível para copiar.', 'erro'); return; }

    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(texto);
        } else {
            campo.select();
            document.execCommand('copy');
        }
        toast('URL copiada. Cole na Wati em Settings → Webhook.');
    } catch (erro) {
        console.error('Erro ao copiar URL do webhook:', erro);
        campo.select();
        toast('Selecione a URL e copie com Ctrl+C.', 'erro');
    }
}

/* =========================================================
   PARTE 12 - CAMPANHAS
   ========================================================= */

let filtroLogs = '';
let vendedoresDisponiveis = [];
let vendedoresCarregados = false;
let templatesCampanha = [];
let templatesCampanhaCarregados = false;
let atributosListaCampanha = [];
let mapaVariaveisCampanha = {};
let campanhasCache = [];
let filtroCampanhasAutor = '';
let filtroCampanhaId = '';          // campanha escolhida no select "Ver campanha"
let estatisticasWati = {};          // números oficiais da Wati por id de campanha
let estatisticasWatiEm = 0;         // quando a Wati respondeu (ms)

/* Troca entre texto livre e template aprovado (Wati) */
function alterarCanalCampanha() {
    const canal = (($('campanha-canal') || {}).value) || 'texto';
    const blocoTemplate = $('campanha-bloco-template');
    const blocoMensagem = $('campanha-bloco-mensagem');

    if (blocoTemplate) blocoTemplate.classList.toggle('oculto', canal !== 'template');
    if (blocoMensagem) blocoMensagem.classList.toggle('oculto', canal === 'template');

    if (canal === 'template') {
        carregarTemplatesCampanha();
        carregarAtributosListaCampanha();
    }
}

function chaveTemplate(template) {
    return template ? `${template.nome}|${template.idioma || ''}` : '';
}

function templateSelecionado() {
    const select = $('campanha-template');
    const indice = select ? parseInt(select.value, 10) : NaN;
    if (!Number.isInteger(indice) || indice < 0) return null;
    return templatesCampanha[indice] || null;
}

async function carregarTemplatesCampanha(forcar) {
    const select = $('campanha-template');
    const status = $('campanha-template-status');
    if (!select) return;

    if (templatesCampanhaCarregados && !forcar) return;

    const anterior = chaveTemplate(templateSelecionado());

    if (status) status.textContent = 'Consultando templates na Wati...';
    select.innerHTML = '<option value="">Carregando templates...</option>';

    try {
        const resposta = await fetch('/api/wati/templates' + (forcar ? '?atualizar=1' : ''));
        let dados = {};
        try { dados = await resposta.json(); } catch (erro) { dados = {}; }

        templatesCampanha = Array.isArray(dados.templates) ? dados.templates : [];
        templatesCampanhaCarregados = true;

        if (!templatesCampanha.length) {
            select.innerHTML = '<option value="">Nenhum template encontrado</option>';
            if (status) status.textContent = dados.aviso || 'A Wati não devolveu templates para esta conta.';
            renderizarParametrosTemplate();
            return;
        }

        const aprovados = templatesCampanha.filter((t) => t.aprovado);

        if (!aprovados.length) {
            select.innerHTML = '<option value="">Nenhum template aprovado</option>';
            if (status) {
                status.textContent = templatesCampanha.length + ' template(s) na conta, nenhum aprovado ainda.'
                    + (dados.demo ? ' · modo demo' : '');
            }
            renderizarParametrosTemplate();
            return;
        }

        // Só templates APPROVED podem ser disparados; o value é o índice na
        // lista completa, então nome + idioma ficam preservados.
        select.innerHTML = '<option value="">Selecione o template...</option>' + templatesCampanha.map((template, indice) => {
            if (!template.aprovado) return '';
            const idioma = template.idioma ? ' (' + template.idioma + ')' : '';
            return `<option value="${indice}">${escaparHtml(template.nome + idioma)}</option>`;
        }).join('');

        const indiceAnterior = templatesCampanha.findIndex((template) =>
            template.aprovado && chaveTemplate(template) === anterior
        );
        if (indiceAnterior >= 0) select.value = String(indiceAnterior);

        if (status) {
            status.textContent = aprovados.length + ' template(s) aprovado(s)' + (dados.demo ? ' · modo demo' : '') + '.';
        }
    } catch (erro) {
        templatesCampanha = [];
        templatesCampanhaCarregados = false;
        select.innerHTML = '<option value="">Erro ao carregar templates</option>';
        if (status) status.textContent = 'Não foi possível consultar os templates da Wati. ' + (erro.message || '');
    }

    renderizarParametrosTemplate();
}

async function carregarAtributosListaCampanha() {
    const listaId = (($('campanha-lista') || {}).value) || '';
    atributosListaCampanha = [];

    if (!listaId) {
        renderizarParametrosTemplate();
        return;
    }

    try {
        const resposta = await fetch('/api/listas/' + encodeURIComponent(listaId) + '/atributos');
        let dados = {};
        try { dados = await resposta.json(); } catch (erro) { dados = {}; }
        atributosListaCampanha = (resposta.ok && Array.isArray(dados.atributos)) ? dados.atributos : [];
    } catch (erro) {
        atributosListaCampanha = [];
    }

    renderizarParametrosTemplate();
}

/* Prévia com os valores já ligados: valor fixo aparece direto; atributo
   aparece entre « » porque muda de contato para contato. */
function montarPreviewTemplate(template) {
    const variaveis = Array.isArray(template.variaveis) ? template.variaveis : [];

    return String(template.corpo || '').replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (achado, bruto) => {
        let chave = String(bruto).trim();

        if (/^\d+$/.test(chave)) {
            const indice = parseInt(chave, 10) - 1;
            if (variaveis[indice]) chave = String(variaveis[indice]);
        }

        const estado = mapaVariaveisCampanha[chave];
        if (!estado || !estado.valor) return achado;
        if (estado.origem === 'fixo') return estado.valor;

        // Variável numérica vem da coluna {{n}} da lista.
        return /^\d+$/.test(estado.valor) ? `«{{${estado.valor}}}»` : `«${estado.valor}»`;
    });
}

function renderizarParametrosTemplate() {
    const caixa = $('campanha-parametros');
    if (!caixa) return;

    const template = templateSelecionado();
    const preview = $('campanha-template-preview');

    if (preview) {
        preview.classList.toggle('oculto', !template);
        preview.textContent = template
            ? (montarPreviewTemplate(template) || 'A Wati não devolveu o corpo deste template.')
            : '';
    }

    if (!template) {
        caixa.innerHTML = '<p class="mapa-ajuda">Escolha um template para ver as variáveis.</p>';
        return;
    }

    const variaveis = Array.isArray(template.variaveis) ? template.variaveis : [];

    if (!variaveis.length) {
        caixa.innerHTML = '<p class="mapa-ajuda">Este template não tem variáveis — é só criar a campanha.</p>';
        return;
    }

    caixa.innerHTML = variaveis.map((variavel) => {
        const chave = String(variavel);
        return `
            <div class="template-parametro" data-variavel="${escaparHtml(chave)}">
                <span class="template-variavel">{{${escaparHtml(chave)}}}</span>
                <select class="form-control" data-origem>
                    <option value="atributo">Atributo da lista</option>
                    <option value="fixo">Valor fixo</option>
                </select>
                <select class="form-control" data-atributo></select>
                <input class="form-control oculto" data-fixo type="text" placeholder="valor fixo">
                <input class="form-control oculto" data-padrao type="text"
                    placeholder="se o contato não tiver, usar (ex.: cliente)">
            </div>`;
    }).join('');

    Array.from(caixa.querySelectorAll('.template-parametro')).forEach((linha, indiceVariavel) => {
        const variavel = linha.dataset.variavel;
        const seletorOrigem = linha.querySelector('[data-origem]');
        const seletorAtributo = linha.querySelector('[data-atributo]');
        const campoFixo = linha.querySelector('[data-fixo]');
        const campoPadrao = linha.querySelector('[data-padrao]');
        const estado = mapaVariaveisCampanha[variavel] || {};

        // 1º procura atributo com o mesmo nome da variável ({{nome}} -> nome);
        // 2º usa a coluna {{1}}, {{2}}... na mesma posição do template.
        const sugestao = atributosListaCampanha.find((a) =>
            String(a.nome).toLowerCase() === variavel.toLowerCase()
        ) || atributosListaCampanha.find((a) =>
            a.tipo === 'variavel' && String(a.nome) === String(indiceVariavel + 1)
        );

        seletorAtributo.innerHTML = '<option value="">Escolha o atributo...</option>' + atributosListaCampanha.map((a) => {
            const rotulo = a.tipo === 'variavel' ? `{{${a.nome}}}` : a.nome;
            return `<option value="${escaparHtml(a.nome)}">${escaparHtml(rotulo)} (${Number(a.comValor) || 0})</option>`;
        }).join('');

        seletorOrigem.value = estado.origem || (atributosListaCampanha.length ? 'atributo' : 'fixo');
        seletorAtributo.value = estado.origem !== 'fixo' && estado.valor ? estado.valor : (sugestao ? sugestao.nome : '');
        campoFixo.value = estado.origem === 'fixo' ? (estado.valor || '') : '';
        campoPadrao.value = estado.padrao || '';

        function sincronizar() {
            const origem = seletorOrigem.value;
            seletorAtributo.classList.toggle('oculto', origem !== 'atributo');
            campoFixo.classList.toggle('oculto', origem !== 'fixo');
            campoPadrao.classList.toggle('oculto', origem !== 'atributo');

            mapaVariaveisCampanha[variavel] = {
                origem,
                valor: origem === 'fixo' ? campoFixo.value.trim() : seletorAtributo.value,
                padrao: origem === 'atributo' ? campoPadrao.value.trim() : ''
            };

            if (preview) preview.textContent = montarPreviewTemplate(template);
        }

        seletorOrigem.onchange = sincronizar;
        seletorAtributo.onchange = sincronizar;
        campoFixo.oninput = sincronizar;
        campoPadrao.oninput = sincronizar;
        sincronizar();
    });
}

async function carregarVendedoresCampanha() {
    const select = $('campanha-vendedor');

    try {
        const resposta = await fetch('/api/usuarios');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);
        const usuarios = await resposta.json();
        vendedoresDisponiveis = (Array.isArray(usuarios) ? usuarios : []).filter((u) => u.ativo !== false);
        vendedoresCarregados = true;

        if (select) {
            const atual = select.value;
            select.innerHTML = '<option value="">Todos (sem direcionamento)</option>' + vendedoresDisponiveis.map((u) =>
                `<option value="${escaparHtml(u.email)}">${escaparHtml(u.nome)}${u.role === 'admin' ? ' (admin)' : ''}</option>`
            ).join('');
            if (atual) select.value = atual;
        }
    } catch (erro) {
        if (select) select.innerHTML = '<option value="">Erro ao carregar vendedores</option>';
        console.error('Erro ao carregar vendedores:', erro);
    }

    return vendedoresDisponiveis;
}

function opcoesVendedor(selecionado) {
    const alvo = String(selecionado || '').toLowerCase();
    const existe = vendedoresDisponiveis.some((u) => String(u.email || '').toLowerCase() === alvo);
    const extra = alvo && !existe
        ? `<option value="${escaparHtml(selecionado)}" selected>${escaparHtml(selecionado)} (removido)</option>`
        : '';

    return '<option value="">Sem direcionamento</option>' + extra + vendedoresDisponiveis.map((u) => {
        const marcado = String(u.email || '').toLowerCase() === alvo ? ' selected' : '';
        return `<option value="${escaparHtml(u.email)}"${marcado}>${escaparHtml(u.nome)}</option>`;
    }).join('');
}

function rotuloStatusCampanha(status) {
    const mapa = {
        ativa: 'Em andamento',
        pausada: 'Pausada',
        concluida: 'Concluída',
        cancelada: 'Cancelada'
    };
    return mapa[status] || status || '—';
}

async function carregarListasCampanha() {
    const select = $('campanha-lista');
    if (!select) return;

    try {
        const resposta = await fetch('/api/listas');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const listas = await resposta.json();
        if (!Array.isArray(listas) || !listas.length) {
            select.innerHTML = '<option value="">Nenhuma lista importada</option>';
            carregarAtributosListaCampanha();
            return;
        }

        const anterior = select.value;
        select.innerHTML = '<option value="">Selecione a lista...</option>' + listas.map((lista) =>
            `<option value="${escaparHtml(lista.id)}">${escaparHtml(lista.nome)} (${Number(lista.total) || 0} contatos)</option>`
        ).join('');

        if (anterior) select.value = anterior;
        carregarAtributosListaCampanha();
    } catch (erro) {
        select.innerHTML = '<option value="">Erro ao carregar listas</option>';
    }
}

/* Quem enviou a campanha (autor). Campanhas antigas, criadas antes do campo
   existir, caem no vendedor para não ficarem sem dono na lista. */
function autorDaCampanha(campanha) {
    const dados = campanha || {};
    const email = String(dados.criado_por_email || dados.vendedor_email || '').trim();
    const nome = String(dados.criado_por_nome || dados.vendedor_nome || '').trim();
    return { email, nome: nome || email || 'Sem autor' };
}

/* Soma as estatísticas de envio das campanhas visíveis na tela. */
function resumoDasCampanhas(campanhas) {
    const soma = (campo) => (campanhas || []).reduce((total, item) => total + (Number(item[campo]) || 0), 0);
    return {
        campanhas: (campanhas || []).length,
        total: soma('total'),
        enviados: soma('enviados'),
        entregues: soma('entregues'),
        lidos: soma('lidos'),
        falhas: soma('falhas')
    };
}

/* Painel de cima: campanhas, enviados, entregues, lidos e falhas do filtro atual. */
function atualizarResumoCampanhas(campanhas) {
    const resumo = resumoDasCampanhas(campanhas);
    const escrever = (id, valor) => {
        const alvo = $(id);
        if (alvo) alvo.textContent = String(valor);
    };

    escrever('resumo-campanhas', resumo.campanhas);
    escrever('resumo-enviados', resumo.enviados);
    escrever('resumo-entregues', resumo.entregues);
    escrever('resumo-lidos', resumo.lidos);
    escrever('resumo-falhas', resumo.falhas);
}

/* Opções do filtro "Analisar envios de" (colaborador que enviou a campanha). */
function opcoesAutoresCampanhas() {
    const autores = new Map();

    campanhasCache.forEach((campanha) => {
        const autor = autorDaCampanha(campanha);
        const chave = autor.email.toLowerCase();
        const atual = autores.get(chave) || { email: autor.email, nome: autor.nome, total: 0 };
        atual.total += 1;
        autores.set(chave, atual);
    });

    const lista = Array.from(autores.values()).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));

    return '<option value="">Todos os colaboradores</option>' + lista.map((autor) => {
        const nome = autor.nome || autor.email || 'Sem autor';
        return `<option value="${escaparHtml(autor.email)}">${escaparHtml(nome + ' (' + autor.total + ')')}</option>`;
    }).join('');
}

/* Preenche o select de colaboradores mantendo quem já estava escolhido. */
function carregarAutoresCampanhas() {
    const select = $('filtro-campanhas-autor');
    if (!select) return;

    select.innerHTML = opcoesAutoresCampanhas();

    const alvo = String(filtroCampanhasAutor || '').trim().toLowerCase();
    const opcao = Array.from(select.options).find((item) => String(item.value).trim().toLowerCase() === alvo);
    filtroCampanhasAutor = opcao ? opcao.value : '';
    select.value = filtroCampanhasAutor;
}

/* Troca o colaborador analisado na lista de campanhas enviadas. */
function filtrarCampanhasPorAutor(email) {
    filtroCampanhasAutor = String(email || '').trim();
    filtroCampanhaId = '';   // o select de campanha passa a listar as desse colaborador
    carregarCampanhaFiltro();
    renderizarCampanhas();
}

/* Campanhas do colaborador escolhido (vazio = todas). */
function campanhasDoAutor() {
    const alvo = String(filtroCampanhasAutor || '').trim().toLowerCase();
    if (!alvo) return campanhasCache;

    return campanhasCache.filter((campanha) => autorDaCampanha(campanha).email.toLowerCase() === alvo);
}

/* Campanhas que estão na tela: autor escolhido + campanha escolhida. */
function campanhasVisiveis() {
    const campanhas = campanhasDoAutor();
    const alvo = String(filtroCampanhaId || '').trim();
    if (!alvo) return campanhas;

    return campanhas.filter((campanha) => String(campanha.id) === alvo);
}

/* Opções do select "Ver campanha": uma linha por campanha já enviada. */
function opcoesCampanhaFiltro() {
    const campanhas = campanhasDoAutor();

    const itens = campanhas.map((campanha) => {
        const nome = String(campanha.nome || 'Campanha');
        const enviados = Number(campanha.enviados) || 0;
        const total = Number(campanha.total) || 0;
        return `<option value="${escaparHtml(campanha.id)}">${escaparHtml(nome)} (${enviados}/${total})</option>`;
    }).join('');

    return `<option value="">Todas as campanhas (${campanhas.length})</option>` + itens;
}

/* Preenche o select de campanha mantendo a escolha quando ela ainda existe. */
function carregarCampanhaFiltro() {
    const select = $('filtro-campanha-id');
    if (!select) return;

    select.innerHTML = opcoesCampanhaFiltro();

    const alvo = String(filtroCampanhaId || '').trim();
    const opcao = Array.from(select.options).find((item) => String(item.value) === alvo);
    filtroCampanhaId = opcao ? opcao.value : '';
    select.value = filtroCampanhaId;
    select.disabled = !campanhasDoAutor().length;
}

/* Escolhe uma campanha para analisar sozinha ('' = todas). */
function filtrarCampanhaPorId(id) {
    filtroCampanhaId = String(id || '').trim();
    renderizarCampanhas();
}

function cartaoCampanha(campanha) {
    const total = Number(campanha.total) || 0;
    const enviados = Number(campanha.enviados) || 0;
    const entregues = Number(campanha.entregues) || 0;
    const lidos = Number(campanha.lidos) || 0;
    const falhas = Number(campanha.falhas) || 0;
    const status = String(campanha.status || '');
    const mensagem = String(campanha.mensagem || '');
    const ehTemplate = campanha.canal === 'template';
    const templateNome = String(campanha.template_nome || '');
    const resumoMensagem = (ehTemplate ? '📋 ' + (templateNome || 'Template') + ' · ' : '') + mensagem;
    const autor = autorDaCampanha(campanha);
    const quando = formatarData(campanha.criado_em) || 'sem data';

    const botoes = [];
    if (status === 'ativa') botoes.push('<button class="btn-mini" data-acao="pausar">⏸ Pausar</button>');
    if (status === 'pausada') botoes.push('<button class="btn-mini" data-acao="retomar">▶ Retomar</button>');
    if (status === 'ativa' || status === 'pausada') botoes.push('<button class="btn-mini" data-acao="cancelar">✕ Cancelar</button>');
    botoes.push('<button class="btn-mini" data-acao="excluir">🗑️</button>');

    /* Uma lista só de estatísticas, no pé do cartão. Quando a Wati respondeu, os
       números oficiais do broadcast mandam (selo 📡 Wati); sem resposta, valem os
       eventos do webhook (selo Webhook) — a tela nunca fica sem número. */
    const wati = estatisticasWati[String(campanha.id)] || null;
    const daWati = Boolean(wati) && [wati.total, wati.enviados, wati.entregues, wati.lidos, wati.falhas]
        .some((valor) => Number(valor) > 0);

    const numero = (chave, alternativa) => {
        const valor = daWati ? Number(wati[chave]) : NaN;
        return Number.isFinite(valor) ? valor : alternativa;
    };

    const totalTela = daWati && Number(wati.total) ? Number(wati.total) : total;
    const enviadosTela = numero('enviados', enviados);
    const entreguesTela = numero('entregues', entregues);
    const lidosTela = numero('lidos', lidos);
    const falhasTela = numero('falhas', falhas);
    const pendentesTela = daWati ? Number(wati.pendentes) || 0 : Number(campanha.pendentes) || 0;
    const feitosTela = enviadosTela + falhasTela;
    const percentualTela = totalTela ? Math.min(100, Math.round((feitosTela / totalTela) * 100)) : 0;

    const seloOrigem = daWati
        ? '<span class="selo-wati" title="Números oficiais do broadcast na Wati">📡 Wati</span>'
        : '<span class="selo-local" title="Números dos eventos recebidos pelo webhook">Webhook</span>';

    const itensEstatistica = [
        { rotulo: 'Enviados', valor: `${enviadosTela}/${totalTela}`, classe: '' },
        { rotulo: 'Entregues', valor: entreguesTela, classe: 'entregue' },
        { rotulo: 'Lidos', valor: lidosTela, classe: 'lido' },
        { rotulo: 'Falhas', valor: falhasTela, classe: 'falha' }
    ];

    if (pendentesTela > 0) itensEstatistica.push({ rotulo: 'Na fila', valor: pendentesTela, classe: 'fila' });

    itensEstatistica.push({ rotulo: 'Progresso', valor: `${percentualTela}%`, classe: '' });

    const listaEstatisticas = itensEstatistica.map((item) => `
                    <div class="campanha-estatistica${item.classe ? ' ' + item.classe : ''}">
                        <span>${escaparHtml(item.rotulo)}</span>
                        <strong>${escaparHtml(String(item.valor))}</strong>
                    </div>`).join('');

    return `
        <div class="campanha-card" data-id="${escaparHtml(campanha.id)}">
            <div class="campanha-head">
                <div class="campanha-titulo">
                    <h4>${escaparHtml(campanha.nome || 'Campanha')}</h4>
                    <small>${escaparHtml(resumoMensagem.slice(0, 110))}${resumoMensagem.length > 110 ? '…' : ''}</small>
                </div>
                <span class="campanha-status ${escaparHtml(status)}">${escaparHtml(rotuloStatusCampanha(status))}</span>
            </div>

            <div class="campanha-meta">
                <span>👤 ${escaparHtml(autor.nome)}</span>
                <span>🕒 Enviada em ${escaparHtml(quando)}</span>
            </div>

            <div class="progresso"><span style="width: ${percentualTela}%"></span></div>

            <div class="campanha-destino">
                <span>👤 Direcionar leads para</span>
                <select data-destino class="campanha-destino-select">${opcoesVendedor(campanha.vendedor_email)}</select>
            </div>

            <div class="campanha-acoes">${botoes.join('')}</div>

            <div class="campanha-estatisticas">
                <div class="campanha-estatisticas-topo">
                    <span>Estatísticas da campanha</span>
                    ${seloOrigem}
                </div>
                <div class="campanha-estatisticas-lista">${listaEstatisticas}
                </div>
            </div>
        </div>`;
}

/* Desenha a lista: com o filtro em "todos" as campanhas ficam separadas por
   colaborador (igual às filas da tela Conversas); com um colaborador ou uma
   campanha escolhida mostra só o que foi pedido. O resumo de cima sempre
   acompanha o que está na tela. */
function renderizarCampanhas() {
    const container = $('campanhas-lista');
    if (!container) return;

    const campanhas = campanhasVisiveis();
    atualizarResumoCampanhas(campanhas);

    if (!campanhas.length) {
        container.innerHTML = filtroCampanhaId
            ? '<p class="vazio">Essa campanha não está mais na lista.</p>'
            : filtroCampanhasAutor
                ? '<p class="vazio">Nenhuma campanha enviada por esse colaborador.</p>'
                : '<p class="vazio">Nenhuma campanha criada ainda.</p>';
        return;
    }

    if (filtroCampanhasAutor || filtroCampanhaId) {
        container.innerHTML = campanhas.map(cartaoCampanha).join('');
    } else {
        const grupos = new Map();

        campanhas.forEach((campanha) => {
            const autor = autorDaCampanha(campanha);
            const chave = autor.email.toLowerCase();
            if (!grupos.has(chave)) grupos.set(chave, { autor, campanhas: [] });
            grupos.get(chave).campanhas.push(campanha);
        });

        container.innerHTML = Array.from(grupos.values())
            .sort((a, b) => a.autor.nome.localeCompare(b.autor.nome, 'pt-BR'))
            .map((grupo) => {
                const resumo = resumoDasCampanhas(grupo.campanhas);
                return `
                    <div class="campanha-grupo">
                        <span>👤 ${escaparHtml(grupo.autor.nome)}</span>
                        <small>${resumo.campanhas} campanha(s) · ${resumo.enviados} enviados · ${resumo.lidos} lidos</small>
                    </div>` + grupo.campanhas.map(cartaoCampanha).join('');
            }).join('');
    }

    ligarAcoesCampanhas(container);
}

function ligarAcoesCampanhas(container) {
    Array.from(container.querySelectorAll('.campanha-card')).forEach((card) => {
        const id = card.dataset.id;

        card.querySelectorAll('button[data-acao]').forEach((botao) => {
            botao.onclick = () => {
                const acao = botao.dataset.acao;
                if (acao === 'excluir') excluirCampanha(id, botao);
                else acaoCampanha(id, acao, botao);
            };
        });

        const destino = card.querySelector('select[data-destino]');
        if (destino) destino.onchange = () => direcionarCampanha(id, destino.value, destino);
    });
}

async function carregarCampanhas() {
    const container = $('campanhas-lista');
    if (!container) return;

    // Garante a lista de vendedores antes de montar os selects de direcionamento
    if (!vendedoresCarregados) await carregarVendedoresCampanha();

    try {
        const resposta = await fetch('/api/campanhas');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const campanhas = await resposta.json();
        campanhasCache = Array.isArray(campanhas) ? campanhas : [];

        carregarAutoresCampanhas();
        carregarCampanhaFiltro();
        renderizarCampanhas();

        // Os números oficiais da Wati entram depois, sem travar a lista.
        carregarEstatisticasWati();
    } catch (erro) {
        campanhasCache = [];
        filtroCampanhasAutor = '';
        filtroCampanhaId = '';
        carregarAutoresCampanhas();
        carregarCampanhaFiltro();
        atualizarResumoCampanhas([]);
        container.innerHTML = '<p class="vazio">Não foi possível carregar as campanhas.</p>';
    }
}

/* Cruza a lista com os números oficiais da Wati (enviados, entregues, lidos e
   falhas de cada campanha). Se a Wati não responder, a tela continua com os
   eventos do webhook — nada quebra. */
async function carregarEstatisticasWati(forcar) {
    const selo = $('campanhas-wati-selo');
    if (selo) selo.textContent = '📡 Wati: consultando as estatísticas...';

    try {
        const resposta = await fetch('/api/campanhas/wati' + (forcar ? '?forcar=1' : ''));
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const dados = await resposta.json();

        if (!dados || dados.configurada === false) {
            estatisticasWati = {};
            estatisticasWatiEm = 0;
            if (selo) selo.textContent = '📡 Wati não configurada — números só dos eventos do webhook';
            renderizarCampanhas();
            return;
        }

        estatisticasWati = dados.campanhas || {};
        estatisticasWatiEm = dados.atualizado_em ? new Date(dados.atualizado_em).getTime() : Date.now();

        if (selo) {
            const achadas = Object.keys(estatisticasWati).length;
            const hora = new Date(estatisticasWatiEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
            selo.textContent = dados.erro
                ? '📡 Wati: ' + dados.erro
                : `📡 Wati: ${achadas} campanha(s) com estatística · atualizado ${hora}`;
        }

        renderizarCampanhas();
    } catch (erro) {
        estatisticasWati = {};
        estatisticasWatiEm = 0;
        if (selo) selo.textContent = '📡 Wati: não foi possível consultar agora';
        renderizarCampanhas();
    }
}

/* Botão "Atualizar Wati": ignora o cache do servidor e busca de novo. */
function atualizarEstatisticasWati(botao) {
    if (botao) botao.disabled = true;

    Promise.resolve(carregarEstatisticasWati(true)).finally(() => {
        if (botao) botao.disabled = false;
    });
}

async function criarCampanha(botao) {
    const nome = (($('campanha-nome') || {}).value || '').trim();
    const listaId = ($('campanha-lista') || {}).value || '';
    const canal = ($('campanha-canal') || {}).value || 'texto';
    const mensagem = (($('campanha-mensagem') || {}).value || '').trim();
    const intervalo = ($('campanha-intervalo') || {}).value || '5000';
    const vendedorEmail = ($('campanha-vendedor') || {}).value || '';

    if (!nome) { toast('Informe o nome da campanha.', 'erro'); return; }
    if (!listaId) { toast('Escolha a lista de contatos.', 'erro'); return; }
    if (canal === 'texto' && !mensagem) { toast('Escreva a mensagem da campanha.', 'erro'); return; }

    let template = null;
    let parametros = [];

    if (canal === 'template') {
        template = templateSelecionado();

        if (!template) { toast('Escolha o template aprovado da Wati.', 'erro'); return; }
        if (!template.aprovado) { toast('Esse template ainda não foi aprovado pela Wati.', 'erro'); return; }

        const variaveis = Array.isArray(template.variaveis) ? template.variaveis : [];
        const semValor = variaveis.filter((variavel) => {
            const estado = mapaVariaveisCampanha[variavel];
            return !estado || !estado.valor;
        });

        if (semValor.length) {
            toast('Ligue a(s) variável(is) ' + semValor.map((v) => '{{' + v + '}}').join(', ') + ' do template.', 'erro');
            return;
        }

        parametros = variaveis.map((variavel) => ({
            nome: variavel,
            origem: mapaVariaveisCampanha[variavel].origem,
            valor: mapaVariaveisCampanha[variavel].valor,
            padrao: mapaVariaveisCampanha[variavel].padrao || ''
        }));
    }

    const textoOriginal = botao ? botao.textContent : '';
    if (botao) { botao.disabled = true; botao.textContent = 'Criando...'; }

    try {
        const resposta = await fetch('/api/campanhas', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nome,
                listaId,
                mensagem,
                intervalo: Number(intervalo),
                vendedorEmail,
                canal,
                templateNome: template ? template.nome : '',
                templateIdioma: template ? template.idioma : '',
                parametros
            })
        });

        let dados = {};
        try { dados = await resposta.json(); } catch (erro) { dados = {}; }

        if (!resposta.ok || !dados.success) {
            toast(dados.message || 'Não foi possível criar a campanha.', 'erro');
            return;
        }

        toast(`Campanha criada com ${dados.total} contato(s). Envio iniciado.`
            + (dados.ignorados ? ` ${dados.ignorados} telefone(s) repetido(s) na lista foram ignorados (uma mensagem por número).` : '')
            + (dados.loteTemplate > 1 ? ` Os ${dados.loteTemplate} primeiros saem numa campanha só na Wati.` : '')
            + (dados.templateNome ? ` Template: ${dados.templateNome}.` : '')
            + (dados.vendedorNome ? ` Leads direcionados para ${dados.vendedorNome}.` : ''));

        // Quem não tinha o dado da variável não entrou: fica um aviso separado,
        // senão o número de contatos da campanha pareceria errado.
        if (dados.semDadoTotal) {
            const faltando = (dados.semDado || []).map((item) => `"${item.atributo}"`).join(', ');
            toast(`${dados.semDadoTotal} contato(s) ficaram de fora: sem ${faltando}. `
                + 'Complete a lista ou preencha o valor de reserva da variável.', 'erro');
        }
        if ($('campanha-nome')) $('campanha-nome').value = '';
        if ($('campanha-mensagem')) $('campanha-mensagem').value = '';
        carregarCampanhas();
    } catch (erro) {
        toast('Erro ao criar a campanha.', 'erro');
    } finally {
        if (botao) { botao.disabled = false; botao.textContent = textoOriginal; }
    }
}

async function direcionarCampanha(id, vendedorEmail, select) {
    if (select) select.disabled = true;

    try {
        const resposta = await fetch('/api/campanhas/' + encodeURIComponent(id) + '/direcionar', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ vendedorEmail: vendedorEmail || '' })
        });

        let dados = {};
        try { dados = await resposta.json(); } catch (erro) { dados = {}; }

        if (!resposta.ok || !dados.success) {
            toast(dados.message || 'Não foi possível direcionar a campanha.', 'erro');
            carregarCampanhas();
            return;
        }

        toast(dados.vendedorNome
            ? `Leads direcionados para ${dados.vendedorNome}.`
            : 'Campanha sem direcionamento (todos veem os leads).');
        carregarCampanhas();
    } catch (erro) {
        toast('Erro ao direcionar a campanha.', 'erro');
        carregarCampanhas();
    } finally {
        if (select) select.disabled = false;
    }
}

async function acaoCampanha(id, acao, botao) {
    if (botao) botao.disabled = true;

    try {
        const resposta = await fetch('/api/campanhas/' + encodeURIComponent(id) + '/' + acao, { method: 'POST' });
        let dados = {};
        try { dados = await resposta.json(); } catch (erro) { dados = {}; }

        if (!resposta.ok || !dados.success) {
            toast(dados.message || 'Não foi possível alterar a campanha.', 'erro');
            return;
        }

        const rotulos = { pausar: 'pausada', retomar: 'retomada', cancelar: 'cancelada' };
        toast('Campanha ' + (rotulos[acao] || 'atualizada') + '.');
        carregarCampanhas();
    } catch (erro) {
        toast('Erro ao alterar a campanha.', 'erro');
    } finally {
        if (botao) botao.disabled = false;
    }
}

async function excluirCampanha(id, botao) {
    if (!confirm('Excluir esta campanha e todo o histórico de envios dela?')) return;
    if (botao) botao.disabled = true;

    try {
        const resposta = await fetch('/api/campanhas/' + encodeURIComponent(id), { method: 'DELETE' });
        if (!resposta.ok) { toast('Não foi possível excluir a campanha.', 'erro'); return; }
        toast('Campanha excluída.');
        carregarCampanhas();
    } catch (erro) {
        toast('Erro ao excluir a campanha.', 'erro');
    } finally {
        if (botao) botao.disabled = false;
    }
}

/* =========================================================
   PARTE 13 - LOGS E AUDITORIA
   ========================================================= */

async function carregarLogs(direcao) {
    if (direcao !== undefined) filtroLogs = direcao;

    const corpo = $('tabela-logs');
    if (!corpo) return;

    try {
        const parametros = new URLSearchParams({ limite: 200 });
        if (filtroLogs) parametros.set('direcao', filtroLogs);

        const resposta = await fetch('/api/logs?' + parametros.toString());
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const logs = await resposta.json();
        if (!Array.isArray(logs) || !logs.length) {
            corpo.innerHTML = '<tr><td colspan="4" class="vazio">Nenhuma mensagem registrada.</td></tr>';
            return;
        }

        corpo.innerHTML = logs.map((log) => `
            <tr>
                <td>${escaparHtml(formatarData(log.criado_em))}</td>
                <td>${escaparHtml(log.nome || formatarTelefone(log.telefone))}</td>
                <td>${log.direcao === 'recebida' ? '📥 Recebida' : '📤 Enviada'}</td>
                <td>${escaparHtml(log.texto || '')}</td>
            </tr>`).join('');
    } catch (erro) {
        corpo.innerHTML = '<tr><td colspan="4" class="vazio">Erro ao carregar os logs.</td></tr>';
    }
}

async function carregarAuditoria() {
    const corpo = $('tabela-auditoria');
    if (!corpo) return;

    try {
        const resposta = await fetch('/api/auditoria?limite=200');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const registros = await resposta.json();
        if (!Array.isArray(registros) || !registros.length) {
            corpo.innerHTML = '<tr><td colspan="4" class="vazio">Nenhuma ação registrada ainda.</td></tr>';
            return;
        }

        corpo.innerHTML = registros.map((registro) => `
            <tr>
                <td>${escaparHtml(formatarData(registro.criado_em))}</td>
                <td>${escaparHtml(registro.ator || 'sistema')}</td>
                <td>${escaparHtml(registro.acao || '')}</td>
                <td>${escaparHtml(registro.detalhe || '')}</td>
            </tr>`).join('');
    } catch (erro) {
        corpo.innerHTML = '<tr><td colspan="4" class="vazio">Erro ao carregar a auditoria.</td></tr>';
    }
}

/* =========================================================
   PARTE 13.B - ATIVIDADE WATI
   ========================================================= */

let filtroEventosWati = '';
let timerAtividadeWati = null;

const ROTULOS_EVENTO_WATI = {
    message: { texto: 'Mensagem', classe: 'msg' },
    sent: { texto: 'Enviada', classe: 'enviada' },
    delivered: { texto: 'Entregue', classe: 'entregue' },
    read: { texto: 'Lida', classe: 'lida' },
    failed: { texto: 'Falhou', classe: 'falha' },
    replied: { texto: 'Respondeu', classe: 'resposta' },
    received: { texto: 'Recebida', classe: 'msg' },
    contact_created: { texto: 'Contato criado', classe: 'contato' },
    contact_updated: { texto: 'Contato atualizado', classe: 'contato' },
    tag_updated: { texto: 'Etiqueta', classe: 'contato' }
};

function rotuloEventoWati(tipo) {
    const chave = String(tipo || '').toLowerCase();
    return ROTULOS_EVENTO_WATI[chave] || { texto: chave || 'evento', classe: 'outro' };
}

/* Depois da chegada via SSE, conferimos a lista a cada 15s: assim eventos
   que não geram notificação (ex.: campanha em andamento) também aparecem. */
function iniciarAtividadeWati() {
    carregarAtividadeWati();
    pararAtividadeWati();
    timerAtividadeWati = setInterval(() => carregarAtividadeWati(), 15000);
}

function pararAtividadeWati() {
    if (timerAtividadeWati) {
        clearInterval(timerAtividadeWati);
        timerAtividadeWati = null;
    }
}

async function carregarAtividadeWati(filtro) {
    if (filtro !== undefined) filtroEventosWati = filtro;

    const corpo = $('tabela-wati');
    if (!corpo) return;

    const parametros = new URLSearchParams({ limite: 200 });
    if (filtroEventosWati) parametros.set('filtro', filtroEventosWati);

    try {
        const resposta = await fetch('/api/wati/eventos?' + parametros.toString());
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const eventos = await resposta.json();
        const resumo = $('wati-resumo');

        if (!Array.isArray(eventos) || !eventos.length) {
            if (resumo) resumo.textContent = 'Nenhum evento ainda';
            corpo.innerHTML = '<tr><td colspan="5" class="vazio">Nada recebido da Wati ainda. Confira em Canais se o webhook está cadastrado na Wati apontando para a URL segura.</td></tr>';
            return;
        }

        if (resumo) {
            resumo.textContent = `${eventos.length} evento${eventos.length > 1 ? 's' : ''}` +
                (filtroEventosWati ? ` · ${filtroEventosWati}` : '');
        }

        corpo.innerHTML = eventos.map((evento) => {
            const rotulo = rotuloEventoWati(evento.tipo);

            const contato = evento.nome
                ? `${escaparHtml(evento.nome)}<br><small>${escaparHtml(formatarTelefone(evento.telefone))}</small>`
                : escaparHtml(formatarTelefone(evento.telefone));

            const detalhe = evento.texto
                ? escaparHtml(String(evento.texto).substring(0, 140))
                : escaparHtml(evento.status || (evento.whatsapp_message_id ? 'id ' + evento.whatsapp_message_id : '—'));

            return `
                <tr>
                    <td>${escaparHtml(formatarData(evento.criado_em))}</td>
                    <td><span class="wati-badge ${rotulo.classe}">${escaparHtml(rotulo.texto)}</span></td>
                    <td>${contato}</td>
                    <td>${escaparHtml(evento.campanha || '—')}</td>
                    <td>${detalhe}</td>
                </tr>`;
        }).join('');
    } catch (erro) {
        corpo.innerHTML = '<tr><td colspan="5" class="vazio">Erro ao carregar a atividade da Wati.</td></tr>';
    }
}

/* =========================================================
   PARTE 14 - USUÁRIOS
   ========================================================= */

async function carregarUsuarios() {
    const corpo = $('tabela-usuarios');
    if (!corpo) return;

    try {
        const resposta = await fetch('/api/usuarios');
        if (!resposta.ok) throw new Error('HTTP ' + resposta.status);

        const usuarios = await resposta.json();
        if (!Array.isArray(usuarios) || !usuarios.length) {
            corpo.innerHTML = '<tr><td colspan="6" class="vazio">Nenhum usuário cadastrado.</td></tr>';
            atualizarResumoEquipe([]);
            return;
        }

        corpo.innerHTML = '';
        atualizarResumoEquipe(usuarios);

        usuarios.forEach((usuario) => {
            const linha = document.createElement('tr');
            const ativo = usuario.ativo !== false;

            linha.innerHTML = `
                <td>${escaparHtml(usuario.nome || '-')}</td>
                <td>${escaparHtml(usuario.email || '-')}</td>
                <td>${usuario.role === 'admin' ? 'Administrador' : 'Colaborador'}</td>
                <td><span class="mini-badge ${ativo ? 'status-vendido' : 'status-nao-quis'}">${ativo ? 'Ativo' : 'Inativo'}</span></td>
                <td>${etiquetaPresenca(usuario)}</td>
                <td>
                    <div class="actions-cell">
                        <button class="btn-mini" data-acao="status" type="button">${ativo ? 'Desativar' : 'Ativar'}</button>
                        <button class="btn-mini" data-acao="senha" type="button">Nova senha</button>
                        <button class="btn-mini" data-acao="excluir" type="button">🗑️</button>
                    </div>
                </td>`;

            const [bStatus, bSenha, bExcluir] = linha.querySelectorAll('button');
            bStatus.onclick = () => alternarUsuario(usuario.id, !ativo, bStatus);
            bSenha.onclick = () => trocarSenhaUsuario(usuario, bSenha);
            bExcluir.onclick = () => excluirUsuario(usuario.id, usuario.nome, bExcluir);

            corpo.appendChild(linha);
        });
    } catch (erro) {
        corpo.innerHTML = '<tr><td colspan="6" class="vazio">Erro ao carregar usuários.</td></tr>';
    }
}

/* ---------------------------------------------------------
   QUEM ESTÁ ONLINE (presença)
   O servidor marca online quem deu sinal nos últimos 90s. O
   painel manda um sinal a cada 30s e recarrega a tabela a
   cada 20s enquanto a tela Usuários está aberta.
   --------------------------------------------------------- */
const INTERVALO_SINAL_MS = 30000;

let timerSinalPresenca = null;
let timerTabelaUsuarios = null;

function tempoRelativo(valor) {
    const data = new Date(valor);
    if (isNaN(data.getTime())) return '';

    const minutos = Math.floor((Date.now() - data.getTime()) / 60000);
    if (minutos <= 0) return 'agora';
    if (minutos === 1) return 'há 1 min';
    if (minutos < 60) return 'há ' + minutos + ' min';

    const horas = Math.floor(minutos / 60);
    if (horas === 1) return 'há 1 h';
    if (horas < 24) return 'há ' + horas + ' h';

    return 'há ' + Math.floor(horas / 24) + ' d';
}

function etiquetaPresenca(usuario) {
    if (usuario.online) {
        const desde = usuario.desde ? ' <small>' + escaparHtml(formatarData(usuario.desde)) + '</small>' : '';
        return '<span class="presenca online">● Online' + desde + '</span>';
    }

    const quando = usuario.ultimoSinal ? ' <small>' + escaparHtml(tempoRelativo(usuario.ultimoSinal)) + '</small>' : '';
    return '<span class="presenca offline">○ Offline' + quando + '</span>';
}

function atualizarResumoEquipe(usuarios) {
    const resumo = $('resumo-equipe');
    if (!resumo) return;

    const total = Array.isArray(usuarios) ? usuarios.length : 0;
    const online = (usuarios || []).filter((usuario) => usuario.online).length;

    if (!total) {
        resumo.textContent = 'Nenhum usuário cadastrado.';
        return;
    }

    if (!online) {
        resumo.innerHTML = 'Nenhum colaborador com o painel aberto agora.';
        return;
    }

    resumo.innerHTML = '<strong>' + online + '</strong> de ' + total + ' com o painel aberto agora.';
}

function enviarSinalPresenca(ativo) {
    fetch('/api/presenca', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ativo: ativo !== false }),
        keepalive: ativo === false
    }).catch(() => { /* sem rede: o servidor mostra offline após 90s */ });
}

function iniciarPresencaPainel() {
    enviarSinalPresenca(true);

    clearInterval(timerSinalPresenca);
    timerSinalPresenca = setInterval(() => {
        if (document.hidden) return;
        enviarSinalPresenca(true);
    }, INTERVALO_SINAL_MS);

    document.addEventListener('visibilitychange', () => enviarSinalPresenca(!document.hidden));
}

/* Atualiza a tabela de usuários sozinha enquanto a tela estiver aberta.
   O próprio intervalo confere se a tela Usuários está visível. */
function iniciarAtualizacaoUsuarios() {
    clearInterval(timerTabelaUsuarios);
    timerTabelaUsuarios = setInterval(() => {
        if (document.hidden) return;

        const visao = $('view-usuarios');
        if (visao && !visao.classList.contains('oculto')) carregarUsuarios();
    }, 20000);
}

async function criarUsuario(botao) {
    const nome = (($('usuario-nome') || {}).value || '').trim();
    const email = (($('usuario-email') || {}).value || '').trim();
    const senha = ($('usuario-senha') || {}).value || '';
    const role = ($('usuario-role') || {}).value || 'colaborador';

    if (!nome) { toast('Informe o nome do usuário.', 'erro'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast('Informe um e-mail válido.', 'erro'); return; }
    if (senha.length < 8) { toast('A senha precisa ter pelo menos 8 caracteres.', 'erro'); return; }

    const textoOriginal = botao ? botao.textContent : '';
    if (botao) { botao.disabled = true; botao.textContent = 'Criando...'; }

    try {
        const resposta = await fetch('/api/usuarios', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ nome, email, senha, role })
        });

        let dados = {};
        try { dados = await resposta.json(); } catch (erro) { dados = {}; }

        if (!resposta.ok || !dados.success) {
            toast(dados.message || 'Não foi possível criar o usuário.', 'erro');
            return;
        }

        toast('Usuário criado.');
        ['usuario-nome', 'usuario-email', 'usuario-senha'].forEach((id) => { if ($(id)) $(id).value = ''; });
        carregarUsuarios();
    } catch (erro) {
        toast('Erro ao criar o usuário.', 'erro');
    } finally {
        if (botao) { botao.disabled = false; botao.textContent = textoOriginal; }
    }
}

async function alternarUsuario(id, ativo, botao) {
    if (botao) botao.disabled = true;

    try {
        const resposta = await fetch('/api/usuarios/' + encodeURIComponent(id), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ativo })
        });

        let dados = {};
        try { dados = await resposta.json(); } catch (erro) { dados = {}; }

        if (!resposta.ok || !dados.success) {
            toast(dados.message || 'Não foi possível alterar o usuário.', 'erro');
            return;
        }

        toast(ativo ? 'Usuário ativado.' : 'Usuário desativado.');
        carregarUsuarios();
    } catch (erro) {
        toast('Erro ao alterar o usuário.', 'erro');
    } finally {
        if (botao) botao.disabled = false;
    }
}

async function trocarSenhaUsuario(usuario, botao) {
    const nova = prompt('Nova senha para ' + (usuario.nome || usuario.email) + ' (mínimo 8 caracteres):');
    if (nova === null) return;
    if (String(nova).length < 8) { toast('A senha precisa ter pelo menos 8 caracteres.', 'erro'); return; }

    if (botao) botao.disabled = true;

    try {
        const resposta = await fetch('/api/usuarios/' + encodeURIComponent(usuario.id), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ senha: String(nova) })
        });

        let dados = {};
        try { dados = await resposta.json(); } catch (erro) { dados = {}; }

        if (!resposta.ok || !dados.success) {
            toast(dados.message || 'Não foi possível alterar a senha.', 'erro');
            return;
        }

        toast('Senha atualizada.');
    } catch (erro) {
        toast('Erro ao alterar a senha.', 'erro');
    } finally {
        if (botao) botao.disabled = false;
    }
}

async function excluirUsuario(id, nome, botao) {
    if (!confirm('Excluir o usuário ' + (nome || '') + '? O histórico dele continua na auditoria.')) return;
    if (botao) botao.disabled = true;

    try {
        const resposta = await fetch('/api/usuarios/' + encodeURIComponent(id), { method: 'DELETE' });
        let dados = {};
        try { dados = await resposta.json(); } catch (erro) { dados = {}; }

        if (!resposta.ok || !dados.success) {
            toast(dados.message || 'Não foi possível excluir o usuário.', 'erro');
            return;
        }

        toast('Usuário excluído.');
        carregarUsuarios();
    } catch (erro) {
        toast('Erro ao excluir o usuário.', 'erro');
    } finally {
        if (botao) botao.disabled = false;
    }
}

/* =========================================================
   SESSÃO EXPIRADA - volta para o login em qualquer 401
   ========================================================= */
const fetchSemSessao = window.fetch;

window.fetch = async function (...argumentos) {
    const resposta = await fetchSemSessao.apply(this, argumentos);
    const alvo = String(argumentos[0] || '');

    if (resposta.status === 401 && alvo.indexOf('/api/login') === -1 && alvo.indexOf('/api/logout') === -1) {
        window.location.href = '/login';
    }

    return resposta;
};

/* ---------------------------------------------------------
   LIMPAR IMPORTAÇÃO DE LISTAS
   Zera nome, contatos colados e o vínculo de colunas — as
   listas já importadas continuam na tabela abaixo.
   --------------------------------------------------------- */
function limparImportacaoLista() {
    ['lista-nome', 'lista-bruta', 'lista-texto', 'lista-arquivo'].forEach((id) => {
        const campo = $(id);
        if (campo) campo.value = '';
    });

    ['lista-resumo', 'lista-progresso'].forEach((id) => {
        const alvo = $(id);
        if (alvo) alvo.textContent = '';
    });

    const colunas = $('lista-colunas');
    if (colunas) colunas.innerHTML = '';

    tabelaLista = null;

    const painel = $('lista-mapeamento');
    if (painel) painel.classList.add('oculto');
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciarPainel);
} else {
    iniciarPainel();
}

