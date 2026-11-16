-- =============================================================================
-- PSM Real Estate Sales CRM — Postgres schema for Supabase
-- =============================================================================
-- Org model: department-scoped (house / condo / project), with dynamic roles
-- (section 2a) — five built-in (boss, super_admin, admin, manager, sale) plus
-- any created from Role Management. See src/lib/permissions.ts for the
-- client-side mirror of this model.
--
-- Run this whole file once against a fresh Supabase project's SQL editor
-- (or `supabase db push` if you wire it into supabase/migrations). It is
-- idempotent-ish (uses IF NOT EXISTS / OR REPLACE / DROP POLICY IF EXISTS)
-- so it can be re-run during development.
-- =============================================================================

create extension if not exists pgcrypto;

-- =============================================================================
-- 1. ENUM TYPES
-- =============================================================================

do $$ begin
  create type user_status as enum ('active', 'inactive');
exception when duplicate_object then null; end $$;

-- Consolidated lead stage. The FRD describes two near-identical vocabularies
-- (section 6 "Lead Lifecycle" vs section 9 "Pipeline Module"); they are
-- merged here into one field so the Kanban board, dashboard counts, and
-- funnel analytics all read from a single source of truth.
do $$ begin
  create type lead_stage as enum (
    'new', 'contacted', 'qualified', 'appointment',
    'site_visit', 'negotiation', 'booking', 'sold', 'lost'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type lead_grade as enum ('A', 'B', 'C');
exception when duplicate_object then null; end $$;

do $$ begin
  create type followup_type as enum (
    'phone', 'messenger', 'whatsapp', 'viber', 'email', 'meeting', 'site_visit'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type followup_status as enum (
    'interested', 'not_interested', 'busy', 'no_answer',
    'call_later', 'site_visit', 'booking', 'lost'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type checkin_status as enum ('on_time', 'late', 'absent', 'leave', 'field_work');
exception when duplicate_object then null; end $$;

do $$ begin
  create type warning_reason as enum (
    'followup_overdue', 'customer_complaint', 'no_activity',
    'late_checkin', 'pipeline_stalled', 'missed_appointment'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type notification_type as enum (
    'new_lead_assigned', 'followup_reminder', 'appointment_reminder',
    'site_visit_reminder', 'booking_confirmation', 'warning_notification',
    'checkin_reminder', 'new_enquiry_assigned', 'enquiry_accepted', 'enquiry_completed',
    'enquiry_unqualified_requested', 'enquiry_unqualified_reviewed'
  );
exception when duplicate_object then null; end $$;

-- Type already existed on every live install before these values were
-- added — the create above only fires on a fresh install, so this covers
-- the rest.
alter type notification_type add value if not exists 'new_enquiry_assigned';
alter type notification_type add value if not exists 'enquiry_accepted';
alter type notification_type add value if not exists 'enquiry_completed';
alter type notification_type add value if not exists 'enquiry_unqualified_requested';
alter type notification_type add value if not exists 'enquiry_unqualified_reviewed';

do $$ begin
  create type appt_status as enum ('scheduled', 'completed', 'missed', 'cancelled');
exception when duplicate_object then null; end $$;

-- Enquiries sit in front of Leads: Admin logs one and assigns it directly to
-- a Manager or Sales Person, who works it themselves end to end: Contacted
-- ('accepted'), then Turn to Lead ('completed') or Unqualified, which an
-- admin confirms ('unqualified_pending' -> 'unqualified', see section 25).
-- No decline/reassign step by design.
do $$ begin
  create type enquiry_status as enum ('pending', 'accepted', 'unqualified_pending', 'unqualified', 'completed');
exception when duplicate_object then null; end $$;
alter type enquiry_status add value if not exists 'unqualified_pending' after 'accepted';
alter type enquiry_status add value if not exists 'unqualified' after 'unqualified_pending';

-- =============================================================================
-- 2. CORE TABLES
-- =============================================================================

-- Branches (Yangon, Mandalay, …) own departments; everything that belongs
-- to a department belongs to its branch. See section 24 for who may edit them.
create table if not exists public.branches (
  code        text primary key check (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  name        text not null check (length(trim(name)) between 1 and 60),
  name_mm     text,
  sort_order  integer not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);

insert into public.branches (code, name, name_mm, sort_order) values
  ('yangon',   'Yangon',   'ရန်ကုန်',  10),
  ('mandalay', 'Mandalay', 'မန္တလေး', 20)
on conflict (code) do nothing;

create table if not exists public.departments (
  code         text primary key,
  name         text not null,
  branch_code  text not null references public.branches(code),
  -- Which project / lead-source list (Condo or House & Land) its forms use.
  category     text check (category in ('condo', 'house_land')),
  is_active    boolean not null default true,
  created_at   timestamptz not null default now()
);

create index if not exists idx_departments_branch on public.departments(branch_code);

create table if not exists public.attendance_settings (
  department_code  text primary key references public.departments(code) on delete cascade,
  window_start     time not null default '07:00',
  window_end       time not null default '10:00',
  require_gps      boolean not null default true,
  require_photo    boolean not null default false,
  updated_by       uuid,
  updated_at       timestamptz not null default now()
);

-- =============================================================================
-- 2a. ROLES & PERMISSIONS — roles are data, not code. A role holds a set of
-- permissions, each at a scope (own / team / department / all). The RLS
-- policies in section 12 only ever ask "what scope does the caller have for
-- permission X?" (public.my_scope), never "is the caller an Admin?".
-- Built-in roles are seeded below; more are created from Role Management.
-- =============================================================================

-- Catalog tables -----------------------------------------------------------

create table if not exists public.roles (
  key                  text primary key check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name                 text not null check (length(trim(name)) between 1 and 60),
  name_mm              text,
  description          text,
  -- Seniority: lower is more senior. Orders role lists and decides who may
  -- edit whom (you can only edit roles with a higher rank than your own).
  rank                 integer not null check (rank >= 0),
  -- Built-in roles can be re-permissioned but not deleted.
  is_system            boolean not null default false,
  -- The single all-access role. Its permissions are implicit (always every
  -- permission at its widest scope), so it can never be locked out.
  is_owner             boolean not null default false,
  -- Department-scoped roles must belong to a department; global roles
  -- (Boss / Super Admin) don't.
  requires_department  boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create unique index if not exists roles_single_owner on public.roles (is_owner) where is_owner;

create table if not exists public.permissions (
  key          text primary key,
  category     text not null,
  -- Scopes this permission supports, narrowest first. A yes/no permission
  -- has just {all}.
  scopes       text[] not null check (scopes <@ array['own', 'team', 'department', 'branch', 'all']::text[] and cardinality(scopes) > 0),
  sort_order   integer not null default 0,
  description  text not null,
  -- 'access' grants data or actions. 'capability' only makes the holder
  -- eligible for something others grant (being a team's manager, being
  -- assigned enquiries) — it doesn't count when checking for escalation.
  kind         text not null default 'access' check (kind in ('access', 'capability'))
);

create table if not exists public.role_permissions (
  role_key        text not null references public.roles(key) on delete cascade,
  permission_key  text not null references public.permissions(key) on delete cascade,
  scope           text not null check (scope in ('own', 'team', 'department', 'branch', 'all')),
  primary key (role_key, permission_key)
);

create index if not exists idx_role_permissions_permission on public.role_permissions(permission_key);


-- Permission catalog -------------------------------------------------------
-- Owned by code: re-running refreshes descriptions and allowed scopes.

insert into public.permissions (key, category, scopes, sort_order, description, kind) values
  ('leads.view',               'leads',      '{own,team,department,branch,all}', 10,  'See leads and their history, follow-ups, appointments and site visits', 'access'),
  ('leads.edit',               'leads',      '{own,team,department,branch,all}', 20,  'Edit lead details and move leads through the pipeline', 'access'),
  ('leads.followup',           'leads',      '{own,team,department,branch,all}', 30,  'Log follow-ups, appointments and site visits', 'access'),
  ('leads.reassign',           'leads',      '{team,department,branch,all}',     40,  'Assign or reassign leads to other staff', 'access'),
  ('leads.delete',             'leads',      '{own,team,department,branch,all}', 50,  'Delete leads', 'access'),
  ('leads.import',             'leads',      '{all}',                     60,  'Import leads from a spreadsheet', 'access'),
  ('leads.bulk_delete',        'leads',      '{all}',                     70,  'Select and delete many leads at once', 'access'),
  ('enquiries.view',           'enquiries',  '{own,team,department,branch,all}', 110, 'See enquiries', 'access'),
  ('enquiries.create',         'enquiries',  '{department,branch,all}',          120, 'Log new enquiries and assign them to staff', 'access'),
  ('enquiries.manage',         'enquiries',  '{department,branch,all}',          130, 'Correct or delete other people''s pending enquiries', 'access'),
  ('enquiries.manage_accepted','enquiries',  '{all}',                     140, 'Also correct or delete enquiries after they''re accepted', 'access'),
  ('enquiries.receive',        'enquiries',  '{all}',                     150, 'Can be assigned enquiries', 'capability'),
  ('staff.view',               'staff',      '{team,department,branch,all}',     210, 'See staff profiles (department-wide or wider opens the Staff page)', 'access'),
  ('staff.manage',             'staff',      '{all}',                     220, 'Create, edit, deactivate and delete staff accounts; reset passwords', 'access'),
  ('staff.warn',               'staff',      '{team,department,branch,all}',     230, 'Issue warnings to staff', 'access'),
  ('staff.notify',             'staff',      '{all}',                     240, 'Send push notifications to other staff', 'access'),
  ('attendance.manage',        'staff',      '{team,department,branch,all}',     250, 'See and adjust other people''s check-ins', 'access'),
  ('attendance.delete',        'staff',      '{all}',                     260, 'Delete check-in records', 'access'),
  ('teams.view',               'teams',      '{department,branch,all}',          310, 'See teams', 'access'),
  ('teams.manage',             'teams',      '{department,branch,all}',          320, 'Create teams and change their members', 'access'),
  ('teams.lead',               'teams',      '{all}',                     330, 'Can be a team''s manager', 'capability'),
  ('teams.join',               'teams',      '{all}',                     340, 'Can be a team member', 'capability'),
  ('reports.kpi',              'reports',    '{all}',                     410, 'KPI board and analytics', 'access'),
  ('reports.team_activity',    'reports',    '{all}',                     420, 'Team activity', 'access'),
  ('reports.project_insights', 'reports',    '{all}',                     430, 'Project insights', 'access'),
  ('catalog.manage',           'system',     '{branch,all}',                     510, 'Manage the project and lead-source lists', 'access'),
  ('system.configure',         'system',     '{all}',                     530, 'Departments, attendance windows, system settings and backups', 'access'),
  ('audit.view',               'system',     '{all}',                     540, 'Read the audit log', 'access'),
  ('roles.manage',             'system',     '{all}',                     550, 'Create and edit roles and their permissions', 'access')
on conflict (key) do update
  set category = excluded.category, scopes = excluded.scopes,
      sort_order = excluded.sort_order, description = excluded.description, kind = excluded.kind;


-- Built-in roles -------------------
-- `on conflict do nothing`: re-running never overwrites an admin's edits.

insert into public.roles (key, name, name_mm, rank, is_system, is_owner, requires_department) values
  ('boss',        'Boss',         'ဘော့စ်',              0,  true, true,  false),
  ('super_admin', 'Super Admin',  'အကြီးတန်း Admin',      10, true, false, false),
  ('admin',       'Admin',        'Admin',               20, true, false, true),
  ('manager',     'Manager',      'မန်နေဂျာ',             30, true, false, true),
  ('sale',        'Sales Person', 'အရောင်းဝန်ထမ်း',        40, true, false, true)
on conflict (key) do nothing;

insert into public.role_permissions (role_key, permission_key, scope)
select v.role_key, v.permission_key, v.scope
from (values
  -- Super Admin: everything, globally (Boss is the owner role — implicit).
  ('super_admin', 'leads.view', 'all'), ('super_admin', 'leads.edit', 'all'),
  ('super_admin', 'leads.followup', 'all'), ('super_admin', 'leads.reassign', 'all'),
  ('super_admin', 'leads.delete', 'all'), ('super_admin', 'leads.import', 'all'),
  ('super_admin', 'leads.bulk_delete', 'all'),
  ('super_admin', 'enquiries.view', 'all'), ('super_admin', 'enquiries.create', 'all'),
  ('super_admin', 'enquiries.manage', 'all'), ('super_admin', 'enquiries.manage_accepted', 'all'),
  ('super_admin', 'staff.view', 'all'), ('super_admin', 'staff.manage', 'all'),
  ('super_admin', 'staff.warn', 'all'), ('super_admin', 'staff.notify', 'all'),
  ('super_admin', 'attendance.manage', 'all'), ('super_admin', 'attendance.delete', 'all'),
  ('super_admin', 'teams.view', 'all'), ('super_admin', 'teams.manage', 'all'),
  ('super_admin', 'reports.kpi', 'all'), ('super_admin', 'reports.team_activity', 'all'),
  ('super_admin', 'reports.project_insights', 'all'),
  ('super_admin', 'catalog.manage', 'all'),
  ('super_admin', 'system.configure', 'all'), ('super_admin', 'audit.view', 'all'),
  ('super_admin', 'roles.manage', 'all'),
  -- Admin: their own department.
  ('admin', 'leads.view', 'department'), ('admin', 'leads.edit', 'department'),
  ('admin', 'leads.followup', 'department'), ('admin', 'leads.reassign', 'department'),
  ('admin', 'leads.import', 'all'),
  ('admin', 'enquiries.view', 'department'), ('admin', 'enquiries.create', 'department'),
  ('admin', 'enquiries.manage', 'department'),
  ('admin', 'staff.view', 'department'), ('admin', 'staff.warn', 'department'),
  ('admin', 'staff.notify', 'all'), ('admin', 'attendance.manage', 'department'),
  ('admin', 'teams.view', 'department'), ('admin', 'teams.manage', 'department'),
  ('admin', 'reports.team_activity', 'all'), ('admin', 'reports.project_insights', 'all'),
  ('admin', 'catalog.manage', 'branch'),
  -- Manager: the teams they run, plus their own leads.
  ('manager', 'leads.view', 'team'), ('manager', 'leads.edit', 'own'),
  ('manager', 'leads.followup', 'own'), ('manager', 'leads.reassign', 'team'),
  ('manager', 'leads.delete', 'own'), ('manager', 'leads.import', 'all'),
  ('manager', 'enquiries.view', 'own'), ('manager', 'enquiries.receive', 'all'),
  ('manager', 'staff.view', 'team'), ('manager', 'staff.warn', 'team'),
  ('manager', 'attendance.manage', 'team'),
  ('manager', 'teams.view', 'department'), ('manager', 'teams.lead', 'all'),
  ('manager', 'reports.team_activity', 'all'), ('manager', 'reports.project_insights', 'all'),
  ('manager', 'catalog.manage', 'branch'),
  -- Sales Person: their own work.
  ('sale', 'leads.view', 'own'), ('sale', 'leads.edit', 'own'),
  ('sale', 'leads.followup', 'own'), ('sale', 'leads.delete', 'own'),
  ('sale', 'enquiries.view', 'own'), ('sale', 'enquiries.receive', 'all'),
  ('sale', 'teams.view', 'department'), ('sale', 'teams.join', 'all')
) as v(role_key, permission_key, scope)
where not exists (select 1 from public.role_permissions rp where rp.role_key = v.role_key)
on conflict do nothing;


create table if not exists public.profiles (
  id               uuid primary key references auth.users(id) on delete cascade,
  email            text not null unique,
  name             text not null,
  phone            text,
  role             text not null default 'sale' references public.roles(key),
  department_code  text references public.departments(code),
  status           user_status not null default 'active',
  avatar_url       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists idx_profiles_department on public.profiles(department_code);
create index if not exists idx_profiles_role on public.profiles(role);
create index if not exists idx_profiles_status on public.profiles(status);

-- Departments are managed dynamically from the app (Settings → System
-- Configuration, Boss/Super Admin only — see departments_write RLS policy
-- below), not a fixed code list. Auto-provision a default attendance window
-- whenever a new one is created so check-in still works immediately.
create or replace function public.provision_department_defaults() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.attendance_settings (department_code)
  values (new.code)
  on conflict (department_code) do nothing;
  return new;
end;
$$;

drop trigger if exists trg_departments_provision on public.departments;
create trigger trg_departments_provision after insert on public.departments
  for each row execute function public.provision_department_defaults();

-- Backfill FKs that reference profiles (declared above the table in a couple
-- of spots for readability further down) once profiles exists.
alter table public.attendance_settings
  drop constraint if exists attendance_settings_updated_by_fkey,
  add constraint attendance_settings_updated_by_fkey
    foreign key (updated_by) references public.profiles(id);

-- =============================================================================
-- 2b. TEAMS — the layer between Department and individual staff. A
-- department has many teams; each team has one Manager and any number of
-- Sales People. A Manager can run more than one team, and a Sales Person
-- can belong to more than one team (both deliberately many-to-many), which
-- is why membership is a join table rather than a column on profiles.
-- =============================================================================

create table if not exists public.teams (
  id               uuid primary key default gen_random_uuid(),
  name             text not null,
  department_code  text not null references public.departments(code),
  manager_id       uuid references public.profiles(id),
  is_active        boolean not null default true,
  created_at       timestamptz not null default now()
);

create index if not exists idx_teams_department on public.teams(department_code);
create index if not exists idx_teams_manager on public.teams(manager_id);

create table if not exists public.team_members (
  team_id          uuid not null references public.teams(id) on delete cascade,
  sale_person_id   uuid not null references public.profiles(id) on delete cascade,
  added_at         timestamptz not null default now(),
  primary key (team_id, sale_person_id)
);

create index if not exists idx_team_members_person on public.team_members(sale_person_id);

-- Keep team structure inside one department: a team's manager, and every
-- member of that team, must belong to the same department as the team.
create or replace function public.enforce_team_manager_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_dept text;
begin
  if new.manager_id is not null then
    if public.user_scope(new.manager_id, 'teams.lead') = 0 then
      raise exception 'A team''s manager must have a role that can lead teams.';
    end if;
    select department_code into v_dept from public.profiles where id = new.manager_id;
    if v_dept is distinct from new.department_code then
      raise exception 'A manager can only run teams inside their own department.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_teams_manager_rules on public.teams;
create trigger trg_teams_manager_rules before insert or update of manager_id, department_code on public.teams
  for each row execute function public.enforce_team_manager_rules();

-- When a manager is assigned to run a team (on team creation, or by
-- reassignment), any lead they personally own that's sitting unfiled
-- (team_id null) in that team's department gets filed under it — otherwise
-- it stays invisible to team-scoped leads_select forever, since a manager
-- only ever sees leads with a team_id they run. enforce_team_manager_rules
-- above already guarantees the manager's own department matches the team's,
-- so no separate department check is needed here.
create or replace function public.cascade_team_manager_assign() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.manager_id is not null and (tg_op = 'INSERT' or new.manager_id is distinct from old.manager_id) then
    update public.leads
      set team_id = new.id
      where owner_id = new.manager_id
        and team_id is null
        and department_code = new.department_code;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_teams_cascade_manager on public.teams;
create trigger trg_teams_cascade_manager after insert or update of manager_id on public.teams
  for each row execute function public.cascade_team_manager_assign();

create or replace function public.enforce_team_member_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_dept text;
  v_team_dept text;
begin
  select department_code into v_dept from public.profiles where id = new.sale_person_id;
  select department_code into v_team_dept from public.teams where id = new.team_id;
  if public.user_scope(new.sale_person_id, 'teams.join') = 0 then
    raise exception 'Only staff whose role can join teams can be added to a team.';
  end if;
  if v_dept is distinct from v_team_dept then
    raise exception 'A sales person can only join teams inside their own department.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_team_members_rules on public.team_members;
create trigger trg_team_members_rules before insert on public.team_members
  for each row execute function public.enforce_team_member_rules();

-- When a salesperson joins a team, any lead they already own that's sitting
-- unfiled (team_id null) — most commonly because their department changed
-- moments earlier via cascade_profile_department_change, which clears
-- team_id since it can't guess the right team — gets filed under their new
-- team, so its manager can actually see it. A lead already filed under a
-- different team is left alone: team membership is additive (a salesperson
-- can be on more than one team), and an explicitly-chosen team assignment
-- is never silently overridden. enforce_team_member_rules above already
-- guarantees the salesperson's department matches the team's.
create or replace function public.cascade_team_member_join() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_dept text;
begin
  select department_code into v_dept from public.teams where id = new.team_id;
  update public.leads
    set team_id = new.team_id
    where owner_id = new.sale_person_id
      and team_id is null
      and department_code = v_dept;
  return new;
end;
$$;

drop trigger if exists trg_team_members_cascade_join on public.team_members;
create trigger trg_team_members_cascade_join after insert on public.team_members
  for each row execute function public.cascade_team_member_join();

-- =============================================================================
-- 3. LEADS + ASSIGNMENT HISTORY
-- =============================================================================

create table if not exists public.leads (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null,
  phone              text not null,
  email              text,
  current_location   text,
  interest_type      text,
  property_type      text,
  preferred_project  text,
  budget_range       text,
  purpose            text,
  lead_source        text,
  department_code    text not null references public.departments(code),
  team_id            uuid references public.teams(id),
  status             lead_stage not null default 'new',
  lead_grade         lead_grade,
  lead_grade_reason  text,
  owner_id           uuid references public.profiles(id),
  created_by         uuid references public.profiles(id),
  -- Sale details, required on entering Sold (enforce_sale_details, §9).
  -- commission_amount is the company's income from the sale.
  sale_amount        numeric(14, 2) constraint leads_sale_amount_check check (sale_amount is null or sale_amount >= 0),
  commission_rate    numeric(5, 2) constraint leads_commission_rate_check check (commission_rate is null or commission_rate between 0 and 100),
  commission_amount  numeric(14, 2) generated always as (round(sale_amount * commission_rate / 100, 2)) stored,
  sold_at            timestamptz,
  latitude           double precision,
  longitude          double precision,
  next_follow_up_at  timestamptz,
  remarks            text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create index if not exists idx_leads_department on public.leads(department_code);
create index if not exists idx_leads_owner on public.leads(owner_id);
create index if not exists idx_leads_status on public.leads(status);
create index if not exists idx_leads_next_followup on public.leads(next_follow_up_at);
-- preferred_project is entered as free text in the Add Lead form (no fixed
-- project list) — index it so the Leads page's project filter/search stays
-- fast as values become more varied.
create index if not exists idx_leads_preferred_project on public.leads(preferred_project);
create index if not exists idx_leads_team on public.leads(team_id);
-- Backs both the default "Newest first" sort and the Date Added filter on
-- the Leads list, plus Dashboard/TeamActivity date-range queries.
create index if not exists idx_leads_created_at on public.leads(created_at desc);
-- KPI Board attributes deals and company income to the period they closed in.
create index if not exists idx_leads_sold_at on public.leads(sold_at desc) where status = 'sold';

-- A lead's team (if any — team_id is nullable, chosen at creation time when
-- the owner belongs to more than one team) must belong to the same
-- department as the lead itself.
create or replace function public.enforce_lead_team_department() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_team_dept text;
begin
  if new.team_id is not null then
    select department_code into v_team_dept from public.teams where id = new.team_id;
    if v_team_dept is distinct from new.department_code then
      raise exception 'A lead''s team must belong to the same department as the lead.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_leads_team_department on public.leads;
create trigger trg_leads_team_department before insert or update of team_id, department_code on public.leads
  for each row execute function public.enforce_lead_team_department();

-- Timeline & Payment step was removed from the Add Lead form — drop the
-- now-unused columns. Safe to re-run: IF EXISTS makes it a no-op on fresh
-- installs where the CREATE TABLE above never created them.
alter table public.leads drop column if exists urgency;
alter table public.leads drop column if exists urgency_remarks;
alter table public.leads drop column if exists payment_method;

-- Optional evidence photos — captured at Add Lead time, or attached later
-- from the lead's own page if skipped. Nullable, no default: most leads
-- will never touch a site visit or a scheduled appointment at all.
alter table public.leads add column if not exists visit_photo_url text;
alter table public.leads add column if not exists appointment_photo_url text;

-- History of who has owned a lead. A lead always has exactly one *current*
-- owner (leads.owner_id); this table is the audit trail behind it and is
-- what lets RLS answer "did this manager assign this lead away already?".
create table if not exists public.lead_assignments (
  id           uuid primary key default gen_random_uuid(),
  lead_id      uuid not null references public.leads(id) on delete cascade,
  assigned_to  uuid not null references public.profiles(id),
  assigned_by  uuid references public.profiles(id),
  note         text,
  assigned_at  timestamptz not null default now()
);

create index if not exists idx_lead_assignments_lead on public.lead_assignments(lead_id);

-- =============================================================================
-- 3b. ENQUIRIES
-- =============================================================================
-- A pre-Lead triage stage: Admin (or above) logs an enquiry and assigns it
-- directly to a Manager or Sales Person, who works it end to end (accept,
-- contact, convert to a real Lead) with no decline/reassign step.

-- Backs the ENQ-YYMMDDNNNN id below with an atomic per-day sequence. A
-- count(*)+1 / max()+1 approach would double-assign a number under
-- concurrent inserts; the upsert in generate_enquiry_no() below takes a row
-- lock on this table instead, so it can't.
create table if not exists public.enquiry_counters (
  day_key   text primary key,
  last_seq  integer not null default 0
);

create table if not exists public.enquiries (
  id                 uuid primary key default gen_random_uuid(),
  enquiry_no         text not null unique,
  name               text not null,
  phone              text not null,
  budget             text,
  source             text,
  message            text,
  assigned_to        uuid not null references public.profiles(id),
  assigned_by        uuid references public.profiles(id),
  status             enquiry_status not null default 'pending',
  accepted_at        timestamptz,
  completed_at       timestamptz,
  converted_lead_id  uuid references public.leads(id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create index if not exists idx_enquiries_assigned_to on public.enquiries(assigned_to);
create index if not exists idx_enquiries_status on public.enquiries(status);
create index if not exists idx_enquiries_created_at on public.enquiries(created_at desc);

-- No timezone conversion, matching the rest of this schema (e.g.
-- check_ins.check_in_date default current_date) — the sequence just resets
-- whenever the server's own date rolls over.
create or replace function public.generate_enquiry_no() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_day_key text := to_char(now(), 'YYMMDD');
  v_seq int;
begin
  insert into public.enquiry_counters (day_key, last_seq)
  values (v_day_key, 1)
  on conflict (day_key) do update set last_seq = public.enquiry_counters.last_seq + 1
  returning last_seq into v_seq;

  new.enquiry_no := 'ENQ-' || v_day_key || lpad(v_seq::text, 4, '0');
  return new;
end;
$$;

drop trigger if exists trg_enquiries_generate_no on public.enquiries;
create trigger trg_enquiries_generate_no before insert on public.enquiries
  for each row execute function public.generate_enquiry_no();

-- =============================================================================
-- 4. FOLLOW-UPS, PIPELINE HISTORY, APPOINTMENTS, SITE VISITS, WARNINGS
-- =============================================================================

create table if not exists public.follow_ups (
  id                 uuid primary key default gen_random_uuid(),
  lead_id            uuid not null references public.leads(id) on delete cascade,
  created_by         uuid references public.profiles(id),
  type               followup_type not null,
  status             followup_status not null,
  notes              text,
  next_follow_up_at  timestamptz,
  created_at         timestamptz not null default now()
);

create index if not exists idx_followups_lead on public.follow_ups(lead_id);
create index if not exists idx_followups_created_at on public.follow_ups(created_at desc);
create index if not exists idx_followups_status on public.follow_ups(status);
create index if not exists idx_followups_created_by on public.follow_ups(created_by);

create table if not exists public.pipeline_history (
  id           uuid primary key default gen_random_uuid(),
  lead_id      uuid not null references public.leads(id) on delete cascade,
  from_stage   lead_stage,
  to_stage     lead_stage not null,
  changed_by   uuid references public.profiles(id),
  changed_at   timestamptz not null default now()
);

create index if not exists idx_pipeline_history_lead on public.pipeline_history(lead_id);

create table if not exists public.appointments (
  id             uuid primary key default gen_random_uuid(),
  lead_id        uuid not null references public.leads(id) on delete cascade,
  scheduled_by   uuid references public.profiles(id),
  scheduled_at   timestamptz not null,
  location       text,
  notes          text,
  status         appt_status not null default 'scheduled',
  created_at     timestamptz not null default now()
);

create index if not exists idx_appointments_lead on public.appointments(lead_id);

create table if not exists public.site_visits (
  id             uuid primary key default gen_random_uuid(),
  lead_id        uuid not null references public.leads(id) on delete cascade,
  scheduled_by   uuid references public.profiles(id),
  scheduled_at   timestamptz not null,
  location       text,
  notes          text,
  status         appt_status not null default 'scheduled',
  created_at     timestamptz not null default now()
);

create index if not exists idx_site_visits_lead on public.site_visits(lead_id);

create table if not exists public.warnings (
  id           uuid primary key default gen_random_uuid(),
  lead_id      uuid references public.leads(id) on delete set null,
  issued_to    uuid not null references public.profiles(id),
  issued_by    uuid not null references public.profiles(id),
  reason       warning_reason not null,
  message      text,
  created_at   timestamptz not null default now()
);

create index if not exists idx_warnings_issued_to on public.warnings(issued_to);

-- =============================================================================
-- 5. ATTENDANCE
-- =============================================================================

create table if not exists public.check_ins (
  id               uuid primary key default gen_random_uuid(),
  employee_id      uuid not null references public.profiles(id),
  department_code  text not null references public.departments(code),
  check_in_date    date not null default current_date,
  check_in_time    timestamptz not null default now(),
  latitude         double precision,
  longitude        double precision,
  photo_url        text,
  status           checkin_status not null default 'on_time',
  is_late          boolean not null default false,
  notes            text,
  approved_by      uuid references public.profiles(id),
  approved_at      timestamptz,
  created_at       timestamptz not null default now(),
  unique (employee_id, check_in_date)
);

create index if not exists idx_checkins_department on public.check_ins(department_code);
create index if not exists idx_checkins_date on public.check_ins(check_in_date);

-- =============================================================================
-- 6. NOTIFICATIONS, AUDIT LOGS, SETTINGS
-- =============================================================================

create table if not exists public.notifications (
  id               uuid primary key default gen_random_uuid(),
  recipient_id     uuid not null references public.profiles(id),
  type             notification_type not null,
  title            text not null,
  body             text,
  related_lead_id  uuid references public.leads(id) on delete cascade,
  is_read          boolean not null default false,
  created_at       timestamptz not null default now()
);

-- Enquiry assignment notifications link here instead of related_lead_id —
-- an enquiry isn't a lead yet, so it needs its own FK column.
alter table public.notifications add column if not exists related_enquiry_id uuid references public.enquiries(id) on delete cascade;

create index if not exists idx_notifications_recipient on public.notifications(recipient_id, is_read);

-- Kept per FRD business rule 6 ("all critical actions must be recorded")
-- even though the dedicated Audit Log page is out of scope for this pass —
-- a Boss/Super-Admin-only viewer can be added later without schema changes.
create table if not exists public.audit_logs (
  id            uuid primary key default gen_random_uuid(),
  action        text not null,
  target_table  text,
  target_id     uuid,
  performed_by  uuid references public.profiles(id),
  old_value     jsonb,
  new_value     jsonb,
  notes         text,
  created_at    timestamptz not null default now()
);

create index if not exists idx_audit_logs_created on public.audit_logs(created_at desc);

create table if not exists public.settings (
  key         text primary key,
  value       jsonb not null,
  updated_by  uuid references public.profiles(id),
  updated_at  timestamptz not null default now()
);

-- =============================================================================
-- 7. HELPER FUNCTIONS (used by RLS policies)
-- =============================================================================

create or replace function public.current_department() returns text
language sql stable security definer set search_path = public as $$
  select department_code from public.profiles where id = auth.uid();
$$;

-- Resolver -----------------------------------------------------------------

create or replace function public.scope_rank(p_scope text) returns integer
language sql immutable as $$
  select case p_scope
    when 'own' then 1 when 'team' then 2 when 'department' then 3 when 'branch' then 4 when 'all' then 5
    else 0 end;
$$;

-- A role's scope for a permission, 0-4. Unknown permission keys resolve to 0
-- (fail closed), and the owner role always gets the widest scope offered.
create or replace function public.role_scope(p_role text, p_permission text) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when r.is_owner then (select max(public.scope_rank(s)) from unnest(pm.scopes) s)
      else coalesce(public.scope_rank(rp.scope), 0)
    end
    from public.roles r
    join public.permissions pm on pm.key = p_permission
    left join public.role_permissions rp on rp.role_key = r.key and rp.permission_key = pm.key
    where r.key = p_role
  ), 0);
$$;

create or replace function public.user_scope(p_user uuid, p_permission text) returns integer
language sql stable security definer set search_path = public as $$
  select public.role_scope((select role from public.profiles where id = p_user), p_permission);
$$;

-- What RLS policies call. Wrap in `(select ...)` inside a policy so Postgres
-- evaluates it once per statement rather than once per row.
create or replace function public.my_scope(p_permission text) returns integer
language sql stable security definer set search_path = public as $$
  select public.user_scope(auth.uid(), p_permission);
$$;

create or replace function public.has_permission(p_permission text, p_min_scope text default 'own') returns boolean
language sql stable as $$
  select public.my_scope(p_permission) >= greatest(public.scope_rank(p_min_scope), 1);
$$;

-- Is every permission in p_role within what p_user holds? The owner role is
-- only "within" another owner. This is the anti-escalation check.
create or replace function public.role_within_user(p_role text, p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select
    case when (select is_owner from public.roles where key = p_role)
      then coalesce((select r.is_owner from public.profiles p join public.roles r on r.key = p.role where p.id = p_user), false)
      else not exists (
        select 1 from public.permissions pm
        where pm.kind = 'access'
          and public.role_scope(p_role, pm.key) > public.user_scope(p_user, pm.key)
      )
    end;
$$;

-- Edge Functions (service role) ask on behalf of the caller.
create or replace function public.user_can_assign_role(p_user uuid, p_role text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.roles where key = p_role)
     and public.user_scope(p_user, 'staff.manage') >= public.scope_rank('all')
     and public.role_within_user(p_role, p_user);
$$;

-- Edge Functions (service role) ask "does this user hold X at scope Y?"
-- instead of comparing numbers themselves.
create or replace function public.user_has_permission(p_user uuid, p_permission text, p_min_scope text default 'own')
returns boolean
language sql stable security definer set search_path = public as $$
  select public.user_scope(p_user, p_permission) >= greatest(public.scope_rank(p_min_scope), 1);
$$;

revoke execute on function public.user_has_permission(uuid, text, text) from public, anon, authenticated;
grant execute on function public.user_has_permission(uuid, text, text) to service_role;

revoke execute on function public.role_scope(text, text) from public, anon, authenticated;
revoke execute on function public.user_scope(uuid, text) from public, anon, authenticated;
revoke execute on function public.role_within_user(text, uuid) from public, anon, authenticated;
revoke execute on function public.user_can_assign_role(uuid, text) from public, anon, authenticated;
grant execute on function public.role_scope(text, text) to service_role;
grant execute on function public.user_scope(uuid, text) to service_role;
grant execute on function public.role_within_user(text, uuid) to service_role;
grant execute on function public.user_can_assign_role(uuid, text) to service_role;

-- Team-scoped equivalents of the helpers above — Manager's RLS uses these
-- instead of department-wide checks; Admin/exec are unaffected by teams.
create or replace function public.manages_team(p_team_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.teams where id = p_team_id and manager_id = auth.uid());
$$;

create or replace function public.manages_person(p_person_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.team_members tm
    join public.teams t on t.id = tm.team_id
    where tm.sale_person_id = p_person_id and t.manager_id = auth.uid()
  );
$$;

-- Inverse of manages_person() — lets a Sales Person read the profile of a
-- manager who runs one of their teams, so their own Profile page can show
-- "Manager: <name>". Narrow and one-directional: does not grant Sale
-- visibility into any other profile.
create or replace function public.is_my_team_manager(p_manager_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.team_members tm
    join public.teams t on t.id = tm.team_id
    where tm.sale_person_id = auth.uid() and t.manager_id = p_manager_id
  );
$$;

-- Strictly team-scoped: a manager only sees a lead filed under a team they
-- run. A lead with no team_id is invisible to every manager (only Admin/exec
-- and the lead's own owner can still see it) — there is no whole-department
-- fallback.
create or replace function public.manager_scoped_lead(p_lead_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.leads l
    where l.id = p_lead_id
      and l.team_id is not null
      and public.manages_team(l.team_id)
  );
$$;

-- Scope predicates ---------------------------------------------------------
-- One definition of "is this row inside my scope" per data shape, so every
-- policy agrees. All return false, never null: plpgsql treats `if not null`
-- as "don't raise", which would silently authorize.
--
-- Leads: `own` means leads you own. Pass p_owner = null to ignore ownership
-- (reassigning was never granted just for owning the lead).
-- People: scope covers the people you oversee — never yourself. Policies
-- that should include "your own row" say so explicitly.

create or replace function public.department_branch(p_dept text) returns text
language sql stable security definer set search_path = public as $$
  select branch_code from public.departments where code = p_dept;
$$;

create or replace function public.current_branch() returns text
language sql stable security definer set search_path = public as $$
  select d.branch_code from public.profiles p
  join public.departments d on d.code = p.department_code
  where p.id = auth.uid();
$$;

create or replace function public.lead_in_scope(p_scope integer, p_owner uuid, p_dept text, p_team uuid) returns boolean
language sql stable as $$
  select coalesce(
    p_scope >= public.scope_rank('all')
    or (p_scope >= public.scope_rank('branch') and public.department_branch(p_dept) = public.current_branch())
    or (p_scope >= public.scope_rank('department') and p_dept = public.current_department())
    or (p_scope >= public.scope_rank('team') and p_team is not null and public.manages_team(p_team))
    or (p_scope >= public.scope_rank('own') and p_owner = auth.uid()),
    false);
$$;

create or replace function public.person_in_scope(p_scope integer, p_person uuid, p_dept text) returns boolean
language sql stable as $$
  select coalesce(
    p_scope >= public.scope_rank('all')
    or (p_scope >= public.scope_rank('branch') and public.department_branch(p_dept) = public.current_branch())
    or (p_scope >= public.scope_rank('department') and p_dept = public.current_department())
    or (p_scope >= public.scope_rank('team') and public.manages_person(p_person)),
    false);
$$;

create or replace function public.dept_in_scope(p_scope integer, p_dept text) returns boolean
language sql stable as $$
  select coalesce(
    p_scope >= public.scope_rank('all')
    or (p_scope >= public.scope_rank('branch') and public.department_branch(p_dept) = public.current_branch())
    or (p_scope >= public.scope_rank('department') and p_dept = public.current_department()),
    false);
$$;

-- For rows that belong to a branch directly (projects, lead sources).
create or replace function public.branch_in_scope(p_scope integer, p_branch text) returns boolean
language sql stable as $$
  select coalesce(
    p_scope >= public.scope_rank('all')
    or (p_scope >= public.scope_rank('branch') and p_branch = public.current_branch()),
    false);
$$;

-- For child tables (follow-ups, appointments, …): looks the lead up without
-- going through leads RLS, then applies the caller's scope for p_permission.
create or replace function public.lead_permitted(p_lead_id uuid, p_permission text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.leads l
    where l.id = p_lead_id
      and public.lead_in_scope(public.my_scope(p_permission), l.owner_id, l.department_code, l.team_id)
  );
$$;

create or replace function public.profile_department(p_person uuid) returns text
language sql stable security definer set search_path = public as $$
  select department_code from public.profiles where id = p_person;
$$;

create or replace function public.team_department(p_team uuid) returns text
language sql stable security definer set search_path = public as $$
  select department_code from public.teams where id = p_team;
$$;

create or replace function public.can_manage_lead_photos(p_lead_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.leads l
    where l.id = p_lead_id
      and (public.lead_in_scope(public.my_scope('leads.view'), l.owner_id, l.department_code, l.team_id)
           or l.created_by = auth.uid())
  );
$$;

-- =============================================================================
-- 8. TRIGGERS — updated_at bookkeeping
-- =============================================================================

create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_leads_updated_at on public.leads;
create trigger trg_leads_updated_at before update on public.leads
  for each row execute function public.set_updated_at();

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists trg_enquiries_updated_at on public.enquiries;
create trigger trg_enquiries_updated_at before update on public.enquiries
  for each row execute function public.set_updated_at();

-- When a manager or salesperson's own department changes, every lead they
-- currently own follows them to the new department — otherwise those leads
-- are stranded under a department their owner has left, which both hides
-- them from the new department's admin and blocks the old department from
-- ever being deleted (its leads FK still references it). team_id is cleared
-- rather than guessed, since a team belongs to exactly one department
-- (enforce_lead_team_department) and there's no way to know which of the
-- new department's teams, if any, the lead should be re-filed under — it's
-- left for the owner/admin to re-assign from the lead's own page. Skipped
-- entirely when the new department is null (e.g. promoting someone to an
-- exec role) — their existing leads have no reason to move in that case.
create or replace function public.cascade_profile_department_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.department_code is distinct from old.department_code and new.department_code is not null then
    update public.leads
      set department_code = new.department_code, team_id = null
      where owner_id = new.id
        and department_code is distinct from new.department_code;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_cascade_department on public.profiles;
create trigger trg_profiles_cascade_department after update of department_code on public.profiles
  for each row execute function public.cascade_profile_department_change();

-- =============================================================================
-- 9. TRIGGERS — lead assignment history + pipeline history (auto-logged,
--    so the history is correct regardless of which UI path changed the row)
-- =============================================================================

create or replace function public.log_lead_assignment() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (tg_op = 'INSERT' and new.owner_id is not null)
     or (tg_op = 'UPDATE' and new.owner_id is distinct from old.owner_id and new.owner_id is not null) then
    insert into public.lead_assignments (lead_id, assigned_to, assigned_by, note)
    values (new.id, new.owner_id, auth.uid(), case when tg_op = 'INSERT' then 'Initial assignment' else 'Reassigned' end);

    -- No longer creates a 'new_lead_assigned' notification here — turned
    -- off by request. Historical rows of that type are left alone; this
    -- just stops new ones from being created. lead_assignments/audit_logs
    -- above are untouched, unrelated to the notification.
    insert into public.audit_logs (action, target_table, target_id, performed_by, new_value)
    values (case when tg_op = 'INSERT' then 'lead_created' else 'lead_reassigned' end,
            'leads', new.id, auth.uid(), jsonb_build_object('owner_id', new.owner_id));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_leads_assignment on public.leads;
create trigger trg_leads_assignment after insert or update of owner_id on public.leads
  for each row execute function public.log_lead_assignment();

-- Sold used to be a terminal pipeline stage enforced by a hard DB-level
-- lock (trg_leads_lock_sold / prevent_sold_status_change) — removed per
-- updated business rule: any user with edit rights on a lead (see
-- leads_update above / canEditLead in src/lib/permissions.ts) can move it
-- out of Sold into any other stage, same as any other stage transition.
drop trigger if exists trg_leads_lock_sold on public.leads;
drop function if exists public.prevent_sold_status_change();

create or replace function public.log_pipeline_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    insert into public.pipeline_history (lead_id, from_stage, to_stage, changed_by)
    values (new.id, old.status, new.status, auth.uid());

    insert into public.audit_logs (action, target_table, target_id, performed_by, old_value, new_value)
    values ('pipeline_stage_changed', 'leads', new.id, auth.uid(),
            jsonb_build_object('status', old.status),
            jsonb_build_object('status', new.status) || case when new.status = 'sold' then jsonb_build_object(
              'sale_amount', new.sale_amount,
              'commission_rate', new.commission_rate,
              'commission_amount', new.commission_amount
            ) else '{}'::jsonb end);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_leads_pipeline on public.leads;
create trigger trg_leads_pipeline after update of status on public.leads
  for each row execute function public.log_pipeline_change();

-- A lead cannot enter Sold without a positive sale amount and a 0–100
-- commission rate — enforced here so every write path (Lead Detail,
-- Pipeline Board, imports) is held to the same rule. Edits to an already
-- sold lead's sale details are re-validated; sold leads recorded before
-- this rule existed keep working until someone edits their sale details.
-- sold_at is server-owned: stamped on entering Sold, cleared on leaving it.
create or replace function public.enforce_sale_details() returns trigger
language plpgsql set search_path = public as $$
declare
  v_entering_sold boolean := false;
  v_editing_sale  boolean := false;
begin
  if tg_op = 'INSERT' then
    v_entering_sold := new.status = 'sold';
  else
    v_entering_sold := new.status = 'sold' and old.status is distinct from 'sold';
    v_editing_sale  := new.status = 'sold' and old.status = 'sold'
      and (new.sale_amount is distinct from old.sale_amount
           or new.commission_rate is distinct from old.commission_rate);
  end if;

  if v_entering_sold or v_editing_sale then
    if new.sale_amount is null or new.sale_amount <= 0 then
      raise exception 'A sold lead requires a sale amount greater than 0.'
        using errcode = 'check_violation', hint = 'sale_amount';
    end if;
    if new.commission_rate is null or new.commission_rate < 0 or new.commission_rate > 100 then
      raise exception 'A sold lead requires a commission rate between 0 and 100.'
        using errcode = 'check_violation', hint = 'commission_rate';
    end if;
  end if;

  if v_entering_sold then
    new.sold_at := now();
  elsif new.status is distinct from 'sold' then
    new.sold_at := null;
  elsif tg_op = 'UPDATE' then
    new.sold_at := old.sold_at;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_leads_sale_details on public.leads;
create trigger trg_leads_sale_details
  before insert or update of status, sale_amount, commission_rate, sold_at on public.leads
  for each row execute function public.enforce_sale_details();

create or replace function public.log_sale_details_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'sold' and old.status = 'sold'
     and (new.sale_amount is distinct from old.sale_amount
          or new.commission_rate is distinct from old.commission_rate) then
    insert into public.audit_logs (action, target_table, target_id, performed_by, old_value, new_value)
    values ('sale_details_updated', 'leads', new.id, auth.uid(),
            jsonb_build_object('sale_amount', old.sale_amount, 'commission_rate', old.commission_rate, 'commission_amount', old.commission_amount),
            jsonb_build_object('sale_amount', new.sale_amount, 'commission_rate', new.commission_rate, 'commission_amount', new.commission_amount));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_leads_sale_audit on public.leads;
create trigger trg_leads_sale_audit after update of sale_amount, commission_rate on public.leads
  for each row execute function public.log_sale_details_change();

-- Pipeline stage and lead grade are linked exactly like follow-up status and
-- lead grade (see 9b below) — moving a card on the Pipeline Board also
-- recomputes the grade. Mirrors PIPELINE_STAGE_TO_GRADE in src/types/index.ts.
create or replace function public.pipeline_stage_to_grade(p_stage lead_stage) returns lead_grade
language sql immutable as $$
  select case p_stage
    when 'new' then 'C'
    when 'contacted' then 'C'
    when 'qualified' then 'B'
    when 'appointment' then 'B'
    when 'site_visit' then 'A'
    when 'negotiation' then 'A'
    when 'booking' then 'A'
    when 'sold' then 'A'
    when 'lost' then 'C'
  end::lead_grade;
$$;

create or replace function public.sync_grade_from_pipeline() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_new_grade lead_grade;
begin
  v_new_grade := public.pipeline_stage_to_grade(new.status);
  if new.lead_grade is distinct from v_new_grade then
    update public.leads
      set lead_grade = v_new_grade,
          lead_grade_reason = 'Auto-set from pipeline stage: ' || replace(initcap(new.status::text), '_', ' ')
      where id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_leads_pipeline_grade on public.leads;
create trigger trg_leads_pipeline_grade after update of status on public.leads
  for each row execute function public.sync_grade_from_pipeline();

create or replace function public.log_followup_added() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_logs (action, target_table, target_id, performed_by, new_value)
  values ('followup_added', 'follow_ups', new.id, auth.uid(),
          jsonb_build_object('lead_id', new.lead_id, 'type', new.type, 'status', new.status));
  return new;
end;
$$;

drop trigger if exists trg_followups_audit on public.follow_ups;
create trigger trg_followups_audit after insert on public.follow_ups
  for each row execute function public.log_followup_added();

-- =============================================================================
-- 9b. FOLLOW-UP STATUS <-> LEAD GRADE — the two are one signal, not two.
-- Every time a follow-up is recorded (or an existing one's outcome is
-- corrected), the lead's grade is recomputed from that outcome — mirrors
-- FOLLOWUP_STATUS_TO_GRADE in src/types/index.ts. Any resulting grade change
-- is itself audit-logged by trg_leads_grade_audit below, so there is always
-- a record of what changed and when, regardless of which page triggered it.
-- =============================================================================

create or replace function public.followup_status_to_grade(p_status followup_status) returns lead_grade
language sql immutable as $$
  select case p_status
    when 'booking' then 'A'
    when 'site_visit' then 'A'
    when 'interested' then 'B'
    when 'call_later' then 'B'
    when 'busy' then 'C'
    when 'no_answer' then 'C'
    when 'not_interested' then 'C'
    when 'lost' then 'C'
  end::lead_grade;
$$;

create or replace function public.followup_status_label(p_status followup_status) returns text
language sql immutable as $$
  select case p_status
    when 'booking' then 'Booking'
    when 'site_visit' then 'Site Visit'
    when 'interested' then 'Interested'
    when 'call_later' then 'Call Later'
    when 'busy' then 'Busy'
    when 'no_answer' then 'No Answer'
    when 'not_interested' then 'Not Interested'
    when 'lost' then 'Lost'
  end;
$$;

create or replace function public.sync_grade_from_followup() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_new_grade lead_grade;
begin
  v_new_grade := public.followup_status_to_grade(new.status);
  update public.leads
    set lead_grade = v_new_grade,
        lead_grade_reason = 'Auto-set from follow-up outcome: ' || public.followup_status_label(new.status)
    where id = new.lead_id
      and lead_grade is distinct from v_new_grade;
  return new;
end;
$$;

drop trigger if exists trg_followups_sync_grade on public.follow_ups;
create trigger trg_followups_sync_grade after insert or update of status on public.follow_ups
  for each row execute function public.sync_grade_from_followup();

create or replace function public.log_grade_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.lead_grade is distinct from old.lead_grade then
    insert into public.audit_logs (action, target_table, target_id, performed_by, old_value, new_value)
    values ('lead_grade_changed', 'leads', new.id, auth.uid(),
            jsonb_build_object('lead_grade', old.lead_grade, 'reason', old.lead_grade_reason),
            jsonb_build_object('lead_grade', new.lead_grade, 'reason', new.lead_grade_reason));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_leads_grade_audit on public.leads;
create trigger trg_leads_grade_audit after update of lead_grade on public.leads
  for each row execute function public.log_grade_change();

create or replace function public.log_warning_issued() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.notifications (recipient_id, type, title, body, related_lead_id)
  values (new.issued_to, 'warning_notification', 'Warning issued', coalesce(new.message, new.reason::text), new.lead_id);

  insert into public.audit_logs (action, target_table, target_id, performed_by, new_value)
  values ('warning_issued', 'warnings', new.id, auth.uid(),
          jsonb_build_object('issued_to', new.issued_to, 'reason', new.reason));
  return new;
end;
$$;

drop trigger if exists trg_warnings_audit on public.warnings;
create trigger trg_warnings_audit after insert on public.warnings
  for each row execute function public.log_warning_issued();

-- =============================================================================
-- 10. TRIGGERS — check-in status computation (time window + late flag)
-- =============================================================================

create or replace function public.compute_checkin_status() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_window_end time;
  v_local_time time;
begin
  select window_end into v_window_end
  from public.attendance_settings where department_code = new.department_code;

  v_local_time := new.check_in_time::time;

  if new.status in ('absent', 'leave', 'field_work') then
    new.is_late := false;
  elsif v_window_end is not null and v_local_time > v_window_end then
    new.status := 'late';
    new.is_late := true;
  else
    new.status := coalesce(new.status, 'on_time');
    new.is_late := false;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_checkins_status on public.check_ins;
create trigger trg_checkins_status before insert on public.check_ins
  for each row execute function public.compute_checkin_status();

create or replace function public.log_checkin_audit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_logs (action, target_table, target_id, performed_by, new_value)
  values ('checkin_completed', 'check_ins', new.id, auth.uid(),
          jsonb_build_object('employee_id', new.employee_id, 'status', new.status));
  return new;
end;
$$;

drop trigger if exists trg_checkins_audit on public.check_ins;
create trigger trg_checkins_audit after insert on public.check_ins
  for each row execute function public.log_checkin_audit();

-- =============================================================================
-- 11. TRIGGER — prevent role/department/status escalation on profiles
-- =============================================================================

create or replace function public.enforce_profile_update_rules() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.role is distinct from old.role
      or new.department_code is distinct from old.department_code
      or new.status is distinct from old.status) then
    if public.my_scope('staff.manage') < public.scope_rank('all') then
      raise exception 'You don''t have permission to change role, department, or status';
    end if;
    -- You can't manage someone whose access exceeds yours…
    if not public.role_within_user(old.role, auth.uid()) then
      raise exception 'You can''t change an account whose role has more access than yours';
    end if;
    -- …or hand out more access than you have.
    if new.role is distinct from old.role and not public.role_within_user(new.role, auth.uid()) then
      raise exception 'You can''t assign a role with more access than your own';
    end if;
  end if;

  insert into public.audit_logs (action, target_table, target_id, performed_by, old_value, new_value)
  values ('user_updated', 'profiles', new.id, auth.uid(),
          jsonb_build_object('role', old.role, 'department_code', old.department_code, 'status', old.status),
          jsonb_build_object('role', new.role, 'department_code', new.department_code, 'status', new.status));

  return new;
end;
$$;

drop trigger if exists trg_profiles_guard on public.profiles;
create trigger trg_profiles_guard before update on public.profiles
  for each row execute function public.enforce_profile_update_rules();

-- Replaces the profiles_department_required_for_scoped_roles CHECK, which
-- can't read another table.
create or replace function public.enforce_profile_role_department() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.department_code is null
     and coalesce((select requires_department from public.roles where key = new.role), true) then
    raise exception 'The % role requires a department.', new.role;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_role_department on public.profiles;
create trigger trg_profiles_role_department before insert or update of role, department_code on public.profiles
  for each row execute function public.enforce_profile_role_department();

-- =============================================================================
-- 12. ROW LEVEL SECURITY
-- =============================================================================

alter table public.departments enable row level security;
alter table public.attendance_settings enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.profiles enable row level security;
alter table public.leads enable row level security;
alter table public.lead_assignments enable row level security;
alter table public.enquiries enable row level security;
alter table public.enquiry_counters enable row level security;
alter table public.follow_ups enable row level security;
alter table public.pipeline_history enable row level security;
alter table public.appointments enable row level security;
alter table public.site_visits enable row level security;
alter table public.warnings enable row level security;
alter table public.check_ins enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_logs enable row level security;
alter table public.settings enable row level security;

-- ---- departments ----
drop policy if exists departments_select on public.departments;
create policy departments_select on public.departments for select
  to authenticated using (true);

drop policy if exists departments_write on public.departments;
create policy departments_write on public.departments for all
  to authenticated using (public.has_permission('system.configure')) with check (public.has_permission('system.configure'));

-- ---- attendance_settings ----
drop policy if exists attendance_settings_select on public.attendance_settings;
create policy attendance_settings_select on public.attendance_settings for select
  to authenticated using (true);

drop policy if exists attendance_settings_write on public.attendance_settings;
create policy attendance_settings_write on public.attendance_settings for all
  to authenticated using (public.has_permission('system.configure')) with check (public.has_permission('system.configure'));

-- ---- teams ----
-- Readable by any authenticated user in the same department (mirrors how
-- departments_select is readable by everyone) — writable by that
-- department's Admin/exec, since managing team structure is literally
-- "admin role assigned to that department".
drop policy if exists teams_select on public.teams;
create policy teams_select on public.teams for select
  to authenticated using (public.dept_in_scope((select public.my_scope('teams.view')), department_code));

drop policy if exists teams_write on public.teams;
create policy teams_write on public.teams for all
  to authenticated
  using (public.dept_in_scope((select public.my_scope('teams.manage')), department_code))
  with check (public.dept_in_scope((select public.my_scope('teams.manage')), department_code));

-- ---- team_members ----
drop policy if exists team_members_select on public.team_members;
create policy team_members_select on public.team_members for select
  to authenticated using (
    sale_person_id = auth.uid()
    or public.manages_team(team_id)
    or public.dept_in_scope((select public.my_scope('teams.manage')), public.team_department(team_id))
  );

drop policy if exists team_members_write on public.team_members;
create policy team_members_write on public.team_members for all
  to authenticated
  using (public.dept_in_scope((select public.my_scope('teams.manage')), public.team_department(team_id)))
  with check (public.dept_in_scope((select public.my_scope('teams.manage')), public.team_department(team_id)));

-- ---- profiles ----
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select
  to authenticated using (
    id = auth.uid()
    or public.person_in_scope((select public.my_scope('staff.view')), id, department_code)
    or (public.is_my_team_manager(id) and public.has_permission('teams.join'))
  );

-- Inserts happen only via the staff-provisioning Edge Function using the
-- service-role key (which bypasses RLS entirely) — no authenticated-role
-- insert policy is defined, so client-side self-serve profile creation is
-- impossible by default.

drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update
  to authenticated using (id = auth.uid() or public.has_permission('staff.manage'))
  with check (id = auth.uid() or public.has_permission('staff.manage'));

drop policy if exists profiles_delete on public.profiles;
create policy profiles_delete on public.profiles for delete
  to authenticated using (public.has_permission('staff.manage'));

-- ---- leads ----
drop policy if exists leads_select on public.leads;
create policy leads_select on public.leads for select
  to authenticated using (public.lead_in_scope((select public.my_scope('leads.view')), owner_id, department_code, team_id));

drop policy if exists leads_insert on public.leads;
create policy leads_insert on public.leads for insert
  to authenticated with check (created_by = auth.uid());

drop policy if exists leads_update on public.leads;
create policy leads_update on public.leads for update
  to authenticated
  using (public.lead_in_scope((select public.my_scope('leads.edit')), owner_id, department_code, team_id))
  with check (public.lead_in_scope((select public.my_scope('leads.edit')), owner_id, department_code, team_id));

-- Boss/Super Admin can delete any lead; a Manager or Sales Person may only
-- delete a lead they currently own (not the rest of their department/team).
-- Admin has no delete rights, per the original FRD rule.
drop policy if exists leads_delete on public.leads;
create policy leads_delete on public.leads for delete
  to authenticated using (public.lead_in_scope((select public.my_scope('leads.delete')), owner_id, department_code, team_id));

-- ---- lead_assignments (read-only history; writes happen via trigger only) ----
drop policy if exists lead_assignments_select on public.lead_assignments;
create policy lead_assignments_select on public.lead_assignments for select
  to authenticated using (public.lead_permitted(lead_id, 'leads.view'));

-- Reassignment is performed by updating leads.owner_id (see leads_update
-- policy above + the trg_leads_assignment trigger), plus a dedicated
-- "reassign" action in the app for managers, so managers additionally need
-- update rights on leads.owner_id specifically even when they no longer own
-- the lead. That is handled in the app via an Edge Function / RPC
-- (public.reassign_lead) rather than a broader RLS hole — see function below.

create or replace function public.reassign_lead(p_lead_id uuid, p_new_owner uuid, p_note text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_dept text;
  v_team uuid;
begin
  select department_code, team_id into v_dept, v_team from public.leads where id = p_lead_id;

  -- Ownership alone never grants reassignment, hence p_owner = null.
  if not public.lead_in_scope(public.my_scope('leads.reassign'), null, v_dept, v_team) then
    raise exception 'Not authorized to reassign this lead';
  end if;

  update public.leads set owner_id = p_new_owner where id = p_lead_id;

  if p_note is not null then
    update public.lead_assignments
      set note = p_note
      where id = (
        select id from public.lead_assignments
        where lead_id = p_lead_id
        order by assigned_at desc
        limit 1
      );
  end if;
end;
$$;

-- ---- enquiries ----
-- No department_code column on this table — department scope is derived by
-- joining the assignee back to profiles, same pattern as warnings_select /
-- warnings_insert below use for issued_to.
drop policy if exists enquiries_select on public.enquiries;
create policy enquiries_select on public.enquiries for select
  to authenticated using (
    (assigned_to = auth.uid() and public.has_permission('enquiries.view'))
    or public.person_in_scope((select public.my_scope('enquiries.view')), assigned_to, public.profile_department(assigned_to))
  );

drop policy if exists enquiries_insert on public.enquiries;
create policy enquiries_insert on public.enquiries for insert
  to authenticated with check (
    assigned_by = auth.uid()
    and public.person_in_scope((select public.my_scope('enquiries.create')), assigned_to, public.profile_department(assigned_to))
  );

-- Update covers both directions: the assignee moving their own row through
-- pending -> accepted -> completed, and Admin/exec correcting a still-
-- pending row (wrong assignee, typo). Once accepted it's part of the
-- assignee's own workflow, so a plain admin loses write access to it (exec
-- stays unrestricted, matching every other table's admin/exec split here).
drop policy if exists enquiries_update on public.enquiries;
create policy enquiries_update on public.enquiries for update
  to authenticated using (
    (assigned_to = auth.uid() and public.has_permission('enquiries.view'))
    or (public.person_in_scope((select public.my_scope('enquiries.manage')), assigned_to, public.profile_department(assigned_to))
        and (status = 'pending' or public.has_permission('enquiries.manage_accepted')))
  )
  with check (
    (assigned_to = auth.uid() and public.has_permission('enquiries.view'))
    or public.person_in_scope((select public.my_scope('enquiries.manage')), assigned_to, public.profile_department(assigned_to))
  );

drop policy if exists enquiries_delete on public.enquiries;
create policy enquiries_delete on public.enquiries for delete
  to authenticated using (
    public.person_in_scope((select public.my_scope('enquiries.manage')), assigned_to, public.profile_department(assigned_to))
    and (status = 'pending' or public.has_permission('enquiries.manage_accepted'))
  );

-- enquiry_counters is internal bookkeeping for generate_enquiry_no()
-- (security definer, so it bypasses RLS here) — no client, at any role,
-- ever needs direct access to it. No policies means default-deny.

-- ---- follow_ups ----
drop policy if exists followups_select on public.follow_ups;
create policy followups_select on public.follow_ups for select
  to authenticated using (public.lead_permitted(lead_id, 'leads.view'));

-- Writing follow-ups is its own permission (leads.followup), separate from
-- seeing them (leads.view): the built-in Manager sees their teams' follow-ups
-- but can only add them on leads they personally own.
-- Otherwise view only (FRD: Follow-up = "View Only" for Manager), same as
-- exec/admin/the owning salesperson.
drop policy if exists followups_insert on public.follow_ups;
create policy followups_insert on public.follow_ups for insert
  to authenticated with check (public.lead_permitted(lead_id, 'leads.followup'));

drop policy if exists followups_update on public.follow_ups;
create policy followups_update on public.follow_ups for update
  to authenticated using (public.lead_permitted(lead_id, 'leads.followup'));

-- ---- pipeline_history (read-only; writes happen via trigger only) ----
drop policy if exists pipeline_history_select on public.pipeline_history;
create policy pipeline_history_select on public.pipeline_history for select
  to authenticated using (public.lead_permitted(lead_id, 'leads.view'));

-- ---- appointments / site_visits ----
drop policy if exists appointments_select on public.appointments;
create policy appointments_select on public.appointments for select
  to authenticated using (public.lead_permitted(lead_id, 'leads.view'));

drop policy if exists appointments_write on public.appointments;
create policy appointments_write on public.appointments for all
  to authenticated
  using (public.lead_permitted(lead_id, 'leads.followup'))
  with check (public.lead_permitted(lead_id, 'leads.followup'));

drop policy if exists site_visits_select on public.site_visits;
create policy site_visits_select on public.site_visits for select
  to authenticated using (public.lead_permitted(lead_id, 'leads.view'));

drop policy if exists site_visits_write on public.site_visits;
create policy site_visits_write on public.site_visits for all
  to authenticated
  using (public.lead_permitted(lead_id, 'leads.followup'))
  with check (public.lead_permitted(lead_id, 'leads.followup'));

-- ---- warnings ----
drop policy if exists warnings_select on public.warnings;
create policy warnings_select on public.warnings for select
  to authenticated using (
    issued_to = auth.uid()
    or public.person_in_scope((select public.my_scope('staff.view')), issued_to, public.profile_department(issued_to))
  );

drop policy if exists warnings_insert on public.warnings;
create policy warnings_insert on public.warnings for insert
  to authenticated with check (
    public.person_in_scope((select public.my_scope('staff.warn')), issued_to, public.profile_department(issued_to))
  );

-- ---- check_ins ----
drop policy if exists checkins_select on public.check_ins;
create policy checkins_select on public.check_ins for select
  to authenticated using (
    employee_id = auth.uid()
    or public.person_in_scope((select public.my_scope('attendance.manage')), employee_id, department_code)
  );

drop policy if exists checkins_insert on public.check_ins;
create policy checkins_insert on public.check_ins for insert
  to authenticated with check (employee_id = auth.uid());

drop policy if exists checkins_update on public.check_ins;
create policy checkins_update on public.check_ins for update
  to authenticated using (
    (employee_id = auth.uid() and check_in_date = current_date)
    or public.person_in_scope((select public.my_scope('attendance.manage')), employee_id, department_code)
  );

drop policy if exists checkins_delete on public.check_ins;
create policy checkins_delete on public.check_ins for delete
  to authenticated using (public.has_permission('attendance.delete'));

-- ---- notifications ----
drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications for select
  to authenticated using (recipient_id = auth.uid());

drop policy if exists notifications_insert on public.notifications;
create policy notifications_insert on public.notifications for insert
  to authenticated with check (true);

drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications for update
  to authenticated using (recipient_id = auth.uid());

-- ---- audit_logs ----
drop policy if exists audit_logs_select on public.audit_logs;
create policy audit_logs_select on public.audit_logs for select
  to authenticated using (public.has_permission('audit.view'));

drop policy if exists audit_logs_insert on public.audit_logs;
create policy audit_logs_insert on public.audit_logs for insert
  to authenticated with check (true);

-- ---- settings ----
drop policy if exists settings_select on public.settings;
create policy settings_select on public.settings for select
  to authenticated using (public.has_permission('system.configure'));

drop policy if exists settings_write on public.settings;
create policy settings_write on public.settings for all
  to authenticated using (public.has_permission('system.configure')) with check (public.has_permission('system.configure'));

-- =============================================================================
-- 13. STORAGE (check-in selfies)
-- =============================================================================

-- Public bucket: check-in selfies are only viewable via their (unguessable,
-- UUID-keyed) URL, matching the previous Firebase Storage behavior. Anyone
-- with the URL can view the image, but only the owning employee can upload
-- into their own folder.
insert into storage.buckets (id, name, public)
values ('checkin-photos', 'checkin-photos', true)
on conflict (id) do update set public = true;

drop policy if exists checkin_photos_insert on storage.objects;
create policy checkin_photos_insert on storage.objects for insert
  to authenticated with check (
    bucket_id = 'checkin-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Profile photos — same shape as checkin-photos above: public bucket
-- (viewable via its unguessable URL). The owning user can upload into
-- their own folder, and exec roles (boss/super_admin) can additionally
-- upload into anyone's folder, mirroring the profiles_update RLS policy
-- so a superadmin can set a sales person's profile picture for them.
-- profiles.avatar_url points at whatever the latest upload's public URL is.
insert into storage.buckets (id, name, public)
values ('avatars', 'avatars', true)
on conflict (id) do update set public = true;

drop policy if exists avatar_photos_insert on storage.objects;
create policy avatar_photos_insert on storage.objects for insert
  to authenticated with check (
    bucket_id = 'avatars'
    and ((storage.foldername(name))[1] = auth.uid()::text or public.has_permission('staff.manage'))
  );

-- Lead evidence photos (site visit / appointment) — public bucket, viewable
-- via its unguessable URL. Uploads are keyed by folder = lead id (not
-- uploader id, unlike avatars/check-ins above) since more than one person
-- can legitimately attach or replace a given lead's photo over its
-- lifetime; can_manage_lead_photos() gates who that is, mirroring the same
-- visibility rule used to monitor/edit the lead itself.
insert into storage.buckets (id, name, public)
values ('lead-photos', 'lead-photos', true)
on conflict (id) do update set public = true;

drop policy if exists lead_photos_insert on storage.objects;
create policy lead_photos_insert on storage.objects for insert
  to authenticated with check (
    bucket_id = 'lead-photos'
    and public.can_manage_lead_photos(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists lead_photos_update on storage.objects;
create policy lead_photos_update on storage.objects for update
  to authenticated using (
    bucket_id = 'lead-photos'
    and public.can_manage_lead_photos(((storage.foldername(name))[1])::uuid)
  );

-- =============================================================================
-- 13b. REALTIME — without this, every supabase.channel(...).on('postgres_changes', ...)
-- subscription in the frontend (Leads, Pipeline Board, Dashboard, Follow-ups,
-- Check-in Gallery/Feed, Notifications, User Management, Departments) silently
-- receives nothing: Supabase only broadcasts changes for tables explicitly
-- added to the `supabase_realtime` publication. RLS still applies per
-- subscriber — this only controls which tables can be watched at all.
-- =============================================================================

do $$
declare
  t text;
begin
  foreach t in array array['departments', 'teams', 'team_members', 'profiles', 'leads', 'enquiries', 'follow_ups', 'check_ins', 'notifications', 'roles', 'role_permissions', 'branches']
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- =============================================================================
-- 14. VIEWS (analytics/KPI convenience — security_invoker so caller RLS applies)
-- =============================================================================

create or replace view public.v_pipeline_counts
  with (security_invoker = true) as
  select department_code, status, count(*) as lead_count
  from public.leads
  group by department_code, status;

create or replace view public.v_agent_performance
  with (security_invoker = true) as
  select
    owner_id as agent_id,
    department_code,
    count(*) as total_leads,
    count(*) filter (where status = 'sold') as sold_count,
    coalesce(sum(sale_amount) filter (where status = 'sold'), 0) as total_revenue,
    coalesce(sum(commission_amount) filter (where status = 'sold'), 0) as company_income
  from public.leads
  where owner_id is not null
  group by owner_id, department_code;

-- =============================================================================
-- 15. SEED DATA — departments, attendance windows, demo accounts, sample leads
-- =============================================================================
-- NOTE: the auth.users insert below uses the well-known local/dev seeding
-- trick of writing directly into Supabase's auth schema with pgcrypto's
-- crypt() to produce a compatible password hash. It is convenient for
-- spinning up a fresh project with working logins, but double-check it
-- against your Supabase project's Postgres/GoTrue version before running
-- in a shared environment — if the direct auth.users insert errors out,
-- create the same accounts via Supabase Studio → Authentication → Add User
-- (or the admin.createUser API) instead, then just run the profiles insert.

insert into public.departments (code, name, branch_code, category) values
  ('house', 'House', 'yangon', 'house_land'),
  ('condo', 'Condo', 'yangon', 'condo'),
  ('project', 'Project', 'yangon', null),
  ('mdy_condo', 'Condo', 'mandalay', 'condo'),
  ('mdy_house', 'House', 'mandalay', 'house_land')
on conflict (code) do nothing;

insert into public.attendance_settings (department_code) values
  ('house'), ('condo'), ('project')
on conflict (department_code) do nothing;

do $$
declare
  v_pass text := 'Passw0rd!';
  v_ids uuid[] := array[
    gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
    gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
    gen_random_uuid(), gen_random_uuid(), gen_random_uuid()
  ];
  v_emails text[] := array[
    'boss@psmcrm.test', 'superadmin@psmcrm.test', 'admin@psmcrm.test',
    'house.manager@psmcrm.test', 'condo.manager@psmcrm.test', 'project.manager@psmcrm.test',
    'house.sale@psmcrm.test', 'condo.sale@psmcrm.test', 'project.sale@psmcrm.test'
  ];
  v_names text[] := array[
    'Boss', 'Super Admin', 'Admin',
    'House Manager', 'Condo Manager', 'Project Manager',
    'House Sales', 'Condo Sales', 'Project Sales'
  ];
  v_roles text[] := array[
    'boss', 'super_admin', 'admin',
    'manager', 'manager', 'manager',
    'sale', 'sale', 'sale'
  ];
  v_depts text[] := array[
    null, null, 'house',
    'house', 'condo', 'project',
    'house', 'condo', 'project'
  ];
  i int;
begin
  for i in 1 .. array_length(v_ids, 1) loop
    if not exists (select 1 from auth.users where email = v_emails[i]) then
      -- GoTrue (Supabase's auth server) expects these token/change columns to
      -- be empty strings, not NULL — a NULL here causes signInWithPassword to
      -- fail with a 500 Internal Server Error even though the row looks fine.
      insert into auth.users (
        instance_id, id, aud, role, email, encrypted_password,
        email_confirmed_at, created_at, updated_at,
        raw_app_meta_data, raw_user_meta_data,
        confirmation_token, recovery_token,
        email_change, email_change_token_new, email_change_token_current,
        phone_change, phone_change_token, reauthentication_token
      ) values (
        '00000000-0000-0000-0000-000000000000', v_ids[i], 'authenticated', 'authenticated',
        v_emails[i], crypt(v_pass, gen_salt('bf')),
        now(), now(), now(),
        '{"provider":"email","providers":["email"]}', jsonb_build_object('name', v_names[i]),
        '', '', '', '', '', '', '', ''
      );
    end if;

    insert into public.profiles (id, email, name, role, department_code, status)
    select u.id, v_emails[i], v_names[i], v_roles[i], v_depts[i], 'active'
    from auth.users u where u.email = v_emails[i]
    on conflict (id) do nothing;
  end loop;

  -- Repair any seed accounts inserted by an earlier run of this script
  -- before this NULL-vs-empty-string fix existed.
  update auth.users set
    confirmation_token = coalesce(confirmation_token, ''),
    recovery_token = coalesce(recovery_token, ''),
    email_change = coalesce(email_change, ''),
    email_change_token_new = coalesce(email_change_token_new, ''),
    email_change_token_current = coalesce(email_change_token_current, ''),
    phone_change = coalesce(phone_change, ''),
    phone_change_token = coalesce(phone_change_token, ''),
    reauthentication_token = coalesce(reauthentication_token, '')
  where email = any(v_emails);
end $$;

-- A few sample leads so Dashboard/Pipeline/KPI screens aren't empty on first run.
do $$
declare
  v_house_sale uuid;
  v_condo_sale uuid;
begin
  select id into v_house_sale from public.profiles where email = 'house.sale@psmcrm.test';
  select id into v_condo_sale from public.profiles where email = 'condo.sale@psmcrm.test';

  if v_house_sale is not null and not exists (select 1 from public.leads where phone = '09-111-0001') then
    insert into public.leads (name, phone, department_code, status, owner_id, created_by, lead_source, sale_amount, commission_rate)
    values
      ('Aye Aye Win', '09-111-0001', 'house', 'contacted', v_house_sale, v_house_sale, 'Facebook', null, null),
      ('Zaw Zaw', '09-111-0002', 'house', 'site_visit', v_house_sale, v_house_sale, 'TikTok', null, null),
      ('Su Su Hlaing', '09-111-0003', 'condo', 'new', v_condo_sale, v_condo_sale, 'Instagram', null, null),
      ('Kyaw Kyaw', '09-111-0004', 'condo', 'sold', v_condo_sale, v_condo_sale, 'Boss Content', 1500000000, 2);
  end if;
end $$;

-- Backfill: one default team per existing manager, so a fresh install (or
-- an existing project applying this schema for the first time) never
-- leaves a manager or their salespeople without a team on day one. Every
-- salesperson in a department is added to EVERY default team in that
-- department, which — using the multi-team-membership feature itself —
-- exactly reproduces "manager sees the whole department" until an
-- Admin/exec deliberately reorganizes teams via the Team Management page.
-- Safe to re-run: skips managers who already have a team.
do $$
declare
  r_manager record;
  v_team_id uuid;
begin
  for r_manager in
    select id, name, department_code from public.profiles
    where role = 'manager' and department_code is not null
      and not exists (select 1 from public.teams t where t.manager_id = profiles.id)
  loop
    insert into public.teams (name, department_code, manager_id)
    values (r_manager.name || '''s Team', r_manager.department_code, r_manager.id)
    returning id into v_team_id;

    insert into public.team_members (team_id, sale_person_id)
    select v_team_id, p.id from public.profiles p
    where p.role = 'sale' and p.department_code = r_manager.department_code
    on conflict do nothing;
  end loop;
end $$;

-- One-time backfill for existing data drift: before
-- trg_profiles_cascade_department existed, moving a manager or salesperson
-- to a different department never moved their leads with them, stranding
-- those leads under the department they'd left — which both hides them
-- from the new department's admin and blocks the old department from ever
-- being deleted (its leads still reference it). This fixes every lead
-- already out of sync with its current owner's department, same rule the
-- trigger now enforces going forward. Safe to re-run: only touches rows
-- that are actually mismatched.
update public.leads l
set department_code = p.department_code, team_id = null
from public.profiles p
where l.owner_id = p.id
  and p.department_code is not null
  and l.department_code is distinct from p.department_code;

-- One-time backfill, same idea, for team membership: files every still-
-- unfiled (team_id null) lead under its owner's team, for owners who were
-- already on a team before trg_team_members_cascade_join/
-- trg_teams_cascade_manager existed. If an owner is on more than one team
-- in their department, their most-recently-joined one wins — a person can
-- only ever be on teams inside their own single department (enforced by
-- enforce_team_member_rules), so this is never actually ambiguous across
-- departments, only which of several same-department teams to prefer.
-- Safe to re-run: only touches rows that are actually unfiled.
with latest_membership as (
  select distinct on (tm.sale_person_id) tm.sale_person_id, tm.team_id, t.department_code
  from public.team_members tm
  join public.teams t on t.id = tm.team_id
  order by tm.sale_person_id, tm.added_at desc
)
update public.leads l
set team_id = m.team_id
from latest_membership m
where l.owner_id = m.sale_person_id
  and l.team_id is null
  and l.department_code = m.department_code;

with latest_managed_team as (
  select distinct on (manager_id) manager_id, id as team_id, department_code
  from public.teams
  where manager_id is not null
  order by manager_id, created_at desc
)
update public.leads l
set team_id = m.team_id
from latest_managed_team m
where l.owner_id = m.manager_id
  and l.team_id is null
  and l.department_code = m.department_code;

-- =============================================================================
-- 16. SYSTEM BANNER — standalone maintenance/announcement board
-- =============================================================================
-- Deliberately NOT tied to auth.users/profiles — a separate, narrow-purpose
-- login (see supabase/functions/banner-login, supabase/functions/banner-
-- messages) used only to publish a banner message shown to every visitor
-- (including on the login screen, before any CRM account is involved).
-- Every read/write of banner_admins/banner_sessions and every WRITE of
-- system_messages goes through those two service-role edge functions —
-- there is no RLS policy granting the client direct access to them at all.

do $$ begin
  create type system_message_type as enum ('info', 'warning', 'maintenance', 'critical');
exception when duplicate_object then null; end $$;

create table if not exists public.banner_admins (
  id             uuid primary key default gen_random_uuid(),
  username       text not null unique,
  password_hash  text not null,
  created_at     timestamptz not null default now()
);

create table if not exists public.banner_sessions (
  token       uuid primary key default gen_random_uuid(),
  admin_id    uuid not null references public.banner_admins(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default (now() + interval '12 hours')
);

-- Only called by the banner-login edge function via the service-role key —
-- lets it check a password against the pgcrypto hash without the client (or
-- any RLS-bound role) ever touching banner_admins directly.
-- search_path includes `extensions` (not just `public`) because Supabase
-- installs pgcrypto's crypt()/gen_salt() there, not into public.
create or replace function public.verify_banner_admin(p_username text, p_password text)
returns table (id uuid)
language sql security definer set search_path = public, extensions as $$
  select id from public.banner_admins
  where username = p_username and password_hash = crypt(p_password, password_hash);
$$;

-- Only called by the banner-messages edge function to check a session token
-- is real and unexpired before allowing any write to system_messages.
create or replace function public.verify_banner_session(p_token uuid)
returns boolean
language sql security definer set search_path = public, extensions as $$
  select exists (
    select 1 from public.banner_sessions where token = p_token and expires_at > now()
  );
$$;

create table if not exists public.system_messages (
  id          uuid primary key default gen_random_uuid(),
  message     text not null,
  type        system_message_type not null default 'maintenance',
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists idx_system_messages_active on public.system_messages(is_active);

drop trigger if exists trg_system_messages_updated_at on public.system_messages;
create trigger trg_system_messages_updated_at before update on public.system_messages
  for each row execute function public.set_updated_at();

alter table public.banner_admins enable row level security;
alter table public.banner_sessions enable row level security;
alter table public.system_messages enable row level security;

-- system_messages: anyone — signed in or not — can read the *active*
-- message(s); there is no insert/update/delete policy at all, since every
-- write must go through the banner-messages edge function (service role).
drop policy if exists system_messages_select on public.system_messages;
create policy system_messages_select on public.system_messages for select
  to anon, authenticated using (is_active = true);

-- Realtime so the banner appears/updates/disappears live everywhere the
-- instant an admin edits it, with no page refresh needed.
do $$ begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'system_messages'
  ) then
    execute 'alter publication supabase_realtime add table public.system_messages';
  end if;
end $$;

-- Default banner-admin login — CHANGE THIS PASSWORD before going to
-- production. Documented alongside the other demo credentials in
-- database/credentials.txt.
insert into public.banner_admins (username, password_hash)
values ('sysadmin', crypt('Banner@2026!', gen_salt('bf')))
on conflict (username) do nothing;

-- =============================================================================
-- 16b. MAINTENANCE MODE — full-screen, blocking gate (distinct from the
-- dismissible system_messages banner above). When enabled, every visitor —
-- including on the login screen, and including anyone with the app already
-- open, via Realtime — sees a takeover page instead of the app, except
-- /system-banner-admin itself, which must always stay reachable so an admin
-- can turn it back off. Same architecture as system_messages: a singleton
-- row readable by anyone, writable only through the banner-messages edge
-- function (service role) using the same X-Banner-Token session.
-- =============================================================================

create table if not exists public.maintenance_settings (
  id          int primary key default 1,
  is_enabled  boolean not null default false,
  title       text not null default 'System Under Maintenance',
  message     text not null default 'We''ll be back shortly. Thank you for your patience.',
  image_url   text,
  updated_at  timestamptz not null default now(),
  constraint maintenance_settings_singleton check (id = 1)
);

insert into public.maintenance_settings (id) values (1) on conflict (id) do nothing;

alter table public.maintenance_settings enable row level security;

drop policy if exists maintenance_settings_select on public.maintenance_settings;
create policy maintenance_settings_select on public.maintenance_settings for select
  to anon, authenticated using (true);

-- No insert/update/delete policy — every write goes through the
-- banner-messages edge function (service role), same as system_messages.

-- Public bucket for the uploaded maintenance-page image — only the
-- service-role edge function ever writes to it (no storage RLS policy
-- needed), but anyone can view the resulting public URL.
insert into storage.buckets (id, name, public)
values ('maintenance', 'maintenance', true)
on conflict (id) do update set public = true;

do $$ begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'maintenance_settings'
  ) then
    execute 'alter publication supabase_realtime add table public.maintenance_settings';
  end if;
end $$;

-- =============================================================================
-- 17. (removed) PSM MAP PINS — the PSM Map feature and its public.map_pins
-- table were removed (supabase/migrations/20261115140000_remove_psm_map.sql).
-- Number kept so the later section numbers referenced around the codebase
-- stay valid.
-- =============================================================================

-- =============================================================================
-- 18. WEB PUSH SUBSCRIPTIONS — lets the System Banner Admin send a real
-- OS-level push notification (arrives even if the CRM tab/app is closed),
-- separate from the dismissible system_messages banner above. Each row is
-- one browser/device's push endpoint for one CRM staff member (auth.users,
-- NOT banner_admins — pushes go to regular app users; only the *sending* is
-- gated behind the banner-admin login, from banner-messages'
-- action:'send_push'). A user can have several rows (phone + laptop, etc).
-- =============================================================================

create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth_key    text not null,
  created_at  timestamptz not null default now()
);

create index if not exists idx_push_subscriptions_user on public.push_subscriptions(user_id);

alter table public.push_subscriptions enable row level security;

drop policy if exists push_subscriptions_select on public.push_subscriptions;
create policy push_subscriptions_select on public.push_subscriptions for select
  to authenticated using (auth.uid() = user_id);

drop policy if exists push_subscriptions_insert on public.push_subscriptions;
create policy push_subscriptions_insert on public.push_subscriptions for insert
  to authenticated with check (auth.uid() = user_id);

drop policy if exists push_subscriptions_update on public.push_subscriptions;
create policy push_subscriptions_update on public.push_subscriptions for update
  to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists push_subscriptions_delete on public.push_subscriptions;
create policy push_subscriptions_delete on public.push_subscriptions for delete
  to authenticated using (auth.uid() = user_id);

-- =============================================================================
-- 19. ENQUIRY SOURCES — managed in Settings → Enquiry sources (Manager+).
-- Mirrors supabase/migrations/20261024120000_enquiry_sources.sql; see that
-- file's header for the design notes. enquiries.source stays free text.
-- =============================================================================

-- 1. Table -------------------------------------------------------------------

create table if not exists public.enquiry_sources (
  id          uuid primary key default gen_random_uuid(),
  branch_code text not null default public.current_branch() references public.branches(code),
  category    text not null check (category in ('condo', 'house_land')),
  name        text not null check (name = btrim(name) and length(name) between 1 and 80),
  sort_order  integer not null default 0,
  is_active   boolean not null default true,
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- "ACTY Facebook" and "acty facebook" are the same source.
create unique index if not exists enquiry_sources_branch_category_name_key
  on public.enquiry_sources (branch_code, category, lower(name));
create index if not exists enquiry_sources_branch_category_order_idx
  on public.enquiry_sources (branch_code, category, sort_order);

drop trigger if exists trg_enquiry_sources_updated_at on public.enquiry_sources;
create trigger trg_enquiry_sources_updated_at before update on public.enquiry_sources
  for each row execute function public.set_updated_at();

-- 2. RLS ---------------------------------------------------------------------

alter table public.enquiry_sources enable row level security;

drop policy if exists enquiry_sources_select on public.enquiry_sources;
create policy enquiry_sources_select on public.enquiry_sources for select
  to authenticated using (true);

drop policy if exists enquiry_sources_insert on public.enquiry_sources;
create policy enquiry_sources_insert on public.enquiry_sources for insert
  to authenticated with check (public.branch_in_scope((select public.my_scope('catalog.manage')), branch_code));

drop policy if exists enquiry_sources_update on public.enquiry_sources;
create policy enquiry_sources_update on public.enquiry_sources for update
  to authenticated
  using (public.branch_in_scope((select public.my_scope('catalog.manage')), branch_code))
  with check (public.branch_in_scope((select public.my_scope('catalog.manage')), branch_code));

drop policy if exists enquiry_sources_delete on public.enquiry_sources;
create policy enquiry_sources_delete on public.enquiry_sources for delete
  to authenticated using (public.branch_in_scope((select public.my_scope('catalog.manage')), branch_code));

-- 3. Reorder in one atomic statement -----------------------------------------
-- Takes a category's ids in their new order. Security invoker, so the update
-- policy above still decides who may call it to any effect.

create or replace function public.reorder_enquiry_sources(p_category text, p_ids uuid[])
returns void
language sql security invoker set search_path = public as $$
  update public.enquiry_sources s
  set sort_order = x.ord * 10
  from unnest(p_ids) with ordinality as x(id, ord)
  where s.id = x.id and s.category = p_category;
$$;

grant execute on function public.reorder_enquiry_sources(text, uuid[]) to authenticated;

-- 4. Audit trail -------------------------------------------------------------
-- Logged in the database so every write path is covered, not just the UI.
-- Reorders only touch sort_order and aren't worth a row each.

create or replace function public.audit_enquiry_sources() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and new.name = old.name and new.category = old.category and new.is_active = old.is_active then
    return new;
  end if;

  insert into public.audit_logs (action, target_table, target_id, performed_by, old_value, new_value)
  values (
    'enquiry_source_' || lower(tg_op),
    'enquiry_sources',
    coalesce(new.id, old.id),
    auth.uid(),
    case when tg_op <> 'INSERT' then jsonb_build_object('name', old.name, 'category', old.category, 'is_active', old.is_active) end,
    case when tg_op <> 'DELETE' then jsonb_build_object('name', new.name, 'category', new.category, 'is_active', new.is_active) end
  );
  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_enquiry_sources_audit on public.enquiry_sources;
create trigger trg_enquiry_sources_audit after insert or update or delete on public.enquiry_sources
  for each row execute function public.audit_enquiry_sources();

-- 5. Realtime: open pickers update as soon as a source is added or hidden ----

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'enquiry_sources'
  ) then
    execute 'alter publication supabase_realtime add table public.enquiry_sources';
  end if;
end $$;

-- 6. Seed: today's lists, in their current order, plus the new sources -------
-- created_by is null for seeded rows (no auth.uid() in a migration), and the
-- audit trigger is paused so seeding doesn't log dozens of anonymous rows.

alter table public.enquiry_sources disable trigger trg_enquiry_sources_audit;

insert into public.enquiry_sources (branch_code, category, name, sort_order, created_by)
select 'yangon', 'condo', name, ord * 10, null
from unnest(array[
  'Condo Channel Facebook',
  'Condo Listing Facebook',
  'PSM Properties Original Facebook',
  'PSM Properties New Facebook',
  'DLM Facebook',
  'BHG Facebook',
  'Property Seeker Facebook',
  'ACTY Facebook',
  'Condo Channel Tiktok',
  'PSM Properties Original Tiktok',
  'Property Seeker Tiktok',
  'ACTY TikTok',
  'Boss Phone',
  'Boss Viber',
  'DLM WalkIn',
  'BHG WalkIn',
  'DLM Hotline',
  'BHG Hotline',
  'House Hotline',
  'Condo Hotline',
  'PTZ Hotline',
  'ACTY Hotline',
  'Production Department',
  'Marketing Department',
  'AI Department',
  'Open Verse',
  'Own Enquiry',
  'From Latt Latt Aung',
  'From Min Pyae'
]) with ordinality as s(name, ord)
on conflict do nothing;

insert into public.enquiry_sources (branch_code, category, name, sort_order, created_by)
select 'yangon', 'house_land', name, ord * 10, null
from unnest(array[
  'House&Land Listing',
  'House Channel',
  'PSM Property (BL)',
  'PSM Property',
  'Property Seeker',
  'House Channel Tiktok',
  'PSM Property Tiktok',
  'IMyanmarHouse',
  'Office Ph Call',
  'Boss Ph Call',
  'Boss Viber',
  'Production Department',
  'Marketing Department',
  'AI Department',
  'Open Verse',
  'Own Enquiry',
  'From Latt Latt Aung',
  'From Min Pyae'
]) with ordinality as s(name, ord)
on conflict do nothing;

-- Mandalay starts with the same lead sources as Yangon (company channels
-- such as the Facebook pages are shared) and an empty project list — its
-- projects are its own. Only on the first run: later edits are kept.
insert into public.enquiry_sources (branch_code, category, name, sort_order, is_active, created_by)
select 'mandalay', s.category, s.name, s.sort_order, s.is_active, null
from public.enquiry_sources s
where s.branch_code = 'yangon'
  and not exists (select 1 from public.enquiry_sources m where m.branch_code = 'mandalay')
on conflict do nothing;

alter table public.enquiry_sources enable trigger trg_enquiry_sources_audit;

-- =============================================================================
-- 20. ONE SOURCE LIST FOR ENQUIRIES AND LEADS — a converted lead's source is
-- its enquiry's, kept in sync by triggers. Mirrors
-- supabase/migrations/20261024130000_unified_lead_sources.sql (see its header).
-- =============================================================================

-- 1. The link ------------------------------------------------------------------

alter table public.leads
  add column if not exists source_enquiry_id uuid references public.enquiries(id) on delete set null;

create index if not exists idx_leads_source_enquiry on public.leads(source_enquiry_id) where source_enquiry_id is not null;

-- 2. Lead guard: a linked lead's source is its enquiry's ---------------------
-- source_enquiry_id is server-owned: only sync_lead_source_from_enquiry()
-- (which raises the app.syncing_lead_source flag) may set or change it, so a
-- client can neither forge a link nor break one.

create or replace function public.guard_lead_source() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_source text;
begin
  if coalesce(current_setting('app.syncing_lead_source', true), '') <> 'on' then
    new.source_enquiry_id := case when tg_op = 'UPDATE' then old.source_enquiry_id end;
  end if;

  if new.source_enquiry_id is not null then
    select source into v_source from public.enquiries where id = new.source_enquiry_id;
    -- An enquiry saved without a source doesn't erase what the lead has.
    if v_source is not null then
      new.lead_source := v_source;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_leads_guard_source on public.leads;
create trigger trg_leads_guard_source before insert or update of lead_source, source_enquiry_id on public.leads
  for each row execute function public.guard_lead_source();

-- 3. Enquiry → lead sync -------------------------------------------------------
-- Fires when an enquiry is converted (converted_lead_id set) and whenever its
-- source is edited afterwards. If a second enquiry is ever converted into
-- the same lead, the most recent conversion wins.

create or replace function public.sync_lead_source_from_enquiry() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('app.syncing_lead_source', 'on', true);

  if tg_op = 'UPDATE' and old.converted_lead_id is not null
     and old.converted_lead_id is distinct from new.converted_lead_id then
    update public.leads set source_enquiry_id = null
    where id = old.converted_lead_id and source_enquiry_id = new.id;
  end if;

  if new.converted_lead_id is not null then
    update public.leads
    set source_enquiry_id = new.id, lead_source = coalesce(new.source, lead_source)
    where id = new.converted_lead_id
      and (source_enquiry_id is distinct from new.id or lead_source is distinct from coalesce(new.source, lead_source));
  end if;

  perform set_config('app.syncing_lead_source', 'off', true);
  return new;
end;
$$;

drop trigger if exists trg_enquiries_sync_lead_source on public.enquiries;
create trigger trg_enquiries_sync_lead_source after insert or update of source, converted_lead_id on public.enquiries
  for each row execute function public.sync_lead_source_from_enquiry();

-- 4. Source counts for the Leads filter ---------------------------------------
-- Security invoker: counts only the leads the caller can see.

create or replace function public.lead_source_counts()
returns table (source text, leads bigint)
language sql stable security invoker set search_path = public as $$
  select lead_source, count(*) from public.leads group by lead_source;
$$;

grant execute on function public.lead_source_counts() to authenticated;

-- 5. One-time backfill ---------------------------------------------------------
-- Link every converted lead to its (earliest) enquiry and take that
-- enquiry's source. Each overwritten value is kept in audit_logs first, so
-- the change is fully reviewable and reversible. updated_at is left alone:
-- this is a data correction, not an edit, and Sold attribution falls back
-- to updated_at for older sales. One block, so the sync flag and the paused
-- trigger can't leak past it however the file is executed.

do $backfill$
begin
  alter table public.leads disable trigger trg_leads_updated_at;

  create temp table _first_enquiry on commit drop as
  select distinct on (converted_lead_id) id, converted_lead_id, source, enquiry_no
  from public.enquiries
  where converted_lead_id is not null
  order by converted_lead_id, created_at, id;

  insert into public.audit_logs (action, target_table, target_id, performed_by, old_value, new_value, notes)
  select 'lead_source_synced', 'leads', l.id, null,
         jsonb_build_object('lead_source', l.lead_source),
         jsonb_build_object('lead_source', e.source, 'enquiry_no', e.enquiry_no),
         'One-time alignment of lead source with its enquiry (20261024130000_unified_lead_sources)'
  from public.leads l
  join _first_enquiry e on e.converted_lead_id = l.id
  where e.source is not null and l.lead_source is distinct from e.source
    and l.source_enquiry_id is null;

  -- Setting the link fires guard_lead_source(), which copies the source.
  perform set_config('app.syncing_lead_source', 'on', true);
  update public.leads l
  set source_enquiry_id = e.id
  from _first_enquiry e
  where e.converted_lead_id = l.id and l.source_enquiry_id is null;
  perform set_config('app.syncing_lead_source', 'off', true);

  drop table _first_enquiry;
  alter table public.leads enable trigger trg_leads_updated_at;
end
$backfill$;

-- =============================================================================
-- 21. ENQUIRY PREFERRED PROJECT + MANAGED PROJECT LIST (Settings → Projects).
-- Mirrors supabase/migrations/20261024140000_enquiry_preferred_project.sql.
-- =============================================================================

-- 1. The enquiry field ----------------------------------------------------------

alter table public.enquiries
  add column if not exists preferred_project text;

alter table public.enquiries drop constraint if exists enquiries_preferred_project_check;
alter table public.enquiries
  add constraint enquiries_preferred_project_check
  check (preferred_project is null or (preferred_project = btrim(preferred_project) and length(preferred_project) between 1 and 120));

-- 2. The list -----------------------------------------------------------------

create table if not exists public.projects (
  id          uuid primary key default gen_random_uuid(),
  branch_code text not null default public.current_branch() references public.branches(code),
  category    text not null check (category in ('condo', 'house_land')),
  name        text not null check (name = btrim(name) and length(name) between 1 and 120),
  sort_order  integer not null default 0,
  is_active   boolean not null default true,
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create unique index if not exists projects_branch_category_name_key
  on public.projects (branch_code, category, lower(name));
create index if not exists projects_branch_category_order_idx
  on public.projects (branch_code, category, sort_order);

drop trigger if exists trg_projects_updated_at on public.projects;
create trigger trg_projects_updated_at before update on public.projects
  for each row execute function public.set_updated_at();

-- 3. RLS: everyone reads, Manager and above write -----------------------------

alter table public.projects enable row level security;

drop policy if exists projects_select on public.projects;
create policy projects_select on public.projects for select
  to authenticated using (true);

drop policy if exists projects_insert on public.projects;
create policy projects_insert on public.projects for insert
  to authenticated with check (public.branch_in_scope((select public.my_scope('catalog.manage')), branch_code));

drop policy if exists projects_update on public.projects;
create policy projects_update on public.projects for update
  to authenticated
  using (public.branch_in_scope((select public.my_scope('catalog.manage')), branch_code))
  with check (public.branch_in_scope((select public.my_scope('catalog.manage')), branch_code));

drop policy if exists projects_delete on public.projects;
create policy projects_delete on public.projects for delete
  to authenticated using (public.branch_in_scope((select public.my_scope('catalog.manage')), branch_code));

-- 4. Reorder in one atomic statement (security invoker: RLS decides) ----------

create or replace function public.reorder_projects(p_category text, p_ids uuid[])
returns void
language sql security invoker set search_path = public as $$
  update public.projects p
  set sort_order = x.ord * 10
  from unnest(p_ids) with ordinality as x(id, ord)
  where p.id = x.id and p.category = p_category;
$$;

grant execute on function public.reorder_projects(text, uuid[]) to authenticated;

-- 5. Audit trail — same rules as enquiry_sources: every add, rename, hide/show
-- and delete, with who did it; reorders aren't logged.

create or replace function public.audit_projects() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and new.name = old.name and new.category = old.category and new.is_active = old.is_active then
    return new;
  end if;

  insert into public.audit_logs (action, target_table, target_id, performed_by, old_value, new_value)
  values (
    'project_' || lower(tg_op),
    'projects',
    coalesce(new.id, old.id),
    auth.uid(),
    case when tg_op <> 'INSERT' then jsonb_build_object('name', old.name, 'category', old.category, 'is_active', old.is_active) end,
    case when tg_op <> 'DELETE' then jsonb_build_object('name', new.name, 'category', new.category, 'is_active', new.is_active) end
  );
  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_projects_audit on public.projects;
create trigger trg_projects_audit after insert or update or delete on public.projects
  for each row execute function public.audit_projects();

-- 6. Realtime ------------------------------------------------------------------

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'projects'
  ) then
    execute 'alter publication supabase_realtime add table public.projects';
  end if;
end $$;

-- 7. Seed: the projects leads actually ask for (5+ leads each), filed under
-- the department most of their leads belong to, busiest first. Plot sizes,
-- open-house events and street addresses are left out — they aren't projects.

alter table public.projects disable trigger trg_projects_audit;

insert into public.projects (branch_code, category, name, sort_order, created_by)
select 'yangon', 'condo', name, ord * 10, null
from unnest(array[
  'Dagon Landmark Residence',
  'Perfect Signature Residence',
  'Ba Htoo Gyi Condo',
  'The Century Condo',
  'Aung Zay Ya City',
  'Aye Chan Thar Yar Condo',
  'Lilie''s Apartment',
  'Einzali Residence',
  'Emerald Bay',
  'Aung Chanthar Condo',
  'MTP Condo',
  '65K Residence',
  'GRC Condo',
  'Royal Theikdi Condo',
  'Pinlon Village Residence',
  'My Condo Residence',
  'ERC Condo',
  'KER Condo',
  'Topaz Condo (Bahan)',
  'Residence 18',
  'Mahar Swe Condo',
  'Yankin Condo'
]) with ordinality as s(name, ord)
on conflict do nothing;

insert into public.projects (branch_code, category, name, sort_order, created_by)
select 'yangon', 'house_land', name, ord * 10, null
from unnest(array[
  'North Dagon',
  'Orchard',
  'Shwe Padauk Avenue',
  'South Dagon',
  'Mayangone',
  'Hlaing Tharyar'
]) with ordinality as s(name, ord)
on conflict do nothing;

alter table public.projects enable trigger trg_projects_audit;

-- =============================================================================
-- End of database/crm.sql
-- =============================================================================


-- =============================================================================
-- 22. ROLE MANAGEMENT — who may create and edit roles (section 2a), and the
-- audit trail of every change. Mirrors
-- supabase/migrations/20261028120000_dynamic_roles_permissions.sql.
-- =============================================================================

-- 1. Who may edit roles --------------------------------------------------------

alter table public.roles enable row level security;
alter table public.permissions enable row level security;
alter table public.role_permissions enable row level security;

-- Role definitions aren't secret: every signed-in user needs them to label
-- people and to know what their own role allows.
drop policy if exists roles_select on public.roles;
create policy roles_select on public.roles for select to authenticated using (true);
drop policy if exists permissions_select on public.permissions;
create policy permissions_select on public.permissions for select to authenticated using (true);
drop policy if exists role_permissions_select on public.role_permissions;
create policy role_permissions_select on public.role_permissions for select to authenticated using (true);

drop policy if exists roles_write on public.roles;
create policy roles_write on public.roles for all
  to authenticated using (public.has_permission('roles.manage')) with check (public.has_permission('roles.manage'));
drop policy if exists role_permissions_write on public.role_permissions;
create policy role_permissions_write on public.role_permissions for all
  to authenticated using (public.has_permission('roles.manage')) with check (public.has_permission('roles.manage'));
-- permissions is code-owned: no write policy.

create or replace function public.my_role_rank() returns integer
language sql stable security definer set search_path = public as $$
  select r.rank from public.profiles p join public.roles r on r.key = p.role where p.id = auth.uid();
$$;

-- Guards that RLS alone can't express. Skipped when there's no signed-in
-- user (migrations, service role), which RLS already blocks for clients.
create or replace function public.enforce_role_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_my_rank integer := public.my_role_rank();
begin
  if auth.uid() is null then
    return coalesce(new, old);
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    if old.is_owner then
      raise exception 'The % role can''t be changed or deleted.', old.name;
    end if;
    if old.rank <= v_my_rank then
      raise exception 'You can only change roles junior to your own.';
    end if;
  end if;

  if tg_op = 'DELETE' then
    if old.is_system then
      raise exception 'Built-in roles can''t be deleted.';
    end if;
    if exists (select 1 from public.profiles where role = old.key) then
      raise exception 'Move everyone off the % role before deleting it.', old.name;
    end if;
    return old;
  end if;

  if new.is_owner then
    raise exception 'There can only be one owner role.';
  end if;
  if new.rank <= v_my_rank then
    raise exception 'A role must be junior to your own (rank above %).', v_my_rank;
  end if;
  if tg_op = 'INSERT' then
    new.is_system := false;
  else
    if new.key is distinct from old.key then
      raise exception 'A role''s key can''t be changed.';
    end if;
    new.is_system := old.is_system;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_roles_rules on public.roles;
create trigger trg_roles_rules before insert or update or delete on public.roles
  for each row execute function public.enforce_role_rules();

create or replace function public.enforce_role_permission_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_role public.roles%rowtype;
  v_allowed text[];
  v_kind text;
begin
  select * into v_role from public.roles where key = coalesce(new.role_key, old.role_key);

  if tg_op <> 'DELETE' then
    select scopes, kind into v_allowed, v_kind from public.permissions where key = new.permission_key;
    if not (new.scope = any (v_allowed)) then
      raise exception 'Permission % doesn''t support the "%" scope.', new.permission_key, new.scope;
    end if;
  end if;

  -- Cascading deletes from roles, and setup with no signed-in user, skip the
  -- per-user checks.
  if auth.uid() is null or v_role.key is null then
    return coalesce(new, old);
  end if;

  if v_role.is_owner then
    raise exception 'The % role always has every permission.', v_role.name;
  end if;
  if v_role.rank <= public.my_role_rank() then
    raise exception 'You can only change roles junior to your own.';
  end if;
  if tg_op <> 'DELETE' and v_kind = 'access'
     and public.scope_rank(new.scope) > public.my_scope(new.permission_key) then
    raise exception 'You can''t grant % wider than you hold it.', new.permission_key;
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_role_permissions_rules on public.role_permissions;
create trigger trg_role_permissions_rules before insert or update or delete on public.role_permissions
  for each row execute function public.enforce_role_permission_rules();


-- Saves a role and its complete permission set in one transaction, so a
-- failed save never leaves a role half-updated. Security invoker: RLS and
-- the guard triggers above decide what's allowed. p_grants maps permission
-- key -> scope; permissions not in it are removed. Only rows that actually
-- change are written, so unchanged grants never trip the guards (or the
-- audit log).
create or replace function public.save_role(
  p_key text,
  p_name text,
  p_name_mm text,
  p_description text,
  p_rank integer,
  p_requires_department boolean,
  p_grants jsonb
) returns void
language plpgsql security invoker set search_path = public as $$
begin
  insert into public.roles as r (key, name, name_mm, description, rank, requires_department)
  values (p_key, trim(p_name), nullif(trim(p_name_mm), ''), nullif(trim(p_description), ''), p_rank, p_requires_department)
  on conflict (key) do update
    set name = excluded.name, name_mm = excluded.name_mm, description = excluded.description,
        rank = excluded.rank, requires_department = excluded.requires_department
    where (r.name, r.name_mm, r.description, r.rank, r.requires_department)
          is distinct from (excluded.name, excluded.name_mm, excluded.description, excluded.rank, excluded.requires_department);

  delete from public.role_permissions rp
  where rp.role_key = p_key and not (p_grants ? rp.permission_key);

  insert into public.role_permissions (role_key, permission_key, scope)
  select p_key, g.key, g.value
  from jsonb_each_text(p_grants) g
  where not exists (
    select 1 from public.role_permissions rp
    where rp.role_key = p_key and rp.permission_key = g.key and rp.scope = g.value
  )
  on conflict (role_key, permission_key) do update set scope = excluded.scope;
end;
$$;

-- 2. Audit trail ------------------------------------------------------------------

create or replace function public.audit_roles() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_logs (action, target_table, performed_by, old_value, new_value)
  values ('role_' || lower(tg_op), 'roles', auth.uid(),
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_roles_audit on public.roles;
create trigger trg_roles_audit after insert or update or delete on public.roles
  for each row execute function public.audit_roles();

create or replace function public.audit_role_permissions() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_logs (action, target_table, performed_by, old_value, new_value)
  values ('role_permission_' || lower(tg_op), 'role_permissions', auth.uid(),
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_role_permissions_audit on public.role_permissions;
create trigger trg_role_permissions_audit after insert or update or delete on public.role_permissions
  for each row execute function public.audit_role_permissions();


-- =============================================================================
-- 23. BUILT-IN ROLE DEFAULTS + TEAM INTEGRITY — the factory default of each
-- built-in role (Role Management's "Reset to defaults"), and the rule that
-- people only stay on teams they still qualify for after a department or
-- role change. Mirrors
-- supabase/migrations/20261029120000_role_defaults_team_integrity.sql.
-- =============================================================================

-- 1. Factory defaults -----------------------------------------------------------
-- Code-owned: re-running refreshes them. Clients read them; nobody writes them.

create table if not exists public.role_defaults (
  role_key             text primary key references public.roles(key) on delete cascade,
  name                 text not null,
  name_mm              text,
  rank                 integer not null,
  requires_department  boolean not null,
  -- permission key -> scope, in the shape public.save_role() takes. The owner
  -- role's permissions are implicit, so its grants are empty.
  grants               jsonb not null default '{}'::jsonb
);

alter table public.role_defaults enable row level security;
drop policy if exists role_defaults_select on public.role_defaults;
create policy role_defaults_select on public.role_defaults for select to authenticated using (true);

insert into public.role_defaults (role_key, name, name_mm, rank, requires_department, grants) values
  ('boss', 'Boss', 'ဘော့စ်', 0, false,
   '{}'),
  ('super_admin', 'Super Admin', 'အကြီးတန်း Admin', 10, false,
   '{"leads.view": "all", "leads.edit": "all", "leads.followup": "all",
     "leads.reassign": "all", "leads.delete": "all", "leads.import": "all",
     "leads.bulk_delete": "all", "enquiries.view": "all", "enquiries.create": "all",
     "enquiries.manage": "all", "enquiries.manage_accepted": "all", "staff.view": "all",
     "staff.manage": "all", "staff.warn": "all", "staff.notify": "all",
     "attendance.manage": "all", "attendance.delete": "all", "teams.view": "all",
     "teams.manage": "all", "reports.kpi": "all", "reports.team_activity": "all",
     "reports.project_insights": "all", "catalog.manage": "all",
     "system.configure": "all", "audit.view": "all", "roles.manage": "all"}'),
  ('admin', 'Admin', 'Admin', 20, true,
   '{"leads.view": "department", "leads.edit": "department", "leads.followup": "department",
     "leads.reassign": "department", "leads.import": "all", "enquiries.view": "department",
     "enquiries.create": "department", "enquiries.manage": "department", "staff.view": "department",
     "staff.warn": "department", "staff.notify": "all", "attendance.manage": "department",
     "teams.view": "department", "teams.manage": "department", "reports.team_activity": "all",
     "reports.project_insights": "all", "catalog.manage": "branch"}'),
  ('manager', 'Manager', 'မန်နေဂျာ', 30, true,
   '{"leads.view": "team", "leads.edit": "own", "leads.followup": "own",
     "leads.reassign": "team", "leads.delete": "own", "leads.import": "all",
     "enquiries.view": "own", "enquiries.receive": "all", "staff.view": "team",
     "staff.warn": "team", "attendance.manage": "team", "teams.view": "department",
     "teams.lead": "all", "reports.team_activity": "all", "reports.project_insights": "all",
     "catalog.manage": "branch"}'),
  ('sale', 'Sales Person', 'အရောင်းဝန်ထမ်း', 40, true,
   '{"leads.view": "own", "leads.edit": "own", "leads.followup": "own",
     "leads.delete": "own", "enquiries.view": "own", "enquiries.receive": "all",
     "teams.view": "department", "teams.join": "all"}')
on conflict (role_key) do update
  set name = excluded.name, name_mm = excluded.name_mm, rank = excluded.rank,
      requires_department = excluded.requires_department, grants = excluded.grants;


-- 2. Team integrity -------------------------------------------------------------
-- A person may only belong to teams in their own department, and only while
-- their role can join teams; likewise for running a team (teams.lead). These
-- rules were checked when someone was added to a team, but never again.

-- Removes whoever no longer qualifies, for one person (p_person) or for
-- everyone with one role (p_role) — or, with both null, everyone.
create or replace function public.enforce_team_eligibility(p_person uuid default null, p_role text default null)
returns void
language sql security definer set search_path = public as $$
  delete from public.team_members tm
  using public.teams t, public.profiles p
  where t.id = tm.team_id and p.id = tm.sale_person_id
    and (p_person is null or p.id = p_person)
    and (p_role is null or p.role = p_role)
    and (t.department_code is distinct from p.department_code or public.user_scope(p.id, 'teams.join') = 0);

  update public.teams t set manager_id = null
  from public.profiles p
  where p.id = t.manager_id
    and (p_person is null or p.id = p_person)
    and (p_role is null or p.role = p_role)
    and (t.department_code is distinct from p.department_code or public.user_scope(p.id, 'teams.lead') = 0);
$$;

revoke execute on function public.enforce_team_eligibility(uuid, text) from public, anon, authenticated;

create or replace function public.cascade_profile_team_rules() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role or new.department_code is distinct from old.department_code then
    perform public.enforce_team_eligibility(new.id, null);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_team_rules on public.profiles;
create trigger trg_profiles_team_rules after update of role, department_code on public.profiles
  for each row execute function public.cascade_profile_team_rules();

create or replace function public.cascade_role_team_rules() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.enforce_team_eligibility(null, old.role_key);
  return old;
end;
$$;

drop trigger if exists trg_role_permissions_team_rules on public.role_permissions;
create trigger trg_role_permissions_team_rules after delete on public.role_permissions
  for each row when (old.permission_key in ('teams.join', 'teams.lead'))
  execute function public.cascade_role_team_rules();


-- =============================================================================
-- 24. BRANCHES — everyone reads them; System settings (system.configure)
-- edits them. Tables, scope and list changes are in place above (sections 2,
-- 2a, 7, 19, 21). Mirrors supabase/migrations/20261030120000_branches.sql.
-- =============================================================================

alter table public.branches enable row level security;

drop policy if exists branches_select on public.branches;
create policy branches_select on public.branches for select to authenticated using (true);

drop policy if exists branches_write on public.branches;
create policy branches_write on public.branches for all
  to authenticated using (public.has_permission('system.configure')) with check (public.has_permission('system.configure'));


-- =============================================================================
-- 25. ENQUIRY QUALIFICATION — Contacted, then Turn to Lead or Unqualified
-- (an admin confirms). Mirrors
-- supabase/migrations/20261115115900_enquiry_qualification_enums.sql (enum
-- values, in section 1 above) and
-- supabase/migrations/20261115120000_enquiry_qualification.sql; see that
-- file's header for the flow.
-- =============================================================================

-- 1. Columns -------------------------------------------------------------------
-- The latest request and its review. Each one is also written to audit_logs,
-- so the history of an enquiry marked more than once is kept there.

alter table public.enquiries
  add column if not exists unqualified_reason       text,
  add column if not exists unqualified_note         text,
  add column if not exists unqualified_requested_by uuid references public.profiles(id) on delete set null,
  add column if not exists unqualified_requested_at timestamptz,
  add column if not exists unqualified_reviewed_by  uuid references public.profiles(id) on delete set null,
  add column if not exists unqualified_reviewed_at  timestamptz,
  add column if not exists unqualified_review_note  text;

alter table public.enquiries drop constraint if exists enquiries_unqualified_reason_check;
alter table public.enquiries add constraint enquiries_unqualified_reason_check check (
  unqualified_reason is null
  or unqualified_reason in ('wrong_number', 'unreachable', 'fake_info', 'just_browsing', 'duplicate', 'other')
);

-- An enquiry in either unqualified state always says why and when; an
-- approved one always says when it was reviewed.
alter table public.enquiries drop constraint if exists enquiries_unqualified_complete;
alter table public.enquiries add constraint enquiries_unqualified_complete check (
  (status not in ('unqualified_pending', 'unqualified')
     or (unqualified_reason is not null and unqualified_requested_at is not null))
  and (status <> 'unqualified' or unqualified_reviewed_at is not null)
);

create index if not exists idx_enquiries_unqualified_pending
  on public.enquiries (unqualified_requested_at) where status = 'unqualified_pending';


-- 2. Permission ------------------------------------------------------------------

insert into public.permissions (key, category, scopes, sort_order, description, kind) values
  ('enquiries.review_unqualified', 'enquiries', '{department,branch,all}', 145,
   'Approve or reject enquiries a salesperson marked unqualified', 'access')
on conflict (key) do update
  set category = excluded.category, scopes = excluded.scopes,
      sort_order = excluded.sort_order, description = excluded.description, kind = excluded.kind;

insert into public.role_permissions (role_key, permission_key, scope)
select v.role_key, 'enquiries.review_unqualified', v.scope
from (values ('super_admin', 'all'), ('admin', 'department')) as v(role_key, scope)
where exists (select 1 from public.roles r where r.key = v.role_key)
on conflict (role_key, permission_key) do nothing;

-- Factory defaults, so "Reset to default" on these roles keeps the grant.
update public.role_defaults set grants = grants || '{"enquiries.review_unqualified": "all"}'::jsonb
where role_key = 'super_admin' and grants <> '{}'::jsonb;
update public.role_defaults set grants = grants || '{"enquiries.review_unqualified": "department"}'::jsonb
where role_key = 'admin';


-- 3. Guard -----------------------------------------------------------------------

create or replace function public.guard_enquiry_qualification() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- The two functions below, and the service role / SQL editor.
  if coalesce(current_setting('psm.enquiry_review', true), '') = 'on' or auth.uid() is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status in ('unqualified_pending', 'unqualified')
       or new.unqualified_reason is not null or new.unqualified_requested_at is not null
       or new.unqualified_reviewed_at is not null then
      raise exception 'A new enquiry can''t start as unqualified.' using errcode = '42501';
    end if;
    return new;
  end if;

  if (new.unqualified_reason, new.unqualified_note, new.unqualified_requested_by, new.unqualified_requested_at,
      new.unqualified_reviewed_by, new.unqualified_reviewed_at, new.unqualified_review_note)
     is distinct from
     (old.unqualified_reason, old.unqualified_note, old.unqualified_requested_by, old.unqualified_requested_at,
      old.unqualified_reviewed_by, old.unqualified_reviewed_at, old.unqualified_review_note) then
    raise exception 'Use Unqualified, Approve or Reject to change this.' using errcode = '42501';
  end if;

  if new.status is distinct from old.status then
    if old.status = 'unqualified_pending' then
      raise exception 'This enquiry is waiting for an admin to review it.' using errcode = '42501';
    end if;
    if old.status = 'unqualified' then
      raise exception 'This enquiry was closed as unqualified.' using errcode = '42501';
    end if;
    if new.status in ('unqualified_pending', 'unqualified') then
      raise exception 'Use Unqualified to mark this enquiry.' using errcode = '42501';
    end if;
    if new.status = 'completed' and old.status <> 'accepted' then
      raise exception 'Only a contacted enquiry can be turned into a lead.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_enquiries_guard_qualification on public.enquiries;
create trigger trg_enquiries_guard_qualification before insert or update on public.enquiries
  for each row execute function public.guard_enquiry_qualification();


-- 4. Who is told about an assignee's request ----------------------------------------
-- Active people whose enquiries.review_unqualified scope covers the
-- assignee's department (the rule review_enquiry_unqualified() enforces).
-- The owner role holds every permission implicitly, so it is only told when
-- nobody holds an explicit grant there; it can still review at any time.

create or replace function public.enquiry_unqualified_reviewers(p_assignee uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  with a as (select public.profile_department(p_assignee) as dept),
  covering as (
    select p.id, r.is_owner
    from public.profiles p
    join public.roles r on r.key = p.role
    cross join a
    cross join lateral (select public.user_scope(p.id, 'enquiries.review_unqualified') as s) sc
    where p.status = 'active'
      and (sc.s >= public.scope_rank('all')
           or (sc.s >= public.scope_rank('branch') and public.department_branch(p.department_code) = public.department_branch(a.dept))
           or (sc.s >= public.scope_rank('department') and p.department_code = a.dept))
  )
  select id from covering
  where not is_owner or not exists (select 1 from covering where not is_owner);
$$;
revoke execute on function public.enquiry_unqualified_reviewers(uuid) from public, anon, authenticated;

create or replace function public.unqualified_reason_label(p_reason text) returns text
language sql immutable as $$
  select case p_reason
    when 'wrong_number'  then 'Wrong number'
    when 'unreachable'   then 'Can''t be contacted'
    when 'fake_info'     then 'Fake information'
    when 'just_browsing' then 'Just browsing'
    when 'duplicate'     then 'Duplicate'
    else 'Other' end;
$$;


-- 5. Mark unqualified (the assignee) -------------------------------------------------

create or replace function public.mark_enquiry_unqualified(p_enquiry uuid, p_reason text, p_note text)
returns public.enquiries
language plpgsql security definer set search_path = public as $$
declare
  e public.enquiries;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_reason is null or p_reason not in ('wrong_number', 'unreachable', 'fake_info', 'just_browsing', 'duplicate', 'other') then
    raise exception 'Choose why the enquiry is unqualified.' using errcode = '22023';
  end if;
  if length(coalesce(v_note, '')) < 10 then
    raise exception 'Describe what happened in at least 10 characters.' using errcode = '22023';
  end if;

  select * into e from public.enquiries where id = p_enquiry for update;
  if not found then
    raise exception 'Enquiry not found.' using errcode = 'P0002';
  end if;
  if e.assigned_to is distinct from auth.uid() or not public.has_permission('enquiries.view') then
    raise exception 'Only the salesperson it''s assigned to can mark it unqualified.' using errcode = '42501';
  end if;
  if e.status = 'pending' then
    raise exception 'Mark the enquiry as contacted first.' using errcode = '22023';
  end if;
  if e.status <> 'accepted' then
    raise exception 'This enquiry can no longer be marked unqualified.' using errcode = '22023';
  end if;

  perform set_config('psm.enquiry_review', 'on', true);
  update public.enquiries
     set status = 'unqualified_pending',
         unqualified_reason = p_reason, unqualified_note = v_note,
         unqualified_requested_by = auth.uid(), unqualified_requested_at = now(),
         unqualified_reviewed_by = null, unqualified_reviewed_at = null, unqualified_review_note = null
   where id = e.id
  returning * into e;
  perform set_config('psm.enquiry_review', 'off', true);

  insert into public.notifications (recipient_id, type, title, body, related_enquiry_id)
  select r, 'enquiry_unqualified_requested', 'Unqualified enquiry to review',
         e.name || ' (' || e.enquiry_no || ') · ' || public.unqualified_reason_label(p_reason), e.id
  from public.enquiry_unqualified_reviewers(e.assigned_to) r
  where r <> auth.uid();

  insert into public.audit_logs (action, target_table, target_id, performed_by, new_value)
  values ('enquiry_unqualified_requested', 'enquiries', e.id, auth.uid(),
          jsonb_build_object('reason', p_reason, 'note', v_note));
  return e;
end;
$$;


-- 6. Review (an admin) ------------------------------------------------------------------

create or replace function public.review_enquiry_unqualified(p_enquiry uuid, p_approve boolean, p_note text default null)
returns public.enquiries
language plpgsql security definer set search_path = public as $$
declare
  e public.enquiries;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_requester uuid;
begin
  if p_approve is null then
    raise exception 'Approve or reject.' using errcode = '22023';
  end if;

  select * into e from public.enquiries where id = p_enquiry for update;
  if not found then
    raise exception 'Enquiry not found.' using errcode = 'P0002';
  end if;
  if not public.person_in_scope((select public.my_scope('enquiries.review_unqualified')), e.assigned_to,
                                public.profile_department(e.assigned_to)) then
    raise exception 'You can''t review this enquiry.' using errcode = '42501';
  end if;
  if e.status <> 'unqualified_pending' then
    raise exception 'This enquiry isn''t waiting for review any more.' using errcode = '22023';
  end if;
  v_requester := coalesce(e.unqualified_requested_by, e.assigned_to);
  if v_requester = auth.uid() then
    raise exception 'You can''t review your own request.' using errcode = '42501';
  end if;
  if not p_approve and length(coalesce(v_note, '')) < 3 then
    raise exception 'Tell the salesperson why it is a real customer.' using errcode = '22023';
  end if;

  perform set_config('psm.enquiry_review', 'on', true);
  update public.enquiries
     set status = case when p_approve then 'unqualified' else 'accepted' end::public.enquiry_status,
         unqualified_reviewed_by = auth.uid(), unqualified_reviewed_at = now(), unqualified_review_note = v_note
   where id = e.id
  returning * into e;
  perform set_config('psm.enquiry_review', 'off', true);

  insert into public.notifications (recipient_id, type, title, body, related_enquiry_id)
  values (v_requester, 'enquiry_unqualified_reviewed',
          case when p_approve then 'Unqualified enquiry approved'
               else 'Not unqualified: keep working this enquiry' end,
          e.name || ' (' || e.enquiry_no || ')' || coalesce(' · ' || v_note, ''), e.id);

  insert into public.audit_logs (action, target_table, target_id, performed_by, new_value)
  values (case when p_approve then 'enquiry_unqualified_approved' else 'enquiry_unqualified_rejected' end,
          'enquiries', e.id, auth.uid(),
          jsonb_build_object('reason', e.unqualified_reason, 'note', v_note, 'requested_by', v_requester));
  return e;
end;
$$;

grant execute on function public.mark_enquiry_unqualified(uuid, text, text) to authenticated;
grant execute on function public.review_enquiry_unqualified(uuid, boolean, text) to authenticated;
