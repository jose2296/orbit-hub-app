import type { LinkClaim, LinkType } from '@orbit-hub/contracts';
import { linkClaimSchema, linkIdFor, pairKeyOf } from '@orbit-hub/contracts';

import { enqueueOperation, getLocalStoreReady } from '@/lib/offline';

import { canUnlink, mentionedInNoteDocuments, type LinkEnd } from './panel';
import { linkFromRow } from './record';
import { readLinkRecordsFor } from './records';

/**
 * Enlazar y desenlazar, en la cache y en el outbox.
 *
 * Igual que el resto de las escrituras de la app: primero el dispositivo, y la
 * red despues. La seccion no espera a nada y la operacion viaja cuando puede.
 *
 * Las dos acciones escriben **la fila del vinculo y nunca las entidades**. Es la
 * regla que el spec repite por dos caminos —desenlazar no borra, y un vínculo se
 * borra solo— y este es el unico sitio que escribe.
 */

/** El id que el servidor va a aceptar, derivado de la pareja. */
function derivedId(claim: LinkClaim): string {
  return linkIdFor(pairKeyOf(claim.fromType, claim.fromId, claim.toType, claim.toId));
}

function samePair(a: LinkClaim, b: LinkClaim): boolean {
  return (
    pairKeyOf(a.fromType, a.fromId, a.toType, a.toId) ===
    pairKeyOf(b.fromType, b.fromId, b.toType, b.toId)
  );
}

/**
 * Enlaza dos cosas a mano.
 *
 * Devuelve el id del vinculo, o `null` cuando no habia nada que escribir: el par
 * consigo mismo, un reclamo que el contrato rechaza, o un vinculo que ya existe.
 * Un `null` no es un fallo — es "ya estaba", y la seccion no tiene que decir
 * nada mas.
 *
 * El payload es el **reclamo** y no la fila entera: el espacio y el dueno los
 * deriva el servidor de las dos puntas, y un cliente que los mandara elegiria
 * donde vive un vinculo entre cosas de un espacio que no es suyo.
 */
export async function linkEntities(from: LinkEnd, to: LinkEnd): Promise<string | null> {
  // Un elemento no se enlaza consigo mismo; el contrato y el CHECK de la tabla
  // lo rechazan, y encolarlo seria una operacion que falla en cada sincronizacion.
  if (from.id.toLowerCase() === to.id.toLowerCase()) return null;

  const claim: LinkClaim = {
    fromType: from.type as LinkType,
    fromId: from.id,
    toType: to.type as LinkType,
    toId: to.id,
    origin: 'manual',
  };

  const parsed = linkClaimSchema.safeParse(claim);
  if (!parsed.success) return null;

  const id = derivedId(parsed.data);
  const store = await getLocalStoreReady();

  // La pareja y no solo el id: una fila escrita antes de que el id derivara del
  // par sigue siendo el mismo vinculo, y crear el derivado dejaria dos filas
  // para el mismo par hasta que el pull trajera la vieja.
  const filas = await store.listCached('link', { includeDeleted: true });
  const existente = filas
    .map((row) => ({ row, link: linkFromRow(row) }))
    .find(({ link }) => link !== null && samePair(link, parsed.data));

  if (existente?.link && existente.row.deletedAt === null) return null;

  /*
    Un create y no `localUpdate`: ese encola un `update` antes del `create`, y el
    servidor rechaza la escritura de una fila que todavia no tiene. Es la misma
    razon que `createCollectionAction` deja escrita.
  */
  const version = existente?.row.version ?? 0;
  const now = new Date().toISOString();

  await store.upsertCached([
    {
      entity: 'link',
      entityId: id,
      version,
      updatedAt: now,
      deletedAt: null,
      payload: JSON.stringify({ fromType: claim.fromType, fromId: claim.fromId, toType: claim.toType, toId: claim.toId, origin: claim.origin }),
      pending: JSON.stringify({ fromType: claim.fromType, fromId: claim.fromId, toType: claim.toType, toId: claim.toId, origin: claim.origin }),
    },
  ]);

  await enqueueOperation({
    kind: 'create',
    entity: 'link',
    entityId: id,
    baseVersion: version,
    payload: { ...claim },
  });

  return id;
}

/**
 * Desenlaza, si el vinculo lo permite.
 *
 * Escribe la lapida del vinculo y **nada mas**. Las dos entidades siguen donde
 * estaban: desenlazar es dejar de afirmar una relacion, no borrar sus extremos.
 *
 * Y no desenlaza lo que el texto reclama. Un vinculo de mencion lo produce el
 * documento, y el proximo guardado lo vuelve a derivar: borrarlo aqui seria una
 * fila que reaparece con el siguiente autoguardado, que es peor que no ofrecer
 * el boton. Lo mismo vale para un enlace **manual** cuyo par esta escrito en el
 * documento de alguna de las dos notas: es el mismo par, y mientras el `@` siga
 * ahi, quitarlo desde el panel deja la nota citando algo que el panel dice que no
 * existe. La seccion no ofrece ninguna de las dos cosas, y esta funcion lo vuelve
 * a comprobar porque un control que no se pinta no es una garantia.
 */
export async function unlinkLink(linkId: string): Promise<boolean> {
  const store = await getLocalStoreReady();
  const cached = await store.getCached('link', linkId);
  if (!cached || cached.deletedAt !== null) return false;

  const link = linkFromRow(cached);
  if (link === null) return false;

  /*
    El documento se lee antes de escribir y por la misma puerta que el panel
    (`readLinkRecordsFor`), no con una lectura nueva: lo que el panel acaba de
    mostrar y lo que esta funcion acepta tienen que salir del mismo sitio, o la
    regla se puede contradecir entre dos lectores.
  */
  const desde: LinkEnd = { type: link.fromType, id: link.fromId };
  const hasta: LinkEnd = { type: link.toType, id: link.toId };
  const { documents } = await readLinkRecordsFor([desde, hasta]);

  const mencionado = mentionedInNoteDocuments(desde, hasta, documents);
  if (!canUnlink({ origin: link.origin, mentioned: mencionado })) return false;

  const now = new Date().toISOString();

  /*
    Si el alta todavia esta en el outbox, se **retira** primero.

    Un `delete` sobre una fila cuyo `create` sigue en la cola se pliega en ese
    `create` (`foldIntoCreate`), y el servidor recibiria la lapida de algo que
    nunca tuvo. La reconciliacion de menciones ya resolvio su mitad de esto
    retirando por id (`reconcileLinks` devuelve `cancel`); esta es la misma
    decision. Sin retirarla, ademas, la baja pisada perderia el intento del alta.

    Pero retirar no alcanza, y **la baja se encola siempre**. El `create` pudo
    estar ya **en vuelo** --salio de la cola y todavia no volvio-- y entonces el
    servidor la aplica y la fila existe viva. Una baja que no se mandara dejaria
    esa fila en el servidor, y el pull siguiente traeria el vinculo vivo encima
    de la lapida local: lo que la persona quito volveria solo. Con el delete
    idempotente del otro lado, mandarlo es seguro en los dos casos: no-op si el
    alta nunca llego, lapida si llego.
  */
  const pendiente = (await store.listPendingFor('link', 'create')).find(
    (operation) => operation.entityId === linkId,
  );

  await store.upsertCached([
    {
      entity: 'link',
      entityId: linkId,
      version: cached.version,
      updatedAt: now,
      deletedAt: now,
      payload: cached.payload,
      pending: null,
    },
  ]);

  if (pendiente) await store.remove(pendiente.operationId);

  await enqueueOperation({
    kind: 'delete',
    entity: 'link',
    entityId: linkId,
    baseVersion: cached.version,
  });

  return true;
}
