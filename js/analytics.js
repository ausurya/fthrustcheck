/**
 * Analytics Module for FThrustCheck
 * - Vercel Web Analytics (official @vercel/analytics package)
 * - Optional Google Analytics 4 (GA4)
 * - Optional Microsoft Clarity
 */

import { inject } from '../node_modules/@vercel/analytics/dist/index.mjs';

export const ANALYTICS_CONFIG = {
  enableVercelAnalytics: true,
  ga4MeasurementId: '',
  clarityProjectId: '',
};

let initialized = false;
let vercelActive = false;
let ga4Active = false;
let clarityActive = false;

function isLocalEnvironment() {
  if (typeof window === 'undefined' || !window.location) return true;
  const { hostname, protocol } = window.location;
  return (
    protocol === 'file:' ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]'
  );
}

function injectScript(src, { defer = true, async = false } = {}) {
  if (typeof document === 'undefined') return;
  const existing = document.querySelector(`script[src="${src}"]`);
  if (existing) return;
  const script = document.createElement('script');
  script.src = src;
  if (defer) script.defer = true;
  if (async) script.async = true;
  document.head.appendChild(script);
}

/**
 * Initialize configured analytics providers safely.
 */
export function initAnalytics() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const isLocal = isLocalEnvironment();

  // 1. Vercel Web Analytics (official @vercel/analytics package)
  if (ANALYTICS_CONFIG.enableVercelAnalytics) {
    try {
      // The inject function automatically handles development vs production mode
      inject({ mode: isLocal ? 'development' : 'auto' });
      vercelActive = true;
    } catch (error) {
      console.warn('Failed to initialize Vercel Analytics:', error);
    }
  }

  // 2. Optional Google Analytics 4
  const gaId = (ANALYTICS_CONFIG.ga4MeasurementId || '').trim();
  if (gaId && !isLocal) {
    window.dataLayer = window.dataLayer || [];
    window.gtag =
      window.gtag ||
      function gtag() {
        window.dataLayer.push(arguments);
      };
    window.gtag('js', new Date());
    window.gtag('config', gaId, { anonymize_ip: true });
    injectScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaId)}`, {
      defer: false,
      async: true,
    });
    ga4Active = true;
  }

  // 3. Optional Microsoft Clarity
  const clarityId = (ANALYTICS_CONFIG.clarityProjectId || '').trim();
  if (clarityId && !isLocal) {
    window.clarity =
      window.clarity ||
      function clarityStub() {
        (window.clarity.q = window.clarity.q || []).push(arguments);
      };
    injectScript(`https://www.clarity.ms/tag/${encodeURIComponent(clarityId)}`, {
      defer: false,
      async: true,
    });
    clarityActive = true;
  }
}

/**
 * Track a lightweight interaction event across enabled analytics providers.
 * Never throws if analytics scripts are blocked or disabled locally.
 * @param {string} eventName
 * @param {Record<string, string | number | boolean>} [params]
 */
export function trackEvent(eventName, params = {}) {
  if (!eventName || typeof window === 'undefined') return;

  try {
    if (vercelActive && typeof window.va === 'function') {
      window.va('event', { name: eventName, data: params });
    }
    if (ga4Active && typeof window.gtag === 'function') {
      window.gtag('event', eventName, params);
    }
    if (clarityActive && typeof window.clarity === 'function') {
      window.clarity('event', eventName);
    }
  } catch {
    // Analytics must never interrupt simulation UX
  }
}
