import { describe, expect, it } from 'vitest';

import type { Translate, TranslateValues } from '../src/lib/i18n/i18n-provider';
import { dictionaries, formatTranslation } from '../src/lib/i18n/dictionaries';
import { doneToggleLabel } from '../src/lib/bookmarks/labels';

/**
 * La etiqueta del control que marca un enlace como leido.
 *
 * Se prueba la funcion pura y no la fila porque en el repo no hay renderer de
 * componentes (`@testing-library/react-native` y `react-test-renderer` no son
 * dependencias), y esta es la unica forma de que la decision —que verbo, con que
 * nombre— tenga cobertura real sin agregar una.
 *
 * `t` se arma con el diccionario de verdad y no con un doble: asi el test tambien
 * falla si la clave no existe, que es el modo en que una etiqueta desaparece sin
 * que nadie lo note.
 */
const t: Translate = (key, values?: TranslateValues) =>
  formatTranslation(dictionaries.es[key], values);

describe('la etiqueta del control de leido', () => {
  it('dice que va a marcar cuando el enlace esta pendiente', () => {
    expect(doneToggleLabel(false, 'Salsa', t)).toBe('Marcar como leído, Salsa');
  });

  it('dice que va a desmarcar cuando el enlace ya esta leido', () => {
    // El verbo se invierte con el estado: la misma casilla que marca tambien
    // desmarca, y anunciar siempre "marcar" describe el toque contrario.
    expect(doneToggleLabel(true, 'Salsa', t)).toBe('Marcar como no leído, Salsa');
  });

  it('nombra la fila, para que dos casillas de la lista no se llamen igual', () => {
    expect(doneToggleLabel(false, 'Salsa', t)).not.toBe(doneToggleLabel(false, 'Pan', t));
  });

  it('sin titulo no deja la coma colgando', () => {
    expect(doneToggleLabel(false, '', t)).toBe('Marcar como leído');
  });
});
