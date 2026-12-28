const UPDATE_CHECK_MS = 20 * 60 * 1000;

type Listener = () => void;

const listeners = new Set<Listener>();
let started = false;
let updateReady = false;

export function onPwaUpdate(listener: Listener): () => void {
  listeners.add(listener);
  if (updateReady) listener();
  return () => listeners.delete(listener);
}

export function reloadForUpdate(): void {
  window.location.reload();
}

/** A till runs all day without a page load, so the browser would never re-read sw.js on its own. */
export function startPwaUpdateWatch(): void {
  if (started || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  started = true;

  // A page that loads with no controller at all is a first install, not an update.
  const wasControlled = Boolean(navigator.serviceWorker.controller);

  // registerSW.js registers on window load, so mount-time getRegistration() would find nothing.
  navigator.serviceWorker.ready.then((registration) => {
    const check = () => {
      void registration.update();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };

    document.addEventListener('visibilitychange', onVisible);
    window.setInterval(check, UPDATE_CHECK_MS);
    check();

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!wasControlled || updateReady) return;
      updateReady = true;
      listeners.forEach((listener) => listener());
    });
  });
}
