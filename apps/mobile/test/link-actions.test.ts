import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Link } from '@orbit-hub/contracts';
import { linkIdFor, pairKeyOf } from '@orbit-hub/contracts';

/**
 * Enlazar y desenlazar, con un store de mentira.
 *
 * Dos cosas que ninguna pantalla puede ensenar y que si se pueden fijar aqui:
 *
 * 1. Enlazar escribe la cache y **un** `create`, nunca tambien el `update` que
 *    encola `localUpdate`.
 * 2. Desenlazar un vinculo cuyo `create` todavia no salio **retira la
 *    operacion y encola la baja igual**. El plegador del outbox convertiria el
 *    borrado en la baja de una fila que el servidor nunca tuvo, asi que el
 *    `create` se retira antes; pero la operacion ya pudo salir, y entonces la
 *    fila existe del lado del servidor. El `delete` es idempotente alla, asi que
 *    se manda siempre: es un no-op si el alta nunca llego y una lapida si llego.
 */

const NOTA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOTA2 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const LISTA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const COLECCION = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

interface Fila {
  entity: string;
  entityId: string;
  version: number;
  updatedAt: string;
  deletedAt: string | null;
  payload: string;
  pending: string | null;
}

interface Operacion {
  operationId: string;
  kind: string;
  entity: string;
  entityId: string;
  baseVersion: number;
  payload: string | null;
}

const { filas, operaciones, falsoUpsert, falsoRemove, falsoEnqueue, contador } = vi.hoisted(
  () => ({
    filas: [] as Fila[],
    operaciones: [] as Operacion[],
    falsoUpsert: vi.fn(),
    falsoRemove: vi.fn(),
    falsoEnqueue: vi.fn(),
    contador: { n: 0 },
  }),
);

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
      listPendingFor: (entity: string, kind: string) =>
        Promise.resolve(
          operaciones.filter(
            (operacion) => operacion.entity === entity && operacion.kind === kind,
          ),
        ),
      remove: (operationId: string) => falsoRemove(operationId),
      upsertCached: (entradas: Fila[]) => falsoUpsert(entradas),
    }),
  enqueueOperation: (input: Record<string, unknown>) => falsoEnqueue(input),
}));

import { linkEntities, unlinkLink } from '../src/lib/links/actions';
import { endKey } from '../src/lib/links/panel';
import { readLinkRecordsFor } from '../src/lib/links/records';

function derivado(fromType: Link['fromType'], fromId: string, toType: Link['toType'], toId: string) {
  return linkIdFor(pairKeyOf(fromType, fromId, toType, toId));
}

/** Una fila cacheada, con lo pendiente encima, como la deja `linkEntities`. */
function filaDeVinculo(over: Partial<Link> = {}): Fila {
  const link: Link = {
    id: derivado('note', NOTA, 'list', LISTA),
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
    ...over,
  };

  return {
    entity: 'link',
    entityId: link.id,
    version: link.version,
    updatedAt: link.updatedAt,
    deletedAt: link.deletedAt,
    payload: JSON.stringify(link),
    pending: null,
  };
}

/** Una nota cacheada con el documento que el panel lee para las menciones. */
function filaDeNota(document: string, id = NOTA): Fila {
  return {
    entity: 'note',
    entityId: id,
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    payload: JSON.stringify({ id, title: 'Nota', document }),
    pending: null,
  };
}

/** Un chip de mencion, con la forma que valida `mentionsOf`. */
function mencion(type: string, id: string): string {
  return `<p><mention text="x" indicator="@" type="${type}" id="${id}">x</mention></p>`;
}

beforeEach(() => {
  filas.length = 0;
  operaciones.length = 0;
  contador.n = 0;

  falsoUpsert.mockReset();
  falsoRemove.mockReset();
  falsoEnqueue.mockReset();

  falsoUpsert.mockImplementation(async (entradas: Fila[]) => {
    for (const entrada of entradas) {
      const index = filas.findIndex(
        (fila) => fila.entity === entrada.entity && fila.entityId === entrada.entityId,
      );
      if (index >= 0) filas.splice(index, 1);
      filas.push(entrada);
    }
  });
  falsoRemove.mockImplementation(async (operationId: string) => {
    const index = operaciones.findIndex((operacion) => operacion.operationId === operationId);
    if (index >= 0) operaciones.splice(index, 1);
  });
  falsoEnqueue.mockImplementation(async (input: Record<string, unknown>) => {
    contador.n += 1;
    const operationId = `op-${contador.n}`;
    operaciones.push({
      operationId,
      kind: input['kind'] as string,
      entity: input['entity'] as string,
      entityId: input['entityId'] as string,
      baseVersion: input['baseVersion'] as number,
      payload: input['payload'] ? JSON.stringify(input['payload']) : null,
    });
    return operationId;
  });
});

function creates() {
  return operaciones.filter((operacion) => operacion.entity === 'link' && operacion.kind === 'create');
}

function deletes() {
  return operaciones.filter((operacion) => operacion.entity === 'link' && operacion.kind === 'delete');
}

describe('linkEntities', () => {
  it('escribe la cache y un solo create, con el id derivado y el reclamo manual', async () => {
    const id = await linkEntities({ type: 'note', id: NOTA }, { type: 'list', id: LISTA });

    expect(id).toBe(derivado('note', NOTA, 'list', LISTA));
    expect(creates()).toEqual([
      {
        operationId: 'op-1',
        kind: 'create',
        entity: 'link',
        entityId: derivado('note', NOTA, 'list', LISTA),
        baseVersion: 0,
        payload: JSON.stringify({
          fromType: 'note',
          fromId: NOTA,
          toType: 'list',
          toId: LISTA,
          origin: 'manual',
        }),
      },
    ]);
    // Ni un `update` de mas: es lo que dejaba `localUpdate` en cada alta.
    expect(operaciones).toHaveLength(1);

    const fila = filas.find((item) => item.entityId === derivado('note', NOTA, 'list', LISTA));
    expect(fila?.deletedAt).toBeNull();
    expect(JSON.parse(fila?.pending ?? '{}')).toMatchObject({ origin: 'manual' });
  });

  it('no repite el alta de un par que ya esta enlazado', async () => {
    await linkEntities({ type: 'note', id: NOTA }, { type: 'list', id: LISTA });
    const segunda = await linkEntities({ type: 'note', id: NOTA }, { type: 'list', id: LISTA });

    expect(segunda).toBeNull();
    expect(creates()).toHaveLength(1);
  });

  it('no enlaza una cosa consigo misma', async () => {
    const id = await linkEntities({ type: 'note', id: NOTA }, { type: 'note', id: NOTA.toUpperCase() });

    expect(id).toBeNull();
    expect(operaciones).toEqual([]);
    expect(filas).toEqual([]);
  });
});

describe('unlinkLink', () => {
  it('retira el create que todavia no salio y encola la baja igual', async () => {
    // El caso que rompia: crear y deshacer sin sincronizar en el medio. El
    // `delete` se plegaba en el `create` y el servidor recibia la lapida de una
    // fila que nunca tuvo, que contestaba `rejected` y quemaba intentos. Se
    // retira el alta, si; pero el alta pudo estar **en vuelo**, y entonces el
    // servidor la aplica y la fila existe: sin la baja, el pull siguiente trae
    // el vinculo vivo y lo que la persona quito vuelve. Con la baja idempotente
    // del otro lado, mandarla siempre es seguro.
    const id = (await linkEntities({ type: 'note', id: NOTA }, { type: 'list', id: LISTA })) as string;

    const desenlazado = await unlinkLink(id);

    expect(desenlazado).toBe(true);
    expect(creates()).toEqual([]);
    expect(falsoRemove).toHaveBeenCalledWith('op-1');
    expect(deletes()).toEqual([
      expect.objectContaining({
        kind: 'delete',
        entity: 'link',
        entityId: id,
        baseVersion: 0,
        payload: null,
      }),
    ]);
    // Y la fila local se apaga, que es lo que hace desaparecer el chip.
    expect(filas.find((fila) => fila.entityId === id)?.deletedAt).not.toBeNull();
  });

  it('cuando el alta ya salio, encola la baja del vinculo', async () => {
    filas.push(filaDeVinculo());
    const id = derivado('note', NOTA, 'list', LISTA);

    const desenlazado = await unlinkLink(id);

    expect(desenlazado).toBe(true);
    expect(deletes()).toEqual([
      {
        operationId: 'op-1',
        kind: 'delete',
        entity: 'link',
        entityId: id,
        baseVersion: 0,
        payload: null,
      },
    ]);
    expect(falsoRemove).not.toHaveBeenCalled();
    expect(filas.find((fila) => fila.entityId === id)?.deletedAt).not.toBeNull();
  });

  it('no desenlaza un vinculo que viene de una mencion', async () => {
    // Su fuente es el texto de la nota: borrarlo aqui lo resucita en el
    // proximo guardado. Ni lapida ni operacion.
    filas.push(filaDeVinculo({ origin: 'mention' }));

    const desenlazado = await unlinkLink(derivado('note', NOTA, 'list', LISTA));

    expect(desenlazado).toBe(false);
    expect(operaciones).toEqual([]);
    expect(filas[0]?.deletedAt).toBeNull();
  });

  it('no desenlaza un manual cuyo par la nota tambien menciona', async () => {
    // El caso que dejaba el panel y la nota en desacuerdo: la fila es manual, la
    // nota enlaza la lista a mano y ademas la menciona con un `@`. La lapida del
    // manual gana en la reconciliacion y el chip sigue escrito, asi que el panel
    // decia "no hay vínculo" y el texto seguia citando la lista. Mientras el
    // documento la mencione, el par es del texto.
    filas.push(filaDeVinculo());
    filas.push(filaDeNota(mencion('list', LISTA)));

    const desenlazado = await unlinkLink(derivado('note', NOTA, 'list', LISTA));

    expect(desenlazado).toBe(false);
    expect(operaciones).toEqual([]);
    expect(filas.find((fila) => fila.entityId === derivado('note', NOTA, 'list', LISTA))?.deletedAt)
      .toBeNull();
  });

  it('tampoco cuando la mencion esta en el documento del otro extremo', async () => {
    // El par es el mismo mire desde donde mire: la nota destino que menciona a
    // esta nota tambien lo escribe, y la regla no depende de cual punta se abrio.
    filas.push(
      filaDeVinculo({
        id: derivado('note', NOTA, 'note', NOTA2),
        fromType: 'note',
        fromId: NOTA,
        toType: 'note',
        toId: NOTA2,
      }),
    );
    filas.push(filaDeNota(mencion('note', NOTA), NOTA2));

    const desenlazado = await unlinkLink(derivado('note', NOTA, 'note', NOTA2));

    expect(desenlazado).toBe(false);
    expect(operaciones).toEqual([]);
    expect(filas.find((fila) => fila.entityId === derivado('note', NOTA, 'note', NOTA2))?.deletedAt)
      .toBeNull();
  });

  it('desenlaza el manual cuando la nota ya no menciona el par', async () => {
    // Quitar el `@` devuelve el vínculo al panel: la regla no es un candado,
    // sigue al documento.
    filas.push(filaDeVinculo());
    filas.push(filaDeNota('<p>Solo texto, sin chips</p>'));

    const desenlazado = await unlinkLink(derivado('note', NOTA, 'list', LISTA));

    expect(desenlazado).toBe(true);
    expect(deletes()).toHaveLength(1);
  });
});

describe('readLinkRecordsFor', () => {
  it('encuentra la punta aunque el id guardado y el nombrado difieran en mayusculas', async () => {
    // Un id es el mismo escrito con mayusculas: el contrato ordena el par asi y
    // Postgres guarda el uuid en minusculas. La lectura exacta del store falla y
    // sin la busqueda sin mayusculas la punta se pintaria "no disponible" donde
    // la lectura de los siete tipos la encontraba.
    filas.push({
      entity: 'note',
      entityId: NOTA,
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      payload: JSON.stringify({ id: NOTA, title: 'Nota de viaje', workspaceId: null }),
      pending: null,
    });

    const { records: leidos } = await readLinkRecordsFor([{ type: 'note', id: NOTA.toUpperCase() }]);

    expect([...leidos.values()].map((record) => record.name)).toEqual(['Nota de viaje']);
  });

  it('lee solo las puntas que los vinculos nombran, y salta las que no estan', async () => {
    // La lectura acotada del panel: una nota viva y una coleccion borrada. La
    // coleccion no entra, la nota si, y ninguna de las dos arrastra los otros
    // cinco tipos de la cache.
    filas.push({
      entity: 'note',
      entityId: NOTA,
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      payload: JSON.stringify({ id: NOTA, title: 'Nota de viaje', workspaceId: null }),
      pending: null,
    });
    filas.push({
      entity: 'collection',
      entityId: COLECCION,
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: '2026-01-02T00:00:00.000Z',
      payload: JSON.stringify({ id: COLECCION, name: 'Recetas' }),
      pending: null,
    });

    const { records: leidos } = await readLinkRecordsFor([
      { type: 'note', id: NOTA },
      { type: 'collection', id: COLECCION },
    ]);

    expect([...leidos.keys()]).toEqual([endKey({ type: 'note', id: NOTA })]);
    expect(leidos.get(endKey({ type: 'note', id: NOTA }))).toMatchObject({
      name: 'Nota de viaje',
      route: `/(app)/note/${NOTA}`,
    });
  });

  it('devuelve el documento de la nota aunque no se pueda pintar el registro', async () => {
    // Una nota sin titulo no es un chip con nombre, pero su documento si tiene
    // que llegar: es el que dice si un enlace manual esta ademas escrito, y sin
    // el la regla fallaria abierta por un titulo vacio.
    filas.push({
      entity: 'note',
      entityId: NOTA,
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      payload: JSON.stringify({ id: NOTA, title: '', document: mencion('list', LISTA) }),
      pending: null,
    });

    const { records, documents } = await readLinkRecordsFor([{ type: 'note', id: NOTA }]);

    expect(records.size).toBe(0);
    expect(documents.get(endKey({ type: 'note', id: NOTA }))).toBe(mencion('list', LISTA));
  });
});
