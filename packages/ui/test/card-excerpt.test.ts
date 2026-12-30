import { describe, expect, it } from 'vitest';
import { formatCardExcerpt } from '../src/views/BoardCard';

describe('formatCardExcerpt', () => {
  it('drops tags that only label the note', () => {
    expect(formatCardExcerpt('Buy milk #home #errands', ['home', 'errands'])).toBe('Buy milk');
  });

  it('keeps the word when a tag is part of a sentence', () => {
    expect(formatCardExcerpt('Links and #fixture. Next', ['fixture'])).toBe('Links and fixture. Next');
    expect(formatCardExcerpt('The #work plan', ['work'])).toBe('The work plan');
  });
});
