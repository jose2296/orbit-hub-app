import type { Link, LinkClaim, LinkType } from '@orbit-hub/contracts';
import { linkClaimSchema, linkIdFor, mentionsOf, pairKeyOf } from '@orbit-hub/contracts';

/**
 * La reconciliacion de menciones de una nota.
 *
 * El documento es la verdad de las menciones: lo que tiene un chip tiene que ser
 * un vinculo, y lo que ya no lo tiene deja de serlo. Pero hay dos lugares donde
 * puede estar un vinculo, y mirar uno solo deja afuera el caso mas comun: la
 * cache tiene lo que el servidor ya contesto, y el outbox tiene lo que todavia
 * no salio. Un alta que solo esta en el outbox no se puede volver a encolar ni
 * se puede perder cuando la mencion desaparece antes de sincronizar.
 *
 * Solo lo derivable, eso si: un vinculo con `origin = 'manual'` no se puede
 * reconstruir de nada, y no sale ni en `remove` ni en `cancel`.
 *
 * Las funciones son puras y no leen ni escriben nada. La lectura de la cache y
 * del outbox, y el encolado, viven en `saveNoteAction`, que es quien conoce la
 * nota; asi una nota se puede guardar sin conectividad y la decision se puede
 * probar sin un store.
 */

/** El vinculo que un chip del documento pide. El id sale de la pareja, no del azar. */
export type WantedLink = {
  id: string;
  fromType: 'note';
  fromId: string;
  toType: LinkType;
  toId: string;
  origin: 'mention';
};

/** Lo que la reconciliacion necesita de una operacion del outbox. */
export type PendingLinkOperation = {
  operationId: string;
  entity: string;
  kind: string;
  entityId: string;
  payload: string | null;
};

/** Un create de vinculo encolado y todavia sin salir, con la operacion que lo lleva. */
export type QueuedLinkCreate = {
  operationId: string;
  link: { id: string } & LinkClaim;
};

/** Una baja de vinculo encolada y todavia sin salir. */
export type QueuedLinkDelete = {
  operationId: string;
  entityId: string;
};

/**
 * La baja que una operacion del outbox lleva, o `null`.
 *
 * Solo hacen falta la operacion y el id: una baja no lleva payload, y retirarla
 * es la unica forma de deshacerla sin mandarle al servidor la lapida de una fila
 * que tiene que seguir viva.
 */
export function queuedLinkDelete(record: PendingLinkOperation): QueuedLinkDelete | null {
  if (record.entity !== 'link' || record.kind !== 'delete') return null;
  return { operationId: record.operationId, entityId: record.entityId };
}

/** La clave canonica de las puntas, que es la identidad del vinculo en el servidor. */
function keyOf(ends: {
  fromType: LinkType;
  fromId: string;
  toType: LinkType;
  toId: string;
}): string {
  return pairKeyOf(ends.fromType, ends.fromId, ends.toType, ends.toId);
}

/** Un elemento es el mismo escrito en mayusculas que en minusculas. */
function sameId(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/**
 * Los vinculos que el documento de `noteId` pide, con el id ya derivado.
 *
 * Un chip a la propia nota se descarta: el contrato y el CHECK de la tabla no
 * aceptan un vinculo que apunta a su origen, y encolarlo seria una operacion que
 * el servidor rechaza en cada guardado. El resto ya viene sin repetir del
 * extractor.
 */
export function linksForMentions(noteId: string, document: string): WantedLink[] {
  const wanted: WantedLink[] = [];

  for (const mention of mentionsOf(document)) {
    if (sameId(mention.id, noteId)) continue;

    wanted.push({
      id: linkIdFor(pairKeyOf('note', noteId, mention.type, mention.id)),
      fromType: 'note',
      fromId: noteId,
      toType: mention.type,
      toId: mention.id,
      origin: 'mention',
    });
  }

  return wanted;
}

/**
 * El create de vinculo que una operacion del outbox lleva, o `null`.
 *
 * El payload se valida con el contrato y no se castea: una operacion que no dice
 * las cuatro puntas --o que las dice mal-- no puede contar como un vinculo
 * existente, o la reconciliacion creeria que el alta ya esta cuando el servidor
 * la va a rechazar. Un payload corrupto devuelve `null` en vez de lanzar: es una
 * fila del outbox, no el guardado que la persona pidio.
 */
export function queuedLinkCreate(record: PendingLinkOperation): QueuedLinkCreate | null {
  if (record.entity !== 'link' || record.kind !== 'create') return null;
  if (record.payload === null) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(record.payload);
  } catch {
    return null;
  }

  const parsed = linkClaimSchema.safeParse(payload);
  if (!parsed.success) return null;

  return { operationId: record.operationId, link: { id: record.entityId, ...parsed.data } };
}

/**
 * Que hay que crear, que hay que borrar y que hay que retirar del outbox.
 *
 * Recibe **todo** lo que haya --la cache entera y el outbox entero-- porque el
 * alcance es parte de la firma: solo cuenta lo que tiene a `noteId` como extremo
 * de origen, y lo demas se ignora. Un vinculo `origin = 'mention'` lo produjo el
 * documento de su nota; el que apunta a esta nota desde otra lo creo aquella, y
 * borrarlo desde aca borraria un chip que sigue escrito en otro lado.
 *
 * Se compara por la pareja y no por el id: la identidad de un vinculo es el par,
 * y una fila que entro por otro camino --un vinculo manual del mismo par, o una
 * fila de antes de que el id se derivara-- sigue siendo el mismo vinculo. Por eso
 * un par que ya existe no se vuelve a crear aunque su id no sea el derivado.
 *
 * Los tres resultados tienen destinos distintos:
 *
 * - `create`: un `create` nuevo por cada mencion que no existe ni en la cache ni
 *   en el outbox.
 * - `remove`: filas de la cache que hay que tombstonear con un `delete`.
 * - `cancel`: ids de operaciones del outbox que hay que **retirar**. Un alta que
 *   todavia no salio no se borra con un `delete`: se retira la operacion, porque
 *   el `delete` se plegaria sobre ella y el servidor recibiria la baja de una
 *   fila que nunca tuvo. Una **baja** que dejo de quererse se retira igual, y esa
 *   es la mitad que perdia el vinculo: quitar la mencion encola la baja y volver
 *   a ponerla antes de sincronizar deja la fila de la cache **viva**, asi que
 *   mirar solo la cache contestaba "ya existe" mientras la baja seguia en camino.
 *
 * Las bajas se emparejan por id y no por pareja, porque una operacion de baja no
 * lleva payload: el id es el de la fila que la baja iba a tombstonear. Se mira
 * contra el id derivado del vinculo que se pide y contra el de las filas vivas
 * de esa pareja —una fila anterior a la derivacion del id sigue siendo el mismo
 * vinculo—. La baja de otro documento no se toca: su id no esta en ninguna de las
 * dos listas.
 *
 * **El origen manda sobre el id.** Un chip a mano y una mencion del mismo par
 * comparten el id derivado, asi que emparejar por id solo deshacia un desenlazar
 * explicito: la persona quita el chip manual —`unlinkLink` deja la lapida local y
 * encola la baja— y el guardado siguiente de la nota, que sigue mencionando el
 * destino, cancelaba esa baja y ademas pedia un alta que resucitaba la fila. Por
 * eso `existing` tiene que incluir las lapidas: con la fila delante se ve el
 * origen. Una lapida **manual** es una decision de la persona y gana —no se
 * cancela la baja y no se crea nada, porque el alta con el id derivado traeria de
 * vuelta justo esa fila—. Una lapida de mencion, o la ausencia de fila, es una
 * baja que dejo la reconciliacion anterior y se puede retirar.
 *
 * Y una fila que ya tiene su baja en la cola no recibe otra: dos bajas del mismo
 * vinculo son dos operaciones para una fila que ya se va.
 */
export function reconcileLinks(
  noteId: string,
  existing: Link[],
  queued: QueuedLinkCreate[],
  wanted: WantedLink[],
  queuedDeletes: QueuedLinkDelete[] = [],
): { create: WantedLink[]; remove: Link[]; cancel: string[] } {
  const belongsToNote = (ends: { fromType: LinkType; fromId: string }) =>
    ends.fromType === 'note' && sameId(ends.fromId, noteId);

  const mine = existing.filter(belongsToNote);
  // Las vivas son lo que hay; las lapidas manuales son lo que la persona decidio
  // que no haya, y esa decision no la revierte un chip escrito en el texto.
  const rows = mine.filter((link) => link.deletedAt === null);
  const manualTombstones = mine.filter(
    (link) => link.deletedAt !== null && link.origin === 'manual',
  );
  const byId = new Map(mine.map((link) => [link.id.toLowerCase(), link]));

  const pending = queued.filter((record) => belongsToNote(record.link));

  const wantedKeys = new Set(wanted.map(keyOf));
  const knownKeys = new Set(
    [...rows, ...manualTombstones, ...pending.map((record) => record.link)].map(keyOf),
  );

  // Los ids que una baja puede nombrar como "este vinculo se vuelve a pedir".
  const wantedIds = new Set(wanted.map((link) => link.id.toLowerCase()));
  for (const link of rows) {
    if (wantedKeys.has(keyOf(link))) wantedIds.add(link.id.toLowerCase());
  }

  const bajasPendientes = new Set(queuedDeletes.map((record) => record.entityId.toLowerCase()));

  return {
    create: wanted.filter((link) => !knownKeys.has(keyOf(link))),
    remove: rows.filter(
      (link) =>
        link.origin === 'mention' &&
        !wantedKeys.has(keyOf(link)) &&
        !bajasPendientes.has(link.id.toLowerCase()),
    ),
    cancel: [
      ...pending
        .filter(
          (record) => record.link.origin === 'mention' && !wantedKeys.has(keyOf(record.link)),
        )
        .map((record) => record.operationId),
      ...queuedDeletes
        .filter((record) => {
          const id = record.entityId.toLowerCase();
          if (!wantedIds.has(id)) return false;
          // Sin fila delante, la baja la dejo una reconciliacion anterior. Con
          // una fila manual, la dejo una persona.
          return byId.get(id)?.origin !== 'manual';
        })
        .map((record) => record.operationId),
    ],
  };
}
