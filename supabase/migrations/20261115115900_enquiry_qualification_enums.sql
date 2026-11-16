-- Enum values for the enquiry qualification flow
-- (20261115120000_enquiry_qualification.sql).
--
-- In their own migration because Postgres won't let a transaction use an
-- enum value it added itself, and the next migration's constraints and
-- functions do.
--
--   enquiry_status
--     unqualified_pending  the salesperson marked it unqualified; an admin
--                          has to confirm
--     unqualified          an admin confirmed it isn't a real prospect
--
--   notification_type
--     enquiry_unqualified_requested  to the reviewers: one is waiting
--     enquiry_unqualified_reviewed   to the salesperson: approved or rejected
--
-- Mirrors database/crm.sql §1. Idempotent.

alter type public.enquiry_status add value if not exists 'unqualified_pending' after 'accepted';
alter type public.enquiry_status add value if not exists 'unqualified' after 'unqualified_pending';

alter type public.notification_type add value if not exists 'enquiry_unqualified_requested';
alter type public.notification_type add value if not exists 'enquiry_unqualified_reviewed';
