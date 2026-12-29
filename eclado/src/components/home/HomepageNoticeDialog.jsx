import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { PAGE_PATHS } from '../../app/routes.js';
import { normalizeHomepageNoticeHref } from '../../domain/homepageNoticeLinks.js';
import './HomepageNoticeDialog.css';

function hasSameCopy(first, second) {
  return first.title === second.title
    && first.content === second.content
    && first.button_text === second.button_text;
}

export default function HomepageNoticeDialog({ slides, initialIndex = 0, onDismiss, onShop }) {
  const dialog = useRef(null);
  const track = useRef(null);
  const copy = useRef(null);
  const copyTouch = useRef(null);
  const copyWheel = useRef({ lastAt: -Infinity, distance: 0, switched: false });
  const settled = useRef(initialIndex);
  const finishResize = useRef(null);
  const fadeIn = useRef(false);
  const headingId = useId();
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const [displayIndex, setDisplayIndex] = useState(initialIndex);
  const [moving, setMoving] = useState(false);
  const [imageRatios, setImageRatios] = useState({});
  const [frameRatio, setFrameRatio] = useState();
  const { imageUrl, title, content, button_text: buttonText, button_href: buttonHref } = slides[displayIndex];
  const hasCopy = Boolean(title || content || buttonText);
  const count = slides.length;
  const Action = onShop ? 'a' : 'button';

  useLayoutEffect(() => {
    const node = dialog.current;
    const gallery = track.current;
    let settleTimer;
    let touching = false;
    let previousWidth;

    function settleSlide() {
      const width = gallery.clientWidth;
      if (!width || touching) return;
      const index = Math.max(0, Math.min(count - 1, Math.round(gallery.scrollLeft / width)));
      if (Math.abs(gallery.children[index].offsetLeft - gallery.scrollLeft) > 1) return;
      settled.current = index;
      setMoving(false);
      setActiveIndex(index);
    }

    function scheduleSettle() {
      clearTimeout(settleTimer);
      if (Math.abs(gallery.children[settled.current].offsetLeft - gallery.scrollLeft) > 1) setMoving(true);
      if (!touching) settleTimer = setTimeout(settleSlide, 100);
    }

    function startTouch() {
      finishResize.current();
      touching = true;
      setMoving(true);
      clearTimeout(settleTimer);
    }

    function endTouch() {
      touching = false;
      scheduleSettle();
    }

    function alignOnResize() {
      const width = gallery.clientWidth;
      if (width === previousWidth) return;
      previousWidth = width;
      gallery.scrollTo({ left: gallery.children[settled.current].offsetLeft, behavior: 'instant' });
    }

    function finishOnWheel(event) {
      if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) finishResize.current();
    }

    // Keep each slide aligned while the frame resizes, and finish that resize before a new gesture.
    finishResize.current = () => {
      for (const animation of node.getAnimations({ subtree: true })) {
        if (animation.transitionProperty === 'width' || animation.transitionProperty === 'height') animation.finish();
      }
      alignOnResize();
    };
    node.showModal();
    alignOnResize();
    const observer = new ResizeObserver(alignOnResize);
    observer.observe(gallery);
    gallery.addEventListener('scrollend', settleSlide);
    gallery.addEventListener('scroll', scheduleSettle, { passive: true });
    gallery.addEventListener('wheel', finishOnWheel, { passive: true });
    gallery.addEventListener('touchstart', startTouch, { passive: true });
    gallery.addEventListener('touchend', endTouch, { passive: true });
    gallery.addEventListener('touchcancel', endTouch, { passive: true });
    return () => {
      clearTimeout(settleTimer);
      observer.disconnect();
      finishResize.current = null;
      gallery.removeEventListener('scrollend', settleSlide);
      gallery.removeEventListener('scroll', scheduleSettle);
      gallery.removeEventListener('wheel', finishOnWheel);
      gallery.removeEventListener('touchstart', startTouch);
      gallery.removeEventListener('touchend', endTouch);
      gallery.removeEventListener('touchcancel', endTouch);
      node.close();
    };
  }, [count]);

  useLayoutEffect(() => {
    if (!moving && displayIndex === activeIndex) setFrameRatio(imageRatios[imageUrl]);
  }, [activeIndex, displayIndex, imageRatios, imageUrl, moving]);

  useLayoutEffect(() => {
    if (displayIndex === activeIndex) return;
    const shouldFade = !hasSameCopy(slides[displayIndex], slides[activeIndex])
      && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function showNext() {
      fadeIn.current = shouldFade;
      setDisplayIndex(activeIndex);
    }

    const element = copy.current;
    if (!shouldFade || !element) {
      showNext();
      return;
    }
    let cancelled = false;
    const animation = element.animate([{ opacity: getComputedStyle(element).opacity }, { opacity: 0 }],
      { duration: 90, easing: 'ease-out', fill: 'forwards' });
    animation.finished.then(() => { if (!cancelled) showNext(); }, () => {});
    return () => {
      cancelled = true;
      animation.cancel();
    };
  }, [activeIndex, displayIndex, slides]);

  useLayoutEffect(() => {
    const element = copy.current;
    const shouldFade = fadeIn.current;
    fadeIn.current = false;
    if (!element) return;
    const paragraph = element.querySelector('p');

    function fitDescription() {
      if (!paragraph) return;
      paragraph.style.removeProperty('-webkit-line-clamp');
      const lineHeight = Number.parseFloat(getComputedStyle(paragraph).lineHeight);
      if (paragraph.scrollHeight > paragraph.clientHeight + 1) {
        paragraph.style.webkitLineClamp = String(Math.max(1, Math.floor((paragraph.clientHeight + 1) / lineHeight)));
      }
    }

    fitDescription();
    const observer = new ResizeObserver(fitDescription);
    observer.observe(element);
    const animation = shouldFade
      ? element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' })
      : null;
    document.fonts?.addEventListener('loadingdone', fitDescription);
    return () => {
      animation?.cancel();
      observer.disconnect();
      document.fonts?.removeEventListener('loadingdone', fitDescription);
    };
  }, [displayIndex]);

  function goToSlide(index) {
    const gallery = track.current;
    const slide = gallery.children[index];
    if (!slide) return;
    finishResize.current();
    if (Math.abs(slide.offsetLeft - gallery.scrollLeft) > 1) setMoving(true);
    gallery.scrollTo({ left: slide.offsetLeft, behavior: imageUrl ? 'auto' : 'instant' });
  }

  function swipeCopy(event) {
    const start = copyTouch.current;
    copyTouch.current = null;
    const end = event.changedTouches[0];
    if (!start || !end || start.identifier !== end.identifier) return;
    const dx = end.clientX - start.clientX;
    const dy = end.clientY - start.clientY;
    if (Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(dy)) goToSlide(settled.current + (dx < 0 ? 1 : -1));
  }

  function scrollCopy(event) {
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    const gesture = copyWheel.current;
    if (event.timeStamp - gesture.lastAt > 160) {
      gesture.distance = 0;
      gesture.switched = false;
    }
    gesture.lastAt = event.timeStamp;
    if (gesture.switched) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? track.current.clientWidth : 1;
    gesture.distance += event.deltaX * unit;
    if (Math.abs(gesture.distance) < 44) return;
    gesture.switched = true;
    goToSlide(settled.current + Math.sign(gesture.distance));
  }

  function followShopLink(event) {
    if (event.currentTarget.getAttribute('href') !== PAGE_PATHS.shop || event.button !== 0
      || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    dialog.current.close();
    onShop();
  }

  function actionProps(href) {
    return onShop
      ? { href: normalizeHomepageNoticeHref(href) || PAGE_PATHS.shop, onClick: followShopLink }
      : { type: 'button', onClick: () => dialog.current.close() };
  }

  return (
    <dialog ref={dialog} className="homepage-notice" onClose={() => { if (!dialog.current?.open) onDismiss(); }}
      data-image={imageUrl ? '' : undefined} data-copy={hasCopy ? '' : undefined}
      style={{ '--notice-image-ratio': frameRatio }}
      aria-labelledby={title ? headingId : undefined} aria-label={title ? undefined : '首頁通知'}>
      <button type="button" className="homepage-notice__close" autoFocus aria-label="關閉通知"
        onClick={() => dialog.current.close()}>×</button>

      <div className={`homepage-notice__media${imageUrl ? '' : ' homepage-notice__media--text-only'}`}>
        <div ref={track} className="homepage-notice__track" tabIndex={-1} aria-hidden={!imageUrl}>
          {slides.map((slide, index) => {
            const image = slide.imageUrl && (
              <img src={slide.imageUrl} alt={`通知圖片 ${index + 1}`} decoding="async"
                loading={index === initialIndex ? undefined : 'lazy'} draggable={false}
                onLoad={event => {
                  const { naturalWidth, naturalHeight } = event.currentTarget;
                  if (!naturalWidth || !naturalHeight) return;
                  const ratio = naturalWidth / naturalHeight;
                  setImageRatios(ratios => ratios[slide.imageUrl] === ratio ? ratios : { ...ratios, [slide.imageUrl]: ratio });
                }} />
            );
            return (
              <div key={index} className="homepage-notice__slide" aria-hidden={index !== activeIndex}>
                {image && !slide.button_text ? (
                  <Action {...actionProps(slide.button_href)} className="homepage-notice__image-action"
                    tabIndex={index === activeIndex ? undefined : -1} draggable={false}>{image}</Action>
                ) : image}
              </div>
            );
          })}
        </div>
        {count > 1 && (
          <div className="homepage-notice__pages" role="group" aria-label="切換通知組別">
            {slides.map((_, index) => (
              <button key={index} type="button" aria-label={`查看第 ${index + 1} 組通知`}
                aria-current={index === activeIndex ? 'true' : undefined} onClick={() => goToSlide(index)} />
            ))}
          </div>
        )}
      </div>

      {hasCopy && (
        <div ref={copy} className="homepage-notice__copy"
          onTouchStart={event => { copyTouch.current = event.touches.length === 1 ? event.touches[0] : null; }}
          onTouchEnd={swipeCopy} onTouchCancel={() => { copyTouch.current = null; }} onWheel={scrollCopy}>
          {title && <h2 id={headingId}>{title}</h2>}
          {content && <p>{content}</p>}
          {buttonText && <Action {...actionProps(buttonHref)} className="homepage-notice__action">{buttonText}</Action>}
        </div>
      )}
    </dialog>
  );
}
