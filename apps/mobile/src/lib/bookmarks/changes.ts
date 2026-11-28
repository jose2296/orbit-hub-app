import type { Priority } from "@orbit-hub/contracts";

/**
 * Los campos de un bookmark que el cliente puede cambiar.
 *
 * Vive en un modulo propio y no en `actions.ts`, y la razon es de peso: `actions.ts`
 * importa el motor offline, que arrastra `expo-sqlite` y `expo-crypto`. Un test que
 * quiera comprobar este mapa de claves tendria que suplir medio runtime antes de
 * llegar a la primera linea util. Aqui no hay imports de ejecucion: solo un tipo.
 *
 * `actions.ts` re-exporta el tipo, asi que ningun llamador cambia.
 */
export interface BookmarkChanges {
  url?: string;
  title?: string;
  /**
   * El espacio, y **por que no estaba**.
   *
   * "Igual que una nota" era la razon que daba `assign-sheet.tsx` para no
   * ofrecerlo: una nota no se mueve de espacio, asi que un bookmark tampoco. Pero
   * un bookmark sin clasificar si necesita moverse —el pedido era literal, "deberia
   * poder moverlo luego a otro sitio si esta sin clasificar"— y el motivo real era
   * que el contrato de cambios no tenia el campo, no que no se pudiera.
   *
   * `null` lo deja **sin asignar**: sin espacio, y solo de quien lo guardo
   * (`bookmarkSchema.workspaceId` es nullable desde que existe ese estado).
   */
  workspaceId?: string | null;
  folderId?: string | null;
  collectionId?: string | null;
  tags?: string[];
  /** "Ya lo lei": el estado de lectura del enlace, no si se guardo. */
  completed?: boolean;
  /** La misma escala que una tarea: `none`, `low`, `medium`, `high`. */
  priority?: Priority;
}

/**
 * El payload de un update, con **solo** los campos que vienen definidos.
 *
 * Un `cambiosDeBookmark({})` es `{}` y no un objeto con todos los campos en
 * `undefined`: `localUpdate` escribe lo que recibe, y un campo ausente tiene que
 * significar "no lo toques", no "ponlo a undefined".
 */
export function cambiosDeBookmark(input: BookmarkChanges): Record<string, unknown> {
  const cambios: Record<string, unknown> = {};
  if (input.url !== undefined) cambios["url"] = input.url;
  if (input.title !== undefined) cambios["title"] = input.title;
  if (input.workspaceId !== undefined) cambios["workspaceId"] = input.workspaceId;
  if (input.folderId !== undefined) cambios["folderId"] = input.folderId;
  if (input.collectionId !== undefined) cambios["collectionId"] = input.collectionId;
  if (input.tags !== undefined) cambios["tags"] = input.tags;
  if (input.completed !== undefined) cambios["completed"] = input.completed;
  if (input.priority !== undefined) cambios["priority"] = input.priority;
  return cambios;
}
