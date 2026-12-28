-- Performance ratings are out of 10 (were out of 5). Existing ratings are doubled, once: safe to run again.
do $$ begin
  if exists (select 1 from pg_constraint where conrelid = 'public.reviews'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%<= 5%') then
    alter table reviews drop constraint reviews_rating_check;
    update reviews set rating = rating * 2;
    alter table reviews add constraint reviews_rating_check check (rating between 1 and 10);
  end if;
end $$;
