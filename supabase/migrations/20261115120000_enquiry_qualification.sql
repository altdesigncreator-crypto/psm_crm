-- =============================================================================
-- ENQUIRY QUALIFICATION — Contacted, then Turn to Lead or Unqualified
-- =============================================================================
-- The salesperson works an enquiry through these states:
--
--   pending ──Contacted──▶ accepted ──Turn to Lead──▶ completed  (lead created)
--                             │
--                             └──Unqualified──▶ unqualified_pending
--                                                 │ admin approves ▶ unqualified
--                                                 └ admin rejects  ▶ accepted
--                                                   (back to the same person,
--                                                    with the admin's reason)
--
-- 'accepted' keeps its stored name; the app now calls it "Contacted".
--
-- Moving into or out of the two unqualified states happens only through
-- mark_enquiry_unqualified() and review_enquiry_unqualified(). A guard
-- trigger refuses those changes, and edits to the unqualified_* columns,
-- from anywhere else. It also lets an enquiry become 'completed' only from
-- 'accepted', so an enquiry under review can't be turned into a lead.
--
-- Who:
--   mark    the enquiry's assignee (as for Contacted), once it's contacted
--   review  enquiries.review_unqualified (new): Admin for their department,
--           Super Admin everywhere. Nobody reviews their own request.
--
-- Requires 20261115115900_enquiry_qualification_enums.sql.
-- Mirrors database/crm.sql §25. Idempotent.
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
