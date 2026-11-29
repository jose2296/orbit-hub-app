import type { SyncChange } from '@orbit-hub/contracts';
import { and, asc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import { getDatabase } from '../../db/client.js';
import type { Database } from '../../db/client.js';
import type { MembershipRoleName, SyncEntityName } from '../../db/constants.js';
import {
  bookmarks,
  collections,
  dashboardLayouts,
  folders,
  journalEntries,
  links,
  listItems,
  lists,
  memberships,
  notes,
  shareMounts,
  shares,
  syncCursors,
  syncOperations,
  workspaces,
} from '../../db/schema.js';
import { accessOf } from '../shares/access.js';
import { descendientesDeCarpetas } from '../shares/folder-subtree.js';
import { montajesDe } from './mounts.js';
import type { MontajesPorNodo, MontajeProyectado } from './mounts.js';

/** One live grant, resolved into the chain that holds the node it points at. */
interface CadenaCompartida {
  nodeType: string;
  workspaceId: string;
  folderId: string | null;
  listId: string | null;
  /** Set when the grant is a note. A note is not in a list, so it has no `listId`. */
  noteId: string | null;
  role: 'editor' | 'viewer';
}

/**
 * A share's node type as a sync entity name, or `null` for one that is not a
 * node the sync stream carries. Written out rather than cast, because the
 * alternative is a `as` that is a promise: adding a shareable type to
 * `shareNodeType` without teaching this function about it would silently stop
 * the tombstones for it, and nothing would say so.
 */
function toEntityName(nodeType: string): SyncEntityName | null {
  if (nodeType === 'workspace') return 'workspace';
  if (nodeType === 'folder') return 'folder';
  if (nodeType === 'list') return 'list';
  if (nodeType === 'list_item') return 'list_item';
  if (nodeType === 'note') return 'note';
  if (nodeType === 'collection') return 'collection';
  if (nodeType === 'bookmark') return 'bookmark';
  return null;
}

/**
 * A node whose grant was taken back, as a change the app can act on.
 *
 * A device that received a list and cached it keeps showing it after the grant
 * is revoked, because that row in the cache is *yours* and nothing in the
 * cursor's stream says otherwise. The chain filter stops bringing new rows; it
 * does not take back the ones already on the phone. So a revocation that only
 * stops the pull leaves a list in somebody's menu that they can open, read and
 * even edit offline, and whose only sign that it is not really theirs is that
 * the next pull says nothing.
 *
 * It is a tombstone — the same shape a delete produces, `deletedAt` set — and
 * not a new entity kind. The app already filters `deletedAt` for its own
 * deletes, and a second way of saying "go away" would be one more thing every
 * reader has to learn.
 *
 * `revokedAt` is the cursor field and not `updatedAt`, so a share that is granted,
 * revoked, granted again and revoked again reports the second revocation.
 */
export function changeDeRevocada(
  nodeType: string,
  nodeId: string,
  revokedAt: Date,
  previo: Record<string, unknown> | null,
): SyncChange | null {
  const entity = toEntityName(nodeType);
  if (!entity) return null;

  return {
    entity,
    record: {
      ...(previo ?? {}),
      id: nodeId,
      // `updatedAt` moves to the revocation and not to the row's own date, and
      // that is not a detail. The pull sorts by `updatedAt` and hands out a
      // cursor built from the largest one it saw, so a tombstone carrying the
      // old date would sort to the front of the page while the cursor jumped
      // past it — the change would be delivered after the cursor had already
      // moved beyond it, and on a device that pulled twice in that window it
      // would arrive out of order or not at all.
      updatedAt: revokedAt.toISOString(),
      deletedAt: revokedAt.toISOString(),
      // Why it went, in the one place the app can read it without asking again.
      // Without it the app can only say "this disappeared", and the person is
      // left wondering whether they did something.
      withdrawn: true,
    },
  };
}

/** The ids of one kind out of the shared chains, for an `in` that has to be non-empty. */
function cadenaDe(
  cadenas: readonly { folderId: string | null; listId: string | null; noteId: string | null }[],
  campo: 'folderId' | 'listId' | 'noteId',
): string[] {
  return cadenas.map((c) => c[campo]).filter((v): v is string => Boolean(v));
}

export type SyncEntityTable =
  | typeof workspaces
  | typeof folders
  | typeof lists
  | typeof listItems
  | typeof notes
  | typeof dashboardLayouts
  | typeof journalEntries
  | typeof collections
  | typeof bookmarks
  | typeof links;

export interface StoredEntity {
  id: string;
  version: number;
  updatedAt: Date;
  deletedAt: Date | null;
  [key: string]: unknown;
}

export class SyncRepository {
  private async db(): Promise<Database> {
    return (await getDatabase()).db;
  }

  table(entity: SyncEntityName): SyncEntityTable {
    switch (entity) {
      case 'workspace':
        return workspaces;
      case 'folder':
        return folders;
      case 'list':
        return lists;
      case 'list_item':
        return listItems;
      case 'note':
        return notes;
      case 'dashboard':
        return dashboardLayouts;
      case 'journal_entry':
        return journalEntries;
      case 'collection':
        return collections;
      case 'bookmark':
        return bookmarks;
      case 'link':
        return links;
      default:
        throw new Error(`Unsupported sync entity: ${entity}`);
    }
  }

  /** Idempotency: has this operation already been applied? */
  async findOperation(operationId: string): Promise<{ status: string; resultVersion: number | null } | null> {
    const db = await this.db();
    const [row] = await db
      .select({
        status: syncOperations.status,
        resultVersion: syncOperations.resultVersion,
      })
      .from(syncOperations)
      .where(eq(syncOperations.operationId, operationId))
      .limit(1);

    return row ?? null;
  }

  async recordOperation(input: {
    operationId: string;
    userId: string;
    entity: SyncEntityName;
    entityId: string;
    status: string;
    resultVersion: number | null;
  }): Promise<void> {
    const db = await this.db();
    await db.insert(syncOperations).values(input);
  }

  async findEntity(entity: SyncEntityName, entityId: string): Promise<StoredEntity | null> {
    const db = await this.db();
    const table = this.table(entity);
    const [row] = await db.select().from(table).where(eq(table.id, entityId)).limit(1);
    return (row as StoredEntity | undefined) ?? null;
  }

  /**
   * La fila de una pareja, **viva o con lapida**.
   *
   * La busqueda va por la clave y no por id: la identidad de un vinculo es la
   * pareja, que es la columna unica, y una fila escrita antes de que el id se
   * derivara de ella conserva el id que le toco. El id nuevo es el mismo en todos
   * los dispositivos (`linkIdFor`), pero encontrar la fila sigue siendo trabajo
   * de la clave.
   *
   * Las lapidas se devuelven tambien, y por eso esto no filtra por `deleted_at`:
   * `links_pair_key_idx` es unico sobre ellas, asi que volver a enlazar un par
   * borrado no puede insertar, y la unica forma de revivirlo es encontrarlo
   * primero.
   */
  async findLinkByPairKey(pairKey: string): Promise<StoredEntity | null> {
    const db = await this.db();
    const [row] = await db.select().from(links).where(eq(links.pairKey, pairKey)).limit(1);
    return (row as StoredEntity | undefined) ?? null;
  }

  async insertEntity(
    entity: SyncEntityName,
    values: Record<string, unknown>,
  ): Promise<StoredEntity> {
    const db = await this.db();
    const table = this.table(entity);
    const [row] = await db.insert(table).values(values).returning();
    if (!row) {
      throw new Error('The insert returned no row');
    }
    return row as StoredEntity;
  }

  async updateEntity(
    entity: SyncEntityName,
    entityId: string,
    values: Record<string, unknown>,
    options: { tombstone?: boolean } = {},
  ): Promise<StoredEntity> {
    const db = await this.db();
    const table = this.table(entity);

    const [row] = await db
      .update(table)
      .set({
        ...values,
        version: sql`${table.version} + 1`,
        updatedAt: new Date(),
        ...(options.tombstone ? { deletedAt: new Date() } : {}),
      })
      .where(eq(table.id, entityId))
      .returning();

    if (!row) {
      throw new Error('The update returned no row');
    }
    return row as StoredEntity;
  }

  /**
   * Los bookmarks de una coleccion siguen a su carpeta nueva.
   *
   * La carpeta de un bookmark clasificado es la de su coleccion, y esa
   * invariante la rompe mover la coleccion sin tocar a sus miembros: A pasa de
   * F1 a F2 y sus bookmarks quedarian clasificados en A y archivados en F1. La
   * cascada es lo unico que la mantiene sin intervencion, por el camino normal
   * de `updateEntity`: cada fila movida suma version y `updatedAt`, asi que el
   * proximo pull la trae, que es lo correcto y no un efecto colateral.
   */
  async moveBookmarksToFolder(collectionId: string, folderId: string | null): Promise<void> {
    const db = await this.db();
    await db
      .update(bookmarks)
      .set({
        folderId,
        version: sql`${bookmarks.version} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(bookmarks.collectionId, collectionId), isNull(bookmarks.deletedAt)));
  }

  /** La carpeta y todas las que cuelgan de ella, a cualquier profundidad. */
  async carpetaYDescendientes(folderId: string): Promise<string[]> {
    return descendientesDeCarpetas(await this.db(), [folderId]);
  }

  /**
   * Una coleccion que cambia de espacio se lleva a sus bookmarks.
   *
   * Un bookmark clasificado en una coleccion vive en el espacio de esa coleccion; si la
   * coleccion se mudara sola, quedaria clasificado en una de otro espacio, que es la
   * fila que despues no se puede ni abrir. Cada fila suma version y `updatedAt`, asi
   * que el siguiente pull la trae.
   */
  async moveCollectionContentsToWorkspace(
    collectionId: string,
    workspaceId: string,
  ): Promise<void> {
    const db = await this.db();
    await db
      .update(bookmarks)
      .set({
        workspaceId,
        version: sql`${bookmarks.version} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(bookmarks.collectionId, collectionId), isNull(bookmarks.deletedAt)));
  }

  /**
   * Todo lo que cuelga de un conjunto de carpetas pasa a otro espacio.
   *
   * La carpeta que el usuario movio ya la escribio `updateEntity`; aqui van sus
   * descendientes y lo que hay dentro de cualquiera de ellas. **Solo se reescribe el
   * `workspaceId`**: `parentId` y `folderId` se quedan como estan, porque la jerarquia
   * interna no cambia al mudarse, y aplanarla seria perder el orden que la persona hizo.
   *
   * Las filas de una lista no tienen columna de espacio (cuelgan de su lista) y los
   * adjuntos cuelgan de su nota, asi que no hay nada que tocar ahi.
   */
  async moveFolderContentsToWorkspace(
    rootFolderId: string,
    folderIds: readonly string[],
    workspaceId: string,
  ): Promise<void> {
    if (folderIds.length === 0) return;
    const db = await this.db();
    const now = new Date();

    const descendientes = folderIds.filter((id) => id !== rootFolderId);
    if (descendientes.length > 0) {
      await db
        .update(folders)
        .set({ workspaceId, version: sql`${folders.version} + 1`, updatedAt: now })
        .where(and(inArray(folders.id, descendientes), isNull(folders.deletedAt)));
    }
    await db
      .update(lists)
      .set({ workspaceId, version: sql`${lists.version} + 1`, updatedAt: now })
      .where(and(inArray(lists.folderId, [...folderIds]), isNull(lists.deletedAt)));
    await db
      .update(notes)
      .set({ workspaceId, version: sql`${notes.version} + 1`, updatedAt: now })
      .where(and(inArray(notes.folderId, [...folderIds]), isNull(notes.deletedAt)));
    await db
      .update(collections)
      .set({ workspaceId, version: sql`${collections.version} + 1`, updatedAt: now })
      .where(and(inArray(collections.folderId, [...folderIds]), isNull(collections.deletedAt)));
    await db
      .update(bookmarks)
      .set({ workspaceId, version: sql`${bookmarks.version} + 1`, updatedAt: now })
      .where(and(inArray(bookmarks.folderId, [...folderIds]), isNull(bookmarks.deletedAt)));
  }

  /**
   * Borra con la carpeta todo lo que hay dentro: subcarpetas, listas (con sus
   * elementos), notas, colecciones y enlaces de esas carpetas, y los enlaces de
   * esas colecciones.
   *
   * Un borrado de carpeta es un tombstone, no un DELETE, asi que la cascada de
   * las FK (`onDelete: cascade`) no se dispara: cada tabla se marca a mano. Cada
   * fila suma version y `updatedAt`, para que el siguiente pull la traiga.
   */
  async tombstoneFolderContents(rootFolderId: string, folderIds: readonly string[]): Promise<void> {
    if (folderIds.length === 0) return;
    const db = await this.db();
    const now = new Date();
    const dentro = [...folderIds];

    const descendientes = dentro.filter((id) => id !== rootFolderId);
    if (descendientes.length > 0) {
      await db
        .update(folders)
        .set({ deletedAt: now, version: sql`${folders.version} + 1`, updatedAt: now })
        .where(and(inArray(folders.id, descendientes), isNull(folders.deletedAt)));
    }

    const coleccionesRows = await db
      .select({ id: collections.id })
      .from(collections)
      .where(and(inArray(collections.folderId, dentro), isNull(collections.deletedAt)));
    const coleccionIds = coleccionesRows.map((row) => row.id);

    const listasRows = await db
      .select({ id: lists.id })
      .from(lists)
      .where(and(inArray(lists.folderId, dentro), isNull(lists.deletedAt)));
    const listaIds = listasRows.map((row) => row.id);

    if (listaIds.length > 0) {
      await db
        .update(listItems)
        .set({ deletedAt: now, version: sql`${listItems.version} + 1`, updatedAt: now })
        .where(and(inArray(listItems.listId, listaIds), isNull(listItems.deletedAt)));
    }
    await db
      .update(lists)
      .set({ deletedAt: now, version: sql`${lists.version} + 1`, updatedAt: now })
      .where(and(inArray(lists.folderId, dentro), isNull(lists.deletedAt)));
    await db
      .update(notes)
      .set({ deletedAt: now, version: sql`${notes.version} + 1`, updatedAt: now })
      .where(and(inArray(notes.folderId, dentro), isNull(notes.deletedAt)));
    await db
      .update(collections)
      .set({ deletedAt: now, version: sql`${collections.version} + 1`, updatedAt: now })
      .where(and(inArray(collections.folderId, dentro), isNull(collections.deletedAt)));

    const enlacesDeColeccion =
      coleccionIds.length > 0
        ? or(inArray(bookmarks.folderId, dentro), inArray(bookmarks.collectionId, coleccionIds))
        : inArray(bookmarks.folderId, dentro);
    await db
      .update(bookmarks)
      .set({ deletedAt: now, version: sql`${bookmarks.version} + 1`, updatedAt: now })
      .where(and(enlacesDeColeccion, isNull(bookmarks.deletedAt)));
  }

  /** One row per user, created on first write. */
  async upsertDashboard(
    userId: string,
    layout: unknown,
    pages = 1,
  ): Promise<StoredEntity> {
    const db = await this.db();
    const [row] = await db
      .insert(dashboardLayouts)
      .values({ userId, layout: layout as never, pages })
      .onConflictDoUpdate({
        target: dashboardLayouts.userId,
        set: {
          layout: layout as never,
          pages,
          version: sql`${dashboardLayouts.version} + 1`,
          updatedAt: new Date(),
        },
      })
      .returning();

    if (!row) {
      throw new Error('The dashboard upsert returned no row');
    }
    return row as unknown as StoredEntity;
  }

  async roleInWorkspace(
    workspaceId: string,
    userId: string,
  ): Promise<MembershipRoleName | null> {
    const db = await this.db();
    const [row] = await db
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)))
      .limit(1);

    return row?.role ?? null;
  }

  /**
   * Whether anybody at all is a member of this workspace.
   *
   * Asked only to tell an orphaned row apart from somebody else's: a workspace
   * with no members is a row whose owner membership was lost and is safe to
   * re-give, and a workspace with members belongs to them and must stay closed.
   */
  async hasAnyMember(workspaceId: string): Promise<boolean> {
    const db = await this.db();
    const [row] = await db
      .select({ one: sql<number>`1` })
      .from(memberships)
      .where(eq(memberships.workspaceId, workspaceId))
      .limit(1);

    return row !== undefined;
  }

  async addMembership(
    workspaceId: string,
    userId: string,
    role: MembershipRoleName,
  ): Promise<void> {
    const db = await this.db();
    await db
      .insert(memberships)
      .values({ workspaceId, userId, role })
      .onConflictDoUpdate({
        target: [memberships.workspaceId, memberships.userId],
        set: { role, updatedAt: new Date() },
      });
  }

  async removeMembership(workspaceId: string, userId: string): Promise<void> {
    const db = await this.db();
    await db
      .delete(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)));
  }

  /**
   * Changes after a cursor, across every entity the user can see.
   *
   * The cursor is the `updatedAt` of the last row returned, which is stable
   * because every write bumps it. Tombstones come back too, so a delete on one
   * device reaches the others.
   */
  /**
   * The chains this person reaches without being a member.
   *
   * One row per live grant, resolved into the chain that holds the node: the node
   * itself, and the list, folder and space above it. A device cannot show a list
   * it has no folder for and no space for, so a grant on an item is useless to the
   * other end unless its whole path comes with it.
   *
   * The walk up the folders is bounded and not recursive on purpose: a cycle in
   * the folder tree would spin here forever, and a path of more than 32 folders is
   * not a thing a person built.
   */
  private async cadenasDeCompartido(userId: string): Promise<CadenaCompartida[]> {
    const db = await this.db();
    /*
      **A grant that has not been filed yet sends nothing.**

      Until now every live grant produced a chain, so the space and the node came down
      the moment it was shared. Which means somebody who was given one folder got the
      space in their list of spaces, with that folder in it and nothing else — and read
      it as "me han compartido el espacio entero". It is not that, and the difference
      between the two is the whole thing: a space you are not in is not something you
      can organise.

      So a chain is only built for a grant that is **filed**, and a space is the
      exception because there is nothing to file it in: it arrives whole, in the root,
      and it is not a thing you put somewhere.

      What the recipient has in the meantime is the inbox row, which carries the title and
      the sender without any of this being in their tree. Nothing half-placed anywhere.
    */
    const grants = await db
      .select({
        id: shares.id,
        nodeType: shares.nodeType,
        nodeId: shares.nodeId,
        // The grant's own role, and not the node's: it is what the space has to
        // show when this person is not a member of it, because a role there is
        // the only thing that says whether they can change what they were given.
        role: shares.role,
      })
      .from(shares)
      .where(and(eq(shares.granteeUserId, userId), isNull(shares.revokedAt)));

    /*
      Which of these have been filed, asked once and answered as ids.

      It was a correlated `exists` inside the select, which is one query instead of two and
      a piece of raw SQL that has to be right on two dialects for no gain: the mounts are
      already being read by `montajesDe` further down this same pull, and the ids are all
      that is needed here.
    */
    const colocados = new Set(
      (
        await db
          .select({ shareId: shareMounts.shareId })
          .from(shareMounts)
          .where(eq(shareMounts.userId, userId))
      ).map((row) => row.shareId),
    );

    const cadenas: CadenaCompartida[] = [];

    for (const grant of grants) {
      // Not filed: the inbox has it, the tree does not. See the note above.
      if (grant.nodeType !== 'workspace' && !colocados.has(grant.id)) continue;

      if (grant.nodeType === 'workspace') {
        cadenas.push({
          nodeType: 'workspace',
          workspaceId: grant.nodeId,
          folderId: null,
          listId: null,
          noteId: null,
          role: grant.role,
        });
        continue;
      }

      if (grant.nodeType === 'note') {
        // A note is not inside a list, so it cannot be resolved by walking up to
        // one. It used to fall through to the item branch below, find no item
        // with that id, and be dropped — which meant the grant appeared in the
        // space, said you could edit, and delivered nothing at all.
        const row = await db
          .select({ workspaceId: notes.workspaceId })
          .from(notes)
          .where(eq(notes.id, grant.nodeId))
          .limit(1);
        const found = row[0];
        if (!found) continue;
        cadenas.push({
          nodeType: 'note',
          workspaceId: found.workspaceId,
          folderId: null,
          listId: null,
          noteId: grant.nodeId,
          role: grant.role,
        });
        continue;
      }

      if (grant.nodeType === 'folder') {
        const row = await db
          .select({ workspaceId: folders.workspaceId, parentId: folders.parentId })
          .from(folders)
          .where(eq(folders.id, grant.nodeId))
          .limit(1);
        const found = row[0];
        if (!found) continue;
        /*
          The granted folder **itself**, and the list and the note branches above
          both do the same thing with their own id.

          It used to push `parentId` here, which meant a folder grant pointed at
          whatever held the folder and never at the folder: sharing a top-level
          folder produced a chain with `folderId: null`, so the folder filter
          (`inArray(folders.id, cadenaDe(cadenas, 'folderId'))`) matched nothing and
          the folder nobody was ever shown **did not reach the other phone**. A
          nested one arrived as its parent, which is the wrong folder, and its own
          contents still did not come.

          The parent goes in as well, and as a chain of its own, because a device
          cannot draw a folder it has no parent for — which is the same reason
          `ancestorsOf` walks up in the share service.
        */
        cadenas.push({
          nodeType: 'folder',
          workspaceId: found.workspaceId,
          folderId: grant.nodeId,
          listId: null,
          noteId: null,
          role: grant.role,
        });
        if (found.parentId) {
          cadenas.push({
            nodeType: 'folder',
            workspaceId: found.workspaceId,
            folderId: found.parentId,
            listId: null,
            noteId: null,
            role: grant.role,
          });
        }
        continue;
      }

      const listId = grant.nodeType === 'list' ? grant.nodeId : (
        await db
          .select({ listId: listItems.listId })
          .from(listItems)
          .where(eq(listItems.id, grant.nodeId))
          .limit(1)
      )[0]?.listId;
      if (!listId) continue;

      const row = await db
        .select({ workspaceId: lists.workspaceId, folderId: lists.folderId })
        .from(lists)
        .where(eq(lists.id, listId))
        .limit(1);
      const found = row[0];
      if (!found) continue;
      cadenas.push({
        nodeType: grant.nodeType,
        workspaceId: found.workspaceId,
        folderId: found.folderId,
        listId,
        noteId: null,
        role: grant.role,
      });
    }

    return cadenas;
  }

  /**
   * The grants this person had that were taken back after the cursor.
   *
   * `revokedAt` and not `updatedAt` on purpose. Re-granting a share touches
   * `updatedAt` and clears `revokedAt`, so with `updatedAt` a share that was
   * granted, revoked, granted again and revoked again would report the first
   * revocation forever and never the second: the device would keep re-hiding a
   * list the person is allowed to see, and there is no way for it to tell that
   * apart from a bug.
   */
  private async revocadasDesde(
    userId: string,
    after: Date,
  ): Promise<SyncChange[]> {
    const db = await this.db();

    const rows = await db
      .select({
        nodeType: shares.nodeType,
        nodeId: shares.nodeId,
        revokedAt: shares.revokedAt,
      })
      .from(shares)
      .where(
        and(
          eq(shares.granteeUserId, userId),
          isNotNull(shares.revokedAt),
          gt(shares.revokedAt, after),
        ),
      )
      .orderBy(asc(shares.revokedAt))
      .limit(50);

    const changes: SyncChange[] = [];
    for (const row of rows) {
      if (!row.revokedAt) continue;
      const entity = toEntityName(row.nodeType);
      if (!entity) continue;

      // The row the phone already has, with the deletion stamped on it. Sending
      // only `{ id, deletedAt }` would be enough to hide the list and not enough
      // to say a word about it, and a list that silently vanishes from the menu
      // is the thing that makes people stop trusting a sync.
      const previo = await this.findEntity(entity, row.nodeId);
      const change = changeDeRevocada(
        row.nodeType,
        row.nodeId,
        row.revokedAt,
        previo as Record<string, unknown> | null,
      );
      if (change) changes.push(change);
    }

    return changes;
  }

  /**
   * What this person can do with a node, and whether it is theirs.
   *
   * **It calls `accessOf` and does not decide anything.** The rules — that a grant
   * is a floor and your membership is the floor under that, that a grant can never
   * lift you above a space you are already in, that a grant never lowers you either
   * — live in one pure function in `modules/shares/access.ts`, and this is a second
   * place that needs them. A copy here would be a second answer to the same question
   * that nobody would remember to update, and the symptom would not be a crash: it
   * would be a header that says "puedes editarla" over a list you cannot edit, which
   * is the app lying about permissions in the one place somebody looks to find out
   * what they are allowed to do.
   *
   * `grantRole` is the strongest grant that reaches the node or anything above it,
   * because that is what makes a shared folder carry its lists.
   */
  /**
   * Rewrites a node to hang from where this person filed it.
   *
   * **Not copied and not moved.** Same row, same id, same version; the pull only
   * presents it under the recipient's space, because the tree is keyed by
   * `workspaceId:parentId` and that is what decides where it shows up. That is the whole
   * reason an edit on either side is the same edit — there is only one row.
   *
   * `parentId` and `folderId` are deliberately **not** touched. The recipient's choice
   * sets the parent of the node that was mounted and nothing else, and a child keeps
   * pointing at its own parent — which is why the subtree only needs its `workspaceId`
   * rewritten and the tree does not have to be walked on the client.
   *
   * The `role`/`shared` badge is computed **after** this, from the original space, so a
   * mounted thing is still marked as shared: it still belongs to somebody else.
   */
  private aplicaMontaje(
    registro: Record<string, unknown>,
    entidad: string,
    id: string,
    montajes: MontajesPorNodo,
    /** For a row of a list: where its list was filed decides where the row goes. */
    viaListaId?: string | null,
  ): Record<string, unknown> {
    const montaje =
      montajes.get(`${entidad}:${id}`) ??
      (viaListaId ? montajes.get(`list:${viaListaId}`) : undefined);
    if (!montaje) return registro;

    return { ...registro, ...this.punteroDeContencion(entidad, montaje) };
  }

  /**
   * The two columns that decide where a row is drawn, for a filed node.
   *
   * Rewriting only `workspaceId` was half the fix and looked like the whole of it: the
   * client keys its tree on `workspaceId:parentId` for folders and `workspaceId:folderId`
   * for lists and notes (`useSpacesTree`), so a folder filed in Beto's space but still
   * pointing at Ana's folder is looked up under `betoSpace:anaFolder` — a key nothing
   * asks for. It is filed, it is in the pull, it is in the inbox no more, and it is
   * **nowhere on screen**. Which is the worst of the three states: before it was visible
   * under its owner, and after filing it is invisible.
   *
   * A row of a list has no such column: a row is inside its list, and the list is what
   * was filed, so `viaListaId` has already found the mount and there is nothing to
   * re-point.
   */
  private punteroDeContencion(
    entidad: string,
    montaje: MontajeProyectado,
  ): Record<string, unknown> {
    if (!montaje.esElMontado) {
      return { workspaceId: montaje.workspaceId };
    }
    if (entidad === 'folder') {
      return { workspaceId: montaje.workspaceId, parentId: montaje.folderId };
    }
    if (entidad === 'list' || entidad === 'note') {
      return { workspaceId: montaje.workspaceId, folderId: montaje.folderId };
    }
    return { workspaceId: montaje.workspaceId };
  }

  private accesoDe(args: {
    workspaceId: string;
    folderId?: string | null;
    listId?: string | null;
    noteId?: string | null;
    rolesPorEspacio: Map<string, MembershipRoleName>;
    cadenas: CadenaCompartida[];
    /**
     * Every folder a grant reaches, the granted ones **and everything under them**.
     *
     * The same set the row filters admit (`carpetasConcedidas`), passed in because it has
     * already been walked and this is the same question asked a second time.
     */
    carpetasConcedidas?: Set<string>;
  }): { role: MembershipRoleName; shared: boolean } {
    const membershipRole = args.rolesPorEspacio.get(args.workspaceId) ?? null;

    // The strongest grant that reaches this node or anything above it, because
    // "reaches" is what makes a shared folder carry its lists and a shared list
    // carry its rows.
    //
    // A folder matches the **subtree** and not only the id it was granted on. Without
    // that, a folder one level down from a shared folder arrives with no grant reaching
    // it and is labelled `shared: false, role: viewer` — a badge saying "this is yours"
    // about a folder somebody else wrote and gave you, and "read only" about one you
    // were explicitly given edit rights over. Both are false, and the row filter two
    // hundred lines up had already delivered the folder **because** the same subtree
    // admitted it, so the two halves of one question disagreed.
    //
    // A **space** grant matches by space, and for the same reason. It brings the whole
    // room, and the room is nothing but its contents; a grant that named the space and
    // reached nothing inside it was a label saying "read only" over lists the server was
    // meanwhile accepting edits to — worse than saying nothing, because it is a specific,
    // checkable, wrong number.
    let grantRole: 'editor' | 'viewer' | null = null;
    for (const cadena of args.cadenas) {
      const alcanza =
        (cadena.folderId !== null && cadena.folderId === args.folderId) ||
        (args.folderId != null && args.carpetasConcedidas?.has(args.folderId) === true) ||
        (cadena.listId !== null && cadena.listId === args.listId) ||
        (cadena.noteId !== null && cadena.noteId === args.noteId) ||
        (cadena.nodeType === 'workspace' && cadena.workspaceId === args.workspaceId);
      if (!alcanza) continue;
      if (grantRole === null || cadena.role === 'editor') grantRole = cadena.role;
    }

    const acceso = accessOf({ membershipRole, mountRole: null, grantRole });

    // `owner` is only ever the space's own membership role read straight through: a
    // grant is never an owner, so nobody reaches "owner" here without already being
    // the owner of that space.
    const role: MembershipRoleName =
      membershipRole === 'owner' ? 'owner' : acceso === 'edit' ? 'editor' : 'viewer';

    return {
      role,
      // "Shared" is how you got it, not how many people have it: `true` only when
      // there is a grant reaching it and you are not a member of its space. A list
      // three colleagues also have is in your space and is yours.
      shared: membershipRole === null && grantRole !== null,
    };
  }

  async changesSince(input: {
    userId: string;
    cursor: string | null;
    limit: number;
  }): Promise<{ changes: SyncChange[]; nextCursor: string | null; hasMore: boolean }> {
    const db = await this.db();
    const after = input.cursor ? new Date(input.cursor) : new Date(0);

    const memberWorkspaceIds = (
      await db
        .select({ id: memberships.workspaceId })
        .from(memberships)
        .where(eq(memberships.userId, input.userId))
    ).map((row) => row.id);

    /*
      The membership role per space, for the same query and in the same round trip.

      The workspace projection used to `leftJoin` the membership row and read the
      role off the join, which only works for workspaces. Every other node needs the
      role of the space it lives in, and a node is identified by its own id, so the
      role has to be looked up by that space — which is what this map is. One query
      for the whole page, not one per node: a pull that asked the database about
      every row it is about to return would be a hundred round trips to draw a
      header.
    */
    const rolesPorEspacio = new Map<string, MembershipRoleName>();
    if (memberWorkspaceIds.length > 0) {
      const propias = await db
        .select({ workspaceId: memberships.workspaceId, role: memberships.role })
        .from(memberships)
        .where(eq(memberships.userId, input.userId));
      for (const row of propias) rolesPorEspacio.set(row.workspaceId, row.role);
    }

    // What this person reaches without being a member of the space, and the spaces
    // that has to be read as: a granted node, and the chain that holds it.
    //
    // Chains and not subtrees, and it is worth saying why. This pull walks
    // forward by time and hands out a cursor, so "everything under that folder" is
    // a walk of a tree in the middle of a query that is supposed to be a slice of
    // a timeline. What a shared node needs to arrive is its own chain — itself,
    // its list, its folder, the space — because a device cannot show a list it has
    // no folder for. What lives *under* a shared folder arrives in cursor order
    // like anything else, one row at a time, as it changes, and the app has no idea
    // it is shared and needs none.
    const cadenas = await this.cadenasDeCompartido(input.userId);

    /*
      The folders a grant reaches, used by every filter below.

      A grant on a folder names that folder. Its **children** are in the same space
      and below it, and nothing names them — so a filter that admits only the named
      ones delivers the folder, its parent, the space, and **nothing inside it**. And
      because nothing inside ever arrived, nothing inside ever changed, so nothing
      inside ever arrived later either: a device that was sent a folder kept an empty
      folder forever.

      This is one more `in`, not a walk of the tree. What lives under a shared folder
      still arrives in cursor order like anything else, one row at a time, as it
      changes — which is the contract the comment further up describes, and which the
      filters were not keeping.
    */
    /*
      The folders a grant reaches — **and everything under them**.

      Only the named folder was here, and it is why a shared folder arrived with
      nothing in it: the filters admitted the folder and one level below it, and the
      filter on lists only matched a list whose folder was the granted one, so a list
      inside a *nested* folder was not admitted at all. Same symptom as a share that
      failed, and it is half of one: the folder came down and the contents did not.
    */
    const carpetasConcedidas = await descendientesDeCarpetas(
      db,
      cadenaDe(cadenas, 'folderId'),
    );

    /*
      The same folders, as something you can ask a question of.

      `carpetasConcedidas` is a list because that is what `inArray` wants, and this is a
      list because `accesoDe` is called once per row and a membership test on an array is a
      scan of the whole subtree for every folder on the page. One conversion, here, instead
      of per row.
    */
    const carpetasConcedidasEn = new Set(carpetasConcedidas);

    /*
      Where this person filed what they were given.

      Read here rather than per row because it is one question about the person, not a
      question about each node — and because the answer has to be the same for the
      folder, its lists and their rows, or a mounted folder arrives in the recipient's
      space with its contents still in the owner's and opens empty.

      A member is never in this: see `mounts.ts`.
    */
    const montajes = await montajesDe(db, input.userId, memberWorkspaceIds);

    /*
     * The spaces that were handed over **whole**, and the reason this is a separate
     * list and not `cadenas.map(c => c.workspaceId)`.
     *
     * `cadenas` also carries the containing space of every other grant, so the obvious
     * one-liner hands a person the entire space when they were given a single list in
     * it. That is the mistake this line exists to not make.
     *
     * They are separate because the two grants mean different things and the sync
     * projection has to honour both:
     *
     * - A grant on a **folder** brings the things filed in it, and nothing beside it.
     * - A grant on a **list** brings the list, and not the notes next to it.
     * - A grant on the **space** brings the space: every folder, list, item and note
     *   in it. Otherwise "comparte este espacio" produces a space that arrives
     *   **empty** — the record comes down, the drawer lists it, and there is nothing
     *   in it, which reads as the share having failed rather than as half of it
     *   working. That is what was reported.
     */
    const espaciosConcedidos = cadenas
      .filter((c) => c.nodeType === 'workspace')
      .map((c) => c.workspaceId);

    /*
     * Which spaces get a **row**.
     *
     * The space a folder came from is deliberately not one of them. It used to be, and it
     * was the space *row* that made a shared folder read as a shared space: the row arrives,
     * the drawer lists it, and there is one folder in it that belongs to somebody else. Which
     * is not a folder you were given, it is a room you were given the key to, and the
     * difference is the whole of what the person on the other side asked for.
     *
     * It was needed once. The client keys its tree on `workspaceId:parentId`, and a filed
     * folder that still pointed at its old parent could not be drawn at all. `punteroDeContencion`
     * re-points it, so the whole filed subtree now hangs from the space the recipient chose
     * and needs no row from the other one. See `mount-pointer.test.ts` for the case that
     * would break if this were put back.
     *
     * A space handed over **whole** is the exception and does get its row, because there is
     * nothing to file it in: it arrives in the root, and an empty room there is the failure
     * that was reported.
     */
    const espaciosQueLlegan = [
      ...new Set([...memberWorkspaceIds, ...espaciosConcedidos]),
    ];

    /*
     * Whether there is anything at all to look for, which is not the same question.
     *
     * Somebody with no spaces of their own, given one folder, has nothing in
     * `espaciosQueLlegan` — and still has a folder arriving. Gating the content queries on
     * the row list would drop it, which is the same silent disappearance as before, one
     * layer down.
     */
    const hayAlgoQueTraer = memberWorkspaceIds.length > 0 || cadenas.length > 0;

    const changes: SyncChange[] = [];
    let lastUpdatedAt = null as Date | null;

    const remember = (updatedAt: Date) => {
      lastUpdatedAt = lastUpdatedAt && lastUpdatedAt > updatedAt ? lastUpdatedAt : updatedAt;
    };

    if (espaciosQueLlegan.length > 0) {
      // The grants that put you in each space, and the one with the most reach if
      // there are several: somebody who was given a folder with an editor grant and
      // a list inside it with a viewer grant is, in that space, an editor — the
      // broader one is the one they will meet.
      const porEspacio = new Map<string, 'editor' | 'viewer'>();
      for (const cadena of cadenas) {
        if (cadena.role === 'editor' || !porEspacio.has(cadena.workspaceId)) {
          porEspacio.set(cadena.workspaceId, cadena.role);
        }
      }
      const compartidos = new Set(porEspacio.keys());

      const workspaceChanges = await db
        .select({
          row: workspaces,
          role: memberships.role,
          memberCount: sql<number>`(
            select count(*)::int from ${memberships} as m
            where m.workspace_id = ${workspaces.id}
          )`,
        })
        .from(workspaces)
        .leftJoin(
          memberships,
          and(eq(memberships.workspaceId, workspaces.id), eq(memberships.userId, input.userId)),
        )
        .where(
          and(
            inArray(workspaces.id, espaciosQueLlegan),
            gt(workspaces.updatedAt, after),
          ),
        )
        .orderBy(asc(workspaces.updatedAt))
        .limit(input.limit);

      for (const entry of workspaceChanges) {
        // The cache is the app's read model, including offline, so a workspace
        // has to carry the fields the list screen renders. Without these the
        // client sees a workspace with no role and no member count.
        changes.push({
          entity: 'workspace',
          record: {
            ...(entry.row as Record<string, unknown>),
            wash: entry.row.wash ?? 'diagonal',
            // The membership role when there is one, and the grant's role when there
            // is not. Never "owner": a space you were given is not a space you own.
            role: entry.role ?? porEspacio.get(entry.row.id) ?? 'viewer',
            memberCount: entry.memberCount,
            // The flag the app draws the symbol from, and it is not the same thing
            // as the role: a viewer who was *invited* is a member, and a viewer who
            // was *given a list* is not. One word for both would put the symbol on
            // the wrong spaces.
            shared: entry.role === null && compartidos.has(entry.row.id),
          },
        });
        remember(entry.row.updatedAt);
      }
    }

    if (hayAlgoQueTraer && changes.length < input.limit) {
      const folderChanges = await db
        .select()
        .from(folders)
        .where(
          and(
            or(
              inArray(folders.workspaceId, memberWorkspaceIds),
              // A space handed over whole brings its folders with it. See
              // `espaciosConcedidos`.
              inArray(folders.workspaceId, espaciosConcedidos),
              inArray(folders.id, carpetasConcedidas),
              inArray(folders.parentId, carpetasConcedidas),
            ),
            gt(folders.updatedAt, after),
          ),
        )
        .orderBy(asc(folders.updatedAt))
        .limit(input.limit - changes.length);

      for (const row of folderChanges) {
        changes.push({
          entity: 'folder',
          record: {
            ...this.aplicaMontaje(
              row as Record<string, unknown>,
              'folder',
              row.id,
              montajes,
            ),
            ...this.accesoDe({
              workspaceId: row.workspaceId,
              folderId: row.id,
              rolesPorEspacio,
              cadenas,
              carpetasConcedidas: carpetasConcedidasEn,
            }),
          },
        });
        remember(row.updatedAt);
      }
    }

    if (hayAlgoQueTraer && changes.length < input.limit) {
      const listChanges = await db
        .select()
        .from(lists)
        .where(
          and(
            or(
              inArray(lists.workspaceId, memberWorkspaceIds),
              inArray(lists.workspaceId, espaciosConcedidos),
              inArray(lists.id, cadenaDe(cadenas, 'listId')),
              // A list filed inside a folder somebody was handed. Same reason as the
              // folders above: the grant reaches it even though nothing names it.
              inArray(lists.folderId, carpetasConcedidas),
            ),
            gt(lists.updatedAt, after),
          ),
        )
        .orderBy(asc(lists.updatedAt))
        .limit(input.limit - changes.length);

      // itemCount is derived, not stored, so the projection has to count. It is
      // a separate grouped query on purpose: inside a correlated subquery
      // Drizzle emits an unqualified "id" when the outer query has no join,
      // which silently compares list_items.list_id with list_items.id and always
      // counts zero. The client then renders the raw `{count}` placeholder.
      const itemCounts = new Map<string, number>();
      if (listChanges.length > 0) {
        const counted = await db
          .select({ listId: listItems.listId, total: sql<number>`count(*)::int` })
          .from(listItems)
          .where(
            and(
              inArray(
                listItems.listId,
                listChanges.map((row) => row.id),
              ),
              isNull(listItems.deletedAt),
            ),
          )
          .groupBy(listItems.listId);

        for (const row of counted) {
          itemCounts.set(row.listId, row.total);
        }
      }

      for (const row of listChanges) {
        changes.push({
          entity: 'list',
          record: {
            ...this.aplicaMontaje(
              row as Record<string, unknown>,
              'list',
              row.id,
              montajes,
            ),
            itemCount: itemCounts.get(row.id) ?? 0,
            ...this.accesoDe({
              workspaceId: row.workspaceId,
              listId: row.id,
              folderId: row.folderId,
              rolesPorEspacio,
              cadenas,
              carpetasConcedidas: carpetasConcedidasEn,
            }),
          },
        });
        remember(row.updatedAt);
      }
    }

    if (hayAlgoQueTraer && changes.length < input.limit) {
      const itemChanges = await db
        .select({
          item: listItems,
          workspaceId: lists.workspaceId,
          // The folder the list is filed in, and not decoration: the filter below
          // admits a row because of a grant on that folder, and `accesoDe` has to
          // reach the same conclusion from the same facts. A row that arrives with
          // `shared: false` because the code that let it in knew something the code
          // that labels it did not is a row wearing the wrong badge.
          folderId: lists.folderId,
        })
        .from(listItems)
        .innerJoin(lists, eq(listItems.listId, lists.id))
        .where(
          and(
            or(
              inArray(lists.workspaceId, memberWorkspaceIds),
              inArray(lists.workspaceId, espaciosConcedidos),
              inArray(lists.id, cadenaDe(cadenas, 'listId')),
              // A row is reached by a grant on its list, or by a grant on the folder
              // the list is filed in. Both are "the grant reaches it", which is what
              // makes "comparte esta carpeta" mean the things inside it too.
              inArray(lists.folderId, carpetasConcedidas),
            ),
            gt(listItems.updatedAt, after),
          ),
        )
        .orderBy(asc(listItems.updatedAt))
        .limit(input.limit - changes.length);

      for (const row of itemChanges) {
        changes.push({
          entity: 'list_item',
          record: {
            ...this.aplicaMontaje(
              row.item as Record<string, unknown>,
              'list_item',
              row.item.id,
              montajes,
              // A row has no space of its own — the projection joined its list to get
              // one — so where the list was filed is what decides where the row hangs.
              // Without this the list moves and its rows stay behind, which is a list
              // that opens with nothing in it.
              row.item.listId,
            ),
            // The list it belongs to, because that is what a grant reaches: being
            // handed a list is being handed its rows, and there is no way to ask
            // "what is the space of this row" from the row itself.
            ...this.accesoDe({
              workspaceId: row.workspaceId,
              listId: row.item.listId,
              folderId: row.folderId,
              rolesPorEspacio,
              cadenas,
              carpetasConcedidas: carpetasConcedidasEn,
            }),
          },
        });
        remember(row.item.updatedAt);
      }
    }

    if (hayAlgoQueTraer && changes.length < input.limit) {
      // Notes, in the same shape as items: the ones in a space the caller is in,
      // plus the ones a share handed them.
      //
      // A share of a note points at the note, and a share of a folder or a list
      // does not bring the notes filed under it. That is a decision about what a
      // grant means, not an oversight: a note is a document somebody wrote, and
      // being handed a shopping list is not consent to read the notes next to it.
      // Sharing a note is an explicit act, on a node of its own.
      const noteChanges = await db
        .select({ row: notes })
        .from(notes)
        .where(
          and(
            or(
              inArray(notes.workspaceId, memberWorkspaceIds),
              inArray(notes.workspaceId, espaciosConcedidos),
              inArray(notes.id, cadenaDe(cadenas, 'noteId')),
            ),
            gt(notes.updatedAt, after),
          ),
        )
        .orderBy(asc(notes.updatedAt))
        .limit(input.limit - changes.length);

      for (const row of noteChanges) {
        changes.push({
          entity: 'note',
          record: {
            ...(row.row as Record<string, unknown>),
            ...this.accesoDe({
              workspaceId: row.row.workspaceId,
              noteId: row.row.id,
              folderId: row.row.folderId,
              rolesPorEspacio,
              cadenas,
              carpetasConcedidas: carpetasConcedidasEn,
            }),
          },
        });
        remember(row.row.updatedAt);
      }
    }

    /*
      Colecciones y bookmarks, en la misma forma que las notas.

      Estas dos **no** aparecen en el `switch` de `table()` del pull porque el
      pull no usa `table()`: cada bloque consulta su tabla y proyecta el cambio
      con `accesoDe`. Lo que si comparte con las demas es el filtro: solo entran
      las filas de un espacio donde la persona es miembro, mas las de un espacio
      que le entregaron entero.

      `aplicaMontaje` **no** se les aplica, por la misma razon que `montajesDe`
      no los proyecta: compartir un enlace no es parte de esta fase. Sin la
      proyeccion, un bookmark nunca llega montado --y no puede, porque no hay
      montajes que lo esperen-- asi que la llamada seria un no-op, no un bug.
    */
    if (hayAlgoQueTraer && changes.length < input.limit) {
      const collectionChanges = await db
        .select({ row: collections })
        .from(collections)
        .where(
          and(
            or(
              inArray(collections.workspaceId, memberWorkspaceIds),
              inArray(collections.workspaceId, espaciosConcedidos),
            ),
            gt(collections.updatedAt, after),
          ),
        )
        .orderBy(asc(collections.updatedAt))
        .limit(input.limit - changes.length);

      for (const row of collectionChanges) {
        changes.push({
          entity: 'collection',
          record: {
            ...(row.row as Record<string, unknown>),
            ...this.accesoDe({
              workspaceId: row.row.workspaceId,
              folderId: row.row.folderId,
              rolesPorEspacio,
              cadenas,
              carpetasConcedidas: carpetasConcedidasEn,
            }),
          },
        });
        remember(row.row.updatedAt);
      }
    }

    // Sin el guard de `hayAlgoQueTraer`: un enlace sin asignar es del usuario aunque no
    // tenga ningun espacio ni ningun grant, y es justo el caso de quien acaba de empezar.
    if (changes.length < input.limit) {
      const bookmarkChanges = await db
        .select({ row: bookmarks })
        .from(bookmarks)
        .where(
          and(
            or(
              inArray(bookmarks.workspaceId, memberWorkspaceIds),
              inArray(bookmarks.workspaceId, espaciosConcedidos),
              and(isNull(bookmarks.workspaceId), eq(bookmarks.ownerId, input.userId)),
            ),
            gt(bookmarks.updatedAt, after),
          ),
        )
        .orderBy(asc(bookmarks.updatedAt))
        .limit(input.limit - changes.length);

      for (const row of bookmarkChanges) {
        changes.push({
          entity: 'bookmark',
          record: {
            ...(row.row as Record<string, unknown>),
            // Sin espacio no hay rol que calcular: es del dueno y de nadie mas.
            ...(row.row.workspaceId === null
              ? { role: 'owner' as const, shared: false }
              : this.accesoDe({
                  workspaceId: row.row.workspaceId,
                  folderId: row.row.folderId,
                  rolesPorEspacio,
                  cadenas,
                  carpetasConcedidas: carpetasConcedidasEn,
                })),
          },
        });
        remember(row.row.updatedAt);
      }
    }

    /*
      Vinculos, en la misma forma que los bookmarks y con una rama mas.

      El filtro es el de siempre --los espacios donde la persona es miembro, mas
      los que le entregaron entero-- y ademas `ownerId`, pero **solo cuando la
      fila no tiene espacio**. Sin esa rama el vinculo personal existe en la base
      y no llega nunca, ni a quien lo creo: un bookmark sin asignar se resuelve
      por su duenio y un vinculo personal tiene que resolverse igual, porque su
      espacio es `null` por la misma razon.

      Lo que **no** se hace es abrir el filtro a cualquier fila cuyo `ownerId`
      coincida: un vinculo de un espacio conserva `ownerId` en `null` (lo escribe
      asi el push), y si algun dia dejara de serlo, la pertenencia al espacio
      seguiria siendo la que decide quien lo ve.

      Limite conocido, el mismo que tiene toda entidad que cambia de espacio: el
      pull filtra por el `workspaceId` actual de la fila, asi que un dispositivo
      que ya tenia cacheado un vinculo en un espacio que la fila dejo de
      pertenecer lo conserva hasta que algo lo borre. No se arregla aqui.
    */
    if (changes.length < input.limit) {
      const linkChanges = await db
        .select({ row: links })
        .from(links)
        .where(
          and(
            or(
              inArray(links.workspaceId, memberWorkspaceIds),
              inArray(links.workspaceId, espaciosConcedidos),
              and(isNull(links.workspaceId), eq(links.ownerId, input.userId)),
            ),
            gt(links.updatedAt, after),
          ),
        )
        .orderBy(asc(links.updatedAt))
        .limit(input.limit - changes.length);

      for (const row of linkChanges) {
        changes.push({
          entity: 'link',
          record: {
            ...(row.row as Record<string, unknown>),
            // Sin espacio no hay rol que calcular: es del duenio y de nadie mas.
            ...(row.row.workspaceId === null
              ? { role: 'owner' as const, shared: false }
              : this.accesoDe({
                  workspaceId: row.row.workspaceId,
                  rolesPorEspacio,
                  cadenas,
                  carpetasConcedidas: carpetasConcedidasEn,
                })),
          },
        });
        remember(row.row.updatedAt);
      }
    }

    if (changes.length < input.limit) {
      // The journal is the account's own, like the dashboard: no membership is
      // involved, so the only filter is the owner.
      const journalChanges = await db
        .select()
        .from(journalEntries)
        .where(
          and(
            eq(journalEntries.userId, input.userId),
            gt(journalEntries.updatedAt, after),
          ),
        )
        .orderBy(asc(journalEntries.updatedAt))
        .limit(input.limit - changes.length);

      for (const row of journalChanges) {
        changes.push({ entity: 'journal_entry', record: row as Record<string, unknown> });
        remember(row.updatedAt);
      }
    }

    if (changes.length < input.limit) {
      const dashboardChanges = await db
        .select()
        .from(dashboardLayouts)
        .where(
          and(
            eq(dashboardLayouts.userId, input.userId),
            gt(dashboardLayouts.updatedAt, after),
          ),
        )
        .orderBy(asc(dashboardLayouts.updatedAt))
        .limit(input.limit - changes.length);

      for (const row of dashboardChanges) {
        changes.push({ entity: 'dashboard', record: row as Record<string, unknown> });
        remember(row.updatedAt);
      }
    }

    // What stopped being yours, so the device that has it takes it back.
    //
    // After the dashboard and not before: a revocation is rarer than a change, it
    // has to reach a device that was offline to matter, and the panel is the only
    // thing here that is about this person rather than about the content.
    const revocadas = await this.revocadasDesde(input.userId, after);
    for (const change of revocadas) {
      changes.push(change);
      remember(new Date(String(change.record['deletedAt'] ?? new Date().toISOString())));
    }

    changes.sort((a, b) => {
      const left = new Date((a.record['updatedAt'] as Date | string) ?? 0).getTime();
      const right = new Date((b.record['updatedAt'] as Date | string) ?? 0).getTime();
      return left - right;
    });

    return {
      changes,
      nextCursor: lastUpdatedAt ? lastUpdatedAt.toISOString() : input.cursor,
      hasMore: changes.length >= input.limit,
    };
  }

  async saveCursor(userId: string, deviceId: string, cursor: string | null): Promise<void> {
    const db = await this.db();
    await db
      .insert(syncCursors)
      .values({ userId, deviceId, cursor, lastSyncedAt: new Date() })
      .onConflictDoUpdate({
        target: [syncCursors.userId, syncCursors.deviceId],
        set: { cursor, lastSyncedAt: new Date(), updatedAt: new Date() },
      });
  }
}

export const syncRepository = new SyncRepository();
