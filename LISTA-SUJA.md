# Listas — importação de contatos

> QGC TEAM by JV · Painel admin · Documento interno
> A tela **Listas** tem um fluxo único: colar a lista (em qualquer formato) → conferir as colunas → importar na Wati.

---

## 1. O que a tela faz

| Passo | O que acontece |
|---|---|
| **Nome da lista** | Identifica a lista em *Listas salvas* e no histórico. |
| **Cole a lista em qualquer formato** | Caixa de passagem (`#lista-bruta`): aceita texto de Excel, WhatsApp, banco, PDF, com `;`, `,`, Tab, `\|`, dois espaços ou um contato por linha, com ou sem cabeçalho, telefone com máscara (`(11) 96666-5544`, `+55 11 9…`) e CPF/CNPJ/e-mail na mesma linha. O botão **✨ Deixar no formato de envio** roda `organizarLista()` e escreve o resultado na caixa de baixo, já com o vínculo de colunas aberto. |
| **Formato que vai para a Wati** | `#lista-texto`: o formato de envio (`telefone;nome;{{1}};{{2}}`). É o que vai para *Analisar colunas* e para a importação. |
| **Arquivo** | `.csv`/`.txt` (lido no navegador com `FileReader`) cai na caixa de qualquer formato e passa pela mesma conversão (`lerArquivoLista`). |
| **Analisar colunas** | Faz o parse (`lerTabelaCsv`) e mostra um seletor por coluna. |
| **Vincule as colunas** | `telefone` (obrigatório), `nome`, *Variável do template* (`{{1}}`, `{{2}}`…) ou atributo (fixo ou personalizado). O que ficar em *Ignorar coluna* não vai para a Wati. O painel lembra o de/para em `localStorage` (`qgc-mapa-lista`). |
| **✓ Verificar e completar números** | `POST /api/telefones/verificar`: completa DDI/9º dígito e troca a célula pelo número no formato Wati. |
| **Enviar os contatos para a Wati** | Marcado por padrão: depois de gravar, manda os contatos em lotes de 20 (`POST /api/wati/contatos`). |
| **Importar lista** | `POST /api/listas` grava a lista (`{ nome, contatos }`); as colunas extras viram `clientes.atributos` e aparecem na ficha do cliente (painel admin e painel do vendedor). |
| **Listas salvas** | Tabela com nome, contatos, data e lixeira (`DELETE /api/listas/:id`). |
| **🧹 Limpar** | Zera nome, contatos, arquivo, resumo e o vínculo exibido (`limparImportacaoLista`). A memória de colunas em `localStorage` continua e volta no próximo *Analisar colunas*; as listas salvas não são tocadas. |

### Formato da planilha

```
telefone;{{1}};{{2}}
5511999999999;João da Silva;12.345.678/0001-90
5511888888888;Maria Souza;98.765.432/0001-10
```

- `{{1}}`, `{{2}}`… = variáveis do template usadas na campanha (`contatos.variaveis`);
- qualquer outro nome de coluna = atributo do contato na Wati (`contatos.atributos`);
- telefone é deduplicado e precisa de pelo menos 10 dígitos (`montarContatosDaLista`);
- `⬇ Baixar modelo .csv` gera o arquivo de exemplo (UTF-8 com BOM, abre no Excel).

### Como o "qualquer formato" vira esse formato

`organizarListaBruta(texto)` (puro, em `app.js`) faz, nessa ordem:

1. quebra as linhas e acha o separador de cada uma (`;`, Tab, `|`, `,` ou dois espaços);
2. reconhece o cabeçalho (1ª linha sem telefone e com nomes como *telefone/nome/cpf/cnpj/e-mail*);
3. elege a coluna do telefone: a que tem mais células que são **só o número** (`telefoneLimpo`),
   então um CPF de 11 dígitos (`cpfComDigitoValido`) não é confundido com celular;
4. telefone normalizado para o padrão da Wati (`telefoneDaLista`): só dígitos e DDI 55 —
   `(11) 96666-5544` → `5511966665544`; fixo de 8 dígitos entra com DDI e o 9º dígito
   fica para **✓ Verificar e completar números**;
5. linha em bloco (`João da Silva - (11) 96666-5544`, export do WhatsApp) → `telefoneNoTexto`
   + `nomeSemTelefone` separam número e nome;
6. deduplica pelo telefone, monta o cabeçalho (o do arquivo manda; sem ele o conteúdo nomeia
   `nome`/`cpf`/`cnpj`/`email`/`cep` e o resto vira `{{1}}`, `{{2}}`…) e escreve uma linha por
   telefone com o número na 1ª coluna.

O resumo aparece em `#lista-progresso` (contatos, repetidos removidos, linhas sem telefone).

## 2. De onde vêm os contatos

Outras telas preenchem `#lista-texto`, chamam `analisarLista()` e abrem o painel (`abrirImportacaoLista`):

- **Consultar CNPJ** → `↪ Usar na importação` em *Telefones coletados* (`usarColetadosNaLista`).

A antiga tela **Consultar CPF** (extrator automático) saiu do painel; o extrator continua
disponível pelo CLI (`node extrator.js testar cpfs.txt`) e pela rota `POST /api/extrator/consultar`.

## 3. O que saiu da tela

O pipeline antigo de **dump** (passos *1. Cole a lista bruta*, *2. CPFs para o extrator*,
*3. Cole o resultado do extrator*, abas *Prontos / Sem telefone / Descartados* e a planilha
recolhida) foi removido do painel: a tela ficou só com a importação. Os ids `suja-*`,
`#lista-importar` e as funções `processarListaSujaPainel`, `aplicarResultadoExtratorPainel`,
`puxarResultadoExtratorPainel`, `copiarListaSuja*`, `baixarListaSuja*`, `limparListaSuja`
não existem mais em `app.js`/`index.html` (o histórico do git tem a versão anterior).

## 4. Arquivos

| Arquivo | Papel |
|---|---|
| `app.js` | `organizarLista`, `organizarListaBruta`, `textoDaListaOrganizada`, `telefoneDaLista`, `telefoneLimpo`, `telefoneNoTexto`, `tipoDaCelula`, `analisarLista`, `lerArquivoLista`, `baixarModeloLista`, `renderizarMapaLista`, `montarContatosDaLista`, `atualizarResumoLista`, `verificarNumerosLista`, `salvarLista`, `carregarListas`, `excluirLista`, `limparImportacaoLista`, `abrirImportacaoLista`, `usarColetadosNaLista`. |
| `index.html` | `#view-listas` com `#painel-importar` (nome, `#lista-bruta`, `#lista-texto`, arquivo, `#lista-mapeamento`) e `#tabela-listas`. |
| `style.css` | `.lista-texto`, `.lista-bruta`, `.file-row`, `.mapa-*`. |
| `lista-suja.js` | Parser puro do dump (navegador + Node). **Não é mais carregado pelo painel**; fica no repositório como módulo e continua coberto por `test-lista-suja.js`. |
| `test-lista-suja.js` | UATs e unidades do parser + verificação da tela (painel único, sem os ids antigos). |

## 5. Limitações

- Sem a tela de dump, transformar o dump do LIVE C6 PJ em planilha exige o parser fora do painel:
  `node -e "console.log(require('./lista-suja').processarListaSuja(require('fs').readFileSync('dump.txt','utf8')).linhas.join('\n'))"`.
- Telefone **mascarado** (`55 (**) ***** 7130`) não vira número: só entra depois de revelado pelo extrator.
- O vínculo de colunas é salvo por nome de coluna; cabeçalhos diferentes exigem conferir o mapa de novo.
- Número sem DDD válido (ANATEL) não entra e conta como "linha sem telefone". O `+55` é acrescentado
  na conversão; o **9º dígito** de celular antigo só entra em **✓ Verificar e completar números**.
- Linha em texto livre (sem cabeçalho e sem separador) só aproveita telefone + nome: o resto do texto
  daquela linha é descartado. Coluna sem nome nem cara conhecida vira `{{1}}`, `{{2}}`… (dá para
  trocar para *Ignorar coluna* no vínculo).

*Documento interno EQP APT01.*
