import { useEffect, useState } from 'react';
import { PRODUCT_DESCRIPTION_IMAGE_BUCKET } from '../services/catalogData.js';
import { supabase } from '../services/supabase.js';

export default function useProductDescriptionImage(storagePath, viewer) {
  const [image, setImage] = useState(null);

  useEffect(() => {
    setImage(null);
    if (!storagePath) return undefined;
    const controller = new AbortController();
    let url;

    async function load() {
      const { data } = await supabase.storage.from(PRODUCT_DESCRIPTION_IMAGE_BUCKET)
        .download(storagePath, {}, { cache: 'no-store', signal: controller.signal });
      if (!data || controller.signal.aborted) return;
      url = URL.createObjectURL(data);
      setImage({ storagePath, viewer, url });
    }

    load();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [storagePath, viewer]);

  return storagePath && image?.storagePath === storagePath && image.viewer === viewer ? image.url : null;
}
