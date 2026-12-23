create table if not exists public.stop_rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  host_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'lobby' check (status in ('lobby', 'playing', 'scoring', 'finished')),
  round_number integer not null default 0 check (round_number >= 0),
  letter text,
  categories text[] not null,
  letters text[] not null,
  used_letters text[] not null default '{}',
  played_letters text[] not null default '{}',
  timer_seconds integer not null default 0 check (timer_seconds between 0 and 600),
  round_started_at timestamptz,
  scores_ready boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.stop_rooms
  add column if not exists played_letters text[] not null default '{}';

create table if not exists public.stop_players (
  room_id uuid not null references public.stop_rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 24),
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create table if not exists public.stop_answers (
  room_id uuid not null references public.stop_rooms(id) on delete cascade,
  round_number integer not null check (round_number > 0),
  player_id uuid not null references auth.users(id) on delete cascade,
  category text not null,
  answer text not null default '',
  points integer not null default 0 check (points between 0 and 9999),
  updated_at timestamptz not null default now(),
  primary key (room_id, round_number, player_id, category),
  foreign key (room_id, player_id) references public.stop_players(room_id, user_id) on delete cascade
);

create index if not exists stop_answers_room_round_idx
  on public.stop_answers (room_id, round_number);

create or replace function public.is_stop_room_member(p_room_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.stop_players
    where room_id = p_room_id
      and user_id = auth.uid()
  );
$$;

create or replace function public.is_stop_room_host(p_room_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.stop_rooms
    where id = p_room_id
      and host_id = auth.uid()
  );
$$;

revoke all on function public.is_stop_room_member(uuid) from public, anon;
revoke all on function public.is_stop_room_host(uuid) from public, anon;
grant execute on function public.is_stop_room_member(uuid) to authenticated;
grant execute on function public.is_stop_room_host(uuid) to authenticated;

alter table public.stop_rooms enable row level security;
alter table public.stop_players enable row level security;
alter table public.stop_answers enable row level security;

drop policy if exists "Members can read their rooms" on public.stop_rooms;
create policy "Members can read their rooms"
  on public.stop_rooms for select to authenticated
  using (public.is_stop_room_member(id));

drop policy if exists "Hosts can update their rooms" on public.stop_rooms;
create policy "Hosts can update their rooms"
  on public.stop_rooms for update to authenticated
  using (public.is_stop_room_host(id))
  with check (public.is_stop_room_host(id));

drop policy if exists "Members can read room players" on public.stop_players;
create policy "Members can read room players"
  on public.stop_players for select to authenticated
  using (public.is_stop_room_member(room_id));

drop policy if exists "Players can update their own name" on public.stop_players;
create policy "Players can update their own name"
  on public.stop_players for update to authenticated
  using (user_id = auth.uid() and public.is_stop_room_member(room_id))
  with check (user_id = auth.uid() and public.is_stop_room_member(room_id));

drop policy if exists "Players can leave their own room" on public.stop_players;
create policy "Players can leave their own room"
  on public.stop_players for delete to authenticated
  using (user_id = auth.uid());

drop policy if exists "Members can read room answers" on public.stop_answers;
create policy "Members can read room answers"
  on public.stop_answers for select to authenticated
  using (public.is_stop_room_member(room_id));

drop policy if exists "Players can submit their own answers" on public.stop_answers;
create policy "Players can submit their own answers"
  on public.stop_answers for insert to authenticated
  with check (
    player_id = auth.uid()
    and public.is_stop_room_member(room_id)
  );

drop policy if exists "Players and hosts can update answers" on public.stop_answers;
create policy "Players and hosts can update answers"
  on public.stop_answers for update to authenticated
  using (
    public.is_stop_room_member(room_id)
    and (player_id = auth.uid() or public.is_stop_room_host(room_id))
  )
  with check (
    public.is_stop_room_member(room_id)
    and (player_id = auth.uid() or public.is_stop_room_host(room_id))
  );

grant select, update on public.stop_rooms to authenticated;
grant select, update, delete on public.stop_players to authenticated;
grant select, insert, update on public.stop_answers to authenticated;

create or replace function public.create_stop_room(
  p_name text,
  p_categories text[],
  p_letters text[],
  p_timer_seconds integer
)
returns public.stop_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.stop_rooms;
  v_code text;
  v_name text := left(trim(coalesce(p_name, '')), 24);
begin
  if auth.uid() is null then
    raise exception 'Debes conectarte para crear una sala.';
  end if;
  if v_name = '' then
    raise exception 'Escribe tu nombre.';
  end if;
  if coalesce(cardinality(p_categories), 0) < 1 or cardinality(p_categories) > 16 then
    raise exception 'Selecciona entre 1 y 16 categorías.';
  end if;
  if coalesce(cardinality(p_letters), 0) < 1 then
    raise exception 'Selecciona al menos una letra.';
  end if;
  if p_timer_seconds < 0 or p_timer_seconds > 600 then
    raise exception 'El temporizador debe estar entre 0 y 600 segundos.';
  end if;

  loop
    v_code := upper(left(replace(gen_random_uuid()::text, '-', ''), 6));
    insert into public.stop_rooms (code, host_id, categories, letters, timer_seconds)
    values (v_code, auth.uid(), p_categories, p_letters, p_timer_seconds)
    on conflict (code) do nothing
    returning * into v_room;
    exit when found;
  end loop;

  insert into public.stop_players (room_id, user_id, name)
  values (v_room.id, auth.uid(), v_name);
  return v_room;
end;
$$;

create or replace function public.join_stop_room(p_code text, p_name text)
returns public.stop_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.stop_rooms;
  v_name text := left(trim(coalesce(p_name, '')), 24);
  v_is_member boolean;
begin
  if auth.uid() is null then
    raise exception 'Debes conectarte para entrar a una sala.';
  end if;
  if v_name = '' then
    raise exception 'Escribe tu nombre.';
  end if;

  select * into v_room
  from public.stop_rooms
  where code = upper(trim(coalesce(p_code, '')));
  if not found then
    raise exception 'No encontramos una sala con ese código.';
  end if;

  select exists (
    select 1 from public.stop_players
    where room_id = v_room.id and user_id = auth.uid()
  ) into v_is_member;
  if not v_is_member and v_room.status <> 'lobby' then
    raise exception 'Esta sala ya comenzó y no acepta nuevos jugadores.';
  end if;

  insert into public.stop_players (room_id, user_id, name)
  values (v_room.id, auth.uid(), v_name)
  on conflict (room_id, user_id) do update set name = excluded.name;
  return v_room;
end;
$$;

create or replace function public.start_stop_room_round(p_room_id uuid, p_letter text)
returns public.stop_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.stop_rooms;
  v_round integer;
begin
  select * into v_room from public.stop_rooms where id = p_room_id for update;
  if not found or v_room.host_id <> auth.uid() then
    raise exception 'Solo quien creó la sala puede iniciar la ronda.';
  end if;
  if v_room.status not in ('lobby', 'scoring') then
    raise exception 'La sala no está lista para iniciar otra ronda.';
  end if;
  if p_letter <> all(v_room.letters) or p_letter = any(v_room.used_letters) then
    raise exception 'La letra no está disponible para esta ronda.';
  end if;

  v_round := v_room.round_number + 1;
  update public.stop_rooms
  set status = 'playing',
      round_number = v_round,
      letter = p_letter,
      used_letters = array_append(used_letters, p_letter),
      played_letters = array_append(played_letters, p_letter),
      round_started_at = now(),
      scores_ready = false
  where id = p_room_id
  returning * into v_room;

  insert into public.stop_answers (room_id, round_number, player_id, category)
  select p_room_id, v_round, player.user_id, category.name
  from public.stop_players as player
  cross join unnest(v_room.categories) as category(name)
  where player.room_id = p_room_id
  on conflict do nothing;

  return v_room;
end;
$$;

create or replace function public.stop_stop_room_round(p_room_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_stop_room_member(p_room_id) then
    raise exception 'No perteneces a esta sala.';
  end if;

  update public.stop_rooms
  set status = 'scoring', scores_ready = false
  where id = p_room_id and status = 'playing';
  return found;
end;
$$;

revoke all on function public.create_stop_room(text, text[], text[], integer) from public, anon;
revoke all on function public.join_stop_room(text, text) from public, anon;
revoke all on function public.start_stop_room_round(uuid, text) from public, anon;
revoke all on function public.stop_stop_room_round(uuid) from public, anon;
grant execute on function public.create_stop_room(text, text[], text[], integer) to authenticated;
grant execute on function public.join_stop_room(text, text) to authenticated;
grant execute on function public.start_stop_room_round(uuid, text) to authenticated;
grant execute on function public.stop_stop_room_round(uuid) to authenticated;

do $$
declare
  v_table text;
begin
  foreach v_table in array array['stop_rooms', 'stop_players', 'stop_answers'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end;
$$;
