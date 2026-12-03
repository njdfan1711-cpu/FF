-- =====================================================================
-- 09: Profile photos (and a safe way for GMs to rename their own team)
-- Run AFTER 01. Safe to run more than once.
-- =====================================================================
alter table profiles add column if not exists avatar_url text;

-- Photos live in a public "avatars" bucket; each person can only write inside their own folder.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = 2097152,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists avatars_read   on storage.objects;
drop policy if exists avatars_insert on storage.objects;
drop policy if exists avatars_update on storage.objects;
drop policy if exists avatars_delete on storage.objects;
create policy avatars_read   on storage.objects for select using (bucket_id = 'avatars');
create policy avatars_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create policy avatars_update on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create policy avatars_delete on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- GMs rename their own team at any time (the commissioner can still rename anyone's)
create or replace function rename_team(p_team uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare v_league uuid; v_owner uuid;
begin
  select league_id, owner_id into v_league, v_owner from teams where id = p_team;
  if v_league is null then raise exception 'Team not found'; end if;
  if v_owner <> auth.uid() and not is_commissioner(v_league) then raise exception 'You can only rename your own team'; end if;
  if length(btrim(coalesce(p_name, ''))) < 1 or length(btrim(p_name)) > 40 then
    raise exception 'A team name needs 1 to 40 characters';
  end if;
  update teams set name = btrim(p_name) where id = p_team;
end $$;
revoke all on function rename_team(uuid, text) from public, anon;
grant execute on function rename_team(uuid, text) to authenticated;

notify pgrst, 'reload schema';
