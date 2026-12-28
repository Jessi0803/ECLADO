import React, { useEffect, useState } from 'react';
import { fetchHomepageNotice, homepageNoticeImageUrl } from '../../services/homepageNotice.js';
import HomepageNoticeDialog from './HomepageNoticeDialog.jsx';

const seenKey = 'eclado:homepage-notice-version';
let seenVersion;

function markIfUnseen(version) {
  const value = String(version);
  if (seenVersion === value) return false;
  seenVersion = value;
  try {
    if (sessionStorage.getItem(seenKey) === value) return false;
    sessionStorage.setItem(seenKey, value);
  } catch {
    // When browser storage is unavailable, keep the current page's memory.
  }
  return true;
}

export default function HomepageNotice({ onShop }) {
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const { data, error } = await fetchHomepageNotice({ publishedOnly: true, signal: controller.signal });
      if (!controller.signal.aborted && !error && data?.enabled && data.slides?.length && markIfUnseen(data.version)) setNotice(data);
    }
    load();
    return () => controller.abort();
  }, []);

  if (!notice) return null;
  return <HomepageNoticeDialog slides={notice.slides.map(slide => ({
    ...slide, imageUrl: slide.image_path ? homepageNoticeImageUrl(slide.image_path) : undefined,
  }))} onDismiss={() => setNotice(null)} onAction={onShop} />;
}
