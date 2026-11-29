import type { Link } from '@orbit-hub/contracts';
import { linkIdFor, pairKeyOf } from '@orbit-hub/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CachedEntity } from '../src/lib/offline/local-store';

/**
 * La reconciliacion de menciones.
 *
 * El documento de una nota es la verdad de sus menciones: lo que hay en el texto
 * tiene que ser un vinculo, y lo que ya no esta tiene que dejar de serlo. Pero
 * solo lo que se puede volver a derivar: un vinculo creado a mano no se borra
 * porque la nota de turno no lo nombre, y esa es la mitad del test.
 */

const NOTA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTRA_NOTA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const LISTA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function mencion(type: string, id: string): string {
  return `<p><mention text="x" indicator="@" type="${type}" id="${id}">x</mention></p>`;
}

/** Una fila de la cache con la forma del contrato, para no inventarla en cada test. */
function fila(over: Partial<Link>): Link {
  return {
    id: 'e0000000-0000-4000-8000-000000000000',
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    workspaceId: 'f0000000-0000-4000-8000-000000000000',
    ownerId: null,
    fromType: 'note',
    fromId: NOTA,
    toType: 'list',
    toId: LISTA,
    origin: 'mention',
    role: 'editor',
    shared: false,
    ...over,
  };
}

function par(fromType: Link['fromType'], fromId: string, toType: Link['toType'], toId: string) {
  return linkIdFor(pairKeyOf(fromType, fromId, toType, toId));
}

const { falsoGet, falsoList, falsoEnqueue, falsoLocalUpdate } = vi.hoisted(() => ({
  falsoGet: vi.fn(),
  falsoList: vi.fn(),
  falsoEnqueue: vi.fn(),
  falsoLocalUpdate: vi.fn(),
}));

vi.mock('@/lib/offline', () => ({
  getLocalStoreReady: () =>
    Promise.resolve({
      getCached: (...args: unknown[]) => falsoGet(...args),
      listCached: (...args: unknown[]) => falsoList(...args),
    }),
  enqueueOperation: (...args: unknown[]) => falsoEnqueue(...args),
  localUpdate: (...args: unknown[]) => falsoLocalUpdate(...args),
  // La de verdad vive en el modulo que este mock reemplaza entero; para el test
  // alcanza con la misma composicion: payload + columnas del wrapper.
  readRecord: (row: CachedEntity) => ({
    ...(JSON.parse(row.payload) as Record<string, unknown>),
    id: row.entityId,
    version: row.version,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  }),
}));

import { linksForMentions, reconcileLinks } from '../src/lib/links/reconcile';
import { saveNoteAction } from '../src/lib/notes/actions';

describe('linksForMentions', () => {
  it('una mencion produce un alta con el id derivado de la pareja', () => {
    const wanted = linksForMentions(NOTA, mencion('list', LISTA));

    expect(wanted).toEqual([
      {
        id: par('note', NOTA, 'list', LISTA),
        fromType: 'note',
        fromId: NOTA,
        toType: 'list',
        toId: LISTA,
        origin: 'mention',
      },
    ]);
  });

  it('una nota que se menciona a si misma no produce un vinculo', () => {
    // El contrato y el CHECK de la tabla no aceptan un vinculo que apunta a su
    // origen; encolarlo seria una operacion que el servidor rechaza en cada
    // guardado.
    expect(linksForMentions(NOTA, mencion('note', NOTA))).toEqual([]);
  });
});

describe('reconcileLinks', () => {
  it('quitar la mencion pide la baja de la fila mencionada', () => {
    const existente = fila({ id: par('note', NOTA, 'list', LISTA) });

    const { create, remove } = reconcileLinks([existente], linksForMentions(NOTA, '<p>sin chips</p>'));

    expect(create).toEqual([]);
    expect(remove).toEqual([existente]);
  });

  it('una fila manual del mismo par no aparece en remove', () => {
    // Es la regla que protege el acto de la persona: el vinculo a mano no se
    // deriva de nada, y guardar una nota que no lo nombra no lo puede borrar.
    const manual = fila({ id: par('note', NOTA, 'list', LISTA), origin: 'manual' });

    const { create, remove } = reconcileLinks([manual], linksForMentions(NOTA, '<p>sin chips</p>'));

    expect(remove).toEqual([]);
    expect(create).toEqual([]);
  });

  it('una fila manual del par mencionado tampoco se duplica', () => {
    // El par ya existe; el origen manual gana en el servidor, asi que crear de
    // nuevo es una operacion que no cambia nada y ensucia el outbox.
    const manual = fila({ id: par('note', NOTA, 'list', LISTA), origin: 'manual' });

    const { create, remove } = reconcileLinks(
      [manual],
      linksForMentions(NOTA, mencion('list', LISTA)),
    );

    expect(create).toEqual([]);
    expect(remove).toEqual([]);
  });

  it('sin cambios no hay altas ni bajas', () => {
    const existente = fila({ id: par('note', NOTA, 'list', LISTA) });

    const { create, remove } = reconcileLinks(
      [existente],
      linksForMentions(NOTA, mencion('list', LISTA)),
    );

    expect(create).toEqual([]);
    expect(remove).toEqual([]);
  });
});

/** Una fila cacheada tal como la devuelve el store. */
function cacheada(link: Link): CachedEntity {
  return {
    entity: 'link',
    entityId: link.id,
    version: link.version,
    updatedAt: link.updatedAt,
    deletedAt: null,
    payload: JSON.stringify(link),
    pending: null,
  };
}

describe('saveNoteAction engancha la reconciliacion', () => {
  beforeEach(() => {
    falsoGet.mockReset();
    falsoList.mockReset();
    falsoEnqueue.mockReset();
    falsoLocalUpdate.mockReset();
    falsoEnqueue.mockResolvedValue('op');
    falsoLocalUpdate.mockResolvedValue(undefined);
    falsoList.mockResolvedValue([]);
  });

  it('encola el alta de la mencion nueva, la baja de la que se fue y ninguna del manual', async () => {
    falsoGet.mockResolvedValue({
      entity: 'note',
      entityId: NOTA,
      version: 2,
      updatedAt: '2026-01-02T00:00:00.000Z',
      deletedAt: null,
      payload: JSON.stringify({ id: NOTA, title: 'Nota', document: '' }),
      pending: null,
    });

    const seVa = fila({ id: par('note', NOTA, 'note', OTRA_NOTA), toType: 'note', toId: OTRA_NOTA });
    const manual = fila({
      id: par('note', NOTA, 'list', LISTA),
      origin: 'manual',
      version: 4,
    });
    // El vinculo lo creo el documento de la OTRA nota, que menciona a esta. No
    // pertenece a este documento y guardar esta nota no lo puede borrar.
    const deOtroDocumento = fila({
      id: par('note', OTRA_NOTA, 'note', NOTA),
      fromId: OTRA_NOTA,
      toType: 'note',
      toId: NOTA,
      origin: 'mention',
      version: 9,
    });
    falsoList.mockResolvedValue([cacheada(seVa), cacheada(manual), cacheada(deOtroDocumento)]);

    await saveNoteAction(NOTA, {
      document: mencion('list', LISTA) + mencion('note', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'),
    });

    const enlaces = falsoEnqueue.mock.calls
      .map(([input]) => input as Record<string, unknown>)
      .filter((input) => input['entity'] === 'link');

    // Un alta para la mencion nueva y una baja para la que se quito. El par que
    // ya estaba a mano no se vuelve a crear, y el vinculo que creo el documento
    // de la otra nota no se toca.
    expect(enlaces).toEqual([
      {
        kind: 'create',
        entity: 'link',
        entityId: par('note', NOTA, 'note', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'),
        baseVersion: 0,
        payload: {
          fromType: 'note',
          fromId: NOTA,
          toType: 'note',
          toId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          origin: 'mention',
        },
      },
      {
        kind: 'delete',
        entity: 'link',
        entityId: seVa.id,
        baseVersion: 1,
      },
    ]);
  });

  it('un guardado sin documento no toca los vinculos', async () => {
    falsoGet.mockResolvedValue({
      entity: 'note',
      entityId: NOTA,
      version: 2,
      updatedAt: '2026-01-02T00:00:00.000Z',
      deletedAt: null,
      payload: JSON.stringify({ id: NOTA, title: 'Nota', document: '' }),
      pending: null,
    });

    await saveNoteAction(NOTA, { title: 'Otro titulo' });

    expect(falsoEnqueue).toHaveBeenCalledTimes(1);
    expect((falsoEnqueue.mock.calls[0]?.[0] as Record<string, unknown>)['entity']).toBe('note');
  });
});
