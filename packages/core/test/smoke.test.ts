import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

describe('@pebble/core smoke test', () => {
  it('creates a Y.Doc and inserts text into Y.Text("body")', () => {
    const doc = new Y.Doc();
    const body = doc.getText('body');
    body.insert(0, 'Hello Pebble');
    expect(body.toString()).toBe('Hello Pebble');
  });
});
