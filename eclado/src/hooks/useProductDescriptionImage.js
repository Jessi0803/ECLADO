import { useEffect, useState } from 'react';
import { PRODUCT_DESCRIPTION_IMAGE_BUCKET } from '../services/catalogData.js';
import { supabase } from '../services/supabase.js';

export default function useProductDescriptionImage({ storagePath, pendingFile } = {}, viewer, priority) {
  const [image, setImage] = useState(null);

  useEffect(() => {
    setImage(null);
    if (!storagePath && !pendingFile) return undefined;
    const controller = new AbortController();
    let url;

    async function load() {
      const data = pendingFile || (await supabase.storage.from(PRODUCT_DESCRIPTION_IMAGE_BUCKET)
        .download(storagePath, {}, { cache: 'no-store', signal: controller.signal, priority })).data;
      if (!data || controller.signal.aborted) return;
      url = URL.createObjectURL(data);
      setImage({ storagePath, pendingFile, viewer, url });
    }

    load();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [storagePath, pendingFile, viewer, priority]);

  return image && image.storagePath === storagePath && image.pendingFile === pendingFile && image.viewer === viewer
    ? image.url
    : null;
}
