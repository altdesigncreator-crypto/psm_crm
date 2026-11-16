-- =============================================================================
-- Remove the PSM Map feature.
--
-- The CRM no longer ships the PSM Map tab (map canvas, parcel snapshot,
-- map pins). This drops what it owned in the database:
--   * public.map_pins   — staff map annotations. Dropping the table also
--                          drops its RLS policies, its index and its
--                          membership of the supabase_realtime publication.
--   * map.manage        — the permission that let Boss/Super Admin edit or
--                          delete anyone's pin; removed from the catalog, from
--                          every role's grants and from the role templates.
--
-- Nothing else references either: no foreign keys point at map_pins and no
-- function body mentions it or the permission (checked before writing this).
-- =============================================================================

drop table if exists public.map_pins;

delete from public.role_permissions where permission_key = 'map.manage';

update public.role_defaults
   set grants = grants - 'map.manage'
 where grants ? 'map.manage';

delete from public.permissions where key = 'map.manage';
