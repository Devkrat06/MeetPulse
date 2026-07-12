/**
 * content.js
 *
 * Injected into Google Meet pages. Shows a small cosmetic badge
 * indicating the Meet Logger extension is active.
 *
 * The actual recording controls live in the extension popup (popup.html).
 * This script does NOT handle any recording logic.
 */

(function () {
  'use strict';

  const BADGE_ID = 'meet-logger-badge';

  // Don't inject twice
  if (document.getElementById(BADGE_ID)) return;

  function injectBadge() {
    const badge = document.createElement('div');
    badge.id = BADGE_ID;
    badge.textContent = 'Logger Active';
    badge.style.cssText = `
      position: fixed;
      top: 12px;
      right: 12px;
      z-index: 999999;
      padding: 4px 10px;
      border-radius: 6px;
      background: rgba(0, 0, 0, 0.6);
      color: #fff;
      font-size: 11px;
      font-weight: 500;
      pointer-events: none;
      opacity: 0.7;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      transition: opacity 0.3s;
    `;
    document.body.appendChild(badge);

    // Fade out after 3 seconds
    setTimeout(() => {
      badge.style.opacity = '0';
      setTimeout(() => badge.remove(), 500);
    }, 3000);

    console.log('[Meet Logger] Extension active on this page');
  }

  // Wait for page load
  if (document.readyState === 'complete') {
    injectBadge();
  } else {
    window.addEventListener('load', injectBadge);
  }
})();
