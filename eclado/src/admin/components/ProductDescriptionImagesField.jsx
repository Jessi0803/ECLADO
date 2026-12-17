import React, { useRef, useState } from 'react';
import ProductDescriptionImages from '../../components/product/ProductDescriptionImages.jsx';
import useProductDescriptionImage from '../../hooks/useProductDescriptionImage.js';
import './ProductDescriptionImagesField.css';

function DescriptionThumbnail({ image }) {
  const url = useProductDescriptionImage(image);
  return <div className="admin-description-thumbnail">{url && <img src={url} alt="" decoding="async" />}</div>;
}

export default function ProductDescriptionImagesField({ images, name, disabled, labelStyle, inputStyle, onChoose, onChange }) {
  const dialog = useRef(null);
  const previewButton = useRef(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  function move(index, nextIndex) {
    const reordered = [...images];
    [reordered[index], reordered[nextIndex]] = [reordered[nextIndex], reordered[index]];
    onChange(reordered);
  }

  function openPreview() {
    dialog.current.showModal();
    dialog.current.scrollTop = 0;
    setPreviewOpen(true);
  }

  return (
    <div>
      <label htmlFor="productDescriptionImages" style={labelStyle}>商品介紹圖片（選填）</label>
      <input id="productDescriptionImages" type="file" multiple accept="image/jpeg,image/png,image/webp"
        onChange={onChoose} disabled={disabled} aria-describedby="productDescriptionImagesHelp"
        style={{ ...inputStyle, cursor: 'pointer' }} />
      <p id="productDescriptionImagesHelp" style={{ fontSize: 11, color: 'var(--mid)', marginTop: 6 }}>
        可選多張 JPG、PNG、WebP，每張上限 5 MB。商品頁會依序等寬顯示。
      </p>
      {images.length > 0 && (
        <>
          <ul className="admin-description-image-list" aria-label="商品介紹圖片順序">
            {images.map((image, index) => (
              <li key={image.storagePath || image.id}>
                <DescriptionThumbnail image={image} />
                <span>{image.originalName || `圖片 ${index + 1}`}</span>
                <div className="admin-description-image-actions">
                  <button type="button" aria-label={`商品介紹圖片 ${index + 1} 上移`}
                    onClick={() => move(index, index - 1)} disabled={disabled || index === 0}>↑</button>
                  <button type="button" aria-label={`商品介紹圖片 ${index + 1} 下移`}
                    onClick={() => move(index, index + 1)} disabled={disabled || index === images.length - 1}>↓</button>
                  <button type="button" aria-label={`移除商品介紹圖片 ${index + 1}`} disabled={disabled}
                    onClick={() => onChange(images.filter((_, position) => position !== index))}>移除</button>
                </div>
              </li>
            ))}
          </ul>
          <button type="button" ref={previewButton} className="admin-secondary-btn" disabled={disabled} onClick={openPreview}>
            預覽商品介紹
          </button>
        </>
      )}
      <dialog ref={dialog} className="admin-description-preview" aria-labelledby="productDescriptionPreviewTitle"
        onClose={() => { setPreviewOpen(false); previewButton.current?.focus({ preventScroll: true }); }}>
        <header className="admin-description-preview-header">
          <h2 id="productDescriptionPreviewTitle">商品介紹預覽</h2>
          <button type="button" className="admin-secondary-btn" onClick={() => dialog.current.close()}>關閉</button>
        </header>
        {previewOpen && (
          <div className="product-detail-content admin-description-preview-content">
            <ProductDescriptionImages images={images} name={name} />
          </div>
        )}
      </dialog>
    </div>
  );
}
