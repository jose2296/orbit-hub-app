import { describe, expect, it } from 'vitest';

import { cambiosDeBookmark } from '../src/lib/bookmarks/changes';

describe('los cambios que se escriben de un bookmark', () => {
  it('manda completed y priority solo cuando vienen definidos', () => {
    expect(cambiosDeBookmark({ completed: true })).toEqual({ completed: true });
    expect(cambiosDeBookmark({ priority: 'high' })).toEqual({ priority: 'high' });
    expect(cambiosDeBookmark({})).toEqual({});
  });

  it('manda los valores falsos, que son los que deshacen', () => {
    // `if (input.completed)` en vez de `!== undefined` pasaria el test de
    // arriba y romperia desmarcar en silencio: `false` es un valor, no una
    // ausencia.
    expect(cambiosDeBookmark({ completed: false })).toEqual({ completed: false });
    expect(cambiosDeBookmark({ priority: 'none' })).toEqual({ priority: 'none' });
  });
});
