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
