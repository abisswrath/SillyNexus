/** Something open on the screen that the Back button closes. */
export interface BackLayer {
  /** `false`: it cannot close now, so it stays open. A promise may say so later. */
  close: () => void | boolean | Promise<void | boolean>;
  /** Saved with this layer's entry in the browser history. */
  state?: Readonly<Record<string, unknown>>;
}

/** The part of `window` this needs. */
export interface BackWindow {
  history: Pick<History, 'state' | 'pushState' | 'replaceState' | 'go'>;
  addEventListener(type: 'popstate', listener: () => void): void;
}

/**
 * One browser history entry for each open layer, so the phone's Back button takes the entry on top and its layer closes instead
 * of the app. A layer closed in any other way gives its entry back. Entries left over from before a reload are removed at once.
 * `patience`: milliseconds for a step or a layer to do what it said, so that one that never does cannot switch Back off for good.
 */
export function createBackStack(win: BackWindow, patience = 1000) {
  const layers: (BackLayer & { closing?: boolean })[] = [];
  const depth = () => Number((win.history.state as { back?: unknown } | null)?.back) || 0;
  /** The entry we believe we are on. Finding ourselves below it means that Back was pressed. */
  let at = depth();
  let travelling: ReturnType<typeof setTimeout> | undefined;
  let queued = false;
  const standing = () => layers.filter((layer) => !layer.closing);

  const settle = () => {
    queued = false;
    if (travelling) return;
    const open = standing();
    at = depth();
    if (at > open.length) {
      travelling = setTimeout(() => {
        // There was nothing below to go to, so this entry is the lowest one.
        travelling = undefined;
        win.history.replaceState(null, '');
        settle();
      }, patience);
      win.history.go(open.length - at);
      at = open.length;
      return;
    }
    for (const layer of open.slice(at)) win.history.pushState({ ...layer.state, back: ++at }, '');
  };
  /** Closing one thing and opening another in the same moment then leaves the history alone. */
  const soon = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(settle);
  };

  const closeTop = (): boolean => {
    const top = standing().at(-1);
    const answer = top?.close();
    if (!top || answer === false) return false;
    top.closing = true;
    void Promise.resolve(answer).catch(() => false).then(async (closed) => {
      if (closed !== false) await new Promise((resolve) => { setTimeout(resolve, patience); });
      // Still on the screen, whatever it said: it needs its entry back.
      if (!layers.includes(top)) return;
      top.closing = false;
      soon();
    });
    return true;
  };

  win.addEventListener('popstate', () => {
    clearTimeout(travelling);
    travelling = undefined;
    const pressed = at - depth();
    at = depth();
    for (let n = 0; n < pressed && closeTop(); n++);
    settle();
  });
  soon();

  return {
    /** Call the result once the layer is closed. `below`: under everything else, whatever opened first. */
    add(layer: BackLayer, below = false): () => void {
      const own = { ...layer };
      if (below) layers.unshift(own); else layers.push(own);
      soon();
      return () => {
        layers.splice(layers.indexOf(own), 1);
        soon();
      };
    },
  };
}
