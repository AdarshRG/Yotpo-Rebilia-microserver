-- Run this once in the Supabase SQL Editor for the study project.
-- Client roles intentionally receive no table policies. Only the server's
-- service-role key accesses this table after it verifies merchant ownership.
create table if not exists public.merchant_stores (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  store_name text not null check (char_length(store_name) between 2 and 100),
  store_hash text not null unique,
  storefront_origin text not null,
  credentials_ciphertext text not null,
  bigcommerce_connected boolean not null default false,
  rewards_widget_installed boolean not null default false,
  rewards_widget_script_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists merchant_stores_owner_id_idx
  on public.merchant_stores(owner_id);
create index if not exists merchant_stores_store_hash_idx
  on public.merchant_stores(store_hash);
create index if not exists merchant_stores_origin_idx
  on public.merchant_stores(storefront_origin);

alter table public.merchant_stores enable row level security;

revoke all on table public.merchant_stores from anon, authenticated;
grant all on table public.merchant_stores to service_role;

-- No SELECT/INSERT/UPDATE/DELETE policy is created. Browser clients therefore
-- cannot read this table, including encrypted credential blobs. The server
-- validates Supabase Auth and owner_id before using its service-role access.
comment on table public.merchant_stores is
  'Merchant tenant connections. Provider credentials are AES-GCM encrypted by the Next.js server.';
comment on column public.merchant_stores.credentials_ciphertext is
  'AES-256-GCM payload created by the server; never return it in an API response.';

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists merchant_stores_set_updated_at on public.merchant_stores;
create trigger merchant_stores_set_updated_at
before update on public.merchant_stores
for each row execute function public.set_updated_at();

-- The same transfer table is also available to fresh installations.
create table if not exists public.reward_transfers (
  id uuid primary key default gen_random_uuid(),
  store_hash text not null references public.merchant_stores(store_hash) on delete cascade,
  customer_email text not null,
  idempotency_key text not null,
  redemption_option_id bigint not null,
  status text not null check (status in ('processing', 'yotpo_redeemed', 'complete', 'failed', 'recovery_required')),
  amount_cents integer,
  yotpo_redemption_id text,
  rebillia_customer_id text,
  rebillia_credit_id text,
  result_json jsonb,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_hash, customer_email, idempotency_key)
);

create index if not exists reward_transfers_store_customer_idx
  on public.reward_transfers(store_hash, customer_email, created_at desc);
alter table public.reward_transfers enable row level security;
revoke all on table public.reward_transfers from anon, authenticated;
grant all on table public.reward_transfers to service_role;
drop trigger if exists reward_transfers_set_updated_at on public.reward_transfers;
create trigger reward_transfers_set_updated_at
before update on public.reward_transfers
for each row execute function public.set_updated_at();
