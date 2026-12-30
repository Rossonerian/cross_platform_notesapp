import { describe, expect, it } from 'vitest';
import { DocRepo, MemoryDocStore } from '../src/index';

function flakyStore() {
  const store = new MemoryDocStore();
  const append = store.appendUpdate.bind(store);
  const state = { failNext: 0 };
  store.appendUpdate = async (id: string, update: Uint8Array) => {
    if (state.failNext > 0) {
      state.failNext--;
      throw new Error('disk full');
    }
    return append(id, update);
  };
  return { store, state };
}

async function storedBody(store: MemoryDocStore): Promise<string> {
  return (await new DocRepo(store).open('a')).getText('body').toString();
}

describe('DocRepo when a write fails', () => {
  it('stores the failed edit again, so later edits survive a restart', async () => {
    const { store, state } = flakyStore();
    const errors: Array<string | null> = [];
    const repo = new DocRepo(store, { onSaveError: (m) => errors.push(m) });
    const text = (await repo.open('a')).getText('body');
    text.insert(0, 'one ');
    await repo.flush();
    state.failNext = 1;
    text.insert(4, 'two ');
    text.insert(8, 'three ');
    await repo.flush();

    expect(await storedBody(store)).toBe('one two three ');
    expect(errors).toEqual(['disk full', null]);
  });

  it('flush rejects while an edit is not stored and recovers later', async () => {
    const { store, state } = flakyStore();
    const repo = new DocRepo(store);
    const text = (await repo.open('a')).getText('body');
    state.failNext = 2;
    text.insert(0, 'kept');
    await expect(repo.flush()).rejects.toThrow('disk full');
    await repo.flush();
    expect(await storedBody(store)).toBe('kept');
  });

  it('keeps an unsaved edit visible after the note is closed and reopened', async () => {
    const { store, state } = flakyStore();
    const repo = new DocRepo(store);
    state.failNext = 1;
    (await repo.open('a')).getText('body').insert(0, 'draft');
    repo.close('a');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await repo.open('a')).getText('body').toString()).toBe('draft');
    await repo.flush();
    expect(await storedBody(store)).toBe('draft');
  });
});
