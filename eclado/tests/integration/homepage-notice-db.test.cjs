const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

test('homepage notice visibility, image upload permissions and versioned saves', { skip: !process.env.PGLITE_MODULE }, async () => {
  const { PGlite } = require(process.env.PGLITE_MODULE);
  const db = new PGlite();
  const owner = '11111111-1111-1111-1111-111111111111';
  const other = '22222222-2222-2222-2222-222222222222';
  const first = `${owner}/11111111-1111-1111-1111-111111111111.webp`;
  const second = `${owner}/22222222-2222-2222-2222-222222222222.jpg`;
  const foreignImage = `${other}/11111111-1111-1111-1111-111111111111.webp`;
  const insertImage = path => db.query("insert into storage.objects values ('homepage-notice-images', $1)", [path]);
  const save = async values => (await db.query('select public.save_homepage_notice($1,$2,$3,$4,$5,$6) as notice', values)).rows[0].notice;
  const read = async () => (await db.query('select enabled,title,content,button_text,image_paths,version from public.homepage_notice')).rows;
  const code = expected => error => error.code === expected;

  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create schema storage;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('test.user_id', true), '')::uuid;
      $$;
      create function public.has_backoffice_permission(permission text) returns boolean language sql stable as $$
        select permission = 'notifications.send' and current_setting('test.notifications_send', true) = 'true';
      $$;
      revoke all on function public.has_backoffice_permission(text) from public;
      grant execute on function public.has_backoffice_permission(text) to authenticated;
      create table storage.buckets (id text primary key, name text, public boolean, file_size_limit int, allowed_mime_types text[]);
      create table storage.objects (bucket_id text references storage.buckets(id), name text, primary key (bucket_id, name));
      alter table storage.objects enable row level security;
      grant usage on schema auth, storage to anon, authenticated;
      grant select, insert, update, delete on storage.objects to anon, authenticated;
    `);
    const migration = readFileSync(join(__dirname, '../../supabase-homepage-notice.sql'), 'utf8');
    await db.exec(migration);
    await insertImage(foreignImage);

    const draft = [false, '  新品上市  ', ' 本週優惠\n來看看 ', '  馬上選購  ', [second, first], 0];
    await db.exec('set role anon');
    assert.deepEqual(await read(), []);
    await assert.rejects(save(draft), code('42501'));
    await assert.rejects(insertImage(first), code('42501'));

    await db.exec(`set role authenticated; set test.user_id = '${owner}'; set test.notifications_send = 'false';`);
    assert.deepEqual(await read(), []);
    await assert.rejects(save(draft), code('42501'));
    await assert.rejects(insertImage(first), code('42501'));

    await db.exec("set test.notifications_send = 'true'");
    assert.equal((await read())[0].version, 0);
    await assert.rejects(db.query("update public.homepage_notice set title = 'bypass'"), code('42501'));
    await assert.rejects(insertImage(`${other}/22222222-2222-2222-2222-222222222222.jpg`), code('42501'));
    await assert.rejects(insertImage(`${owner}/11111111-1111-1111-1111-111111111111.svg`), code('42501'));
    await assert.rejects(save(draft), code('22023'));
    await insertImage(first);
    await insertImage(second);
    const stored = await save(draft);
    assert.deepEqual(stored, { enabled: false, title: '新品上市', content: '本週優惠\n來看看',
      button_text: '馬上選購', image_paths: [second, first], version: 1 });
    assert.deepEqual(await save(draft), stored);
    for (const values of [
      [true, '', ' \t\n ', '', [], 1],
      [true, '過長'.repeat(41), '', '', [], 1],
      [true, '', '', '', Array(6).fill(first), 1],
      [true, '', '', '', [first, first], 1],
      [true, '', '', '', [foreignImage], 1],
      [true, '', '', '', [`${owner}/33333333-3333-3333-3333-333333333333.webp`], 1],
    ]) await assert.rejects(save(values), code('22023'));
    await assert.rejects(save([true, '', '', '', [first], 0]), code('40001'));
    assert.deepEqual(await read(), [stored]);

    await db.exec('set role anon');
    assert.deepEqual(await read(), []);
    await db.exec(`set role authenticated; set test.user_id = '${other}';`);
    const published = await save([true, '', '', '', [first, second], 1]);
    assert.deepEqual(published.image_paths, [first, second]);
    assert.equal(published.version, 2);
    await db.exec('set role anon');
    assert.deepEqual(await read(), [published]);

    await db.exec('reset role');
    await db.exec(migration);
    await db.exec('set role anon');
    assert.deepEqual(await read(), [published]);
    await db.exec('set role authenticated');
    await save([false, '', '', '', [], 2]);
    await db.exec('set role anon');
    assert.deepEqual(await read(), []);

    await db.exec(`set role authenticated; set test.user_id = '${owner}';`);
    await save([true, '既有公告', '共用內文', '查看商品', [second, first], 3]);
    await db.exec('reset role');
    const slidesMigration = readFileSync(join(__dirname, '../../supabase-homepage-notice-slides.sql'), 'utf8');
    await db.exec(slidesMigration);

    const slide = (fields = {}) => ({ image_path: null, title: '', content: '', button_text: '', ...fields });
    const saveSlides = async (enabled, slides, version) => (await db.query(
      'select public.save_homepage_notice_slides($1,$2::jsonb,$3) as notice', [enabled, JSON.stringify(slides), version],
    )).rows[0].notice;
    const readSlides = async () => (await db.query('select enabled,slides,version from public.homepage_notice')).rows;
    await db.exec('set role anon');
    assert.deepEqual(await readSlides(), [{
      enabled: true, version: 4,
      slides: [second, first].map(image_path => slide({
        image_path, title: '既有公告', content: '共用內文', button_text: '查看商品',
      })),
    }]);
    await assert.rejects(saveSlides(false, [], 4), code('42501'));

    const newSlides = [
      slide({ image_path: first }),
      slide({ title: '第二組文字', content: '  會員優惠  ', button_text: '前往選購' }),
      slide({ image_path: second, title: '第三組圖片' }),
      slide({ image_path: first, title: '同一張圖片的複本' }),
    ];
    await db.exec("set role authenticated; set test.notifications_send = 'false'");
    await assert.rejects(saveSlides(true, newSlides, 4), code('42501'));
    await db.exec("set test.notifications_send = 'true'");
    await assert.rejects(save([false, '', '', '', [], 4]), code('42883'));
    for (const invalid of [
      [], {}, [slide()], [slide({ title: '過長'.repeat(41) })], [slide({ title: true })],
      Array(6).fill(newSlides[0]), [slide({ image_path: foreignImage })],
      [slide({ image_path: `${owner}/33333333-3333-3333-3333-333333333333.webp` })],
    ]) await assert.rejects(saveSlides(true, invalid, 4), code('22023'));

    // A different authorized editor can reorder images already saved by the original uploader.
    await db.exec(`set test.user_id = '${other}'`);
    const grouped = await saveSlides(true, newSlides, 4);
    assert.deepEqual(grouped, { enabled: true, version: 5, slides: [
      newSlides[0], { ...newSlides[1], content: '會員優惠' }, newSlides[2], newSlides[3],
    ] });
    assert.deepEqual(await saveSlides(true, newSlides, 4), grouped);
    await assert.rejects(saveSlides(true, [newSlides[0]], 4), code('40001'));
    await db.exec('reset role');
    await db.exec(slidesMigration);
    const buttonLinksMigration = readFileSync(join(__dirname, '../../supabase-homepage-notice-button-links.sql'), 'utf8');
    await db.exec(buttonLinksMigration);
    await db.exec('set role anon');
    assert.deepEqual(await readSlides(), [grouped]);
    await assert.rejects(saveSlides(true, [newSlides[0]], 5), code('42501'));
    await db.exec('set role authenticated');
    for (const button_href of ['https://outside.example/', '//outside.example/', '/\\outside.example/',
      '/%2foutside.example/', '/about/%2e%2e//outside.example', 'javascript:alert(1)', '/bad path', 32]) {
      await assert.rejects(saveSlides(true, [{ ...newSlides[1], button_href }], 5), code('22023'));
    }
    const linked = await saveSlides(true, [
      { ...newSlides[0], button_href: '' },
      { ...newSlides[1], button_href: '  /products/peptide-fixed-url?from=notice#details  ' },
      { ...newSlides[2], button_href: '/courses#faculty' },
    ], 5);
    assert.deepEqual(linked, { enabled: true, version: 6, slides: [
      newSlides[0],
      { ...grouped.slides[1], button_href: '/products/peptide-fixed-url?from=notice#details' },
      { ...newSlides[2], button_href: '/courses#faculty' },
    ] });
    const disabled = await saveSlides(false, [], 6);
    assert.deepEqual(disabled, { enabled: false, version: 7, slides: [] });
    await db.exec('set role anon');
    assert.deepEqual(await readSlides(), []);
  } finally {
    await db.close();
  }
});
