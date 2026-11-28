# Un enlace guardado sabe si lo leí: estado, prioridad y orden en los bookmarks

Estado: por implementar.

Guardo un artículo para leerlo después y a las dos semanas la colección es una pila de cuarenta
enlaces donde no sé cuál ya leí. No puedo marcarlo, no puedo decir que uno es más urgente que otro,
y el listado siempre está en el mismo orden. Lo que se pide es un bit de estado por enlace, una
prioridad con la escala que la app ya usa, y poder elegir el orden de la colección.

Es una entrega chica y sin entidad nueva. La segunda parte del pedido —enlazar notas, tareas,
colecciones y bookmarks entre sí— tiene su propio spec y su propio candidato de review, porque
necesita una entidad sincronizable nueva y no comparte una sola tabla con esto.

## Lo que ya existe y lo que no

Verificado antes de proponer nada.

**Un bookmark no tiene estado ni prioridad.** `bookmarkSchema`
(`packages/contracts/src/bookmarks.ts:89-115`) tiene `position`, `tags`, y `extractionState` con
cuatro valores (`pending | ready | metadata_only | failed`). Nada más. La tabla sale de
`apps/api/drizzle/0022_spicy_master_chief.sql` y el comentario de cabecera del contrato
(`bookmarks.ts:7-19`) pide copiar los anchos de ahí y no inventarlos.

**`extractionState` no es el estado que se pide y no debe reusarse.** `pending` ahí significa "el
servidor todavía no extrajo el texto", no "no lo leí". Un enlace puede estar `ready` y sin leer, o
`metadata_only` y hecho. Mezclarlos produce una pantalla que miente con seguridad.

**Una tarea ya sabe hacer todo esto.** `list_items` tiene `completed`, `priority` y `position`, y
tres piezas de UI que resuelven exactamente el problema: el selector de cuatro prioridades con
colores (`components/lists/item-edit-sheet.tsx:946-1010`), el chip en la fila
(`components/lists/task-row.tsx:277-296`) y el criterio de orden por prioridad con desempate
(`lib/lists/item-presentation.ts:49-52`). Nada de esto se inventa de nuevo.

**El listado de una colección no ordena y lo dice a propósito.** `sortBookmarks` fija
`updatedAt desc` (`hooks/use-bookmarks.ts:125-131`) y la pantalla de colección tiene un comentario
que prohíbe un `.sort` local: "un `.sort` acá sería un segundo criterio compitiendo con el
primero" (`app/(app)/collection/[collectionId].tsx:213-220`). Ese comentario es correcto **hoy**;
este trabajo lo reemplaza por criterios explícitos elegidos por la persona, y por eso el orden deja
de ser un accidente del hook y pasa a ser un parámetro.

**El orden común ya conoce las filas de enlace, a medias.** `ContentRow` incluye `kind: "bookmark"`
(`lib/content-order.ts:12-35`) y `lib/content-order-save.ts` persiste un orden manual para una fila
que diga `bookmark`, pero `toRow` **no tiene** `toRow.bookmark`: la mitad de la plomería existe y la
otra hay que escribirla (tarea 5). `content-order.ts` además define `position: 0` como "sin colocar,
va al final" (`PLACED_AFTER`), y ese es el invariante que el orden manual de los bookmarks tiene que
respetar, no invertir.

**No hay hoja de edición de un bookmark.** Lo único que se puede cambiar hoy es el título, por
`updateBookmarkAction` (`lib/bookmarks/actions.ts:133-147`), y el menu del registro solo ofrece
abrir, renombrar, clasificar y borrar (`lib/menus/bookmark.ts:78-98`). El estado y la prioridad
necesitan un sitio donde ponerse, y ese sitio hoy no existe.

**Las pantallas son dos listas planas.** `bookmarks.tsx` y la pantalla de colección pintan
`LinkRow` sobre `useBookmarks`; no hay barra de filtros ni de orden en ninguna de las dos.

## El modelo

Dos campos en la tabla que ya existe. Ni una entidad nueva, ni una tabla nueva.

| Campo | Tipo | Default | Por qué |
| --- | --- | --- | --- |
| `completed` | `boolean not null` | `false` | Un bit, y con el nombre de `list_items.completed` |
| `priority` | `varchar(8)`, igual que `list_items.priority` (`apps/api/src/db/content-schema.ts:431`) | `'none'` | Los valores de `prioritySchema` (`packages/contracts/src/workspace.ts:371`): `none | low | medium | high` |

`completed` y no un enum `status`: "visto", "leído" y "hecho" son el mismo bit, y un enum con un
solo valor efectivo es un selector de tres opciones que siempre se elige igual. Si algún día hace
falta "en curso", agregar un valor a un enum es una migración chica; arrancar con tres y descubrir
que sobra es una decisión que no se puede deshacer con los datos ya escritos.

`priority` copia el ancho de columna de `list_items.priority` —`varchar(8)`, leído del schema y no
inventado— porque un contrato más ancho que su columna no rompe nada hasta el `INSERT` en
producción, y ese es un error que no nombra el campo (misma advertencia que `bookmarks.ts:7-19`).
Los valores se importan de `prioritySchema`; no se agrega un `z.enum` nuevo. Ya hay dos copias de
esa lista en `workspace.ts` (líneas 371 y 493) y este trabajo no debe dejar una tercera.

**`position` ya está y no se toca en el modelo.** El reordenar manual escribe `position` con
`lib/content-order-save.ts`, que ya conoce las filas de bookmark. Aplicar un orden por prioridad o
por fecha **no escribe nada**: es una vista, no una escritura.

**Conflicto de sync.** Los dos campos son escalares, así que el merge a tres bandas del motor
(`docs/architecture/offline-sync.md`) los resuelve por campo como cualquier otro. Este trabajo no
introduce arrays ni un valor compuesto —el error que el doc de sync documenta con las columnas de
un tablero— y esa es una razón más para preferir dos campos sobre un `status` con datos adentro.

**Retrocompatibilidad.** Un cliente viejo no manda los campos y el servidor los deja como estaban,
porque el update solo aplica las claves presentes (`actions.ts:136-142` y el `case 'bookmark'` del
sync-service). Un cliente viejo que recibe un registro del pull ve dos campos que no dibuja y no
falla. El default del contrato (`false`, `'none'`) cubre un payload que los omita.

## Las vistas

### Colección

Por defecto **solo pendientes**, con un control de filtros y un contador que dice cuántos quedan
ocultos. `applyBookmarkFilters` gana `completed?: boolean`; `undefined` es "sin opinión" y es lo
que sigue viendo el inbox en la consulta.

**Y el control no puede ser un botón con texto en la cabecera.** `AppHeader` reserva un lado derecho
de **96 puntos fijos** (`components/ui/app-header.tsx:326`) porque ahí conviven el botón de atrás y
el de menú; medido en la primera implementación, un embudo con la etiqueta "Filtros · N ocultos"
mide unos 169 puntos, se recorta y deja el menú de la colección inalcanzable a 430 **y** a 1280 de
ancho. Un control que se come al que tiene al lado no es un control. Por eso:

- En la cabecera va el embudo **solo con icono**, y el conteo vive en su nombre accesible, que es lo
  que un lector de pantalla anuncia.
- El conteo visible vive en una **franja sobre la lista** —"N ocultos", pulsable, abre la misma hoja
  de filtros— y solo aparece cuando hay ocultos y no se está mostrando todo. Es la misma
  información, en un sitio que no le quita ancho a nada.

Es una enmienda medida, no estética: la versión anterior de esta frase pedía el contador en la
cabecera y la cabecera no tiene dónde ponerlo.

El toggle y el criterio de orden son **preferencia del dispositivo**, guardada en el
`local-store` junto al resto de preferencias locales, no sincronizada. Dos aparatos con gustos
distintos no tienen por qué pelearse por un conflicto de una preferencia de vista.

**Los dos vacíos son distintos y hay que escribirlos.** Una colección sin enlaces dice lo que dice
hoy ("Sin enlaces todavía"). Una colección donde todo está hecho dice que está todo leído y ofrece
mostrar los hechos. Reusar el mismo vacío convierte "terminaste" en "no tenés nada", que es
exactamente lo contrario.

**`bookmarkCount` de la colección sigue contando todos**, hechos incluidos: es el tamaño de la
colección, no lo que falta leer, y cambiarle el significado sin cambiarle el nombre es cómo se
rompe una fila en otra pantalla.

### Inbox y detalle

El inbox (`bookmarks.tsx`) usa **la misma preferencia** que la colección, no una propia. La primera
versión de este spec decía que el inbox muestra todo y solo dibuja el estado, y está mal por un
motivo concreto: el orden por defecto es `updatedAt desc`, marcar un enlace como hecho lo guarda y
por lo tanto lo manda al tope de la lista, **debajo del dedo que acaba de tocarlo**. Un listado que
se reordena mientras lo tocás es peor que uno que se vacía: la fila que desaparece se entiende, la
que salta a otro sitio se toca dos veces. Con la preferencia compartida, marcar hecho saca la fila
del listado y el selector de la cabecera dice cuántos quedaron ocultos.

El detalle (`/bookmark/[bookmarkId]`) gana el mismo control de estado en la cabecera, porque es el
momento en que uno termina de leer y quiere marcarlo sin volver a la lista.

### La fila

`LinkRow` gana dos cosas, y con las piezas que ya existen:

- Un control de estado a la izquierda que alterna con un toque. Un enlace hecho se dibuja apagado
  (el título atenuado) y conserva su sitio en el orden elegido: marcarlo no lo mueve de lugar
  debajo del dedo.
- El chip de prioridad junto a las etiquetas, con los mismos colores, iconos y textos que
  `task-row.tsx` —incluidas las etiquetas `items.priority.*`, que ya existen y no se duplican.

### El sitio de la prioridad

El menu del registro gana una acción `prioridad` para un bookmark, que abre una hoja con las
cuatro opciones en el mismo lenguaje visual que `item-edit-sheet.tsx:946-1010`. Se reusa el
lenguaje, no el componente: ese selector vive dentro de un borrador de tarea y arrastrarlo acá
ataría dos entidades por la forma de una hoja.

No se ofrece "marcar hecho" en el menu. Ya hay un control a un toque en la fila y en el detalle;
una tercera entrada para lo mismo es una entrada que puede quedar desactualizada respecto de las
otras dos.

## Orden

Tres criterios, uno por defecto:

| Criterio | Qué hace | Escribe algo |
| --- | --- | --- |
| `recient` (default) | `updatedAt desc`, lo que la pantalla hace hoy | no |
| `manual` | `position`, arrastrable, persistido con `content-order-save` | sí, solo al arrastrar |
| `prioridad` | `priority` por rango `high > medium > low > none`, desempate `updatedAt desc` | no |

`recient` es el default para que abrir una colección después de este cambio se vea igual que antes.
El desempate por fecha es el que ya usa `item-presentation.ts` para las listas; un orden por
prioridad sin desempate deja los empates en el orden accidental en que llegaron del `Map`.

El selector de orden vive en la cabecera de la colección, junto al toggle de hechos, y **no** en
`content-toolbar.tsx`: esa barra gobierna el nivel de un espacio o de una carpeta, donde conviven
carpetas, listas, notas y colecciones, y agregar ahí un criterio que solo aplica a una colección
abierta le daría a la barra una opción que en la mitad de las pantallas no significa nada.

## Tests

- **Contrato**: un payload de bookmark sin `completed` ni `priority` parsea con `false` y `'none'`;
  un `priority: 'urgent'` no parsea, porque el valor sale de `prioritySchema` y no de una lista
  escrita en el test.
- **API** (`apps/api/test/sync.test.ts`, el patrón que el doc de sync ya exige): un push de
  `update` con `completed: true` aplica y el pull devuelve el campo; lo mismo con `priority`. Es la
  prueba de proyección que evita el "campo en blanco que no falla fuerte".
- **Mobile, funciones puras**: `applyBookmarkFilters` con `completed: undefined | true | false`, y
  `sortBookmarks` en los tres criterios con empates de prioridad.
- **Manual**: web en claro y oscuro (la fila, el vacío de "todo leído" y el selector de orden), y
  emulador Android para el toque de estado, porque un toque que no aterriza no rompe nada y no
  lanza ningún error. Se verifica con `scripts/verify-android-screens.mjs`, que compara el hash de
  la pantalla justamente por eso.

## Fuera de alcance

- Enlazar entidades. Va en su propio spec: necesita la entidad `link`, migración y panel en cuatro
  pantallas.
- Marcar varios enlaces a la vez.
- Estado agregado en la fila de una colección ("3 de 12 leídos"). El contador es el tamaño, y
  cambiarlo es otra decisión.
- Sincronizar el toggle de hechos y el criterio de orden entre dispositivos.
- Filtros por prioridad o por etiqueta.

## Entrega

Un solo candidato: migración, contrato, `case 'bookmark'` del sync, hook, fila, hojas, cabeceras y
i18n. Estimación honesta de líneas escritas: alrededor de 450 contando tests, justo en el borde del
presupuesto de una PR. Si al implementar el orden manual resulta que `content-order-save.ts` no
sirve para una colección —no lo verifiqué ejecutándolo, solo que conoce `kind: "bookmark"`—, el
corte natural es dejar `manual` para un segundo candidato y entregar `recient` y `prioridad`, que
no escriben nada.

Orden de las tareas:

1. Migración + contrato + test de contrato.
2. `case 'bookmark'` del sync + test de push/pull.
3. `applyBookmarkFilters` y `sortBookmarks` + tests puros.
4. `LinkRow`: control de estado y chip de prioridad.
5. Hoja de prioridad en el menu y cabeceras de colección y detalle.
6. Vacíos, i18n y verificación en web y Android.
