import test from 'node:test';
import assert from 'node:assert/strict';

test('a failed save reports the error and leaves stored data unchanged', async () => {
  const store = new Map();
  let full = false;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      if (full && k.toLowerCase().includes('intake')) { full = false; throw new Error('QuotaExceededError'); }
      store.set(k, String(v));
    },
    removeItem: (k) => store.delete(k)
  };
  const { Persistence } = await import('../src/io/persistence.js');
  const { state } = await import('../src/core/state.js');

  assert.equal(Persistence.save(), true);
  const before = [...store].sort();

  let reported = false;
  Persistence.onSaveError = () => { reported = true; };
  state.targets = { ...state.targets, calories: 1234 };
  full = true;
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.equal(Persistence.save(), false);
  } finally {
    console.error = originalError;
  }
  assert.equal(reported, true);
  assert.deepEqual([...store].sort(), before);
});
