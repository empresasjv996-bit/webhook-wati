/* Smoke manual da blindagem: com o servidor em modo demo + 2FA ligado,
   confere login, sessão, CSRF, CSP, cache e limite. Uso:
     node smoke-blindagem.js */

const base = `http://localhost:${process.env.PORT || 3211}`;
const seg = require('./login-seguranca');

const SEGREDO = process.env.TOTP_SEGREDO || 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
let falhas = 0;

function checar(nome, condicao, detalhe) {
    if (condicao) {
        console.log(`OK     ${nome}`);
    } else {
        falhas += 1;
        console.log(`FALHOU ${nome}${detalhe ? ' -> ' + detalhe : ''}`);
    }
}

async function pedir(rota, opcoes) {
    const resposta = await fetch(base + rota, Object.assign({ redirect: 'manual' }, opcoes || {}));
    let corpo = null;
    try { corpo = await resposta.clone().json(); } catch (erro) { /* html */ }
    return { status: resposta.status, corpo, headers: resposta.headers };
}

function postar(rota, dados, cookie) {
    return pedir(rota, {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, cookie ? { Cookie: cookie } : {}),
        body: JSON.stringify(dados)
    });
}

function cookieDe(resposta) {
    return String(resposta.headers.get('set-cookie') || '').split(';')[0];
}

(async () => {
    /* 1. senha certa sem o código do autenticador */
    const semCodigo = await postar('/api/login', { email: 'admin@qgcteam.com', senha: '123456' });
    checar('senha certa sem código -> 401 pedindo o código',
        semCodigo.status === 401 && semCodigo.corpo && semCodigo.corpo.precisaCodigo === true,
        JSON.stringify(semCodigo.corpo));

    /* 2. código errado */
    const errado = await postar('/api/login', { email: 'admin@qgcteam.com', senha: '123456', codigo: '000000' });
    checar('código errado -> 401', errado.status === 401 && errado.corpo.precisaCodigo === true, JSON.stringify(errado.corpo));

    /* 3. senha + código certo */
    const codigo = seg.codigoTotp(SEGREDO);
    const certo = await postar('/api/login', { email: 'admin@qgcteam.com', senha: '123456', codigo });
    const cookieAdmin = cookieDe(certo);
    checar('senha + código certo -> sessão aberta',
        certo.status === 200 && certo.corpo && certo.corpo.success === true && cookieAdmin.startsWith('qgc_token='),
        `${certo.status} ${JSON.stringify(certo.corpo)}`);

    /* 4. o mesmo código não vale duas vezes */
    const reuso = await postar('/api/login', { email: 'admin@qgcteam.com', senha: '123456', codigo });
    checar('mesmo código de novo -> 401', reuso.status === 401, JSON.stringify(reuso.corpo));

    /* 5. sem cookie não entra em rota fechada */
    const semSessao = await pedir('/api/usuarios');
    checar('/api/usuarios sem sessão -> 401', semSessao.status === 401, String(semSessao.status));

    /* 6. health com sessão: 2FA e senhas de exemplo */
    const health = await pedir('/api/health', { headers: { Cookie: cookieAdmin } });
    const seguranca = (health.corpo && health.corpo.seguranca) || {};
    checar('health (admin) mostra 2FA ligado', health.status === 200 && seguranca.segundoFator === true, JSON.stringify(seguranca));
    checar('health aponta contas com senha de exemplo',
        Array.isArray(seguranca.senhasDeExemplo) && seguranca.senhasDeExemplo.length === 3,
        JSON.stringify(seguranca.senhasDeExemplo));
    checar('resposta de API sem cache', health.headers.get('cache-control') === 'no-store', health.headers.get('cache-control'));

    /* 7. cabeçalhos das páginas */
    const semSessaoPagina = await pedir('/colaborador');
    checar('página do painel sem sessão -> /login',
        [302, 303, 307].includes(semSessaoPagina.status),
        String(semSessaoPagina.status));

    const paginaLogin = await pedir('/login');
    const cspLogin = String(paginaLogin.headers.get('content-security-policy') || '');
    checar('CSP do login sem inline e sem iframe',
        cspLogin.includes("script-src 'self'") && cspLogin.includes("frame-ancestors 'none'"),
        cspLogin);
    checar('/login não fica em cache', paginaLogin.headers.get('cache-control') === 'no-store', paginaLogin.headers.get('cache-control'));

    /* CSP do painel também precisa estar na resposta de /admin */
    const paginaAdmin = await pedir('/admin', { headers: { Cookie: cookieAdmin } });
    const cspPainel = String(paginaAdmin.headers.get('content-security-policy') || '');
    checar('/admin responde com CSP do painel',
        paginaAdmin.status === 200 && cspPainel.includes("base-uri 'none'") && cspPainel.includes("frame-ancestors 'none'"),
        `${paginaAdmin.status} ${cspPainel}`);
    checar('/admin não fica em cache', paginaAdmin.headers.get('cache-control') === 'no-store', paginaAdmin.headers.get('cache-control'));

    /* 8. sessão do colaborador morre quando o admin desativa a conta */
    const loginColab = await postar('/api/login', { email: 'colaborador@qgcteam.com', senha: '123456' });
    const cookieColab = cookieDe(loginColab);
    checar('colaborador entra sem 2FA (conta fora do TOTP_EMAILS)',
        loginColab.status === 200 && cookieColab.startsWith('qgc_token='), JSON.stringify(loginColab.corpo));

    const colabEmTemplates = await pedir('/api/clientes', { headers: { Cookie: cookieColab } });
    checar('colaborador lê /api/clientes', colabEmTemplates.status === 200, String(colabEmTemplates.status));

    const lista = await pedir('/api/usuarios', { headers: { Cookie: cookieAdmin } });
    const colab = (Array.isArray(lista.corpo) ? lista.corpo : []).find((u) => u.email === 'colaborador@qgcteam.com');
    checar('admin lista usuários', Boolean(colab), JSON.stringify(lista.corpo).slice(0, 120));

    if (colab) {
        const desativar = await pedir('/api/usuarios/' + colab.id, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin },
            body: JSON.stringify({ ativo: false })
        });
        checar('admin desativa o colaborador',
            desativar.status === 200 && desativar.corpo.success === true, JSON.stringify(desativar.corpo));

        const depois = await pedir('/api/clientes', { headers: { Cookie: cookieColab } });
        checar('sessão do desativado morre na hora -> 401', depois.status === 401, String(depois.status));

        const adminAindaEntra = await pedir('/api/clientes', { headers: { Cookie: cookieAdmin } });
        checar('sessão do admin segue valendo', adminAindaEntra.status === 200, String(adminAindaEntra.status));
    }

    /* 9. CSRF: POST de outra origem é recusado */
    const csrf = await pedir('/api/usuarios/1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieAdmin, Origin: 'https://site-malicioso.example' },
        body: JSON.stringify({ ativo: false })
    });
    checar('POST de outra origem -> 403', csrf.status === 403, String(csrf.status));

    /* 10. limite por IP (por último: a rajada bloqueia o IP por 1 minuto) */
    let primeiroBloqueio = 0;
    for (let i = 1; i <= 330; i += 1) {
        const resposta = await pedir('/api/health');
        if (resposta.status === 429) { primeiroBloqueio = i; break; }
    }
    checar('rajada em /api -> 429', primeiroBloqueio > 0, `bloqueou na requisição ${primeiroBloqueio}`);

    console.log('');
    console.log(falhas ? `${falhas} verificação(ões) FALHARAM` : 'Todas as verificações do smoke passaram.');
    process.exit(falhas ? 1 : 0);
})();
