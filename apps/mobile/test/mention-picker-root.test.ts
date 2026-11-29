import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { MentionRecord } from "@/lib/journal/mention-model";
import { levelKeyOf, nodeAt } from "@/lib/pickers/entity-levels";

/**
 * La raiz del selector de menciones no tiene nada abierto.
 *
 * La extraccion a `lib/pickers/entity-levels` cambio la forma de saber que hay
 * abierto: la hoja pasó de `records.find((r) => levelKeyOf(r) === level)` a
 * `nodeAt(records, level)`. La primera version era cierta en la raiz para toda
 * nota y todo enlace —`levelKeyOf` les da `null`, igual que el nivel raiz—, asi
 * que la cabecera ensenaba la primera nota de la cuenta, con su nombre y su
 * boton para mencionarla, sin que nadie la hubiera abierto.
 *
 * `nodeAt` ya era correcta: el fallo estaba en la hoja. Por eso hay dos clases de
 * test: la regla pura y la llamada que la hoja hace de verdad.
 */

function record(
  type: MentionRecord["type"],
  id: string,
  name: string,
  extra: Partial<MentionRecord> = {},
): MentionRecord {
  return {
    type,
    id,
    name,
    workspaceId: null,
    folderId: null,
    kind: null,
    icon: null,
    emoji: null,
    colour: null,
    ...extra,
  };
}

// La cuenta tal como la lee la hoja: primero una nota, que es lo que ganaba la
// busqueda rota. El orden importa: `find` devuelve el primero.
const CUENTA: MentionRecord[] = [
  record("note", "nota-1", "Apuntes del lunes"),
  record("bookmark", "enlace-1", "Un enlace"),
  record("workspace", "ws-1", "Casa", { workspaceId: "ws-1", colour: "teal" }),
  record("folder", "carpeta-1", "Cine", { workspaceId: "ws-1" }),
];

describe("la cosa abierta de un nivel", () => {
  it("en la raiz no hay ninguna, aunque la cuenta tenga notas y enlaces", () => {
    expect(nodeAt(CUENTA, null)).toBeNull();
  });

  it("una nota y un enlace no son un nivel: no hay clave con la que abrirse", () => {
    expect(levelKeyOf(CUENTA[0]!)).toBeNull();
    expect(levelKeyOf(CUENTA[1]!)).toBeNull();
  });

  it("en un nivel de verdad devuelve la cosa de ese nivel", () => {
    expect(nodeAt(CUENTA, "space:ws-1")?.name).toBe("Casa");
    expect(nodeAt(CUENTA, "folder:carpeta-1")?.name).toBe("Cine");
  });
});

describe("la hoja resuelve lo abierto con nodeAt", () => {
  const raiz = join(import.meta.dirname, "..");
  const hoja = readFileSync(
    join(raiz, "src/components/mentions/mention-picker-sheet.tsx"),
    "utf8",
  );

  it("pregunta por el nivel, no busca en toda la cuenta", () => {
    // La llamada entera, no una palabra: el patron viejo era
    // `records.find((record) => levelKeyOf(record) === level)`.
    expect(hoja).toContain("nodeAt(records, level)");
    expect(hoja).not.toMatch(/records\.find\([\s\S]{0,80}?levelKeyOf/);
  });

  it("le pasa a la lista exactamente lo que devuelve nodeAt, sin otro candidato", () => {
    expect(hoja).toMatch(/const here = useMemo\(\s*\(\) => nodeAt\(records, level\)/);
    expect(hoja).toContain("current={here}");
  });
});
