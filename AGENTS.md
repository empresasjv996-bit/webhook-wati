# AGENTS — meu-webhook (Painel QGC / Wati)

Projeto oficial: `C:\Users\ronal\OneDrive\Desktop\meu-webhook`
Repositório: `https://github.com/empresasjv996-bit/webhook-wati.git` (branch `main`)
Produção: `https://webhook-wati.onrender.com`

> Esta é a pasta de trabalho do Cline para este produto. Toda alteração de código
> acontece aqui (nunca em cópias soltas em `Temp`, `Downloads` ou no workspace de chat).

---

## 1. Stack

- **Node + Express 5** (`index.js`): servidor, rotas da API, webhook da Wati e o
  worker das campanhas (fila com intervalo entre lotes).
- **`db.js`**: duas implementações da mesma interface —
  Postgres (`pg`) em produção e **modo demo em memória** quando não há
  `DATABASE_URL` válida. Toda função nova precisa entrar nas duas.
- **Front sem build**: `index.html` + `app.js` + `style.css` (painel admin),
  `colaborador.html` + `colaborador.js` + `colaborador.css`, `login.html` +
  `login.css` + `login.js`.
  Nada de framework, bundler ou TypeScript.
- Autenticação: JWT em cookie (`jsonwebtoken`), papéis `admin` / `colaborador`.
  O login passa por `login-seguranca.js` (trava de tentativas por e-mail/IP,
  política de senha, IP real atrás do proxy e checagem de origem).
  A checagem de origem (CSRF) compara só o **host** — sem porta/protocolo — e
  aceita Host, `x-forwarded-host` do proxy e `APP_URL`/`PUBLIC_URL`/`PANEL_URL`/
  `RENDER_EXTERNAL_URL` do ambiente; assim domínio próprio e preview do Render
  funcionam. Quando recusa, o 403 volta com `detalhe` (Origin, Host, hosts
  aceitos) e o painel mostra isso na mensagem + `console.warn` no servidor.
  `Origin: null` só passa junto com `Sec-Fetch-Site: same-origin` (WebView de
  app/proxy de antivírus); sem essa marca continua recusado.
  Admin padrão em ambiente novo: `admin@qgcteam.com` / `123456` (trocar).

## 2. Comandos

```powershell
npm start                 # sobe o painel (PORT do .env; padrão 3000)
npm run dev               # com --watch
npm test                  # suíte obrigatória (scripts node puros)
node --check index.js     # sintaxe, antes de qualquer commit
node --check db.js
node --check app.js
npm run estado            # estado das cotas do SpyHub
npm run wati:conta        # confere a conta da Wati (token/tenant) antes de trocar
```

Instância local usada pelo operador: porta **3100**. Antes de mexer, confira com
`node --check` + `npm test`; depois valide a tela no navegador.

## 3. Modo demo (importante)

Sem `DATABASE_URL` real, `db.js` cai no **modo demo**: os dados vivem na memória
do processo e **desaparecem ao reiniciar**. Consequências práticas:

- mudou `db.js`? é preciso **reiniciar o servidor** (não basta recarregar a página);
- reiniciar no modo demo zera campanhas/contatos criados para teste;
- sem a Wati configurada não chegam eventos `delivered`/`read`, então os números
  de entregues/lidos do painel ficam em 0 (não é bug do front).

## 4. Mapa rápido

| Arquivo | Responsabilidade |
| --- | --- |
| `index.js` | rotas `/api/*`, webhook `/webhook`, worker de campanhas, envio na Wati |
| `login-seguranca.js` | trava de tentativas do login, política de senha, IP/origem (CSRF) |
| `db.js` | Postgres + demo (clientes, listas, campanhas, `campanha_envios`, `eventos_wati`) |
| `app.js` | painel admin (menus, conversas, listas, campanhas, SpyHub) |
| `index.html` / `style.css` | telas do admin |
| `colaborador.js` / `.html` | painel do colaborador |
| `test-*.js` | um script por assunto, rodados pelo `npm test` |

Documentos de apoio: `SEGURANCA.md` (variáveis e travas), `TROCA-CONTA-WATI.md`
(trocar a conta/número da Wati em produção), `CONTINUAR.md` / `HANDOFF-CLINE.md`
(estado do projeto).

## 5. Convenções de código

- Identificadores, comentários, mensagens de erro e textos de tela em **português**.
- Comente o **porquê** (regras da Wati, travas de segurança), não o óbvio.
- Reaproveite as funções existentes (`emitirEvento`, `registrarMensagem`,
  `banco.*`) em vez de criar caminho paralelo.
- Não adicione dependência nova sem necessidade real; o `package.json` é intencionalmente magro.
- Testes são scripts Node com `assert` próprio, imprimindo `OK - <assunto>`;
  comportamento novo entra no `npm test` (e o script tem que existir no `package.json`).
- Edições grandes: quebre em partes pequenas (limite de ~6k caracteres por edição).

## 6. Painel de campanhas (envio)

- `campanhas` tem autor (`criado_por_email` / `criado_por_nome`) com fallback em
  `vendedor_email` / `vendedor_nome` (campanhas antigas não ficam órfãs).
- Entregues/lidos vêm de `eventos_wati` (`delivered` / `read`), casando pelo nome
  da campanha; o broadcast na Wati usa o nome **higienizado** (espaço/acento → `_`),
  por isso o casamento aceita as duas formas.
- Filtro "👤 Analisar envios de" + filtro "🔎 Ver campanha" (`#filtro-campanha-id`:
  lista só as campanhas do colaborador escolhido; escolher uma deixa só ela na tela)
  + faixa de resumo (`#campanhas-resumo`) + lista agrupada por colaborador; com
  "Todos" a lista vem em grupos, com colaborador/campanha escolhida vem corrida.
- Números oficiais da Wati (`GET /api/campanhas/wati` em `index.js`): lista
  `GET /api/ext/v3/broadcasts?page_number=&page_size=` (até 3 páginas, cache de 1
  min) e completa com o detalhe `GET /api/ext/v3/broadcasts/{id}`, que é onde vêm
  `total_sent/total_delivered/total_read/total_failed` (`statistics` não vem na
  listagem). O cruzamento com o painel é por **nome do broadcast** (`chaveNomeBroadcast`
  = mesmo saneamento do envio) e soma broadcasts repetidos sem contar duas vezes;
  a rota devolve `{ configurada, atualizado_em, erro, campanhas: { id: números } }`
  e, sem Wati configurada, responde `configurada:false` (o painel cai para os
  eventos do webhook). Cada cartão tem **uma lista só de estatísticas** no pé
  (Enviados, Entregues, Lidos, Falhas, Na fila, Progresso): quando a Wati
  respondeu os números dela mandam e o selo diz `📡 Wati`; sem resposta, vale o
  webhook e o selo diz `Webhook`.
- Testes de referência: `test-campanhas-colaborador.js` (tela/filtros) e
  `test-campanhas-wati.js` (cruzamento com a Wati).

## 7. Antes de concluir qualquer tarefa

1. `node --check` nos arquivos tocados.
2. `npm test` (sai com 0).
3. Conferir a tela de verdade (reload com `Ctrl+Shift+R` quando o front mudou)
   e reiniciar o servidor quando o `db.js`/`index.js` mudou.
