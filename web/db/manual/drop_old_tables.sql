-- Remove the old single-row store (erp_state + its history) from the TEST project.
-- Run ONLY after: 001_schema.sql applied, migrate-to-tables.mjs verified, and the app signs in on the new tables.
-- The old data is not lost: the full export is in C:\Users\ganga\arundhati-backups\.
-- Never run on the live project until the owner says so.
drop trigger  if exists erp_state_snapshot on public.erp_state;
drop function if exists public.erp_state_snapshot();
drop table    if exists public.erp_state_history;
drop table    if exists public.erp_state;
