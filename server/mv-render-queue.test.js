import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTick } from 'node:timers/promises';
import { mvRenderConcurrency, runMvRenderQueue } from '../src/mv-render-queue.js';

const completed = { status: 'completed', upstreamId: 'video_example' };
const rejection = (errorCode, retryAfterSeconds) => ({ status: 'failed', errorStage: 'provider_submit', errorCode, retryAfterSeconds });
const defaults = () => ({
  concurrency: mvRenderConcurrency(),
  signal: new AbortController().signal,
  predecessorOf: () => null,
  onSettled: () => {},
  onBackoff: () => {},
  wait: () => assert.fail('unexpected wait'),
});

test('the MV queue runs two independent renders at once and waits for a shot that uses a predecessor', async () => {
  const started = [];
  const finish = new Map();
  const running = runMvRenderQueue([0, 1, 2, 3], {
    ...defaults(),
    predecessorOf: (index) => index === 1 ? 0 : null,
    render: (index) => {
      started.push(index);
      return new Promise((resolve) => finish.set(index, resolve));
    },
  });
  assert.deepEqual(started, [0, 2]);
  finish.get(0)(completed);
  finish.get(2)(completed);
  await nextTick();
  assert.deepEqual(started, [0, 2, 1, 3]);
  finish.get(1)(completed);
  finish.get(3)(completed);
  await running;
});

test('a provider capacity rejection retries that shot and runs the rest of the batch at reduced concurrency', async () => {
  const started = [];
  const settled = [];
  const backoffs = [];
  await runMvRenderQueue([0, 1, 2], {
    ...defaults(),
    render: async (index) => {
      started.push(index);
      return index === 1 && started.length === 2 ? rejection('concurrency_limit_exceeded') : completed;
    },
    onSettled: (index) => settled.push(index),
    onBackoff: (info) => backoffs.push(info),
  });
  assert.deepEqual(started, [0, 1, 1, 2]);
  assert.deepEqual(settled, [0, 1, 2]);
  assert.deepEqual(backoffs, [{ limited: true, parallel: 1, delaySeconds: 0 }]);
});

test('the MV queue honors Retry-After and leaves an uncertain submission intact', async () => {
  const started = [];
  const delays = [];
  await runMvRenderQueue([0, 1], {
    ...defaults(),
    render: async (index) => {
      started.push(index);
      if (index === 0) return { status: 'submission_unknown' };
      return started.length === 2 ? rejection('rate_limit_exceeded', 7) : completed;
    },
    wait: async (ms) => delays.push(ms),
  });
  assert.deepEqual(started, [0, 1, 1]);
  assert.deepEqual(delays, [7000]);
});
