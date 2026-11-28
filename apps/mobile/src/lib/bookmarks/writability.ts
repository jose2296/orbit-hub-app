import type { Bookmark } from "@orbit-hub/contracts";

/**
 * Si este enlace se puede escribir, y **la unica respuesta a esa pregunta**.
 *
 * ------------------------------------------------------------------
 * POR QUE HACE FALTA UNA FUNCION Y NO TRES CONDICIONES
 * ------------------------------------------------------------------
 *
 * Porque la misma pregunta la hacen cuatro sitios: las dos pantallas que
 * dibujan la fila, el lector y el registro de menus. Escrita cuatro veces, una
 * de ellas se olvida —y fue justo lo que paso: la prioridad se cerro al viewer
 * y las dos casillas de estado no—, y el sintoma es el peor de todos: el
 * control se mueve, la escritura se encola y el servidor la rechaza con un 403
 * que nadie ve hasta la sincronizacion.
 *
 * ------------------------------------------------------------------
 * POR QUE UN VIEWER Y NO SOLO EL ROL
 * ------------------------------------------------------------------
 *
 * Porque `role` es lo que el servidor comprueba (`role !== "viewer"`) y `shared`
 * es lo que dice que el nodo es de otra persona: la regla es la de `move`, que
 * no ofrece sacar de su espacio algo que no es tuyo. Un enlace compartido
 * conmigo se lee, pero no se reordena ni se le cambia la urgencia.
 *
 * ------------------------------------------------------------------
 * Y POR QUE UN ENLACE SIN ESPACIO SE ESCRIBE AUNQUE DIGA `viewer`
 * ------------------------------------------------------------------
 *
 * Porque ese `viewer` no es un permiso, es un campo que el servidor no puede
 * calcular: `accessOf` necesita una membresia que leer y un bookmark sin
 * `workspaceId` no tiene ninguna. Lo que si hay es un `ownerId`, el pull filtra
 * por el y el push lo comprueba con `assertOwnsUnassigned`, asi que el enlace
 * solo llega al aparato de su dueno. Leer ese rol como "solo lectura" dejaba el
 * control sin dibujar justo en "sin clasificar", que es donde viven estos
 * enlaces, y la escritura que la pantalla no ofrecia era una que el servidor
 * aceptaba.
 */
export function puedeEscribir(
  bookmark: Pick<Bookmark, "role" | "shared" | "workspaceId">,
): boolean {
  if (bookmark.workspaceId === null) return true;
  return !bookmark.shared && bookmark.role !== "viewer";
}
