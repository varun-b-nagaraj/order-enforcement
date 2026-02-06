create table if not exists public.tea_claims (
  employee_id text primary key,
  email text,
  name text,
  phone text,
  has_ordered boolean not null default false,
  order_internal_id bigint,
  ordered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tea_claims_email_idx on public.tea_claims (email);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists tea_claims_set_updated_at on public.tea_claims;
create trigger tea_claims_set_updated_at
before update on public.tea_claims
for each row
execute function public.set_updated_at();

