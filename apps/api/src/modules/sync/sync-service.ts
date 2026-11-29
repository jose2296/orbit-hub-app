import type {
  BoardStates,
  Priority,
  ShareNodeType,
  SyncConflict,
  SyncOperation,
  SyncOperationResult,
  SyncPullRequest,
  SyncPullResponse,
  SyncPushResponse,
} from '@orbit-hub/contracts';
import {
  bookmarkSchema,
  collectionSchema,
  MAX_BOARD_STATES,
  NOTE_DOCUMENT_MAX_BYTES,
  isKnownStateId,
  journalEntryIdFor,
  journalEntryPayloadSchema,
  linkClaimSchema,
  linkIdFor,
  normalizaColor,
  noteDocumentSchema,
  noteDocumentToPlainText,
  pairKeyOf,
  prioritySchema,
  sanitiseIconRef,
  sanitiseTagColors,
  syncOperationSchema,
} from '@orbit-hub/contracts';
import type { IconRef, LinkType } from '@orbit-hub/contracts';
import { and, eq } from 'drizzle-orm';

import { getDatabase } from '../../db/client.js';
import {
  LIST_KINDS,
  LIST_ORDER_MODES,
  WORKSPACE_COLORS,
  WORKSPACE_WASHES,
  MEMBERSHIP_ROLE_RANK,
  SYNC_ENTITIES,
  SYNC_MOVABLE_ENTITIES,
  SYNC_WRITABLE_FIELDS,
} from '../../db/constants.js';
import type {
  ListKindName,
  MembershipRoleName,
  SyncEntityName,
} from '../../db/constants.js';
import { HttpError } from '../../lib/http-error.js';
import { logger } from '../../lib/logger.js';

import { shareService } from '../shares/share-service.js';
import { syncConflicts } from '../../db/schema.js';

import { syncRepository } from './sync-repository';
import type { StoredEntity } from './sync-repository';

/**
 * The id a result carries when the operation it belongs to has no usable one.
 *
 * The zero uuid is accepted by the contract for exactly this, and inventing a
 * random one would make a rejected operation look like a different operation.
 */
const UNKNOWN_OPERATION_ID = '00000000-0000-0000-0000-000000000000';

/** The most screens a panel is allowed to claim, matching the client's own cap. */
const DASHBOARD_MAX_PAGES = 8;

const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;

/** Reads a uuid out of an unvalidated operation, or reports that there is none. */
function readUuid(raw: unknown, key = 'operationId'): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = (raw as Record<string, unknown>)[key];
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value : null;
}

function readEntity(raw: unknown): SyncEntityName | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = (raw as Record<string, unknown>)['entity'];
  return typeof value === 'string' && (SYNC_ENTITIES as readonly string[]).includes(value)
    ? (value as SyncEntityName)
    : null;
}

interface AppliedResult {
  status: SyncOperationResult['status'];
  version: number | null;
  error?: string;
}

/**
 * The contract declares every entity the product will ever sync; this build
 * stores a subset. Anything else is rejected instead of being silently ignored.
 */
function assertSupportedEntity(entity: string): SyncEntityName {
  if (!(SYNC_ENTITIES as readonly string[]).includes(entity)) {
    throw HttpError.validation(`The entity "${entity}" is not synced yet`);
  }
  return entity as SyncEntityName;
}

/**
 * Re-derives the columns a client must not choose.
 *
 * `plain_text` is what search matches on and `document` is what a person reads,
 * so a client that could write them separately could make them disagree, and the
 * note would show one thing and be found by another. The document is re-validated
 * here as well, because this is the write path a device takes when it is offline
 * and syncing later, and it must not be the one place a document skips the check.
 */
function noteFieldsForWrite(
  entity: SyncEntityName,
  values: Record<string, unknown>,
): Record<string, unknown> {
  if (
    (entity !== 'note' && entity !== 'journal_entry' && entity !== 'list_item') ||
    typeof values['document'] !== 'string'
  ) {
    return values;
  }
  // Checked on every write that carries a document, not only on the create. The
  // create checked it and the update did not: an edit of an existing note could
  // carry any markup and the server stored it, and the editor on iOS and Android
  // does not sanitise what it reads back. The merge path comes through here too.
  const document = noteDocumentSchema.parse(values['document']);
  const plainText = noteDocumentToPlainText(document);
  if (entity === 'list_item') {
    // A task has no `plain_text` column: its plain text is `annotation`, capped like it.
    // Whatever `annotation` the client sent alongside is replaced, so the two cannot
    // disagree. An empty document clears it (null, not '').
    return { ...values, document, annotation: plainText.length > 0 ? plainText.slice(0, 2000) : null };
  }
  return { ...values, document, plainText };
}

/**
 * Whether a journal create carries the document the day already has.
 *
 * A payload that does not parse is not the same document, so it is not absorbed
 * either: it goes on to the merge, which refuses what it cannot read.
 */
function mismoDocumentoDeDiario(operation: SyncOperation, existing: StoredEntity): boolean {
  const parsed = journalEntryPayloadSchema.safeParse(operation.payload);
  return parsed.success && parsed.data.document === existing['document'];
}

/**
 * Keeps only the fields the sync protocol owns, coerced to the column types.
 * Anything else in the payload is dropped instead of being written.
 */
/**
 * Column widths for the free-text fields, per entity.
 *
 * These are the `varchar` lengths in `content-schema.ts`. The contract schemas
 * in `packages/contracts` carry the same numbers as validation, and the two
 * copies are checked against each other by `sync-limits.test.ts` — which reads
 * the columns, so a migration that changes a width cannot leave this stale
 * without a test going red.
 */
const STRING_LIMITS: Partial<Record<SyncEntityName, Record<string, number>>> = {
  // No `icon` entry and no `emoji` one either: the icon is a jsonb object whose
  // shape the contract fixes, so there is no width here to keep in step with.
  workspace: { name: 80, description: 500 },
  folder: { name: 120 },
  list: { title: 120, description: 1000 },
  list_item: { annotation: 2000 },
  note: { title: 200 },
  collection: { name: 120, description: 500, emoji: 16 },
  bookmark: { title: 300 },
};

/**
 * El techo de una URL guardada, y el filtro de esquema que la hace una URL.
 *
 * `url` no lleva entrada en `STRING_LIMITS` a proposito: la columna es `text` y
 * no tiene ancho, asi que ese mapa existe solo para acotar a un `varchar`. El
 * limite de 2048 y el `http`/`https` los trae el contrato, pero **el contrato
 * no es una frontera de confianza para una peticion que sale del servidor**: en
 * la fase 2 el endpoint de extraccion hace `fetch` de esta URL, y un
 * `refine()` que se puede saltar con otro cliente --un script, una version vieja,
 * el movil propio-- deja el SSRF esperando. Las dos capas hacen falta, y esta es
 * la del servidor.
 */
const BOOKMARK_URL_MAX = 2048;

/**
 * Dice si el valor es una URL que el servidor va a pedir.
 *
 * `z.url()` acepta `data:`, y un `data:text/plain,...` pegado del share sheet no
 * es una pagina: es un payload. Se prueba por prefijo y no con `URL` a proposito,
 * porque `new URL('http:/x')` tambien parsea y normaliza a algo que startsWith
 * rechaza: el chequeo tiene que ser el mismo que el del contrato, no uno
 * parecido.
 */
export function esUrlQueSePuedePedir(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value.startsWith('http://') || value.startsWith('https://')) &&
    value.length <= BOOKMARK_URL_MAX
  );
}

/**
 * What a device is told when an operation fails.
 *
 * `The operation failed` was the answer for everything that was not an
 * `HttpError`, and that includes every error Postgres raises on its own — a value
 * too long for a column being the one that happens on ordinary input. The device
 * records the reason and drops the operation from the outbox, so a message that
 * says nothing is a message nobody can act on: the write is gone and there is no
 * way to tell whether retrying could ever work.
 *
 * Postgres error codes are the ones worth naming, because they are stable and
 * they are not guesswork: 22001 is a string longer than its column, 23505 a
 * unique violation, 23503 a foreign key that does not resolve. Everything else
 * stays as it was, because an invented message for an unknown failure is worse
 * than an honest one.
 */
function describeFailureInner(error: unknown): string {
  if (error instanceof HttpError) return error.message;

  const code = (error as { code?: unknown } | null)?.code;

  if (code === '22001') {
    return 'A value is longer than the field allows, so it was not saved.';
  }
  if (code === '23505') {
    return 'That would duplicate something that already exists, so it was not saved.';
  }
  if (code === '23503') {
    return 'It refers to something that does not exist, so it was not saved.';
  }

  return 'The operation failed';
}

/**
 * Exported for its tests, which is also how a test can name what a device is
 * told about a failure without a database.
 */
export function describeFailure(error: unknown): string {
  return describeFailureInner(error);
}

/**
 * El codigo de Postgres de un error, bajando por la cadena de causas.
 *
 * Drizzle envuelve la violacion del motor en un `DrizzleQueryError` cuyo mensaje
 * es la sentencia con sus parametros; el codigo (`23505` de clave unica, `23503`
 * de clave foranea) vive en la causa. Mirar solo arriba no distingue una carrera
 * del resto de los fallos, y la carrera de un vinculo tiene una respuesta propia.
 */
function postgresCode(error: unknown): string | null {
  let actual: unknown = error;
  for (let salto = 0; salto < 4; salto += 1) {
    if (actual === null || typeof actual !== 'object') return null;
    const code = (actual as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    actual = (actual as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * La prioridad que el contrato conoce, o `none`.
 *
 * La escala vive en `prioritySchema`, no en una lista de este archivo: es el
 * mismo motivo que `LIST_ORDER_MODES`, y ya se pago una vez. Una cuarta o quinta
 * prioridad aceptada por el contrato tiene que entrar sola, y un valor que el
 * contrato no conoce --de una version vieja o de un script-- cae a `none` en vez
 * de tumbar la operacion.
 */
function prioridadDelContrato(value: unknown): Priority {
  const valida = prioritySchema.safeParse(value);
  return valida.success ? valida.data : 'none';
}

export function sanitisePayload(
  entity: SyncEntityName,
  payload: Record<string, unknown> | null,
): Record<string, unknown> {
  const allowed = new Set(SYNC_WRITABLE_FIELDS[entity]);
  const clean: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(payload ?? {})) {
    if (!allowed.has(key) || value === undefined) continue;

    if (key === 'name' || key === 'description' || key === 'emoji') {
      // Keyed by entity, not by field name. `name` is varchar(80) on a workspace
      // and varchar(120) on a folder: a single number per field name let a write
      // past the column, and that is a 500 from Postgres on ordinary input
      // rather than a rejected operation
      // with a message. The widths live in `content-schema.ts`; a test in
      // `sync-limits.test.ts` holds the two together.
      const limit = STRING_LIMITS[entity]?.[key];
      clean[key] = value === null ? null : String(value).slice(0, limit ?? 500);
      continue;
    }

    if (key === 'position') {
      clean[key] = Math.max(0, Math.trunc(Number(value) || 0));
      continue;
    }

    if (key === 'parentId') {
      clean[key] = value === null ? null : String(value);
      continue;
    }

    // Sin esta rama el bucle tira `workspaceId` aunque la lista blanca lo permita, y
    // el push responde `applied` sin haber movido nada. Quien decide si el destino es
    // valido es `prepararMudanza`, no el sanitizador: aqui solo se castea.
    if (key === 'workspaceId') {
      clean[key] = value === null ? null : String(value);
      continue;
    }

    if (key === 'layout') {
      clean[key] = Array.isArray(value) ? value : [];
      continue;
    }

    if (key === 'pages') {
      // How many screens the panel claims, between one and the most it can hold.
      // A count of zero would erase the panel and a count of thousands would ask
      // for a hundred dots in a bar, and neither is a number a device should be
      // able to send.
      const n = Math.trunc(Number(value));
      clean[key] = Number.isFinite(n) ? Math.min(Math.max(n, 1), DASHBOARD_MAX_PAGES) : 1;
      continue;
    }

    if (key === 'title') {
      // A list title is varchar(120) and a note title is varchar(200), so the
      // old "everything that is not an item is 120" silently threw away eighty
      // characters of a note title. The push still answered `applied`.
      const limit = entity === 'list_item' ? 300 : STRING_LIMITS[entity]?.title ?? 120;
      clean[key] = String(value).slice(0, limit);
      continue;
    }

    if (key === 'position') {
      clean[key] = Math.max(0, Math.trunc(Number(value) || 0));
      continue;
    }

    // Las dos FK opcionales de un bookmark y la unica de una coleccion van
    // juntas: `null` o texto, y nada mas.
    //
    // Sin esta rama no es que `collectionId` se casteara mal: es que el bucle no
    // tiene donde asignarlo y **lo tira**. El allow-list dice que es escribible,
    // el payload lo trae, y la fila se inserta sin el -- el push responde
    // `applied` y el bookmark queda sin clasificar para siempre. Por eso la
    // rama tiene que existir aunque solo castee.
    if (key === 'folderId' || key === 'collectionId') {
      clean[key] = value === null ? null : String(value);
      continue;
    }

    // La URL se limpia antes de nada: un enlace pegado del share sheet llega con
    // espacios, y un espacio en medio de una URL es un fallo de red mas adelante.
    //
    // Sin esta rama el bucle la tira entera, que es peor que guardarla sucia: un
    // bookmark sin `url` no es un error de Postgres porque la columna es `text` y
    // no tiene tope, es un `notNull` en el INSERT. El esquema y el techo los
    // decide la validacion del servicio; aqui lo unico es no escribir lo que no
    // es un texto.
    if (key === 'url') {
      clean[key] = String(value).trim();
      continue;
    }

    if (key === 'completed') {
      clean[key] = value === true;
      continue;
    }

    if (key === 'priority') {
      clean[key] = prioridadDelContrato(value);
      continue;
    }

    if (key === 'orderMode') {
      // An order from a newer build falls back to manual, which is the order
      // the items are already in: a list is never left unreadable. The list of
      // orders is the contract's, so this cannot fall behind it again.
      const known = LIST_ORDER_MODES.find((mode) => mode === value);
      clean[key] = known ?? 'manual';
      continue;
    }

    if (key === 'color') {
      // One of the names the app offers, or a custom `#RRGGBB`. An unknown one
      // falls back to the default rather than to nothing, because a space with no
      // colour is a card with no colour to read.
      //
      // The hex is checked, not just accepted: this value goes straight into a
      // style on somebody else's phone, and the first version of the check was
      // "is it in the list", which turned every custom colour into slate — and
      // did it silently, so the picker looked like it worked and the space came
      // back grey on every pull.
      //
      // **The check is `normalizaColor`, and the reason is the silent one.** This
      // used to be a second hex regex of its own — six digits, `#` required, any
      // case— and it was the sixth rule for "what is a colour string" in this
      // repository. The app's own validators did not agree with it about `#` or
      // about three digits, so a value a field had just accepted came back
      // `slate` with no error anywhere. The contract owns that question and this
      // file is on the other side of the wire, so this asks it, and it is the
      // normalised hex that is stored: `#abc` and `a1b2c3` now store `#AABBCC` and
      // `#A1B2C3` instead of being thrown away.
      const color = String(value).trim();
      const esNombre = (WORKSPACE_COLORS as readonly string[]).includes(color);
      clean[key] = esNombre ? color : (normalizaColor(color) ?? 'slate');
      continue;
    }

    if (key === 'wash') {
      // One of the two ways a space's colour can be painted. A space written by a
      // build that knew a third gets the default, which is what it had before the
      // field existed.
      const wash = String(value);
      clean[key] = (WORKSPACE_WASHES as readonly string[]).includes(wash) ? wash : 'diagonal';
      continue;
    }

    if (key === 'colorTo') {
      // The colour the wash ends in, chosen the same way as the first one. Null is
      // a real value here and not a failure: it means "not chosen yet", and the app
      // falls back to the darker version of `color` until it is. Anything that is
      // neither null nor a colour this app can draw becomes null, so a broken
      // string cannot become a style object.
      if (value === null || value === undefined) {
        clean[key] = null;
        continue;
      }
      // **The same rule as `color`, and the same function**, which is why there is
      // no regex left here. The fallback is `null` and not `slate`: the two ends are
      // not the same field, and here `null` means "not chosen yet", which is the
      // state the app already knows how to draw.
      const segundo = String(value).trim();
      const esNombre = (WORKSPACE_COLORS as readonly string[]).includes(segundo);
      clean[key] = esNombre ? segundo : normalizaColor(segundo);
      continue;
    }

    if (key === 'icon') {
      // Un objeto, y no una clave suelta: la forma la fija el contrato y una forma
      // que no se puede dibujar es no tener icono, no una fila que no abre.
      clean[key] = sanitiseIconRef(value);
      continue;
    }

    if (key === 'tags') {
      clean[key] = Array.isArray(value)
        ? value.map((tag) => String(tag).trim().slice(0, 40)).filter(Boolean).slice(0, 20)
        : [];
      continue;
    }

    if (key === 'tagColors') {
      // The only labels whose colour somebody chose. A colour this build cannot
      // draw is dropped rather than replaced with `neutral`: dropping leaves the
      // label with no colour chosen, which is a state the map already has and
      // which sends it back to the colour deduced from its name. Replacing it
      // with `neutral` would be a choice nobody made, and it would be stored.
      clean[key] = sanitiseTagColors(value);
      continue;
    }

    if (key === 'kind') {
      // The list of kinds lives in one place, and this was a second copy of it
      // with three entries: a list of series was silently turned into a list of
      // tasks, and the person who created it never found out why.
      clean[key] = LIST_KINDS.includes(value as ListKindName) ? value : 'tasks';
      continue;
    }

    if (key === 'annotation') {
      // A short remark on the row. It was called `notes` until ADR 0008, and the
      // rule here kept the old name, so every `annotation` a client sent fell
      // through every branch below and was dropped without a word: the push
      // answered `applied` and the remark was gone. A rule that names a field
      // that no longer exists is worse than no rule, because the allow-list says
      // the field is writable and this says otherwise.
      clean[key] = value === null ? null : String(value).slice(0, 2000);
      continue;
    }

    if (key === 'stateId') {
      // The column of the board this task is drawn in. Null is a real value and
      // not a failure: it means "wherever the first column is", which is where a
      // task created on any other kind of list lands. Cut to the width of the
      // `varchar(36)` behind it, so an id too long for the column is refused by
      // postgres as a value and not stored as a truncated one that matches no
      // state and silently swallows the task.
      //
      // And **the floor the contract already asks for**, which a ceiling alone
      // does not give: `boardStateSchema.id` is `min(1).max(36)` precisely so an
      // empty string becomes a rejected id instead of an id that matches no state
      // and swallows every task that claims it. An empty string here is stored
      // happily — it is a legal `varchar` — and the two disagree on exactly the
      // edge this comment exists to cover, so the empty one becomes null: the
      // same answer the contract gives it, and the one the invariant check reads.
      const id = value === null ? null : String(value);
      clean[key] = id !== null && id.length > 0 ? id.slice(0, 36) : null;
      continue;
    }

    if (key === 'states') {
      // The columns of a board, as one array and not field by field: reordering,
      // renaming and adding all travel in a single write, and a merge per column
      // would be a merge nobody could resolve anyway.
      //
      // What lands here is only checked for being an array, and the shapes inside
      // are the contract's business: the client is the only thing that builds
      // them, and a board whose states are nonsense is drawn as a board with the
      // columns it could read. Cutting to the contract's own cap keeps a payload
      // from carrying more columns than a board is allowed to have.
      clean[key] = Array.isArray(value)
        ? (value as unknown[]).slice(0, MAX_BOARD_STATES)
        : [];
      continue;
    }

    if (key === 'document') {
      // The body of a note. Cut to the format's own limit rather than to a
      // number chosen here, so the two cannot drift apart. Validation happens
      // after this, at the edge, and a document over the limit is refused
      // rather than quietly shortened: a note that loses its last paragraph is
      // the failure this whole design exists to prevent.
      clean[key] = String(value).slice(0, NOTE_DOCUMENT_MAX_BYTES);
      continue;
    }

    if (key === 'externalId') {
      clean[key] = value === null ? null : String(value).slice(0, 120);
      continue;
    }

    if (key === 'metadata') {
      clean[key] =
        value && typeof value === 'object' && !Array.isArray(value)
          ? (value as Record<string, unknown>)
          : null;
      continue;
    }

    /*
      Las dos puntas de un vinculo y su origen.

      Una rama y no cinco por lo mismo que las de arriba: sin rama, el bucle no
      tiene donde asignar la clave y **la tira**, aunque el allow-list diga que es
      escribible. Y aqui el fallo seria el peor de los suyos: el push responderia
      `applied` y el vinculo se insertaria sin puntas --o no se insertaria, porque
      las dos son `not null`-- sin que nadie sepa por que.

      Lo que **no** hace esta rama es decidir nada: el tipo cerrado, que las dos
      puntas sean distintas y que el origen sea `manual` o `mention` los valida
      `linkClaimSchema` en el create, y `null` se deja pasar para que sea esa
      validacion --o la del update-- la que lo nombre.
    */
    if (
      key === 'fromType' ||
      key === 'fromId' ||
      key === 'toType' ||
      key === 'toId' ||
      key === 'origin'
    ) {
      clean[key] = value === null ? null : String(value);
      continue;
    }
  }

  return clean;
}

/**
 * Three way merge.
 *
 * A field is only a conflict when the server changed it *after* the version the
 * client last saw. The client sends what it believed was stored (`base`), so:
 *
 *   server === base  → the client is the only writer: apply
 *   otherwise        → both sides changed it: conflict
 *
 * Without a base state we cannot tell "the server changed it" from "it was
 * always different", so a stale version plus a differing value is a conflict.
 */
function merge(
  operation: SyncOperation,
  server: StoredEntity,
): { values: Record<string, unknown>; conflictingFields: string[] } {
  const clientValues = sanitisePayload(assertSupportedEntity(operation.entity), operation.payload);
  const baseValues = operation.base ?? null;
  const conflictingFields: string[] = [];
  /** Only the fields that actually differ, so a no-op save stays a no-op. */
  const values: Record<string, unknown> = {};

  for (const [key, rawClientValue] of Object.entries(clientValues)) {
    const clientValue = rawClientValue ?? null;
    const serverValue = server[key] ?? null;
    const sameAsServer = JSON.stringify(serverValue) === JSON.stringify(clientValue);

    // Both sides arrived at the same value, so nobody disagreed about anything.
    //
    // This is the case that made every note created and typed into arrive as a
    // conflict. Two saves of one document, the first applied and the second sent
    // with a base from before it: `serverChanged` and `clientChanged` are both
    // true, and the field was reported as contested even though the two values
    // were byte for byte the same. Asking somebody to choose between a value and
    // itself is worse than doing nothing, because it is a question with no answer
    // that still leaves a conflict in the sync centre.
    if (sameAsServer) continue;

    values[key] = clientValue;

    if (baseValues === null) {
      conflictingFields.push(key);
      continue;
    }

    const baseValue = baseValues[key] ?? null;
    const serverChanged = JSON.stringify(serverValue) !== JSON.stringify(baseValue);
    const clientChanged = JSON.stringify(clientValue) !== JSON.stringify(baseValue);

    if (serverChanged && clientChanged) {
      conflictingFields.push(key);
    }
  }

  return { values, conflictingFields };
}

export class SyncService {
  /**
   * Whether this person may write in this node.
   *
   * Two doors, and this is the second one. The membership of the space decides
   * everything for a person who is in it; for somebody who is not, the only way
   * in is a grant on the node or on something above it, and a grant of `editor` is
   * a real way to edit. Without this, a shared list is a list you can look at and
   * not touch, and nobody was told that when it was shared with them.
   *
   * The 404 for "no membership" comes before the grant is even consulted on
   * purpose: a node in a space you cannot see and a node that does not exist have
   * to look the same, and a grant is not a way to find out whether an id is real
   * in a space you have never seen.
   */
  /**
   * Whether this person owns the space, and may therefore erase what is in it.
   *
   * Deliberately **only** ownership, and not "can edit": see the comment on the delete
   * branch. The two facts a caller has are `roleInWorkspace` and the share access, and
   * this uses the first and ignores the second, because a grant is permission to work
   * on somebody's thing and never permission to destroy it.
   *
   * An `owner` **membership** is the test, and it is the same fact for the space itself
   * as for its contents: the person who made a space has an `owner` row in it. So one
   * method covers "delete this space" and "delete this list", which is why the caller
   * passes the space in both cases instead of branching.
   *
   * A space this person cannot see is a 404 and not a 403, so that "you may not" and
   * "it is not there" stay the same sentence and the error is not a way of finding out
   * which ids are real.
   */
  private async assertCanDelete(workspaceId: string | null, userId: string): Promise<void> {
    if (!workspaceId) throw HttpError.notFound('Workspace not found');
    const role = await syncRepository.roleInWorkspace(workspaceId, userId);
    if (role === null) throw HttpError.notFound('Workspace not found');
    if (role !== 'owner') {
      throw HttpError.forbidden('Only the owner can delete this: you were shared it, not given it');
    }
  }

  /**
   * Un enlace sin asignar es de quien lo creo y de nadie mas.
   *
   * `assertCanWrite(null)` devuelve sin mirar nada --workspaces y dashboards son del
   * usuario--, asi que un bookmark sin espacio entraria por ahi **sin ningun chequeo**.
   * Es un 404 y no un 403 por la misma razon que en el resto: no confirmar que el id existe.
   *
   * `queEs` es el sustantivo del mensaje y no una comodidad: un vinculo personal
   * pasa por aqui igual que un bookmark, y decirle "Bookmark not found" a quien
   * mando un vinculo manda a buscar el problema a la pantalla equivocada.
   */
  private assertOwnsUnassigned(row: StoredEntity, userId: string, queEs = 'Bookmark'): void {
    if ((row['ownerId'] as string | null) !== userId) {
      throw HttpError.notFound(`${queEs} not found`);
    }
  }

  private async assertCanWrite(
    workspaceId: string | null,
    userId: string,
    target?: { nodeType: ShareNodeType; nodeId: string },
  ): Promise<void> {
    if (!workspaceId) {
      // Workspaces and dashboards are owned by the user; authorisation is the
      // ownership check below.
      return;
    }

    const role = await syncRepository.roleInWorkspace(workspaceId, userId);
    if (!role) {
      if (target) {
        // The grant is only worth looking up if the node resolves, and a node that
        // does not resolve must not say so: "this exists but is not yours" and
        // "this does not exist" have to be the same 404, or the error is a way of
        // finding out which ids are real in a space you have never seen.
        const resoluble = await shareService.resolveTarget(target.nodeType, target.nodeId).catch(() => null);
        if (resoluble) {
          const acceso = await shareService.accessFor(resoluble, userId);
          if (acceso === 'edit') return;
          if (acceso === 'view') {
            throw HttpError.forbidden('You need edit access to make this change');
          }
        }
      }
      // A resource the user cannot see and one that does not exist look the same.
      throw HttpError.notFound('Workspace not found');
    }

    if (MEMBERSHIP_ROLE_RANK[role as MembershipRoleName] < MEMBERSHIP_ROLE_RANK['editor']) {
      // Being a viewer in the space is a ceiling: a grant on something inside it
      // does not turn you into an editor there. `accessOf` has the rule; this is
      // the same answer reached from the other direction.
      throw HttpError.forbidden('You need edit access to make this change');
    }
  }

  /**
   * Items inherit the workspace of their list. Resolving it here keeps the
   * permission check in one place and hides the list behind the same 404.
   */
  /**
   * El espacio de una fila que lleva su propio `workspace_id`.
   *
   * Un item de lista tiene que buscar su lista porque no lleva ninguno. Una nota,
   * una coleccion y un bookmark si lo llevan, asi que esto lee la fila que ya
   * tenemos en vez de gastar una segunda consulta -- y las tres comparten el
   * metodo porque la pregunta es identica, no por conveniencia.
   */
  private workspaceDeLaFila(row: StoredEntity): string | null {
    return (row['workspaceId'] as string | null) ?? null;
  }

  /** The list a row belongs to. `null` when the row does not say which one. */
  private async listOfItem(item: StoredEntity): Promise<StoredEntity | null> {
    const listId = item['listId'] as string | null;
    if (!listId) return null;

    const list = await syncRepository.findEntity('list', listId);
    if (!list) {
      throw HttpError.notFound('List not found');
    }
    return list;
  }

  /** The space a row belongs to, read off the list it already looked up. */
  private async workspaceOfListItem(item: StoredEntity, userId: string): Promise<string | null> {
    const list = await this.listOfItem(item);
    if (list === null) return null;
    void userId;
    return (list['workspaceId'] as string | null) ?? null;
  }

  /**
   * El espacio de una punta de un vinculo, y la fila que lo dice.
   *
   * Son tres formas y no una: un espacio es su propio id; una carpeta, una lista,
   * una nota, una coleccion y un bookmark llevan `workspace_id`; y una fila de
   * lista no lo lleva --cuelga de su lista--, que es el mismo camino que
   * `workspaceOfListItem` recorre para el resto de las escrituras.
   *
   * Se devuelve la fila junto al espacio porque el caso personal necesita una
   * segunda cosa de ella, el duenio; volver a leerla seria preguntar dos veces lo
   * que ya esta en la mano.
   *
   * Una punta que no existe --o que ya tiene lapida-- no se enlaza. Es un
   * `rejected` con el motivo escrito y no un 404: esto no es una ruta que alguien
   * abrio, es un lote de sync, y lo que el dispositivo necesita saber es que la
   * operacion no se aplico.
   */
  private async resolverPuntaDeVinculo(
    tipo: LinkType,
    id: string,
  ): Promise<{ workspaceId: string | null; row: StoredEntity }> {
    const row = await syncRepository.findEntity(tipo, id);
    if (row === null || row['deletedAt']) {
      throw HttpError.validation(`A link cannot point at a ${tipo} that does not exist`);
    }

    if (tipo === 'workspace') return { workspaceId: row.id, row };

    if (tipo === 'list_item') {
      // Una fila de lista vive donde vive su lista: si la lista no esta --o esta
      // borrada-- la punta tampoco, y una fila de lista sin lista no es algo que
      // el arbol pueda dibujar.
      const listId = row['listId'] as string | null;
      const list = listId ? await syncRepository.findEntity('list', listId) : null;
      if (list === null || list['deletedAt']) {
        throw HttpError.validation('A link cannot point at an item whose list does not exist');
      }
      return { workspaceId: (list['workspaceId'] as string | null) ?? null, row };
    }

    return { workspaceId: this.workspaceDeLaFila(row), row };
  }

  /**
   * La carpeta de un destino, comprobada contra el espacio del payload.
   *
   * **Review Focus #3.** El cliente no es una frontera de seguridad (AGENTS.md
   * regla 8), asi que un `folderId` que llega en el payload es una afirmacion y
   * no un hecho: si no se contrasta aqui, un bookmark puede colgar de una carpeta
   * de otro espacio --la fila entra, la FK se cumple porque la carpeta existe, y
   * el arbol del otro espacio se abre con un enlace ajeno dentro--. Este es el
   * unico lugar donde se puede comprobar, porque es el unico que inserta.
   *
   * Los dos fallos son distintos a proposito. Una carpeta que **no existe** es un
   * 404, igual que en el resto del servicio. Una que existe en **otro** espacio
   * es un 422 con el motivo escrito: quien la manda ya es miembro del espacio del
   * payload, o sea que no le revelamos nada nuevo, y "tu carpeta no es de
   * aqui" es un mensaje que la persona puede entender y un 404 no.
   */
  private async resolveCarpetaDeEsteEspacio(
    folderId: string | null | undefined,
    workspaceId: string,
  ): Promise<string | null> {
    /**
     * `== null` y no `=== null`, y no es estilo.
     *
     * `sanitisePayload` copia **solo las claves que vienen en el payload**, asi
     * que una clave ausente llega aqui como `undefined`. Con un guard estricto,
     * `undefined` pasaba el "no hay carpeta" y se iba a `eq(folders.id,
     * undefined)`, que el driver traduce a `NULL`: la consulta no trae filas y el
     * resultado es `HttpError.notFound('Folder not found')` para una coleccion que
     * no queria estar en ninguna carpeta. Eso es el caso normal, no el exotico, y
     * hacia que **no se pudiera crear ninguna coleccion**.
     *
     * Lo loose blinda a todos los que llamen a este metodo, no solo a los que se
     * acuerden del `?? null`. Es el otro camino por el que vuelve a colarse
     * `undefined`.
     */
    if (folderId == null) return null;

    const carpeta = await syncRepository.findEntity('folder', folderId);
    if (!carpeta || carpeta['deletedAt']) {
      throw HttpError.notFound('Folder not found');
    }
    if (carpeta['workspaceId'] !== workspaceId) {
      throw HttpError.validation('That folder is not in this workspace');
    }
    return carpeta['id'] as string;
  }

  /**
   * La coleccion de un destino, comprobada contra el espacio del payload.
   *
   * `null` cuando no hay coleccion: sin clasificar es un destino valido. La fila
   * y no el id, porque el create necesita leerle el `folderId` para derivarlo.
   *
   * El mismo contrato que `resolveCarpetaDeEsteEspacio`, y por el mismo motivo:
   * el cliente no es una frontera de seguridad, y la FK de `collection_id` se
   * cumple con cualquier coleccion que exista, sea de quien sea.
   */
  private async findColeccionDeEsteEspacio(
    collectionId: string | null | undefined,
    workspaceId: string,
  ): Promise<StoredEntity | null> {
    // Loose por la misma razon que `resolveCarpetaDeEsteEspacio`: una clave
    // ausente en el payload es `undefined`, no `null`.
    if (collectionId == null) return null;

    const coleccion = await syncRepository.findEntity('collection', collectionId);
    if (!coleccion || coleccion['deletedAt']) {
      throw HttpError.notFound('Collection not found');
    }
    if (coleccion['workspaceId'] !== workspaceId) {
      throw HttpError.validation('That collection is not in this workspace');
    }
    return coleccion;
  }

  /** El primer motivo de un `safeParse` fallido, en una linea y en ingles. */
  private primerMotivoDe(error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> }): string {
    const issue = error.issues[0];
    if (!issue) return 'The values sent are not valid';
    const donde = issue.path.length ? `"${issue.path.join('.')}" is not valid: ` : '';
    return `${donde}${issue.message}`.slice(0, 500);
  }

  /**
   * Los bookmarks siguen a su coleccion cuando esta se mueve de carpeta.
   *
   * Se compara la fila aplicada con la que habia, y no el payload: asi cubre
   * los dos caminos que escriben (version al dia y merge) sin razonar dos
   * veces sobre que trajo el cliente. Sin cambio de carpeta no hay nada que
   * hacer, y en conflicto no se aplico nada, asi que tampoco.
   */
  private async seguirCarpetaDeColeccion(
    entity: SyncEntityName,
    antes: StoredEntity,
    despues: StoredEntity,
  ): Promise<void> {
    if (entity !== 'collection') return;
    const carpetaAntes = (antes['folderId'] as string | null) ?? null;
    const carpetaAhora = (despues['folderId'] as string | null) ?? null;
    if (carpetaAntes === carpetaAhora) return;
    await syncRepository.moveBookmarksToFolder(despues.id, carpetaAhora);
  }

  /**
   * Un update que cambia el `workspaceId` de una fila: la mudanza.
   *
   * Se valida **en los dos extremos**. El permiso del origen dice que la fila es tuya
   * (membresia completa: un grant sobre un nodo suelto deja editarlo, no sacarlo del
   * espacio de su dueno), y el del destino dice que puedes dejar algo ahi. Sin el
   * segundo, `workspaceId` seria un campo que el cliente puede poner a cualquier valor.
   *
   * El contenedor (`parentId` de una carpeta, `folderId` del resto) se resuelve contra el
   * **destino** y, si no viene, es la raiz: heredar el del origen dejaria una fila
   * colgando de una carpeta de otro espacio. Un bookmark ademas pierde su coleccion, que
   * tambien es del espacio viejo.
   *
   * Devuelve la operacion reescrita para que los dos caminos de escritura --version al
   * dia y merge-- guarden lo mismo, o `null` si no hay mudanza.
   */
  private async prepararMudanza(
    entity: SyncEntityName,
    existing: StoredEntity,
    operation: SyncOperation,
    userId: string,
  ): Promise<{
    operacion: SyncOperation;
    espacio: string | null;
    /** Columnas que el cliente no puede escribir y la mudanza si: hoy, `ownerId`. */
    extras: Record<string, unknown>;
  } | null> {
    if (!SYNC_MOVABLE_ENTITIES.includes(entity)) return null;

    const limpio = sanitisePayload(entity, operation.payload);
    if (!('workspaceId' in limpio)) return null;

    const destino = limpio['workspaceId'];
    // `null` es "sin asignar" y solo existe para un bookmark.
    const aSinAsignar = destino === null && entity === 'bookmark';
    if (!aSinAsignar && (typeof destino !== 'string' || destino.length === 0)) {
      throw HttpError.validation('A workspaceId is needed to move to');
    }
    const espacioDestino = aSinAsignar ? null : (destino as string);
    const origen = this.workspaceDeLaFila(existing);
    if (espacioDestino === origen) return null;

    if (origen === null) this.assertOwnsUnassigned(existing, userId);
    else await this.assertCanWrite(origen, userId);
    if (espacioDestino !== null) await this.assertCanWrite(espacioDestino, userId);

    const campo = entity === 'folder' ? 'parentId' : 'folderId';
    const contenedor =
      espacioDestino === null
        ? null
        : await this.resolveCarpetaDeEsteEspacio(
            (limpio[campo] as string | null | undefined) ?? null,
            espacioDestino,
          );

    const payload: Record<string, unknown> = {
      ...(operation.payload ?? {}),
      workspaceId: espacioDestino,
      [campo]: contenedor,
    };
    if (entity === 'bookmark') {
      // La coleccion de origen es del espacio viejo y se pierde. Pero quien mueve puede
      // pedir una del **destino** (la hoja de clasificar manda las dos cosas a la vez), y
      // entonces la carpeta sale de ella, como en cualquier otra clasificacion.
      const pedida = (limpio['collectionId'] as string | null | undefined) ?? null;
      if (pedida !== null && espacioDestino !== null) {
        const coleccion = await this.findColeccionDeEsteEspacio(pedida, espacioDestino);
        payload['collectionId'] = pedida;
        payload[campo] = (coleccion?.['folderId'] as string | null) ?? null;
      } else {
        payload['collectionId'] = null;
      }
    }

    // Un enlace sin asignar es de quien lo suelta ahi; en cuanto tiene espacio, la
    // pertenencia vuelve a salir de el. Va en el mismo UPDATE porque el CHECK de la tabla
    // exige una de las dos cosas en cada fila.
    const extras: Record<string, unknown> =
      entity === 'bookmark' ? { ownerId: espacioDestino === null ? userId : null } : {};

    return { operacion: { ...operation, payload }, espacio: espacioDestino, extras };
  }

  /**
   * Lo que arrastra una mudanza ya escrita: una carpeta, todo su subarbol; una
   * coleccion, sus bookmarks. Se compara la fila escrita con la que habia y no el
   * payload, por la misma razon que `seguirCarpetaDeColeccion`: cubre los dos caminos
   * que escriben sin razonar dos veces.
   */
  private async seguirMudanza(
    entity: SyncEntityName,
    antes: StoredEntity,
    despues: StoredEntity,
  ): Promise<void> {
    await this.seguirCarpetaDeColeccion(entity, antes, despues);

    const espacioAhora = this.workspaceDeLaFila(despues);
    if (espacioAhora === null || espacioAhora === this.workspaceDeLaFila(antes)) return;

    if (entity === 'folder') {
      const ids = await syncRepository.carpetaYDescendientes(despues.id);
      await syncRepository.moveFolderContentsToWorkspace(despues.id, ids, espacioAhora);
    } else if (entity === 'collection') {
      await syncRepository.moveCollectionContentsToWorkspace(despues.id, espacioAhora);
    }
  }

  private async apply(operation: SyncOperation, userId: string): Promise<AppliedResult> {
    // Narrowed once: this build stores a subset of the entities in the contract.
    const entity = assertSupportedEntity(operation.entity);
    // The dashboard row is per user and created on first write, so it is
    // handled before the generic "record does not exist" path.
    if (entity === 'dashboard') {
      const limpio = sanitisePayload('dashboard', operation.payload);
      const row = await syncRepository.upsertDashboard(
        userId,
        limpio['layout'] ?? [],
        Number(limpio['pages'] ?? 1),
      );
      return { status: 'applied', version: row.version };
    }

    const existing = await syncRepository.findEntity(entity, operation.entityId);

    // A journal entry belongs to one account. Another account's entry is the same
    // answer as a missing one: a 404, so an id cannot be used to find out which
    // days somebody else has written.
    if (entity === 'journal_entry' && existing !== null && existing['userId'] !== userId) {
      throw HttpError.notFound('Journal entry not found');
    }

    // A create for a day that already has an entry is the retry of the same
    // write, and then it is absorbed. It is not that when the document differs:
    // a phone that wrote the day before it had the other device's entry sends a
    // create that the server would otherwise drop, and the words in it with it.
    // That case is merged as an edit with no common base, so it comes back as a
    // conflict the person can see and choose from.
    const diarioDistinto =
      entity === 'journal_entry' &&
      operation.kind === 'create' &&
      existing !== null &&
      !mismoDocumentoDeDiario(operation, existing);

    /*
      Un vinculo no se absorbe aca, y por eso el `entity !== 'link'`.

      Con el id derivado de la pareja, un create de un par que ya existe
      **siempre** encuentra su fila por id, y absorberlo en este bloque se
      saltaria la rama del vinculo entera: la unificacion del origen, la
      reescritura de la pertenencia y el revive de una lapida. Un vinculo
      repetido se responde desde su rama, que es la unica que sabe que hacer con
      el. Para las demas entidades el bloque sigue igual: un create que llega
      tarde es el reintento de la misma escritura.
    */
    if (operation.kind === 'create' && !diarioDistinto) {
      if (existing && entity !== 'link') {
        // A workspace whose owner membership went missing is a row nobody can
        // reach: every read of it joins on the membership and 404s, every child
        // fails the write check, and retrying the create can never fix it because
        // the retry is absorbed here. That is how a space somebody made on their
        // phone ends up permanently invisible — the client asks for its members
        // and the server says it does not exist, with nothing to recover from.
        //
        // Repaired only when the workspace has no members at all. A workspace that
        // already has owners belongs to them, and a create naming somebody else's
        // workspace is not a way in: the row stays closed, which is why the check
        // is "orphan" and not "the caller is not a member".
        if (entity === 'workspace' && !(await syncRepository.hasAnyMember(operation.entityId))) {
          await syncRepository.addMembership(operation.entityId, userId, 'owner');
        }
        // The client created something that already exists: the row wins and
        // the duplicate create is absorbed. This is the retry case.
        return { status: 'duplicate', version: existing.version };
      }

      const payload = sanitisePayload(entity, operation.payload);
      const rawWorkspaceId = operation.payload?.['workspaceId'];
      const workspaceId = typeof rawWorkspaceId === 'string' ? rawWorkspaceId : '';

      switch (entity) {
        case 'workspace': {
          // Every writable field flows through from the sanitised payload, and
          // only the ones with no default are filled in here, for the same
          // reason the list and the item are built that way.
          const row = await syncRepository.insertEntity('workspace', {
            ...payload,
            id: operation.entityId,
            name: (payload['name'] as string) ?? 'Workspace',
            // Named by hand even though the payload is spread above: the spread
            // carries `icon` whatever the sanitiser made of it, and an explicit
            // `null` is the state the column is nullable for.
            icon: (payload['icon'] as IconRef | null) ?? null,
          });
          // The creator owns what they create.
          await syncRepository.addMembership(row.id, userId, 'owner');
          return { status: 'applied', version: row.version };
        }

        case 'folder': {
          if (workspaceId.length === 0) {
            throw HttpError.validation('A folder needs a workspaceId');
          }
          await this.assertCanWrite(workspaceId, userId, {
            nodeType: 'folder',
            nodeId: operation.entityId,
          });

          const row = await syncRepository.insertEntity('folder', {
            id: operation.entityId,
            workspaceId,
            parentId: (payload['parentId'] as string | null) ?? null,
            name: (payload['name'] as string) ?? 'Folder',
            icon: (payload['icon'] as IconRef | null) ?? null,
            position: (payload['position'] as number) ?? 0,
          });
          return { status: 'applied', version: row.version };
        }

        case 'list': {
          if (workspaceId.length === 0) {
            throw HttpError.validation('A list needs a workspaceId');
          }
          await this.assertCanWrite(workspaceId, userId, {
            nodeType: 'list',
            nodeId: operation.entityId,
          });

          // Every writable field flows through from the sanitised payload, and
          // only the ones with no default are filled in here. Spelling the
          // fields out one by one is how a new field ends up accepted by the
          // validator and then dropped on the floor by the insert, with nothing
          // anywhere saying so.
          const row = await syncRepository.insertEntity('list', {
            ...payload,
            id: operation.entityId,
            workspaceId,
            kind: (payload['kind'] as string) ?? 'tasks',
            title: (payload['title'] as string) ?? 'List',
            position: (payload['position'] as number) ?? 0,
          });
          return { status: 'applied', version: row.version };
        }

        case 'list_item': {
          const rawListId = operation.payload?.['listId'];
          const listId = typeof rawListId === 'string' ? rawListId : '';
          if (listId.length === 0) {
            throw HttpError.validation('An item needs a listId');
          }

          // An item inherits its workspace from the list, and the list is
          // checked for existence first so a dangling item is not created.
          const owner = await syncRepository.findEntity('list', listId);
          if (owner === null || owner['deletedAt']) {
            throw HttpError.notFound('List not found');
          }
          await this.assertCanWrite((owner['workspaceId'] as string | null) ?? null, userId, {
            nodeType: 'list_item',
            nodeId: operation.entityId,
          });

          // The column the item claims is checked against the columns the list
          // has, from the row just read. A task pointing at a state no screen can
          // draw is refused rather than stored: an unknown field is dropped in
          // silence and the push still answers `applied`, and this is the other
          // half of that rule — being writable is not being valid.
          const states = (owner['states'] as BoardStates) ?? [];
          const stateId = (payload['stateId'] as string | null) ?? null;
          if (!isKnownStateId(states, stateId)) {
            throw HttpError.validation('An item needs a state its list has');
          }

          const row = await syncRepository.insertEntity('list_item', {
            ...noteFieldsForWrite('list_item', payload),
            id: operation.entityId,
            listId,
            title: (payload['title'] as string) ?? 'Item',
            position: (payload['position'] as number) ?? 0,
          });
          return { status: 'applied', version: row.version };
        }

        case 'note': {
          // The space comes from the raw payload, not the sanitised one, and it
          // is named rather than spread in. The sanitiser drops `workspaceId`
          // because on an *update* the server owns where a note lives; on a
          // create the client has to say which space the note is for, which is
          // what the `folder` case does above and for the same reason.
          if (workspaceId.length === 0) {
            throw HttpError.validation('A note needs a workspaceId');
          }

          await this.assertCanWrite(workspaceId, userId, {
            nodeType: 'note',
            nodeId: operation.entityId,
          });

          // Validated before it is written, not after: the editor does not
          // sanitise HTML on iOS or Android, and this is the last place the
          // document is ever checked before it reaches a device.
          const document = noteDocumentSchema.parse(payload['document'] ?? '');

          const row = await syncRepository.insertEntity('note', {
            id: operation.entityId,
            workspaceId,
            folderId: (payload['folderId'] as string | null) ?? null,
            title: (payload['title'] as string) ?? 'Note',
            document,
            // Derived here rather than taken from the client, so the body and
            // the text that search matches on cannot drift apart.
            plainText: noteDocumentToPlainText(document),
            tags: Array.isArray(payload['tags']) ? (payload['tags'] as string[]) : [],
            // Named by hand because this `create` does not spread: it is the same
            // one that dropped the icon of a list item once.
            icon: (payload['icon'] as IconRef | null) ?? null,
          });
          return { status: 'applied', version: row.version };
        }

        case 'journal_entry': {
          // The id is checked against the account and the day before anything is
          // written: a client that sends a different id for a day is either broken
          // or trying to write a day that is not the one it named.
          const parsed = journalEntryPayloadSchema.safeParse(operation.payload);
          if (!parsed.success) {
            throw HttpError.validation('A journal entry needs a day and a document');
          }
          if (journalEntryIdFor(userId, parsed.data.day) !== operation.entityId) {
            throw HttpError.validation('The id does not belong to this day');
          }
          const row = await syncRepository.insertEntity('journal_entry', {
            id: operation.entityId,
            userId,
            day: parsed.data.day,
            document: parsed.data.document,
            plainText: noteDocumentToPlainText(parsed.data.document),
          });
          return { status: 'applied', version: row.version };
        }

        case 'collection': {
          // Igual que una carpeta: el espacio viene del payload crudo y se nombra
          // uno por uno en vez de esparcirlo, porque el sanitizador tira
          // `workspaceId` y en un create es el cliente quien dice donde vive.
          if (workspaceId.length === 0) {
            throw HttpError.validation('A collection needs a workspaceId');
          }
          // Sin `target`: la puerta del grant es `resolveTarget`, y su
          // `shareNodeTypeSchema` no acepta `collection` ni `bookmark` todavia.
          // Compartir estas entidades es otra fase; mientras tanto el unico
          // permiso que se consulta es la pertenencia al espacio, que es
          // ademas el unico que puede existir.
          await this.assertCanWrite(workspaceId, userId);

          const folderId = await this.resolveCarpetaDeEsteEspacio(
            (payload['folderId'] as string | null | undefined) ?? null,
            workspaceId,
          );

          // Se valida lo que se va a insertar, no lo que llego. Un nombre que
          // el sanitizador corto a 120 y una posicion que el contrato exige
          // entera son cosas que se pueden comprobar aqui, antes del INSERT,
          // en vez de convertirlas en un error de Postgres.
          const fila = {
            folderId,
            name: (payload['name'] as string) ?? 'Collection',
            description: (payload['description'] as string | null) ?? null,
            emoji: (payload['emoji'] as string | null) ?? null,
            position: (payload['position'] as number) ?? 0,
          };
          const valida = collectionSchema.safeParse({
            ...fila,
            id: operation.entityId,
            workspaceId,
            version: 1,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            role: 'editor',
            shared: false,
          });
          if (!valida.success) {
            throw HttpError.validation(this.primerMotivoDe(valida.error));
          }

          const row = await syncRepository.insertEntity('collection', {
            ...fila,
            id: operation.entityId,
            workspaceId,
          });
          return { status: 'applied', version: row.version };
        }

        case 'bookmark': {
          // `workspaceId: null` es explicito: un enlace sin asignar. Una clave ausente
          // sigue siendo un error, que es lo que decia el contrato antes de esto.
          const sinEspacio = operation.payload?.['workspaceId'] === null;
          if (workspaceId.length === 0 && !sinEspacio) {
            throw HttpError.validation('A bookmark needs a workspaceId');
          }
          // Mismo criterio que la coleccion: sin `target`, porque compartir un enlace no
          // es parte de esta fase.
          if (!sinEspacio) await this.assertCanWrite(workspaceId, userId);

          // El destino se resuelve **antes** de validar nada, y en este orden.
          //
          // La regla de la spec es "si se elige una coleccion, el workspaceId y
          // el folderId salen de la coleccion". Hacerla aqui, en el servidor, es
          // lo que hace que no dependa de que todos los clientes la hagan bien: un
          // cliente que mande `folderId: null` con una coleccion que si tiene
          // carpeta igual termina en la carpeta correcta, en vez de quedar
          // flotando. Y un cliente que mande los tres campos y se equivoque en uno
          // recibe un `rejected` limpio en vez de un bookmark en el espacio
          // ajeno.
          const collectionId = (payload['collectionId'] as string | null | undefined) ?? null;
          const folderIdDelPayload = (payload['folderId'] as string | null | undefined) ?? null;
          let folderId = folderIdDelPayload;

          // Carpeta y coleccion son de un espacio: sin espacio no hay donde buscarlas.
          if (sinEspacio && (collectionId !== null || folderIdDelPayload !== null)) {
            throw HttpError.validation('A link without a space cannot be in a folder or collection');
          }

          if (collectionId !== null) {
            const coleccion = await this.findColeccionDeEsteEspacio(collectionId, workspaceId);
            const carpetaDeLaColeccion = (coleccion?.['folderId'] as string | null) ?? null;

            /*
              Los dos campos tienen que decir lo mismo.

              Aceptarlos y creerse el del cliente deja el bookmark clasificado en
              una coleccion y archivado en una carpeta que no es la de esa
              coleccion: un estado que ninguna pantalla sabe dibujar, y que la
              regla de la spec no contempla porque dice que el destino **sale** de
              la coleccion. Se rechaza con el motivo escrito porque el que se
              equivoco es el cliente y necesita saber cual de los dos.
            */
            if (folderIdDelPayload !== null && folderIdDelPayload !== carpetaDeLaColeccion) {
              throw HttpError.validation(
                'The folder has to be the one that belongs to the collection',
              );
            }
            // Si no vino carpeta --ausente o en null-- la de la coleccion manda.
            // Es lo que hace que la regla no dependa de que todos los clientes la
            // hagan bien: uno que mande `folderId: null` con una coleccion que si
            // tiene carpeta termina igual en la carpeta correcta.
            folderId = carpetaDeLaColeccion;
          }

          folderId = await this.resolveCarpetaDeEsteEspacio(folderId, workspaceId);

          // **El segundo filtro de la URL.** El `refine` del contrato exige
          // http/https, y no basta: en la fase 2 el servidor hace `fetch` de esta
          // URL, y un cliente --un script, una version vieja, el movil propio-- no
          // pasa por el contrato. Un `data:text/plain,...` guardado aqui es el
          // SSRF esperando.
          const url = payload['url'];
          if (!esUrlQueSePuedePedir(url)) {
            throw HttpError.validation('A bookmark URL has to be http or https');
          }

          /*
            Los siete campos del servidor, forzados a sus defaults **sin mirar el
            payload**.

            `document` y `plainText` son lo que hace que la busqueda sea un index
            hit y que se pueda leer sin red; `extractionState`, `extractionError`,
            `siteName`, `description` e `imageUrl` los escribe la extraccion de la
            fase 2. El sanitizador ya los tira, porque no son escribibles, y
            ponerlos aqui deja el invariante explicito en el unico lugar que
            inserta: si manana el allow-list crece por lo que sea, el default de
            aqui sigue siendo el que gana.
          */
          const fila = {
            folderId,
            collectionId,
            url,
            title: (payload['title'] as string) ?? '',
            tags: Array.isArray(payload['tags']) ? (payload['tags'] as string[]) : [],
            position: (payload['position'] as number) ?? 0,
            // El `safeParse` de `bookmarkSchema` de abajo solo valida: su `data`
            // se descarta y se inserta esta `fila`, asi que el default de la
            // columna nunca puede rellenar un valor que el cliente mando. Los dos
            // campos se fijan aca, con la escala del contrato.
            completed: payload['completed'] === true,
            priority: prioridadDelContrato(payload['priority']),
            document: '',
            plainText: '',
            extractionState: 'pending' as const,
            extractionError: null,
            siteName: null,
            description: null,
            imageUrl: null,
          };

          const valida = bookmarkSchema.safeParse({
            ...fila,
            id: operation.entityId,
            workspaceId: sinEspacio ? null : workspaceId,
            version: 1,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            role: 'editor',
            shared: false,
          });
          if (!valida.success) {
            throw HttpError.validation(this.primerMotivoDe(valida.error));
          }

          const row = await syncRepository.insertEntity('bookmark', {
            ...fila,
            id: operation.entityId,
            workspaceId: sinEspacio ? null : workspaceId,
            ownerId: sinEspacio ? userId : null,
          });
          return { status: 'applied', version: row.version };
        }

        /*
          Un vinculo: dos puntas que ya existen, y un espacio que el cliente no
          manda.

          El espacio y el duenio no son escribibles porque no hay una respuesta
          unica para "donde vive esto": vive donde viven las dos cosas que une, si
          es el mismo sitio, y si una de las dos es personal el vinculo tambien lo
          es. Deducirlo aca y no creerle al cliente es lo que hace que la regla no
          dependa de que todos los clientes la hagan bien, y lo que impide que un
          vinculo quede en un espacio del que una de sus puntas no es.
        */
        case 'link': {
          /*
            **Regla 1.** Las dos puntas son del conjunto cerrado, no son la misma
            y el origen es `manual` o `mention`.

            Se valida el reclamo contra `linkClaimSchema` y no campo por campo:
            es el contrato, asi que un tipo nuevo --o un `origin` nuevo-- entra
            solo el dia que el contrato lo acepte, y esta rama no se queda atras
            en silencio.

            Es el reclamo y no el registro entero porque la pertenencia todavia
            no se conoce: el servidor la decide en las reglas 5 y 6, y la fila
            que se inserta abajo ya la lleva resuelta. El contrato completo exige
            exactamente una de `workspaceId` y `ownerId`, y en este punto no hay
            ninguna que poner.
          */
          const valida = linkClaimSchema.safeParse({
            fromType: payload['fromType'],
            fromId: payload['fromId'],
            toType: payload['toType'],
            toId: payload['toId'],
            // Ausente tiene que quedar **ausente** para que el `default` del
            // contrato ponga `manual`; un `undefined` escrito como clave no es lo
            // mismo que no tenerla, y un `null` que llegue del cliente tiene que
            // ser un rechazo y no un default.
            ...(payload['origin'] === undefined ? {} : { origin: payload['origin'] }),
          });
          if (!valida.success) {
            throw HttpError.validation(this.primerMotivoDe(valida.error));
          }
          const enlace = valida.data;

          // **Reglas 2 y 3.** Cada punta se resuelve a su espacio, y una que no
          // existe --o que ya esta borrada-- no se enlaza: la fila apuntaria a
          // algo que el pull ya no trae.
          const desde = await this.resolverPuntaDeVinculo(enlace.fromType, enlace.fromId);
          const hasta = await this.resolverPuntaDeVinculo(enlace.toType, enlace.toId);

          // **Regla 4.** Un vinculo no cruza espacios. Si cruzara, cada uno de los
          // dos espacios tendria una fila que el otro no puede ver y que apunta a
          // algo que no esta ahi: la respuesta a la primera pregunta del spec.
          if (
            desde.workspaceId !== null &&
            hasta.workspaceId !== null &&
            desde.workspaceId !== hasta.workspaceId
          ) {
            throw HttpError.validation('A link cannot cross spaces');
          }

          // **Regla 5.** Si alguna punta es personal --hoy, un bookmark sin
          // espacio-- el vinculo es de quien lo crea, y solo si **todas** las
          // puntas personales son suyas: el id de un bookmark ajeno no es una
          // forma de colgarlo de un vinculo propio. Se comprueban todas y no la
          // primera, porque un vinculo de dos bookmarks personales tiene dos, y
          // con una sola comprobacion el segundo entra sin que nadie lo mire. La
          // pertenencia manda sobre el espacio de la otra punta, porque al reves
          // medio vinculo seria visible para gente que no puede ver el bookmark;
          // y ser personal no exime de poder escribir en la punta que si tiene
          // espacio, que se comprueba unas lineas mas abajo.
          let workspaceDelVinculo: string | null = null;
          let duenioDelVinculo: string | null = null;

          const personales = [desde, hasta].filter((punta) => punta.workspaceId === null);

          if (personales.length > 0) {
            for (const punta of personales) {
              this.assertOwnsUnassigned(punta.row, userId, 'Bookmark');
            }

            /*
              Y **la otra punta tambien**, cuando tiene espacio.

              El spec es explicito: escribir un vinculo exige poder escribir en
              los dos extremos. Sin esta comprobacion la punta personal era una
              puerta: un viewer del espacio enlazaba su bookmark con una nota del
              espacio --mientras la misma persona, con las dos puntas del espacio,
              recibia el 403-- y quien no era miembro alcanzaba con conocer un id.
              No da lectura, pero deja una fila que apunta a algo que esa persona
              no puede tocar, y el grafo se dibuja desde los dos lados.
            */
            for (const punta of [desde, hasta]) {
              if (punta.workspaceId !== null) {
                await this.assertCanWrite(punta.workspaceId, userId);
              }
            }

            duenioDelVinculo = userId;
          } else {
            // **Regla 6.** Las dos en el mismo espacio: el permiso es la
            // pertenencia al espacio, y el vinculo pertenece al espacio y no a una
            // persona. Sin `target`: compartir un vinculo no es parte de esta
            // fase, igual que en la coleccion y en el bookmark.
            const espacio = desde.workspaceId as string;
            await this.assertCanWrite(espacio, userId);
            workspaceDelVinculo = espacio;
          }

          /*
            **Regla 7.** La identidad de un vinculo es la pareja, no la fila.

            Se busca la clave antes de insertar y no por id: `pair_key` es la
            columna unica, y una fila escrita antes de que el id se derivara del
            par conserva el id que le toco. Tres finales y no dos:

            - existe y esta viva: la operacion se responde con su version y no se
              escribe nada --salvo que la pertenencia haya cambiado, que se
              reescribe--. Un bump porque si le diria a cada dispositivo que el
              vinculo cambio cuando es el mismo.
            - existe con lapida: se revive. **Insertar no es una opcion**,
              `links_pair_key_idx` es unico sobre las lapidas tambien.
            - no existe: se inserta. Si otro dispositivo la inserto entre la
              busqueda y el INSERT, `links_pair_key_idx` lo dice, la fila se relee
              y la operacion sigue por el final que le toque: viva, o con lapida.

            La pertenencia --`workspaceId` y `ownerId`-- no la decide la fila,
            la deciden las puntas, y se reescribe en los dos finales que escriben:
            la fila revivida y la que ya estaba viva. Una punta que se muda deja
            la fila en el espacio viejo apuntando a algo que sus miembros ya no
            pueden ver, y en el peor caso les enseña el id y el tipo de algo
            privado.

            El `origin` no se copia de la fila vieja ni de la operacion: se
            **unifica** con `manual` como ganador, y eso vale para los dos
            finales. `mention` se puede volver a derivar de la nota y `manual` no
            se reconstruye de nada; si el revive o el reenlace dejaran el origen
            de la fila guardada cuando la operacion viene a mano, un vinculo
            mencionado que se borra y se crea a mano quedaria marcado como
            derivable, y la reconciliacion de la etapa 2 lo borraria. Al reves no:
            una mencion que pasa por un vinculo manual no lo degrada.
          */
          const pairKey = pairKeyOf(
            enlace.fromType,
            enlace.fromId,
            enlace.toType,
            enlace.toId,
          );

          /*
            **Regla 7, primera mitad.** El id tambien sale de la pareja.

            La identidad de un vinculo es la clave, y el id tiene que decir lo
            mismo: dos dispositivos que crean el par sin haberse visto fabrican el
            mismo id, y el segundo create se responde en vez de dejar una fila
            fantasma en la cache del primero. Un id distinto no es un error de
            estilo, es una fila que el pull nunca llena.

            Va antes de buscar la fila existente: un id que no corresponde al par
            no tiene nada que buscar, y responderlo con la fila que gano seria
            aceptar un reclamo que no es el suyo.
          */
          if (operation.entityId !== linkIdFor(pairKey)) {
            throw HttpError.validation("A link's id is derived from its pair");
          }

          let yaExiste = await syncRepository.findLinkByPairKey(pairKey);

          if (!yaExiste) {
            try {
              const row = await syncRepository.insertEntity('link', {
                id: operation.entityId,
                workspaceId: workspaceDelVinculo,
                ownerId: duenioDelVinculo,
                fromType: enlace.fromType,
                fromId: enlace.fromId,
                toType: enlace.toType,
                toId: enlace.toId,
                origin: enlace.origin,
                pairKey,
              });
              return { status: 'applied', version: row.version };
            } catch (error) {
              /*
                La carrera de dos dispositivos que crean la misma pareja a la vez:
                los dos buscaron la clave, ninguno la encontro, y el segundo choca
                contra `links_pair_key_idx`. Antes la respuesta era `rejected` y el
                cliente perdia la operacion de un vinculo que **si existe**.

                La fila que gano no se responde a ciegas: se relee y se cae en el
                mismo manejo que si hubiera estado desde el principio. Si la que
                gano esta en lapida, este reenlace la revive; si su pertenencia se
                movio, se reescribe; y si es `mention` y el reclamo es `manual`, el
                origen se unifica a `manual`. Responder con su version sin mirarla
                dejaba las tres cosas sin hacer: un reenlace que se pierde, una
                fila en el espacio viejo y un vinculo manual que la etapa 2
                volveria a borrar. Cualquier otra violacion sigue subiendo, porque
                solo el 23505 llega hasta aca.
              */
              if (postgresCode(error) !== '23505') throw error;

              yaExiste = await syncRepository.findLinkByPairKey(pairKey);
              if (!yaExiste) throw error;
            }
          }

          const espacioActual = (yaExiste['workspaceId'] as string | null) ?? null;
          const duenioActual = (yaExiste['ownerId'] as string | null) ?? null;
          const mismaPertenencia =
            espacioActual === workspaceDelVinculo && duenioActual === duenioDelVinculo;
          const origen =
            yaExiste['origin'] === 'manual' || enlace.origin === 'manual'
              ? 'manual'
              : 'mention';

          if (yaExiste['deletedAt']) {
            const row = await syncRepository.updateEntity('link', yaExiste.id, {
              deletedAt: null,
              workspaceId: workspaceDelVinculo,
              ownerId: duenioDelVinculo,
              origin: origen,
            });
            return { status: 'applied', version: row.version };
          }

          /*
            Una pareja que nunca se borro tambien puede haber cambiado de
            pertenencia o de origen: reenlazar es la operacion normal --el chip
            de una nota, el boton del panel--, y una punta se puede haber mudado
            desde que se enlazo.

            Solo se escribe cuando algo no coincide. Cuando coincide, la
            respuesta es la de siempre: `applied` con la version de la fila y
            sin escribir, porque reenlazar lo mismo no puede contarles a todos
            los dispositivos que el vinculo cambio.
          */
          if (mismaPertenencia && yaExiste['origin'] === origen) {
            return { status: 'applied', version: yaExiste.version };
          }

          const row = await syncRepository.updateEntity('link', yaExiste.id, {
            workspaceId: workspaceDelVinculo,
            ownerId: duenioDelVinculo,
            origin: origen,
          });
          return { status: 'applied', version: row.version };
        }

        default:
          throw HttpError.validation(`The entity "${entity}" cannot be created`);
      }
    }

    /*
      Borrar un vinculo que no existe es `applied`, y no `rejected`.

      **Un delete es una declaracion de intencion y no una precondicion.** Lo que
      afirma es "esto no tiene que estar"; si la fila no esta, la intencion ya se
      cumple. La primera version contestaba `rejected` "record no longer exists"
      y eso rompia un caso real: el dispositivo retira su `create` cuando el
      vinculo se deshace, pero la operacion ya pudo salir, y entonces el alta se
      aplica aqui y la baja llega despues. Con la baja idempotente, el cliente
      manda las dos sin tener que saber cual gano: si el alta nunca llego, la
      baja es un no-op; si llego, es la lapida que el pull siguiente propaga.

      Lo que **no** se salta es el permiso. Una fila que existe sigue pasando por
      la rama del `delete` de abajo --`assertCanWrite` en el espacio, el duenio
      cuando es personal-- y por eso este atajo solo cubre el hueco: no hay fila
      que pertenezca a nadie, y no hay nada que un miembro pueda destruir.
    */
    if (!existing) {
      if (entity === 'link' && operation.kind === 'delete') {
        return { status: 'applied', version: null };
      }
      return {
        status: 'rejected',
        version: null,
        error: 'The record no longer exists',
      };
    }

    if (existing.deletedAt) {
      return {
        status: 'rejected',
        version: existing.version,
        error: 'The record has been deleted',
      };
    }

    if (operation.kind === 'delete') {
      /*
       * **Ownership**, and not write access.
       *
       * `assertCanWrite` is the wrong gate here and it was a hole with data loss
       * behind it: a tombstone is global. Somebody lent a note as `editor` — which
       * the share menu offers, and which the badge calls "Puedes editarlo" — could
       * delete it, and the delete applied to the **owner's** note. Verified: the
       * owner's copy came back with `deletedAt` set, from a `status: "applied"`.
       *
       * The two are not on a scale. Editing somebody's list is the thing the role
       * means and it is useful. Deleting it is not editing: it takes it away from the
       * person who wrote it, in every space they have, on every device, and nobody
       * granted that by picking "editor".
       *
       * A `viewer` was already stopped — `acceso === 'view'` throws. That left exactly
       * one hole and it was the widest one, because the person with an editor role is
       * the one the product actively invites to have.
       */
      if (entity === 'workspace') {
        await this.assertCanDelete(operation.entityId, userId);
      } else if (entity === 'folder' || entity === 'list') {
        await this.assertCanDelete((existing['workspaceId'] as string | null) ?? null, userId);
      } else if (entity === 'list_item') {
        await this.assertCanDelete(await this.workspaceOfListItem(existing, userId), userId);
      } else if (entity === 'note') {
        await this.assertCanDelete(this.workspaceDeLaFila(existing), userId);
      } else if (entity === 'bookmark' && this.workspaceDeLaFila(existing) === null) {
        this.assertOwnsUnassigned(existing, userId);
      } else if (entity === 'collection' || entity === 'bookmark') {
        // Las dos tienen su propia `workspace_id`, igual que una nota: no hace
        // falta cruzarlas con nada para saber de quien son. Sin esta rama un
        // delete de cualquiera de las dos se aplicaria sin comprobar nada.
        await this.assertCanDelete(this.workspaceDeLaFila(existing), userId);
      } else if (entity === 'link') {
        /*
          Un vinculo se borra con `assertCanWrite`, y es la unica entidad de esta
          cadena que lo hace.

          No es un descuido. Para el resto el criterio es la **propiedad**,
          porque una lapida es global y el editor no fue invitado a destruir lo
          que es de otro. Un vinculo es lo unico de la lista que se puede volver a
          derivar: la identidad es la pareja, asi que borrarlo y crearlo otra vez
          deja **la misma fila**, con la misma clave, y no hay contenido que
          recuperar. Negarle al editor el vinculo que si puede crear seria una
          asimetria sin motivo.

          Lo que si importa es que un miembro cualquiera no pueda tumbar el
          vinculo personal de otra persona --lo vio en su pull y tiene el id--, y
          por eso el caso sin espacio sigue siendo del duenio.
        */
        if (this.workspaceDeLaFila(existing) === null) {
          this.assertOwnsUnassigned(existing, userId, 'Link');
        } else {
          await this.assertCanWrite(this.workspaceDeLaFila(existing), userId);
        }
      }

      const row = await syncRepository.updateEntity(entity, operation.entityId, {}, {
        tombstone: true,
      });
      // Una carpeta se borra con todo lo que hay dentro, no se vacia: el cliente
      // avisa antes con el recuento. Sin esto, sus listas y enlaces quedan vivos
      // apuntando a una carpeta que ya no existe.
      if (entity === 'folder') {
        const dentro = await syncRepository.carpetaYDescendientes(operation.entityId);
        await syncRepository.tombstoneFolderContents(operation.entityId, dentro);
      }
      return { status: 'applied', version: row.version };
    }

    // update
    /**
     * La operacion tal cual se va a escribir, y las entidades nuevas pueden
     * necesitar corregirla antes: un cambio de coleccion tiene que mover la
     * carpeta con ella, y eso no cabe en el payload que mando el cliente. Se
     * reescribe la operacion y no el `updateEntity` para que los dos caminos de
     * abajo --la coincidencia de version y el merge-- escriban lo mismo.
     */
    let operacion: SyncOperation = operation;

    const mudanza = await this.prepararMudanza(entity, existing, operation, userId);
    if (mudanza) operacion = mudanza.operacion;

    if (entity === 'workspace') {
      await this.assertCanWrite(operation.entityId, userId);
    } else if (entity === 'folder' || entity === 'list') {
      await this.assertCanWrite((existing['workspaceId'] as string | null) ?? null, userId, {
        nodeType: entity,
        nodeId: operation.entityId,
      });
    } else if (entity === 'list_item') {
      const list = await this.listOfItem(existing);
      await this.assertCanWrite((list?.['workspaceId'] as string | null) ?? null, userId, {
        nodeType: 'list_item',
        nodeId: operation.entityId,
      });

      // The state is read from the sanitised payload and not from the raw one,
      // because the raw one carries keys that are never written and this has to
      // look at the same keys that are. Sanitising twice is also how the two
      // answers to "what does this payload say" drift apart.
      const limpio = sanitisePayload('list_item', operation.payload);
      // And only when the payload carries a state at all. An item can be left
      // pointing at a column another device deleted, and from then on every edit
      // to it — a title, an icon, its position — is one that does not mention the
      // column. Checking the stored value would make such an item uneditable, and
      // the only write that could rescue it is the write being refused.
      if ('stateId' in limpio) {
        const states = (list?.['states'] as BoardStates) ?? [];
        if (!isKnownStateId(states, (limpio['stateId'] as string | null) ?? null)) {
          throw HttpError.validation('An item needs a state its list has');
        }
      }
    } else if (entity === 'note') {
      await this.assertCanWrite(this.workspaceDeLaFila(existing), userId, {
        nodeType: 'note',
        nodeId: operation.entityId,
      });
    } else if (entity === 'collection' || entity === 'bookmark') {
      // Sin `target`: la puerta del grant no los conoce todavia.
      if (entity === 'bookmark' && this.workspaceDeLaFila(existing) === null) {
        this.assertOwnsUnassigned(existing, userId);
      } else {
        await this.assertCanWrite(this.workspaceDeLaFila(existing), userId);
      }

      const destino = sanitisePayload(entity, operacion.payload);

      /*
        La URL se filtra tambien en un update, y no solo en el create.

        Filtrarla solo al crear deja la defensa a medias: un cliente que no
        valida --un script, una version vieja-- manda `data:text/html,...` en un
        update y la fila lo acepta igual, porque el sanitizador solo recorta
        espacios. El `refine` del contrato corre antes de la red, no de esta
        escritura, asi que el filtro del servidor tiene que estar en **los dos**
        caminos que escriben la columna.
      */
      if (entity === 'bookmark' && destino['url'] !== undefined) {
        if (!esUrlQueSePuedePedir(destino['url'])) {
          throw HttpError.validation('A bookmark URL has to be http or https');
        }
      }

      /*
        El destino se comprueba tambien aqui, y no solo en el create.

        La regla 8 de AGENTS.md dice que cualquier `folderId` o `collectionId` se
        verifica contra el workspace, y sin esto un update es un agujero igual de
        grande que el create: la FK se cumple porque la carpeta existe, y el
        bookmark queda colgando de una carpeta de otro espacio.
      */
      const workspaceDeLaFila = mudanza?.espacio ?? this.workspaceDeLaFila(existing);
      if (workspaceDeLaFila !== null) {
        const coleccion = await this.findColeccionDeEsteEspacio(
          (destino['collectionId'] as string | null | undefined) ?? null,
          workspaceDeLaFila,
        );
        await this.resolveCarpetaDeEsteEspacio(
          (destino['folderId'] as string | null | undefined) ?? null,
          workspaceDeLaFila,
        );

        if (entity === 'bookmark' && 'collectionId' in destino) {
          /*
            La invariante que create establece tiene que sobrevivir a la primera
            edicion.

            Antes, un update que mandaba solo `collectionId` dejaba el `folderId`
            viejo, que ya no era el de la coleccion nueva: la regla de la spec
            era cierta al crear y falsa a partir de la primera edicion. Y uno
            que mandara los dos con valores distintos se guardaba clasificado en
            una coleccion y archivado en una carpeta que no era de esa coleccion.

            Las formas, entonces:
            - clasificar sin `folderId`: la carpeta se deriva de la coleccion.
            - los dos de acuerdo: se acepta tal cual.
            - los dos en discrepancia: 422 con el motivo, porque el que se
              equivoco es el cliente y necesita saber cual de los dos.
            - desempaquetar (`collectionId` en null) sin `folderId`: la carpeta
              actual se conserva y no se toca nada. Sin clasificar, la carpeta
              la elige la persona, y un update que no la trae no tiene por que
              pisarla. Solo un `folderId` explicito --incluido null-- usa el
              valor traido, porque ese si es una decision.
          */
          const clasifica = (destino['collectionId'] as string | null) !== null;
          if (clasifica) {
            const carpetaDeLaColeccion = (coleccion?.['folderId'] as string | null) ?? null;
            const carpetaDelPayload = (destino['folderId'] as string | null | undefined) ?? null;
            const claveFolderId = Object.prototype.hasOwnProperty.call(destino, 'folderId');

            if (claveFolderId && carpetaDelPayload !== carpetaDeLaColeccion) {
              throw HttpError.validation(
                'The folder has to be the one that belongs to the collection',
              );
            }

            if (!claveFolderId) {
              operacion = {
                ...operation,
                payload: { ...(operation.payload ?? {}), folderId: carpetaDeLaColeccion },
              };
            }
          }
        }

        /*
          Un update que trae solo `folderId` tambien puede romper la
          invariante, y este es el camino por el que entra: `updateBookmarkAction`
          acepta `folderId` suelto, asi que un bookmark clasificado en A (carpeta
          F1) que recibe `{ folderId: F2 }` quedaba clasificado en A y archivado
          en F2. Se compara contra la carpeta de la coleccion actual de la fila:
          si discrepa, 422 con el motivo. Si coincide o la fila no tiene
          coleccion, pasa como hoy.
        */
        if (entity === 'bookmark' && !('collectionId' in destino) && 'folderId' in destino) {
          const actual = (existing['collectionId'] as string | null) ?? null;
          if (actual !== null) {
            const coleccionActual = await syncRepository.findEntity('collection', actual);
            if (coleccionActual !== null) {
              const carpetaDeLaColeccion = (coleccionActual['folderId'] as string | null) ?? null;
              const carpetaDelPayload =
                (destino['folderId'] as string | null | undefined) ?? null;
              if (carpetaDelPayload !== carpetaDeLaColeccion) {
                throw HttpError.validation(
                  'The folder has to be the one that belongs to the collection',
                );
              }
            }
          }
        }
      }
    } else if (entity === 'link') {
      /*
        El permiso de un update es el del create: el espacio, o el duenio si el
        vinculo es personal. Un miembro cualquiera del espacio no edita el vinculo
        personal de otra persona ni con el id en la mano.
      */
      if (this.workspaceDeLaFila(existing) === null) {
        this.assertOwnsUnassigned(existing, userId, 'Link');
      } else {
        await this.assertCanWrite(this.workspaceDeLaFila(existing), userId);
      }

      /*
        Las puntas no se mueven, y el origen si.

        `pair_key` la calcula el servidor y el indice unico la protege. Un update
        que cambiara `fromId` dejaria la clave diciendo el par viejo: el indice
        seguiria impidiendo la pareja anterior y no la nueva, que es justo lo que
        la clave existe para impedir, y dos filas del mismo par entrarian por las
        dos direcciones. Un vinculo no se mueve --se borra y se hace otro, que
        revivir deja la misma fila--; lo unico que un update tiene para tocar es
        `origin`, que es lo que la reconciliacion de la etapa 2 necesita.
      */
      const destino = sanitisePayload('link', operacion.payload);

      /*
        La pertenencia no la escribe el cliente: se deriva de las puntas. El
        sanitizador descarta `workspaceId` y `ownerId` en silencio, y eso solo no
        alcanza mientras la operacion responda `applied`: el cliente cree que
        movio el vinculo y lo vuelve a mandar. Un rechazo con motivo es la unica
        respuesta que no deja esa creencia.
      */
      for (const campo of ['workspaceId', 'ownerId'] as const) {
        if (operacion.payload?.[campo] === undefined) continue;
        throw HttpError.validation(
          'A link lives where its ends live: its workspace and owner cannot be set',
        );
      }

      for (const punta of ['fromType', 'fromId', 'toType', 'toId'] as const) {
        if (!(punta in destino)) continue;
        if (destino[punta] !== existing[punta]) {
          throw HttpError.validation('The two ends of a link cannot change: make another link');
        }
      }

      // El tipo cerrado del sanitizador no puede comprobarlo --no conoce el
      // enum--, y esta es la unica escritura de `origin` que no pasa por
      // `linkSchema`. Un origen que no es ninguno de los dos haria que la fila no
      // fuera ni manual ni derivable, y que la reconciliacion no la mirara nunca.
      if (
        'origin' in destino &&
        destino['origin'] !== 'manual' &&
        destino['origin'] !== 'mention'
      ) {
        throw HttpError.validation('A link origin is either manual or mention');
      }
    }

    if (operacion.baseVersion === existing.version) {
      const row = await syncRepository.updateEntity(entity, operacion.entityId, {
        ...noteFieldsForWrite(entity, sanitisePayload(entity, operacion.payload)),
        ...(mudanza?.extras ?? {}),
      });
      await this.seguirMudanza(entity, existing, row);
      return { status: 'applied', version: row.version };
    }

    const { values, conflictingFields } = merge(operacion, existing);

    if (conflictingFields.length === 0) {
      if (Object.keys(values).length === 0) {
        // Nothing to write: every field the client sent is already the server's
        // value. Bumping the version anyway would tell every other device the
        // note changed when it did not, and each of them would re-render and
        // re-cache a document they already had. A save that changes nothing is
        // answered, not performed.
        return { status: 'applied', version: existing.version };
      }
      // The client had stale data but touched nothing that changed: a safe merge.
      const row = await syncRepository.updateEntity(entity, operation.entityId, {
        ...noteFieldsForWrite(entity, values),
        ...(mudanza?.extras ?? {}),
      });
      await this.seguirMudanza(entity, existing, row);
      return { status: 'applied', version: row.version };
    }

    const conflict: Omit<SyncConflict, 'id'> = {
      entity: operation.entity,
      entityId: operation.entityId,
      workspaceId: (existing['workspaceId'] as string | null) ?? null,
      baseVersion: operation.baseVersion,
      serverVersion: existing.version,
      serverRecord: existing as Record<string, unknown>,
      clientRecord: values,
      conflictingFields,
      status: 'pending',
      detectedAt: new Date().toISOString(),
      resolvedAt: null,
    };

    await this.storeConflict(conflict, userId);
    logger.info(
      { entity, entityId: operation.entityId, fields: conflictingFields },
      'sync conflict stored for review',
    );

    return {
      status: 'conflict',
      version: existing.version,
      error: `Conflicting fields: ${conflictingFields.join(', ')}`,
    };
  }

  private async storeConflict(
    conflict: Omit<SyncConflict, 'id'>,
    userId: string,
  ): Promise<void> {
    const { db } = await getDatabase();

    await db
      .insert(syncConflicts)
      .values({
        userId,
        entity: assertSupportedEntity(conflict.entity),
        entityId: conflict.entityId,
        workspaceId: conflict.workspaceId,
        baseVersion: conflict.baseVersion,
        serverVersion: conflict.serverVersion,
        serverRecord: conflict.serverRecord,
        clientRecord: conflict.clientRecord,
        conflictingFields: conflict.conflictingFields,
        status: conflict.status,
        detectedAt: new Date(conflict.detectedAt),
        resolvedAt: null,
      })
      .onConflictDoNothing();
  }

  /**
   * Applies a batch, one operation at a time and each one on its own terms.
   *
   * A push is everything a person wrote while offline, and the batch is
   * validated here rather than at the door: one operation the server cannot
   * read comes back as `rejected` with the reason, and the other hundred are
   * applied. Rejecting the whole batch for one bad operation left the outbox
   * unable to drain, and the app silent, because a client that retries a
   * rejected batch gets the same rejection forever.
   */
  async push(
    _envelope: { deviceId: string; lastPulledAt: string | null },
    userId: string,
    rawOperations: unknown[],
  ): Promise<SyncPushResponse> {
    const results: SyncOperationResult[] = [];

    for (const raw of rawOperations) {
      const parsed = syncOperationSchema.safeParse(raw);

      if (!parsed.success) {
        // The id is the one thing the result cannot do without, and an
        // operation with no usable id has no id at all: the zero uuid is the
        // one the schema itself accepts as "nothing".
        const operationId = readUuid(raw) ?? UNKNOWN_OPERATION_ID;
        const issues = parsed.error.issues.slice(0, 3);
        logger.warn({ issues }, 'sync operation is not valid');

        /*
         * What the client actually sent, in the message.
         *
         * The `entity` field of the result is part of the contract and has to be
         * one the server knows, so an unrecognised name cannot be echoed back
         * there — `dashboard` stands in. It used to stand in *silently*, and that
         * is a trap rather than a fallback: sending `item` where the server knows
         * `list_item` comes back as fifteen rejections of the **dashboard**, and
         * whoever reads that goes to the panel to look for a bug that is in the
         * items. Two things go in the message instead, because both are what the
         * reader needs: the name that arrived, and the first of the validator's
         * own complaints, which is the actual reason.
         */
        const sent = (raw as Record<string, unknown> | null)?.['entity'];
        const from = typeof sent === 'string' ? ` (llega como "${sent}")` : '';
        const why = issues
          .map((issue) =>
            issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
          )
          .join('; ');

        results.push({
          operationId,
          status: 'rejected',
          // The contract has no room for a name it does not know, so the field says
          // the nearest thing it can and the message below says the truth.
          entity: readEntity(raw) ?? 'dashboard',
          entityId: readUuid(raw, 'entityId') ?? UNKNOWN_OPERATION_ID,
          version: null,
          error: `The operation is not valid and was not applied${from}${why ? `: ${why}` : ''}`.slice(0, 500),
        });
        continue;
      }

      const operation = parsed.data;
      try {
        const seen = await syncRepository.findOperation(operation.operationId);
        if (seen) {
          // Idempotent replay: answer with what happened the first time.
          results.push({
            operationId: operation.operationId,
            status: 'duplicate',
            entity: operation.entity,
            entityId: operation.entityId,
            version: seen.resultVersion,
            error: null,
          });
          continue;
        }

        const applied = await this.apply(operation, userId);

        await syncRepository.recordOperation({
          operationId: operation.operationId,
          userId,
          entity: assertSupportedEntity(operation.entity),
          entityId: operation.entityId,
          status: applied.status,
          resultVersion: applied.version,
        });

        results.push({
          operationId: operation.operationId,
          status: applied.status,
          entity: operation.entity,
          entityId: operation.entityId,
          version: applied.version,
          error: applied.error ?? null,
        });
      } catch (error) {
        const message = describeFailure(error);
        logger.warn({ err: error, operationId: operation.operationId }, 'sync operation failed');

        results.push({
          operationId: operation.operationId,
          status: 'rejected',
          entity: operation.entity,
          entityId: operation.entityId,
          version: null,
          error: message,
        });
      }
    }

    return { results, serverTime: new Date().toISOString() };
  }

  async pull(input: SyncPullRequest, userId: string, deviceId: string): Promise<SyncPullResponse> {
    const { changes, nextCursor, hasMore } = await syncRepository.changesSince({
      userId,
      cursor: input.cursor,
      limit: input.limit,
    });

    await syncRepository.saveCursor(userId, deviceId, nextCursor);

    return { changes, nextCursor, hasMore, serverTime: new Date().toISOString() };
  }

  async listConflicts(userId: string): Promise<SyncConflict[]> {
    const { db } = await getDatabase();

    const rows = await db
      .select()
      .from(syncConflicts)
      .where(and(eq(syncConflicts.userId, userId), eq(syncConflicts.status, 'pending')))
      .orderBy(syncConflicts.detectedAt);

    return rows.map((row) => ({
      id: row.id,
      entity: row.entity,
      entityId: row.entityId,
      workspaceId: row.workspaceId,
      baseVersion: row.baseVersion,
      serverVersion: row.serverVersion,
      serverRecord: row.serverRecord,
      clientRecord: row.clientRecord,
      conflictingFields: row.conflictingFields,
      status: 'pending',
      detectedAt: row.detectedAt.toISOString(),
      resolvedAt: null,
    }));
  }
}

export const syncService = new SyncService();
