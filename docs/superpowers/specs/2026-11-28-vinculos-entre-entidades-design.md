# Enlazar cosas entre sí: vínculos bidireccionales entre notas, tareas, colecciones y bookmarks

Estado: por implementar.

Guardo un enlace sobre un artículo y quiero que la tarea que salió de ese artículo sepa de dónde
vino. Escucho un disco y la nota donde lo anoté debería aparecer en la tarea que lo menciona. Hoy
una nota puede citar cosas con un chip `@` ([ADR 0034](docs/architecture/adr/0034-mencion-en-notas.md)),
pero la cita vive dentro del texto, es unidireccional y el destino **no se entera**: quien abre la
tarea no ve que tres notas la citan.

Lo que se pide es un vínculo explícito, visible desde los dos lados, entre una nota y una tarea de
una lista, una colección y una nota, un bookmark y una tarea, un bookmark y una nota. Y que las
menciones que ya existen cuenten como vínculos, para no tener dos ideas de "esto apunta a aquello".

## Lo que ya existe y lo que no

Verificado antes de proponer nada.

**Ya existe una forma de citar, y es de una sola dirección.** `mention` es un nodo del documento de
nota con forma cerrada —atributos `text`, `indicator`, `type`, `id`; `type` en
`workspace | folder | list | note | bookmark`— validado por el parser de
`packages/contracts/src/note-document.ts` (`MENTION_TYPES`, línea 96). El ADR 0034 decidió
explícitamente que una mención **no** crea vínculo de permiso y que el texto visible no es la
verdad: al pintar se resuelve `type` + `id` contra la caché local y, si no está, el chip sale
apagado con "no disponible".

**No existe ninguna tabla de vínculos.** Ni en `apps/api/src/db/content-schema.ts` ni en el
contrato. Tampoco existe un extractor: el parser valida menciones, pero **ninguna función devuelve
la lista de menciones de un documento**. Eso hay que escribirlo, y va en el contrato para que el
dispositivo y el servidor lean lo mismo.

**El pull ya está scopeado por membresía, no por espacio.** `sync-repository.ts:860-890` trae todos
los espacios donde la persona es miembro, más las cadenas de nodos compartidos con ella, más lo
propio sin espacio (`ownerId`). Un vínculo puede viajar por ahí igual que un bookmark, con
`workspaceId` nullable y `ownerId`, y el mismo CHECK de "exactamente uno de los dos" que
`bookmarks` ya tiene.

**No hay pantalla de colección a la que enlazar… sí la hay ahora.** El ADR 0034 dejó colecciones
afuera porque no existía la ruta; `app/(app)/collection/[collectionId].tsx` existe desde el
trabajo de bookmarks, así que esa razón ya no vale.

**Las cuatro pantallas ya tienen dónde poner una sección.** Nota, tarea, colección y bookmark tienen
su ruta propia; tarea y colección ya montan `ReorderSheet`/hojas, y el bookmark tiene lector con
cabecera.

## El modelo

Una entidad sincronizable nueva, `link`, con las columnas de toda entidad de sync y cuatro más:

```
links
  id, version, created_at, updated_at, deleted_at     -- las de siempre
  workspace_id  uuid null  -> workspaces(id) on delete cascade
  owner_id      uuid null  -> users(id)      on delete cascade
  from_type, from_id
  to_type,   to_id
  origin        text not null default 'manual'   -- 'manual' | 'mention'
  pair_key text  -- "note:<uuid>|list_item:<uuid>" con los dos extremos ordenados
  unique (pair_key)
  check (workspace_id is not null) <> (owner_id is not null)   -- igual que bookmarks
```

**`origin` no es un lujo, es lo que hace que la reconciliación no destruya trabajo.** La primera
versión de este spec decía que el cliente distingue un vínculo manual de uno que sale de una mención
porque lo tiene en memoria, y es falso en cuanto la app se reinicia o la misma nota se abre en otro
aparato: ahí la reconciliación no sabe cuál de los dos es cuál y borra el manual. Una columna de tres
palabras resuelve lo que ninguna cantidad de estado en memoria puede.

**`pair_key` en vez de un índice sobre `least`/`greatest`.** Un par ordenado por una expresión
funciona hasta que alguien enlaza dos ids que se comparan igual por tipo distinto; una columna
calculada por el servidor al escribir dice exactamente qué se está deduplicando y se puede leer en
una fila del error. Se calcula una sola vez, en el `case 'link'` del sync-service, ordenando
`"<type>:<id>"` alfabéticamente: `A→B` y `B→A` producen la misma clave y el segundo intento choca
con el índice único, que es lo que se quiere.

**Los tipos son un conjunto cerrado de siete**, y no es una lista caprichosa: es la unión de lo que
el editor ya sabe citar (`workspace`, `folder`, `list`, `note`, `bookmark`) más los dos que el
pedido necesita (`list_item`, `collection`). Si una mención puede apuntar a algo, un vínculo también:
son el mismo dato.

| Extremo | Nombre en el panel | Ruta |
| --- | --- | --- |
| `note` | `title` | `/note/[noteId]` |
| `list_item` | el título del item, con el nombre de su lista | `/list/[listId]` |
| `collection` | `name` | `/collection/[collectionId]` |
| `bookmark` | `tituloDeBookmark` | `/bookmark/[bookmarkId]` |
| `list` | `title` | `/list/[listId]` |
| `folder` | `name` | `/folder/[folderId]` |
| `workspace` | `name` | `/workspace/[workspaceId]` |

**Un vínculo pertenece a un espacio, o a nadie.** La regla, que es una sola:

> Si los dos extremos viven en el mismo espacio, el vínculo vive ahí (`workspace_id`, `owner_id`
> nulo). Si alguno de los dos es personal —un bookmark sin asignar, cuyo `workspaceId` es nulo—
> el vínculo es personal: `workspace_id` nulo y `owner_id` la persona que lo creó, y **solo
> ella lo ve**.

Y la consecuencia de la primera pregunta, escrita porque es la que se va a querer relajar: **no se
crea un vínculo entre dos espacios distintos en esta versión**. Técnicamente se podría guardar como
vínculo personal, y sería una mentira: invisible para el resto del equipo que sí ve los dos
extremos. Hacerlo visible a la intersección de membresías es la tercera opción que se descartó, y su
costo está en la proyección: el pull no calcula intersecciones por fila para ninguna entidad, y esta
no es la que va a estrenar eso.

**Permisos.** Escribir un vínculo exige poder escribir en los dos extremos; verlo exige poder ver
los dos. Un vínculo no es una puerta: no da acceso a nada, igual que una mención (ADR 0034). El
servidor comprueba las dos puntas al crear, y la proyección del pull filtra los vínculos cuyo
espacio no está entre los del que pregunta — un vínculo personal no sale del dueño.

**Borrar un extremo no borra el vínculo, y está bien.** Se podría cascadear, y sería una segunda
escritura que tiene que adivinar si el otro lado la va a recibir. En cambio: el cliente oculta los
vínculos cuyo otro extremo está tombstoned o no está en la caché. Un vínculo hacia algo que ya no
está es ruido; un vínculo hacia algo que *todavía no llegó* es una espera, y las dos se resuelven
con la misma regla de lectura, sin una operación de más.

## Las menciones son vínculos

Al guardar una nota, el cliente compara las menciones del documento con los vínculos que salen de esa
nota y encola las altas y las bajas en el mismo outbox. **No** se deriva en el servidor, y conviene
decir por qué: el servidor tendría que escribir filas de una entidad sincronizable que ningún cliente
pidió, un patrón que este proyecto no tiene, y el dispositivo se quedaría sin los vínculos hasta el
siguiente pull; derivándolo en el cliente, la nota y sus vínculos se escriben en el mismo lote.

El extractor vive en `packages/contracts/src/note-document.ts`, al lado del validador y usando el
mismo recorrido:

```ts
export function mentionsOf(document: string): { type: MentionType; id: string }[]
```

Devuelve pares únicos, en el orden en que aparecen. Un documento inválido devuelve `[]` y no lanza:
el validador ya es la frontera, y una nota que no parsea no llega al guardado.

**Cuatro consecuencias que hay que tener escritas:**

1. Un `@` escrito y guardado en una nota que cita una lista **aparece en el panel de la lista** la
   próxima vez que esa lista se abra. Es el punto del trabajo.
2. Borrar la mención del texto borra el vínculo; el chip y el panel no pueden divergir porque salen
   del mismo guardado.
3. Un vínculo creado **a mano** desde el panel de la nota no se borra al guardar la nota: la
   reconciliación solo mira las filas con `origin = 'mention'`. Las que creó una persona llevan
   `origin = 'manual'` y ningún guardado las toca. Es lo que la columna compra, y por eso está.
4. Renombrar el destino no toca ninguna fila: el nombre se resuelve al pintar, como las menciones.

## La interfaz

Una sola sección, `LinkedEntitiesSection`, montada al final del contenido en las cuatro pantallas:

- **Con vínculos**: agrupados por tipo, cada uno un chip con el icono o emoji del destino y su nombre
  actual resuelto desde la caché. Un chip navega a la ruta de la tabla de arriba. Un vínculo de otro
  tipo que no esté en la caché se pinta apagado con "no disponible", igual que una mención.
- **Sin vínculos**: la sección no desaparece, dice "Nada enlazado todavía" y ofrece el botón. Una
  sección que solo existe cuando hay algo es una sección que nadie descubre.
- **Desenlazar**: mantener pulsado un chip, o el menú de la fila, con confirmación. Borra la fila del
  vínculo, nunca los extremos.
- **Enlazar**: abre el buscador global ya existente, filtrado a los siete tipos y a lo que la persona
  puede ver. Reusa la hoja del selector de menciones (`@`) en vez de escribir una segunda búsqueda:
  la diferencia es un `types` más ancho, y dos buscadores que dicen "buscar" con criterios distintos
  son dos resultados distintos para la misma pregunta.

**Accesibilidad**: cada chip es un botón con nombre (`"<tipo>: <nombre>"`), la sección tiene su
encabezado, y el contador de vínculos va en el nombre accesible del botón de enlazar, no en un icono
mudo.

**Dónde no va**: ni en la fila de una lista (una fila no tiene panel), ni en el editor de nota como
segunda superficie —el editor ya tiene `@`, que ahora crea el mismo vínculo.

## Lo que no entra

- Crear una nota o una tarea desde el selector de vínculos. Enlazar es enlazar.
- Vínculos con relación tipada ("depende de", "reemplaza a"). La columna se agrega en un día, con
  datos y una razón.
- Enlazar dos entidades de espacios distintos. Ver arriba.
- Escribir `@` y elegir una **fila de tarea** dentro del texto de una nota. El tipo `list_item` entra
  al modelo de vínculos, pero el selector de mención del editor sigue con sus cinco tipos: resolver a
  qué ruta lleva una fila (y con qué scroll) es una decisión propia.
- Vínculos en el export. El mapper del export ya pierde campos en silencio una vez; no se le pide
  otra cosa en este trabajo.

## Tests

- **Contrato**: `mentionsOf` devuelve pares únicos en orden; un documento con dos menciones al mismo
  elemento devuelve una; un documento inválido devuelve `[]`. `linkSchema` rechaza un tipo fuera del
  conjunto, un par con el mismo id en los dos lados, un `origin` fuera de `mention | manual`, y un
  registro con `workspaceId` y `ownerId` juntos.
- **API**: crear un vínculo entre dos nodos del mismo espacio aplica y el pull lo devuelve; entre dos
  espacios distintos se rechaza; con un extremo personal el vínculo queda personal y no aparece en el
  pull de otra persona; un segundo vínculo entre el mismo par **se aplica sin crear una segunda
  fila** —el id deriva del par, así que los dos dispositivos coinciden— y nunca es un error; ver un
  nodo sin poder ver el otro se rechaza; un viewer no puede crear.
- **Mobile**: `mentionsOf` alimenta la reconciliación —guardar una nota con una mención nueva encola
  un alta con `origin: 'mention'`, quitarla encola una baja de **esa** fila, y un vínculo con
  `origin: 'manual'` sobrevive al guardado aunque su destino no esté mencionado—; el panel agrupa,
  ordena y pinta "no disponible"; el chip navega a la ruta del tipo.
- **Manual**: web claro y oscuro del panel en las cuatro pantallas; Android para el chip (un toque
  que no aterriza no rompe nada) y para el mantener pulsado, con el hash de pantalla como prueba.

## Entrega

Un solo candidato grande es un mal candidato, y esta vez el corte es natural porque son tres capas
que se pueden probar por separado:

1. **El dato**: contrato (`linkSchema`, `mentionsOf`), migración, `case 'link'` del sync con
   permisos y `pair_key`, y la proyección del pull. Sin UI. Tests de contrato y de API.
2. **Las menciones**: el cliente reconcilia al guardar una nota. Sin panel todavía; los vínculos
   existen y viajan.
3. **La superficie**: `LinkedEntitiesSection` en las cuatro pantallas, el selector, desenlazar, y los
   guards de fuente que el repo usa. Verificación web y Android.

Cada etapa es mergeable sola. La 3 no tiene sentido sin la 1, pero la 1 se puede probar sin la 2.
