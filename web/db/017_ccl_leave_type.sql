-- Compensatory Casual Leave (CCL): no fixed quota. Run once in Supabase -> SQL Editor before this version goes live.
insert into leave_types values ('CCL','Compensatory Casual Leave',null) on conflict (code) do nothing;
