-- The biometric late-punch policy, leave entitlement and biometric sync notices are staff matters, but were
-- addressed to "Everyone", so every student saw them on the Dashboard and Announcements pages.
-- Re-address them to 'staff' (All faculty / staff).
begin;
delete from announcement_audience
 where announcement_id in ('AN-mwvwq01h-8vxy', 'AN-mwvwq01h-cbly', 'AN-mwvwq01h-tnsn');
insert into announcement_audience (announcement_id, audience)
select a.id, 'staff'
  from announcements a
 where a.id in ('AN-mwvwq01h-8vxy', 'AN-mwvwq01h-cbly', 'AN-mwvwq01h-tnsn');
-- bump the data version so open browsers pick up the change
update settings set value = jsonb_build_object('n', coalesce((value->>'n')::int, 0) + 1) where key = 'version';
commit;
