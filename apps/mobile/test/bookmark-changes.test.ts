import { describe, expect, it } from 'vitest';

import { cambiosDeBookmark } from '../src/lib/bookmarks/changes';

describe('los cambios que se escriben de un bookmark', () => {
  it('manda completed y priority solo cuando vienen definidos', () => {
    expect(cambiosDeBookmark({ completed: true })).toEqual({ completed: true });
    expect(cambiosDeBookmark({ priority: 'high' })).toEqual({ priority: 'high' });
    expect(cambiosDeBookmark({})).toEqual({});
  });
});
