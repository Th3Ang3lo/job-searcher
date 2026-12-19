# Job Searcher

Busca vagas públicas no LinkedIn, filtra as que combinam com o perfil descrito em
[interests.md](interests.md) e grava os resultados em um CSV com as colunas:

```csv
Empresa,Título_Vaga,Salário,Tecnologias_Pedidas,Link_da_vaga
```

O filtro é híbrido: palavras-chave descartam o óbvio e um LLM (compatível com a API
OpenAI) lê a descrição e atribui uma nota de aderência. Sem chave de LLM, o sistema
funciona apenas com as palavras-chave.

O LLM trata versões específicas e frameworks do mesmo ecossistema como relacionados: se
a vaga pede “Java 17+” e o perfil tem Java, ou pede “Spring Boot” e o perfil tem
Java/Spring, isso conta como aderência. As tecnologias pedidas pela vaga também são
extraídas para a coluna `Tecnologias_Pedidas`, por uma lista de linguagens, frameworks,
bancos, clouds e ferramentas que lê o título e a descrição do anúncio. A extração
funciona em qualquer modo de filtro e é complementada pelo campo `tecnologias` do LLM
quando ele está disponível.

## Requisitos

- Node.js 26.15.1 ou superior. A extração de texto de PDF usa o pacote `unpdf`; a geração
  dos currículos ATS usa o `pdfkit` (JS puro, sem Chromium).

## Instalação

```bash
npm install
cp .env.example .env
```

Edite o `.env` e preencha `LLM_API_KEY`. Para usar apenas as regras de palavras-chave,
deixe a chave em branco e rode com `--keywords-only` ou defina `FILTER_MODE="keywords"`.

## Preencher o interests.md

Cada seção é uma lista com um item por linha. Linhas de exemplo começando com `ex.:`
(em itálico) são ignoradas até você substituí-las. Você pode manter o itálico ao
preencher os valores reais; o parser remove a formatação. Seções vazias não entram no
filtro.

- `## Cargos desejados` — vira as buscas no LinkedIn. É obrigatório ter ao menos um.
- `## Tecnologias e habilidades`, `## Senioridade`, `## Idiomas das vagas` — sinais de aderência.
- `## Localização e modalidade` — país, cidades e modalidade (Remoto/Híbrido/Presencial).
  Se nada for informado, o padrão é Brasil remoto.
- `## Tipo de contrato` — CLT, PJ etc. (usado pelo LLM).
- `## Faixa salarial` — mínimo, moeda e período. O filtro por salário só é aplicado
  quando a vaga informa um valor na mesma moeda.
- `## Palavras-chave que reforçam a aderência` — ex.: `fintech`, `produto`.
- `## Palavras-chave que excluem a vaga` — ex.: `estágio`, `vendas`.
- `## Empresas de interesse` / `## Empresas a evitar`.
- `## Sobre mim` e `## Observações` — contexto livre enviado ao LLM.

## Prompt do sistema (editável)

O comportamento do LLM é definido em [system-prompt.md](system-prompt.md), não no código.
Edite o arquivo livremente; o conteúdo inteiro (já sem espaços nas pontas) é enviado como
mensagem de sistema a cada avaliação. O arquivo é lido no início de cada execução.

Para usar outro arquivo, defina `SYSTEM_PROMPT_FILE` no `.env` ou passe
`--system-prompt=PATH`. O arquivo não pode ficar vazio. Escreva apenas o prompt desejado,
sem comentários ou cabeçalhos: tudo o que estiver no arquivo será enviado ao LLM.

## Currículo em PDF (opcional)

Aponte `RESUME_PATH` para um arquivo PDF ou para um diretório com um ou mais PDFs:

```bash
RESUME_PATH="/caminho/para/curriculos"
```

O texto extraído é enviado ao LLM junto com o `interests.md`, melhorando a avaliação de
aderência. Se houver vários PDFs no diretório, eles são concatenados em ordem alfabética
e o total é limitado por `RESUME_MAX_CHARS` (padrão 8000 caracteres). O mesmo caminho
pode ser passado pela linha de comando com `--resume=PATH`.

No modo `keywords` o currículo não é usado, porque não há LLM. PDFs escaneados (somente
imagem) não têm texto extraível e geram um aviso; nesse caso o sistema segue sem o
currículo.

## Currículo por vaga (ATS)

Em vez de editar o PDF original (o que costuma quebrar o layout e o texto extraível),
o projeto mantém um **currículo mestre em JSON** e gera um **PDF novo para cada vaga**,
com a terminologia e as palavras-chave da descrição. O template é de coluna única,
texto real e selecionável, fonte Helvetica, sem tabelas, colunas, imagens, ícones,
caixas de texto, cabeçalho/rodapé ou numeração de página — o formato que ATS lê melhor.

O PDF final é sempre montado a partir do mestre: o LLM pode reescrever o resumo,
selecionar/reordenar destaques, reordenar habilidades e traduzir o conteúdo, mas não
pode inventar empresas, cargos, datas, formações, métricas ou tecnologias. O contato,
as empresas, as instituições e as datas vêm sempre do mestre. Se o LLM tentar usar
uma tecnologia, um percentual ou uma senioridade sem lastro, a geração é corrigida
ou abortada.

### 1. Gerar o currículo mestre (uma vez)

```bash
npm run resume:init -- --resume=/caminho/do/curriculo.pdf
# ou, se RESUME_PATH já estiver definido no .env:
npm run resume:init
```

O comando extrai o texto do PDF (arquivo ou diretório com PDFs), pede ao LLM para
estruturá-lo e grava `curriculo/master.json` (ignorado pelo git). **Revise o JSON**:
a conversão pode interpretar algo errado. Depois disso, o PDF original não é mais
necessário para gerar os currículos por vaga (mas continua sendo usado na avaliação
normal, via `RESUME_PATH`).

Opções: `--out=PATH`, `--max-chars=N` (padrão 20000), `--max-tokens=N`, `--force`.
PDFs escaneados não têm texto extraível; nesse caso preencha o JSON manualmente
usando [curriculo.example.json](curriculo.example.json) como referência.

### 2. Gerar currículos por vaga

```bash
npm run tailor -- --job=https://www.linkedin.com/jobs/view/123456789
npm run tailor -- --job=https://jump.inhire.app/vagas/40947782-1827-467a-a2eb-4927acdcb06f/desenvolvedora-fullstack
npm run tailor -- --all                      # todas as vagas do vagas.csv
npm run tailor -- --all --limit=3 --force    # regenera as 3 primeiras
```

O `--job` aceita um id numérico do LinkedIn ou o link da vaga em qualquer site.
A descrição é obtida assim:

- **LinkedIn** — endpoint público de vagas, como na busca.
- **inhire** (links `*.inhire.app/vagas/...`) — API pública do inhire, que devolve
  título, empresa, local, contratação e descrição completa.
- **Outros sites** — a página é baixada e o conteúdo é extraído, nesta ordem, do
  JSON-LD `JobPosting`, das tags OpenGraph/meta e do texto visível. O nome do
  arquivo usa um hash curto da URL no lugar do id.

Páginas que exigem login, bloqueiam robôs ou só renderizam a vaga via JavaScript
podem não ser lidas; nesse caso o comando avisa que não foi possível extrair a
descrição.

Cada currículo é gravado em `curriculo/gerados/<Empresa> - <Cargo> (<jobId>).pdf`,
junto de um `.json` lateral com o currículo final, a cobertura das palavras-chave,
as tecnologias pedidas, os avisos e o modelo usado. O console mostra a cobertura:

```text
Cobertura: 4/7 (57%); faltando: Kafka, AWS
```

A cobertura considera as tecnologias extraídas deterministicamente do título e da
descrição da vaga que aparecem no currículo gerado. Ela é informativa: o sistema não
inventa palavras-chave para fechar a conta.

Opções: `--csv=PATH`, `--limit=N`, `--force`, `--dry-run`, `--delay=MS`,
`--master=PATH`, `--out=DIR`, `--max-tokens=N`. O lote espera entre uma vaga e outra,
para no primeiro HTTP 429 do LinkedIn ou do LLM e pula currículos que já existem,
a menos que `--force` seja usado. O `--dry-run` consulta as vagas e mostra os destinos,
mas não chama o LLM nem grava nada.

### 3. Gerar durante a busca

```bash
npm start -- --tailor
```

Com `--tailor`, cada vaga aceita é gravada no CSV e, em seguida, gera o PDF usando a
descrição já carregada (sem refetch). Exige o currículo mestre, o prompt de tailoring
e o LLM configurado; não funciona com `--keywords-only`/`FILTER_MODE=keywords`. Uma
falha de geração não descarta a vaga nem desfaz a gravação no CSV. Em `--dry-run`
nada é gerado.

### Prompt do tailoring

O comportamento é definido em [tailor-prompt.md](tailor-prompt.md), editável como o
`system-prompt.md`. O arquivo é lido no início de cada execução; para usar outro,
defina `TAILOR_PROMPT_FILE` no `.env`.

### Limitações

- O layout gerado é um template ATS padrão, não uma cópia visual do currículo original.
- O idioma segue a descrição da vaga (português ou inglês). Tecnologias não são
  traduzidas; habilidades "soft" traduzidas para outro idioma podem ser removidas
  por falta de lastro literal — se você mira os dois mercados, liste as duas grafias
  no mestre.
- A validação determinística reduz, mas não elimina, o risco de o LLM reescrever um
  fato de forma infiel. O `.json` lateral registra os avisos; revise o PDF antes de
  enviar.
- A descrição da vaga e o currículo mestre são enviados ao provedor do LLM.

## Uso

```bash
npm start
```

O CSV padrão é `vagas.csv`, na raiz do projeto. Cada vaga aceita é gravada
imediatamente, então uma interrupção no meio da execução não perde o que já foi
aprovado. Nas próximas execuções, vagas já gravadas (mesmo link/ID) são ignoradas, então
o arquivo só cresce com vagas novas. CSVs antigos com as quatro colunas originais são
migrados automaticamente na próxima gravação; as linhas antigas recebem `Não informado`
em `Tecnologias_Pedidas` e podem ser preenchidas com o backfill descrito abaixo.

Opções:

```bash
npm run dry -- --limit=10        # simula, mostra a tabela e não grava
npm start -- --keywords-only     # ignora o LLM nesta execução
npm start -- --pages=2           # duas páginas novas por cargo nesta execução
npm start -- --reset-pages       # volta todas as buscas para a página 1
npm start -- --limit=15          # avalia no máximo 15 vagas a fundo
npm start -- --role="Engenheiro de Software"  # busca apenas este cargo
npm start -- --interests=outro.md --csv=resultados.csv
npm start -- --system-prompt=meu-prompt.md
npm start -- --state=progresso.json
npm start -- --resume=/caminho/do/curriculo.pdf
npm start -- --tailor            # gera currículo ATS para cada vaga aceita
npm run resume:init -- --resume=/caminho/do/curriculo.pdf
npm run tailor -- --job=<link>   # currículo ATS para uma vaga
npm run tailor -- --all          # currículo ATS para todas as vagas do CSV
npm start -- --help
```

## Paginação entre execuções

O LinkedIn devolve 10 vagas por página. O sistema guarda, para cada combinação de cargo,
local, modalidade e janela de dias, a próxima página a buscar em
`.job-searcher-state.json` (`SEARCH_STATE_FILE`). Assim, com o padrão
`PAGES_PER_QUERY=1`, a primeira execução lê a página 1, a seguinte continua na página 2,
e assim por diante — sem repetir as mesmas vagas a cada rodada.

- `--pages=N` define quantas páginas novas cada execução consome por cargo.
- Ao chegar ao fim dos resultados (página com menos de 10 vagas), o cursor volta para a
  página 1 na execução seguinte, para capturar vagas novas.
- `--reset-pages` (ou apagar `.job-searcher-state.json`) recomeça tudo da página 1.
- `--dry-run` não altera o cursor, então simulações repetidas mostram as mesmas páginas.
- O progresso é local e não é versionado no git.

## Busca termo por termo

Os cargos de [interests.md](interests.md) não são buscados em paralelo. Cada termo é
processado completamente antes do próximo: busca das páginas, avaliação das vagas
encontradas, gravação das aceitas no CSV e só então a próxima busca. Entre um termo e
outro o sistema espera `ROLE_DELAY_MS` (padrão: 30 segundos), espaçando as requisições
ao LinkedIn.

Para rodar apenas um termo por execução — útil quando o LinkedIn está limitando as
requisições —, use `--role`:

```bash
npm start -- --role="Desenvolvedor Backend Sênior" --pages=1 --limit=10
npm start -- --role="Engenheiro de Software" --pages=1 --limit=10
```

O valor pode ser o nome exato ou um trecho que identifique um único cargo. Se o trecho
casar com mais de um cargo, o sistema informa quais são e pede o nome completo.

## Tecnologias pedidas e backfill

A coluna `Tecnologias_Pedidas` não depende do LLM: o sistema procura no título e na
descrição da vaga nomes conhecidos de linguagens, frameworks, bancos, clouds e
ferramentas (Java, .NET, Spring Boot, Node.js, PostgreSQL, AWS, Docker etc.). Versões
são normalizadas — “Java 17” vira `Java` e “.NET 8” vira `.NET` — e nomes repetidos são
removidos. Quando o LLM está ativo, o que ele devolve em `tecnologias` complementa a
lista com itens que não estão no catálogo. Se nada for encontrado, a célula recebe
`Não informado`.

O catálogo fica em [src/technologies.js](src/technologies.js). Para reconhecer uma
tecnologia nova, acrescente uma entrada com o nome canônico e as expressões regulares
que a identificam. Os testes ficam em [test/technologies.test.js](test/technologies.test.js).

Para preencher as linhas antigas do CSV que ainda estão como `Não informado`, use o
backfill. Ele abre cada vaga no LinkedIn, lê a descrição, extrai as tecnologias e salva
o CSV após cada linha atualizada:

```bash
npm run backfill-tech -- --dry-run --limit=20   # simula em 20 linhas, sem gravar
npm run backfill-tech                          # preenche todas as linhas pendentes
```

O backfill ignora linhas que já têm tecnologias e vagas sem link válido. Se o LinkedIn
limitar as requisições (HTTP 429/999), ele para imediatamente; outras falhas seguidas
param após cinco tentativas. O que já foi atualizado fica salvo. Use `--delay=MS` para
aumentar o intervalo e `--csv=PATH` para outro arquivo.

## Limite de requisições (HTTP 429/999)

O LinkedIn pode responder `429` ou `999` quando recebe muitas requisições. O sistema já
tenta novamente respeitando o cabeçalho `Retry-After` (quando presente) e com espera
crescente; se o limite persistir, a execução é interrompida em vez de continuar
insistindo. As vagas já aceitas continuam salvas no CSV e o progresso do backfill já
gravado é preservado. O mesmo vale para um `429` do provedor do LLM.

Se isso acontecer, aguarde alguns minutos (o bloqueio pode durar horas) e reduza o
volume. A busca já processa um termo por vez; para limitar ainda mais, rode um termo por
execução:

```bash
npm start -- --role="Desenvolvedor Backend Sênior" --pages=1 --limit=10
npm run backfill-tech -- --limit=20 --delay=10000
```

Também vale aumentar `REQUEST_DELAY_MS` e `ROLE_DELAY_MS` no `.env` (por exemplo,
`15000`/`60000`) e manter `PAGES_PER_QUERY=1`. Evite rodar busca e backfill ao mesmo
tempo.

## Como funciona

1. Lê o prompt do sistema, o `interests.md` e, se `RESUME_PATH` estiver configurado,
   extrai o texto dos PDFs.
2. Monta uma busca por cargo no endpoint público de vagas do LinkedIn.
3. Aplica os filtros de modalidade e período (`SEARCH_DAYS_BACK`) e começa da página
   salva para aquela busca.
4. Remove vagas que já estão no CSV.
5. Abre cada vaga nova para obter descrição e faixa salarial.
6. Descarta empresas/palavras-chave excluídas e vagas abaixo do salário mínimo.
7. No modo híbrido, exige algum sinal positivo (cargo, skills, keywords ou empresa) e
   então pede ao LLM uma nota de 0 a 100 com justificativa, considerando o perfil e o
   currículo. O prompt orienta a considerar versões e frameworks do mesmo ecossistema
   como relacionados.
8. Grava cada vaga aprovada imediatamente no CSV, extraindo o salário da página (ou do
   texto da vaga via LLM) e as tecnologias pedidas pela vaga. A coluna
   `Tecnologias_Pedidas` é montada a partir do título/descrição em qualquer modo de
   filtro e recebe os itens extras que o LLM devolver. Quando não há valor explícito,
   grava `Não informado`.
9. Com `--tailor`, gera em seguida o currículo ATS da vaga usando o currículo mestre e
   a descrição já carregada, sem refetch. Falhas de geração não afetam o CSV nem a
   busca.

Os passos 2 a 8 são repetidos para cada cargo, um termo por vez, com uma pausa entre
eles.

## Configuração (.env)

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `LLM_API_KEY` | — | Chave da API no formato OpenAI. |
| `LLM_BASE_URL` | `https://api.deepseek.com/v1` | Endpoint compatível com `/chat/completions`. |
| `LLM_MODEL` | `deepseek-v4-flash` | Modelo usado no filtro. |
| `SYSTEM_PROMPT_FILE` | `system-prompt.md` | Arquivo com o prompt do sistema. |
| `RESUME_PATH` | — | Arquivo PDF ou diretório com currículos (opcional). |
| `RESUME_MAX_CHARS` | `8000` | Limite de caracteres do currículo no prompt. |
| `MASTER_RESUME_FILE` | `curriculo/master.json` | Currículo mestre (JSON) usado para gerar currículos por vaga. |
| `TAILOR_PROMPT_FILE` | `tailor-prompt.md` | Prompt editável do tailoring por vaga. |
| `RESUME_OUTPUT_DIR` | `curriculo/gerados` | Diretório dos PDFs e sidecars gerados. |
| `TAILOR_MAX_TOKENS` | `4000` | Limite de tokens da resposta do LLM no tailoring. |
| `FILTER_MODE` | `hybrid` | `hybrid`, `keywords` ou `llm`. |
| `MATCH_THRESHOLD` | `70` | Nota mínima para aceitar a vaga. |
| `SEARCH_DAYS_BACK` | `7` | Janela de recência da busca. |
| `PAGES_PER_QUERY` | `1` | Páginas novas por cargo em cada execução. |
| `MAX_JOBS_PER_QUERY` | `0` | Limite de vagas por cargo; `0` = todas as páginas configuradas. |
| `MAX_JOBS_TOTAL` | `0` | Limite de vagas avaliadas a fundo; `0` = sem limite. |
| `REQUEST_DELAY_MS` | `1500` | Intervalo entre requisições ao LinkedIn. |
| `ROLE_DELAY_MS` | `30000` | Pausa entre um termo de busca e o próximo. |
| `INTERESTS_FILE` | `interests.md` | Arquivo de perfil. |
| `OUTPUT_CSV` | `vagas.csv` | Arquivo de saída. |
| `SEARCH_STATE_FILE` | `.job-searcher-state.json` | Progresso da paginação entre execuções. |
| `HTTPS_PROXY` / `HTTP_PROXY` | — | Proxy para as requisições ao LinkedIn e ao LLM. |
| `NO_PROXY` | — | Hosts que não passam pelo proxy, separados por vírgula. |

## Proxy

O projeto usa o proxy nativo do Node: basta definir `HTTPS_PROXY` e/ou `HTTP_PROXY`
(ou as versões minúsculas, que têm precedência) no `.env` ou no ambiente. As
requisições ao LinkedIn, às páginas de vaga e ao LLM passam pelo proxy.

```bash
HTTPS_PROXY="http://usuario:senha@proxy.exemplo.com:8080" \
NO_PROXY="localhost,127.0.0.1" \
npm start
```

- `HTTP_PROXY` também é usado para HTTPS quando `HTTPS_PROXY` não está definido.
- `NO_PROXY` aceita `*`, domínios (`.exemplo.com`), IPs e portas, separados por vírgula.
- A senha do proxy não aparece nos logs; o resumo mostra a URL mascarada.

O suporte usa `http.setGlobalProxyFromEnv()`, disponível no Node 24.14+ e 25.4+.
No Node 22.21+ (ou 24.5+), a alternativa é iniciar o processo com
`NODE_USE_ENV_PROXY=1` exportado no shell:

```bash
NODE_USE_ENV_PROXY=1 HTTPS_PROXY="http://proxy.exemplo.com:8080" npm start
```

Nesse caso, colocar `NODE_USE_ENV_PROXY` no `.env` não funciona: o Node lê o flag
apenas na inicialização. Se as variáveis de proxy estiverem configuradas e o Node
for antigo demais, o programa encerra com uma mensagem explicando como resolver.

## Agendamento

Exemplo de cron diário às 9h:

```cron
0 9 * * * cd /caminho/do/job-searcher && /usr/bin/env node index.js >> job-searcher.log 2>&1
```

## Aviso e limitações

- O sistema usa o endpoint **público** de vagas do LinkedIn, sem login. O LinkedIn não
  oferece uma API pública oficial para isso e pode bloquear/limitar requisições
  (HTTP 429/999). O sistema tenta novamente e, se o limite persistir, interrompe a
  execução; veja a seção acima. Use com moderação, para uso pessoal, e ciente dos
  Termos de Uso.
- A estrutura HTML do LinkedIn pode mudar. Se os resultados começarem a vir vazios,
  os parsers em [src/linkedin.js](src/linkedin.js) precisam de ajuste.
- Salários só aparecem quando a empresa os publica; muitas vagas ficarão como
  `Não informado`.
- A paginação depende da ordenação do LinkedIn: vagas novas podem deslocar resultados
  entre execuções, causando pequenas repetições ou saltos. Vagas já aceitas no CSV são
  sempre ignoradas por ID.
- O filtro por LLM envia título, empresa, local, salário, descrição, o texto do
  currículo e o conteúdo do `system-prompt.md` para o provedor configurado. Não use o
  recurso se não quiser compartilhar esses dados; não coloque informações sensíveis no
  `interests.md` nem no prompt do sistema.
- O tailoring envia o currículo mestre (dados pessoais) e a descrição da vaga ao
  provedor do LLM e grava os currículos em `curriculo/` (ignorado pelo git). O layout
  é um template ATS padrão; revise o PDF e o `.json` lateral antes de enviar.

## Testes

```bash
npm test
```

Os testes cobrem o parser do `interests.md`, os parsers de HTML do LinkedIn, a paginação
e o cursor entre execuções, o filtro por regras, o carregamento do prompt do sistema, a
extração de currículo em PDF, a extração determinística de tecnologias, a configuração
de proxy, o backfill do CSV e a leitura/escrita/deduplicação do CSV. Também cobrem o
schema e o bootstrap do currículo mestre, o merge/validação/grounding do tailoring, a
cobertura de palavras-chave, o template ATS (com extração de texto por `unpdf`) e o lote
de currículos. Nenhum teste acessa a rede.
