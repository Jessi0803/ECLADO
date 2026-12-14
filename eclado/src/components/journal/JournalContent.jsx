import React, { useId } from 'react';
import { getProductSlug } from '../../app/routes.js';
import { getProductImage } from '../../domain/catalog.jsx';
import ProductAutoImage from '../product/ProductAutoImage.jsx';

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

function sectionBlocks(section) {
  if (section.blocks) return section.blocks;

  return [
    ...section.paragraphs.map(text => section.supplement ? `＊ ${text}` : text),
    ...(section.table ? [{ ...section.table, type: 'table' }] : []),
    ...(section.figure ? [{ ...section.figure, type: 'figure' }] : []),
    ...(section.notes || []).map(text => ({ type: 'note', text })),
  ];
}

function NumberedLabel({ number, label }) {
  return (
    <span className="journal-numbered-label">
      <span className="journal-label-number">{number}</span>{' '}
      <span>{label}</span>
    </span>
  );
}

function JournalTable({ table }) {
  const titleId = useId();
  const { summaryColumn } = table;
  const hasSummary = summaryColumn != null;
  const showColumn = index => !hasSummary || index === 0 || index === summaryColumn;

  return (
    <div className={table.kind === 'guide' ? 'journal-data-table journal-guide-table' : 'journal-data-table'}>
      <p className="journal-table-title" id={titleId}>{table.caption}</p>
      <table aria-labelledby={titleId} className={hasSummary ? 'journal-summary-table' : undefined}>
        <thead>
          <tr>{table.columns.filter((_, index) => showColumn(index))
            .map(column => <th scope="col" key={column}>{column}</th>)}</tr>
        </thead>
        <tbody>
          {table.rows.map(([heading, ...cells], rowIndex) => {
            const label = Array.isArray(heading) ? heading.join(' ') : heading;
            const headingId = hasSummary ? `${titleId}-row-${rowIndex}` : undefined;

            return (
              <React.Fragment key={label}>
                <tr>
                  <th scope="row" id={headingId}>
                    {Array.isArray(heading) ? (
                      <NumberedLabel number={heading[0]} label={heading[1]} />
                    ) : label}
                  </th>
                  {cells.filter((_, index) => showColumn(index + 1))
                    .map((cell, index) => <td key={index}>{cell}</td>)}
                </tr>
                {hasSummary && (
                  <tr className="journal-table-summary-details">
                    <td colSpan={2} headers={headingId}>
                      {cells.filter((_, index) => !showColumn(index + 1))
                        .map((cell, index) => <p key={index}>{cell}</p>)}
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
      {table.note && <p className="journal-data-note">＊ {table.note}</p>}
    </div>
  );
}

function JournalProductComparison({ block }) {
  const List = block.ordered ? 'ol' : 'ul';
  const columns = block.columns ?? block.items.length;
  const className = [
    'journal-product-comparison',
    block.ordered && 'journal-comparison-steps',
    block.compact && 'journal-comparison-compact',
    columns > 2 && 'journal-comparison-multiple',
  ].filter(Boolean).join(' ');

  return (
    <figure className="journal-figure">
      <List className={className} style={{ '--comparison-columns': columns }}>
        {block.items.map(item => (
          <li key={item.step ?? item.name}>
            {item.step && <span className="journal-comparison-step">{item.step}</span>}
            <div className="journal-product-comparison-image">
              <img src={item.image} alt="" loading="lazy" style={{ height: item.imageHeight }} />
            </div>
            <div className="journal-comparison-copy">
              {item.number ? <NumberedLabel number={item.number} label={item.name} /> : <span>{item.name}</span>}
              {item.detail && <span className="journal-comparison-detail">{item.detail}</span>}
            </div>
          </li>
        ))}
      </List>
      <figcaption>{block.caption}</figcaption>
    </figure>
  );
}

function ArticleBlock({ block }) {
  if (typeof block === 'string') return <p>{block}</p>;
  switch (block.type) {
    case 'table':
      return <JournalTable table={block} />;
    case 'figure':
      return (
        <figure className={block.width < block.height ? 'journal-figure journal-figure-portrait' : 'journal-figure'}>
          <img src={block.src} alt={block.alt === block.caption ? '' : block.alt} width={block.width} height={block.height} loading="lazy" />
          <figcaption>
            <span>{block.caption}</span>
            {block.note && <p className="journal-section-note">＊ {block.note}</p>}
          </figcaption>
        </figure>
      );
    case 'product-comparison':
      return <JournalProductComparison block={block} />;
    case 'list': {
      const List = block.ordered ? 'ol' : 'ul';
      return <List className="journal-article-list">{block.items.map(item => <li key={item}>{item}</li>)}</List>;
    }
    case 'subheading':
      return <h3 className="journal-section-heading">{block.text}</h3>;
    case 'note':
      return <p className="journal-section-note">＊ {block.text}</p>;
    default:
      return null;
  }
}

export function JournalSections({ article, catalogProducts = [] }) {
  return (
    <>
      {article.sections.map(section => (
        <section key={section.heading} className={section.supplement ? 'journal-supplement' : section.callout ? 'journal-callout' : undefined}>
          <h2>{section.heading}</h2>
          {sectionBlocks(section).map((block, index) => <ArticleBlock block={block} key={index} />)}
          {section.recommendations && (
            <JournalRecommendations recommendations={section.recommendations} products={catalogProducts} />
          )}
        </section>
      ))}
      {article.closingNote && <p className="journal-section-note">＊ {article.closingNote}</p>}
    </>
  );
}

export function JournalProducts({ article, catalogProducts = [], onOpenProduct }) {
  if (!article.relatedProducts?.length) return null;

  const collection = article.productCollection || { href: '/shop', label: '看全部商品' };

  return (
    <section className="journal-products" aria-labelledby="journal-products-title">
      <h2 id="journal-products-title">相關商品</h2>
      <div className="journal-products-grid">
        {article.relatedProducts.map(product => (
          <a
            className="journal-product"
            href={`/products/${encodeURIComponent(product.slug)}`}
            key={product.slug}
            onClick={event => {
              if (!onOpenProduct || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onOpenProduct(product);
            }}
          >
            {product.catalogImage ? (
              <div className="journal-product-catalog-image">
                <ProductAutoImage
                  src={product.catalogImage}
                  alt=""
                  product={catalogProducts.find(item => getProductSlug(item) === product.slug) ?? { nameZh: product.name }}
                  mode="list"
                  style={{ width:'100%', height:'100%', objectFit:'contain', display:'block' }}
                />
              </div>
            ) : <img src={product.image} alt="" loading="lazy" />}
            <div className="journal-product-copy">
              <h3>{product.name}</h3>
              <p>{product.description}</p>
              <span>查看商品 <span aria-hidden="true">↗</span></span>
            </div>
          </a>
        ))}
      </div>
      <div className="journal-product-collection">
        <a href={collection.href}>{collection.label} <span aria-hidden="true">→</span></a>
      </div>
    </section>
  );
}
