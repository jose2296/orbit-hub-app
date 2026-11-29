import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { MentionRecord } from "@/lib/journal/mention-model";
import { nodeAt, pickerHasPath } from "@/lib/pickers/entity-levels";
import type { PickerLevel } from "@/lib/pickers/entity-levels";

/**
 * La cabecera de un nivel se pinta por el camino, no por la cosa abierta.
 *
 * `PickerLevelList` dibujaba la cabecera cuando `current !== null`. Con la cache
 * cambiando debajo —una carpeta borrada o movida desde otra pestana—, `nodeAt`
 * devuelve `null` y la hoja se quedaba sin nombre y, peor, sin flecha de vuelta:
 * un nivel del que no se puede salir. La hoja de menciones ya lo hacia bien
 * —pintaba para todo `level !== null`— y la extraccion lo perdió.
 *
 * Son dos hechos distintos: hay algo arriba (camino) y esta cosa sigue en la
 * cache (nodo). El test puro los separa; el de cableado comprueba que la lista
 * los usa asi.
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

const CUENTA: MentionRecord[] = [
  record("workspace", "ws-1", "Casa", { workspaceId: "ws-1" }),
  record("folder", "carpeta-1", "Cine", { workspaceId: "ws-1" }),
];

describe("el camino y la cosa abierta son dos hechos", () => {
  it("un nivel cuya cosa ya no esta en la cache sigue teniendo vuelta", () => {
    const camino: PickerLevel[] = ["folder:borrada"];

    expect(nodeAt(CUENTA, camino[camino.length - 1]!)).toBeNull();
    expect(pickerHasPath(camino)).toBe(true);
  });

  it("la raiz no tiene vuelta: el camino esta vacio", () => {
    expect(pickerHasPath([])).toBe(false);
  });
});

describe("la lista pinta la cabecera por el camino", () => {
  const raiz = join(import.meta.dirname, "..");
  const lista = readFileSync(
    join(raiz, "src/components/pickers/picker-level-list.tsx"),
    "utf8",
  );

  it("la dibuja cuando hay camino, no cuando hay nodo", () => {
    expect(lista).toMatch(/\{hasPath \? \(/);
    expect(lista).not.toMatch(/\{current === null \? null : \(/);
  });

  it("sin nombre en la cache pinta el hueco, no se cae", () => {
    expect(lista).toContain('current?.name ?? ""');
  });

  it("elegir lo abierto pide que lo abierto exista", () => {
    // El boton de la cabecera se ofrece cuando hay cosa y es elegible; sin cosa,
    // la cabecera solo lleva el nombre y la vuelta.
    expect(lista).toMatch(/onPickCurrent && current \? \(/);
  });

  it("las dos hojas le dicen a la lista cual es el camino", () => {
    const hojas = [
      "src/components/mentions/mention-picker-sheet.tsx",
      "src/components/links/link-picker-sheet.tsx",
    ].map((ruta) => readFileSync(join(raiz, ruta), "utf8"));

    for (const hoja of hojas) {
      expect(hoja).toContain("hasPath={");
      expect(hoja).toContain("pickerHasPath(path)");
    }
  });
});
