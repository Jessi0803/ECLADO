const { absoluteUrl, escapeHtml, fetchStorefrontCatalog, injectSeoDocument, loadStorefrontTemplate, seriesDisplayName, siteNavigation } = require('./_seo.js');

const categorySeo = require('../src/data/shopCategorySeo.json');

const SERIES_SLUGS = {
  '清潔': 'cleansing', '微囊精萃': 'micro-essence', '院線組合': 'professional-kits', 'Air jet': 'air-jet',
  '急救安瓶': 'rescuer', '面膜': 'mask', Deep: 'deep', Extra: 'extra', Cell: 'cell', AC: 'ac',
  SOS: 'respiration', '試用包': 'trial', Special: 'special',
};

function productCards(products, textOnly) {
  if (textOnly) {
    return `<ul>${products.map(product => `<li><a href="/products/${encodeURIComponent(product.slug)}">${escapeHtml(product.name_zh)}</a>${product.size ? ` · ${escapeHtml(product.size)}` : ''}</li>`).join('')}</ul>`;
  }
  return `<div class="seo-grid">${products.map(product => {
    const href = `/products/${encodeURIComponent(product.slug)}`;
    const image = product.image_url || product.image_urls?.[0] || '';
    return `<article class="seo-card">${image ? `<a href="${href}"><img src="${escapeHtml(image)}" alt="${escapeHtml(product.name_zh)}" loading="lazy"></a>` : ''}<h2><a href="${href}">${escapeHtml(product.name_zh)}</a></h2><p>${escapeHtml(product.name || '')}${product.size ? ` · ${escapeHtml(product.size)}` : ''}</p>${product.subtitle ? `<p>${escapeHtml(product.subtitle)}</p>` : ''}</article>`;
  }).join('')}</div>`;
}

function shopPage(title, route, products, intro, { seo, textOnly = false } = {}) {
  const itemList = {
    '@context': 'https://schema.org', '@type': 'ItemList', name: title,
    itemListElement: products.map((product, index) => ({ '@type': 'ListItem', position: index + 1, name: product.name_zh, url: absoluteUrl(`/products/${product.slug}`) })),
  };
  return {
    seo: { title: `${seo?.searchTitle || title}｜ECLADO 韓國院線保養`, description: seo?.description || intro, path: route, image: '/assets/images/shop-hero-cleansing-wide.png', jsonLd: itemList },
    body: `<main class="seo-shell">${siteNavigation()}<h1>${escapeHtml(title)}</h1>${seo ? '' : `<p>${escapeHtml(intro)}</p>`}${productCards(products, textOnly)}</main>`,
  };
}


async function catalogPage(view, slug, products) {
  const { isProductInCategory, SHOP_CATEGORY_SLUGS, TRIAL_PACK_CATEGORY } = await import('../src/domain/shopCategories.mjs');
  if (view === 'category') {
    const category = Object.keys(SHOP_CATEGORY_SLUGS).find(key => SHOP_CATEGORY_SLUGS[key] === slug);
    if (category) return shopPage(category, `/shop/category/${slug}`, products.filter(product => isProductInCategory(product, category)),
      `瀏覽 ECLADO ${category}商品，查看產品特色、規格與專業保養資訊。`,
      { seo: categorySeo[slug], textOnly: category === TRIAL_PACK_CATEGORY });
  }
  if (view === 'series') {
    const series = Object.keys(SERIES_SLUGS).find(key => SERIES_SLUGS[key] === slug);
    if (series) {
      const name = seriesDisplayName(series);
      const matching = products.filter(product => seriesDisplayName(product.series) === name);
      return shopPage(`${name} 系列`, `/shop/series/${slug}`, matching, `瀏覽 ECLADO ${name} 系列商品與專業保養資訊。`,
        { textOnly: series === TRIAL_PACK_CATEGORY });
    }
    return shopPage('所有系列', '/shop/series', products, '依 ECLADO 產品系列瀏覽專業保養商品。');
  }
  return shopPage('全部商品', '/shop', products, '瀏覽 ECLADO 全部院線與居家保養商品，依功效與系列找到適合的保養選擇。');
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).end('Method Not Allowed');
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const { view, slug } = req.query || {};
  if (view === 'member') {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    if (req.method === 'HEAD') return res.status(200).send('');
    const html = injectSeoDocument(await loadStorefrontTemplate({ preferBundled: true }), {
      title: '會員限定商品｜ECLADO', description: '登入會員查看適用的限定商品。', path: '/shop/member', robots: 'noindex,nofollow,noarchive',
    }, '<main class="seo-shell"><h1>會員限定商品</h1><p>登入會員查看適用的限定商品。</p></main>');
    return res.status(200).send(html);
  }
  const template = req.method === 'HEAD' ? null : loadStorefrontTemplate({ preferBundled: true });
  let page;
  try {
    page = await catalogPage(view, slug, await fetchStorefrontCatalog());
  } catch (error) {
    console.error('[shop-page] catalog unavailable:', error.message);
    // Keep the React storefront available during a catalog fetch failure.
    page = await catalogPage(view, slug, []);
  }
  return res.status(200).send(req.method === 'HEAD' ? '' : injectSeoDocument(await template, page.seo, page.body));
};
