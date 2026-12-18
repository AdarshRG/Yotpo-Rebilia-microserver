-- Store state for BigCommerce OAuth installation and its automatically injected widget.
alter table public.merchant_stores
  add column if not exists bigcommerce_connected boolean not null default false,
  add column if not exists rewards_widget_installed boolean not null default false,
  add column if not exists rewards_widget_script_id text;
