import React, { useEffect, useRef, useState } from 'react';
import useProductDescriptionImage from '../../hooks/useProductDescriptionImage.js';
import './ProductDescriptionImages.css';

function DescriptionSlice({ image, alt, viewer, defer, priority }) {
  const placeholder = useRef(null);
  const [inRange, setInRange] = useState(false);
  const url = useProductDescriptionImage(!defer || inRange ? image : undefined, viewer, priority);

  useEffect(() => {
    if (!defer || inRange) return;
    if (!window.IntersectionObserver) {
      setInRange(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setInRange(true);
    }, { rootMargin: '1000px' });
    observer.observe(placeholder.current);
    return () => observer.disconnect();
  }, [defer, inRange]);

  return url ? (
    <img src={url} alt={alt} width={image.width} height={image.height} decoding="async" />
  ) : (
    <div ref={placeholder} aria-hidden="true" style={{ aspectRatio: image.width && image.height ? `${image.width} / ${image.height}` : undefined }} />
  );
}

export default function ProductDescriptionImages({ images, name, viewer, defer = false }) {
  const legacy = images.length === 1 && images[0].legacy;
  return (
    <div className="product-description-images" style={legacy ? { maxWidth: images[0].width } : undefined}>
      {images.map((image, index) => (
        <DescriptionSlice key={image.storagePath || image.id} image={image} viewer={viewer}
          defer={defer && index > 0} priority={defer && index === 0 ? 'low' : undefined}
          alt={legacy ? `${name} 商品介紹長圖` : `${name} 商品介紹 ${index + 1}`} />
      ))}
    </div>
  );
}
