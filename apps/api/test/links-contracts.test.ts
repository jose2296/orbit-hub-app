import {
  LINK_NAMESPACE,
  linkClaimSchema,
  linkIdFor,
  linkSchema,
  mentionsOf,
  pairKeyOf,
  uuidV5,
} from '@orbit-hub/contracts';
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

  /**
   * El id de un elemento es insensible a mayusculas --Postgres guarda un `uuid`
   * en minusculas--, asi que dos ids que solo difieren ahi son la misma punta.
   * Comparar los strings crudos dejaba pasar el par y el rechazo llegaba del
   * CHECK de la tabla, con el mensaje del driver en vez del del contrato.
   */
  it('rechaza un vinculo que apunta a si mismo con mayusculas distintas', () => {
    const enMinusculas = 'abcdef01-2345-4678-8abc-abcdefabcdef';
    const enMayusculas = enMinusculas.toUpperCase();

    expect(() =>
      linkSchema.parse({
        ...base(),
        fromType: 'note',
        fromId: enMinusculas,
        toType: 'note',
        toId: enMayusculas,
      }),
    ).toThrow(/itself/i);

    expect(() =>
      linkClaimSchema.parse({
        fromType: 'note',
        fromId: enMinusculas,
        toType: 'note',
        toId: enMayusculas,
      }),
    ).toThrow(/itself/i);
  });

  it('rechaza un origin que no es mention ni manual', () => {
    expect(() => linkSchema.parse({ ...base(), origin: 'sync' })).toThrow();
  });

  /**
   * Un vinculo vive en un espacio o es de una persona, nunca de las dos y nunca
   * de nadie. La regla estaba solo en el CHECK de la tabla, y un contrato la
   * deja sin comprobar en el cliente: el push validaba el reclamo completo con
   * las dos columnas en `null` y por eso no podia notar la diferencia.
   */
  it('rechaza un vinculo con espacio y dueno a la vez', () => {
    expect(() =>
      linkSchema.parse({ ...base(), ownerId: crypto.randomUUID() }),
    ).toThrow(/never both/i);
  });

  it('rechaza un vinculo sin espacio y sin dueno', () => {
    expect(() => linkSchema.parse({ ...base(), workspaceId: null })).toThrow(/never both/i);
  });

  it('la clave del par no depende del orden de las puntas', () => {
    expect(pairKeyOf('note', A, 'list_item', B)).toBe(pairKeyOf('list_item', B, 'note', A));
    expect(pairKeyOf('note', A, 'list_item', B)).toBe(`list_item:${B}|note:${A}`);
  });

  /**
   * `z.uuid()` acepta un UUID en mayusculas y Postgres lo guarda en minusculas.
   * Sin normalizar, el mismo par escrito desde dos dispositivos producia dos
   * claves distintas y la tabla tenia dos filas del mismo vinculo.
   */
  it('la clave del par normaliza las mayusculas de los ids', () => {
    const enMayusculas = 'ABCDEF01-2345-4678-8ABC-ABCDEFABCDEF';
    const enMinusculas = 'abcdef01-2345-4678-8abc-abcdefabcdef';

    expect(pairKeyOf('note', enMayusculas, 'list_item', B)).toBe(
      pairKeyOf('note', enMinusculas, 'list_item', B),
    );
    expect(pairKeyOf('note', enMayusculas, 'list_item', B)).toContain(enMinusculas);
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

/**
 * La identidad de un vinculo sale de la pareja.
 *
 * Dos dispositivos que crean el mismo par sin haberse visto tienen que fabricar
 * el mismo id, o el pull trae dos filas del mismo vinculo y el panel lo dibuja
 * dos veces. El namespace es fijo: cambiarlo mueve todos los ids y una lapida
 * vieja deja de encontrarse.
 */
describe('linkIdFor', () => {
  const CLASE = `list_item:${B}|note:${A}`;

  it('es deterministico y sale del namespace fijo', () => {
    expect(linkIdFor(CLASE)).toBe(linkIdFor(CLASE));
    expect(linkIdFor(CLASE)).toBe(uuidV5(LINK_NAMESPACE, CLASE));
    expect(LINK_NAMESPACE).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('cambia con el par', () => {
    expect(linkIdFor(CLASE)).not.toBe(linkIdFor(`note:${A}|note:${B}`));
  });

  it('es el mismo id para las dos direcciones del par', () => {
    expect(linkIdFor(pairKeyOf('note', A, 'list_item', B))).toBe(
      linkIdFor(pairKeyOf('list_item', B, 'note', A)),
    );
  });

  /**
   * El valor fijo, y no solo la propiedad: un namespace que se cambie "por
   * prolijo" mueve cada id y los vinculos ya sincronizados quedan huerfanos. Si
   * este numero cambia, es una migracion y no un refactor.
   */
  it('un par conocido produce siempre el mismo id', () => {
    expect(linkIdFor(CLASE)).toBe('f953c8bc-4215-5049-8071-7f65c578ceb3');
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
