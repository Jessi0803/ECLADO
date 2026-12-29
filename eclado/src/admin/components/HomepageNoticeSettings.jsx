import React, { useEffect, useRef, useState } from 'react';
import HomepageNoticeDialog from '../../components/home/HomepageNoticeDialog.jsx';
import { HOMEPAGE_NOTICE_LINK_MAX_LENGTH, normalizeHomepageNoticeHref } from '../../domain/homepageNoticeLinks.js';
import { adminFieldLabelStyle, adminFieldInputStyle } from './adminFieldStyles.js';
import {
  fetchHomepageNotice,
  HOMEPAGE_NOTICE_IMAGE_TYPES,
  HOMEPAGE_NOTICE_MAX_SLIDES,
  HOMEPAGE_NOTICE_SOURCE_MB,
  homepageNoticeImageUrl,
  prepareHomepageNoticeImage,
  saveHomepageNotice,
} from '../../services/homepageNotice.js';
import './ProductDescriptionImagesField.css';
import './HomepageNoticeSettings.css';

const textFields = [
  { key: 'title', label: '標題', maxLength: 80 },
  { key: 'content', label: '內容', maxLength: 500, rows: 5 },
  { key: 'button_text', label: '按鈕文字', maxLength: 30 },
];
const labelStyle = { ...adminFieldLabelStyle, marginTop: 16 };
const inputStyle = { ...adminFieldInputStyle, display: 'block' };
const helpStyle = { fontSize: 12, color: 'var(--mid)', lineHeight: 1.8, marginTop: 8 };

function toForm({ slides, ...fields }) {
  return {
    ...fields,
    slides: slides.map(({ image_path: path, ...copy }) => ({
      ...copy,
      button_href: copy.button_href ?? '',
      id: crypto.randomUUID(),
      image: path ? { path, url: homepageNoticeImageUrl(path) } : null,
    })),
  };
}

function trimSlide(slide) {
  return { ...slide, title: slide.title.trim(), content: slide.content.trim(), button_text: slide.button_text.trim(),
    button_href: normalizeHomepageNoticeHref(slide.button_href) };
}

function hasContent({ image, title, content, button_text }) {
  return Boolean(image || title || content || button_text);
}

export default function HomepageNoticeSettings() {
  const [form, setForm] = useState(null);
  const [activeId, setActiveId] = useState(null);
  const [working, setWorking] = useState('');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const localUrls = useRef(new Set());
  const fileInput = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const urls = localUrls.current;
    async function load() {
      try {
        const { data, error } = await fetchHomepageNotice({ signal: controller.signal });
        if (error) throw error;
        if (!controller.signal.aborted) {
          const loaded = toForm(data);
          setForm(loaded);
          setActiveId(loaded.slides[0]?.id ?? null);
        }
      } catch {
        if (!controller.signal.aborted) setError('無法載入首頁通知設定，請確認已安裝資料庫遷移後重新整理。');
      }
    }
    load();
    return () => {
      controller.abort();
      urls.forEach(url => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  const activeIndex = form?.slides.findIndex(slide => slide.id === activeId) ?? -1;
  const activeSlide = form?.slides[activeIndex];
  const previewSlides = form?.slides.map(trimSlide).filter(hasContent) ?? [];

  function update(key, value) {
    setForm(current => ({ ...current, [key]: value }));
    setSaved(false);
    setError('');
  }

  function updateSlide(id, updateFields) {
    setForm(current => ({
      ...current,
      slides: current.slides.map(slide => slide.id === id ? { ...slide, ...updateFields } : slide),
    }));
    setSaved(false);
    setError('');
  }

  function releaseImage(image) {
    if (image && localUrls.current.delete(image.url)) URL.revokeObjectURL(image.url);
  }

  function releaseUnusedImage({ id, image }) {
    if (image && !form.slides.some(slide => slide.id !== id && slide.image?.url === image.url)) {
      releaseImage(image);
    }
  }

  function addSlide(source = null) {
    if (form.slides.length >= HOMEPAGE_NOTICE_MAX_SLIDES) return;
    const copy = source ?? { image: null, title: '', content: '', button_text: '', button_href: '' };
    const slide = { ...copy, id: crypto.randomUUID() };
    const slides = [...form.slides];
    slides.splice(source ? activeIndex + 1 : slides.length, 0, slide);
    update('slides', slides);
    setActiveId(slide.id);
  }

  function removeSlide(index) {
    const removed = form.slides[index];
    const slides = form.slides.filter(slide => slide.id !== removed.id);
    update('slides', slides);
    if (removed.id === activeId) setActiveId(slides[Math.min(index, slides.length - 1)]?.id ?? null);
    releaseUnusedImage(removed);
  }

  function moveSlide(index, target) {
    const slides = [...form.slides];
    [slides[index], slides[target]] = [slides[target], slides[index]];
    update('slides', slides);
  }

  async function chooseImage(event) {
    const input = event.currentTarget;
    const file = input.files[0];
    input.value = '';
    if (!file || working) return;
    setError('');
    setWorking('preparing');
    try {
      const image = await prepareHomepageNoticeImage(file);
      if (!input.isConnected) return;
      const url = URL.createObjectURL(image.file);
      localUrls.current.add(url);
      updateSlide(activeSlide.id, { image: { ...image, url } });
      releaseUnusedImage(activeSlide);
    } catch (error) {
      setError(error.message);
    } finally {
      setWorking('');
    }
  }

  async function save(event) {
    event.preventDefault();
    if (!form || working) return;
    setSaved(false);
    setError('');
    const slides = form.slides.map(trimSlide);
    if (form.enabled && !slides.length) {
      setError('請至少新增一組通知，再啟用彈窗。');
      return;
    }
    const emptyIndex = slides.findIndex(slide => !hasContent(slide));
    if (emptyIndex !== -1) {
      setActiveId(slides[emptyIndex].id);
      setError(`第 ${emptyIndex + 1} 組至少要有一張圖片或一項文案。`);
      return;
    }
    const invalidLinkIndex = slides.findIndex(slide => slide.button_href === null);
    if (invalidLinkIndex !== -1) {
      setActiveId(slides[invalidLinkIndex].id);
      setError(`第 ${invalidLinkIndex + 1} 組的通知連結請使用本站網址，或以「/」開頭的站內路徑。`);
      return;
    }
    setWorking('saving');
    try {
      const data = await saveHomepageNotice({ ...form, slides });
      const loaded = toForm(data);
      setForm(loaded);
      setActiveId(loaded.slides[activeIndex]?.id ?? loaded.slides[0]?.id ?? null);
      form.slides.forEach(slide => releaseImage(slide.image));
      setSaved(true);
    } catch (error) {
      setError(`儲存失敗：${error.message}`);
    } finally {
      setWorking('');
    }
  }

  return (
    <form onSubmit={save} aria-label="首頁通知彈窗"
      style={{ maxWidth: 720, padding: 24, marginBottom: 24, background: 'var(--white)', border: '1px solid var(--border)' }}>
      <h2 style={{ fontSize: 18, marginBottom: 18 }}>首頁通知彈窗</h2>
      {form && (
        <fieldset disabled={Boolean(working)} style={{ border: 0, minInlineSize: 0 }}>
          <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13 }}>
            <input type="checkbox" role="switch" checked={form.enabled}
              onChange={event => update('enabled', event.target.checked)} />
            啟用首頁通知彈窗
          </label>
          <p style={helpStyle}>儲存並啟用後，同一個瀏覽分頁只會看到同一版通知一次。</p>

          <div className="homepage-notice-settings__group-header">
            <h3 style={{ ...adminFieldLabelStyle, margin: 0, fontWeight: 400 }}>通知組別（{form.slides.length}／{HOMEPAGE_NOTICE_MAX_SLIDES}）</h3>
            <div className="homepage-notice-settings__group-actions">
              <button type="button" className="admin-secondary-btn"
                disabled={!activeSlide || form.slides.length >= HOMEPAGE_NOTICE_MAX_SLIDES}
                onClick={() => addSlide(activeSlide)}>複製一組通知</button>
              <button type="button" className="admin-secondary-btn" disabled={form.slides.length >= HOMEPAGE_NOTICE_MAX_SLIDES}
                onClick={() => addSlide()}>新增一組通知</button>
            </div>
          </div>
          {form.slides.length > 0 && (
            <ul className="admin-description-image-list homepage-notice-settings__groups" aria-label="通知組別順序">
              {form.slides.map((slide, index) => (
                <li key={slide.id}>
                  <button type="button" className="homepage-notice-settings__select"
                    aria-pressed={slide.id === activeId} aria-controls={slide.id === activeId ? 'homepage-notice-group' : undefined}
                    onClick={() => setActiveId(slide.id)}>
                    {slide.image && <span className="admin-description-thumbnail"><img src={slide.image.url} alt="" /></span>}
                    <span className="homepage-notice-settings__group-name">第 {index + 1} 組{slide.title.trim() ? ` · ${slide.title.trim()}` : ''}</span>
                  </button>
                  <div className="admin-description-image-actions">
                    <button type="button" aria-label={`第 ${index + 1} 組上移`}
                      disabled={index === 0} onClick={() => moveSlide(index, index - 1)}>↑</button>
                    <button type="button" aria-label={`第 ${index + 1} 組下移`}
                      disabled={index === form.slides.length - 1} onClick={() => moveSlide(index, index + 1)}>↓</button>
                    <button type="button" aria-label={`刪除第 ${index + 1} 組`} onClick={() => removeSlide(index)}>刪除</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {activeSlide && (
            <fieldset id="homepage-notice-group" className="homepage-notice-settings__editor" key={activeId}>
              <legend>編輯第 {activeIndex + 1} 組</legend>
              <label htmlFor="homepage-notice-images" style={adminFieldLabelStyle}>通知圖片（選填）</label>
              <input id="homepage-notice-images" ref={fileInput} type="file" accept={HOMEPAGE_NOTICE_IMAGE_TYPES.join(',')}
                onChange={chooseImage} aria-describedby="homepage-notice-images-help" style={{ ...inputStyle, cursor: 'pointer' }} />
              <p id="homepage-notice-images-help" style={{ fontSize: 11, color: 'var(--mid)', marginTop: 6 }}>
                每組可選 1 張 JPG、PNG 或 WebP，原圖上限 {HOMEPAGE_NOTICE_SOURCE_MB} MB。重新選檔可替換圖片。
              </p>
              {activeSlide.image && (
                <div className="homepage-notice-settings__image">
                  <div className="admin-description-thumbnail"><img src={activeSlide.image.url} alt="本組通知圖片" /></div>
                  {activeSlide.image.name && <span>{activeSlide.image.name}</span>}
                  <button type="button" className="admin-secondary-btn" onClick={() => {
                    updateSlide(activeId, { image: null });
                    releaseUnusedImage(activeSlide);
                    fileInput.current?.focus();
                  }}>移除圖片</button>
                </div>
              )}
              {textFields.map(({ key, label, maxLength, rows }) => {
                const id = `homepage-notice-${key}`;
                const props = { id, value: activeSlide[key], maxLength, onChange: event => updateSlide(activeId, { [key]: event.target.value }) };
                return (
                  <div key={key}>
                    <label htmlFor={id} style={labelStyle}>{label}（選填）</label>
                    {rows
                      ? <textarea {...props} rows={rows} style={{ ...inputStyle, lineHeight: 1.8, resize: 'vertical' }} />
                      : <input {...props} style={inputStyle} />}
                  </div>
                );
              })}
              <label htmlFor="homepage-notice-button-href" style={labelStyle}>通知連結（選填）</label>
              <input id="homepage-notice-button-href" value={activeSlide.button_href} maxLength={HOMEPAGE_NOTICE_LINK_MAX_LENGTH}
                onChange={event => updateSlide(activeId, { button_href: event.target.value })}
                placeholder="/shop" autoComplete="off" spellCheck={false} style={inputStyle}
                aria-describedby="homepage-notice-button-help" />
              <p id="homepage-notice-button-help" style={helpStyle}>
                有按鈕文字時，點按鈕開啟連結。按鈕文字留空時，可點圖片開啟。可填本站網址或以「/」開頭的站內路徑，留空會前往所有產品。
              </p>
            </fieldset>
          )}
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 18 }}>
            <button type="submit" className="admin-primary-btn">{working === 'saving' ? '儲存中…' : '儲存首頁通知設定'}</button>
            <button type="button" className="admin-secondary-btn" disabled={!previewSlides.length}
              onClick={() => setPreview(Math.max(0, previewSlides.findIndex(slide => slide.id === activeId)))}>預覽首頁通知</button>
          </div>
        </fieldset>
      )}
      {((!form && !error) || working === 'preparing') && (
        <p role="status" style={helpStyle}>{working ? '圖片處理中…' : '載入中…'}</p>
      )}
      {error && <p role="alert" style={{ color: 'var(--red)', fontSize: 13, marginTop: 16 }}>{error}</p>}
      {saved && <p role="status" style={{ color: 'var(--green)', fontSize: 13, marginTop: 16 }}>首頁通知設定已儲存。</p>}
      {preview !== null && <HomepageNoticeDialog slides={previewSlides.map(slide => ({
        ...slide, imageUrl: slide.image?.url,
      }))} initialIndex={preview} onDismiss={() => setPreview(null)} />}
    </form>
  );
}
