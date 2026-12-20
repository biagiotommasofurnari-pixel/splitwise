-- ============================================================
-- Conti in Comune — setup Supabase (piano gratuito)
-- Incolla TUTTO questo file in Supabase > SQL Editor e premi Run.
-- Puoi rieseguirlo: usa "if not exists" / "create or replace".
--
-- Modello di sicurezza:
-- - Le tabelle hanno RLS attiva e NESSUNA policy per il ruolo anon:
--   con la anon key pubblica non si può leggere né scrivere
--   direttamente nelle tabelle, né elencare i gruppi.
-- - Si accede solo tramite le funzioni cic_* qui sotto, che
--   richiedono il codice invito del gruppo (8 caratteri).
--   Il codice funziona come una password condivisa del gruppo:
--   chi lo conosce può vedere e modificare quel gruppo.
-- - Non c'è un account personale: chiunque abbia il codice è
--   "dentro". Condividi il codice solo con le persone del gruppo.
-- ============================================================

create extension if not exists pgcrypto;

create table if not exists public.cic_groups (
  id uuid primary key default gen_random_uuid(),
  invite_code text not null unique,
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.cic_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.cic_groups(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.cic_expenses (
  id uuid primary key,
  group_id uuid not null references public.cic_groups(id) on delete cascade,
  description text not null,
  amount_cents integer not null check (amount_cents > 0),
  payer_id uuid not null references public.cic_members(id),
  expense_date date not null,
  split_type text not null default 'equal' check (split_type in ('equal','custom','assigned')),
  shares jsonb not null default '{}'::jsonb,
  receipt_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Per chi aveva già eseguito una versione precedente di questo file:
alter table public.cic_expenses add column if not exists receipt_path text;
-- Valute estere: amount_cents resta sempre l'importo in EURO (saldi/divisioni),
-- qui l'originale e il tasso usato (euro per 1 unità di valuta).
alter table public.cic_expenses add column if not exists currency text not null default 'EUR';
alter table public.cic_expenses add column if not exists original_amount_cents bigint;
alter table public.cic_expenses add column if not exists exchange_rate numeric;
update public.cic_expenses set original_amount_cents = amount_cents, exchange_rate = 1
 where original_amount_cents is null;
-- Divisione "tutto a carico di" e valuta del gruppo:
-- amount_cents/shares sono sempre nella VALUTA DEL GRUPPO (base_currency).
-- Nei gruppi in euro coincide con l'euro, come prima. In un gruppo in
-- dollari i saldi restano in dollari finché non si converte in euro.
alter table public.cic_groups add column if not exists base_currency text not null default 'EUR';
alter table public.cic_groups add column if not exists conversions jsonb not null default '[]'::jsonb;
-- split_type: equal | custom | assigned ("tutto a carico di" i selezionati)
alter table public.cic_expenses drop constraint if exists cic_expenses_split_type_check;
alter table public.cic_expenses add constraint cic_expenses_split_type_check
  check (split_type in ('equal','custom','assigned'));

create table if not exists public.cic_payments (
  id uuid primary key,
  group_id uuid not null references public.cic_groups(id) on delete cascade,
  from_id uuid not null references public.cic_members(id),
  to_id uuid not null references public.cic_members(id),
  amount_cents integer not null check (amount_cents > 0),
  payment_date date not null,
  note text not null default '',
  created_at timestamptz not null default now()
);

alter table public.cic_payments add column if not exists currency text not null default 'EUR';

create index if not exists cic_members_group_idx  on public.cic_members(group_id);
create index if not exists cic_expenses_group_idx on public.cic_expenses(group_id);
create index if not exists cic_payments_group_idx on public.cic_payments(group_id);

-- Tabelle chiuse all'accesso diretto anonimo/autenticato.
alter table public.cic_groups   enable row level security;
alter table public.cic_members  enable row level security;
alter table public.cic_expenses enable row level security;
alter table public.cic_payments enable row level security;
revoke all on public.cic_groups, public.cic_members,
              public.cic_expenses, public.cic_payments
  from anon, authenticated;

-- ---------- Funzioni di supporto ----------

create or replace function public.cic_group_id(p_code text)
returns uuid
language sql
security definer
set search_path = public
as $$
  select id from public.cic_groups
  where invite_code = upper(trim(p_code));
$$;

create or replace function public.cic_group_json(p_group_id uuid)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', g.id,
    'name', g.name,
    'base_currency', coalesce(g.base_currency,'EUR'),
    'conversions', coalesce(g.conversions,'[]'::jsonb),
    'invite_code', g.invite_code,
    'created_at', g.created_at,
    'members', coalesce((
      select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name)
                       order by m.created_at)
      from public.cic_members m where m.group_id = g.id), '[]'::jsonb),
    'expenses', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id, 'description', e.description,
               'amount_cents', e.amount_cents, 'payer_id', e.payer_id,
               'expense_date', e.expense_date, 'split_type', e.split_type,
               'shares', e.shares, 'receipt_path', e.receipt_path, 'currency', coalesce(e.currency,'EUR'), 'original_amount_cents', coalesce(e.original_amount_cents, e.amount_cents), 'exchange_rate', coalesce(e.exchange_rate,1), 'created_at', e.created_at)
             order by e.created_at)
      from public.cic_expenses e where e.group_id = g.id), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'from_id', p.from_id, 'to_id', p.to_id,
               'amount_cents', p.amount_cents, 'payment_date', p.payment_date,
               'currency', coalesce(p.currency,'EUR'),
               'note', p.note, 'created_at', p.created_at)
             order by p.created_at)
      from public.cic_payments p where p.group_id = g.id), '[]'::jsonb)
  )
  from public.cic_groups g where g.id = p_group_id;
$$;

-- ---------- API usata dall'app ----------

create or replace function public.cic_create_group(p_name text, p_members text[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text;
  v_group_id uuid;
  v_name text;
  -- alfabeto senza caratteri ambigui (niente 0/O, 1/I/L)
  v_alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  i int;
begin
  if coalesce(trim(p_name), '') = '' then
    raise exception 'Nome gruppo vuoto';
  end if;
  if p_members is null or array_length(p_members, 1) < 2 then
    raise exception 'Servono almeno 2 persone';
  end if;
  loop
    v_code := '';
    for i in 1..8 loop
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.cic_groups where invite_code = v_code);
  end loop;
  insert into public.cic_groups (invite_code, name)
  values (v_code, trim(p_name))
  returning id into v_group_id;
  foreach v_name in array p_members loop
    if coalesce(trim(v_name), '') <> '' then
      insert into public.cic_members (group_id, name) values (v_group_id, trim(v_name));
    end if;
  end loop;
  return public.cic_group_json(v_group_id);
end;
$$;

create or replace function public.cic_get_group(p_code text)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public.cic_group_json(public.cic_group_id(p_code));
$$;

create or replace function public.cic_add_member(p_code text, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_group_id uuid := public.cic_group_id(p_code);
begin
  if v_group_id is null then raise exception 'Codice invito non valido'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Nome vuoto'; end if;
  if exists (select 1 from public.cic_members
             where group_id = v_group_id and lower(name) = lower(trim(p_name))) then
    raise exception 'Persona già presente';
  end if;
  insert into public.cic_members (group_id, name) values (v_group_id, trim(p_name));
  return public.cic_group_json(v_group_id);
end;
$$;

create or replace function public.cic_rename_group(p_code text, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_group_id uuid := public.cic_group_id(p_code);
begin
  if v_group_id is null then raise exception 'Codice invito non valido'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Nome vuoto'; end if;
  update public.cic_groups set name = trim(p_name) where id = v_group_id;
  return public.cic_group_json(v_group_id);
end;
$$;

create or replace function public.cic_delete_group(p_code text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_group_id uuid := public.cic_group_id(p_code);
begin
  if v_group_id is null then raise exception 'Codice invito non valido'; end if;
  delete from public.cic_groups where id = v_group_id;
  return true;
end;
$$;

create or replace function public.cic_upsert_expense(p_code text, p_expense jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group_id uuid := public.cic_group_id(p_code);
  v_payer uuid := (p_expense->>'payer_id')::uuid;
  v_key text;
begin
  if v_group_id is null then raise exception 'Codice invito non valido'; end if;
  if not exists (select 1 from public.cic_members
                 where id = v_payer and group_id = v_group_id) then
    raise exception 'Chi ha pagato non è nel gruppo';
  end if;
  for v_key in select jsonb_object_keys(coalesce(p_expense->'shares', '{}'::jsonb)) loop
    if not exists (select 1 from public.cic_members
                   where id = v_key::uuid and group_id = v_group_id) then
      raise exception 'Un partecipante non è nel gruppo';
    end if;
  end loop;
  insert into public.cic_expenses
    (id, group_id, description, amount_cents, payer_id, expense_date, split_type, shares, receipt_path, currency, original_amount_cents, exchange_rate)
  values (
    (p_expense->>'id')::uuid,
    v_group_id,
    p_expense->>'description',
    (p_expense->>'amount_cents')::integer,
    v_payer,
    (p_expense->>'expense_date')::date,
    coalesce(p_expense->>'split_type', 'equal'),
    coalesce(p_expense->'shares', '{}'::jsonb),
    nullif(p_expense->>'receipt_path', ''),
    coalesce(nullif(p_expense->>'currency',''), 'EUR'),
    coalesce((p_expense->>'original_amount_cents')::bigint, (p_expense->>'amount_cents')::bigint),
    coalesce((p_expense->>'exchange_rate')::numeric, 1)
  )
  on conflict (id) do update set
    description  = excluded.description,
    amount_cents = excluded.amount_cents,
    payer_id     = excluded.payer_id,
    expense_date = excluded.expense_date,
    split_type   = excluded.split_type,
    shares       = excluded.shares,
    receipt_path = excluded.receipt_path,
    currency = excluded.currency,
    original_amount_cents = excluded.original_amount_cents,
    exchange_rate = excluded.exchange_rate,
    updated_at   = now()
  where public.cic_expenses.group_id = v_group_id;
  return public.cic_group_json(v_group_id);
end;
$$;

create or replace function public.cic_delete_expense(p_code text, p_expense_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_group_id uuid := public.cic_group_id(p_code);
begin
  if v_group_id is null then raise exception 'Codice invito non valido'; end if;
  delete from public.cic_expenses
  where id = p_expense_id and group_id = v_group_id;
  return public.cic_group_json(v_group_id);
end;
$$;

create or replace function public.cic_add_payment(p_code text, p_payment jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_group_id uuid := public.cic_group_id(p_code);
begin
  if v_group_id is null then raise exception 'Codice invito non valido'; end if;
  if not exists (select 1 from public.cic_members
                 where id = (p_payment->>'from_id')::uuid and group_id = v_group_id)
     or not exists (select 1 from public.cic_members
                 where id = (p_payment->>'to_id')::uuid and group_id = v_group_id) then
    raise exception 'Persona non nel gruppo';
  end if;
  insert into public.cic_payments
    (id, group_id, from_id, to_id, amount_cents, payment_date, note, currency)
  values (
    (p_payment->>'id')::uuid,
    v_group_id,
    (p_payment->>'from_id')::uuid,
    (p_payment->>'to_id')::uuid,
    (p_payment->>'amount_cents')::integer,
    (p_payment->>'payment_date')::date,
    coalesce(p_payment->>'note', ''),
    coalesce(nullif(p_payment->>'currency',''), 'EUR')
  )
  on conflict (id) do nothing;
  return public.cic_group_json(v_group_id);
end;
$$;

create or replace function public.cic_delete_payment(p_code text, p_payment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_group_id uuid := public.cic_group_id(p_code);
begin
  if v_group_id is null then raise exception 'Codice invito non valido'; end if;
  delete from public.cic_payments
  where id = p_payment_id and group_id = v_group_id;
  return public.cic_group_json(v_group_id);
end;
$$;

-- Valuta del gruppo: impostabile solo a gruppo vuoto (con spese si usa
-- la conversione del saldo, così gli importi non cambiano significato).
create or replace function public.cic_set_group_currency(p_code text, p_currency text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_group_id uuid := public.cic_group_id(p_code);
begin
  if v_group_id is null then raise exception 'Codice invito non valido'; end if;
  if coalesce(trim(p_currency),'') = '' then raise exception 'Valuta vuota'; end if;
  if exists (select 1 from public.cic_expenses where group_id = v_group_id)
     or exists (select 1 from public.cic_payments where group_id = v_group_id) then
    raise exception 'Gruppo con spese: usa la conversione del saldo in euro';
  end if;
  update public.cic_groups set base_currency = upper(trim(p_currency)) where id = v_group_id;
  return public.cic_group_json(v_group_id);
end;
$$;

-- Conversione/chiusura in euro: ribasa importi, quote e rimborsi dalla
-- valuta del gruppo all'euro con il tasso scelto, registra l'operazione
-- in conversions e imposta il gruppo in euro. Tutto in una transazione.
create or replace function public.cic_convert_group(p_code text, p_rate numeric, p_date date)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group_id uuid := public.cic_group_id(p_code);
  v_from text;
  v_before jsonb;
  v_after jsonb;
begin
  if v_group_id is null then raise exception 'Codice invito non valido'; end if;
  if p_rate is null or p_rate <= 0 then raise exception 'Tasso non valido'; end if;
  select coalesce(base_currency,'EUR') into v_from from public.cic_groups where id = v_group_id;
  if v_from = 'EUR' then raise exception 'Il gruppo è già in euro'; end if;

  -- Saldi prima/dopo, per lo storico della conversione.
  with bal as (
    select m.id,
      coalesce((select sum(e.amount_cents) from public.cic_expenses e
                where e.group_id = v_group_id and e.payer_id = m.id),0)
      - coalesce((select sum((e.shares->>m.id::text)::bigint) from public.cic_expenses e
                where e.group_id = v_group_id and e.shares ? m.id::text),0)
      + coalesce((select sum(p.amount_cents) from public.cic_payments p
                where p.group_id = v_group_id and p.from_id = m.id),0)
      - coalesce((select sum(p.amount_cents) from public.cic_payments p
                where p.group_id = v_group_id and p.to_id = m.id),0) as cents
    from public.cic_members m where m.group_id = v_group_id)
  select jsonb_object_agg(id::text, cents),
         jsonb_object_agg(id::text, round(cents * p_rate))
    into v_before, v_after from bal;

  -- Spese: nuovo importo in euro, quote riscalate in proporzione
  -- (l'ultima quota assorbe l'arrotondamento, somma sempre esatta).
  update public.cic_expenses e set
    shares = (
      select coalesce(jsonb_object_agg(k,
        case when k = (select max(k2) from jsonb_object_keys(e.shares) as k2)
             then round(e.amount_cents * p_rate)
                  - coalesce((select sum(round((e.shares->>k3)::numeric
                        / nullif(e.amount_cents,0)
                        * round(e.amount_cents * p_rate)))
                      from jsonb_object_keys(e.shares) as k3
                      where k3 < (select max(k4) from jsonb_object_keys(e.shares) as k4)),0)
             else round((e.shares->>k)::numeric / nullif(e.amount_cents,0)
                        * round(e.amount_cents * p_rate)) end), '{}'::jsonb)
      from jsonb_object_keys(e.shares) as k),
    exchange_rate = case when coalesce(e.currency, v_from) = v_from then p_rate else e.exchange_rate end,
    amount_cents = round(e.amount_cents * p_rate),
    updated_at = now()
  where e.group_id = v_group_id;

  update public.cic_payments
     set amount_cents = round(amount_cents * p_rate), currency = 'EUR'
   where group_id = v_group_id;

  update public.cic_groups set
    base_currency = 'EUR',
    conversions = coalesce(conversions,'[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'date', coalesce(p_date, current_date), 'fromCurrency', v_from,
      'toCurrency', 'EUR', 'rate', p_rate,
      'balancesBefore', coalesce(v_before,'{}'::jsonb),
      'balancesAfter', coalesce(v_after,'{}'::jsonb)))
  where id = v_group_id;

  return public.cic_group_json(v_group_id);
end;
$$;

-- ---------- Scontrini (Supabase Storage) ----------
-- Bucket pubblico in lettura: la foto si apre con il suo URL, che contiene
-- codice invito + id spesa (UUID), quindi non è indovinabile né elencabile.
-- Scrittura/cancellazione: solo se la prima cartella del percorso è un
-- codice invito esistente (stesso modello di fiducia del resto dell'app).
insert into storage.buckets (id, name, public)
values ('scontrini', 'scontrini', true)
on conflict (id) do update set public = true;

create or replace function public.cic_code_valid(p_code text)
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (select 1 from public.cic_groups
                 where invite_code = upper(trim(p_code)));
$$;
revoke all on function public.cic_code_valid(text) from public;
grant execute on function public.cic_code_valid(text) to anon, authenticated;

drop policy if exists "scontrini lettura pubblica" on storage.objects;
create policy "scontrini lettura pubblica" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'scontrini');

drop policy if exists "scontrini carica con codice" on storage.objects;
create policy "scontrini carica con codice" on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'scontrini'
              and public.cic_code_valid((storage.foldername(name))[1]));

drop policy if exists "scontrini sostituisci con codice" on storage.objects;
create policy "scontrini sostituisci con codice" on storage.objects
  for update to anon, authenticated
  using (bucket_id = 'scontrini'
         and public.cic_code_valid((storage.foldername(name))[1]))
  with check (bucket_id = 'scontrini'
              and public.cic_code_valid((storage.foldername(name))[1]));

drop policy if exists "scontrini elimina con codice" on storage.objects;
create policy "scontrini elimina con codice" on storage.objects
  for delete to anon, authenticated
  using (bucket_id = 'scontrini'
         and public.cic_code_valid((storage.foldername(name))[1]));

-- Solo le funzioni API sono chiamabili con la anon key.
revoke all on function public.cic_group_id(text)    from public, anon, authenticated;
revoke all on function public.cic_group_json(uuid)  from public, anon, authenticated;
grant execute on function public.cic_create_group(text, text[])   to anon, authenticated;
grant execute on function public.cic_get_group(text)              to anon, authenticated;
grant execute on function public.cic_add_member(text, text)       to anon, authenticated;
grant execute on function public.cic_rename_group(text, text)     to anon, authenticated;
grant execute on function public.cic_delete_group(text)           to anon, authenticated;
grant execute on function public.cic_upsert_expense(text, jsonb)  to anon, authenticated;
grant execute on function public.cic_delete_expense(text, uuid)   to anon, authenticated;
grant execute on function public.cic_add_payment(text, jsonb)     to anon, authenticated;
grant execute on function public.cic_delete_payment(text, uuid)   to anon, authenticated;
grant execute on function public.cic_set_group_currency(text, text) to anon, authenticated;
grant execute on function public.cic_convert_group(text, numeric, date) to anon, authenticated;

-- ---------- Notifiche push (Web Push) ----------
-- Iscrizioni push per gruppo/dispositivo. Come le altre tabelle: RLS attiva,
-- nessuna policy anon, accesso solo tramite funzioni con codice invito.
-- La Edge Function cic-push legge le iscrizioni con la service_role key
-- (automatica nell'ambiente Edge) e invia le notifiche agli altri membri.
create table if not exists public.cic_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.cic_groups(id) on delete cascade,
  device_id text not null,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (group_id, endpoint)
);
create index if not exists cic_push_subs_group_idx
  on public.cic_push_subscriptions(group_id);

-- Registro invii: una voce (spesa/rimborso) genera al massimo una tornata
-- di notifiche, anche se l'app richiama la Edge Function più volte.
create table if not exists public.cic_push_sent (
  group_id uuid not null references public.cic_groups(id) on delete cascade,
  item_id uuid not null,
  kind text not null,
  sent_at timestamptz not null default now(),
  primary key (group_id, item_id)
);

alter table public.cic_push_subscriptions enable row level security;
alter table public.cic_push_sent          enable row level security;
revoke all on public.cic_push_subscriptions, public.cic_push_sent
  from anon, authenticated;

create or replace function public.cic_push_subscribe(
  p_code text, p_device_id text, p_subscription jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_group_id uuid := public.cic_group_id(p_code);
begin
  if v_group_id is null then raise exception 'Codice invito non valido'; end if;
  if coalesce(trim(p_device_id),'') = ''
     or coalesce(p_subscription->>'endpoint','') = ''
     or coalesce(p_subscription->'keys'->>'p256dh','') = ''
     or coalesce(p_subscription->'keys'->>'auth','') = '' then
    raise exception 'Iscrizione push non valida';
  end if;
  insert into public.cic_push_subscriptions
    (group_id, device_id, endpoint, p256dh, auth)
  values (v_group_id, trim(p_device_id), p_subscription->>'endpoint',
          p_subscription->'keys'->>'p256dh', p_subscription->'keys'->>'auth')
  on conflict (group_id, endpoint) do update set
    device_id = excluded.device_id,
    p256dh = excluded.p256dh,
    auth = excluded.auth,
    updated_at = now();
  return true;
end;
$$;

create or replace function public.cic_push_unsubscribe(
  p_code text, p_device_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_group_id uuid := public.cic_group_id(p_code);
begin
  if v_group_id is null then raise exception 'Codice invito non valido'; end if;
  delete from public.cic_push_subscriptions
  where group_id = v_group_id and device_id = trim(p_device_id);
  return true;
end;
$$;

grant execute on function public.cic_push_subscribe(text, text, jsonb) to anon, authenticated;
grant execute on function public.cic_push_unsubscribe(text, text)       to anon, authenticated;
