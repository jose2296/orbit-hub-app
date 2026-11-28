import { describe, expect, it } from "vitest";

import { prioritySchema } from "@orbit-hub/contracts";

import { dictionaries } from "@/lib/i18n/dictionaries";

import { PAGINAS, hojasMontadas, sinComentarios, src } from "./menus-test-helpers";

/**
 * `PriorityPage`, por fuente.
 *
 * ------------------------------------------------------------------
 * POR QUE NO MONTA NADA
 * ------------------------------------------------------------------
 *
 * Por el mismo motivo que `icon-page.test.ts`: en este repo no hay
 * `@testing-library/react-native` ni `jsdom`, y la pagina es `Pressable` de
 * react-native. Lo que se afirma aca es lo que se puede leer: de donde salen las
 * cuatro opciones, con que se marca la elegida, que la pagina no se guarde una
 * copia de la verdad, y que mientras se escribe no tome toques.
 *
 * Lo que **no** se promete aca: que tocar una pildora escriba. Eso se mira en la
 * pantalla, y el guard de la hoja (`entity-menu-sheet.test.ts`) es el que comprueba
 * que la rama de `priority` monte esta pagina.
 *
 * ------------------------------------------------------------------
 * POR QUE NO HAY LITERALES DE LA ESCALA
 * ------------------------------------------------------------------
 *
 * Porque la escala es del contrato: `prioritySchema.options` es la unica lista, y
 * el dia que gane un valor esta pagina lo dibuja sin que nadie la toque. Una copia
 * escrita aca seria una segunda respuesta a "que urgencias hay", y la que nadie
 * prueba es la que se desincroniza. El guard la busca recorriendo el contrato, y
 * no una lista de cuatro palabras repetida en el test.
 */

const PAGINA = `${PAGINAS}/priority-page.tsx`;
const codigo = sinComentarios(src(PAGINA));

describe("las opciones de prioridad salen del contrato", () => {
  it("se dibujan desde prioritySchema.options y no desde una lista propia", () => {
    expect(
      codigo,
      "la pagina tiene que recorrer la escala del contrato",
    ).toMatch(/prioritySchema\.options\.map\(/);
  });

  it("ningun valor de la escala esta escrito a mano", () => {
    /*
      Sin esto, un array literal con los cuatro valores pasaria el guard de arriba
      sin usar `prioritySchema`: quedaria importado y sin usar, y el typecheck no
      diria nada porque el archivo lo usa en otro sitio.

      Se busca la **secuencia**, no la palabra: `"none"` tambien es el valor de
      `pointerEvents` de la pagina, y un `not.toContain('"none"')` fallaria por la
      razon equivocada. Lo que distingue una escala escrita a mano es que los
      valores del contrato aparezcan seguidos, en el orden del contrato.
    */
    expect(prioritySchema.options.length, "la escala del contrato no puede estar vacia").toBeGreaterThan(1);

    for (let i = 1; i < prioritySchema.options.length; i += 1) {
      const par = new RegExp(
        `"${prioritySchema.options[i - 1]}"\\s*,\\s*"${prioritySchema.options[i]}"`,
      );

      expect(
        codigo,
        `la pagina escribe la escala a mano ("${prioritySchema.options[i - 1]}", "${prioritySchema.options[i]}") en vez de leerla del contrato`,
      ).not.toMatch(par);
    }
  });

  it("los cuatro nombres son los del diccionario, en los dos idiomas", () => {
    const clave = (option: string) => `items.priority.${option}`;

    // La clave se lee de la linea que la usa: si la pagina deja de usar la
    // palabra del item, el guard falla y no queda comparando dos copias.
    expect(codigo).toContain("t(`items.priority.${option}`)");

    for (const option of prioritySchema.options) {
      expect(dictionaries.es[clave(option) as keyof typeof dictionaries.es], option).toBeTruthy();
      expect(dictionaries.en[clave(option) as keyof typeof dictionaries.en], option).toBeTruthy();
    }
  });
});

describe("la prioridad que esta elegida se ve", () => {
  it("el activo se marca con el borde, y el color es el del tono de la insignia", () => {
    /*
      El color solo no alcanza: los cuatro botones ya se distinguen por su tono, y
      si el activo se marcara con el color no habria forma de saber cual esta
      elegido sin pulsarlo. El borde es el unico que dice "este". El tono sale de
      `PRIORITY_TONE`, el mismo mapa que pinta el chip de la fila, para que elegir
      aqui y ver alla sea la misma cosa.
    */
    expect(codigo).toMatch(/const activo = option === value;/);
    expect(codigo).toContain("PRIORITY_TONE[option]");
    expect(codigo).toContain("tonesFor(");
    expect(codigo).toMatch(/borderWidth: activo \? 2 : 0/);
    // Y para un lector de pantalla, el mismo estado.
    expect(codigo).toMatch(/accessibilityState=\{\{ selected: activo \}\}/);
  });

  it("las pildoras miden el alto minimo del selector que copian", () => {
    // Con relleno vertical y texto salian unos 26 puntos; el selector de la hoja
    // de la tarea (`item-edit-sheet.tsx`) mide 32. Dos alturas para la misma
    // eleccion se notan al pasar de una hoja a la otra.
    expect(codigo).toMatch(/minHeight: theme\.spacing\.xxl/);
  });

  it("la pagina no se guarda una copia del valor", () => {
    /*
      La verdad de la prioridad la tiene la entidad, y una copia local se
      desincroniza en el instante en que el guardado falla: es el argumento que
      `icon-page.tsx` escribe para su `current`, y la pagina de prioridad es el
      mismo caso. Lo que se afirma es que el codigo no usa estado propio.
    */
    expect(codigo, "una copia del valor es una segunda verdad").not.toMatch(/useState/);
    expect(codigo).toMatch(/onPress=\{\(\) => onPick\(option\)\}/);
  });
});

describe("mientras se escribe, la pagina no miente", () => {
  it("los botones no toman toques y se dice que se esta guardando", () => {
    // `correrEnLaPagina` corta la segunda escritura con `if (trabajando) return`,
    // asi que sin el corte en los botones el segundo toque se pierde en silencio.
    expect(codigo).toMatch(/pointerEvents=\{trabajando \? "none" : "auto"\}/);
    expect(codigo).toContain('t("common.saving")');
  });

  it("la pagina no monta una hoja encima de la hoja", () => {
    // `EntityMenuSheet` es un `Sheet`, y `Sheet` es un `Modal`: una segunda hoja
    // son dos fondos y un toque que llega a la de arriba cerrando la de abajo.
    expect(hojasMontadas(codigo), "una pagina con Sheet es panel sobre panel").toBe(0);
  });
});
