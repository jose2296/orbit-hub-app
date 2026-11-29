import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { sinComentarios } from './menus-test-helpers';

const FILA = readFileSync(
  join(process.cwd(), 'src', 'components', 'bookmarks', 'link-row.tsx'),
  'utf8',
);

/**
 * La fila de un enlace cuando la pantalla ofrece marcarlo.
 *
 * **Es un guard de estructura y no un render.** Este repo no tiene renderer de
 * componentes, asi que lo que se puede fijar es que la fila pida la etiqueta al
 * helper y que la insignia de prioridad este detras de su condicion; el aspecto
 * —el glifo, el titulo en `muted`, la insignia en su sitio— se mira a mano cuando
 * una pantalla pase `onToggleDone` (tareas 5 y 6), que es cuando la rama deja de
 * estar muerta.
 */
describe('la fila de enlace muestra estado y prioridad', () => {
  const codigo = sinComentarios(FILA);

  it('la etiqueta accesible sale del helper, y viaja con el nombre', () => {
    // El label tiene que invertirse con `completed` y nombrar la fila: una
    // constante dejaria "Marcar como leido, marcado" en un control que desmarca,
    // y N casillas indistinguibles en una lista larga.
    expect(codigo).toMatch(
      /accessibilityLabel=\{doneToggleLabel\(\s*bookmark\.completed,\s*titulo,\s*t,?\s*\)\}/,
    );
    // Y no queda una etiqueta fija al lado del estado que cambia.
    expect(codigo).not.toMatch(/accessibilityLabel=\{t\(\s*"bookmarks\./);
  });

  it('la insignia de prioridad se monta solo si hay prioridad', () => {
    const bloque = codigo.match(
      /\{bookmark\.priority !== "none" \? \(([\s\S]*?)\) : null\}/,
    )?.[1];

    expect(bloque, 'la insignia cambio de forma o desaparecio').toBeDefined();
    expect(bloque).toContain('PRIORITY_TONE[bookmark.priority]');
    expect(bloque).toContain('PRIORITY_ICON[bookmark.priority]');
    expect(bloque).toContain('size="compact"');
    // `none` no es una urgencia: si se pintara, toda fila llevaria insignia.
    expect(codigo.match(/priority !== "none"/g)).toHaveLength(1);
  });

  it('el control de estado tiene un area de toque de 44 puntos', () => {
    // El glifo mide 20: con 4 de `hitSlop` llegaba a 28. El area se agranda en
    // la caja del `Pressable`, no en el dibujo, para no engordar la fila.
    expect(codigo).toMatch(/minWidth:\s*TOQUE_MINIMO/);
    expect(codigo).toMatch(/minHeight:\s*TOQUE_MINIMO/);
    expect(codigo).toMatch(/const TOQUE_MINIMO = 44;/);
  });

  it('el titulo se baja de tono cuando el enlace esta leido', () => {
    expect(codigo).toContain('titleTone={bookmark.completed ? "muted" : "default"}');
  });

  it('sin `onToggleDone` no se dibuja el control', () => {
    expect(codigo).toMatch(/\{onToggleDone \? \(/);
  });

  it('deslizar la fila la marca, como en la lista de tareas', () => {
    /*
      `SwipeRow.leftAction` es el gesto que ya usa `TaskRow`: arrastrar a la
      derecha marca (o desmarca) y a la izquierda abre el menu. Sin `leftAction`,
      el unico camino para marcar era la casilla, y en un movil eso es punteria:
      el gesto es el que se usa con una mano y sin mirar.

      Se afirma **el bloque de `leftAction`**, no la etiqueta entera: el panel
      derecho tambien lleva un `onPress`, y un guard sobre todo el `<SwipeRow>`
      se satisfaria con el menu de opciones aunque el gesto de marcar hubiera
      desaparecido. Y `releaseLabel` se afirma aparte, porque sin el el panel se
      queda sin la palabra que dice que soltar completa la accion.
    */
    const swipe = codigo.match(/<SwipeRow\b([\s\S]*?)>/)?.[1] ?? '';

    expect(swipe, 'el `SwipeRow` cambio de forma').not.toBe('');
    expect(swipe).toContain('releaseLabel={t("swipe.release")}');

    const izquierda = codigo.match(/leftAction=\{([\s\S]*?)\n\s*actions=\{/)?.[1] ?? '';

    expect(izquierda, 'el `leftAction` cambio de forma o desaparecio').not.toBe('');
    expect(izquierda).toMatch(/key: "toggle"/);
    expect(izquierda).toMatch(
      /bookmark\.completed\s*\?\s*t\("swipe\.undone"\)\s*:\s*t\("swipe\.done"\)/,
    );
    expect(izquierda).toMatch(/onPress:\s*onToggleDone/);
    // La accion de la izquierda no abre el menu: ese es el panel derecho.
    expect(izquierda).not.toContain('onMenu');
  });
});
