-- Persist the classification of the 13 confirmed storefront trial packs.
-- This can be rerun after products have already been updated in the admin UI.
do $$
declare
  trial_pack_names constant text[] := array[
    '記憶修護霜（試用包）',
    '溫和增效潔面乳（試用包）',
    '精萃防曬（試用包）',
    '控油修護安瓶（試用包）',
    '光采素顏霜（試用包）',
    '呼吸安瓶（試用包）',
    '呼吸精華（試用包）',
    '記憶奇蹟活膚乳（試用包）',
    '記憶修護眼霜（試用包）',
    '淨痘修護霜（試用包）',
    '無油防曬霜（試用包）',
    '積雪草泥膜（試用包）',
    '記憶多肽精華-試用包（50入）'
  ];
  matched_count integer;
  distinct_count integer;
  updated_count integer;
begin
  with candidates as materialized (
    select id, name_zh
    from public.products
    where publication_status = 'active'
      and active is true
      and series = '試用包'
      and category in ('院線課程儀器（含試用包）', '試用包')
      and name_zh = any(trial_pack_names)
    for update
  ), updated as (
    update public.products as product
    set category = '試用包'
    from candidates
    where product.id = candidates.id
      and product.category = '院線課程儀器（含試用包）'
    returning product.id
  )
  select count(*), count(distinct name_zh), (select count(*) from updated)
  into matched_count, distinct_count, updated_count
  from candidates;

  if matched_count <> cardinality(trial_pack_names) or distinct_count <> cardinality(trial_pack_names) then
    raise exception 'Expected % distinct active trial packs, found % rows with % distinct names',
      cardinality(trial_pack_names), matched_count, distinct_count;
  end if;

  raise notice 'Confirmed % active trial packs and updated % categories', matched_count, updated_count;
end $$;
