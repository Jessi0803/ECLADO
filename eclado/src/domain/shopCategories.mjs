export const TRIAL_PACK_CATEGORY = '試用包';
export const PROFESSIONAL_CATEGORY = '院線課程儀器';
export const LEGACY_PROFESSIONAL_CATEGORY = '院線課程儀器（含試用包）';

const CATEGORY_RULES = {
  '清潔卸妝': { slug: 'cleansing', pattern: /清潔|卸妝/ },
  '化妝水': { slug: 'toner', pattern: /化妝水/ },
  '安瓶精華': { slug: 'ampoule-serum', pattern: /安瓶|精華/ },
  '乳霜': { slug: 'cream', pattern: /乳霜|面霜|眼霜/ },
  '面膜': { slug: 'mask', pattern: /面膜/ },
  '防曬底妝': { slug: 'sun-makeup', pattern: /防曬|底妝/ },
  '其他': { slug: 'other' },
  [TRIAL_PACK_CATEGORY]: { slug: 'trial' },
  [PROFESSIONAL_CATEGORY]: { slug: 'professional', pattern: /院線|課程|儀器/ },
};

export const SHOP_CATEGORY_SLUGS = Object.fromEntries(
  Object.entries(CATEGORY_RULES).map(([name, { slug }]) => [name, slug]),
);

export function isTrialPack(product) {
  const category = String(product.category || '').trim();
  const status = product.publicationStatus || product.publication_status;
  return category === TRIAL_PACK_CATEGORY || (
    category === LEGACY_PROFESSIONAL_CATEGORY && product.series === TRIAL_PACK_CATEGORY
    && product.active !== false && (!status || status === 'active')
  );
}

export function isProductInCategory(product, category) {
  if (category === '所有產品' || category === '全部') return true;
  const trialPack = isTrialPack(product);
  if (category === TRIAL_PACK_CATEGORY) return trialPack;
  if (trialPack) return false;

  const value = String(product.category || '');
  const isProfessional = Boolean(product.isProOnly || product.is_pro_only || CATEGORY_RULES[PROFESSIONAL_CATEGORY].pattern.test(value));
  if (category === PROFESSIONAL_CATEGORY) return isProfessional;
  if (isProfessional) return false;
  if (category === '其他') return value === '其他';

  return CATEGORY_RULES[category]?.pattern?.test(value) ?? false;
}

export function productBreadcrumbItems(product, name, path) {
  const matches = Object.entries(SHOP_CATEGORY_SLUGS)
    .filter(([category]) => isProductInCategory(product, category));
  const [category, slug] = matches.length === 1 ? matches[0] : [];
  const shopItem = slug
    ? { name: category, path: `/shop/category/${slug}` }
    : { name: '全部商品', path: '/shop' };

  return [{ name: '首頁', path: '/' }, shopItem, { name, path }];
}
