/* =========================================================
   QGC TEAM by JV - Tela de login
   ---------------------------------------------------------
   Estava dentro do login.html; saiu para cá porque a CSP da
   tela de login não permite script inline.

   O servidor responde sempre a mesma frase para senha errada,
   e-mail inexistente e usuário desativado. Depois de 5 erros
   na mesma conta ele devolve 429 e o usuário espera.
   ========================================================= */

'use strict';

(function () {
    const formulario = document.getElementById('loginForm');
    const campoEmail = document.getElementById('email');
    const campoSenha = document.getElementById('senha');
    const grupoCodigo = document.getElementById('grupo-codigo');
    const campoCodigo = document.getElementById('codigo');
    const botao = document.querySelector('.btn-login');
    const areaErro = document.getElementById('login-erro');
    const logo = document.querySelector('.logo-img');

    if (!formulario || !campoEmail || !campoSenha || !botao) return;

    /* O campo do 2FA só entra em cena quando o servidor pede: conta sem
       segundo fator continua com a tela de sempre. */
    function mostrarCampoCodigo(mostrar) {
        if (!grupoCodigo) return;

        grupoCodigo.hidden = !mostrar;

        if (campoCodigo) campoCodigo.required = Boolean(mostrar);

        if (mostrar && campoCodigo) campoCodigo.focus();
    }

    /* O logo é opcional no deploy: arquivo ausente esconde a imagem em vez de
       mostrar o ícone quebrado (era o `onerror` inline do HTML antigo). */
    if (logo) logo.addEventListener('error', () => { logo.style.display = 'none'; });

    function mostrarErro(mensagem) {
        if (!areaErro) return;

        areaErro.textContent = mensagem || '';
        areaErro.hidden = !mensagem;
    }

    function ocupado(estado) {
        botao.disabled = estado;
        botao.textContent = estado ? 'Verificando...' : 'Entrar no Sistema';
        botao.style.opacity = estado ? '0.7' : '1';
    }

    formulario.addEventListener('submit', async (evento) => {
        evento.preventDefault();
        mostrarErro('');

        const email = String(campoEmail.value || '').trim();
        const senha = String(campoSenha.value || '');
        const codigo = campoCodigo && grupoCodigo && !grupoCodigo.hidden
            ? String(campoCodigo.value || '').replace(/\D/g, '')
            : '';

        if (!email || !senha) {
            mostrarErro('Informe e-mail e senha.');
            return;
        }

        ocupado(true);

        try {
            const corpo = { email, senha };
            if (codigo) corpo.codigo = codigo;

            const resposta = await fetch('/api/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify(corpo)
            });

            const dados = await resposta.json().catch(() => ({}));

            if (resposta.ok && dados.success) {
                /* O servidor já gravou o cookie de sessão; falta só ir para a
                   tela do papel do usuário. */
                window.location.href = dados.role === 'admin' ? '/admin' : '/colaborador';
                return;
            }

            /* Conta com 2FA: senha certa, falta o código do autenticador. */
            if (dados.precisaCodigo) {
                mostrarCampoCodigo(true);
                mostrarErro(dados.message || 'Informe o código do autenticador.');
                ocupado(false);
                return;
            }

            /* Recusa de CSRF (aba aberta em outro endereço / proxy): o servidor
               manda o detalhe técnico, que fica no console, e a tela pede o
               recarregamento em vez de só dizer "origem não confere". */
            const recusa = String(dados.detalhe || '').trim();
            if (recusa) console.warn('Login recusado pela checagem de origem: ' + recusa);

            mostrarErro(
                (dados.message || 'Não foi possível entrar.')
                + (recusa ? ' Recarregue a página (Ctrl+Shift+R) e tente de novo.' : '')
            );
            campoSenha.value = '';
            campoSenha.focus();
            ocupado(false);
        } catch (erro) {
            mostrarErro('Erro ao conectar com o servidor.');
            ocupado(false);
        }
    });
})();
