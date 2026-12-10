begin;

create table public.ad_visits (
  id uuid primary key,
  ip_key text not null,
  ip_cipher text not null,
  keyword text not null check (char_length(keyword) between 1 and 100),
  landing text not null check (landing in ('sponge','ddanddara')),
  arrived_at timestamptz not null default now(),
  active_seconds integer not null default 0 check (active_seconds between 0 and 86400),
  converted_at timestamptz
);
create index ad_visits_arrived on public.ad_visits (arrived_at desc);
create index ad_visits_ip_arrived on public.ad_visits (ip_key, arrived_at desc);

create table public.ad_thresholds (
  id boolean primary key default true check (id),
  ten_minutes integer not null default 3 check (ten_minutes between 2 and 1000),
  one_hour integer not null default 5 check (one_hour between 2 and 1000),
  one_day integer not null default 10 check (one_day between 2 and 1000),
  check (ten_minutes <= one_hour and one_hour <= one_day)
);
insert into public.ad_thresholds default values;

create table public.ad_reviews (
  ip_key text primary key,
  status text not null check (status in ('watch','shared','reported','excluded')),
  reviewed_at timestamptz not null default now(),
  reviewed_by uuid not null
);
alter table public.ad_visits enable row level security;
alter table public.ad_thresholds enable row level security;
alter table public.ad_reviews enable row level security;
revoke all on public.ad_visits, public.ad_thresholds, public.ad_reviews from public, anon, authenticated;
grant select, insert, update, delete on public.ad_visits, public.ad_thresholds, public.ad_reviews to service_role;

create function public.ad_update_visit(visit_id uuid, seconds_seen integer, converted boolean)
returns void language sql set search_path = '' as $$
  update public.ad_visits set
    active_seconds = greatest(active_seconds, least(seconds_seen, 86400,
      greatest(0, extract(epoch from (now() - arrived_at))::integer + 5))),
    converted_at = case when converted then coalesce(converted_at, now()) else converted_at end
  where id = visit_id and arrived_at >= now() - interval '24 hours';
$$;

create function public.ad_candidates()
returns table (
  ip_key text, last_seen timestamptz, hits_10m bigint, hits_1h bigint,
  hits_24h bigint, conversions bigint, avg_active integer, review text
) language sql stable set search_path = '' as $$
  with counts as (
    select v.ip_key, max(v.arrived_at) as last_seen,
      count(*) filter (where v.arrived_at >= now() - interval '10 minutes') as hits_10m,
      count(*) filter (where v.arrived_at >= now() - interval '1 hour') as hits_1h,
      count(*) as hits_24h,
      count(v.converted_at) as conversions,
      round(avg(nullif(v.active_seconds, 0)))::integer as avg_active
    from public.ad_visits v
    where v.arrived_at >= now() - interval '24 hours'
    group by v.ip_key
  )
  select c.*, coalesce(r.status, 'watch')
  from counts c cross join public.ad_thresholds t
  left join public.ad_reviews r on r.ip_key = c.ip_key and r.reviewed_at >= now() - interval '30 days'
  where c.hits_10m >= t.ten_minutes or c.hits_1h >= t.one_hour or c.hits_24h >= t.one_day
  order by (coalesce(r.status, 'watch') <> 'watch'), (c.conversions > 0), c.last_seen desc, c.ip_key
  limit 200;
$$;

revoke execute on function public.ad_update_visit(uuid, integer, boolean), public.ad_candidates() from public, anon, authenticated;
grant execute on function public.ad_update_visit(uuid, integer, boolean), public.ad_candidates() to service_role;
commit;
