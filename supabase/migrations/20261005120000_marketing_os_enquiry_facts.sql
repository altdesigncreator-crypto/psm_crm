-- Read-only access for Marketing OS to enquiry, lead and sales COUNTS.
--
-- Marketing OS (a separate app) shows enquiries, leads and sales per project
-- and per source. It must not read this database's tables, so it gets exactly
-- two functions that return aggregated numbers only: no names, phones, notes or
-- any other personal data.
--
--   marketing_os_enquiry_facts   counts by project, day and source
--   marketing_os_crm_projects    the project names used on leads, for linking
--
-- Both need an access key. Only its SHA-256 hash is stored here, in a schema the
-- API does not expose, so the key can't be read back from this database. To rotate:
-- insert a new hash into marketing_os.access_keys and set revoked_at on the old row.
--
-- How the counts are defined (kept in step with the CRM's own screens):
--   enquiries  rows in public.enquiries that were converted to a lead, counted on the
--              day the enquiry was logged and attributed to that lead's project (an
--              enquiry not yet converted has no project)
--   leads      rows in public.leads, counted on the day they were created
--   sold       leads whose status is 'sold' now, counted on the day they last moved to
--              'sold' (pipeline_history); a sale later reversed is not counted
--   source     the lead's lead_source (the CRM's standard list), falling back to the
--              enquiry's own source, then 'Unknown'
-- A project is matched by name, ignoring case, spaces and punctuation. A reference may
-- list several spellings separated by | (e.g. 'Ba Htoo Gyi Condo | Bahtoogyi').

create schema if not exists marketing_os;

revoke all on schema marketing_os from public, anon, authenticated;

create table marketing_os.access_keys (
  id          bigint generated always as identity primary key,
  name        text not null,
  secret_hash bytea not null unique,
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz
);

alter table marketing_os.access_keys enable row level security;

revoke all on marketing_os.access_keys from public, anon, authenticated;

insert into marketing_os.access_keys (name, secret_hash)
values ('Marketing OS', decode('181d13200ab785abe1a3e5ac7181d26d0637026c4fd8539b666ef6badd1b9b15', 'hex'));

create function marketing_os.check_key(p_secret text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if coalesce(p_secret, '') = '' or not exists (
    select 1 from marketing_os.access_keys
    where revoked_at is null and secret_hash = extensions.digest(p_secret, 'sha256')
  ) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
end $$;

-- Lower-cases and drops spaces and punctuation, so spellings of one project compare equal.
create function marketing_os.norm(p_text text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(lower(coalesce(p_text, '')), '[\s.,;:()*/\\''"_-]+', '', 'g');
$$;

create function public.marketing_os_enquiry_facts(
  p_secret text, p_refs text[], p_from date, p_to date, p_tz text default 'Asia/Yangon'
) returns table (ref text, day date, source text, enquiries integer, leads integer, sold integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing_os.check_key(p_secret);
  if coalesce(cardinality(p_refs), 0) = 0 then return; end if;
  if cardinality(p_refs) > 100 or p_to < p_from or p_to - p_from > 800 then
    raise exception 'INVALID_RANGE';
  end if;

  return query
  with wanted as (
    select r as ref, marketing_os.norm(a) as alias
    from unnest(p_refs) r, unnest(string_to_array(r, '|')) a
    where marketing_os.norm(a) <> ''
  ),
  lead_rows as (
    select w.ref, (l.created_at at time zone p_tz)::date as day,
           coalesce(nullif(btrim(l.lead_source), ''), 'Unknown') as source, 0 as e, 1 as l_, 0 as s
    from public.leads l join wanted w on w.alias = marketing_os.norm(l.preferred_project)
    where (l.created_at at time zone p_tz)::date between p_from and p_to
  ),
  enquiry_rows as (
    select w.ref, (e.created_at at time zone p_tz)::date as day,
           coalesce(nullif(btrim(l.lead_source), ''), nullif(btrim(e.source), ''), 'Unknown') as source,
           1 as e, 0 as l_, 0 as s
    from public.enquiries e
    join public.leads l on l.id = e.converted_lead_id
    join wanted w on w.alias = marketing_os.norm(l.preferred_project)
    where (e.created_at at time zone p_tz)::date between p_from and p_to
  ),
  sold_rows as (
    select w.ref, (h.sold_at at time zone p_tz)::date as day,
           coalesce(nullif(btrim(l.lead_source), ''), 'Unknown') as source,
           0 as e, 0 as l_, 1 as s
    from public.leads l
    join wanted w on w.alias = marketing_os.norm(l.preferred_project)
    cross join lateral (
      select coalesce(max(ph.changed_at), l.updated_at) as sold_at
      from public.pipeline_history ph where ph.lead_id = l.id and ph.to_stage = 'sold'
    ) h
    where l.status = 'sold' and (h.sold_at at time zone p_tz)::date between p_from and p_to
  ),
  all_rows as (
    select * from lead_rows union all select * from enquiry_rows union all select * from sold_rows
  )
  select a.ref, a.day, a.source, sum(a.e)::integer, sum(a.l_)::integer, sum(a.s)::integer
  from all_rows a
  group by a.ref, a.day, a.source
  order by a.ref, a.day, a.source;
end $$;

create function public.marketing_os_crm_projects(p_secret text)
returns table (name text, leads integer, last_lead date)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing_os.check_key(p_secret);
  return query
  select (array_agg(btrim(l.preferred_project) order by length(btrim(l.preferred_project)), btrim(l.preferred_project)))[1],
         count(*)::integer, max(l.created_at)::date
  from public.leads l
  where btrim(coalesce(l.preferred_project, '')) <> ''
  group by marketing_os.norm(l.preferred_project)
  order by count(*) desc
  limit 300;
end $$;

-- Reachable with the project's publishable key, but useless without the access key.
revoke all on function public.marketing_os_enquiry_facts(text, text[], date, date, text) from public;

revoke all on function public.marketing_os_crm_projects(text) from public;

grant execute on function public.marketing_os_enquiry_facts(text, text[], date, date, text) to anon, authenticated;

grant execute on function public.marketing_os_crm_projects(text) to anon, authenticated;

revoke all on function marketing_os.check_key(text), marketing_os.norm(text) from public, anon, authenticated;
