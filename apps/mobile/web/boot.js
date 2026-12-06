// Start-up helpers kept out of index.html so the Content-Security-Policy needs no inline scripts.

// The HTML loading screen goes away once Flutter has drawn its first frame.
window.addEventListener('flutter-first-frame', () => {
  const boot = document.getElementById('boot');
  if (!boot) return;
  boot.style.opacity = '0';
  setTimeout(() => boot.remove(), 250);
});

// Android Chrome offers installation through this event, possibly before Flutter has started. Keep
// it (instead of Chrome's own mini-bar) so the app's install offer can show the dialog later
// (lib/core/platform/browser_web.dart).
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  window.plengoInstallPrompt = event;
  window.dispatchEvent(new Event('plengo-installable'));
});

// Offline-fallback service worker (spec §24). An installed home-screen app is often resumed rather
// than reloaded, so it also looks for a new deploy whenever it comes back to the foreground.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('sw.js')
      .then((registration) => {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') registration.update().catch(() => {});
        });
      })
      .catch(() => {});
  });
}
