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
 * POR QUE UN ENLACE PERSONAL NO ES UN CASO ESPECIAL
 * ------------------------------------------------------------------
 *
 * Porque no hace falta: el pull ya lo proyecta como `owner`. En
 * `sync-repository.ts`, cuando `workspaceId` es `null`, la fila sale con
 * `role: "owner"` y `shared: false` —no hay membresia que calcular y el enlace
 * solo llega al aparato de su dueno—, y el push lo autoriza con
 * `assertOwnsUnassigned`. Asi que esta funcion ya lo daba por escribible, y un
 * `if (workspaceId === null)` aqui seria una segunda respuesta a una pregunta
 * que la proyeccion contesta sola.
 *
 * Lo que faltaba era otra cosa: una pantalla que no pasaba `onToggleDone` a la
 * fila, y sin esa prop no se dibuja el control. La regla no dibuja nada; quien
 * monta la fila decide si la ofrece.
 */
export function puedeEscribir(bookmark: Pick<Bookmark, "role" | "shared">): boolean {
  return !bookmark.shared && bookmark.role !== "viewer";
}
