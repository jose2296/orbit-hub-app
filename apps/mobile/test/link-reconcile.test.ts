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
 *
 * La otra mitad es el outbox. Un create recien encolado no esta en la cache, y
 * una reconciliacion que solo mire la cache no lo ve: lo repite en cada guardado
 * y no puede retirarlo cuando la mencion desaparece antes de sincronizar.
 */

const NOTA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTRA_NOTA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const LISTA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
/** Un id que no es el derivado del par: es el que tendria una fila manual. */
const MANUAL_ID = 'e0000000-0000-4000-8000-000000000000';

function mencion(type: string, id: string): string {
  return `<p><mention text="x" indicator="@" type="${type}" id="${id}">x</mention></p>`;
}

/** Una fila de la cache con la forma del contrato, para no inventarla en cada test. */
function fila(over: Partial<Link>): Link {
  return {
    id: 'e1000000-0000-4000-8000-000000000000',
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

interface OperacionFalsa {
  operationId: string;
  clientId: string;
  kind: string;
  entity: string;
  entityId: string;
  baseVersion: number;
  payload: string | null;
  createdAt: string;
  attempts: number;
  lastAttemptAt: string | null;
  lastError: string | null;
}

const {
  falsoGet,
  falsoList,
  falsoPendingFor,
  falsoEnqueue,
  falsoRemove,
  falsoLocalUpdate,
  outbox,
  contador,
} = vi.hoisted(() => ({
  falsoGet: vi.fn(),
  falsoList: vi.fn(),
  falsoPendingFor: vi.fn(),
  falsoEnqueue: vi.fn(),
  falsoRemove: vi.fn(),
  falsoLocalUpdate: vi.fn(),
  outbox: [] as OperacionFalsa[],
  contador: { n: 0 },
}));

vi.mock('@/lib/offline', () => ({
  getLocalStoreReady: () =>
    Promise.resolve({
      getCached: (...args: unknown[]) => falsoGet(...args),
      listCached: (...args: unknown[]) => falsoList(...args),
      listPendingFor: (...args: unknown[]) => falsoPendingFor(...args),
      remove: (...args: unknown[]) => falsoRemove(...args),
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

import type { QueuedLinkCreate } from '../src/lib/links/reconcile';
import { linksForMentions, queuedLinkCreate, reconcileLinks } from '../src/lib/links/reconcile';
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

/** Un create de vinculo que el outbox todavia tiene, leido por el decodificador real. */
function createEncolado(
  id: string,
  payload: Record<string, unknown>,
  operationId = 'op-encolado',
): QueuedLinkCreate {
  const leido = queuedLinkCreate({
    operationId,
    entity: 'link',
    kind: 'create',
    entityId: id,
    payload: JSON.stringify(payload),
  });
  if (!leido) throw new Error('el fixture tenia que leerse como un create de vinculo');
  return leido;
}

function puntaLista(over: Record<string, unknown> = {}) {
  return {
    fromType: 'note',
    fromId: NOTA,
    toType: 'list',
    toId: LISTA,
    origin: 'mention',
    ...over,
  };
}

describe('queuedLinkCreate', () => {
  it('lee el payload de un create de vinculo y le pone el id de la operacion', () => {
    expect(createEncolado(par('note', NOTA, 'list', LISTA), puntaLista(), 'op-7')).toEqual({
      operationId: 'op-7',
      link: {
        id: par('note', NOTA, 'list', LISTA),
        fromType: 'note',
        fromId: NOTA,
        toType: 'list',
        toId: LISTA,
        origin: 'mention',
      },
    });
  });

  it('una operacion que no es un create de vinculo no se lee', () => {
    const base = {
      operationId: 'op',
      entity: 'link',
      kind: 'delete',
      entityId: par('note', NOTA, 'list', LISTA),
      payload: JSON.stringify(puntaLista()),
    };

    expect(queuedLinkCreate(base)).toBeNull();
    expect(queuedLinkCreate({ ...base, entity: 'note', kind: 'create' })).toBeNull();
  });

  it('un payload corrupto no lanza y no se lee', () => {
    const base = {
      operationId: 'op',
      entity: 'link',
      kind: 'create',
      entityId: par('note', NOTA, 'list', LISTA),
      payload: '{"fromType":',
    };

    expect(() => queuedLinkCreate(base)).not.toThrow();
    expect(queuedLinkCreate(base)).toBeNull();
    expect(queuedLinkCreate({ ...base, payload: null })).toBeNull();
  });
});

describe('reconcileLinks', () => {
  it('quitar la mencion pide la baja de la fila mencionada', () => {
    const existente = fila({ id: par('note', NOTA, 'list', LISTA) });

    const { create, remove, cancel } = reconcileLinks(NOTA, [existente], [], []);

    expect(create).toEqual([]);
    expect(remove).toEqual([existente]);
    expect(cancel).toEqual([]);
  });

  it('una fila manual del mismo par no aparece en remove', () => {
    // Es la regla que protege el acto de la persona: el vinculo a mano no se
    // deriva de nada, y guardar una nota que no lo nombra no lo puede borrar.
    const manual = fila({ id: MANUAL_ID, origin: 'manual' });

    const { create, remove } = reconcileLinks(NOTA, [manual], [], []);

    expect(remove).toEqual([]);
    expect(create).toEqual([]);
  });

  it('una fila manual del par mencionado tampoco se duplica', () => {
    // El par ya existe; el origen manual gana en el servidor, asi que crear de
    // nuevo es una operacion que no cambia nada y ensucia el outbox.
    //
    // El id es a proposito distinto del derivado: comparar por id en vez de por
    // pareja haria que este test encuentre un alta donde no hay ninguna.
    const manual = fila({ id: MANUAL_ID, origin: 'manual' });

    const { create, remove } = reconcileLinks(
      NOTA,
      [manual],
      [],
      linksForMentions(NOTA, mencion('list', LISTA)),
    );

    expect(create).toEqual([]);
    expect(remove).toEqual([]);
  });

  it('sin cambios no hay altas ni bajas', () => {
    const existente = fila({ id: par('note', NOTA, 'list', LISTA) });

    const { create, remove, cancel } = reconcileLinks(
      NOTA,
      [existente],
      [],
      linksForMentions(NOTA, mencion('list', LISTA)),
    );

    expect(create).toEqual([]);
    expect(remove).toEqual([]);
    expect(cancel).toEqual([]);
  });

  it('un create encolado del par mencionado no se vuelve a crear', () => {
    const encolado = createEncolado(par('note', NOTA, 'list', LISTA), puntaLista());

    const { create, remove, cancel } = reconcileLinks(
      NOTA,
      [],
      [encolado],
      linksForMentions(NOTA, mencion('list', LISTA)),
    );

    expect(create).toEqual([]);
    expect(remove).toEqual([]);
    expect(cancel).toEqual([]);
  });

  it('un create encolado que ya no se pide se cancela por su operacion', () => {
    // Retirarlo es borrar la operacion, no encolar un delete: el delete se
    // plegaria sobre el create y el servidor recibiria la baja de una fila que
    // nunca tuvo.
    const encolado = createEncolado(par('note', NOTA, 'list', LISTA), puntaLista(), 'op-3');

    const { create, remove, cancel } = reconcileLinks(NOTA, [], [encolado], []);

    expect(cancel).toEqual(['op-3']);
    expect(remove).toEqual([]);
    expect(create).toEqual([]);
  });

  it('un create encolado manual no se cancela', () => {
    // La otra mitad del origen: lo que la persona creo a mano desde el panel no
    // se deriva de nada, aunque todavia no haya salido.
    const encolado = createEncolado(
      par('note', NOTA, 'list', LISTA),
      puntaLista({ origin: 'manual' }),
    );

    const { cancel } = reconcileLinks(NOTA, [], [encolado], []);

    expect(cancel).toEqual([]);
  });

  it('no toca filas ni operaciones de otra nota aunque le pasen todo', () => {
    // El alcance va en la firma: la reconciliacion de una nota filtra por su
    // extremo de origen, asi que recibir la cache y el outbox enteros no borra
    // lo que otro documento creo.
    const deOtraNota = fila({
      id: par('note', OTRA_NOTA, 'list', LISTA),
      fromId: OTRA_NOTA,
    });
    const encoladoDeOtra = createEncolado(
      par('note', OTRA_NOTA, 'list', LISTA),
      puntaLista({ fromId: OTRA_NOTA }),
      'op-9',
    );

    const { create, remove, cancel } = reconcileLinks(
      NOTA,
      [deOtraNota],
      [encoladoDeOtra],
      [],
    );

    expect(create).toEqual([]);
    expect(remove).toEqual([]);
    expect(cancel).toEqual([]);
  });
});

describe('reconcileLinks con bajas pendientes', () => {
  /*
    La ventana que la cache sola no cierra: quitar una mencion encola la baja, y
    volver a ponerla antes de sincronizar deja la fila de la cache **viva** con
    una baja en camino. Mirar solo la cache contestaria "ya existe" y el borrado
    seguiria en la cola: el vinculo desaparece del servidor y del panel hasta que
    el documento cambie otra vez.
  */
  const parLista = par('note', NOTA, 'list', LISTA);

  function bajaEncolada(entityId: string, operationId = 'op-baja') {
    return { operationId, entityId };
  }

  it('retira la baja encolada cuando la mencion sigue pidiendo el vinculo', () => {
    const viva = fila({ id: parLista });

    const { create, remove, cancel } = reconcileLinks(
      NOTA,
      [viva],
      [],
      linksForMentions(NOTA, mencion('list', LISTA)),
      [bajaEncolada(parLista)],
    );

    expect(cancel).toEqual(['op-baja']);
    // La fila existe en el servidor: no se vuelve a crear.
    expect(create).toEqual([]);
    // Y no se encola una segunda baja de una fila que se queda.
    expect(remove).toEqual([]);
  });

  it('si la fila ya no esta viva, retira la baja y encola un alta para revivirla', () => {
    // El caso simetrico: la cache ya tiene la lapida (o la fila no llego), asi
    // que el par no esta vivo y el servidor tiene la fila borrada. El alta con
    // el id derivado es lo que la revive; retirar la baja solo no basta.
    const { create, cancel } = reconcileLinks(
      NOTA,
      [],
      [],
      linksForMentions(NOTA, mencion('list', LISTA)),
      [bajaEncolada(parLista)],
    );

    expect(cancel).toEqual(['op-baja']);
    expect(create.map((link) => link.id)).toEqual([parLista]);
  });

  it('no encola una segunda baja de una fila que ya tiene una pendiente', () => {
    const viva = fila({ id: parLista });

    const { create, remove, cancel } = reconcileLinks(
      NOTA,
      [viva],
      [],
      linksForMentions(NOTA, '<p>sin chips</p>'),
      [bajaEncolada(parLista)],
    );

    expect(remove).toEqual([]);
    expect(create).toEqual([]);
    expect(cancel).toEqual([]);
  });

  it('no retira la baja de un vinculo manual: desenlazarlo fue una decision', () => {
    // El manual y la mencion del mismo par comparten el id derivado, asi que la
    // regla por id sola deshacia un desenlazar explicito: la persona quita el
    // chip manual, y el proximo guardado de la nota cancelaba esa baja.
    const manualMuerto = fila({
      id: parLista,
      origin: 'manual',
      deletedAt: '2026-01-03T00:00:00.000Z',
    });

    const { create, cancel } = reconcileLinks(
      NOTA,
      [manualMuerto],
      [],
      linksForMentions(NOTA, mencion('list', LISTA)),
      [bajaEncolada(parLista)],
    );

    expect(cancel).toEqual([]);
    // Y tampoco se crea: la pareja esta decidida por la persona, y el alta con el
    // id derivado resucitaria justo la fila que acaba de desenlazar.
    expect(create).toEqual([]);
  });

  it('una lapida de mencion no manda: la mencion que sigue escrita la revive', () => {
    const mencionMuerta = fila({
      id: parLista,
      deletedAt: '2026-01-03T00:00:00.000Z',
    });

    const { create, cancel } = reconcileLinks(
      NOTA,
      [mencionMuerta],
      [],
      linksForMentions(NOTA, mencion('list', LISTA)),
      [bajaEncolada(parLista)],
    );

    expect(cancel).toEqual(['op-baja']);
    expect(create.map((link) => link.id)).toEqual([parLista]);
  });

  it('deja en paz la baja de un vinculo que no es de esta nota', () => {
    const deOtraNota = fila({ id: par('note', OTRA_NOTA, 'list', LISTA), fromId: OTRA_NOTA });

    const { cancel } = reconcileLinks(
      NOTA,
      [],
      [],
      linksForMentions(NOTA, mencion('list', LISTA)),
      [bajaEncolada(deOtraNota.id)],
    );

    expect(cancel).toEqual([]);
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

function filaNota(): CachedEntity {
  return {
    entity: 'note',
    entityId: NOTA,
    version: 2,
    updatedAt: '2026-01-02T00:00:00.000Z',
    deletedAt: null,
    payload: JSON.stringify({ id: NOTA, title: 'Nota', document: '' }),
    pending: null,
  };
}

describe('saveNoteAction engancha la reconciliacion', () => {
  beforeEach(() => {
    outbox.length = 0;
    contador.n = 0;

    falsoGet.mockReset();
    falsoList.mockReset();
    falsoPendingFor.mockReset();
    falsoEnqueue.mockReset();
    falsoRemove.mockReset();
    falsoLocalUpdate.mockReset();

    falsoGet.mockResolvedValue(filaNota());
    falsoList.mockResolvedValue([]);
    // El outbox falso se comporta como el de verdad: el create queda con el
    // payload ya serializado y su operacion se puede retirar por id.
    falsoPendingFor.mockImplementation(async (entity: string, kind: string) =>
      outbox.filter((operacion) => operacion.entity === entity && operacion.kind === kind),
    );
    falsoEnqueue.mockImplementation(async (input: Record<string, unknown>) => {
      contador.n += 1;
      const operationId = `op-${contador.n}`;
      outbox.push({
        operationId,
        clientId: 'test',
        kind: input['kind'] as string,
        entity: input['entity'] as string,
        entityId: input['entityId'] as string,
        baseVersion: input['baseVersion'] as number,
        payload: input['payload'] ? JSON.stringify(input['payload']) : null,
        createdAt: new Date(contador.n * 1000).toISOString(),
        attempts: 0,
        lastAttemptAt: null,
        lastError: null,
      });
      return operationId;
    });
    falsoRemove.mockImplementation(async (operationId: string) => {
      const index = outbox.findIndex((operacion) => operacion.operationId === operationId);
      if (index >= 0) outbox.splice(index, 1);
    });
    falsoLocalUpdate.mockResolvedValue(undefined);
  });

  function createsDeVinculo() {
    return falsoEnqueue.mock.calls
      .map(([input]) => input as Record<string, unknown>)
      .filter((input) => input['entity'] === 'link' && input['kind'] === 'create');
  }

  it('encola el alta de la mencion nueva, la baja de la que se fue y ninguna del manual', async () => {
    const seVa = fila({ id: par('note', NOTA, 'note', OTRA_NOTA), toType: 'note', toId: OTRA_NOTA });
    const manual = fila({ id: MANUAL_ID, origin: 'manual', version: 4 });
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

  it('dos guardados con la misma mencion dejan un solo create encolado', async () => {
    // Sin mirar el outbox, cada autosave volvia a encolar el mismo alta: el
    // coalesciador no pliega creates, asi que la cola crecia sola y empujaba
    // operaciones fuera del tamano del lote.
    const documento = mencion('list', LISTA);

    await saveNoteAction(NOTA, { document: documento });
    await saveNoteAction(NOTA, { document: documento });

    expect(createsDeVinculo()).toHaveLength(1);
    expect(outbox.filter((op) => op.entity === 'link' && op.kind === 'create')).toHaveLength(1);
  });

  it('agregar y quitar la mencion antes de sincronizar no deja ningun alta', async () => {
    // La ventana que la cache sola no cierra: el primer guardado encola el alta y
    // no la deja en `cached_entities`, asi que el segundo no tiene fila que
    // borrar. La mencion queda en el outbox y el vinculo aparece en el pull sin
    // que nadie lo haya escrito.
    await saveNoteAction(NOTA, { document: mencion('list', LISTA) });
    expect(createsDeVinculo()).toHaveLength(1);
    const alta = outbox.find((op) => op.entity === 'link' && op.kind === 'create');
    expect(alta).toBeDefined();

    await saveNoteAction(NOTA, { document: '<p>sin chips</p>' });

    expect(createsDeVinculo()).toHaveLength(1);
    expect(falsoRemove).toHaveBeenCalledWith(alta?.operationId);
    expect(outbox.filter((op) => op.entity === 'link')).toEqual([]);
    // Y no se encola un delete: la baja es retirar la operacion, no mandar la
    // muerte de una fila que el servidor nunca tuvo.
    expect(
      falsoEnqueue.mock.calls
        .map(([input]) => input as Record<string, unknown>)
        .filter((input) => input['entity'] === 'link' && input['kind'] === 'delete'),
    ).toEqual([]);
  });

  it('quitar y volver a poner la mencion antes de sincronizar no pierde el vinculo', async () => {
    // La secuencia del defecto: el vinculo esta sincronizado, se quita la
    // mencion y se guarda (queda una baja en la cola), y se vuelve a poner y se
    // guarda antes de que la cola salga. La fila de la cache sigue viva, asi que
    // la reconciliacion no encolaba nada y la baja seguia en camino.
    const vivo = fila({ id: par('note', NOTA, 'list', LISTA) });
    falsoList.mockResolvedValue([cacheada(vivo)]);
    outbox.push({
      operationId: 'op-baja',
      clientId: 'test',
      kind: 'delete',
      entity: 'link',
      entityId: vivo.id,
      baseVersion: vivo.version,
      payload: null,
      createdAt: '2026-01-03T00:00:00.000Z',
      attempts: 0,
      lastAttemptAt: null,
      lastError: null,
    });

    await saveNoteAction(NOTA, { document: mencion('list', LISTA) });

    expect(falsoRemove).toHaveBeenCalledWith('op-baja');
    expect(outbox.filter((operacion) => operacion.entity === 'link')).toEqual([]);
    expect(createsDeVinculo()).toHaveLength(0);
  });

  it('con la fila ya no viva, la vuelta de la mencion revive el vinculo con un alta', async () => {
    // El simetrico: la cache no tiene la fila (lapida o nunca llego) y hay una
    // baja en la cola. Retirar la baja no revive nada por si solo; el alta con
    // el id derivado es la que el servidor aplica sobre la fila con lapida.
    falsoList.mockResolvedValue([]);
    outbox.push({
      operationId: 'op-baja',
      clientId: 'test',
      kind: 'delete',
      entity: 'link',
      entityId: par('note', NOTA, 'list', LISTA),
      baseVersion: 1,
      payload: null,
      createdAt: '2026-01-03T00:00:00.000Z',
      attempts: 0,
      lastAttemptAt: null,
      lastError: null,
    });

    await saveNoteAction(NOTA, { document: mencion('list', LISTA) });

    expect(falsoRemove).toHaveBeenCalledWith('op-baja');
    expect(createsDeVinculo()).toHaveLength(1);
  });

  it('desenlazar a mano no se deshace por guardar la nota que menciona el destino', async () => {
    // El defecto de la revision: el chip manual y la mencion del mismo par
    // comparten el id derivado, asi que cancelar por id solo deshacia un
    // desenlazar explicito en cuanto la nota se guardaba. La lapida manual gana:
    // la baja sigue en la cola y no se encola un alta que la resucite.
    const manualMuerto = fila({
      id: par('note', NOTA, 'list', LISTA),
      origin: 'manual',
      deletedAt: '2026-01-03T00:00:00.000Z',
    });
    falsoList.mockResolvedValue([
      {
        ...cacheada(manualMuerto),
        deletedAt: manualMuerto.deletedAt,
      },
    ]);
    outbox.push({
      operationId: 'op-baja-manual',
      clientId: 'test',
      kind: 'delete',
      entity: 'link',
      entityId: manualMuerto.id,
      baseVersion: 0,
      payload: null,
      createdAt: '2026-01-03T00:00:00.000Z',
      attempts: 0,
      lastAttemptAt: null,
      lastError: null,
    });

    await saveNoteAction(NOTA, { document: mencion('list', LISTA) });

    // La lectura de la cache tiene que pedir tambien las lapidas: sin ellas no
    // hay forma de saber que la baja era de un vinculo manual.
    expect(falsoList).toHaveBeenCalledWith('link', { includeDeleted: true });
    expect(falsoRemove).not.toHaveBeenCalled();
    expect(outbox.filter((operacion) => operacion.entity === 'link')).toHaveLength(1);
    expect(createsDeVinculo()).toHaveLength(0);
  });

  it('quitar la mencion dos veces antes de sincronizar deja una sola baja', async () => {
    const vivo = fila({ id: par('note', NOTA, 'list', LISTA) });
    falsoList.mockResolvedValue([cacheada(vivo)]);
    outbox.push({
      operationId: 'op-baja',
      clientId: 'test',
      kind: 'delete',
      entity: 'link',
      entityId: vivo.id,
      baseVersion: vivo.version,
      payload: null,
      createdAt: '2026-01-03T00:00:00.000Z',
      attempts: 0,
      lastAttemptAt: null,
      lastError: null,
    });

    await saveNoteAction(NOTA, { document: '<p>sin chips</p>' });

    expect(outbox.filter((operacion) => operacion.entity === 'link')).toHaveLength(1);
    expect(
      falsoEnqueue.mock.calls
        .map(([input]) => input as Record<string, unknown>)
        .filter((input) => input['entity'] === 'link' && input['kind'] === 'delete'),
    ).toEqual([]);
  });

  it('una fila de vinculo ilegible no tumba el guardado', async () => {
    // El payload corrupto es de la cache, no de la nota: perder el guardado por
    // una fila que solo se lee de paso es peor que ignorarla.
    falsoList.mockResolvedValue([
      {
        entity: 'link',
        entityId: par('note', NOTA, 'list', LISTA),
        version: 1,
        updatedAt: '2026-01-02T00:00:00.000Z',
        deletedAt: null,
        payload: '{"fromType":',
        pending: null,
      },
    ]);

    await expect(saveNoteAction(NOTA, { document: mencion('list', LISTA) })).resolves.toBeUndefined();
    expect(createsDeVinculo()).toHaveLength(1);
  });

  it('un guardado sin documento no toca los vinculos', async () => {
    await saveNoteAction(NOTA, { title: 'Otro titulo' });

    expect(falsoEnqueue).toHaveBeenCalledTimes(1);
    expect((falsoEnqueue.mock.calls[0]?.[0] as Record<string, unknown>)['entity']).toBe('note');
    expect(falsoPendingFor).not.toHaveBeenCalled();
  });
});
