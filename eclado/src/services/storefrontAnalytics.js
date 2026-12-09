import { IS_NON_PRODUCTION } from '../config/runtime.js';

const SITE_ORIGIN = 'https://ecladotaiwan.com';
const MEASUREMENT_ID = 'G-Y6RXD6W8GF';

let lastPage = '';
let lastPublicPage = '';

export function isStorefrontAnalyticsEnabled() {
  return !IS_NON_PRODUCTION && window.location.origin === SITE_ORIGIN;
}

function initialReferrer() {
  if (!document.referrer) return '';
  const { protocol, origin } = new URL(document.referrer);
  return (protocol === 'https:' || protocol === 'http:') && origin !== SITE_ORIGIN ? origin : '';
}

function loadGoogleTag() {
  const script = document.createElement('script');
  script.async = true;
  script.referrerPolicy = 'no-referrer';
  script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
  document.head.appendChild(script);
}

function gtag() {
  window.dataLayer.push(arguments);
}

export function pauseStorefrontAnalytics() {
  if (!lastPage) return;
  window[`ga-disable-${MEASUREMENT_ID}`] = true;
  lastPage = '';
}

export function reportStorefrontPageView(canonicalPath, title, robots) {
  if (!isStorefrontAnalyticsEnabled()) return;
  if (!canonicalPath || robots !== 'index,follow') {
    pauseStorefrontAnalytics();
    return;
  }

  // Use the page's public canonical URL and omit the visitor's query string and fragment.
  const canonical = new URL(canonicalPath, SITE_ORIGIN);
  if (canonical.origin !== SITE_ORIGIN) return;
  const pageLocation = `${SITE_ORIGIN}${canonical.pathname}`;
  if (pageLocation === lastPage) return;

  const firstPage = !lastPublicPage;
  const page = {
    page_location: pageLocation,
    page_referrer: firstPage ? initialReferrer() : lastPublicPage === pageLocation ? '' : lastPublicPage,
    page_title: title || 'ECLADO Taiwan',
  };
  window[`ga-disable-${MEASUREMENT_ID}`] = false;
  if (firstPage) {
    window.dataLayer ||= [];
    gtag('consent', 'default', {
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
    });
    // Set these before initialization so an existing Google tag configuration cannot send a raw landing URL.
    gtag('set', { ...page, send_page_view: false });
    gtag('set', 'user_data', {});
    gtag('js', new Date());
    // Keep Enhanced Measurement off for this stream. Its history events are independent of send_page_view.
    gtag('config', MEASUREMENT_ID, {
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
    });
  } else {
    gtag('set', page);
  }
  gtag('event', 'page_view', { ...page, send_to: MEASUREMENT_ID });
  if (firstPage) loadGoogleTag();
  lastPage = pageLocation;
  lastPublicPage = pageLocation;
}
