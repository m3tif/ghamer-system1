-- 073: a store on its own sub-domain (name.rmz.gg, name.madad-int.com, …) used to be keyed by the shared domain
-- ("rmz.gg"), so every other store on that platform looked like the same store. New links are now keyed by their
-- own sub-domain (code change in normalizeStoreUrl); this re-keys the links saved before, the same way.
-- The usual same-site prefixes (www, shop, store, m, ar, en, app, web, mobile) keep the shared key.
-- Backup first; only keys change, no link, client or identifier is deleted. Safe to run more than once.

create schema if not exists backup_20261205;

create table if not exists backup_20261205.client_stores_keys as
  select s.* from client_stores s where false;
create table if not exists backup_20261205.client_identifiers_store as
  select ci.* from client_identifiers ci where false;

drop table if exists _rekey;
create temp table _rekey as
select s.id, s.client_id, s.url_key as old_key, x.host as new_key
  from client_stores s
  cross join lateral (select lower(substring(s.url_raw from '^(?:[a-zA-Z][a-zA-Z0-9+.-]*://)?(?:www\.)?([^/?#:@\s]+)')) host) x
 where x.host is not null
   and x.host <> s.url_key
   and x.host like '%.' || s.url_key
   and left(x.host, length(x.host) - length(s.url_key) - 1) not in ('www','shop','store','m','ar','en','app','web','mobile');

insert into backup_20261205.client_stores_keys
  select s.* from client_stores s join _rekey r on r.id = s.id
   where not exists (select 1 from backup_20261205.client_stores_keys b where b.id = s.id);
insert into backup_20261205.client_identifiers_store
  select ci.* from client_identifiers ci
   where ci.kind = 'store' and exists (select 1 from _rekey r where r.client_id = ci.client_id and r.old_key = ci.value)
     and not exists (select 1 from backup_20261205.client_identifiers_store b where b.id = ci.id);

update client_stores s set url_key = r.new_key from _rekey r where r.id = s.id;

-- the client's store identifier follows its link: re-point the old one (if no link still uses the old key) …
update client_identifiers ci
   set value = (select min(r.new_key) from _rekey r where r.client_id = ci.client_id and r.old_key = ci.value)
 where ci.kind = 'store'
   and exists (select 1 from _rekey r where r.client_id = ci.client_id and r.old_key = ci.value)
   and not exists (select 1 from client_stores s where s.client_id = ci.client_id and s.url_key = ci.value);

-- … and add one for any other re-keyed link of the same client
insert into client_identifiers(client_id, kind, value, label)
select distinct r.client_id, 'store', r.new_key, 'store'
  from _rekey r
 where not exists (select 1 from client_identifiers ci where ci.client_id = r.client_id and ci.kind = 'store' and ci.value = r.new_key);

drop table _rekey;
revoke all on schema backup_20261205 from public;
-- no function is created or changed here, so the privilege block is not needed
