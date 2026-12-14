import React, { useEffect } from 'react';
import { JOURNAL_ARTICLES, JOURNAL_DISCLAIMER, getJournalArticle } from '../data/journalArticles.js';
import useDocumentMeta from '../hooks/useDocumentMeta.js';
import { getProductSlug } from '../app/routes.js';
import { getProductImage } from '../domain/catalog.jsx';
import ProductAutoImage from '../components/product/ProductAutoImage.jsx';

function JournalRecommendations({ recommendations, products }) {
  const { products: recommendationsList, category } = recommendations;
  return (
    <div className="journal-recommendations">
      <div className="journal-product-links">
        {recommendationsList.map(({ slug, label, note }) => {
          const product = products.find(item => getProductSlug(item) === slug);
          const image = getProductImage(product, 480);
          return (
            <a className="journal-product-card" href={`/products/${encodeURIComponent(slug)}`} key={slug}>
              {image && <span className="journal-product-image" aria-hidden="true">
                <ProductAutoImage src={image} alt="" product={product} mode="list" style={{ width:'100%', height:'100%' }} />
              </span>}
              <span className="journal-product-copy">
                <span className="journal-product-name">{product?.nameZh || label}</span>
                <span className="journal-product-note">{note}</span>
                <span className="journal-product-action">查看商品 <span aria-hidden="true">↗</span></span>
              </span>
            </a>
          );
        })}
      </div>
      <a className="journal-category-link" href={category.href}>{category.label}<span aria-hidden="true">→</span></a>
    </div>
  );
}

export default function JournalArticlePage({ articleSlug, products = [], onBack, onOpenArticle }) {
  const article = getJournalArticle(articleSlug);
  useDocumentMeta({
    title: article ? `${article.title}｜ECLADO 保養專欄` : '找不到文章｜ECLADO',
    description: article?.seoDescription || 'ECLADO 保養專欄',
    canonicalPath: article ? `/journal/${article.slug}` : undefined,
    image: article?.img,
    type: 'article',
    robots: article ? 'index,follow' : 'noindex,nofollow',
    jsonLd: article ? [
      {
        '@context': 'https://schema.org',
        '@type': 'Article',
        headline: article.title,
        description: article.seoDescription || article.excerpt,
        image: new URL(article.img, 'https://ecladotaiwan.com').href,
        mainEntityOfPage: `https://ecladotaiwan.com/journal/${article.slug}`,
        author: { '@type': 'Organization', name: 'ECLADO Taiwan' },
        publisher: { '@type': 'Organization', name: 'ECLADO Taiwan' },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: '首頁', item: 'https://ecladotaiwan.com/' },
          { '@type': 'ListItem', position: 2, name: '保養專欄', item: 'https://ecladotaiwan.com/journal' },
          { '@type': 'ListItem', position: 3, name: article.title, item: `https://ecladotaiwan.com/journal/${article.slug}` },
        ],
      },
    ] : [],
  });

  useEffect(() => { window.scrollTo({ top:0, left:0, behavior:'auto' }); }, [articleSlug]);

  if (!article) {
    return (
      <main style={{ minHeight:'70vh', padding:'150px 24px 100px', textAlign:'center' }}>
        <h1 style={{ fontFamily:'var(--font-display)', fontSize:38, fontWeight:300, marginBottom:20 }}>找不到此文章</h1>
        <button onClick={onBack} style={{ border:'1px solid var(--black)', background:'var(--black)', color:'var(--white)', padding:'12px 24px', cursor:'pointer' }}>返回保養專欄</button>
      </main>
    );
  }

  const currentIndex = JOURNAL_ARTICLES.findIndex(item => item.slug === article.slug);
  const previous = currentIndex > 0 ? JOURNAL_ARTICLES[currentIndex - 1] : null;
  const next = currentIndex < JOURNAL_ARTICLES.length - 1 ? JOURNAL_ARTICLES[currentIndex + 1] : null;
  const related = JOURNAL_ARTICLES.filter(item => item.slug !== article.slug).slice(0, 3);

  return (
    <main style={{ background:'var(--white)', minHeight:'100vh', paddingTop:68 }}>
      <article>
        <header style={{ maxWidth:900, margin:'0 auto', padding:'70px 24px 48px', textAlign:'center' }}>
          <nav aria-label="麵包屑" style={{ marginBottom:34 }}>
            <a href="/" style={{ color:'var(--dark)', fontSize:11, textDecoration:'none' }}>首頁</a>
            <span aria-hidden="true" style={{ margin:'0 8px', color:'var(--mid)' }}>›</span>
            <a href="/journal" onClick={event => { event.preventDefault(); onBack(); }} style={{ color:'var(--dark)', fontSize:11, textDecoration:'none', borderBottom:'1px solid var(--mid)', paddingBottom:4 }}>保養專欄</a>
          </nav>
          <p style={{ fontSize:10, letterSpacing:'0.2em', color:'var(--accent)', marginBottom:18 }}>{article.category}</p>
          <h1 style={{ fontFamily:'var(--font-display)', fontSize:'clamp(34px,5.4vw,68px)', fontWeight:300, lineHeight:1.18, color:'var(--black)', marginBottom:24 }}>{article.title}</h1>
          <p style={{ maxWidth:650, margin:'0 auto', fontSize:15, lineHeight:1.9, color:'var(--dark)' }}>{article.excerpt}</p>
        </header>

        <div style={{ maxWidth:1120, margin:'0 auto', padding:'0 24px' }} className="px-page">
          <picture className={article.mobileImg ? 'journal-responsive-cover' : undefined}>
            {article.mobileImg && <source media="(max-width: 640px)" srcSet={article.mobileImg} />}
            <img src={article.img} alt="" style={{ width:'100%', maxHeight:620, aspectRatio:'16 / 9', objectFit:article.imageFit || 'cover', background:article.imageBackground || 'var(--off-white)', display:'block' }} />
          </picture>
        </div>

        <div className="journal-article-body">
          {article.sections.map(section => (
            <section key={section.heading} className={section.supplement ? 'journal-supplement' : section.callout ? 'journal-callout' : undefined}>
              <h2>{section.heading}</h2>
              {section.paragraphs.map(paragraph => <p key={paragraph}>{section.supplement ? '＊ ' : ''}{paragraph}</p>)}
              {section.table && <div className={section.table.kind === 'guide' ? 'journal-data-table journal-guide-table' : 'journal-data-table'}>
                <table>
                  <caption>{section.table.caption}</caption>
                  <thead><tr>{section.table.columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
                  <tbody>{section.table.rows.map(row => <tr key={row[0]}>
                    {row.map((cell, index) => index === 0
                      ? <th scope="row" key={index}>{cell}</th>
                      : <td key={index}>{cell}</td>)}
                  </tr>)}</tbody>
                </table>
                {section.table.note && <p className="journal-data-note">＊ {section.table.note}</p>}
              </div>}
              {section.figure && <figure className="journal-figure">
                <img src={section.figure.src} alt={section.figure.alt} loading="lazy" />
                <figcaption>
                  <span>{section.figure.caption}</span>
                  {section.figure.note && <p className="journal-section-note">＊ {section.figure.note}</p>}
                </figcaption>
              </figure>}
              {section.notes?.map(note => <p className="journal-section-note" key={note}>＊ {note}</p>)}
              {section.recommendations && (
                <JournalRecommendations recommendations={section.recommendations} products={products} />
              )}
            </section>
          ))}

          <aside className="journal-disclaimer">
            <span>閱讀提醒</span>
            <p>{JOURNAL_DISCLAIMER}</p>
          </aside>
        </div>
      </article>

      <nav aria-label="文章導覽" className="journal-prev-next">
        <div>
          {previous && <a href={`/journal/${previous.slug}`} onClick={event => { event.preventDefault(); onOpenArticle(previous); }}><span>上一篇</span>{previous.title}</a>}
        </div>
        <div style={{ textAlign:'right' }}>
          {next && <a href={`/journal/${next.slug}`} onClick={event => { event.preventDefault(); onOpenArticle(next); }}><span>下一篇</span>{next.title}</a>}
        </div>
      </nav>

      <section style={{ background:'var(--off-white)', padding:'72px 0 88px', borderTop:'1px solid var(--light)' }}>
        <div style={{ maxWidth:1120, margin:'0 auto', padding:'0 24px' }} className="px-page">
          <p style={{ fontSize:10, letterSpacing:'0.22em', color:'var(--accent)', marginBottom:10 }}>RELATED JOURNAL</p>
          <h2 style={{ fontFamily:'var(--font-display)', fontSize:32, fontWeight:300, marginBottom:32 }}>延伸閱讀</h2>
          <div className="journal-related-grid">
            {related.map(item => (
              <a key={item.slug} href={`/journal/${item.slug}`} onClick={event => { event.preventDefault(); onOpenArticle(item); }} style={{ color:'inherit', textDecoration:'none' }}>
                <img src={item.img} alt="" style={{ width:'100%', aspectRatio:'16 / 9', background:item.imageBackground, objectFit:item.imageFit || 'cover', display:'block', marginBottom:14 }} />
                <span style={{ fontSize:10, color:'var(--accent)', letterSpacing:'0.12em' }}>{item.category}</span>
                <h3 style={{ fontFamily:'var(--font-display)', fontSize:19, fontWeight:300, lineHeight:1.45, marginTop:8 }}>{item.title}</h3>
              </a>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
