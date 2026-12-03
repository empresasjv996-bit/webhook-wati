# Trocar a conta da Wati (desvincular uma e conectar outra)

> Resposta curta: **sim, dá para trocar sem mexer em código.** A conta da Wati
> não fica gravada no painel nem no banco — ela vem de variáveis de ambiente do
> Render (`WATI_TOKEN`, `WATI_NUMERO`, `WATI_TENANT`, `WATI_HOST`). Trocar esses
> valores e salvar reinicia o serviço já com a conta nova.

---

## 1. Antes de trocar (para não perder envio)

| Item | Por quê |
| --- | --- |
| **Pause as campanhas ativas** (Painel → Campanhas → Pausar) | Elas continuam tentando enviar pelo token antigo e vão falhar em série. |
| **Anote o número e o tenant atuais** (Canais mostra Número/Tenant/Host/Token mascarado) | Serve para voltar atrás se a conta nova não der certo. |
| **Confira os templates usados nas campanhas** | Template aprovado é por conta: o mesmo nome pode não existir (ou não estar aprovado) na conta nova. |
| **Não apague as listas** | Listas e contatos do painel ficam no seu Postgres, não na Wati. |

---

## 2. Onde pegar os dados da conta nova (no painel da Wati)

1. **Token de API**: Wati → *Settings* (engrenagem) → **API Access** / *API Token*.
   Copie o token da conta nova (é um JWT longo).
2. **API Endpoint**: Wati → **API Docs** (ou *Settings → API*). Aparece algo como
   `https://live-mt-server.wati.io/5511999999999`.
   - o que vem **antes** da última barra é o `WATI_HOST`;
   - o que vem **depois** é o `WATI_TENANT` (normalmente é o número da conta).
3. **Número conectado** (`WATI_NUMERO`): o WhatsApp conectado nessa conta, só
   dígitos, com DDI. Ex.: `5511999999999`.

> Se a conta nova estiver em outro servidor (a Wati usa endpoints diferentes por
> região/plano), o `WATI_HOST` muda também — é por isso que ele é configurável.

### Conferir a conta antes de aplicar

```powershell
npm run wati:conta -- --token=COLE_O_TOKEN --endpoint=https://live-mt-server.wati.io/5511999999999 --numero=5511999999999
```

O script (`verificar-conta-wati.js`) faz as mesmas chamadas do painel e mostra:
conexão OK/401/404, quantos templates e broadcasts a conta tem, avisos de
tenant x número e o bloco `WATI_HOST/WATI_TENANT/WATI_NUMERO` pronto para colar
no Render. O token aparece mascarado (começo/fim/tamanho) e nunca é gravado.

Também aceita `--json` (para colar em outro chat) e, sem argumentos, lê
`WATI_TOKEN`/`WATI_NUMERO`/`WATI_TENANT`/`WATI_HOST` do `.env` ou do ambiente.


---

## 3. Trocar no Render

Render → serviço do painel → **Environment** → editar e salvar:

```env
WATI_TOKEN=token_novo_da_conta_nova
WATI_NUMERO=5511999999999
WATI_TENANT=5511999999999
WATI_HOST=https://live-mt-server.wati.io
```

- Salvar dispara **deploy/restart automático** — não precisa de commit.
- `WATI_TENANT` pode ficar vazio quando é igual ao número (o código usa o número
  como tenant por padrão).
- `WATI_HOST` pode ficar vazio quando a conta nova é do servidor padrão.

---

## 4. Webhook na conta nova

O painel **não** troca o webhook sozinho: ele é cadastrado dentro da Wati.

1. Painel → **Canais** → bloco *Webhook seguro* → copie a URL
   (`https://webhook-wati.onrender.com/webhook?token=...`).
2. Na conta nova da Wati: *Settings → Webhook* (ou *API → Webhook*) → cole essa
   URL e marque os eventos de mensagem/entrega/leitura.
3. Envie uma mensagem de teste para o número novo: ela deve aparecer em
   **Logs** do painel em segundos.

> ⚠️ Se `WEBHOOK_SECRET` estiver definido no Render, o `?token=` da URL precisa ser
> exatamente esse valor — senão a Wati recebe `401` e os eventos não entram
> (ver `SEGURANCA.md`).

---

## 5. Desvincular o número antigo na Wati

Na conta antiga: *Channels / Número* → **Disconnect** (ou *Logout*) e remova o
webhook antigo. Depois, na conta nova: **Connect** e leia o QR Code com o
WhatsApp do número que vai operar.

> O WhatsApp só aceita **um** sistema conectado por número por vez; se o número
> for o mesmo, a conta antiga precisa ser desconectada antes de conectar na nova.

---

## 6. Validar a troca

1. **Canais** no painel → Número, Tenant e Token devem mostrar os valores novos.
2. **Testar conexão** → precisa responder *Conexão OK* com o tempo em ms.
3. **Campanhas → Templates** → devem listar os templates da conta nova.
4. Envie uma mensagem avulsa pelo painel e confira a chegada no WhatsApp.
5. **Logs** → o evento do webhook aparece com o número novo.

---

## 7. O que continua e o que para

| Continua | Para / precisa de atenção |
| --- | --- |
| Usuários, listas e contatos do painel | Estatísticas (entregues/lidos) das campanhas antigas param de atualizar |
| Histórico de mensagens e `eventos_wati` já gravados | Campanhas pausadas/ativas precisam ser revisadas (templates e número) |
| Configurações do banco, senhas, 2FA | Contatos que existiam só na conta antiga da Wati (o código recria no envio) |

---

## 8. Voltar atrás

Basta recolocar os quatro valores antigos no Environment do Render e salvar.
Nada do banco é apagado na troca, então o painel volta ao estado anterior.
