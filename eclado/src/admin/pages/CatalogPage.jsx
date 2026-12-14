import React, { useEffect, useRef, useState } from 'react';
import { SERIES_LINKS, seriesDisplayName } from '../../app/navigation.js';
import { normalizeProductImageScale } from '../domain/mappers.js';
import usePanelHistory from '../hooks/usePanelHistory.js';
import useProductDescriptionImage from '../../hooks/useProductDescriptionImage.js';
import { PRICING_ROLES, PRICING_LABELS, LEGACY_PRICING_DEFAULTS, formatFold, parseFold } from '../../domain/memberPricing.js';
import { MEMBER_TIERS } from '../../domain/catalog.jsx';

const PRODUCT_CATEGORIES = ['清潔卸妝', '化妝水', '安瓶精華', '乳霜', '面膜', '防曬底妝', '其他', '院線課程儀器（含試用包）'];
const MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024;
const PRODUCT_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const PRODUCT_AUDIENCE_ROLES = ['consumer', 'pro', 'instructor', 'distributor', 'staff'];
const PRODUCT_AUDIENCE_REQUIRED = '請至少選擇一種可查看及購買的會員身分。';

export default function Catalog({ products, memberPricing = null, audienceScope = null, onSaveProduct, onArchiveProduct, onRestoreProduct, canManageProcurementCost = false }) {
  const [editing, setEditing] = useState(null); // product being edited (draft copy)
  const canSetAudience = audienceScope === 'all' || (audienceScope === 'event' && editing?.publicationStatus === 'event_only');
  const [listMode, setListMode] = useState('active');
  const [stockFilter, setStockFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const initialDraftRef = useRef('');
  const descriptionPreview = editing?.descriptionImage?.pendingFile ? editing.descriptionImage.url : null;
  const savedDescriptionPreview = useProductDescriptionImage(editing?.descriptionImage?.storagePath);
  const descriptionImageUrl = descriptionPreview || savedDescriptionPreview;
  useEffect(() => () => {
    if (descriptionPreview) URL.revokeObjectURL(descriptionPreview);
  }, [descriptionPreview]);
  const activeProducts = products.filter(p => p.publicationStatus === 'active');
  const eventProducts = products.filter(p => p.publicationStatus === 'event_only');
  const giftProducts = products.filter(p => p.publicationStatus === 'gift_only');
  const giftInventoryProducts = products.flatMap(product => (product.variants || [])
    .filter(variant => variant.active && variant.giftEnabled)
    .map(variant => ({
      ...product,
      sourceProduct: product,
      rowKey: `${product.id}-${variant.id}`,
      giftVariant: variant,
      size: variant.size,
      stock: variant.giftStock,
      minStock: variant.giftMinStock,
    })));
  const draftProducts = products.filter(p => p.publicationStatus === 'draft');
  const archivedProducts = products.filter(p => p.publicationStatus === 'archived');
  const productsByMode = {
    active: activeProducts,
    event_only: eventProducts,
    gift_only: giftProducts,
    gift_inventory: giftInventoryProducts,
    draft: draftProducts,
    archived: archivedProducts,
  };
  const baseProducts = productsByMode[listMode] || activeProducts;
  const getStockStatus = p => p.stock === 0 ? 'out' : p.stock <= p.minStock ? 'low' : 'ok';
  const stockFilteredProducts = stockFilter === 'all' ? baseProducts : baseProducts.filter(p => getStockStatus(p) === stockFilter);
  const normalizedSearchQuery = searchQuery.normalize('NFKC').trim().toLocaleLowerCase('en-US');
  const shownProducts = normalizedSearchQuery
    ? stockFilteredProducts.filter(p => [p.nameZh, p.name].some(name => (
      String(name || '').normalize('NFKC').toLocaleLowerCase('en-US').includes(normalizedSearchQuery)
    )))
    : stockFilteredProducts;
  const stockCounts = {
    all: baseProducts.length,
    ok: baseProducts.filter(p => getStockStatus(p) === 'ok').length,
    low: baseProducts.filter(p => getStockStatus(p) === 'low').length,
    out: baseProducts.filter(p => getStockStatus(p) === 'out').length,
  };
  const lowStock = [...activeProducts, ...eventProducts].filter(p => p.stock <= p.minStock);
  const lowGiftInventory = products.flatMap(product => (product.variants || [])
    .filter(variant => variant.active && variant.giftEnabled && variant.giftStock <= variant.giftMinStock)
    .map(variant => ({ product, variant })));
  const hasUnsavedChanges = !!editing && JSON.stringify(editing) !== initialDraftRef.current;
  const closeEditing = usePanelHistory(!!editing, () => setEditing(null), {
    shouldConfirm: hasUnsavedChanges,
    confirmMessage: '尚有未儲存的商品變更，確定離開嗎？',
  });

  const lbl = { fontSize: 11, letterSpacing: '0.1em', color: 'var(--mid)', textTransform: 'uppercase', display: 'block', marginBottom: 6 };
  const inp = { width: '100%', border: 'none', borderBottom: '1px solid var(--border)', padding: '8px 0', fontSize: 13, background: 'none', color: 'var(--dark)', outline: 'none', boxSizing: 'border-box' };
  const ta  = { ...inp, resize: 'vertical', minHeight: 72, padding: '6px 0' };

  function openEdit(p) {
    setError('');
    const draft = {
      ...p,
      expectedMemberAllowedRoles: p.memberAllowedRoles ?? null,
      expectedPricingOverrides: { ...p.pricingOverrides },
      pricingDraft: Object.fromEntries(PRICING_ROLES.map(role => [role, p.pricingOverrides?.[role] == null ? '' : String(formatFold(p.pricingOverrides[role]))])),
      features: Array.isArray(p.features) ? [...p.features] : [],
      variants: (p.variants || [])
        .filter(variant => !variant.removedAt)
        .map(variant => ({ ...variant, expectedStock: variant.stock })),
      productImages: (p.productImages || []).map(image => ({ ...image })),
    };
    initialDraftRef.current = JSON.stringify(draft);
    setEditing(draft);
  }

  function openNew() {
    setError('');
    const draft = {
      id: null,
      assetKey: crypto.randomUUID(),
      name: '',
      nameZh: '',
      subtitle: '',
      category: PRODUCT_CATEGORIES[0],
      series: '',
      minStock: 3,
      isProOnly: false,
      memberPricingReady: Boolean(memberPricing) || products.some(product => product.memberPricingReady),
      pricingDefaults: memberPricing || products.find(product => product.memberPricingReady)?.pricingDefaults || LEGACY_PRICING_DEFAULTS,
      pricingOverrides: { instructor:null, distributor:null, staff:null },
      pricingDraft: { instructor:'', distributor:'', staff:'' },
      productImages: [],
      desc: '',
      skinType: '',
      ingredients: '',
      features: [],
      variants: [{
        id: `new-${Date.now()}`,
        sku: '',
        size: '',
        price: 0,
        proPrice: 0,
        stock: 0,
        isDefault: true,
        sortOrder: 0,
        active: true,
        isCustomOrder: false,
        procurementUnitCostUsd: '',
        giftEnabled: false,
        giftStock: 0,
        giftMinStock: 3,
      }],
      sourceFolderName: '',
      importedFromDrive: false,
      listImageScale: null,
      publicationStatus: 'draft',
      memberAllowedRoles: null,
      active: false,
      isNew: true,
    };
    initialDraftRef.current = JSON.stringify(draft);
    setEditing(draft);
  }

  function setF(field) {
    return e => setEditing(prev => ({ ...prev, [field]: e.target.value }));
  }

  function changeMemberAudience(update) {
    setEditing(previous => ({ ...previous, memberAllowedRoles: update(previous.memberAllowedRoles) }));
    setError(previous => previous === PRODUCT_AUDIENCE_REQUIRED ? '' : previous);
  }

  function updateVariant(index, field, value) {
    setEditing(prev => ({
      ...prev,
      variants: prev.variants.map((variant, variantIndex) => (
        variantIndex === index
          ? { ...variant, [field]: value, ...(field === 'unitWeightG' ? { unitWeightChanged: true } : {}) }
          : variant
      )),
    }));
  }

  function addVariant() {
    setEditing(prev => ({
      ...prev,
      variants: [
        ...prev.variants,
        {
          id: `new-${Date.now()}-${prev.variants.length}`,
          sku: '',
          size: '',
          price: 0,
          proPrice: 0,
          stock: 0,
          isDefault: prev.variants.length === 0,
          sortOrder: prev.variants.length,
          active: true,
          isCustomOrder: false,
          procurementUnitCostUsd: '',
          giftEnabled: false,
          giftStock: 0,
          giftMinStock: 3,
        },
      ],
    }));
  }

  function removeVariant(index) {
    setEditing(prev => {
      const removed = prev.variants[index];
      const variants = prev.variants.filter((_, variantIndex) => variantIndex !== index);
      if (removed?.isDefault && variants.length > 0) {
        const firstActive = variants.findIndex(variant => variant.active !== false);
        const nextDefault = firstActive >= 0 ? firstActive : 0;
        variants[nextDefault] = { ...variants[nextDefault], active: true, isDefault: true };
      }
      return { ...prev, variants };
    });
  }

  function setDefaultVariant(index) {
    setEditing(prev => ({
      ...prev,
      variants: prev.variants.map((variant, variantIndex) => ({
        ...variant,
        active: variantIndex === index ? true : variant.active,
        isDefault: variantIndex === index,
      })),
    }));
  }

  function moveVariant(index, direction) {
    setEditing(prev => {
      const nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= prev.variants.length) return prev;
      const variants = [...prev.variants];
      [variants[index], variants[nextIndex]] = [variants[nextIndex], variants[index]];
      return { ...prev, variants };
    });
  }

  function updateFeature(index, value) {
    setEditing(prev => ({
      ...prev,
      features: (prev.features || []).map((feature, featureIndex) => (
        featureIndex === index ? value : feature
      )),
    }));
  }

  function addFeature() {
    setEditing(prev => ({ ...prev, features: [...(prev.features || []), ''] }));
  }

  function removeFeature(index) {
    setEditing(prev => ({
      ...prev,
      features: (prev.features || []).filter((_, featureIndex) => featureIndex !== index),
    }));
  }

  function moveFeature(index, direction) {
    setEditing(prev => {
      const features = [...(prev.features || [])];
      const nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= features.length) return prev;
      [features[index], features[nextIndex]] = [features[nextIndex], features[index]];
      return { ...prev, features };
    });
  }

  function setImageFiles(e) {
    const files = [...(e.target.files || [])];
    if (!files.length) return;
    setError('');
    const invalidType = files.find(file => !PRODUCT_IMAGE_TYPES.has(file.type));
    if (invalidType) {
      setError(`不支援 ${invalidType.name}，請使用 JPG、PNG 或 WebP`);
      return;
    }
    const oversized = files.find(file => file.size > MAX_PRODUCT_IMAGE_BYTES);
    if (oversized) {
      setError(`${oversized.name} 超過 5 MB`);
      return;
    }
    setEditing(prev => {
      const hasPrimary = (prev.productImages || []).some(image => image.active !== false && image.isPrimary);
      const additions = files.map((file, index) => ({
        id: `pending-${crypto.randomUUID()}`,
        url: URL.createObjectURL(file),
        storagePath: '',
        originalName: file.name,
        altText: prev.nameZh || '',
        sortOrder: prev.productImages.length + index,
        isPrimary: !hasPrimary && index === 0,
        active: true,
        mimeType: file.type,
        fileSize: file.size,
        width: null,
        height: null,
        pendingFile: file,
      }));
      return { ...prev, productImages: [...prev.productImages, ...additions] };
    });
    e.target.value = '';
  }

  function setDescriptionImageFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!PRODUCT_IMAGE_TYPES.has(file.type)) {
      setError('商品介紹長圖請使用 JPG、PNG 或 WebP');
      return;
    }
    if (file.size > MAX_PRODUCT_IMAGE_BYTES) {
      setError('商品介紹長圖不可超過 5 MB');
      return;
    }
    setError('');
    const url = URL.createObjectURL(file);
    setEditing(prev => ({
      ...prev,
      descriptionImage: { url, originalName: file.name, pendingFile: file },
      descriptionImageChanged: true,
    }));
  }

  function updateProductImage(index, field, value) {
    setEditing(prev => ({
      ...prev,
      productImages: prev.productImages.map((image, imageIndex) => (
        imageIndex === index ? { ...image, [field]: value } : image
      )),
    }));
  }

  function setPrimaryImage(index) {
    setEditing(prev => ({
      ...prev,
      productImages: prev.productImages.map((image, imageIndex) => ({
        ...image,
        isPrimary: imageIndex === index,
        active: imageIndex === index ? true : image.active,
      })),
    }));
  }

  function moveProductImage(index, direction) {
    setEditing(prev => {
      const nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= prev.productImages.length) return prev;
      const productImages = [...prev.productImages];
      [productImages[index], productImages[nextIndex]] = [productImages[nextIndex], productImages[index]];
      return { ...prev, productImages };
    });
  }

  function removeProductImage(index) {
    setEditing(prev => {
      const removed = prev.productImages[index];
      const productImages = prev.productImages.filter((_, imageIndex) => imageIndex !== index);
      if (removed?.pendingFile && removed.url?.startsWith('blob:')) URL.revokeObjectURL(removed.url);
      if (removed?.isPrimary && productImages.length) {
        productImages[0] = { ...productImages[0], isPrimary: true, active: true };
      }
      return { ...prev, productImages };
    });
  }

  async function saveEdit() {
    setError('');
    let pricingOverrides = editing.pricingOverrides;
    if (editing.memberPricingReady) {
      try {
        pricingOverrides = Object.fromEntries(PRICING_ROLES.map(role => [role, parseFold(editing.pricingDraft[role], true)]));
      } catch (err) { setError(err.message); return; }
    }
    if (!editing.nameZh.trim() || !editing.name.trim()) {
      setError('請輸入中文名稱與英文名稱');
      return;
    }
    if (editing.productImages.length) {
      const primaryImages = editing.productImages.filter(image => image.active !== false && image.isPrimary);
      if (primaryImages.length !== 1) {
        setError('商品圖片必須指定一張啟用中的首圖');
        return;
      }
    }
    if (!editing.variants.length) {
      setError('商品至少需要一個規格');
      return;
    }
    const normalizedVariants = editing.variants.map((variant, index) => ({
      ...variant,
      sku: String(variant.sku || '').trim(),
      size: String(variant.size || '').trim(),
      price: Number(variant.price) || 0,
      proPrice: Number(variant.proPrice) || 0,
      stock: Math.max(0, Number(variant.stock) || 0),
      giftEnabled: !!variant.giftEnabled,
      giftStock: variant.giftEnabled ? Math.max(0, Number(variant.giftStock) || 0) : 0,
      giftMinStock: variant.giftEnabled ? Math.max(0, Number(variant.giftMinStock) || 0) : 0,
      procurementUnitCostUsd: String(variant.procurementUnitCostUsd ?? '').trim() === ''
        ? ''
        : Number(variant.procurementUnitCostUsd),
      sortOrder: index,
      active: variant.active !== false,
    }));
    if (normalizedVariants.some(variant => variant.unitWeightChanged && variant.unitWeightG !== ''
      && (!/^\d{1,9}(\.\d{1,3})?$/.test(variant.unitWeightG) || Number(variant.unitWeightG) <= 0))) {
      setError('分攤重量須大於 0 g，最多三位小數。');
      return;
    }
    const invalidVariant = normalizedVariants.find(variant => (
      !variant.sku || !variant.size || variant.price < 0 || variant.proPrice < 0 || variant.stock < 0
      || (variant.procurementUnitCostUsd !== ''
        && (!Number.isFinite(variant.procurementUnitCostUsd) || variant.procurementUnitCostUsd < 0))
    ));
    if (invalidVariant) {
      setError('每個規格都必須填寫 SKU、規格名稱、非負價格與庫存');
      return;
    }
    const activeDefaults = normalizedVariants.filter(variant => variant.active && variant.isDefault);
    if (activeDefaults.length !== 1) {
      setError('請指定一個啟用中的預設規格');
      return;
    }
    const normalizedSkus = normalizedVariants.map(variant => variant.sku.toLowerCase());
    if (new Set(normalizedSkus).size !== normalizedSkus.length) {
      setError('同一商品的 SKU 不可重複');
      return;
    }
    const giftVariants = normalizedVariants.filter(variant => variant.giftEnabled);
    if (giftVariants.some(variant => !variant.active)) {
      setError('啟用贈品庫存的規格必須保持啟用');
      return;
    }
    if (editing.publicationStatus === 'gift_only' && giftVariants.length === 0) {
      setError('贈品專用商品至少需要啟用一個贈品庫存規格');
      return;
    }
    if (editing.memberAllowedRoles?.length === 0) {
      setError(PRODUCT_AUDIENCE_REQUIRED);
      return;
    }
    if (!canSetAudience && editing.memberAllowedRoles !== (editing.expectedMemberAllowedRoles ?? null)) {
      setError('此商品狀態的會員身分設定尚未啟用，請重新整理後再試。');
      return;
    }

    const updated = {
      ...editing,
      pricingOverrides,
      features: (editing.features || []).map(feature => String(feature || '').trim()).filter(Boolean),
      variants: normalizedVariants,
      minStock: Math.max(0, Number(editing.minStock) || 0),
      listImageScale: normalizeProductImageScale(editing.listImageScale),
    };
    setSaving(true);
    const saveError = await onSaveProduct(updated);
    setSaving(false);
    if (saveError) {
      setError(saveError);
      return;
    }
    setEditing(null);
  }

  async function archiveProduct(p) {
    if (!confirm(`確定要下架商品「${p.nameZh}」嗎？下架後前台將不顯示此商品。`)) return;
    setError('');
    setSaving(true);
    const archiveError = await onArchiveProduct(p);
    setSaving(false);
    if (archiveError) setError(archiveError);
  }

  async function restoreProduct(p) {
    setError('');
    setSaving(true);
    const restoreError = await onRestoreProduct(p);
    setSaving(false);
    if (restoreError) setError(restoreError);
  }

  return (
    <div>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 16 }}>
          <h1 style={{ fontFamily: 'var(--font-d)', fontSize: 28, fontWeight: 400 }}>商品 & 庫存</h1>
          <span style={{ fontSize: 12, color: 'var(--mid)' }}>{activeProducts.length} 件上架中</span>
          {lowStock.length > 0 && (
            <span style={{ fontSize: 12, color: 'var(--red)', fontWeight: 500 }}>⚠ {lowStock.length} 件庫存不足</span>
          )}
          {lowGiftInventory.length > 0 && (
            <span style={{ fontSize: 12, color: 'var(--yellow)', fontWeight: 500 }}>⚠ {lowGiftInventory.length} 個贈品庫存不足</span>
          )}
        </div>
        <button onClick={openNew} style={{ padding: '10px 24px', background: 'var(--dark)', color: '#fff', border: 'none', fontSize: 12, letterSpacing: '0.1em', cursor: 'pointer' }}>+ 新增商品</button>
      </div>

      {error && !editing && (
        <div style={{ background: 'oklch(0.60 0.18 25 / 0.05)', border: '1px solid oklch(0.60 0.18 25 / 0.2)', padding: '12px 16px', marginBottom: 20, fontSize: 12, color: 'var(--red)' }}>
          {error}
        </div>
      )}

      <div style={{ display: 'flex', gap: 0, marginBottom: 20, border: '1px solid var(--border)', width: 'fit-content', maxWidth: '100%', overflowX: 'auto', background: 'var(--white)', WebkitOverflowScrolling: 'touch' }}>
        {[
          ['active', `上架中 (${activeProducts.length})`],
          ['event_only', `活動限定 (${eventProducts.length})`],
          ['gift_only', `贈品專用 (${giftProducts.length})`],
          ['gift_inventory', `贈品庫存 (${giftInventoryProducts.length})`],
          ['draft', `草稿 (${draftProducts.length})`],
          ['archived', `已下架 (${archivedProducts.length})`],
        ].map(([value, label]) => (
          <button key={value} onClick={() => { setListMode(value); setEditing(null); }} style={{
            padding: '9px 18px', border: 'none', background: listMode === value ? 'var(--dark)' : 'transparent', flex: '0 0 auto',
            color: listMode === value ? '#fff' : 'var(--mid)', fontSize: 12, cursor: 'pointer',
          }}>{label}</button>
        ))}
      </div>

      {/* Low stock warning */}
      {lowStock.length > 0 && (
        <div style={{ background: 'oklch(0.60 0.18 25 / 0.05)', border: '1px solid oklch(0.60 0.18 25 / 0.2)', padding: '14px 20px', marginBottom: 20 }}>
          <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--red)', marginBottom: 8 }}>⚠ 庫存不足警示 — 以下商品需要補貨</div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'nowrap', overflowX: 'auto', paddingBottom: 4, WebkitOverflowScrolling: 'touch' }}>
            {lowStock.map(p => (
              <div key={p.id} style={{ flex: '0 0 auto', whiteSpace: 'nowrap', fontSize: 12, background: 'var(--white)', border: '1px solid var(--border)', padding: '5px 12px', display: 'flex', gap: 8, alignItems: 'center' }}>
                <span style={{ color: 'var(--dark)' }}>{p.nameZh}</span>
                <span style={{ fontWeight: 700, color: p.stock === 0 ? 'var(--red)' : 'var(--yellow)' }}>{p.stock} 件</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {lowGiftInventory.length > 0 && (
        <div style={{ background: 'oklch(0.72 0.13 75 / 0.08)', border: '1px solid oklch(0.72 0.13 75 / 0.3)', padding: '14px 20px', marginBottom: 20 }}>
          <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--yellow)', marginBottom: 8 }}>⚠ 贈品庫存不足 — 可點選項目直接調整</div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'nowrap', overflowX: 'auto', paddingBottom: 4, WebkitOverflowScrolling: 'touch' }}>
            {lowGiftInventory.map(({ product, variant }) => (
              <button key={`${product.id}-${variant.id}`} type="button" onClick={() => openEdit(product)} style={{ flex: '0 0 auto', whiteSpace: 'nowrap', fontSize: 12, background: 'var(--white)', border: '1px solid var(--border)', padding: '5px 12px', display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                <span style={{ color: 'var(--dark)' }}>{product.nameZh} · {variant.size}</span>
                <span style={{ fontWeight: 700, color: variant.giftStock === 0 ? 'var(--red)' : 'var(--yellow)' }}>{variant.giftStock} 件</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className={'detail-grid' + (editing ? '' : ' no-panel')}>
        {/* Table */}
        <div>
          <div className="catalog-list-controls">
            <input
              className="catalog-product-search"
              type="search"
              aria-label="搜尋商品名稱"
              placeholder="搜尋中文／英文名稱"
              value={searchQuery}
              onChange={e => { setSearchQuery(e.target.value); setEditing(null); }}
            />
            <div className="catalog-stock-control">
              <label htmlFor="catalog-stock-filter" style={{ color: 'var(--mid)', fontSize: 11, letterSpacing: '0.08em', whiteSpace: 'nowrap' }}>庫存狀態</label>
              <select
                id="catalog-stock-filter"
                aria-label="庫存狀態篩選"
                value={stockFilter}
                onChange={e => { setStockFilter(e.target.value); setEditing(null); }}
                style={{ width: 126, border: '1px solid var(--border)', background: 'var(--white)', color: 'var(--dark)', fontSize: 11, padding: '7px 8px', outline: 'none', cursor: 'pointer' }}
              >
                <option value="all">全部 ({stockCounts.all})</option>
                <option value="ok">正常 ({stockCounts.ok})</option>
                <option value="low">低庫存 ({stockCounts.low})</option>
                <option value="out">缺貨 ({stockCounts.out})</option>
              </select>
            </div>
          </div>
          <div className="table-scroll" style={{ background: 'var(--white)', border: '1px solid var(--border)' }}>
            <table className="responsive-admin-table admin-products-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)', background: 'var(--off)' }}>
                  {(listMode === 'gift_inventory'
                    ? ['商品名稱', '功效分類', '系列分類', '規格', 'SKU', '警示值', '來源', '贈品庫存']
                    : ['商品名稱', '功效分類', '系列分類', '規格', '售價', '專業價', '院線', '庫存']
                  ).map(h => (
                    <th key={h} style={{ padding: '12px 14px', textAlign: 'left', fontSize: 11, color: 'var(--mid)', fontWeight: 400, letterSpacing: '0.08em', whiteSpace: 'nowrap' }}>{h}</th>
                  ))}
                  <th style={{ padding: '12px 14px', textAlign: 'left', fontSize: 11, color: 'var(--mid)', fontWeight: 400, letterSpacing: '0.08em', whiteSpace: 'nowrap' }}>狀態</th>
                  <th style={{ padding: '12px 14px', textAlign: 'left', fontSize: 11, color: 'var(--mid)', fontWeight: 400, letterSpacing: '0.08em', whiteSpace: 'nowrap' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {shownProducts.length === 0 && (
                  <tr>
                    <td colSpan={10} style={{ padding: 40, textAlign: 'center', color: 'var(--mid)', fontSize: 13 }}>
                      {normalizedSearchQuery
                        ? '目前沒有符合名稱搜尋與庫存條件的商品'
                        : stockFilter === 'all'
                        ? (listMode === 'archived'
                          ? '目前沒有已下架商品'
                          : listMode === 'draft' ? '目前沒有草稿商品'
                          : listMode === 'gift_only' ? '目前沒有贈品專用商品'
                          : listMode === 'gift_inventory' ? '目前沒有啟用中的贈品庫存'
                          : '目前沒有上架商品')
                        : '目前沒有符合此庫存狀態的商品'}
                    </td>
                  </tr>
                )}
                {shownProducts.map(p => {
                  const isLow = p.stock <= p.minStock;
                  const isEditing = editing?.id === p.id;
                  return (
                    <tr key={p.rowKey || p.id} style={{ borderBottom: '1px solid var(--border)', background: isEditing ? 'var(--off)' : p.stock === 0 ? 'oklch(0.60 0.18 25 / 0.03)' : 'transparent' }}>
                      <td data-label="商品名稱" style={{ padding: '13px 14px' }}>
                        <div style={{ fontSize: 13, fontWeight: 500 }}>{p.nameZh}</div>
                        <div style={{ fontSize: 11, color: 'var(--mid)' }}>{p.name}</div>
                      </td>
                      <td data-label="功效分類" style={{ padding: '13px 14px', fontSize: 12, color: 'var(--mid)' }}>{p.category}</td>
                      <td data-label="系列分類" style={{ padding: '13px 14px', fontSize: 12, color: p.series ? 'var(--mid)' : 'var(--light)' }}>{seriesDisplayName(p.series) || '未設定'}</td>
                      <td data-label="規格" style={{ padding: '13px 14px', fontSize: 12 }}>{p.size}</td>
                      <td data-label={listMode === 'gift_inventory' ? 'SKU' : '售價'} style={{ padding: '13px 14px', fontSize: 12, fontWeight: 500 }}>{listMode === 'gift_inventory' ? p.giftVariant.sku : `NT$ ${p.price.toLocaleString()}`}</td>
                      <td data-label={listMode === 'gift_inventory' ? '警示值' : '專業價'} style={{ padding: '13px 14px', fontSize: 12, color: 'var(--gold)' }}>{listMode === 'gift_inventory' ? p.giftVariant.giftMinStock : `NT$ ${p.proPrice.toLocaleString()}`}</td>
                      <td data-label={listMode === 'gift_inventory' ? '來源' : '商品類型'} style={{ padding: '13px 14px' }}>
                        <span style={{ fontSize: 11, color: p.isProOnly ? 'var(--dark)' : 'var(--mid)', fontWeight: p.isProOnly ? 600 : 400 }}>
                          {listMode === 'gift_inventory'
                            ? (p.publicationStatus === 'gift_only' ? '贈品專用商品' : p.publicationStatus === 'event_only' ? '活動限定商品' : '一般商品')
                            : (p.isProOnly ? '● 院線' : '○ 一般')}
                        </span>
                      </td>
                      <td data-label={listMode === 'gift_inventory' ? '贈品庫存' : '庫存'} style={{ padding: '13px 14px' }}>
                        <span style={{ fontSize: 15, fontWeight: 600, color: p.stock === 0 ? 'var(--red)' : isLow ? 'var(--yellow)' : 'var(--dark)' }}>{p.stock}</span>
                      </td>
                      <td data-label="狀態" style={{ padding: '13px 14px' }}>
                        {listMode === 'gift_inventory'
                          ? <span style={{ fontSize: 11, color: 'var(--blue)', fontWeight: 500 }}>贈品庫存</span>
                          : p.publicationStatus === 'draft'
                          ? <span style={{ fontSize: 11, color: 'var(--yellow)', fontWeight: 500 }}>草稿</span>
                          : p.publicationStatus === 'event_only'
                            ? <span style={{ fontSize: 11, color: 'var(--gold)', fontWeight: 500 }}>活動限定</span>
                          : p.publicationStatus === 'gift_only'
                            ? <span style={{ fontSize: 11, color: 'var(--blue)', fontWeight: 500 }}>贈品專用</span>
                          : p.publicationStatus === 'archived'
                            ? <span style={{ fontSize: 11, color: 'var(--mid)', fontWeight: 500 }}>已下架</span>
                          : p.stock === 0
                          ? <span style={{ fontSize: 11, color: 'var(--red)', fontWeight: 500 }}>缺貨</span>
                          : isLow
                            ? <span style={{ fontSize: 11, color: 'var(--yellow)', fontWeight: 500 }}>低庫存</span>
                            : <span style={{ fontSize: 11, color: 'var(--green)', fontWeight: 500 }}>正常</span>}
                      </td>
                      <td data-label="操作" style={{ padding: '13px 14px' }}>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button onClick={() => openEdit(p.sourceProduct || p)}
                            style={{ padding: '5px 12px', fontSize: 11, background: isEditing ? 'var(--dark)' : 'none', border: '1px solid var(--border)', color: isEditing ? '#fff' : 'var(--dark)', cursor: 'pointer' }}>編輯</button>
                          {listMode === 'gift_inventory' ? null : p.publicationStatus !== 'active' && p.publicationStatus !== 'event_only' && p.publicationStatus !== 'gift_only' ? (
                            <button onClick={() => restoreProduct(p)} disabled={saving}
                              style={{ padding: '5px 12px', fontSize: 11, background: 'var(--dark)', border: '1px solid var(--dark)', color: '#fff', cursor: saving ? 'not-allowed' : 'pointer', opacity: saving ? 0.6 : 1 }}>重新上架</button>
                          ) : (
                            <button onClick={() => archiveProduct(p)} disabled={saving}
                              style={{ padding: '5px 12px', fontSize: 11, background: 'none', border: '1px solid var(--border)', color: 'var(--mid)', cursor: saving ? 'not-allowed' : 'pointer', opacity: saving ? 0.6 : 1 }}>下架</button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Edit panel */}
        {editing && (
          <>
          <button type="button" className="detail-panel-backdrop" aria-label="關閉商品編輯" onClick={closeEditing} />
          <div className="detail-panel detail-panel-wide" role="dialog" aria-modal="true" aria-label={editing.isNew ? '新增商品' : '編輯商品'} style={{ background: 'var(--white)', border: '1px solid var(--border)', padding: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 20 }}>
              <div>
                <button type="button" className="detail-panel-mobile-back" onClick={closeEditing}>← 返回</button>
                <div style={{ fontSize: 10, letterSpacing: '0.14em', color: 'var(--mid)', textTransform: 'uppercase', marginBottom: 4 }}>{editing.isNew ? '新增商品' : '編輯商品'}</div>
                <div style={{ fontSize: 15, fontWeight: 500, color: 'var(--dark)' }}>{editing.nameZh || '新商品'}</div>
              </div>
              <button type="button" aria-label="關閉商品編輯" onClick={closeEditing} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--mid)', lineHeight: 1, padding: '0 0 0 8px' }}>✕</button>
            </div>

            {error && (
              <div
                role="alert"
                aria-live="assertive"
                style={{
                  position: 'sticky', top: 0, zIndex: 3,
                  background: '#fff4f2', border: '1px solid oklch(0.60 0.18 25 / 0.35)',
                  padding: '12px 14px', marginBottom: 18, fontSize: 12,
                  color: 'var(--red)', lineHeight: 1.6, boxShadow: '0 4px 12px rgba(0,0,0,0.06)',
                }}
              >
                <strong style={{ display: 'block', marginBottom: 2 }}>無法儲存商品</strong>
                {error}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                <div>
                  <label htmlFor="productNameZh" style={lbl}>中文名稱</label>
                  <input id="productNameZh" value={editing.nameZh} onChange={setF('nameZh')} style={inp} />
                </div>
                <div>
                  <label htmlFor="productName" style={lbl}>英文名稱</label>
                  <input id="productName" value={editing.name} onChange={setF('name')} style={inp} />
                </div>
              </div>

              <div>
                <label htmlFor="productSubtitle" style={lbl}>功效副標</label>
                <input id="productSubtitle" value={editing.subtitle || ''} onChange={setF('subtitle')} style={inp} placeholder="例如：潤澤提亮・水光透亮" />
              </div>

              <div>
                <label htmlFor="productPublicationStatus" style={lbl}>商品狀態</label>
                <select
                  id="productPublicationStatus"
                  value={editing.publicationStatus || 'draft'}
                  onChange={setF('publicationStatus')}
                  style={{ ...inp, cursor: 'pointer' }}
                >
                  <option value="draft">草稿（前台不可見）</option>
                  <option value="active">正式上架</option>
                  <option value="event_only">活動限定（僅活動網址可見）</option>
                  <option value="gift_only">贈品專用（僅由優惠活動加入訂單）</option>
                  <option value="archived">已下架</option>
                </select>
              </div>

              <fieldset disabled={!canSetAudience} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
                <legend style={lbl}>商品適用會員身分</legend>
                <label htmlFor="restrictProductAudience" style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: 'var(--dark)', cursor: 'pointer' }}>
                  <input id="restrictProductAudience" type="checkbox" checked={editing.memberAllowedRoles != null}
                    onChange={e => changeMemberAudience(() => e.target.checked ? [] : null)}
                    style={{ width: 15, height: 15, cursor: 'pointer' }} />
                  限指定身分查看及購買
                </label>
                {editing.memberAllowedRoles != null && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginTop: 10 }}>
                    {PRODUCT_AUDIENCE_ROLES.map(role => (
                      <label key={role} style={{ fontSize: 13, color: 'var(--dark)' }}>
                        <input type="checkbox" checked={editing.memberAllowedRoles.includes(role)}
                          onChange={e => changeMemberAudience(roles => e.target.checked ? [...roles, role] : roles.filter(value => value !== role))} /> {MEMBER_TIERS[role].label}
                      </label>
                    ))}
                  </div>
                )}
                <p style={{ fontSize: 11, color: 'var(--mid)', margin: '7px 0 0' }}>
                  {canSetAudience ? '勾選的會員須登入。商品仍依上架狀態及院線限定規則開放。' : '此商品狀態的會員身分設定尚未啟用。'}
                </p>
              </fieldset>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                <div>
                  <label htmlFor="productCategory" style={lbl}>功效分類</label>
                  <select id="productCategory" value={editing.category} onChange={setF('category')}
                    style={{ ...inp, cursor: 'pointer' }}>
                    {PRODUCT_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="productSeries" style={lbl}>系列分類</label>
                  <select id="productSeries" value={editing.series || ''} onChange={setF('series')}
                    style={{ ...inp, cursor: 'pointer' }}>
                    <option value="">未設定系列</option>
                    {SERIES_LINKS.map(series => <option key={series} value={series}>{seriesDisplayName(series)}</option>)}
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                <div>
                  <label htmlFor="productMinStock" style={lbl}>低庫存警示值</label>
                  <input id="productMinStock" type="number" min="0" value={editing.minStock} onChange={setF('minStock')} style={inp} />
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <input type="checkbox" id="isProOnly" checked={editing.isProOnly}
                  onChange={e => setEditing(prev => ({ ...prev, isProOnly: e.target.checked }))}
                  style={{ width: 15, height: 15, cursor: 'pointer' }} />
                <label htmlFor="isProOnly" style={{ fontSize: 13, color: 'var(--dark)', cursor: 'pointer' }}>院線限定（一般會員可看介紹，不顯示價格且不可購買）</label>
              </div>

              <div>
                <h4 style={{ fontSize:14, marginBottom:10 }}>會員折數設定</h4>
                <p style={{ fontSize:11, color:'var(--mid)', marginBottom:12 }}>所有規格共用。留空沿用全域；填入折數取代全域；10 折代表不打折。</p>
                {!editing.memberPricingReady && <p role="alert" style={{ color:'var(--red)', fontSize:12 }}>折數設定尚未就緒，請先執行 supabase-member-pricing.sql；既有定價維持不變。</p>}
                <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))', gap:16 }}>
                  {PRICING_ROLES.map(role => <label key={role} style={lbl}>{PRICING_LABELS[role]}折數
                    <input aria-label={`${PRICING_LABELS[role]}商品折數`} type="number" min="0.01" max="10" step="0.01" disabled={!editing.memberPricingReady} value={editing.pricingDraft?.[role] ?? ''} placeholder={`沿用全域 ${formatFold(editing.pricingDefaults?.[role] ?? LEGACY_PRICING_DEFAULTS[role])} 折`} onChange={e => setEditing(prev => ({ ...prev, pricingDraft:{ ...prev.pricingDraft, [role]:e.target.value } }))} style={inp}/>
                    <span style={{ display:'block', marginTop:4, fontSize:11 }}>全域目前 {formatFold(editing.pricingDefaults?.[role] ?? LEGACY_PRICING_DEFAULTS[role])} 折</span>
                  </label>)}
                </div>
              </div>

              <div style={{ height: 1, background: 'var(--border)' }} />

              <div>
                <label htmlFor="productImageFiles" style={lbl}>商品圖片（選填）</label>
                <input id="productImageFiles" type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={setImageFiles} style={{ ...inp, padding: '8px 0', cursor: 'pointer' }} />
                <p style={{ fontSize: 11, color: 'var(--mid)', marginTop: 6 }}>可先建立無圖片商品，之後再補圖。支援多張 JPG、PNG、WebP；每張上限 5 MB。</p>
                {(editing.productImages || []).length > 0 && (
                  <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(190px, 1fr))', gap:12, marginTop:14 }}>
                    {editing.productImages.map((image, index) => (
                      <div key={image.id || index} style={{ border:'1px solid var(--border)', padding:10, background:'var(--off)', opacity:image.active === false ? 0.55 : 1 }}>
                        <div style={{ position:'relative', aspectRatio:'1', background:'#fff', marginBottom:8 }}>
                          <img src={image.url} alt={image.altText || `商品圖片 ${index + 1}`} style={{ width:'100%', height:'100%', objectFit:'contain' }} />
                          {image.isPrimary && <span style={{ position:'absolute', top:6, left:6, background:'var(--dark)', color:'#fff', padding:'3px 7px', fontSize:10 }}>首圖</span>}
                          {image.pendingFile && <span style={{ position:'absolute', top:6, right:6, background:'var(--gold)', color:'#fff', padding:'3px 7px', fontSize:10 }}>待上傳</span>}
                        </div>
                        <input
                          aria-label={`商品圖片 ${index + 1} 替代文字`}
                          value={image.altText || ''}
                          onChange={event => updateProductImage(index, 'altText', event.target.value)}
                          style={{ ...inp, marginBottom:8 }}
                          placeholder="圖片替代文字"
                        />
                        <div style={{ display:'flex', flexWrap:'wrap', gap:5 }}>
                          <button type="button" onClick={() => setPrimaryImage(index)} disabled={image.isPrimary}
                            style={{ border:'1px solid var(--border)', background:image.isPrimary ? 'var(--dark)' : '#fff', color:image.isPrimary ? '#fff' : 'var(--dark)', padding:'5px 7px', fontSize:10, cursor:image.isPrimary ? 'default' : 'pointer' }}>
                            設為首圖
                          </button>
                          <button type="button" aria-label={`商品圖片 ${index + 1} 上移`} onClick={() => moveProductImage(index, -1)} disabled={index === 0}
                            style={{ border:'1px solid var(--border)', background:'#fff', padding:'5px 7px', fontSize:10 }}>↑</button>
                          <button type="button" aria-label={`商品圖片 ${index + 1} 下移`} onClick={() => moveProductImage(index, 1)} disabled={index === editing.productImages.length - 1}
                            style={{ border:'1px solid var(--border)', background:'#fff', padding:'5px 7px', fontSize:10 }}>↓</button>
                          <button type="button" onClick={() => removeProductImage(index)}
                            style={{ border:'1px solid #c99', background:'#fff', color:'#944', padding:'5px 7px', fontSize:10, cursor:'pointer' }}>移除</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <div>
                  <label htmlFor="productListImageScale" style={lbl}>商品列表圖片縮放</label>
                  <input id="productListImageScale" type="number" min="0.1" max="3" step="0.01" value={editing.listImageScale ?? ''} onChange={setF('listImageScale')} style={inp} placeholder="空白自動校正" />
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 10 }}>
                  <div>
                    <div style={{ ...lbl, marginBottom: 4 }}>商品規格</div>
                    <p style={{ fontSize: 11, color: 'var(--mid)', margin: 0 }}>價格與庫存以規格資料為準；若關閉身分倍率，所有專業身分皆使用專業價。</p>
                  </div>
                  <button type="button" onClick={addVariant}
                    style={{ padding: '7px 12px', background: 'var(--dark)', color: '#fff', border: 'none', fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    + 新增規格
                  </button>
                </div>

                <div className="catalog-variants-list">
                  {editing.variants.map((variant, index) => (
                    <section className="catalog-variant-card" key={variant.id || index} style={{ opacity: variant.active === false ? 0.6 : 1 }}>
                      <div className="catalog-variant-card-header">
                        <div>
                          <strong>規格 {index + 1}</strong>
                          <span>{variant.size || '尚未命名'}{variant.sku ? ` · ${variant.sku}` : ''}</span>
                        </div>
                        <div className="catalog-variant-card-actions">
                          <button type="button" aria-label={`規格 ${index + 1} 上移`} disabled={index === 0} onClick={() => moveVariant(index, -1)}>↑</button>
                          <button type="button" aria-label={`規格 ${index + 1} 下移`} disabled={index === editing.variants.length - 1} onClick={() => moveVariant(index, 1)}>↓</button>
                          <button type="button" className="catalog-variant-remove" onClick={() => removeVariant(index)} disabled={editing.variants.length === 1}>移除</button>
                        </div>
                      </div>

                      <div className="catalog-variant-fields">
                        <div className="catalog-variant-primary-fields">
                          <label>
                            <span>規格名稱</span>
                            <input aria-label={`規格 ${index + 1} 名稱`} value={variant.size} onChange={e => updateVariant(index, 'size', e.target.value)} style={inp} placeholder="例如 500ml" />
                          </label>
                          <label>
                            <span>SKU</span>
                            <input aria-label={`規格 ${index + 1} SKU`} value={variant.sku || ''} onChange={e => updateVariant(index, 'sku', e.target.value)} style={inp} placeholder="例如 PHA-500" />
                          </label>
                        </div>
                        <div className="catalog-variant-number-fields">
                          <label>
                            <span>市場價</span>
                            <input aria-label={`規格 ${index + 1} 市場價`} type="number" min="0" value={variant.price} onChange={e => updateVariant(index, 'price', e.target.value)} style={inp} />
                          </label>
                          <label>
                            <span>專業價</span>
                            <input aria-label={`規格 ${index + 1} 專業價`} type="number" min="0" value={variant.proPrice} onChange={e => updateVariant(index, 'proPrice', e.target.value)} style={inp} />
                          </label>
                          <label>
                            <span>販售庫存</span>
                            <input aria-label={`規格 ${index + 1} 庫存`} type="number" min="0" value={editing.publicationStatus === 'gift_only' ? 0 : variant.stock} disabled={editing.publicationStatus === 'gift_only'} onChange={e => updateVariant(index, 'stock', e.target.value)}
                              title={editing.publicationStatus === 'gift_only' ? '贈品專用商品請在下方管理贈品庫存' : undefined}
                              style={{ ...inp, opacity: editing.publicationStatus === 'gift_only' ? 0.45 : 1 }} />
                          </label>
                          {canManageProcurementCost && (
                            <label>
                              <span>進貨 USD</span>
                              <input aria-label={`規格 ${index + 1} 進貨 USD 單價`} type="number" min="0" step="0.01" value={variant.procurementUnitCostUsd ?? ''}
                                onChange={e => updateVariant(index, 'procurementUnitCostUsd', e.target.value)} style={inp} placeholder="未設定" />
                            </label>
                          )}
                        </div>
                        {canManageProcurementCost && (
                          <div className="catalog-variant-primary-fields">
                            <label>
                              <span>每件分攤重量（g）</span>
                              <input aria-label={`規格 ${index + 1} 每件分攤重量（g）`} type="number" min="0.001" step="0.001" value={variant.unitWeightG ?? ''}
                                onChange={e => updateVariant(index, 'unitWeightG', e.target.value)} style={inp} placeholder="含商品包裝" />
                            </label>
                          </div>
                        )}
                      </div>

                      <div className="catalog-variant-options">
                        <label>
                          <input aria-label={`規格 ${index + 1} 客訂規格`} type="checkbox" checked={!!variant.isCustomOrder}
                            onChange={e => updateVariant(index, 'isCustomOrder', e.target.checked)} />
                          <span>客訂規格</span>
                        </label>
                        <label>
                          <input aria-label={`規格 ${index + 1} 設為預設`} type="radio" name="defaultVariant" checked={!!variant.isDefault}
                            onChange={() => setDefaultVariant(index)} />
                          <span>預設規格</span>
                        </label>
                        <label>
                          <input aria-label={`規格 ${index + 1} 啟用`} type="checkbox" checked={variant.active !== false}
                            disabled={!!variant.isDefault}
                            onChange={e => updateVariant(index, 'active', e.target.checked)} />
                          <span>啟用販售</span>
                        </label>
                      </div>
                    </section>
                  ))}
                </div>
                <p style={{ fontSize: 11, color: 'var(--mid)', marginTop: 7 }}>停用販售的規格仍可編輯。移除並儲存後，規格會從編輯清單移除，歷史紀錄仍可查閱。</p>
              </div>

              <div>
                <div style={{ marginBottom: 10 }}>
                  <div style={{ ...lbl, marginBottom: 4 }}>贈品庫存設定</div>
                  <p style={{ fontSize: 11, color: 'var(--mid)', margin: 0, lineHeight: 1.7 }}>
                    共用原商品的名稱、圖片與規格，贈品庫存與正常販售庫存分開計算。贈品專用商品也在此設定可用庫存。
                  </p>
                </div>
                <div style={{ display: 'grid', gap: 10 }}>
                  {editing.variants.map((variant, index) => (
                    <div key={`gift-${variant.id || index}`} style={{ border: '1px solid var(--border)', background: variant.giftEnabled ? 'var(--off)' : '#fff', padding: '13px 14px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' }}>
                        <div>
                          <strong style={{ display: 'block', fontSize: 13, fontWeight: 500 }}>{variant.size || `規格 ${index + 1}`}</strong>
                          <span style={{ fontSize: 11, color: 'var(--mid)' }}>販售 SKU：{variant.sku || '尚未填寫'}</span>
                        </div>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                          <input
                            aria-label={`規格 ${index + 1} 啟用贈品庫存`}
                            type="checkbox"
                            checked={!!variant.giftEnabled}
                            disabled={variant.active === false}
                            onChange={event => updateVariant(index, 'giftEnabled', event.target.checked)}
                          />
                          啟用贈品庫存
                        </label>
                      </div>
                      {variant.giftEnabled && (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 14, marginTop: 12 }}>
                          <div>
                            <label htmlFor={`giftStock-${index}`} style={lbl}>贈品庫存</label>
                            <input id={`giftStock-${index}`} type="number" min="0" value={variant.giftStock ?? 0} onChange={event => updateVariant(index, 'giftStock', event.target.value)} style={inp} />
                          </div>
                          <div>
                            <label htmlFor={`giftMinStock-${index}`} style={lbl}>贈品低庫存警示</label>
                            <input id={`giftMinStock-${index}`} type="number" min="0" value={variant.giftMinStock ?? 0} onChange={event => updateVariant(index, 'giftMinStock', event.target.value)} style={inp} />
                          </div>
                        </div>
                      )}
                      {variant.active === false && <p style={{ fontSize: 11, color: 'var(--red)', margin: '8px 0 0' }}>規格已停用，無法作為新活動贈品。</p>}
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', gap:12, marginBottom:10 }}>
                  <div>
                    <div style={{ ...lbl, marginBottom:4 }}>商品特色</div>
                    <p style={{ fontSize:11, color:'var(--mid)', margin:0 }}>依此順序顯示在商品頁價格下方；空白項目儲存時會自動忽略。</p>
                  </div>
                  <button type="button" onClick={addFeature}
                    style={{ padding:'7px 12px', background:'var(--dark)', color:'#fff', border:'none', fontSize:11, cursor:'pointer', whiteSpace:'nowrap' }}>
                    + 新增特色
                  </button>
                </div>
                {(editing.features || []).length === 0 ? (
                  <div style={{ border:'1px dashed var(--border)', padding:'14px', color:'var(--mid)', fontSize:11 }}>
                    尚未設定商品特色
                  </div>
                ) : (
                  <div style={{ display:'grid', gap:8 }}>
                    {editing.features.map((feature, index) => (
                      <div key={index} style={{ display:'grid', gridTemplateColumns:'auto minmax(0, 1fr) auto', gap:8, alignItems:'center' }}>
                        <div style={{ display:'flex', gap:4 }}>
                          <button type="button" aria-label={`商品特色 ${index + 1} 上移`} onClick={() => moveFeature(index, -1)} disabled={index === 0}
                            style={{ border:'1px solid var(--border)', background:'none', padding:'5px 7px', cursor:index === 0 ? 'not-allowed' : 'pointer' }}>↑</button>
                          <button type="button" aria-label={`商品特色 ${index + 1} 下移`} onClick={() => moveFeature(index, 1)} disabled={index === editing.features.length - 1}
                            style={{ border:'1px solid var(--border)', background:'none', padding:'5px 7px', cursor:index === editing.features.length - 1 ? 'not-allowed' : 'pointer' }}>↓</button>
                        </div>
                        <input aria-label={`商品特色 ${index + 1}`} value={feature} onChange={event => updateFeature(index, event.target.value)}
                          style={inp} placeholder="例如：深層保濕・舒緩乾燥" />
                        <button type="button" aria-label={`移除商品特色 ${index + 1}`} onClick={() => removeFeature(index)}
                          style={{ padding:'6px 10px', background:'none', border:'1px solid var(--border)', color:'var(--mid)', fontSize:10, cursor:'pointer' }}>
                          移除
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="productDescription" style={lbl}>商品描述</label>
                <textarea id="productDescription" value={editing.desc} onChange={setF('desc')} style={{ ...ta, minHeight: 96 }} />
              </div>

              <div>
                <label htmlFor="productDescriptionImage" style={lbl}>商品介紹長圖（選填）</label>
                <input id="productDescriptionImage" type="file" accept="image/jpeg,image/png,image/webp"
                  onChange={setDescriptionImageFile} disabled={saving} aria-describedby="productDescriptionImageHelp"
                  style={{ ...inp, cursor: 'pointer' }} />
                <p id="productDescriptionImageHelp" style={{ fontSize: 11, color: 'var(--mid)', marginTop: 6 }}>
                  支援 JPG、PNG、WebP，上限 5 MB。商品頁會以原比例顯示。
                </p>
                {editing.descriptionImage && (
                  <div style={{ border:'1px solid var(--border)', padding:10, background:'var(--off)', marginTop:14 }}>
                    {descriptionImageUrl && (
                      <img src={descriptionImageUrl} alt="商品介紹長圖預覽"
                        style={{ display:'block', width:180, maxWidth:'100%', height:120, objectFit:'cover', objectPosition:'top', marginBottom:8 }} />
                    )}
                    {editing.descriptionImage.originalName && (
                      <p style={{ fontSize:11, color:'var(--mid)', marginBottom:8, overflowWrap:'anywhere' }}>
                        {editing.descriptionImage.originalName}
                      </p>
                    )}
                    <button type="button" disabled={saving}
                      onClick={() => setEditing(prev => ({ ...prev, descriptionImage: null, descriptionImageChanged: true }))}
                      style={{ border:'1px solid #c99', background:'#fff', color:'#944', padding:'5px 7px', fontSize:10, cursor:'pointer' }}>
                      移除長圖
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="productIngredients" style={lbl}>主要成分</label>
                <textarea id="productIngredients" value={editing.ingredients} onChange={setF('ingredients')} style={{ ...ta, minHeight: 72 }} />
              </div>

              <div>
                <label htmlFor="productSkinType" style={lbl}>適合膚質</label>
                <input id="productSkinType" value={editing.skinType} onChange={setF('skinType')} style={inp} />
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10, marginTop: 24 }}>
              <button onClick={saveEdit} disabled={saving}
                style={{ flex: 1, padding: '12px 0', background: 'var(--dark)', color: '#fff', border: 'none', fontSize: 12, letterSpacing: '0.1em', cursor: saving ? 'not-allowed' : 'pointer', opacity: saving ? 0.7 : 1 }}>
                {saving
                  ? '儲存中…'
                  : editing.isNew && editing.publicationStatus === 'draft'
                    ? '建立草稿'
                    : editing.isNew ? '建立並上架' : '儲存'}
              </button>
              <button onClick={closeEditing}
                style={{ padding: '12px 20px', background: 'none', border: '1px solid var(--border)', fontSize: 12, color: 'var(--mid)', cursor: 'pointer' }}>
                取消
              </button>
            </div>
          </div>
          </>
        )}
      </div>
    </div>
  );
}
