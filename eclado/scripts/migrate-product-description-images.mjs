#!/usr/bin/env node

import process from 'node:process';
import { createClient } from '@supabase/supabase-js';

// Pause catalog edits, apply supabase-product-description-image-access.sql,
// run --copy, deploy the storefront, then run --apply to retire the public
// originals. Verify member access before resuming catalog edits.
const args = process.argv.slice(2);
if (args.some(arg => !['--copy', '--apply'].includes(arg)) || args.length > 1) {
  throw new Error('Usage: node scripts/migrate-product-description-images.mjs [--copy | --apply]');
}
const copyFiles = args.length === 1;
const apply = args.includes('--apply');
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for the intended project.');
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const source = supabase.storage.from('product-images');
const destinationName = 'product-description-images';
const destination = supabase.storage.from(destinationName);
const pageSize = 100;

function requireData({ data, error }, action) {
  if (error) throw new Error(`${action}: ${error.message}`);
  return data;
}

async function hasFile(bucket, path) {
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  const entries = requireData(await bucket.list(path.slice(0, slash), { search: name }), `Check object ${path}`);
  return entries.some(entry => entry.name === name);
}

async function readFile(bucket, path) {
  const file = requireData(await bucket.download(path, {}, { cache: 'no-store' }), `Read object ${path}`);
  return { file, bytes: Buffer.from(await file.arrayBuffer()) };
}

async function moveDescriptionImages() {
  const bucket = requireData(await supabase.storage.getBucket(destinationName), 'Check destination bucket');
  if (bucket.public !== false) throw new Error('The destination bucket must be private.');

  const pathsToRemove = [];
  let lastId = 0;
  let alreadyMoved = 0;
  for (;;) {
    const rows = requireData(await supabase.from('products')
      .select('id, asset_key, description_image')
      .not('description_image', 'is', null).gt('id', lastId).order('id').limit(pageSize), 'List description images');
    if (rows.length === 0) break;

    const images = rows.flatMap(({ id, asset_key, description_image }) => (
      (Array.isArray(description_image) ? description_image : [description_image])
        .map(image => ({ id, asset_key, path: image.storage_path }))
    ));
    for (const product of images) {
      const { path } = product;
      if (!/^products\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp)$/.test(path)
        || path.split('/')[1] !== product.asset_key) {
        throw new Error(`Invalid image path for product ${product.id}`);
      }

      const [hasSource, hasDestination] = await Promise.all([hasFile(source, path), hasFile(destination, path)]);
      if (!hasSource) {
        if (!hasDestination) throw new Error(`Product ${product.id} has no image in either bucket.`);
        alreadyMoved++;
        continue;
      }

      const galleryRows = requireData(await supabase.from('product_images')
        .select('id').eq('storage_path', path).limit(1), `Check gallery reference for product ${product.id}`);
      if (galleryRows.length) throw new Error(`Product ${product.id} shares its description image with a gallery.`);
      pathsToRemove.push(path);
      if (!copyFiles) continue;

      const original = await readFile(source, path);
      if (!hasDestination) {
        const contentType = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[path.split('.').at(-1)];
        requireData(await destination.upload(path, original.file, { contentType, cacheControl: '0' }), `Copy object ${path}`);
      }
      const copy = await readFile(destination, path);
      if (!original.bytes.equals(copy.bytes)) throw new Error(`Copy verification failed for ${path}`);
    }
    lastId = rows.at(-1).id;
  }

  // All copies must be verified before any public object is removed. Reruns
  // recognize a completed move and verify any copies left by an interruption.
  if (apply) {
    for (const path of pathsToRemove) {
      requireData(await source.remove([path]), `Remove public object ${path}`);
      if (await hasFile(source, path)) throw new Error(`Public object remains: ${path}`);
    }
  }
  console.log(JSON.stringify({
    project: new URL(SUPABASE_URL).hostname,
    mode: apply ? 'apply' : copyFiles ? 'copy' : 'dry-run',
    moved: apply ? pathsToRemove.length : 0,
    pending: apply ? 0 : pathsToRemove.length,
    alreadyMoved,
  }, null, 2));
}

await moveDescriptionImages();
