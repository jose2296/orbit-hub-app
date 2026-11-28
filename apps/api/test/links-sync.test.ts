import type { LinkOrigin, LinkType, SyncOperation } from '@orbit-hub/contracts';
import { pairKeyOf } from '@orbit-hub/contracts';
import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getDatabase } from '../src/db/client.js';
import { links } from '../src/db/content-schema.js';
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

async function enlazar(
  user: TestUser,
  punta: Punta,
): Promise<Resultado & { id: string }> {
  const { id, result } = await crear(user, 'link', { ...punta });
  return { id, ...result };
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
    const [fila] = await filasDelPar({
      fromType: 'note',
      fromId: noteId,
      toType: 'list_item',
      toId: itemId,
    });
    expect(fila?.fromId).toBe(noteId);
    expect(fila?.pairKey).toBe(pairKeyOf('note', noteId, 'list_item', itemId));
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

  it('el revive conserva el origin de la fila y no el de la operacion', async () => {
    // La reconciliacion de la etapa 2 borra lo que es `mention`, porque se puede
    // volver a derivar. Si revivir pisara el origen con el de la operacion, un
    // vinculo manual revivido por una mencion pasaria a ser borrable, y la
    // reconciliacion borraria un vinculo que alguien hizo a mano.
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
    expect(fila?.origin).toBe('mention');
    expect(fila?.deletedAt).toBeNull();
  });
});
