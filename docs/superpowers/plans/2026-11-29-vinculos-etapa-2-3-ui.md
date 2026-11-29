# Vínculos — Etapa 2 y 3: las menciones se vuelven vínculos, y el panel

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** que enlazar sea usable: el `@` de una nota crea un vínculo visible desde el otro lado, y cada nota, tarea, colección y bookmark tiene una sección donde enlazar, ver y desenlazar.

**Architecture:** la etapa 1 (ya en `main`) dejó el dato. Esta agrega dos cosas. Primero, la identidad del vínculo pasa a derivarse del par (`uuidV5` de `pair_key`), porque dos dispositivos que crean el mismo par tienen que fabricar el mismo id; el servidor lo exige. Segundo, al guardar una nota el cliente reconcilia sus menciones contra sus filas `origin = 'mention'`, y un panel común monta en las cuatro pantallas.

**Tech Stack:** TypeScript, Zod, Drizzle, Vitest, Expo / React Native.

**Spec:** `docs/superpowers/specs/2026-11-28-vinculos-entre-entidades-design.md`

## Global Constraints

- Comentarios en español neutro, identificadores en inglés; tokens de diseño, nunca números sueltos.
- La reconciliación **solo** toca filas con `origin = 'mention'`: un vínculo manual nunca se borra al guardar una nota.
- Sin dependencias nuevas de test (no hay renderer); las decisiones van a funciones puras y a guards de fuente.
- `npm run check` verde antes de cada commit final; Conventional Commits sin atribución.

## Review Focus

1. **Dos dispositivos crean el mismo par**: el mismo id, una sola fila, sin fantasma en la caché. Lo fija el test de `linkIdFor` y el de la API.
2. **Borrar la mención borra el vínculo; un vínculo manual sobrevive.** Lo fija la reconciliación pura.
3. **Un vínculo llega al panel del otro extremo** sin tocar el documento del destino. Lo fija el E2E.
4. **Desenlazar no borra entidades.** Lo fija el test del panel.
5. **Un vínculo a algo que no está en la caché se pinta "no disponible" y no rompe.** Lo fija el test de la sección.

---

### Task 1: El id deriva del par (contrato + API)

**Files:**
- Modify: `packages/contracts/src/links.ts`
- Modify: `apps/api/src/modules/sync/sync-service.ts` (el `case 'link'`)
- Test: `apps/api/test/links-contracts.test.ts`, `apps/api/test/links-sync.test.ts`

**Interfaces:**
- Consumes: `pairKeyOf`, `uuidV5`.
- Produces: `linkIdFor(pairKey: string): string` — `uuidV5(LINK_NAMESPACE, pairKey)`, con `LINK_NAMESPACE` una constante exportada del contrato.

- [ ] **Step 1: Tests que fallan**

`links-contracts.test.ts`: `linkIdFor` es determinístico, cambia con el par, y `linkIdFor(pairKeyOf(...))` es igual en los dos órdenes de las puntas. `links-sync.test.ts`: un create con un `entityId` que no es `linkIdFor(pairKey)` se rechaza con `/derived from its pair/i`; un create con el id correcto aplica y un segundo create del mismo par desde otro dispositivo aplica sin crear segunda fila.

- [ ] **Step 2: Implementar**

`links.ts`: `export const LINK_NAMESPACE = '<uuid fijo>';` (un UUID v4 cualquiera, documentado como namespace) y `export function linkIdFor(pairKey: string) { return uuidV5(LINK_NAMESPACE, pairKey); }`.

`sync-service.ts`, en el `case 'link'` después de calcular `pairKey`: si `operation.entityId !== linkIdFor(pairKey)` → `rejected` con ese motivo. Antes de buscar la fila existente.

- [ ] **Step 3: Verificar y commitear**

Run: `cd apps/api && npx vitest run test/links-contracts.test.ts test/links-sync.test.ts && cd ../.. && npm run typecheck`

### Task 2: La reconciliación de menciones

**Files:**
- Create: `apps/mobile/src/lib/links/reconcile.ts`
- Modify: `apps/mobile/src/lib/notes/actions.ts` (`saveNoteAction`)
- Test: `apps/mobile/test/link-reconcile.test.ts`

**Interfaces:**
- Consumes: `mentionsOf`, `pairKeyOf`, `linkIdFor`, `store.listCached('link')`, `enqueueOperation`.
- Produces:
  - `type WantedLink = { id: string; fromType: 'note'; fromId: string; toType: LinkType; toId: string; origin: 'mention' }`
  - `linksForMentions(noteId: string, document: string): WantedLink[]`
  - `reconcileLinks(existing: Link[], wanted: WantedLink[]): { create: WantedLink[]; remove: Link[] }`

- [ ] **Step 1: Test que falla**

`link-reconcile.test.ts`: un documento con una mención produce un alta con id derivado; una mención quitada produce una baja **solo** si la fila existente tiene `origin: 'mention'`; una fila `origin: 'manual'` del mismo par no aparece en `remove`; sin cambios no hay altas ni bajas.

- [ ] **Step 2: Implementar y engancharlo**

`saveNoteAction`: después de encolar el update de la nota, si `changes.document !== undefined`, leer las filas `link` cacheadas de esa nota con `origin === 'mention'`, reconciliar, y encolar un `create` por alta (`origin: 'mention'`) y un `delete` por baja. Todo en el mismo outbox.

- [ ] **Step 3: Verificar y commitear**

Run: `cd apps/mobile && npx vitest run test/link-reconcile.test.ts && cd ../.. && npm run typecheck`

### Task 3: El panel

**Files:**
- Create: `apps/mobile/src/hooks/use-links.ts`, `apps/mobile/src/components/links/linked-entities-section.tsx`
- Modify: las cuatro pantallas: `note/[noteId].tsx`, `list/[listId].tsx` (la tarea), `collection/[collectionId].tsx`, `bookmark/[bookmarkId].tsx`
- Modify: `apps/mobile/src/lib/i18n/dictionaries.ts`
- Test: `apps/mobile/test/linked-entities.test.ts`

**Interfaces:**
- Consumes: `store.listCached('link')`, `linkIdFor`, `pairKeyOf`, y un selector propio del panel (no se toca `MentionPickerSheet`: su `MentionPick.type` es `MentionType`, y ampliarlo rompería el picker del diario o insertaría un chip que el parser rechaza). El selector del panel usa `LinkType` y lee los registros de mención más `list_item` y `collection`.
- Produces:
  - `useLinks(entity: { type: LinkType; id: string })` → `{ links, isLoading, link, unlink }`
  - `linkedRowsFor(links, side)` pura: dado un vínculo y un extremo, devuelve el otro extremo (`{type, id}`) y agrupa por tipo.
  - `LinkedEntitiesSection({ entity, types })`

- [ ] **Step 1: Test que falla**

`linked-entities.test.ts`: `linkedRowsFor` devuelve el otro extremo en las dos direcciones; agrupa por tipo; un vínculo con el mismo id en las dos puntas se descarta; un vínculo cuyo otro extremo no está en la caché se marca `unavailable` y no desaparece.

- [ ] **Step 2: Implementar el hook y la sección**

`useLinks` lee de la caché y se suscribe al store (patrón `useBookmarks`). `LinkedEntitiesSection`: título, chips por tipo con icono/emoji y nombre resuelto, "no disponible" apagado, "Nada enlazado todavía" con botón, acción de enlazar que abre el selector del panel, y desenlazar con confirmación que escribe un tombstone del vínculo, nunca de las entidades.

**Y el desenlazar tiene un límite, que es la decisión más importante de esta tarea:** un vínculo con `origin = 'mention'` **no se desenlaza desde el panel**. Su fuente es el texto de la nota; borrarlo aquí lo resucita en el siguiente guardado, porque el chip sigue en el documento. El panel lo muestra con la marca de que viene de una mención y no ofrece desenlazar; el camino es quitar el `@` de la nota.

- [ ] **Step 3: Montar en las cuatro pantallas**

Cada pantalla pasa su `{type, id}`. El nombre del chip se resuelve con `tituloDeBookmark`, `title` de nota/lista, `name` de colección/carpeta/espacio, y título del item + nombre de su lista.

- [ ] **Step 4: Verificar y commitear**

Run: `npm run check`.

### Task 4: Verificación conjunta

- [ ] Crear una nota con `@` a **otra nota** (o a un bookmark, o a una lista): el vínculo aparece en el panel de la nota **y** en el del destino. Una mención a una **fila de tarea** no existe —`MENTION_TYPES` no incluye `list_item`— y no es parte de esta entrega: `list_item` y `collection` se alcanzan desde el selector del panel.
- [ ] Quitar la mención y guardar: el vínculo desaparece de los dos lados.
- [ ] Añadir una mención, guardar, quitarla y volver a guardar **sin sincronizar en el medio**: no queda un vínculo fantasma.
- [ ] Enlazar a mano desde el panel de la tarea a una colección: aparece en los dos.
- [ ] Desenlazar: las dos entidades siguen existiendo.
- [ ] Web claro/oscuro con el arnés propio; Android para el panel (un chip que no aterriza no rompe nada).
