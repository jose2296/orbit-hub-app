import { describe, expect, it, vi } from 'vitest';

/**
 * La lectura del panel, con un store de mentira.
 *
 * El panel de una entidad no es una funcion pura: hay que decidir **que** se lee
 * de la cache y con eso resolver la mencion. Esa composicion es la que se prueba
 * aqui, con el mismo molde que `link-actions.test.ts`: el store falso y el codigo
 * de verdad. La parte que importa es una nota que se lee con **su propio**
 * documento: sin el, la nota enlazada a mano y ademas escrita con un `@` se
 * ofreceria para desenlazar, que es el defecto que el panel vino a cerrar.
 */

const NOTA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LISTA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ENLACE = 'e1000000-0000-4000-8000-000000000000';

interface Fila {
  entity: string;
  entityId: string;
  version: number;
  updatedAt: string;
  deletedAt: string | null;
  payload: string;
  pending: string | null;
}

const { filas } = vi.hoisted(() => ({ filas: [] as Fila[] }));

vi.mock('@/lib/offline', () => ({
  getLocalStoreReady: () =>
    Promise.resolve({
      listCached: (entity: string, options: { includeDeleted?: boolean } = {}) =>
        Promise.resolve(
          filas.filter(
            (fila) =>
              fila.entity === entity && (options.includeDeleted === true || fila.deletedAt === null),
          ),
        ),
      getCached: (entity: string, entityId: string) =>
        Promise.resolve(
          filas.find((fila) => fila.entity === entity && fila.entityId === entityId) ?? null,
        ),
    }),
  enqueueOperation: () => Promise.resolve('op-1'),
  subscribeToLocalStore: () => () => undefined,
}));

import { readLinkPanel } from '../src/hooks/use-links';
import { canUnlink, chipActions } from '../src/lib/links/panel';

/** Un chip de mencion, con la forma que valida `mentionsOf`. */
function mencion(type: string, id: string): string {
  return `<p><mention text="x" indicator="@" type="${type}" id="${id}">x</mention></p>`;
}

/** Un vinculo manual de la nota a la lista, como lo deja `linkEntities`. */
function filaDeVinculo(): Fila {
  return {
    entity: 'link',
    entityId: ENLACE,
    version: 0,
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    payload: JSON.stringify({
      id: ENLACE,
      version: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      workspaceId: null,
      ownerId: null,
      fromType: 'note',
      fromId: NOTA,
      toType: 'list',
      toId: LISTA,
      origin: 'manual',
      role: 'editor',
      shared: false,
    }),
    pending: null,
  };
}

/** La nota que se mira, con su documento, y la lista del otro extremo. */
function filasDeExtremos(document: string): Fila[] {
  return [
    {
      entity: 'note',
      entityId: NOTA,
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      payload: JSON.stringify({ id: NOTA, title: 'Nota', document }),
      pending: null,
    },
    {
      entity: 'list',
      entityId: LISTA,
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      payload: JSON.stringify({ id: LISTA, title: 'Compra', kind: 'tasks', workspaceId: null }),
      pending: null,
    },
  ];
}

function conCache(document: string) {
  filas.length = 0;
  filas.push(filaDeVinculo(), ...filasDeExtremos(document));
  return readLinkPanel({ type: 'note', id: NOTA });
}

describe('readLinkPanel', () => {
  it('un manual que la nota menciona no se puede desenlazar: la nota se lee con su documento', async () => {
    // La linea que hace esto posible es la que mete la punta de la nota en la
    // lectura. Sin ella, `documents` no tiene el texto de la nota, la fila sale
    // con `mentioned: false` y el chip ofrece desenlazar un par que el proximo
    // guardado resucita. Todos los tests de las funciones puras siguen verdes
    // con esa linea borrada; este no.
    const { groups, records } = await conCache(mencion('list', LISTA));

    const row = groups[0]?.rows[0];
    expect(row, 'la lectura tenia que devolver la fila del par').toBeDefined();
    // La lista del otro extremo esta en la cache: la fila no es "no disponible".
    expect(records.has(`list:${LISTA}`)).toBe(true);
    expect(row?.mentioned).toBe(true);
    expect(canUnlink(row!)).toBe(false);
    expect(chipActions(row!, 'Desenlazar')).toEqual([]);
  });

  it('el mismo par sin el `@` en el texto si se puede desenlazar', async () => {
    // La contraprueba: la lectura no bloquea toda nota, solo la que escribe el
    // par. Si la regla se volviera "una nota nunca desenlaza", esto falla.
    const { groups } = await conCache('<p>Solo texto, sin chips</p>');

    const row = groups[0]?.rows[0];
    expect(row?.mentioned).toBe(false);
    expect(canUnlink(row!)).toBe(true);
    expect(chipActions(row!, 'Desenlazar')).toEqual([{ name: 'unlink', label: 'Desenlazar' }]);
  });
});
