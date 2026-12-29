interface ScreenLock { readonly released: boolean; release(): Promise<void> }

/** The part of `window` this needs. Browsers without HTTPS or without the feature have no `wakeLock`. */
export interface AwakeWindow {
  navigator: { wakeLock?: { request(type: 'screen'): Promise<ScreenLock> } };
  document: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
}

/** Keeps the screen on until the returned function is called. A phone that goes to sleep cuts the reply it was receiving. */
export function keepAwake({ navigator, document }: AwakeWindow): () => void {
  let wanted = true;
  let lock: ScreenLock | undefined;
  const ask = async () => {
    if (document.visibilityState !== 'visible' || (lock && !lock.released)) return;
    try {
      const got = await navigator.wakeLock?.request('screen');
      if (wanted) lock = got;
      else await got?.release();
    } catch { /* Refused, for example with a low battery. The reply goes on as before. */ }
  };
  void ask();
  // Leaving the app ends the lock, so coming back asks for another one.
  document.addEventListener('visibilitychange', ask);
  return () => {
    wanted = false;
    document.removeEventListener('visibilitychange', ask);
    void lock?.release().catch(() => undefined);
  };
}
