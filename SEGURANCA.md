# Segurança / variáveis de ambiente

Variáveis lidas pelo app (`index.js` e `db.js`). No Render, configure em
**Service → Environment** e clique em **Save** (o serviço reinicia sozinho).

| Variável | Obrigatória | Para que serve |
| --- | --- | --- |
| `DATABASE_URL` | sim (produção) | Postgres. Sem ela o app sobe em modo demo (memória). |
| `WATI_TOKEN` | sim | Bearer token da API da Wati. |
| `WATI_NUMERO` | sim | Número/tenant da URL da Wati. |
| `WATI_HOST` | não | Padrão `https://live-mt-server.wati.io`. |
| `JWT_SECRET` | recomendada | Assina o cookie de sessão (`qgc_token`). |
| `WEBHOOK_SECRET` | recomendada | Exige `?token=...` no `POST /webhook`. |
| `PORT` | não | O Render injeta automaticamente. |

## JWT_SECRET

Ordem de preferência usada no boot:

1. `JWT_SECRET` do Environment (mais seguro: o segredo fica fora do banco).
2. Segredo aleatório gerado uma vez e guardado na tabela `configuracoes`
   (`SELECT valor FROM configuracoes WHERE chave = 'jwt_secret'`).
3. Segredo temporário em memória — só acontece se o banco estiver fora do ar;
   nesse caso as sessões caem a cada reinício.

O `GET /api/health` só devolve a origem do segredo (`env`, `banco` ou
`temporario`) quando quem chama tem **sessão de admin**; para o público fica
apenas `ok`, `modoDemo`, `uptimeSegundos` e o estado do webhook. No boot, o
log do Render diz qual caminho está em uso.

Para gerar uma chave (copie o valor e cole no Render):

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Definir ou trocar o `JWT_SECRET` **desloga todos os usuários uma única vez**
(os cookies antigos passam a ser inválidos). Basta cada um entrar de novo.

## WEBHOOK_SECRET

Há dois caminhos (o primeiro tem prioridade se a variável existir):

1. **`WEBHOOK_SECRET` no Render** — o valor é usado direto e o token passa a ser
   exigido em todo `POST /webhook`.
2. **Sem a variável** — o app gera um segredo aleatório, guarda na tabela
   `configuracoes` e mostra a URL pronta em **Canais → Webhook seguro**. Enquanto
   ninguém usa essa URL, o webhook continua aceitando chamadas sem token (para
   não perder mensagens). No primeiro recebimento com token válido a exigência
   liga sozinha; o botão do painel permite ligar/desligar na mão.

Passo a passo (caminho 2, o mais simples):

1. Abra **Canais** no painel admin e copie a URL de *Webhook seguro*
   (`https://webhook-wati.onrender.com/webhook?token=...`).
2. Na Wati, cadastre o webhook com essa URL.
3. Envie uma mensagem de teste para o WhatsApp conectado: o webhook responde
   `200`, a mensagem aparece em **Logs** e a exigência do token é ativada
   automaticamente (aparece `ativo` no painel e em `webhookSecret` no health).

Passo a passo (caminho 1, com env var):

1. Gere um segredo (comando acima) e crie `WEBHOOK_SECRET` no Render.
2. Cadastre na Wati `https://webhook-wati.onrender.com/webhook?token=SEGREDO`.
3. Envie uma mensagem de teste e confira os **Logs**.

> ⚠️ Se a env var `WEBHOOK_SECRET` estiver definida sem a URL da Wati já
> atualizada, as mensagens recebidas são recusadas com `401` (`Webhook recusado:
> segredo inválido.`). Use o caminho 2 para migrar sem risco.

O envio aceita o token na query (`?token=...`) ou no header
`x-webhook-secret`, e compara em tempo constante (`crypto.timingSafeEqual`).

## Conferindo

```powershell
# origem do segredo do JWT + estado do webhook
Invoke-RestMethod https://webhook-wati.onrender.com/api/health |
  Select-Object -ExpandProperty configurado
```

```powershell
# webhook deve responder 401 quando o segredo não for enviado
try { Invoke-WebRequest -Method Post -Uri 'https://webhook-wati.onrender.com/webhook' -Body '{}' -ContentType 'application/json' -UseBasicParsing } catch { $_.Exception.Response.StatusCode.value__ }
```

## Arquivos servidos pelo painel (lista branca)

O `express.static` roda com **lista branca** (`ARQUIVOS_PUBLICOS`, no topo do
`index.js`). Só estes arquivos são públicos:

`index.html`, `app.js`, `style.css`, `login.html`, `login.css`, `login.js`,
`colaborador.html`, `colaborador.css`, `colaborador.js`,
`logo-qgc.png.jpeg`, `favicon.ico`.

Todo o resto responde `404` — inclusive `index.js`, `db.js`, `senha.js`,
`cnpj.js`, `package.json`, `prisma/`, `listas/`, `downloads/`, `backups/`,
`server.log` e qualquer `.md`/`test-*.js`. Arquivos que começam com ponto
(`.env`) também são negados (`dotfiles: 'deny'`).

> Antes dessa correção o projeto inteiro era servido: `https://webhook-wati.onrender.com/index.js`
> e `/db.js` devolviam `200`. Se criar uma tela nova, acrescente o arquivo em
> `ARQUIVOS_PUBLICOS`; sem isso o navegador recebe `404`.

```powershell
# tudo abaixo deve responder 404
'/index.js','/db.js','/package.json','/prisma/schema.prisma','/.env' | ForEach-Object {
  try { (Invoke-WebRequest -Method Head -Uri "https://webhook-wati.onrender.com$_" -UseBasicParsing).StatusCode }
  catch { "$_ -> $($_.Exception.Response.StatusCode.value__)" }
}
```

## Login (tentativas, sessão e cabeçalhos)

Regras do `POST /api/login` (módulo `login-seguranca.js`):

- **5 erros na mesma conta** → bloqueio de 1 min, dobrando até 1 h. O teto por
  IP é de **25 erros** (IP compartilhado de escritório/VPN não pode derrubar o
  time inteiro). Enquanto bloqueado a rota responde `429` + `Retry-After`.
- A resposta é **sempre a mesma frase** (`E-mail ou senha incorretos.`) para
  senha errada, e-mail inexistente e usuário desativado. O motivo real vai para
  a **Auditoria**, junto com IP e user-agent.
- Quando o e-mail não existe, o servidor gasta o mesmo tempo de `scrypt` (hash
  descartável) — sem isso, dava para descobrir conta válida pelo cronômetro.
- O cookie `qgc_token` é `HttpOnly`, `SameSite=Lax`, `Path=/`, com `Secure`
  quando a conexão é HTTPS (no Render sempre é) e validade de 8 h.
- O JWT carrega `jti`: o **logout revoga aquele token na hora**. A lista de
  revogados fica na memória do processo; se o processo reiniciar, a sessão
  continua segura porque cada requisição relê o usuário no banco (ver
  "Sessão com impressão digital" abaixo).
- POST/PATCH/DELETE em `/api` respondem `403` quando `Origin` ou
  `Sec-Fetch-Site` apontam para outro site (CSRF).

Cabeçalhos em todas as respostas: `X-Content-Type-Options: nosniff`,
`Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Permissions-Policy`,
`Cross-Origin-Opener-Policy` e HSTS (só quando a requisição é HTTPS).

- `/login`: CSP estrita (`script-src 'self'`, sem inline) e
  `Cache-Control: no-store`.
- `/`, `/admin`, `/colaborador`: CSP `CSP_PAINEL` — libera inline (o painel
  ainda usa `onclick=` e monta HTML por template), mas fecha o que importa:
  `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`,
  `object-src 'none'` e `connect-src 'self'` (script injetado não consegue
  mandar dado para fora). Também `Cache-Control: no-store`.
- `/api/*`: `Cache-Control: no-store` em toda resposta.

**Pendência conhecida:** enquanto `index.html`/`app.js` tiverem `onclick` e
`innerHTML` com texto de terceiro, a CSP do painel não pode usar
`script-src 'self'`. A próxima rodada é trocar `onclick` por
`addEventListener` e `innerHTML` por `textContent`/`escaparHtml`; só então
`'unsafe-inline'` sai.

### Contas iniciais

O seed do `db.js` cria `admin@qgcteam.com`, `colaborador@qgcteam.com` e
`vendedor@qgcteam.com` com a senha `123456`. **Troque as três em Usuários no
primeiro acesso** (a política agora exige 8+ caracteres e recusa senha comum).

O acesso de emergência com senha fixa que existia dentro do `/api/login` foi
**removido**: ele liberava admin justamente quando a consulta ao banco falhava,
ou seja, qualquer erro de banco abria o painel.

### Conferindo

```powershell
$r = Invoke-WebRequest https://webhook-wati.onrender.com/login -UseBasicParsing
$r.Headers.GetEnumerator() |
  Where-Object { $_.Key -match 'Content-Security|X-Frame|Content-Type-Options|Referrer|Strict' }
```

```powershell
# 6 senhas erradas: as 4 primeiras dão 401, a partir da 5ª vem 429
1..6 | ForEach-Object {
  try {
    Invoke-RestMethod -Method Post -Uri 'https://webhook-wati.onrender.com/api/login' `
      -ContentType 'application/json' -Body '{"email":"teste@qgcteam.com","senha":"errada"}'
  } catch { "$_ -> $($_.Exception.Response.StatusCode.value__)" }
}
```

## Segundo fator do admin (2FA)

O login do administrador pode exigir, além da senha, um código de 6 dígitos do
celular (Google Authenticator, Authy, 1Password, Microsoft Authenticator). É
TOTP padrão (RFC 6238), implementado em `login-seguranca.js` com o `crypto` do
Node — nenhuma dependência nova.

### Ligando

```powershell
node gerar-2fa.js admin@qgcteam.com
```

O script imprime o **segredo** (base32), um link `otpauth://` para ler o QR no
celular e as duas linhas para colar no Environment do Render.

| variável | valor |
| --- | --- |
| `TOTP_SEGREDO` | segredo gerado (obrigatório para ligar o 2FA) |
| `TOTP_EMAILS` | e-mails que exigem código, separados por vírgula (opcional) |

Sem `TOTP_EMAILS`, **todo usuário com papel admin** é obrigado a informar o
código. Com `TOTP_EMAILS`, só os e-mails listados.

Regras que o servidor aplica:

- senha certa + código errado/ausente → `401` com `precisaCodigo: true` (a tela
  só mostra o campo do código nesse momento);
- o código vale 30 s, com tolerância de ±30 s para relógio de celular;
- o **mesmo código não entra duas vezes** (código visto na tela/log não serve);
- erro de código entra na mesma trava de tentativas do login (5 erros = 1 min),
  então adivinhar 6 dígitos não é viável;
- sem `TOTP_SEGREDO` o painel continua só com senha e o log do boot avisa
  `2FA: desligado`.

### Conferindo

```powershell
# deve responder 401 com "precisaCodigo": true
Invoke-RestMethod -Method Post -Uri 'https://webhook-wati.onrender.com/api/login' `
  -ContentType 'application/json' -Body '{"email":"admin@qgcteam.com","senha":"SUA_SENHA"}'
```

## Sessão com impressão digital

O token leva um resumo (SHA-256 truncado) do hash da senha do momento do login.
A cada requisição o servidor relê o usuário (cache de 15 s) e derruba a sessão
quando:

- o usuário foi **excluído**;
- o usuário foi **desativado**;
- a **senha** mudou (inclusive pelo botão "Nova senha" do admin);
- o **papel** mudou (admin → colaborador).

O papel usado nas rotas é sempre o do **banco**, nunca o do token. Antes disso,
desativar alguém no painel não expulsava a pessoa: a sessão seguia valendo até
o `exp` (8 h).

## Limite de requisições

| rota | teto por IP | janela |
| --- | --- | --- |
| `/api/*` | 300 | 1 min |
| `/webhook` | 120 | 1 min |

Estourou → `429` + `Retry-After`. O painel faz polling de presença a cada 30 s,
então 300/min dá folga para uma pessoa usando o sistema; o teto existe para
cortar varredura de contatos e rajada que esgota o pool do Postgres. O contador
fica na memória do processo (mesma escolha do controle de presença): reiniciou
o Render, o contador zera.

## Contas com senha de exemplo

No boot o servidor testa `123456`, `senha123` e `admin123` contra todas as
contas e grita no log:

```
==================================================
 ATENCAO: conta(s) com senha de exemplo
 - admin@qgcteam.com
==================================================
```

A mesma lista aparece em `/api/health` (`seguranca.senhasDeExemplo`).

## Smoke test da blindagem

Com o servidor em modo demo e 2FA ligado:

```powershell
$env:MODO_DEMO='1'; $env:PORT='3211'
$env:TOTP_SEGREDO='<segredo>'; $env:TOTP_EMAILS='admin@qgcteam.com'
node index.js            # uma janela
node smoke-blindagem.js  # outra janela
```

`smoke-blindagem.js` confere 21 pontos: senha sem código, código errado, código
certo, reuso do código, rota fechada sem cookie, `/api/health`, cache, CSP de
`/login` e `/admin`, sessão do colaborador morrendo ao ser desativado, CSRF e o
`429` da rajada. Os testes unitários ficam em `test-painel-seguro.js`, que roda
junto no `npm test` (inclui os vetores oficiais do RFC 6238).

## Isolamento dos colaboradores

- Cada lead pertence ao vendedor gravado em `clientes.vendedor_email`, que é
  preenchido quando a campanha é disparada para aquele vendedor
  (`/api/campanhas` → worker → `atribuirVendedor`).
- O colaborador só lista e abre leads cujo `vendedor_email` seja o e-mail da
  sessão. A regra vale no servidor: `/api/clientes`, ficha, mensagens, status,
  envio e finalização respondem `403` para leads de outra pessoa.
- O administrador continua vendo tudo. Dashboard, logs, campanhas, listas,
  canais, auditoria, usuários e o SSE (`/api/eventos`) são exclusivos do admin.
- Leads sem dono (importados direto em Listas, antes de uma campanha) ficam
  visíveis apenas para o admin.
- Se uma campanha posterior enviar para o mesmo telefone com outro vendedor,
  o dono passa a ser o vendedor da campanha mais recente.

## Limpeza do histórico de conversas

No painel admin, em **Conversas**, use **⬇ Backup** antes de
**🧹 Limpar histórico**. A limpeza:

- apaga `mensagens`;
- limpa `clientes.mensagem` (a prévia na lista);
- apaga os textos em `eventos_wati` (Atividade Wati);
- mantém clientes, fichas, campanhas, usuários e auditoria.

Também é possível rodar localmente com o `DATABASE_URL` real:

```powershell
node scripts/backup-limpar-conversas.js                  # só backup
node scripts/backup-limpar-conversas.js --confirmar=LIMPAR
```

O script grava o backup em `backups/` antes de apagar e se recusa a rodar no
modo demo (sem `DATABASE_URL` válida).

## Reset dos dados de teste (clientes + conversas + listas)

Em **Conversas**, o botão **🧨 Limpar tudo** faz o reset completo dos dados de
teste de uma só vez (somente administrador):

- apaga todos os `clientes` (as fichas ficam dentro do próprio cliente);
- apaga `mensagens` e limpa as prévias das conversas;
- apaga todas as `listas` importadas;
- apaga os textos de mensagens da Atividade Wati;
- mantém campanhas, usuários, canais, configurações e a auditoria.

A rota exige confirmação digitada (`confirmar: "LIMPAR TUDO"`):

```http
GET  /api/dados/status   -> { clientes, listas, campanhas, mensagens, ... }
POST /api/dados/limpar   { "confirmar": "LIMPAR TUDO", "incluirEventosWati": true }
```

A limpeza grava um registro em **Auditoria** e avisa os painéis abertos pelo
SSE. Use **⬇ Backup** antes: o backup atual baixa apenas as conversas, então
clientes e listas precisam ser exportados separadamente se forem necessários
depois.

## Senhas dos usuários

As contas criadas no primeiro boot usam `123456` (`admin@qgcteam.com`,
`colaborador@qgcteam.com`, `vendedor@qgcteam.com`). Troque em **Usuários** no
painel admin e apague/desative quem não usa mais.

A política de senha (em `login-seguranca.js`) recusa menos de 8 caracteres,
senhas comuns (`123456`, `senha123`, `qwerty`...), sequências/repetições e
senha igual ao e-mail ou ao nome. Vale para criar usuário e para **Nova senha**
no painel. Cada login e cada falha de login entram em **Auditoria** com IP e
user-agent; 5 erros na mesma conta bloqueiam novas tentativas por 1 min.
