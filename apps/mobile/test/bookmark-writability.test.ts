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
    expect(puedeEscribir({ role: "owner", shared: false, workspaceId: "w1" })).toBe(true);
    expect(puedeEscribir({ role: "editor", shared: false, workspaceId: "w1" })).toBe(true);
  });

  it("un bookmark personal es escribible: solo llega a su dueno", () => {
    /*
      ------------------------------------------------------------------
      POR QUE `workspaceId: null` GANA ANTES QUE EL ROL
      ------------------------------------------------------------------

      Un enlace sin espacio se proyecta como `viewer` porque `accessOf` no tiene
      membresia que leer, pero eso no es una decision sobre el permiso: es un
      campo que el servidor no puede calcular. El pull lo filtra por `ownerId` y
      el push lo acepta por `assertOwnsUnassigned`, asi que el unico que lo ve es
      su dueno. Leer ese `viewer` como "solo lectura" dejaba el control sin
      dibujar justo en "sin clasificar", que es donde viven estos enlaces.
    */
    expect(puedeEscribir({ role: "viewer", shared: false, workspaceId: null })).toBe(true);
  });

  it("un viewer de un espacio no escribe: el servidor rechazaria la operacion", () => {
    expect(puedeEscribir({ role: "viewer", shared: false, workspaceId: "w1" })).toBe(false);
  });

  it("un enlace compartido conmigo tampoco: la regla es la de `move`", () => {
    // `shared` dice que el enlace es de otra persona, y reordenarlo o marcar su
    // estado no es editarlo, es escribir en lo que no es tuyo. La misma razon
    // por la que `ACCIONES.move` no se ofrece.
    expect(puedeEscribir({ role: "editor", shared: true, workspaceId: "w1" })).toBe(false);
    expect(puedeEscribir({ role: "owner", shared: true, workspaceId: "w1" })).toBe(false);
  });
});
