import * as Crypto from "expo-crypto";

import type { IconRef, Link } from "@orbit-hub/contracts";
import { noteDocumentToPlainText } from "@orbit-hub/contracts";

import { linksForMentions, reconcileLinks } from "@/lib/links/reconcile";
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
 * Lee la cache y no la API: esto corre en cada guardado y tiene que funcionar sin
 * conectividad. Solo mira las filas cuyo extremo de origen es esta nota, porque
 * un vinculo `origin = 'mention'` lo produjo el documento de **su** nota: el que
 * apunta a esta nota desde otra lo creo aquella, y borrarlo aca seria borrar un
 * chip que sigue escrito en otro sitio.
 *
 * Las altas se encolan como create y las bajas como delete, en el mismo outbox
 * que la nota. El servidor unifica el origen, asi que un vinculo manual sobre el
 * que ya existe no se vuelve a crear ni se pierde.
 */
async function reconcileNoteLinks(noteId: string, document: string): Promise<void> {
  const store = await getLocalStoreReady();
  const rows = await store.listCached("link");

  const existing = rows
    .map((row) => readRecord<Link>(row))
    .filter(
      (link) =>
        link.fromType === "note" &&
        link.fromId.toLowerCase() === noteId.toLowerCase(),
    );

  const { create, remove } = reconcileLinks(existing, linksForMentions(noteId, document));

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
