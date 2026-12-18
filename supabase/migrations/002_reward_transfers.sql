-- Add transfer history and idempotency protection for the Yotpo -> Rebillia POST.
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

comment on table public.reward_transfers is
  'Server-only audit trail and idempotency guard for cross-provider Yotpo redemption transfers.';
