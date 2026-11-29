import * as Crypto from "expo-crypto";

import type { IconRef, Link } from "@orbit-hub/contracts";
import { noteDocumentToPlainText } from "@orbit-hub/contracts";

import {
  linksForMentions,
  queuedLinkCreate,
  queuedLinkDelete,
  reconcileLinks,
  type QueuedLinkCreate,
  type QueuedLinkDelete,
} from "@/lib/links/reconcile";
import {
  enqueueOperation,
  getLocalStoreReady,
  localUpdate,
  readRecord,
} from "@/lib/offline";

import { newNote } from "./note-record";

/**
 * Writing a note.
 *
 * Plain functions and not hook actions, because two different places need them
 * and one of them is a screen that has a single note: making it call `useNotes`
 * just to reach `saveNote` would subscribe the editor to every note in the app
 * and re-read the cache on every keystroke it flushes.
 *
 * Every one of these writes locally first and enqueues second. None of them
 * waits for the network, and none of them can fail because of it.
 */

export interface NewNoteInput {
  workspaceId: string;
  folderId?: string | null;
  title: string;
  document?: string;
  tags?: string[];
}

/** Creates a note locally and queues it. Returns the id it will have. */
export async function createNoteAction(input: NewNoteInput): Promise<string> {
  const id = Crypto.randomUUID();
  const note = newNote({ id, ...input });

  await localUpdate("note", id, { ...note });
  await enqueueOperation({
    kind: "create",
    entity: "note",
    entityId: id,
    baseVersion: 0,
    // The space travels in the payload because a note cannot be placed without
    // one. It is not in `base`: the server owns that field, and a client that
    // could move a note between spaces through a sync payload could file it
    // where the owner never put it.
    payload: {
      workspaceId: note.workspaceId,
      title: note.title,
      document: note.document,
      folderId: note.folderId,
      tags: note.tags,
    },
  });
  return id;
}

export interface NoteChanges {
  title?: string;
  document?: string;
  folderId?: string | null;
  tags?: string[];
  icon?: IconRef | null;
}

/**
 * Saves a note.
 *
 * `base` carries what the note looked like before this edit, which is what lets
 * the server merge two devices that changed different fields instead of asking
 * somebody to choose between two whole documents. Without it a stale save is a
 * conflict, which is safe but annoying, and this is the case the merge is for.
 */
export async function saveNoteAction(noteId: string, changes: NoteChanges): Promise<void> {
  const store = await getLocalStoreReady();
  const cached = await store.getCached("note", noteId);
  const base = cached ? (JSON.parse(cached.payload) as Record<string, unknown>) : null;

  const values: Record<string, unknown> = { ...changes };
  if (changes.document !== undefined) {
    // Derived on the way in for the same reason the server derives it: the note
    // and the string that search matches on are not allowed to disagree, and this
    // local copy is what offline search reads.
    values["plainText"] = noteDocumentToPlainText(changes.document);
  }

  await localUpdate("note", noteId, values);
  await enqueueOperation({
    kind: "update",
    entity: "note",
    entityId: noteId,
    baseVersion: cached?.version ?? 0,
    payload: values,
    base,
  });

  // Los vinculos que salen de los chips del documento se reconcilian aca y solo
  // aca: el documento es la unica fuente de una mencion, y cualquier otro
  // guardado (el titulo, la carpeta) no puede cambiar lo que el texto dice.
  if (changes.document !== undefined) {
    await reconcileNoteLinks(noteId, changes.document);
  }
}

/**
 * Ajusta los vinculos derivados de una nota a lo que su documento pide.
 *
 * Lee la cache **y el outbox**, y no la API: esto corre en cada guardado y tiene
 * que funcionar sin conectividad. Las dos fuentes hacen falta porque un alta
 * recien encolada no esta en `cached_entities`: sin mirar el outbox, cada
 * autosave volveria a encolar el mismo create, y una mencion que desaparece antes
 * de sincronizar no tendria fila que borrar y reapareceria en el pull.
 *
 * Un alta que todavia no salio se retira por su operacion y no se borra con un
 * `delete`: el delete se plegaria sobre el create y el servidor recibiria la baja
 * de una fila que nunca tuvo, con los intentos que eso quema.
 *
 * El alcance lo pone `reconcileLinks` con el id de la nota. El que apunta a esta
 * nota desde otra lo creo el documento de aquella, y borrarlo aca seria borrar un
 * chip que sigue escrito en otro sitio.
 */
async function reconcileNoteLinks(noteId: string, document: string): Promise<void> {
  const store = await getLocalStoreReady();

  const links: Link[] = [];
  /*
    Con las lapidas, y no solo las vivas.

    Una fila con lapida dice **quien la borro**: si es `origin = 'manual'`, la
    desenlazo una persona desde el panel, y esa decision gana sobre el chip que
    sigue escrito en el texto —las dos comparten el id derivado de la pareja, asi
    que sin el origen delante una mencion cancelaba un desenlazar explicito—. Sin
    las lapidas, `reconcileLinks` no puede distinguir las dos bajas.
  */
  for (const row of await store.listCached("link", { includeDeleted: true })) {
    try {
      links.push(readRecord<Link>(row));
    } catch {
      // Una fila ilegible de la cache no puede tumbar un guardado que ya se hizo:
      // se ignora, que es lo mismo que hacer con una que no esta.
    }
  }

  const queued = (await store.listPendingFor("link", "create"))
    .map(queuedLinkCreate)
    .filter((record): record is QueuedLinkCreate => record !== null);

  /*
    Las bajas encoladas tambien son parte del estado del vinculo.

    La fila de la cache sigue viva hasta que la baja sale —nada la tombstonea en
    este camino—, asi que una mencion que se quita y se vuelve a poner antes de
    sincronizar parece "ya enlazada" mientras la baja sigue en la cola. Sin esta
    lectura, el vinculo se pierde en el servidor sin que nadie lo haya pedido.
  */
  const queuedDeletes = (await store.listPendingFor("link", "delete"))
    .map(queuedLinkDelete)
    .filter((record): record is QueuedLinkDelete => record !== null);

  const { create, remove, cancel } = reconcileLinks(
    noteId,
    links,
    queued,
    linksForMentions(noteId, document),
    queuedDeletes,
  );

  // Primero se retira lo que ya no se pide: si quedara, saldria en el mismo lote
  // que la baja que la reemplaza.
  for (const operationId of cancel) {
    await store.remove(operationId);
  }

  for (const link of create) {
    await enqueueOperation({
      kind: "create",
      entity: "link",
      entityId: link.id,
      baseVersion: 0,
      payload: {
        fromType: link.fromType,
        fromId: link.fromId,
        toType: link.toType,
        toId: link.toId,
        origin: link.origin,
      },
    });
  }

  for (const link of remove) {
    await enqueueOperation({
      kind: "delete",
      entity: "link",
      entityId: link.id,
      baseVersion: link.version,
    });
  }
}

/**
 * A tombstone, locally too.
 *
 * The cache row is marked rather than removed, so the note leaves the list and a
 * device that had it can still be told it is gone when it comes back. Removing
 * the row would make an unsynced delete indistinguishable from a note that never
 * existed.
 */
export async function deleteNoteAction(noteId: string): Promise<void> {
  const store = await getLocalStoreReady();
  const cached = await store.getCached("note", noteId);
  const baseVersion = cached?.version ?? 0;
  const now = new Date().toISOString();

  await store.upsertCached([
    {
      entity: "note",
      entityId: noteId,
      version: baseVersion,
      updatedAt: now,
      deletedAt: now,
      payload: cached?.payload ?? JSON.stringify({ id: noteId }),
      pending: null,
    },
  ]);
  await enqueueOperation({
    kind: "delete",
    entity: "note",
    entityId: noteId,
    baseVersion,
  });
}
