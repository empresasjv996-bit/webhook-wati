# Verificação SpyHub (aba Contatos)

Motor que confere, no [app.spyhub.io](https://app.spyhub.io), se o CPF de uma
persona possui telefone terminando nos 4 dígitos que vieram no dump. O painel
mostra **aprovados** (telefone confere) e **reprovados** (não confere / erro),
com exportação em CSV e TXT.

Substitui o trabalho manual de abrir o SpyHub, digitar o CPF e comparar número
por número. Tudo roda no servidor: o navegador do painel só envia o texto e
acompanha o progresso.

> Retomando o trabalho? Leia `CONTINUAR.md` (estado atual e próximos passos) e
> rode `node estado-spyhub.js` / `node estado-spyhub.js --diag`.
> Handoff completo de deploy/diagnóstico (para Cline/outra IA): `HANDOFF-CLINE.md`.

## Como funciona

```
cola a lista / envia o arquivo
        │  POST /api/spyhub/verificar   { texto }
        ▼
spyhub-parser.js  →  CPF válido + 4 finais + ficha original
        │  job em memória (1 por vez)
        ▼
spyhub.js  →  Chrome dedicado (CDP) → login → módulo (tracker/cpf-top/avancada) → CPF
        │  varre o resultado procurando telefone com o final pedido
        ▼
GET /api/spyhub/jobs/:id   (polling de 1,5 s na tela)
        │
        ├─ aprovados  → GET /api/spyhub/jobs/:id/aprovados.csv
        └─ reprovados → GET /api/spyhub/jobs/:id/reprovados.txt
```

- Usa o mesmo esquema do `extrator.js`: Chrome via CDP, sem puppeteer.
- Chrome, porta e perfil são **próprios** (`CDP_PORT_SPYHUB`, perfil
  `qgc-painel-spyhub`), então pode rodar junto com o `extrator.js` (CLI).
- **Sete módulos** de consulta, **cota própria em cada URL**: quando uma estoura,
  o motor repete o mesmo CPF no seguinte (veja
  [Módulos de consulta](#módulos-de-consulta-cota-por-url)).
- A tela abre na aba **NOME**; o motor clica em `#li_module_cpf` (aba **CPF**),
  espera `#tab_cpf input[name="cpf"]` ficar visível, digita e clica no
  **CONSULTAR** do painel.
- Só o que **aparece depois** do clique conta como resultado (`textoNovoDepois`):
  as instruções fixas da tela também falam em "não encontrado" e geravam
  reprovação falsa.
- Só um job por vez (`409` se já existir verificação em andamento).
- O job vive em memória: se o servidor reiniciar, a tela avisa e pede para
  rodar de novo.

## Módulos de consulta (cota por URL)

O SpyHub limita **cada URL** de consulta (100 ou o total do plano — quando a página
mostra um selo de verdade, tipo `12/100`, o total vem dele; sem selo, vale
`SPYHUB_COTA_MODULO`). O motor usa os módulos nesta ordem e troca sozinho quando a
cota acaba (o aviso de limite da própria página é o que confirma o esgotamento):

| # | Módulo | URL | Busca |
| --- | --- | --- | --- |
| 1 | Consulta Tracker | `https://app.spyhub.io/search/tracker` | CPF |
| 2 | Consulta CPF TOP | `https://app.spyhub.io/search/cpf-top` | CPF |
| 3 | Consulta Localize | `https://app.spyhub.io/search/localize` | CPF |
| 4 | Consulta Completa | `https://app.spyhub.io/search/completa` | CPF |
| 5 | Consulta CADSUS | `https://app.spyhub.io/search/cadsus` | CPF |
| 6 | Consulta P.Física | `https://app.spyhub.io/search/pessoa-fisica` | CPF (aba 2: NOME \| NOME IDENTICO \| **CPF** \| TITULO) |
| 7 | Consulta P.Física PRO | `https://app.spyhub.io/search/avancada-pro` | nome + ano/mês + cidade |
| 8 | Consulta Avançada | `https://app.spyhub.io/search/avancada` | nome + nascimento + cidade |

- **A P.Física é `/search/pessoa-fisica`** (não `/search/avancada`!). A tela abre
  na aba NOME, mas o CPF fica na **2ª aba** — o motor clica nela (`#li_module_cpf a`)
  e digita no `input[name="cpf"]`, igual ao Tracker. O `/search/avancada` é outra
  consulta ("Avancada": mesma base da P.Física, mas filtra por nascimento/estado/
  cidade) e só aceita NOME; ele e a P.Física PRO ficam como reserva por nome.

- **O Tracker vem primeiro na ordem padrão** porque é o módulo que devolve o
  número certo; as outras URLs de CPF (Localize, Completa, CADSUS) existem só
  como **reserva de cota** — entram quando o Tracker/CPF TOP chegam ao limite.
- A ordem **não** é a dos cartões do painel: quem manda é a lista acima. Para
  trocar, use `SPYHUB_MODULOS_URLS` (no `.env` ou no ambiente), na ordem em que
  você quer consumir a cota — ex.: `avancada,tracker,cpf-top,...` faz a
  **P.Física** (busca por NOME) rodar antes do Tracker. Reinicie o painel depois.
- Os dois últimos **não têm campo de CPF**: a consulta é pelo **nome da persona**
  (o `Nome Persona` do dump/CSV). Se o registro não tiver nome, o módulo é pulado
  sem gastar crédito e o CPF segue para o próximo.

- Antes de cada consulta o motor lê o selo **`usadas/total`** da página (e do
  card do módulo, quando a tela lista os módulos com cota) — se estiver cheio,
  pula para o próximo módulo. Selo que não aparece não impede nada: o aviso de
  limite da própria página é que marca o módulo como esgotado.
- Se o site responder com aviso de limite no meio da consulta, aquele CPF é
  repetido no módulo seguinte (a consulta recusada não gasta crédito e o CPF
  **não** vai para reprovados).
- Consulta aprovada/reprovada continua igual: só muda qual módulo respondeu —
  o log do job mostra `[Consulta Tracker]` no fim da linha e o CSV/TXT não mudam.
- Só para tudo quando **todos** os módulos estão no limite (erro `limite`, com o
  selo de cada módulo na mensagem). Depois de `SPYHUB_REVALIDAR_MODULO_MS` o motor
  confere os selos de novo, então a cota renovada volta a ser usada sozinha.
- Para ver o selo/campos/botões de cada módulo sem gastar consulta:
  `node spyhub.js modulos`.

### Mapa dos módulos do painel (`spyhub-modulos.json`)

`node spyhub.js mapear` lê o **menu do SpyHub**, visita cada módulo e grava em
`spyhub-modulos.json` (gitignored, um por máquina):

| Campo | Para que serve |
| --- | --- |
| `nome` / `url` | módulo e a URL que tem a própria cota |
| `selo` | `usadas/total` lido na tela, quando a tela mostra um selo de verdade (vazio se não achou; `dd/mm/aaaa` do relógio é descartado) |
| `aceitaCpf` | `true` só quando a aba/campo de CPF existe |
| `aceitaNome` | `true` quando a tela só consulta por NOME (avancada/avancada-pro) |
| `camposNome` | o que a busca por nome pede (`nome`, `ano`, `mes`, `cidade`, `nascimento`) |

- O motor carrega esse mapa ao iniciar: os sete módulos curados vêm primeiro e os
  **módulos novos descobertos entram no fim da fila** — é a reserva de cota que
  não aparece no código.
- Módulo com `aceitaCpf: false` e `aceitaNome: true` entra na fila como **reserva
  por nome**: o motor digita o `Nome Persona` do registro (mais nascimento/ano+mês
  e cidade quando a tela pede) e procura o telefone com o final pedido.
- Módulo sem CPF e sem campo de NOME reconhecido começa fora da fila
  (`motivo: página sem campo de CPF (só nome)`), então nem é visitado: não gasta
  clique nem consulta.
- Módulo com selo cheio (`12/12`) também já começa esgotado; depois de
  `SPYHUB_REVALIDAR_MODULO_MS` o motor confere de novo.
- `mapear` **não consulta ninguém** (0 crédito). Depois de rodar, reinicie o
  painel para ele carregar o mapa novo (`node spyhub.js fechar` + abrir de novo
  também resolve o Chrome).
- Use `SPYHUB_MODULOS_MAPA` para apontar o mapa para outro arquivo, e
  `SPYHUB_MODULOS_URLS` quando quiser fixar a lista/ordem
  à mão — pode ficar no `.env`, que o motor lê junto com as credenciais (nesse
  caso o mapa só informa selo/`aceitaCpf`).

## Formatos aceitos

**1. Dump colado (vários blocos).** Blocos separados por linhas de `=====`; se
o separador não vier, o parser quebra no próximo `CNPJ:` depois de um
`CPF Persona:`. Campos reconhecidos:

| Campo | Usado para |
| --- | --- |
| `CNPJ` | identificação do aprovado (formatado) |
| `CPF Persona` | CPF consultado (precisa passar no dígito verificador) |
| `Final visivel` | os 4 dígitos procurados |
| `Telefone cadastro` | alternativa para os 4 finais |
| `Telefone desmascarado` | telefone exibido no CSV |
| `Razao Social` / `Nome Fantasia` | identificação |
| `Logradouro`, `Bairro`, `Cidade`, `CEP` | endereço montado para o CSV |

Blocos sem CPF válido ou sem final são listados como **ignorados** (não
consomem consulta no SpyHub). Registros repetidos (mesmo CPF + mesmo final)
entram uma única vez.

**2. CSV.** A primeira linha precisa ter cabeçalho com `cpf` e (`final` ou
`telefone_cadastro` ou `telefone_desmascarado`). Separador `;`, tabulação ou
vírgula é detectado sozinho; aspas duplas são respeitadas. Colunas aceitas
(com ou sem acento): `cnpj`, `cpf`/`cpf_persona`, `razao_social`,
`nome_fantasia`, `telefone_desmascarado`, `endereco`, `final`,
`telefone_cadastro`, `ficha`.

## Configuração (.env)

```dotenv
SPYHUB_USUARIO=seu-usuario
SPYHUB_SENHA=sua-senha
```

Opcionais:

| Variável | Padrão | Para quê |
| --- | --- | --- |
| `CDP_PORT_SPYHUB` | `9226` | porta do Chrome dedicado do SpyHub |
| `SPYHUB_TENTATIVAS` | `3` | tentativas por CPF antes de reprovar |
| `SPYHUB_INTERVALO_MS` | `1200` | pausa entre consultas (evita bloqueio) |
| `SPYHUB_ESPERA_RESULTADO` | `25000` | tempo máximo esperando o resultado de um CPF |
| `SPYHUB_ESPERA_DESAFIO` | `45000` | tempo máximo esperando a verificação do Cloudflare liberar |
| `SPYHUB_RESGATES_CLOUDFLARE` | `2` | quantas vezes a lista pode parar para liberar o Cloudflare (`liberar` automático) e repetir o mesmo CPF antes de abortar |
| `SPYHUB_ESPERA_LOGIN` | `40000` | tempo máximo esperando o login |
| `SPYHUB_MAX_REGISTROS` | `500` | teto de registros por job |
| `SPYHUB_URL` / `SPYHUB_LOGIN_URL` | app.spyhub.io | URLs alternativas do painel/login |
| `SPYHUB_MODULOS_URLS` | tracker, cpf-top, localize, completa, cadsus, avancada-pro, avancada | lista de módulos (na ordem em que a cota é consumida), separada por vírgula — vale no `.env` ou como variável de ambiente |
| `SPYHUB_MODULOS_MAPA` | `spyhub-modulos.json` | mapa dos módulos do painel gerado por `node spyhub.js mapear` |
| `SPYHUB_BUSCA_URL` | — | troca só a URL do 1º módulo (compatibilidade) |
| `SPYHUB_COTA_MODULO` | `100` | consultas por módulo quando o selo da tela não aparece |
| `SPYHUB_REVALIDAR_MODULO_MS` | `600000` | tempo até conferir de novo um módulo marcado como esgotado |
| `EXTRATOR_HEADLESS` | automático | `1` roda sem janela (o login com captcha pede janela) |

As credenciais ficam **somente** no `.env` (que está no `.gitignore`); o código
não tem usuário/senha e a tela nunca recebe a senha.

## CLI (teste local, sem painel)

```bash
node spyhub.js analisar listas/spyhub.txt   # só o parser: mostra válidos/ignorados
node spyhub.js testar   listas/spyhub.txt   # abre o Chrome e consulta de verdade
node spyhub.js modulos                      # selo X/Y, campos e botões de cada módulo
node spyhub.js mapear                       # TODOS os módulos do painel + selo + aceita CPF -> spyhub-modulos.json
node spyhub.js pagina [url]                 # tela atual (ou a url): campos, abas CPF e print (debug-spyhub.png)
node spyhub.js aba [url]                    # testa a troca para a aba CPF e mostra os painéis
node spyhub.js campo [cpf] [url]            # digita o CPF e mostra ONDE ele entrou (não clica em CONSULTAR)
node spyhub.js campos [url]                 # estado de cada campo (visível? desabilitado? oculto?) sem digitar
node spyhub.js nome "FULANO DA SILVA" [url] [nascimento] [cidade]   # preenche a busca por nome (não consulta)
node spyhub.js liberar                      # abre o 1º módulo e espera o Cloudflare liberar
node spyhub.js status                       # Chrome aberto? credenciais? job atual?
node spyhub.js fechar                       # fecha o Chrome do SpyHub
```

`modulos`, `mapear`, `pagina`, `aba`, `campo`, `campos` e `nome` **não consomem consulta** — só leem a tela
(no `campo` o CPF é digitado e o campo é limpo de novo, sem clicar em CONSULTAR; no
`nome` acontece o mesmo com o nome/nascimento/cidade).
`campo` é o teste direto do bug "CPF foi para o nome": ele imprime o seletor
escolhido e o valor que ficou no campo.

`pagina` também não gasta consulta: ele só **lê a aba que já está aberta**
(URL, campos, botões, abas e iframes), imprime e salva `debug-spyhub.png` e
`debug-spyhub.txt` na pasta do projeto. É o primeiro comando a rodar quando
aparecer "Tempo esgotado esperando o resultado" — dá para ver exatamente o que
está na tela sem abrir o Chrome na mão.

`liberar` serve para o Cloudflare: abre o 1º módulo e espera a tela
"Executando verificação de segurança" sumir (até 3 rodadas de
`SPYHUB_ESPERA_DESAFIO`). Rode antes de disparar a lista quando o job parar com
o aviso de verificação do Cloudflare.

### Aba CPF (Tracker / CPF TOP)

No Tracker e no CPF TOP a tela abre na aba **NOME** (NOME | CPF | ÓBITO | PERFIL
| PARTICIPAÇÕES | SITUAÇÃO). O item real é
`<li id="li_module_pf_cpf"><a href="#tab_pf_cpf" data-toggle="tab">CPF</a></li>`
e o campo, depois da troca, é `input[name="cpf"]` dentro de `#tab_pf_cpf`.

O motor clica no item CPF, **marca PESSOA FÍSICA** e confirma que o campo de CPF
apareceu antes de digitar. Se a aba não abrir, ele para com
`A aba CPF não abriu ... o CPF iria para o nome` (erro fatal `aba-cpf`) em vez de
consultar o nome errado e queimar um crédito.

### Módulos `/search/avancada` e `/search/avancada-pro` (só nome)

Esses dois **não têm campo de CPF**: a busca é por **NOME**. O motor usa o
`Nome Persona` do registro e preenche o que a tela pede:

| Módulo | Campos da tela |
| --- | --- |
| `/search/avancada-pro` | `nome`, `ano`, `mes`, `cidade` |
| `/search/avancada` | `nome`, `nascimento`, `cidade` |

- O nome vem do dump/CSV (`Nome Persona`). Nascimento e cidade vêm dos rótulos
  `Data Nascimento`/`Cidade` — se o dump não trouxer, só o nome é digitado.
- Depois do CONSULTAR o motor procura o telefone com o final pedido no que
  apareceu de novo na tela. Sem telefone correspondente, o registro é reprovado
  como nos outros módulos (o retorno do site vai no motivo).
- Registro **sem nome** não gasta crédito: o módulo é pulado (código `sem-nome`)
  e o CPF segue para o próximo módulo.
- Para conferir o formulário sem consultar: `node spyhub.js modulos` mostra
  `camposNome` de cada URL.

`testar` imprime aprovados/reprovados no console, salva `aprovados-spyhub.csv`
e `reprovados-spyhub.txt` no diretório atual e **encerra o processo ao terminar**
(fecha o socket CDP; a janela do Chrome continua aberta para a próxima consulta).

### Windows CMD (atalho)

Na raiz do projeto: dê dois cliques em `spyhub-cmd.bat` (ou arraste o `.txt`/`.csv` para cima
dele), ou rode:

```cmd
spyhub-cmd.bat listas\minha-lista.csv
spyhub-cmd.bat
```

O `.bat` fixa o diretório do projeto (o motor lê o `.env` do cwd), aceita arrastar-e-soltar,
mostra o resultado e deixa o Chrome aberto — a próxima execução é mais rápida (a primeira,
com o Chrome fechado, paga o cold start e o login).

Para acelerar em lote, opcionalmente reduza `SPYHUB_INTERVALO_MS` (padrão 1200; ex.: 600)
com moderação — intervalo muito curto aumenta o risco de bloqueio. Não reduza
`SPYHUB_ESPERA_RESULTADO` sem necessidade: ele é a paciência para a SPA carregar.

## E2E do caminho do painel (ao vivo)

`node e2e-spyhub-rota.js [arquivo.csv|txt]` sobe um Express mínimo com a **rota real**
(`routes/contatos-spyhub.js`) e o motor real — sem banco, sem worker de campanhas e sem
Wati — e valida `POST /verificar` (202), o polling do job, o CSV de aprovados (BOM
conferido byte a byte) e o TXT de reprovados. Cada execução consome consulta no SpyHub;
não faz parte do `npm test`. Sem argumento usa `listas/spyhub-aprovado.csv` (fora do git).

## E2E visual do painel (modo demo)

Valida o caminho completo **pela tela**: abre um Chrome próprio (CDP 9230), faz login
admin, entra em Contatos → Verificação SpyHub, cola o CSV, executa a verificação e
confere log, tabela, toasts e exportações (CSV com BOM e TXT). Salva screenshots em
`diagnostico/` (fora do git). Também consome 1 consulta no SpyHub.

```powershell
# terminal 1 — painel em modo demo (banco em memória, Wati sem token)
$env:MODO_DEMO='1'; $env:WATI_TOKEN=''; $env:WATI_NUMERO=''
$env:PORT='3100'; $env:JWT_SECRET='e2e-local-demo-2026'; node index.js

# terminal 2
node e2e-painel-visual.js
```

Resultado esperado (26/11): `1/1 (100%) — concluído`, `csvStatus=200`, `csvBom=true`,
`txtStatus=200` e dois toasts "Exportação gerada.". O painel real/de produção não é
tocado por esse harness; `index.js` fora do modo demo inicia o worker de campanhas.

## Erros que interrompem o job

`sem-chrome`, `sem-credenciais`, `login-recusado`, `captcha`, `limite`,
`login`, `campo-login`, `aba-cpf` — a verificação para na hora e a tela mostra o motivo.
Falhas passageiras (timeout, resultado vazio) tentam de novo até
`SPYHUB_TENTATIVAS` e, se persistirem, o CPF vai para os reprovados com o
motivo.

O erro `limite` **só** acontece quando os três módulos estão esgotados — a troca
de módulo no meio do caminho é automática e não interrompe o job.

O código `sem-cpf` não interrompe o job: o módulo que só consulta por nome
(`/search/avancada`) é marcado com `página não aceita consulta por CPF (só nome)`
e o mesmo CPF é repetido no próximo módulo, sem digitar nada.

## Exportações

- **Aprovados (CSV, `;`, com BOM UTF-8):** `cnpj;cpf_persona;nome;razao_social;nome_fantasia;telefone_desmascarado;endereco`.
  O `nome` é o da persona, lido de `Nome Persona:` / `Nome:` / `Nome completo:` no dump
  (ou da coluna `nome`/`nome_persona`/`nome_completo` no CSV); sem esse campo a célula
  fica vazia. Ponto e vírgula dentro do texto vira vírgula para não quebrar colunas.
- **Reprovados (TXT):** para cada registro, `### CPF - finais XXXX - motivo`,
  seguido da ficha original completa (pronta para conferir/reprocessar).

## Como rodar no seu PC (atalho de duplo clique)

O motor precisa de um Chrome instalado, então a tela do painel só executa onde
existe navegador: no seu Windows — não no runtime Node do Render.

1. Duplo clique em **`abrir-painel-spyhub.bat`**: sobe o painel em `MODO_DEMO=1`
   na porta 3100 e abre o navegador. Se já existir um painel na porta, o atalho
   apenas abre o navegador (não sobe um segundo servidor).
2. Entre com `admin@qgcteam.com` / `123456` e abra **Contatos ▾ → Verificação SpyHub**.
3. Cole a lista e clique em **Executar Verificação**.

No modo demo o banco é em memória e o envio da Wati fica desligado
(`banco.modoDemo` curto-circuita o envio), mas as credenciais do SpyHub vêm do
`.env`: a consulta é real, 1 crédito por CPF. Feche a janela (ou Ctrl+C) para
encerrar.

Equivalente por terminal:

```powershell
$env:MODO_DEMO='1'; $env:PORT='3100'; node index.js
```

Sem painel, direto no motor:

```powershell
node spyhub.js analisar listas\entrada.txt   # grátis: valida o formato da lista
node spyhub.js testar   listas\entrada.txt   # consulta real -> aprovados-spyhub.csv + reprovados-spyhub.txt
```

O `testar` sobrescreve `aprovados-spyhub.csv` e `reprovados-spyhub.txt` a cada
execução; renomeie se quiser histórico. O painel guarda o job só em memória —
baixe os exports antes de encerrar o Node.

## Problemas comuns

| Sintoma | Causa / solução |
| --- | --- |
| "Chrome não encontrado" | instale o Chrome ou defina `CHROME_PATH` |
| "Informe SPYHUB_USUARIO e SPYHUB_SENHA no .env" | faltam as credenciais no `.env` |
| Login não passa | captcha/2FA: rode com janela visível e faça o login uma vez; o perfil é reaproveitado |
| "Campo de busca de CPF não encontrado (... Campos visíveis: ...)" | a SPA ainda estava montando ou a aba CPF não abriu; o erro lista os campos visíveis. Rode `node spyhub.js pagina` para ver URL/abas/campos ao vivo |
| "A aba CPF não abriu ... o CPF iria para o nome" | o item CPF da barra (NOME \| CPF \| ÓBITO ...) não trocou de aba; nada foi consultado. Rode `node spyhub.js aba` para ver os painéis e `node spyhub.js campo <cpf>` para ver o campo escolhido |
| Log com "não tem campo de CPF -> trocando para o próximo módulo" | comportamento esperado no `/search/avancada` (busca por nome): nada é digitado e o CPF é repetido no próximo módulo |
| "pedindo verificação do Cloudflare (Executando verificação de segurança)" | o Chrome caiu no desafio do Cloudflare: nada foi consultado. Espere/clique em Verificar na janela, rode `node spyhub.js liberar` e dispare a lista de novo. Durante a lista o job já tenta sozinho (`resgate 1/2`, `Sessão liberada — repetindo o CPF`) antes de abortar |
| Tentativa 1/3 com "Campos visíveis: nenhum" e aprovação no retry | hidratação lenta da SPA: a primeira tentativa navega e não acha campo; o retry repete a busca e segue. Não é preciso fazer nada |
| "Campo de busca de CPF não encontrado" com `[name=cpf]` na lista de campos | o formulário ficou travado (campo `disabled`/`readonly` depois de uma consulta que não voltou). O motor solta o atributo, tenta de novo e, na 3ª tentativa, recarrega o módulo. Para ver o estado exato sem gastar consulta: `node spyhub.js campos` (mostra `DESABILITADO`/`SOMENTE-LEITURA` por campo) |
| `node spyhub.js testar` imprimia e não voltava ao prompt | corrigido: `encerrarCli()` no `finally` fecha o socket CDP e solta o Chrome sem matar a janela. Se restar processo antigo de versões anteriores, encerre com `taskkill /PID <pid> /F` |
| Todos reprovados com "não retornou resultado" | confira `SPYHUB_MODULOS_URLS` e se a conta tem saldo/consulta liberada; o motivo real aparece em "Retorno do site" |
| Job parou com "Nenhum módulo do SpyHub aceitou a consulta agora" | os módulos com cota chegaram a `100/100` no dia **ou o painel está com o motor antigo em memória**. Rode `node spyhub.js modulos` para ver os selos e reinicie o painel (`node index.js`) depois de mexer no `spyhub.js`/no mapa |
| Job parou com "Todos os módulos do SpyHub estão indisponíveis" | todos os 7 módulos estão marcados (limite real ou tela de nome sem campo). Reinicie o painel para zerar as marcas e espere a cota renovar |
| Log com "Módulo Consulta P.Física no limite -> trocando..." | comportamento esperado: aquele CPF foi repetido no próximo módulo (não é erro) |
| `409` ao executar | já existe verificação rodando; aguarde ou feche/reabra a aba |

## Testes

```bash
node test-spyhub-parser.js   # parser + motor + rotas + tela (sem rede)
npm test                     # inclui o teste acima na suíte
node estado-spyhub.js        # estado do motor + próximos passos (CONTINUAR.md)
node estado-spyhub.js --diag # + sonda ao vivo no Chrome (aba, campo, botão)
node e2e-spyhub-rota.js      # E2E ao vivo da rota (consome consulta)
node e2e-painel-visual.js    # E2E visual pela tela em modo demo (consome consulta)
```

O teste de rotas chama o router em memória (sem abrir porta) e não faz nenhuma
consulta real ao SpyHub. Os dois E2E são ao vivo e ficam fora do `npm test`.
