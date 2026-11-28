import { linkSchema, mentionsOf, pairKeyOf } from '@orbit-hub/contracts';
import { describe, expect, it } from 'vitest';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

function base() {
  return {
    id: crypto.randomUUID(),
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    workspaceId: crypto.randomUUID(),
    ownerId: null,
    fromType: 'note',
    fromId: A,
    toType: 'list_item',
    toId: B,
    origin: 'manual',
    role: 'editor',
    shared: false,
  };
}

describe('el contrato de un vínculo', () => {
  it('acepta un par valido del mismo espacio', () => {
    const parsed = linkSchema.parse({
      id: crypto.randomUUID(),
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      workspaceId: crypto.randomUUID(),
      ownerId: null,
      fromType: 'note',
      fromId: A,
      toType: 'list_item',
      toId: B,
      origin: 'manual',
      role: 'editor',
      shared: false,
    });
    expect(parsed.fromType).toBe('note');
    expect(parsed.origin).toBe('manual');
  });

  it('rechaza un tipo fuera del conjunto', () => {
    expect(() => linkSchema.parse({ ...base(), fromType: 'dashboard' })).toThrow();
  });

  it('rechaza el mismo elemento en las dos puntas', () => {
    expect(() => linkSchema.parse({ ...base(), toType: 'note', toId: A })).toThrow();
  });

  it('rechaza un origin que no es mention ni manual', () => {
    expect(() => linkSchema.parse({ ...base(), origin: 'sync' })).toThrow();
  });

  it('la clave del par no depende del orden de las puntas', () => {
    expect(pairKeyOf('note', A, 'list_item', B)).toBe(pairKeyOf('list_item', B, 'note', A));
    expect(pairKeyOf('note', A, 'list_item', B)).toBe(`list_item:${B}|note:${A}`);
  });

  /**
   * El par que el modelo tiene de verdad: una lista y su item. Es el que separa
   * el orden por unidades de UTF-16 del de `localeCompare`, y por eso esta fijo
   * aca: si alguien vuelve a un comparador de collation, este test lo dice.
   */
  it('una lista y su item ordenan por unidades de codigo', () => {
    expect(pairKeyOf('list', A, 'list_item', B)).toBe(`list:${A}|list_item:${B}`);
    expect(pairKeyOf('list_item', B, 'list', A)).toBe(`list:${A}|list_item:${B}`);
    expect(pairKeyOf('list', A, 'list_item', B)).toBe(pairKeyOf('list_item', B, 'list', A));
  });
});

describe('mentionsOf', () => {
  const mention = (type: string, id: string) =>
    `<p><mention text="x" indicator="@" type="${type}" id="${id}">x</mention></p>`;

  it('devuelve las menciones en orden y sin repetir', () => {
    const document = mention('list', A) + mention('note', B) + mention('list', A);
    expect(mentionsOf(document)).toEqual([
      { type: 'list', id: A },
      { type: 'note', id: B },
    ]);
  });

  /**
   * Un documento que ni siquiera se puede partir. Es lo que prueba "no lanza":
   * el resto de los casos invalidos ya tienen su propio test y rompen una sola
   * cosa cada uno.
   */
  it('un documento invalido devuelve vacio y no lanza', () => {
    expect(() => mentionsOf('<p>sin cerrar')).not.toThrow();
    expect(mentionsOf('<p>sin cerrar')).toEqual([]);
  });

  it('un id que no es UUID tampoco se extrae', () => {
    expect(mentionsOf(mention('note', 'not-a-uuid'))).toEqual([]);
  });

  it('un tipo que no es una mencion tampoco se extrae', () => {
    expect(mentionsOf(mention('dashboard', A))).toEqual([]);
  });

  /**
   * `UUID_SHAPE` es una forma, no la RFC: acepta un variant que no es `8`, `9`,
   * `a` o `b`, y `uuidSchema` lo rechaza. Si el extractor lo dejara pasar, el
   * vinculo seria un id que el contrato del vinculo no acepta.
   */
  it('un id con forma de UUID pero fuera de RFC no se extrae', () => {
    expect(mentionsOf(mention('note', '11111111-1111-1111-1111-111111111111'))).toEqual([]);
  });

  it('un chip dentro del head no se extrae, porque el validador lo descarta', () => {
    const document = `<html><head>${mention('note', A)}</head><body></body></html>`;
    expect(mentionsOf(document)).toEqual([]);
  });

  it('un chip en el body de un documento envuelto si se extrae', () => {
    const document = `<html><body>${mention('note', A)}</body></html>`;
    expect(mentionsOf(document)).toEqual([{ type: 'note', id: A }]);
  });
});
