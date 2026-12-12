export const MV_RENDER_CONCURRENCY = [1, 2, 3, 4];

export function mvRenderConcurrency(value) {
  return MV_RENDER_CONCURRENCY.includes(value) ? value : 2;
}

const maxRetries = 8;

export async function runMvRenderQueue(indices, { concurrency, signal, predecessorOf, render, wait, onSettled, onBackoff }) {
  const pending = new Set(indices);
  const retries = new Map();
  let parallel = mvRenderConcurrency(concurrency);

  while (pending.size && !signal.aborted) {
    const ready = [...pending].filter((index) => !pending.has(predecessorOf(index))).slice(0, parallel);
    const results = await Promise.all(ready.map(async (index) => ({ index, job: await render(index) })));
    if (signal.aborted) return;

    const quoteChanged = results.find(({ job }) => job?.errorCode === 'video_quote_changed');
    if (quoteChanged) return quoteChanged.job;

    const admitted = results.filter(({ job }) => job?.upstreamId || job?.status === 'completed').length;
    let limited = false;
    let delaySeconds = 0;
    for (const { index, job } of results) {
      const rejected = job?.status === 'failed' && job.errorStage === 'provider_submit' && !job.upstreamId;
      const atCapacity = rejected && job.errorCode === 'concurrency_limit_exceeded';
      const tooFrequent = rejected && job.errorCode === 'rate_limit_exceeded';
      const attempts = retries.get(index) || 0;
      if ((!atCapacity && !tooFrequent) || attempts >= maxRetries) {
        pending.delete(index);
        onSettled(index);
        continue;
      }

      retries.set(index, attempts + 1);
      limited ||= atCapacity;
      const delay = tooFrequent ? job.retryAfterSeconds || 60 : admitted ? 0 : Math.min(60, 15 * 2 ** attempts);
      delaySeconds = Math.max(delaySeconds, delay);
    }

    if (limited) parallel = Math.max(1, Math.min(parallel - 1, admitted));
    if (limited || delaySeconds) onBackoff({ limited, parallel, delaySeconds });
    if (delaySeconds) await wait(delaySeconds * 1000, signal);
  }
}
