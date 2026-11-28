import type { Translate } from "@/lib/i18n";

/**
 * Lo que anuncia el control que marca un enlace como leido.
 *
 * ------------------------------------------------------------------
 * POR QUE EL VERBO SE INVIERTE Y EL NOMBRE VIAJA
 * ------------------------------------------------------------------
 *
 * Porque el control es una casilla: la misma que marca tambien desmarca. Una
 * etiqueta fija —"Marcar como leido"— describe el toque contrario cuando el
 * enlace ya esta leido, y el lector de pantalla termina diciendo "Marcar como
 * leido, marcado" sobre algo que se va a desmarcar.
 *
 * Y porque una lista larga tiene N casillas: sin el titulo de la fila, las N se
 * llaman igual y ninguna se puede distinguir de las otras.
 *
 * El titulo se agrega compuesto y no con un `{title}` en el diccionario: sin
 * titulo, el marcador quedaria escrito tal cual en la etiqueta, y el titulo ya es
 * el texto de la fila.
 */
export function doneToggleLabel(
  completed: boolean,
  title: string,
  t: Translate,
): string {
  const accion = t(completed ? "bookmarks.markNotDone" : "bookmarks.markDone");
  // `tituloDeBookmark` casi nunca devuelve vacio, pero la coma colgando no se
  // arregla sola y este es el unico lugar donde se decide.
  const nombre = title.trim();
  return nombre.length > 0 ? `${accion}, ${nombre}` : accion;
}
