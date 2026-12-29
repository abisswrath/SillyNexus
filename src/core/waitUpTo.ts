/** Waits for `job` to end, however it ends, for at most `ms`. `skip` and an abort of `signal` end the wait at once. */
export function waitUpTo(job: Promise<unknown>, ms: number, signal: AbortSignal): { done: Promise<void>; skip: () => void } {
  let skip = () => {};
  const done = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    skip = () => { clearTimeout(timer); resolve(); };
  });
  void job.then(skip, skip);
  if (signal.aborted) skip();
  else signal.addEventListener('abort', skip, { once: true });
  return { done, skip };
}
