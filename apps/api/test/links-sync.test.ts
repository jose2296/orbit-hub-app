import type { LinkOrigin, LinkType, SyncOperation } from '@orbit-hub/contracts';
import { linkIdFor, pairKeyOf } from '@orbit-hub/contracts';
import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { getDatabase } from '../src/db/client.js';
import { links } from '../src/db/content-schema.js';
import { syncRepository } from '../src/modules/sync/sync-repository.js';
import { createVerifiedUser, startTestServer } from './helpers';
import type { TestServer, TestUser } from './helpers';

/**
 * Un vinculo escrito por el sync push.
 *
 * El arnes es el de `bookmarks-sync.test.ts` y no un unit test: lo que este
 * archivo vigila es el camino entero --el lote, la validacion del contrato, la
 * resolucion de las dos puntas, el permiso y la fila-- y todas esas piezas viven
 * en el servidor de verdad.
 *
 * **Las afirmaciones se hacen contra la fila y no contra el pull**, al reves que
 * el resto de los archivos de sync. La razon es de fase: la Task 4 es la que
 * enseña `links` al pull, y un test que esperara la fila del pull estaria
 * afirmando una cosa que este cambio no hace. Cuando el pull lo traiga, ese
 * viaje tiene su propio test, que es el que ya tienen las otras entidades.
 */
let api: TestServer;

beforeAll(async () => {
  api = await startTestServer();
});

afterAll(async () => {
  await api.close();
});

function operation(
  over: Partial<SyncOperation> & Pick<SyncOperation, 'entity' | 'kind' | 'entityId'>,
) {
  return {
    operationId: randomUUID(),
    clientId: 'links-sync-test',
    baseVersion: 0,
    payload: null,
    base: null,
    clientTimestamp: new Date().toISOString(),
    ...over,
  };
}

async function push(user: TestUser, operations: SyncOperation[]) {
  return api.post(
    '/sync/push',
    { deviceId: randomUUID(), lastPulledAt: null, operations },
    user.accessToken,
  );
}

interface Resultado {
  status: string;
  version: number | null;
  error: string | null;
}

/** Un create por el push, sin exigir que se aplique: hace falta leer un `rejected`. */
async function crear(
  user: TestUser,
  entity: SyncOperation['entity'],
  payload: Record<string, unknown>,
): Promise<{ id: string; result: Resultado }> {
  const id = randomUUID();
  const response = await push(user, [
    operation({ entity, kind: 'create', entityId: id, payload }),
  ]);
  return { id, result: response.body.data.results[0] as Resultado };
}

/** El mismo create, cuando el escenario no tiene sentido si no se aplica. */
async function crearAplicado(
  user: TestUser,
  entity: SyncOperation['entity'],
  payload: Record<string, unknown>,
): Promise<{ id: string; version: number }> {
  const { id, result } = await crear(user, entity, payload);
  expect(result.status, `no se pudo crear ${entity}`).toBe('applied');
  return { id, version: result.version as number };
}

async function espacio(user: TestUser, nombre = 'Vinculos'): Promise<string> {
  return (await crearAplicado(user, 'workspace', { name: nombre })).id;
}

async function nota(user: TestUser, workspaceId: string, title = 'Nota'): Promise<string> {
  return (
    await crearAplicado(user, 'note', {
      workspaceId,
      title,
      document: '',
      folderId: null,
      tags: [],
      position: 0,
    })
  ).id;
}

async function lista(user: TestUser, workspaceId: string): Promise<string> {
  return (
    await crearAplicado(user, 'list', {
      workspaceId,
      kind: 'tasks',
      title: 'Lista',
      position: 0,
    })
  ).id;
}

async function tarea(user: TestUser, listId: string): Promise<string> {
  return (await crearAplicado(user, 'list_item', { listId, title: 'Tarea', position: 0 })).id;
}

/** Un enlace sin espacio: es de quien lo crea y de nadie mas. */
async function bookmarkSinEspacio(user: TestUser): Promise<string> {
  return (
    await crearAplicado(user, 'bookmark', {
      workspaceId: null,
      url: 'https://example.com/personal',
      title: 'Personal',
      tags: [],
      position: 0,
    })
  ).id;
}

/** Un enlace dentro de un espacio, que se puede mover despues. */
async function bookmarkEnEspacio(
  user: TestUser,
  workspaceId: string,
): Promise<{ id: string; version: number }> {
  return crearAplicado(user, 'bookmark', {
    workspaceId,
    url: 'https://example.com/en-espacio',
    title: 'En el espacio',
    tags: [],
    position: 0,
  });
}

async function invitar(
  duenio: TestUser,
  workspaceId: string,
  invitado: TestUser,
  rol: 'editor' | 'viewer',
): Promise<void> {
  const invitacion = await api.post(
    `/workspaces/${workspaceId}/invitations`,
    { email: invitado.email, role: rol },
    duenio.accessToken,
  );
  expect(invitacion.status).toBe(201);

  const aceptada = await api.post(
    `/invitations/${invitacion.body.data.token}/accept`,
    {},
    invitado.accessToken,
  );
  expect(aceptada.status).toBe(200);
}

interface Escenario {
  workspaceId: string;
  noteId: string;
  itemId: string;
  /** El duenio del espacio, que es quien arma el contenido. */
  duenio: TestUser;
  /** Quien hace el push del vinculo: el duenio, o alguien con el rol pedido. */
  actor: TestUser;
}

/** Una nota y una tarea en el mismo espacio, y quien va a enlazarlas. */
async function notaYTarea(options: { rol?: 'editor' | 'viewer' } = {}): Promise<Escenario> {
  const duenio = await createVerifiedUser(api);
  const workspaceId = await espacio(duenio);
  const noteId = await nota(duenio, workspaceId);
  const itemId = await tarea(duenio, await lista(duenio, workspaceId));

  if (!options?.rol) return { workspaceId, noteId, itemId, duenio, actor: duenio };

  const actor = await createVerifiedUser(api);
  await invitar(duenio, workspaceId, actor, options.rol);
  return { workspaceId, noteId, itemId, duenio, actor };
}

/** Un segundo espacio del mismo duenio, con su propia tarea. */
async function espacioConTarea(user: TestUser): Promise<{ workspaceId: string; itemId: string }> {
  const workspaceId = await espacio(user, 'Otro espacio');
  return { workspaceId, itemId: await tarea(user, await lista(user, workspaceId)) };
}

interface Punta {
  fromType: LinkType;
  fromId: string;
  toType: LinkType;
  toId: string;
  /**
   * Solo lo manda quien lo sabe. `undefined` y no `null`: ausente deja que el
   * contrato ponga su default, que es `manual`.
   */
  origin?: LinkOrigin;
}

/**
 * El id que el contrato deriva de la pareja.
 *
 * El push ya no acepta un id cualquiera para un vinculo: dos dispositivos que
 * crean el mismo par tienen que mandar el mismo, y por eso el arnes lo calcula
 * con la misma funcion que el servidor en vez de inventarlo.
 */
function idDePar(punta: Punta): string {
  return linkIdFor(pairKeyOf(punta.fromType, punta.fromId, punta.toType, punta.toId));
}

/** Un create de vinculo con el id que se le pida, para poder mandar uno malo. */
async function enlazarConId(
  user: TestUser,
  punta: Punta,
  entityId: string,
  clientId?: string,
): Promise<Resultado & { id: string }> {
  const response = await push(user, [
    operation({
      entity: 'link',
      kind: 'create',
      entityId,
      payload: { ...punta },
      ...(clientId === undefined ? {} : { clientId }),
    }),
  ]);
  return { id: entityId, ...(response.body.data.results[0] as Resultado) };
}

async function enlazar(
  user: TestUser,
  punta: Punta,
): Promise<Resultado & { id: string }> {
  return enlazarConId(user, punta, idDePar(punta));
}

async function enlazarAplicado(
  user: TestUser,
  punta: Punta,
): Promise<{ id: string; version: number }> {
  const enlace = await enlazar(user, punta);
  expect(enlace.status, `no se pudo enlazar: ${enlace.error ?? ''}`).toBe('applied');
  return { id: enlace.id, version: enlace.version as number };
}

/**
 * Las filas de una pareja, **con la lapida incluida**.
 *
 * `pair_key` es unico sobre las lapidas tambien, asi que "cuantas filas hay de
 * este par" tiene que contarlas: si el revive insertara en vez de revivir, esto
 * daria dos y la segunda habria reventado contra el indice.
 */
async function filasDelPar(punta: Punta) {
  const { db } = await getDatabase();
  return db
    .select()
    .from(links)
    .where(eq(links.pairKey, pairKeyOf(punta.fromType, punta.fromId, punta.toType, punta.toId)));
}

/**
 * Los cambios de un pull entero, sin cursor.
 *
 * `limit` alto a proposito: estos escenarios arman un espacio con dos o tres
 * filas, y un cupo chico partiria el pull en dos paginas y el test miraria la
 * primera nada mas. El cupo real no es lo que se esta vigilando.
 */
async function pull(user: TestUser) {
  const response = await api.post('/sync/pull', { cursor: null, limit: 200 }, user.accessToken);
  expect(response.status).toBe(200);
  return response.body.data.changes as {
    entity: string;
    record: Record<string, unknown> & { id: string };
  }[];
}

/**
 * Los cambios de `link` que ve una persona que no es la duenia del contenido.
 *
 * Se invita antes de tirar del pull, y no se usa una cuenta cualquiera: alguien
 * sin acceso al espacio no veria **nada**, y el test del vinculo personal
 * pasaria por la razon equivocada --por no ser miembro, no por ser personal--.
 * La distincion es todo el punto del caso.
 */
async function pullComoOtraPersona(duenio: TestUser, workspaceId: string) {
  const otra = await createVerifiedUser(api);
  await invitar(duenio, workspaceId, otra, 'editor');
  return (await pull(otra)).filter((cambio) => cambio.entity === 'link');
}

/** Los cambios de `link` que ve un miembro del espacio. */
async function pullComoMiembro(duenio: TestUser, workspaceId: string) {
  const miembro = await createVerifiedUser(api);
  await invitar(duenio, workspaceId, miembro, 'viewer');
  return (await pull(miembro)).filter((cambio) => cambio.entity === 'link');
}

/** Las filas vivas de un espacio: lo que el pull de la Task 4 va a traer. */
async function linksVivosDelEspacio(workspaceId: string) {
  const { db } = await getDatabase();
  return db
    .select()
    .from(links)
    .where(and(eq(links.workspaceId, workspaceId), isNull(links.deletedAt)));
}

describe('un vinculo se escribe por el push', () => {
  it('enlaza una nota con una tarea del mismo espacio', async () => {
    const { workspaceId, noteId, itemId, actor } = await notaYTarea();

    const pushResult = await enlazar(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });

    expect(pushResult.status).toBe('applied');
    expect(pushResult.version).toBe(1);

    const filas = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({
      workspaceId,
      // En un espacio el vinculo no es de nadie: pertenece al espacio, y por eso
      // `assertCanWrite` es la puerta y no la propiedad de la fila.
      ownerId: null,
      version: 1,
      deletedAt: null,
      origin: 'manual',
    });
    // La clave la calcula el servidor, y es la canonica: las dos puntas se
    // guardan como llegaron, pero la clave no depende del orden.
    expect(filas[0]?.pairKey).toBe(pairKeyOf('note', noteId, 'list_item', itemId));
  });

  it('las dos direcciones del mismo par son una sola fila', async () => {
    const { noteId, itemId, actor } = await notaYTarea();

    const primera = await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    const segunda = await enlazar(actor, {
      fromType: 'list_item',
      fromId: itemId,
      toType: 'note',
      toId: noteId,
    });

    expect(segunda.status).toBe('applied');
    // La version es la de la fila que ya estaba: la segunda operacion se
    // responde, no se escribe. Un bump aqui le diria a cada dispositivo que el
    // vinculo cambio cuando es el mismo.
    expect(segunda.version).toBe(primera.version);

    const filas = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(filas).toHaveLength(1);
    expect(filas[0]?.id).toBe(primera.id);
  });

  it('un create concurrente del mismo par responde applied con la fila que gano', async () => {
    /*
      La carrera real: dos dispositivos crean la misma pareja a la vez. Los dos
      buscan la clave, los dos no la encuentran, y el segundo choca contra
      `links_pair_key_idx`. La respuesta era `rejected` y el cliente perdia la
      operacion de un vinculo que **si existe**; la identidad es la pareja, asi
      que el segundo tiene que leer la fila que gano y responder con su version.

      La busqueda se simula vacia una sola vez, que es exactamente lo que ve el
      segundo dispositivo antes del commit del primero. Despues de la violacion,
      el reintento de lectura es el de verdad.
    */
    const { noteId, itemId, actor } = await notaYTarea();
    const primera = await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });

    const buscar = vi
      .spyOn(syncRepository, 'findLinkByPairKey')
      .mockResolvedValueOnce(null);
    try {
      const segunda = await enlazar(actor, {
        fromType: 'list_item',
        fromId: itemId,
        toType: 'note',
        toId: noteId,
      });
      expect(segunda.status).toBe('applied');
      expect(segunda.version).toBe(primera.version);
    } finally {
      buscar.mockRestore();
    }

    const filas = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(filas).toHaveLength(1);
    expect(filas[0]?.id).toBe(primera.id);
  });

  it('la carrera tambien unifica el origen: un reclamo manual gana sobre mention', async () => {
    /*
      El tercer camino del origen, y el que una respuesta a ciegas dejaba abierto:
      el create concurrente relee la fila que gano y sigue por el manejo normal.
      Si contestara solo con su version, un vinculo que el primer dispositivo creo
      desde un chip quedaria `mention` aunque el segundo lo este creando a mano, y
      la reconciliacion de la etapa 2 borraria ese reenlace manual. La fila se
      reescribe, asi que la version que vuelve es la del bump y no la del ganador.
    */
    const { noteId, itemId, actor } = await notaYTarea();
    const primera = await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
      origin: 'mention',
    });

    const buscar = vi
      .spyOn(syncRepository, 'findLinkByPairKey')
      .mockResolvedValueOnce(null);
    try {
      const segunda = await enlazar(actor, {
        fromType: 'note',
        fromId: noteId,
        toType: 'list_item',
        toId: itemId,
        origin: 'manual',
      });
      expect(segunda.status).toBe('applied');
      expect(segunda.version).toBe(primera.version + 1);
    } finally {
      buscar.mockRestore();
    }

    const [fila] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(fila?.origin).toBe('manual');
    expect(fila?.version).toBe(primera.version + 1);
  });

  it('rechaza un id que no deriva del par', async () => {
    /*
      El id de un vinculo lo deriva el contrato de la pareja, y el servidor lo
      comprueba antes de buscar nada. Sin la comprobacion, dos dispositivos que
      creaban el mismo par sin haberse visto insertaban su propio id: el primero
      ganaba la clave y el segundo se respondia con la fila ganadora, pero el
      primero se quedaba con una fila `pending` en su cache que el pull nunca
      llenaba --el fantasma que encontro la revision de la etapa 1--.
    */
    const { noteId, itemId, actor } = await notaYTarea();
    const punta = {
      fromType: 'note' as LinkType,
      fromId: noteId,
      toType: 'list_item' as LinkType,
      toId: itemId,
    };

    const pushResult = await enlazarConId(actor, punta, randomUUID());

    expect(pushResult.status).toBe('rejected');
    expect(pushResult.error).toMatch(/derived from its pair/i);
    expect(await filasDelPar(punta)).toHaveLength(0);
  });

  it('dos dispositivos que crean el mismo par fabrican el mismo id', async () => {
    // La razon de derivar el id: el par es la identidad, no la fila. Con el mismo
    // id, el segundo create del otro dispositivo se responde y no deja una
    // segunda fila --ni un id distinto que la cache del primero no sepa llenar--.
    const { noteId, itemId, actor } = await notaYTarea();
    const punta = {
      fromType: 'note' as LinkType,
      fromId: noteId,
      toType: 'list_item' as LinkType,
      toId: itemId,
    };

    const primera = await enlazar(actor, punta);
    expect(primera.status).toBe('applied');

    const segunda = await enlazarConId(
      actor,
      { fromType: 'list_item', fromId: itemId, toType: 'note', toId: noteId },
      primera.id,
      'otro-dispositivo',
    );
    expect(segunda.status).toBe('applied');
    expect(segunda.id).toBe(primera.id);

    const filas = await filasDelPar(punta);
    expect(filas).toHaveLength(1);
    expect(filas[0]?.id).toBe(primera.id);
  });

  it('rechaza un vinculo entre dos espacios distintos', async () => {
    // Es la primera pregunta del spec, y la respuesta es que no: un vinculo
    // cruza entidades, no espacios. Si cruzara, cada uno de los dos espacios
    // tendria una fila que el otro no puede ver y que apunta a algo que no esta.
    const { noteId, duenio } = await notaYTarea();
    const otro = await espacioConTarea(duenio);

    const pushResult = await enlazar(duenio, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: otro.itemId,
    });

    expect(pushResult.status).toBe('rejected');
    // El motivo, y no solo el estado: `space` aparece dentro de `workspace` en el
    // error del contrato, asi que el patron tiene que ser la frase entera.
    expect(pushResult.error).toMatch(/cross spaces/i);
    expect(
      await filasDelPar({
        fromType: 'note',
        fromId: noteId,
        toType: 'list_item',
        toId: otro.itemId,
      }),
    ).toHaveLength(0);
  });

  it('rechaza un vinculo que apunta a algo que no existe', async () => {
    // La punta es polimorfica y no lleva clave foranea, asi que la integridad la
    // comprueba esta rama: sin ella, la fila entra y el grafo tiene un salto a
    // ninguna parte que ninguna pantalla sabe dibujar.
    const { noteId, actor } = await notaYTarea();

    const pushResult = await enlazar(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: randomUUID(),
    });

    expect(pushResult.status).toBe('rejected');
    // El motivo, y no solo el estado: hoy --sin la rama-- todo `link` se
    // rechaza por el contrato, y un test que solo mirara el estado pasaria por
    // la razon equivocada.
    expect(pushResult.error).toMatch(/does not exist/i);
  });

  it('no enlaza una punta que ya tiene lapida', async () => {
    // Una punta borrada no esta: el pull ya no la trae, y un vinculo que la
    // apunte es un salto a algo que ninguna pantalla puede abrir. La rama lo
    // comprueba (`resolverPuntaDeVinculo` mira `deletedAt`), y esto lo fija:
    // sin el `deletedAt` en la condicion, la fila existiria y el vinculo entraria.
    const { workspaceId, noteId, actor } = await notaYTarea();
    const otra = await nota(actor, workspaceId, 'Se borra');

    const borrado = await push(actor, [
      operation({ entity: 'note', kind: 'delete', entityId: otra, baseVersion: 1 }),
    ]);
    expect(borrado.body.data.results[0].status).toBe('applied');

    const pushResult = await enlazar(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'note',
      toId: otra,
    });

    expect(pushResult.status).toBe('rejected');
    expect(pushResult.error).toMatch(/does not exist/i);
    expect(
      await filasDelPar({
        fromType: 'note',
        fromId: noteId,
        toType: 'note',
        toId: otra,
      }),
    ).toHaveLength(0);
  });

  it('rechaza el mismo elemento en las dos puntas', async () => {
    // Lo dice `linkSchema` y lo repite el CHECK de la tabla. Aqui se afirma que
    // el camino de escritura pasa por el contrato: sin esa validacion, el
    // rechazo llegaria desde Postgres como un `failed` sin motivo legible.
    const { noteId, actor } = await notaYTarea();

    const pushResult = await enlazar(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'note',
      toId: noteId,
    });

    expect(pushResult.status).toBe('rejected');
    expect(pushResult.error).toMatch(/itself/i);
  });
});

describe('el vinculo personal', () => {
  it('un bookmark personal se enlaza como vinculo personal', async () => {
    // La punta personal manda: el vinculo no entra en el espacio de la otra
    // punta, porque entonces medio vinculo seria visible para gente que no
    // puede ver el bookmark.
    const { workspaceId, noteId, actor } = await notaYTarea();
    const bookmarkId = await bookmarkSinEspacio(actor);

    const pushResult = await enlazar(actor, {
      fromType: 'bookmark',
      fromId: bookmarkId,
      toType: 'note',
      toId: noteId,
    });

    expect(pushResult.status).toBe('applied');
    expect(await linksVivosDelEspacio(workspaceId)).toHaveLength(0);

    const filas = await filasDelPar({
      fromType: 'bookmark',
      fromId: bookmarkId,
      toType: 'note',
      toId: noteId,
    });
    expect(filas).toHaveLength(1);
    // Sin espacio tiene que haber duenio: es el CHECK de la tabla y es lo que
    // hace que el vinculo sea visible para una sola persona.
    expect(filas[0]).toMatchObject({ workspaceId: null, ownerId: actor.userId });
  });

  it('no enlaza el bookmark personal de otra persona', async () => {
    // El id de un bookmark ajeno no es una forma de colgarlo de un vinculo
    // propio: si la fila entrara, el grafo de esta persona tendria un salto a algo
    // que no puede leer.
    const { noteId, actor } = await notaYTarea();
    const otra = await createVerifiedUser(api);
    const ajeno = await bookmarkSinEspacio(otra);

    const pushResult = await enlazar(actor, {
      fromType: 'bookmark',
      fromId: ajeno,
      toType: 'note',
      toId: noteId,
    });

    expect(pushResult.status).toBe('rejected');
    expect(pushResult.error).toMatch(/not found/i);
    expect(
      await filasDelPar({
        fromType: 'bookmark',
        fromId: ajeno,
        toType: 'note',
        toId: noteId,
      }),
    ).toHaveLength(0);
  });

  it('con dos puntas personales, la ajena tambien se comprueba', async () => {
    // El caso que una comprobacion de "la primera punta personal" deja pasar:
    // mi bookmark primero, el de otra persona segundo. La fila se insertaria con
    // mi duenio y una punta que no puedo leer, asi que se comprueban **todas** las
    // puntas personales y no la que aparezca primero.
    const yo = await createVerifiedUser(api);
    const mia = await bookmarkSinEspacio(yo);

    const otra = await createVerifiedUser(api);
    const ajena = await bookmarkSinEspacio(otra);

    const pushResult = await enlazar(yo, {
      fromType: 'bookmark',
      fromId: mia,
      toType: 'bookmark',
      toId: ajena,
    });

    expect(pushResult.status).toBe('rejected');
    // El motivo: sin el, este test pasaria tambien si la operacion se rechazara
    // por cualquier otra cosa --un tipo que no vale, una punta que no existe-- y
    // dejaria de vigilar la comprobacion del duenio, que es lo unico que mira.
    expect(pushResult.error).toMatch(/not found/i);
    expect(
      await filasDelPar({
        fromType: 'bookmark',
        fromId: mia,
        toType: 'bookmark',
        toId: ajena,
      }),
    ).toHaveLength(0);
  });
});

describe('el permiso del vinculo', () => {
  it('un viewer no puede enlazar', async () => {
    const { noteId, itemId, actor } = await notaYTarea({ rol: 'viewer' });

    const pushResult = await enlazar(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });

    expect(pushResult.status).toBe('rejected');
    expect(pushResult.error).toMatch(/edit access/i);
    expect(
      await filasDelPar({
        fromType: 'note',
        fromId: noteId,
        toType: 'list_item',
        toId: itemId,
      }),
    ).toHaveLength(0);
  });

  it('un viewer no puede enlazar su bookmark personal con una nota del espacio', async () => {
    /*
      La punta personal no es una puerta.

      El spec lo dice con esas palabras: escribir un vinculo exige poder escribir
      en **los dos** extremos, y comprobar solo el lado personal dejaba pasar este
      caso --un viewer que enlaza su bookmark con una nota del espacio-- mientras
      la misma persona, con las dos puntas del espacio, recibia el 403. La
      comprobacion del otro extremo es la que hace que el permiso no dependa de de
      que lado este el bookmark.
    */
    const { noteId, actor } = await notaYTarea({ rol: 'viewer' });
    const mio = await bookmarkSinEspacio(actor);

    const pushResult = await enlazar(actor, {
      fromType: 'bookmark',
      fromId: mio,
      toType: 'note',
      toId: noteId,
    });

    expect(pushResult.status).toBe('rejected');
    expect(pushResult.error).toMatch(/edit access/i);
    expect(
      await filasDelPar({
        fromType: 'bookmark',
        fromId: mio,
        toType: 'note',
        toId: noteId,
      }),
    ).toHaveLength(0);
  });

  it('quien no es miembro del espacio tampoco puede enlazar algo de ahi', async () => {
    // El otro lado de la misma regla: sin la comprobacion de la punta de espacio,
    // el id de una nota ajena --que un miembro pudo compartir sin querer, o que
    // viajo en un pull que ya no le corresponde-- alcanza para colgarla de un
    // vinculo propio. No es una puerta de lectura, pero tampoco es suya.
    const { noteId } = await notaYTarea();
    const ajeno = await createVerifiedUser(api);
    const suyo = await bookmarkSinEspacio(ajeno);

    const pushResult = await enlazar(ajeno, {
      fromType: 'bookmark',
      fromId: suyo,
      toType: 'note',
      toId: noteId,
    });

    expect(pushResult.status).toBe('rejected');
    expect(pushResult.error).toMatch(/not found/i);
    expect(
      await filasDelPar({
        fromType: 'bookmark',
        fromId: suyo,
        toType: 'note',
        toId: noteId,
      }),
    ).toHaveLength(0);
  });

  it('un editor del espacio puede borrar un vinculo del espacio', async () => {
    // El borrado de un vinculo usa `assertCanWrite` y no la propiedad del
    // espacio: un vinculo es lo unico de la lista que se puede volver a derivar,
    // y negarselo al editor que si puede crear el vinculo seria una asimetria sin
    // motivo. Con `assertCanDelete` este test es el que falla.
    const { workspaceId, noteId, itemId, duenio } = await notaYTarea();
    const enlace = await enlazarAplicado(duenio, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });

    const editor = await createVerifiedUser(api);
    await invitar(duenio, workspaceId, editor, 'editor');

    const borrado = await push(editor, [
      operation({ entity: 'link', kind: 'delete', entityId: enlace.id, baseVersion: enlace.version }),
    ]);

    expect(borrado.body.data.results[0].status).toBe('applied');
    const [fila] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(fila?.deletedAt).toBeTruthy();
  });

  it('borrar un vinculo que nunca existio responde applied y no rejected', async () => {
    /*
      El caso que cierra el defecto del cliente: crear y desenlazar mientras el
      `create` esta **en vuelo**. El dispositivo retira su alta y manda la baja
      igual; el servidor aplico la alta y la baja encuentra la fila y la
      tumba. Pero si el alta nunca llego, la baja encuentra el hueco, y un
      `rejected` ahi deja la cola con una operacion fallida y un intento gastado
      por cada vinculo creado y deshecho.

      Un delete es una declaracion de intencion --"esto no tiene que estar"-- y
      no una precondicion: que la fila no este ya cumple la intencion.
    */
    const { noteId, itemId, duenio } = await notaYTarea();
    const punta = {
      fromType: 'note' as const,
      fromId: noteId,
      toType: 'list_item' as const,
      toId: itemId,
    };

    const borrado = await push(duenio, [
      operation({ entity: 'link', kind: 'delete', entityId: idDePar(punta), baseVersion: 0 }),
    ]);

    const [result] = borrado.body.data.results as Resultado[];
    expect(result?.status).toBe('applied');
    expect(result?.error).toBeNull();
    expect(await filasDelPar(punta)).toHaveLength(0);
  });

  it('un viewer no puede borrar un vinculo del espacio', async () => {
    // La idempotencia no abre la puerta: con la fila delante, el permiso se
    // sigue comprobando, y un viewer no escribe en el espacio ni para tapar un
    // vinculo que ya existe.
    const { noteId, itemId, actor, duenio } = await notaYTarea({ rol: 'viewer' });
    const enlace = await enlazarAplicado(duenio, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });

    const intento = await push(actor, [
      operation({ entity: 'link', kind: 'delete', entityId: enlace.id, baseVersion: enlace.version }),
    ]);

    const [result] = intento.body.data.results as Resultado[];
    expect(result?.status).toBe('rejected');
    expect(result?.error).toMatch(/edit access/i);
    const [fila] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(fila?.deletedAt).toBeNull();
  });

  it('un miembro del espacio no puede borrar el vinculo personal de otra persona', async () => {
    // La otra mitad de la regla, y la que importa: un miembro cualquiera del
    // espacio conoce el id del vinculo porque lo vio en su pull, y el vinculo
    // personal es de una sola persona aunque una de sus puntas este en el
    // espacio. Sin la rama del dueno, cualquiera lo tumba.
    const duenio = await createVerifiedUser(api);
    const workspaceId = await espacio(duenio);
    const noteId = await nota(duenio, workspaceId);
    const personal = await bookmarkSinEspacio(duenio);
    const enlace = await enlazarAplicado(duenio, {
      fromType: 'bookmark',
      fromId: personal,
      toType: 'note',
      toId: noteId,
    });

    const intruso = await createVerifiedUser(api);
    await invitar(duenio, workspaceId, intruso, 'editor');

    const intento = await push(intruso, [
      operation({ entity: 'link', kind: 'delete', entityId: enlace.id, baseVersion: enlace.version }),
    ]);

    expect(intento.body.data.results[0].status).toBe('rejected');
    // Y por el motivo correcto: es el 404 del duenio, no otro rechazo de rebote.
    expect(intento.body.data.results[0].error).toMatch(/not found/i);
    const [fila] = await filasDelPar({
      fromType: 'bookmark',
      fromId: personal,
      toType: 'note',
      toId: noteId,
    });
    expect(fila?.deletedAt).toBeNull();
  });

  it('el update no puede mover las puntas', async () => {
    // `pair_key` es unico y lo calcula el servidor: si un update pudiera cambiar
    // `fromId`, la clave se quedaria diciendo el par viejo y el indice unico
    // dejaria de proteger el par nuevo. Un vinculo no se mueve: se borra y se
    // hace otro, y por eso el origen si se puede corregir y las puntas no.
    const { workspaceId, noteId, itemId, actor } = await notaYTarea();
    const enlace = await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    const otraNota = await nota(actor, workspaceId, 'Otra');

    const intento = await push(actor, [
      operation({
        entity: 'link',
        kind: 'update',
        entityId: enlace.id,
        baseVersion: enlace.version,
        payload: { fromId: otraNota },
      }),
    ]);

    expect(intento.body.data.results[0].status).toBe('rejected');
    // El motivo, y no solo el estado: sin el, este test pasaria con cualquier
    // otro rechazo del vinculo --un origen invalido, un permiso-- y dejaria de
    // vigilar que las puntas no se mueven.
    expect(intento.body.data.results[0].error).toMatch(/cannot change/i);
    const [fila] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(fila?.fromId).toBe(noteId);
    expect(fila?.pairKey).toBe(pairKeyOf('note', noteId, 'list_item', itemId));
  });

  it('el update no puede mudar el vinculo a un espacio ni ponerle dueno', async () => {
    /*
      La pertenencia se deriva de las puntas y el cliente no la escribe. La
      lista blanca del sanitizador descarta `workspaceId` y `ownerId`, y eso
      solo no alcanza: la operacion respondia `applied`, asi que un cliente
      creia haber mudado el vinculo y volvia a mandarlo. Un rechazo con motivo es
      la unica respuesta que no deja esa creencia.
    */
    const { workspaceId, noteId, itemId, actor } = await notaYTarea();
    const otro = await espacio(actor, 'Otro espacio');
    const enlace = await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });

    for (const payload of [{ workspaceId: otro }, { ownerId: actor.userId }]) {
      const intento = await push(actor, [
        operation({
          entity: 'link',
          kind: 'update',
          entityId: enlace.id,
          baseVersion: enlace.version,
          payload,
        }),
      ]);
      const resultado = intento.body.data.results[0] as Resultado;
      expect(resultado.status).toBe('rejected');
      expect(resultado.error).toMatch(/lives where its ends live/i);
    }

    const [fila] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(fila?.workspaceId).toBe(workspaceId);
    expect(fila?.ownerId).toBeNull();
  });

  it('el origin si se puede corregir, y la clave del par no cambia', async () => {
    // El unico campo del vinculo que un update puede tocar: la reconciliacion de
    // la etapa 2 marca como `mention` lo que se deriva de un chip, y para eso
    // tiene que poder escribir el origen sin tocar la pareja.
    const { noteId, itemId, actor } = await notaYTarea();
    const enlace = await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });

    const cambio = await push(actor, [
      operation({
        entity: 'link',
        kind: 'update',
        entityId: enlace.id,
        baseVersion: enlace.version,
        payload: { origin: 'mention' },
      }),
    ]);

    expect(cambio.body.data.results[0].status).toBe('applied');
    const [fila] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(fila?.origin).toBe('mention');
    expect(fila?.pairKey).toBe(pairKeyOf('note', noteId, 'list_item', itemId));
  });
});

describe('la pareja borrada se revive y no se duplica', () => {
  it('volver a enlazar un par borrado revive la fila, con la version sumada', async () => {
    // `pair_key` es unico **sobre las lapidas tambien**, asi que volver a
    // enlazar el mismo par no puede insertar: chocaria contra el indice. La fila
    // se revive, y es la misma fila: su id no cambia.
    const { noteId, itemId, actor } = await notaYTarea();
    const enlace = await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });

    const borrado = await push(actor, [
      operation({ entity: 'link', kind: 'delete', entityId: enlace.id, baseVersion: enlace.version }),
    ]);
    expect(borrado.body.data.results[0].status).toBe('applied');

    const [lapida] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(lapida?.deletedAt).toBeTruthy();

    const revival = await enlazar(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });

    expect(revival.status).toBe('applied');
    // 1 del create, 1 del delete, 1 del revive: la lapida no se salta la
    // numeracion, porque los demas dispositivos tienen que ver el cambio.
    expect(revival.version).toBe(3);

    const filas = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(filas).toHaveLength(1);
    expect(filas[0]?.id).toBe(enlace.id);
    expect(filas[0]?.deletedAt).toBeNull();
    expect(filas[0]?.version).toBe(3);
  });

  it('un cliente que no manda origen revive el vinculo como manual', async () => {
    // El contrato pone `manual` cuando el origen no viene, y `manual` es el
    // ganador de los dos origenes. Es la direccion segura: lo que no se puede
    // probar derivable no se borra, porque un vinculo recuperado a mano por un
    // cliente viejo es indistinguible de uno que la persona creo a mano. La otra
    // direccion --una mencion degradando un vinculo manual-- es la que no pasa,
    // y la vigila el test de abajo.
    const { noteId, itemId, actor } = await notaYTarea();
    const enlace = await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
      origin: 'mention',
    });

    const borrado = await push(actor, [
      operation({ entity: 'link', kind: 'delete', entityId: enlace.id, baseVersion: enlace.version }),
    ]);
    expect(borrado.body.data.results[0].status).toBe('applied');

    // Un cliente que no manda origen: el contrato lo pondria en `manual`.
    const revival = await enlazar(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });

    expect(revival.status).toBe('applied');
    const [fila] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(fila?.origin).toBe('manual');
    expect(fila?.deletedAt).toBeNull();
  });

  /**
   * El origen `manual` gana en **los dos** caminos que no insertan.
   *
   * Un vinculo que se creo desde un chip y despues se borra y se vuelve a crear
   * a mano no puede seguir siendo `mention`: la reconciliacion de la etapa 2
   * borra lo que es derivable, y borraria un acto de la persona. Lo mismo con la
   * fila que nunca se borro, que es el camino normal --el boton del panel
   * reenlaza-- y el que se quedaba sin mirar.
   */
  it('un vinculo mencionado que se crea a mano pasa a manual, vivo o revivido', async () => {
    const { workspaceId, noteId, itemId, actor } = await notaYTarea();
    const otraNota = await nota(actor, workspaceId, 'Otra');

    // Vivo: la pareja ya existe y la segunda operacion se responde sin insertar.
    await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
      origin: 'mention',
    });
    const aMano = await enlazar(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
      origin: 'manual',
    });
    expect(aMano.status).toBe('applied');
    const [viva] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(viva?.origin).toBe('manual');

    // Revivido: se borra y se vuelve a crear a mano.
    const enlace = await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: otraNota,
      toType: 'list_item',
      toId: itemId,
      origin: 'mention',
    });
    const borrado = await push(actor, [
      operation({ entity: 'link', kind: 'delete', entityId: enlace.id, baseVersion: enlace.version }),
    ]);
    expect(borrado.body.data.results[0].status).toBe('applied');

    const revival = await enlazar(actor, {
      fromType: 'note',
      fromId: otraNota,
      toType: 'list_item',
      toId: itemId,
      origin: 'manual',
    });
    expect(revival.status).toBe('applied');
    const [revivida] = await filasDelPar({
      fromType: 'note',
      fromId: otraNota,
      toType: 'list_item',
      toId: itemId,
    });
    expect(revivida?.origin).toBe('manual');
  });

  it('una mencion no le quita lo manual a un vinculo, vivo o revivido', async () => {
    // La otra direccion: `manual` no se puede reconstruir de nada, asi que una
    // mencion que vuelve a pasar por el mismo par no lo degrada a derivable.
    const { workspaceId, noteId, itemId, actor } = await notaYTarea();
    const otraNota = await nota(actor, workspaceId, 'Otra');

    await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
      origin: 'manual',
    });
    const mencion = await enlazar(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
      origin: 'mention',
    });
    expect(mencion.status).toBe('applied');
    const [viva] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(viva?.origin).toBe('manual');

    const enlace = await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: otraNota,
      toType: 'list_item',
      toId: itemId,
      origin: 'manual',
    });
    const borrado = await push(actor, [
      operation({ entity: 'link', kind: 'delete', entityId: enlace.id, baseVersion: enlace.version }),
    ]);
    expect(borrado.body.data.results[0].status).toBe('applied');

    const revival = await enlazar(actor, {
      fromType: 'note',
      fromId: otraNota,
      toType: 'list_item',
      toId: itemId,
      origin: 'mention',
    });
    expect(revival.status).toBe('applied');
    const [revivida] = await filasDelPar({
      fromType: 'note',
      fromId: otraNota,
      toType: 'list_item',
      toId: itemId,
    });
    expect(revivida?.origin).toBe('manual');
  });

  it('el revive recalcula la pertenencia y no deja el vinculo en el espacio viejo', async () => {
    /*
      El origen se conserva; **la pertenencia no**.

      La secuencia no necesita concurrencia: se enlaza una nota con un bookmark
      dentro del espacio, se borra el vinculo, y despues el bookmark se mueve a
      personal. Al volver a enlazar, la pareja es la misma y la fila se revive,
      pero las puntas ya no estan las dos en el espacio. Si el revive solo
      escribiera `deleted_at`, la fila se quedaria en el espacio apuntando a un
      bookmark privado: cada miembro del espacio aprenderia su id y su tipo.

      El origen es de otra pregunta --de donde salio el vinculo-- y por eso sigue
      intacto; el espacio y el duenio son de esta, y se reescriben con lo que
      acaban de calcular las reglas 5 y 6.
    */
    const { workspaceId, noteId, actor } = await notaYTarea();
    const bookmark = await bookmarkEnEspacio(actor, workspaceId);

    const enlace = await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'bookmark',
      toId: bookmark.id,
    });

    const [enElEspacio] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'bookmark',
      toId: bookmark.id,
    });
    expect(enElEspacio?.workspaceId).toBe(workspaceId);

    const borrado = await push(actor, [
      operation({ entity: 'link', kind: 'delete', entityId: enlace.id, baseVersion: enlace.version }),
    ]);
    expect(borrado.body.data.results[0].status).toBe('applied');

    // El bookmark se va a personal: `workspaceId: null` es la mudanza a "sin
    // asignar", y el servidor le pone duenio en la misma escritura.
    const mudanza = await push(actor, [
      operation({
        entity: 'bookmark',
        kind: 'update',
        entityId: bookmark.id,
        baseVersion: bookmark.version,
        payload: { workspaceId: null },
      }),
    ]);
    expect(mudanza.body.data.results[0].status).toBe('applied');

    const revival = await enlazar(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'bookmark',
      toId: bookmark.id,
    });
    expect(revival.status).toBe('applied');

    const [revivida] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'bookmark',
      toId: bookmark.id,
    });
    expect(revivida?.id).toBe(enlace.id);
    expect(revivida?.deletedAt).toBeNull();
    // Personal: sin espacio y con duenio, que es lo que el CHECK de la tabla
    // exige y lo que hace que la fila no salga del duenio en el pull.
    expect(revivida?.workspaceId).toBeNull();
    expect(revivida?.ownerId).toBe(actor.userId);
    // Y ya no aparece entre los vinculos vivos del espacio.
    expect(
      (await linksVivosDelEspacio(workspaceId)).filter((fila) => fila.id === enlace.id),
    ).toHaveLength(0);
  });
});

describe('la pertenencia del vinculo sigue a la de sus puntas', () => {
  it('si una punta se muda, el par ya enlazado se reescribe y sale del espacio viejo', async () => {
    /*
      El mismo defecto del revive, en el camino mas comun: la fila que nunca se
      borro.

      Reenlazar un par que ya esta vivo es la operacion normal --el chip de una
      nota, el boton del panel--, y hoy se responde `applied` sin escribir nada
      porque "el vinculo ya esta". Pero la pertenencia no la decide la fila: la
      deciden las puntas, y una punta se puede haber mudado desde que se enlazo.
      Si el bookmark se fue a personal y la fila sigue en el espacio, el vinculo
      sigue visible para gente que ya no puede ver las dos puntas, y cada uno
      aprende el id y el tipo del bookmark privado.

      La pertenencia nueva ya esta calculada unas lineas arriba; el arreglo es
      escribirla cuando no coincide, y no cuando coincide --que es lo que el
      no-op protege: reenlazar lo mismo no puede decirle a cada dispositivo que
      el vinculo cambio--.
    */
    const { workspaceId, noteId, actor } = await notaYTarea();
    const bookmark = await bookmarkEnEspacio(actor, workspaceId);

    const enlace = await enlazarAplicado(actor, {
      fromType: 'note',
      fromId: noteId,
      toType: 'bookmark',
      toId: bookmark.id,
    });

    const [enElEspacio] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'bookmark',
      toId: bookmark.id,
    });
    expect(enElEspacio?.workspaceId).toBe(workspaceId);
    expect(enElEspacio?.ownerId).toBeNull();

    // La punta se muda a personal: `workspaceId: null` es la mudanza a "sin
    // asignar", y el servidor le pone duenio en la misma escritura.
    const mudanza = await push(actor, [
      operation({
        entity: 'bookmark',
        kind: 'update',
        entityId: bookmark.id,
        baseVersion: bookmark.version,
        payload: { workspaceId: null },
      }),
    ]);
    expect(mudanza.body.data.results[0].status).toBe('applied');

    // Y se vuelve a enlazar el mismo par, en la otra direccion: la fila existe y
    // esta viva.
    const segunda = await enlazar(actor, {
      fromType: 'bookmark',
      fromId: bookmark.id,
      toType: 'note',
      toId: noteId,
    });
    expect(segunda.status).toBe('applied');

    const [fila] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'bookmark',
      toId: bookmark.id,
    });
    // La misma fila, con la pertenencia nueva.
    expect(fila?.id).toBe(enlace.id);
    expect(fila?.workspaceId).toBeNull();
    expect(fila?.ownerId).toBe(actor.userId);
    // Y con la version sumada: el cambio tiene que llegar a los demas
    // dispositivos, o siguen creyendo que el vinculo vive en el espacio.
    expect(fila?.version).toBe(2);
    expect(
      (await linksVivosDelEspacio(workspaceId)).filter((vivo) => vivo.id === enlace.id),
    ).toHaveLength(0);
  });
});

describe('el pull entrega los vinculos', () => {
  it('el vinculo de un espacio llega a cualquier miembro', async () => {
    // La mitad que faltaba: la escritura guardo la fila (Task 3) y el pull no la
    // proyectaba, asi que el otro movil nunca se enteraba del vinculo. El
    // miembro es `viewer` a proposito: leer un vinculo no exige poder escribir
    // uno, y la proyeccion tiene que servirle igual.
    const { workspaceId, noteId, itemId, duenio } = await notaYTarea();
    await enlazarAplicado(duenio, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });

    const deUnMiembro = await pullComoMiembro(duenio, workspaceId);

    expect(deUnMiembro).toHaveLength(1);
    expect(deUnMiembro[0]?.record).toMatchObject({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
      workspaceId,
      // Miembro de un espacio ajeno al contenido: lo ve porque esta en el
      // espacio, y no porque se lo hayan compartido aparte.
      role: 'viewer',
      shared: false,
    });
  });

  it('el vinculo personal no aparece en el pull de otra persona', async () => {
    // El vinculo personal tiene una punta en el espacio, pero la fila no: si el
    // bloque filtrara solo por el espacio de las puntas, cada miembro aprenderia
    // el id y el tipo del bookmark privado de quien lo creo.
    const { workspaceId, noteId, actor } = await notaYTarea();
    const bookmarkId = await bookmarkSinEspacio(actor);
    await enlazarAplicado(actor, {
      fromType: 'bookmark',
      fromId: bookmarkId,
      toType: 'note',
      toId: noteId,
    });

    const deOtra = await pullComoOtraPersona(actor, workspaceId);

    expect(deOtra).toEqual([]);
  });

  it('el vinculo personal si llega a su duenio', async () => {
    // La otra cara del filtro, y la que lo justifica: sin la rama del duenio el
    // vinculo personal existe en la base y no llega nunca, ni a quien lo creo.
    // El `ownerId` solo se escribe cuando no hay espacio, asi que el `OR` se
    // apoya en esa columna y no en el espacio de las puntas.
    const { noteId, actor } = await notaYTarea();
    const bookmarkId = await bookmarkSinEspacio(actor);
    const enlace = await enlazarAplicado(actor, {
      fromType: 'bookmark',
      fromId: bookmarkId,
      toType: 'note',
      toId: noteId,
    });

    const mios = (await pull(actor)).filter((cambio) => cambio.entity === 'link');

    expect(mios).toHaveLength(1);
    expect(mios[0]?.record).toMatchObject({
      id: enlace.id,
      workspaceId: null,
      ownerId: actor.userId,
      // Sin espacio no hay rol de nadie que calcular: es del duenio y de nadie
      // mas, igual que un bookmark sin asignar.
      role: 'owner',
      shared: false,
    });
  });

  it('un vinculo borrado llega como tombstone', async () => {
    // Borrar un vinculo es un cambio de fila, no una desaparicion: el
    // dispositivo que ya lo tiene cacheado necesita que se lo digan, porque el
    // pull filtra por cursor y una fila que deja de aparecer no borra nada.
    const { workspaceId, noteId, itemId, duenio } = await notaYTarea();
    const enlace = await enlazarAplicado(duenio, {
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });

    const borrado = await push(duenio, [
      operation({ entity: 'link', kind: 'delete', entityId: enlace.id, baseVersion: enlace.version }),
    ]);
    expect(borrado.body.data.results[0].status).toBe('applied');

    const cambios = await pull(duenio);
    const link = cambios.find((cambio) => cambio.entity === 'link');

    expect(link).toBeDefined();
    expect(link?.record['id']).toBe(enlace.id);
    // La lapida conserva la pertenencia: se borra el vinculo, no el espacio del
    // que era, y el dispositivo tiene que poder ubicar la fila que va a quitar.
    expect(link?.record['workspaceId']).toBe(workspaceId);
    // `toBeDefined` antes: `not.toBeNull()` tambien pasaria con `undefined`, y
    // un bloque que no proyectara nada daria el test por bueno.
    expect(link?.record['deletedAt']).toBeTruthy();
  });
});

