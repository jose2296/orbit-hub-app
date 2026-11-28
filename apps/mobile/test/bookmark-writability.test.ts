import { describe, expect, it } from "vitest";

import { puedeEscribir } from "../src/lib/bookmarks/writability";

/**
 * La regla unica de escritura de un enlace.
 *
 * Se prueba sola porque cuatro sitios la usan —la lista, la coleccion, el lector
 * y el registro de menus— y la que se olvida no falla al pulsar: falla al
 * sincronizar, con un 403 que nadie ve.
 */
describe("puedeEscribir", () => {
  it("un dueno y un editor escriben su enlace", () => {
    expect(puedeEscribir({ role: "owner", shared: false })).toBe(true);
    expect(puedeEscribir({ role: "editor", shared: false })).toBe(true);
  });

  it("un bookmark personal llega del pull como owner, y por eso se escribe", () => {
    /*
      ------------------------------------------------------------------
      LO QUE LLEGA, NO LO QUE SE ADIVINA
      ------------------------------------------------------------------

      Un enlace sin espacio no se proyecta como `viewer`: en
      `sync-repository.ts`, la rama de `workspaceId === null` del pull responde
      `role: "owner"` y `shared: false`, porque no hay membresia que calcular y
      la fila solo le llega a su dueno. El push lo autoriza con
      `assertOwnsUnassigned`.

      Esta prueba fija esa proyeccion en la forma en que la consume la regla: si
      algun dia el pull devolviera `viewer` para un enlace personal, la firma no
      cambiaria y el fallo se veria en el servidor, no aqui. Por eso se afirma el
      rol que la proyeccion entrega, y no un `workspaceId` que la funcion no lee.
    */
    expect(puedeEscribir({ role: "owner", shared: false })).toBe(true);
  });

  it("un viewer no escribe: el servidor rechazaria la operacion", () => {
    expect(puedeEscribir({ role: "viewer", shared: false })).toBe(false);
  });

  it("un enlace compartido conmigo tampoco: la regla es la de `move`", () => {
    // `shared` dice que el enlace es de otra persona, y reordenarlo o marcar su
    // estado no es editarlo, es escribir en lo que no es tuyo. La misma razon
    // por la que `ACCIONES.move` no se ofrece.
    expect(puedeEscribir({ role: "editor", shared: true })).toBe(false);
    expect(puedeEscribir({ role: "owner", shared: true })).toBe(false);
  });
});
