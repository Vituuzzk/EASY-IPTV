# EASY-IPTV

App de IPTV/streaming em estilo Netflix: canais ao vivo, catálogo de filmes,
séries e animes, login por cliente, painel do dono, chat entre espectadores e
busca automática de capa/sinopse no TMDB.

Site no ar: https://easy-iptv-vituuzzks-projects.vercel.app

## Como funciona

- **Front-end:** um único arquivo `index.html` (HTML + CSS + JS), servido
  como site estático na Vercel. Não tem build: é só abrir.
- **Back-end:** Supabase (Postgres + Auth + Realtime via REST) — catálogo de
  filmes, clientes, avisos, chat, listas do dono e dados por perfil
  (favoritos, progresso, avaliações, tempo de tela).
- **Proxy:** `api/proxy.js` é uma função serverless na Vercel que re-serve
  streams `http(s)` por `https`, para os canais HTTP tocarem dentro de uma
  página HTTPS. Veja a seção "O proxy" abaixo.
- **Listas M3U:** o app abre com `lista-unica.m3u` (só canais em português —
  Brasil e Portugal) e oferece `lista-internacional.m3u` como complemento
  opcional. As listas são públicas (iptv-org) e se juntam sem duplicar.

## Rodar localmente

```bash
git clone https://github.com/Vituuzzk/EASY-IPTV.git
cd EASY-IPTV
python3 -m http.server 8000
# abrir http://localhost:8000
```

Ou com Node:

```bash
npx serve .
```

Atenção: localmente não existe `/api/proxy` (ele só existe no deploy da
Vercel), então canais HTTP não vão tocar pelo proxy no teste local. Para
testar a função localmente, use a Vercel CLI:

```bash
npx vercel dev
```

## Configurar o Supabase

1. Crie um projeto no [Supabase](https://supabase.com) (o projeto atual
   fica na região São Paulo — `sa-east-1`).
2. No SQL Editor do projeto, cole e rode o arquivo
   `supabase/schema.sql` inteiro. Pode rodar mais de uma vez sem erro: ele
   é idempotente (cria o que falta e recria as policies).
3. Em **Authentication > Users**, crie o usuário do dono (e-mail e senha).
   O `schema.sql` já marca o e-mail `vr94006300@gmail.com` como dono na
   tabela `owners` — se o dono for outro e-mail, troque no final do arquivo
   antes de rodar.
4. A chave do TMDB (para o preenchimento automático de capa, sinopse, ano,
   gênero e duração) **não vai no código**: o dono cola a chave no campo
   "Chave da API do TMDB" do painel do dono, e ela é salva no Supabase em
   `app_config` com a chave `tmdb_key`. Animes usam o MyAnimeList (Jikan) e
   não precisam de chave.

Segurança: só a chave **anon** do Supabase pode estar no código do app
(ela é pública por desenho e o acesso é limitado pelo RLS). **Nunca**
coloque a chave `service_role` ou qualquer segredo no repositório.

## Configurar a Vercel

1. Importe o repositório na Vercel (preset **Other**, sem comando de build).
   O deploy é automático a cada push na branch `main`.
2. Variáveis de ambiente (em **Settings > Environment Variables**):

| Variável | Obrigatória | O que faz |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | Não | Lista de origens permitidas a usar o proxy, separadas por vírgula (ex.: `https://meu-dominio.com`). Sem ela, o proxy só aceita o próprio site (`https://easy-iptv-vituuzzks-projects.vercel.app`) e `localhost` (para testes). Nunca coloque `*`. |

Não há outras variáveis: o app lê a URL e a chave anon do Supabase direto
do código, e a chave do TMDB vem do `app_config` (ver acima).

## As listas M3U

- `lista-unica.m3u` — pacote principal, só canais em português. É o que o
  app carrega ao abrir.
- `lista-internacional.m3u` — canais estrangeiros, oferecidos como
  complemento opcional em "Suas listas", nunca misturados no pacote
  principal.
- O dono pode enviar listas próprias pelo painel do dono (elas ficam na
  tabela `admin_lists` do Supabase e entram no pacote de todo mundo) e
  remover quando quiser. Listas coladas por um visitante só valem no
  navegador dele.
- Canais repetidos (mesmo nome/URL, SD/HD/FullHD) são unidos em um só,
  ficando a melhor qualidade.

## O proxy (`api/proxy.js`)

`GET /api/proxy?url=<url do stream codificada>`. Sem `?url=` responde
`400` — o app usa isso para detectar se o proxy existe.

- **Origem:** só atende origens permitidas (`ALLOWED_ORIGINS` ou o padrão).
  Responde CORS só para a origem permitida, nunca `*`. Requisição sem
  `Origin`/`Referer` (o player em mesma origem, `curl`) é aceita — o
  bloqueio de destino continua valendo para todo mundo.
- **SSRF:** resolve o DNS do destino e bloqueia se qualquer IP resolvido
  for privado/reservado (localhost, `10/8`, `172.16/12`, `192.168/16`,
  `169.254/16`, `100.64/10`, `0.0.0.0/8`, `::1`, `fc00::/7`,
  `fe80::/10`, IPv4 mapeado em IPv6). Redirecionamentos são seguidos
  manualmente (máx. 5) e cada destino é revalidado.
- **Rate limit:** 120 requisições por minuto por IP, em memória. Em
  serverless o contador é por instância e reseta — é um freio, não um
  limite forte. Para limite forte, use Upstash Rate Limit / Vercel KV.
- **Streaming:** o corpo do vídeo é repassado sem carregar tudo na
  memória, com suporte a `Range`. A Vercel Hobby limita a duração da
  função (~10s): o proxy serve bem playlists `.m3u8` e segmentos HLS
  curtos; vídeos longos progressivos podem ser cortados. Playlists têm
  limite de 2 MB. Na reescrita de playlists, os `URI=` de
  `#EXT-X-KEY`, `#EXT-X-MAP`, `#EXT-X-MEDIA`, `#EXT-X-SESSION-KEY` e
  `#EXT-X-I-FRAME-STREAM-INF` passam pelo proxy.
- **Cabeçalhos:** para o upstream vão só `Range` e um `User-Agent` fixo;
  para o cliente voltam só cabeçalhos seguros (`content-type`,
  `content-length`, `content-range`, `accept-ranges`, `cache-control`).

## Cabeçalhos de segurança (`vercel.json`)

O `vercel.json` aplica `X-Content-Type-Options`, `Referrer-Policy` e uma
`Content-Security-Policy` em todas as rotas, e cache longo para `/assets`.

Dois pontos de propósito:

- `media-src` e `connect-src` são permissivos (`https:`) porque o app toca
  streams de muitos hosts diferentes — apertar isso quebra a reprodução.
  O CSP continua protegendo scripts, estilos, fontes e imagens.
- `script-src` e `style-src` incluem `'unsafe-inline'` porque o app hoje é
  um único HTML com JS/CSS embutidos. Quando o código for dividido em
  arquivos (`app.js`, `styles.css`), dá para tirar o `'unsafe-inline'`.

## Estrutura do projeto

```text
index.html               # o app inteiro (HTML + CSS + JS)
api/proxy.js             # função serverless da Vercel (proxy de streams)
vercel.json              # cabeçalhos de segurança e cache
supabase/schema.sql      # tabelas, RLS, policies e funções (idempotente)
lista-unica.m3u          # pacote principal (canais em português)
lista-internacional.m3u  # canais estrangeiros (complemento opcional)
```

## Licença

Uso pessoal do dono e de conhecidos. O catálogo que acompanha o projeto é
de filmes em domínio público; só adicione conteúdo que você tenha direito
de exibir.
