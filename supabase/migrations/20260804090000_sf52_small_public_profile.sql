-- SF-52: signed-out visitors may read only the small public profile.
--
-- Row policies and signed-in permissions are unchanged. Column permissions
-- cover the Data API, GraphQL and Realtime alike, and any column added later
-- stays hidden from signed-out visitors until it is granted here by name.
revoke all on public.profiles from public, anon;

grant select (id, name, avatar_path, instruments, genres, scene)
  on public.profiles to anon;

-- Hosted projects can hold permissions this migration did not create (default
-- privileges, another grantor, an inherited role). Check what anon can really
-- do, and fail the whole migration unless it is exactly the grant above.
do $$
declare
  expected constant text[] :=
    array['avatar_path', 'genres', 'id', 'instruments', 'name', 'scene'];
  readable text[];
  extra text[];
begin
  select coalesce(array_agg(a.attname::text order by a.attname::text collate "C"), '{}')
    into readable
  from pg_catalog.pg_attribute a
  where a.attrelid = 'public.profiles'::regclass
    and not a.attisdropped
    and has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT');

  if readable is distinct from expected then
    raise exception 'anon can read profiles columns %, expected %', readable, expected;
  end if;

  select array_agg(p.privilege)
    into extra
  from (
    select t.privilege
    from unnest(
      array['SELECT', 'DELETE', 'TRUNCATE', 'TRIGGER']
      -- MAINTAIN exists only from Postgres 17.
      || case when current_setting('server_version_num')::integer >= 170000
           then array['MAINTAIN'] else '{}'::text[] end
    ) as t(privilege)
    where has_table_privilege('anon', 'public.profiles', t.privilege)
    union all
    -- True for a table-wide permission or one on any single column.
    select c.privilege
    from unnest(array['INSERT', 'UPDATE', 'REFERENCES', 'SELECT WITH GRANT OPTION'])
      as c(privilege)
    where has_any_column_privilege('anon', 'public.profiles', c.privilege)
  ) p;

  if extra is not null then
    raise exception 'anon still holds % on profiles', extra;
  end if;
end
$$;
