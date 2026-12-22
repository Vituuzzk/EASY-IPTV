-- ============================================================================
-- EASY IPTV — schema do Supabase (projeto "easy-iptv")
-- ============================================================================
-- COMO USAR
--   1. No painel do Supabase, abra o projeto easy-iptv > SQL Editor.
--   2. Cole este arquivo inteiro numa "New query" e rode (Run).
--   3. Pode rodar mais de uma vez sem erro: o arquivo é idempotente
--      (CREATE TABLE IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, DROP POLICY
--      IF EXISTS + CREATE POLICY, CREATE OR REPLACE FUNCTION).
--
-- O QUE ESTÁ AQUI
--   Tabelas, colunas, grants, RLS e policies do app, mais as funções
--   protect_client_cols (o cliente não muda a própria assinatura),
--   claim_my_client (vincula a conta ao cliente pelo e-mail) e
--   heartbeat_session (presença "quem está online" sem deixar qualquer
--   visitante editar a sessão de outro — ver a seção SESSIONS abaixo).
--
-- ATENÇÃO — MUDANÇA EM SESSIONS (presença)
--   O update direto de anon em public.sessions foi REMOVIDO (antes era
--   using(true) with check(true): qualquer um editava qualquer sessão).
--   O app deve passar a registrar presença pela RPC:
--     select public.heartbeat_session(p_id, p_client_id, p_channel);
--   Até o app ser atualizado para chamar a RPC, o "quem está online" vai
--   falhar em silêncio (o app ignora o erro) — nada quebra na tela.
--   O insert direto de anon continua existindo, mas é limitado pelo índice
--   único parcial sessions_client_channel_uidx: no máximo 1 linha por
--   (client_id, canal) para clientes logados. Visitantes sem login não têm
--   identidade no banco; cada aparelho gera um UUID próprio e só quem tem
--   esse UUID consegue atualizar a linha (UUID imprevisível).
--
-- A chave anon do Supabase pode ficar no código do app. NUNCA coloque a
-- chave service_role (ou qualquer segredo) no repositório.
-- ============================================================================

-- ============================================================================
-- TABELAS
-- ============================================================================

create table if not exists public.movies (
  id bigint generated always as identity primary key,
  title text not null,
  video_url text not null,
  poster_url text,
  backdrop_url text,
  category text,
  synopsis text
);
alter table public.movies add column if not exists title text;
alter table public.movies add column if not exists video_url text;
alter table public.movies add column if not exists poster_url text;
alter table public.movies add column if not exists backdrop_url text;
alter table public.movies add column if not exists kind text;
alter table public.movies add column if not exists season int;
alter table public.movies add column if not exists episode int;
alter table public.movies add column if not exists year int;
alter table public.movies add column if not exists genre text;
alter table public.movies add column if not exists duration_min int;
alter table public.movies add column if not exists category text;
alter table public.movies add column if not exists synopsis text;

create table if not exists public.clients (
  id bigint generated always as identity primary key,
  name text,
  contact text,
  expires_at timestamptz,
  status text not null default 'ativo',
  pix_key text,
  pay_method text,
  avatar_url text,
  banner_url text,
  username text,
  user_id uuid
);
alter table public.clients add column if not exists name text;
alter table public.clients add column if not exists contact text;
alter table public.clients add column if not exists expires_at timestamptz;
alter table public.clients add column if not exists status text;
alter table public.clients add column if not exists pix_key text;
alter table public.clients add column if not exists pay_method text;
alter table public.clients add column if not exists avatar_url text;
alter table public.clients add column if not exists banner_url text;
alter table public.clients add column if not exists username text;
alter table public.clients add column if not exists user_id uuid;

create table if not exists public.messages (
  id bigint generated always as identity primary key,
  title text,
  body text,
  target_client_id bigint references public.clients(id) on delete set null
);
alter table public.messages add column if not exists title text;
alter table public.messages add column if not exists body text;
alter table public.messages add column if not exists target_client_id bigint;

create table if not exists public.sessions (
  id uuid primary key default gen_random_uuid(),
  client_id uuid,
  channel text,
  last_seen timestamptz not null default now()
);
alter table public.sessions add column if not exists client_id uuid;
alter table public.sessions add column if not exists channel text;
alter table public.sessions add column if not exists last_seen timestamptz;

create table if not exists public.owners (
  user_id uuid primary key
);

create table if not exists public.admin_lists (
  id bigint generated always as identity primary key,
  label text,
  url text,
  body text,
  created_at timestamptz not null default now()
);
alter table public.admin_lists add column if not exists label text;
alter table public.admin_lists add column if not exists url text;
alter table public.admin_lists add column if not exists body text;
alter table public.admin_lists add column if not exists created_at timestamptz;

create table if not exists public.app_config (
  key text primary key,
  value text,
  updated_at timestamptz not null default now()
);
alter table public.app_config add column if not exists value text;
alter table public.app_config add column if not exists updated_at timestamptz not null default now();

create table if not exists public.play_events (
  id bigint generated always as identity primary key,
  url text,
  name text,
  created_at timestamptz not null default now()
);
alter table public.play_events add column if not exists url text;
alter table public.play_events add column if not exists name text;
alter table public.play_events add column if not exists created_at timestamptz;

create table if not exists public.chat_messages (
  id bigint generated always as identity primary key,
  author text not null default 'Visitante',
  body text not null,
  created_at timestamptz not null default now(),
  avatar_url text,
  username text
);
alter table public.chat_messages add column if not exists author text;
alter table public.chat_messages add column if not exists body text;
alter table public.chat_messages add column if not exists created_at timestamptz;
alter table public.chat_messages add column if not exists avatar_url text;
alter table public.chat_messages add column if not exists username text;

create table if not exists public.user_progress (
  user_id uuid not null,
  url text not null,
  name text,
  logo text,
  "group" text,
  pos integer not null default 0,
  dur integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, url)
);

create table if not exists public.user_favorites (
  user_id uuid not null,
  url text not null,
  name text,
  logo text,
  "group" text,
  created_at timestamptz not null default now(),
  primary key (user_id, url)
);

create table if not exists public.user_ratings (
  user_id uuid not null,
  url text not null,
  name text,
  logo text,
  "group" text,
  stars integer not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, url)
);

create table if not exists public.user_watchtime (
  user_id uuid not null,
  day date not null,
  kind text not null,
  seconds integer not null default 0,
  primary key (user_id, day, kind)
);

-- No máximo 1 sessão por (cliente logado, canal). O índice parcial só vale
-- para client_id não nulo (visitante sem login tem client_id null e usa o
-- UUID da própria sessão como identidade). Se o banco atual já tiver linhas
-- duplicadas, a criação do índice falha — o bloco abaixo engole o erro e
-- avisa, para o resto do arquivo continuar rodando.
do $$
begin
  create unique index if not exists sessions_client_channel_uidx
    on public.sessions (client_id, channel) where client_id is not null;
exception
  when unique_violation then
    raise notice 'sessions já tem (client_id, canal) duplicado; limpe as linhas antigas e rode de novo para criar o índice.';
end $$;

-- ============================================================================
-- RLS
-- ============================================================================

alter table public.movies enable row level security;
alter table public.clients enable row level security;
alter table public.messages enable row level security;
alter table public.sessions enable row level security;
alter table public.owners enable row level security;
alter table public.admin_lists enable row level security;
alter table public.app_config enable row level security;
alter table public.play_events enable row level security;
alter table public.chat_messages enable row level security;
alter table public.user_progress enable row level security;
alter table public.user_favorites enable row level security;
alter table public.user_ratings enable row level security;
alter table public.user_watchtime enable row level security;

-- ============================================================================
-- GRANTS
-- ============================================================================

-- Anon (visitante) só lê o que é público. O update direto em sessions foi
-- revogado: presença agora é pela RPC heartbeat_session (abaixo).
grant select on public.movies to anon;
grant select on public.messages to anon;
grant insert on public.sessions to anon;
revoke update on public.sessions from anon;
revoke select, update on public.clients from anon;
-- Visitante vê de clientes só id, nome e status (o grant por coluna vale
-- junto com a policy easy_iptv_anon em clients, abaixo).
grant select (id, name, status) on public.clients to anon;
grant select on public.admin_lists to anon;
grant select on public.app_config to anon;
grant select, insert on public.play_events to anon;
grant select, insert, delete on public.chat_messages to anon;

grant select, insert, update, delete on public.movies, public.clients, public.messages, public.sessions to authenticated;
grant select on public.owners to authenticated;
grant select, insert, update, delete on public.admin_lists to authenticated;
grant select, insert, update, delete on public.app_config to authenticated;
grant select, insert, update, delete on public.play_events to authenticated;
grant select, insert, update, delete on public.chat_messages to authenticated;
grant select, insert, update, delete on public.user_progress to authenticated;
grant select, insert, update, delete on public.user_favorites to authenticated;
grant select, insert, update, delete on public.user_ratings to authenticated;
grant select, insert, update, delete on public.user_watchtime to authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;

-- ============================================================================
-- POLICIES
-- ============================================================================

-- --- owners ---
drop policy if exists "easy_iptv_eu" on public.owners;
create policy "easy_iptv_eu" on public.owners for select to authenticated using (user_id = auth.uid());

-- --- movies ---
drop policy if exists "easy_iptv_anon" on public.movies;
drop policy if exists "easy_iptv_dono" on public.movies;
create policy "easy_iptv_anon" on public.movies for select to anon using (true);
create policy "easy_iptv_dono" on public.movies for all to authenticated using (exists (select 1 from public.owners o where o.user_id = auth.uid())) with check (exists (select 1 from public.owners o where o.user_id = auth.uid()));

-- --- clients ---
drop policy if exists "easy_iptv_anon" on public.clients;
drop policy if exists "easy_iptv_perfil" on public.clients;
drop policy if exists "easy_iptv_cliente_sel" on public.clients;
drop policy if exists "easy_iptv_cliente_upd" on public.clients;
drop policy if exists "easy_iptv_dono" on public.clients;
-- Visitante só enxerga id, nome e status (o grant por coluna, acima, corta
-- o resto mesmo com using(true)).
create policy "easy_iptv_anon" on public.clients for select to anon using (true);
create policy "easy_iptv_cliente_sel" on public.clients for select to authenticated using (user_id = auth.uid() or exists (select 1 from public.owners o where o.user_id = auth.uid()));
create policy "easy_iptv_cliente_upd" on public.clients for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "easy_iptv_dono" on public.clients for all to authenticated using (exists (select 1 from public.owners o where o.user_id = auth.uid())) with check (exists (select 1 from public.owners o where o.user_id = auth.uid()));

-- --- messages (avisos) ---
drop policy if exists "easy_iptv_avisos" on public.messages;
drop policy if exists "easy_iptv_avisos_logado" on public.messages;
drop policy if exists "easy_iptv_dono" on public.messages;
create policy "easy_iptv_avisos" on public.messages for select to anon using (target_client_id is null);
create policy "easy_iptv_avisos_logado" on public.messages for select to authenticated using (target_client_id is null or exists (select 1 from public.clients c where c.id = target_client_id and c.user_id = auth.uid()));
create policy "easy_iptv_dono" on public.messages for all to authenticated using (exists (select 1 from public.owners o where o.user_id = auth.uid())) with check (exists (select 1 from public.owners o where o.user_id = auth.uid()));

-- --- sessions (presença) ---
-- O update direto de anon foi REMOVIDO (antes: using(true) with check(true)).
-- Presença agora é só pela RPC heartbeat_session (abaixo). O insert direto
-- continua, limitado pelo índice único sessions_client_channel_uidx.
drop policy if exists "easy_iptv_presenca_ins" on public.sessions;
drop policy if exists "easy_iptv_presenca_upd" on public.sessions;
drop policy if exists "easy_iptv_dono" on public.sessions;
create policy "easy_iptv_presenca_ins" on public.sessions for insert to anon with check (true);
create policy "easy_iptv_dono" on public.sessions for all to authenticated using (exists (select 1 from public.owners o where o.user_id = auth.uid())) with check (exists (select 1 from public.owners o where o.user_id = auth.uid()));

-- --- admin_lists ---
-- Modelo atual: listas de canais do dono, lidas por todo mundo e gravadas
-- pelo painel do dono. (Permissivo: anon também pode inserir/apagar; se um
-- dia aparecer abuso, restrinja write/del só para o dono, como nas demais
-- tabelas com easy_iptv_dono.)
drop policy if exists "adm_lists_read" on public.admin_lists;
drop policy if exists "adm_lists_write" on public.admin_lists;
drop policy if exists "adm_lists_del" on public.admin_lists;
create policy "adm_lists_read" on public.admin_lists for select to anon, authenticated using (true);
create policy "adm_lists_write" on public.admin_lists for all to anon, authenticated using (true) with check (true);
create policy "adm_lists_del" on public.admin_lists for delete to anon, authenticated using (true);

-- --- app_config: redes sociais (key='social', publicas) e chaves do dono
-- (key='tmdb_key', key='drive_api_key'). So "social" e publica; chave do
-- dono so o dono le/grava — cliente nao le nem pela API. ---
drop policy if exists "app_config_all" on public.app_config;
drop policy if exists "app_config_publica" on public.app_config;
drop policy if exists "app_config_dono" on public.app_config;
create policy "app_config_publica" on public.app_config for select to anon, authenticated using (key = 'social');
create policy "app_config_dono" on public.app_config for all to authenticated using (exists (select 1 from public.owners o where o.user_id = auth.uid())) with check (exists (select 1 from public.owners o where o.user_id = auth.uid()));

-- --- play_events (mais assistidos) ---
drop policy if exists "play_events_read" on public.play_events;
drop policy if exists "play_events_write" on public.play_events;
create policy "play_events_read" on public.play_events for select to anon, authenticated using (true);
create policy "play_events_write" on public.play_events for insert to anon, authenticated with check (true);

-- --- chat_messages (apagadas após 7 dias) ---
drop policy if exists "chat_read" on public.chat_messages;
drop policy if exists "chat_write" on public.chat_messages;
drop policy if exists "chat_cleanup" on public.chat_messages;
create policy "chat_read" on public.chat_messages for select to anon, authenticated using (true);
create policy "chat_write" on public.chat_messages for insert to anon, authenticated with check (char_length(body) between 1 and 500);
create policy "chat_cleanup" on public.chat_messages for delete to anon, authenticated using (created_at < now() - interval '7 days');

-- --- dados por perfil (só o próprio usuário vê e muda as próprias linhas) ---
drop policy if exists "easy_iptv_progresso" on public.user_progress;
create policy "easy_iptv_progresso" on public.user_progress for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "easy_iptv_favoritos" on public.user_favorites;
create policy "easy_iptv_favoritos" on public.user_favorites for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "easy_iptv_avaliacoes" on public.user_ratings;
create policy "easy_iptv_avaliacoes" on public.user_ratings for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "easy_iptv_tempo" on public.user_watchtime;
create policy "easy_iptv_tempo" on public.user_watchtime for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ============================================================================
-- FUNÇÕES E TRIGGERS
-- ============================================================================

-- O cliente não muda a própria assinatura: só o dono altera vencimento,
-- status, contato, pix, forma de pagamento ou o vínculo user_id.
create or replace function public.protect_client_cols() returns trigger language plpgsql security definer set search_path = public as $$ begin if not exists (select 1 from public.owners o where o.user_id = auth.uid()) then if new.expires_at is distinct from old.expires_at or new.status is distinct from old.status or new.contact is distinct from old.contact or new.pix_key is distinct from old.pix_key or new.pay_method is distinct from old.pay_method then raise exception 'so o dono muda a assinatura'; end if; if new.user_id is distinct from old.user_id and not (old.user_id is null and new.user_id = auth.uid()) then raise exception 'vinculo invalido'; end if; end if; return new; end $$;
drop trigger if exists trg_protect_client_cols on public.clients;
create trigger trg_protect_client_cols before update on public.clients for each row execute function public.protect_client_cols();

-- Vincula a conta logada à linha do cliente com o mesmo e-mail no contato.
create or replace function public.claim_my_client() returns void language sql security definer set search_path = public as $$ update public.clients set user_id = auth.uid() where user_id is null and lower(coalesce(contact, '')) = lower(coalesce(auth.jwt() ->> 'email', '')); $$;
grant execute on function public.claim_my_client() to authenticated;

-- Presença ("quem está online") sem update direto em sessions.
-- Uso no app (substitui o insert/update direto em sessions):
--   const { data } = await sb.rpc('heartbeat_session', {
--     p_id: sbSessionId, p_client_id: sbViewerId, p_channel: canalAtual });
--   if (data) sbSessionId = data; // guarda o UUID da sessão
-- Regras:
--   * Logado: a sessão é (auth.uid(), canal). O client_id passado pelo
--     navegador é ignorado — vale o auth.uid() do servidor. Upsert por
--     (client_id, canal): 1 linha por cliente+canal, sem tocar nas alheias.
--   * Visitante: a sessão é o UUID aleatório do aparelho (p_id). Só quem
--     tem o UUID atualiza a linha; sem o UUID não dá para editar a sessão
--     de ninguém (antes, o update anon com using(true) deixava).
create or replace function public.heartbeat_session(p_id uuid, p_client_id uuid, p_channel text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_channel text := left(coalesce(nullif(trim(coalesce(p_channel, '')), ''), 'Navegando no catálogo'), 200);
  v_id uuid;
begin
  if v_uid is not null then
    insert into public.sessions (id, client_id, channel, last_seen)
    values (gen_random_uuid(), v_uid, v_channel, now())
    on conflict (client_id, channel) where client_id is not null
    do update set last_seen = excluded.last_seen;
    select id into v_id from public.sessions where client_id = v_uid and channel = v_channel;
    return v_id;
  end if;

  v_id := coalesce(p_id, gen_random_uuid());
  insert into public.sessions (id, client_id, channel, last_seen)
  values (v_id, p_client_id, v_channel, now())
  on conflict (id) do update
    set last_seen = excluded.last_seen,
        channel = excluded.channel,
        client_id = excluded.client_id;
  return v_id;
end;
$$;
grant execute on function public.heartbeat_session(uuid, uuid, text) to anon, authenticated;

-- ============================================================================
-- DONO
-- ============================================================================

insert into public.owners (user_id) select id from auth.users where email = 'vr94006300@gmail.com' on conflict do nothing;
