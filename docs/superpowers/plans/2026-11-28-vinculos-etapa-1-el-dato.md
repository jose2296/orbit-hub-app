# Vínculos entre entidades — Etapa 1: el dato

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que exista una entidad `link` sincronizable que una dos elementos de la app con pareja canónica, permisos por extremo y proyección en el pull, sin ninguna interfaz todavía.

**Architecture:** tabla `links` con las columnas de toda entidad de sync más `from_type/from_id`, `to_type/to_id`, `origin` y `pair_key` único. El servidor calcula la clave, resuelve el espacio de cada extremo y decide si el vínculo es de espacio o personal. El cliente todavía no la usa: esta etapa se prueba con tests de contrato y de API.

**Tech Stack:** TypeScript, Zod (`packages/contracts`), Drizzle + PostgreSQL, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-28-vinculos-entre-entidades-design.md`

## Global Constraints

- Los comentarios van en español neutro y los identificadores en inglés, siguiendo los archivos vecinos.
- Un contrato nunca declara más ancho ni más valores que su columna: el ancho sale de `apps/api/src/db/content-schema.ts`, no se inventa en el contrato.
- `pair_key` se calcula **solo** en el servidor (`case 'link'`), nunca se acepta del cliente.
- No se agrega ninguna entidad al cache local: `cached_entities` ya indexa por nombre de entidad.
- `npm run typecheck`, `npm run test` y `npm run check` desde la raíz; Conventional Commits sin atribución a IA.
- Esta etapa no agrega pantallas ni componentes. Si una tarea pide UI, está mal ubicada.

## Review Focus

1. **Dos vínculos del mismo par con las puntas invertidas.** Se espera una sola fila: `A→B` y `B→A` comparten `pair_key`. Lo fija el test de la tarea 3.
2. **Un vínculo entre dos espacios distintos.** Se espera `rejected` con motivo, nunca una fila personal silenciosa. Lo fija la tarea 3.
3. **Un vínculo con un extremo personal ajeno.** Se espera rechazo: no se enlaza el bookmark privado de otra persona. Lo fija la tarea 3.
4. **Un vínculo personal en el pull de otra persona.** Se espera que no aparezca. Lo fija la tarea 4.
5. **Enlazar algo ya enlazado.** Se espera no-op (`applied` con la versión existente) o revivir una fila tombstoned, nunca un error ni una segunda fila. Lo fija la tarea 3.

---

### Task 1: El contrato del vínculo y el extractor de menciones

**Files:**
- Create: `packages/contracts/src/links.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/src/note-document.ts` (después de `MENTION_TYPES`, ~línea 97, y al final del archivo para el extractor)
- Test: `apps/api/test/links-contracts.test.ts`

**Interfaces:**
- Consumes: `syncableEntitySchema`, `uuidSchema`, `MENTION_TYPES`/`MentionType`, `tokenize` (privado del módulo `note-document.ts`, usable porque el extractor vive ahí).
- Produces:
  - `LINK_TYPES = ['workspace','folder','list','list_item','note','collection','bookmark'] as const` y `type LinkType`
  - `linkOriginSchema = z.enum(['manual','mention'])`, `type LinkOrigin`
  - `linkSchema` (ver abajo) y `type Link`
  - `pairKeyOf(fromType: LinkType, fromId: string, toType: LinkType, toId: string): string`
  - `mentionsOf(document: string): { type: MentionType; id: string }[]`

- [ ] **Step 1: Write the failing tests**

`apps/api/test/links-contracts.test.ts`:

```ts
import { linkSchema, mentionsOf, pairKeyOf } from '@orbit-hub/contracts';
import { describe, expect, it } from 'vitest';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('el contrato de un vínculo', () => {
  it('acepta un par valido del mismo espacio', () => {
    const parsed = linkSchema.parse({
      id: crypto.randomUUID(),
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      workspaceId: crypto.randomUUID(),
      ownerId: null,
      fromType: 'note',
      fromId: A,
      toType: 'list_item',
      toId: B,
      origin: 'manual',
      role: 'editor',
      shared: false,
    });
    expect(parsed.fromType).toBe('note');
    expect(parsed.origin).toBe('manual');
  });

  it('rechaza un tipo fuera del conjunto', () => {
    expect(() => linkSchema.parse({ ...base(), fromType: 'dashboard' })).toThrow();
  });

  it('rechaza el mismo elemento en las dos puntas', () => {
    expect(() => linkSchema.parse({ ...base(), toType: 'note', toId: A })).toThrow();
  });

  it('rechaza un origin que no es mention ni manual', () => {
    expect(() => linkSchema.parse({ ...base(), origin: 'sync' })).toThrow();
  });

  it('la clave del par no depende del orden de las puntas', () => {
    expect(pairKeyOf('note', A, 'list_item', B)).toBe(pairKeyOf('list_item', B, 'note', A));
    expect(pairKeyOf('note', A, 'list_item', B)).toBe(`list_item:${B}|note:${A}`);
  });
});

describe('mentionsOf', () => {
  const mention = (type: string, id: string) =>
    `<p><mention text="x" indicator="@" type="${type}" id="${id}">x</mention></p>`;

  it('devuelve las menciones en orden y sin repetir', () => {
    const document = mention('list', A) + mention('note', B) + mention('list', A);
    expect(mentionsOf(document)).toEqual([
      { type: 'list', id: A },
      { type: 'note', id: B },
    ]);
  });

  it('un documento invalido devuelve vacio y no lanza', () => {
    expect(mentionsOf('<p><mention type="nope">x</mention></p>')).toEqual([]);
  });
});
```

`base()` es un helper local del archivo que devuelve el objeto válido de arriba; escribilo con `id: crypto.randomUUID()` y el resto fijo.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/api && npx vitest run test/links-contracts.test.ts`
Expected: FAIL — `@orbit-hub/contracts` no exporta `linkSchema`, `pairKeyOf` ni `mentionsOf`.

- [ ] **Step 3: Implement the contract**

`packages/contracts/src/links.ts`:

```ts
export const LINK_TYPES = [
  'workspace', 'folder', 'list', 'list_item', 'note', 'collection', 'bookmark',
] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export const linkTypeSchema = z.enum(LINK_TYPES);

export const linkOriginSchema = z.enum(['manual', 'mention']);
export type LinkOrigin = z.infer<typeof linkOriginSchema>;

export const linkSchema = syncableEntitySchema
  .extend({
    workspaceId: uuidSchema.nullable(),
    ownerId: uuidSchema.nullable(),
    fromType: linkTypeSchema,
    fromId: uuidSchema,
    toType: linkTypeSchema,
    toId: uuidSchema,
    origin: linkOriginSchema.default('manual'),
  })
  .extend(nodeAccessSchema.shape)
  .refine((value) => value.fromId !== value.toId, {
    message: 'A link cannot point at itself',
    path: ['toId'],
  });
```

`pairKeyOf` ordena los dos `"<type>:<id>"` con `localeCompare` y los une con `|`. Se compara con `localeCompare` y no con `<` porque el orden tiene que ser el mismo en el teléfono y en el servidor, y el de `<` sobre UTF-16 ya coincide pero no es lo que nadie lee.

- [ ] **Step 4: Implement `mentionsOf`**

En `note-document.ts`, al final:

```ts
export function mentionsOf(document: string): { type: MentionType; id: string }[] {
  const problems: DocumentProblem[] = [];
  const tokens = tokenize(document, problems);
  if (problems.length > 0) return [];
  const seen = new Set<string>();
  const found: { type: MentionType; id: string }[] = [];
  for (const token of tokens) {
    if (token.kind !== 'open' || token.name !== 'mention') continue;
    const type = token.attributes['type'] as MentionType | undefined;
    const id = token.attributes['id'];
    if (!type || !id) continue;
    const key = `${type}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ type, id });
  }
  return found;
}
```

Comentario de cabecera en español: por qué devuelve `[]` en vez de lanzar (el validador es la frontera y una nota inválida no llega a guardarse) y por qué deduplica (dos chips al mismo elemento son un vínculo, no dos).

- [ ] **Step 5: Export and run**

Agregar `export * from './links.js'` en `packages/contracts/src/index.ts`. Run: `cd apps/api && npx vitest run test/links-contracts.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/contracts/src/links.ts packages/contracts/src/index.ts packages/contracts/src/note-document.ts apps/api/test/links-contracts.test.ts
git commit -m "feat(contracts): contrato de vinculo y extractor de menciones"
```

---

### Task 2: La tabla y su migración

**Files:**
- Modify: `apps/api/src/db/content-schema.ts` (después de `bookmarks` y sus relations, ~línea 600)
- Create: migración generada en `apps/api/drizzle/`
- Test: `apps/api/test/links-table.test.ts`

**Interfaces:**
- Consumes: los helpers de columna que el archivo ya usa (`uuid`, `text`, `integer`, `timestamp`, `check`, `sql`).
- Produces: `links` (tabla Drizzle), `linksRelations`, `type LinkRow = typeof links.$inferSelect`.

- [ ] **Step 1: Write the failing test**

Espejo de `apps/api/test/bookmarks-table.test.ts` (leélo y seguí su forma): la tabla tiene las columnas de sync, `pair_key` es `not null`, el índice único existe, y el CHECK `links_owner_or_workspace` rechaza una fila con las dos columnas nulas y acepta una con una sola.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/api && npx vitest run test/links-table.test.ts`
Expected: FAIL — la tabla no existe.

- [ ] **Step 3: Implement the table**

```ts
export const links = pgTable(
  'links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'cascade' }),
    fromType: varchar('from_type', { length: 16 }).$type<LinkType>().notNull(),
    fromId: uuid('from_id').notNull(),
    toType: varchar('to_type', { length: 16 }).$type<LinkType>().notNull(),
    toId: uuid('to_id').notNull(),
    origin: varchar('origin', { length: 8 }).$type<LinkOrigin>().notNull().default('manual'),
    pairKey: text('pair_key').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    uniqueIndex('links_pair_key_idx').on(table.pairKey),
    index('links_workspace_updated_at_idx').on(table.workspaceId, table.updatedAt),
    index('links_owner_idx').on(table.ownerId),
    index('links_from_idx').on(table.fromType, table.fromId),
    index('links_to_idx').on(table.toType, table.toId),
    check('links_owner_or_workspace', sql`${table.workspaceId} is not null or ${table.ownerId} is not null`),
    check('links_not_self', sql`${table.fromId} <> ${table.toId}`),
  ],
);
```

`from_type`/`to_type` en `varchar(16)` porque el más largo es `collection` (10), no `list_item` (9): un contrato más ancho que su columna falla en el `INSERT`, y escribir el máximo equivocado es cómo se achica la columna de más algún día.

- [ ] **Step 4: Generate the migration**

Run: `cd apps/api && npm run db:generate`
Expected: un archivo nuevo en `apps/api/drizzle/` con `CREATE TABLE "links"` y sus índices. Leélo: solo tablas nuevas, ningún `ALTER` sobre otra cosa.

- [ ] **Step 5: Run test and typecheck**

Run: `cd apps/api && npx vitest run test/links-table.test.ts && cd ../.. && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/db/content-schema.ts apps/api/drizzle apps/api/test/links-table.test.ts
git commit -m "feat(api): tabla links con pareja canonica y permisos por extremo"
```

---

### Task 3: Escribir un vínculo por el sync

**Files:**
- Modify: `packages/contracts/src/sync.ts:4-17` (`syncEntitySchema`)
- Modify: `apps/api/src/db/constants.ts` (`SYNC_WRITABLE_FIELDS`)
- Modify: `apps/api/src/modules/sync/sync-service.ts` (nuevo `case 'link'` junto a `case 'bookmark'`, ~línea 1189)
- Modify: `apps/api/src/modules/sync/sync-repository.ts` (`table()` switch, ~línea 157, para que `findEntity` encuentre un `link`)
- Test: `apps/api/test/links-sync.test.ts`

**Interfaces:**
- Consumes: `linkSchema`, `pairKeyOf`, `LINK_TYPES` (tarea 1); `links` (tarea 2); `assertCanWrite`, `findEntity`, `insertEntity`, `updateEntity`, `sanitisePayload`.
- Produces: `syncEntitySchema` acepta `'link'`; `SYNC_WRITABLE_FIELDS.link = ['fromType','fromId','toType','toId','origin']`; un `case 'link'` que resuelve las dos puntas y decide espacio o personal.

- [ ] **Step 1: Write the failing tests**

`apps/api/test/links-sync.test.ts`, con los helpers del archivo `bookmarks-sync.test.ts` (creá las entidades por la API de test que ese archivo ya usa):

```ts
it('enlaza una nota con una tarea del mismo espacio', async () => {
  const { workspaceId, noteId, itemId } = await notaYTarea();
  const push = await enlazar(workspaceId, { fromType: 'note', fromId: noteId, toType: 'list_item', toId: itemId });
  expect(push.status).toBe('applied');
  const filas = await pullDelEspacio(workspaceId);
  expect(filas).toContainEqual(expect.objectContaining({ entity: 'link' }));
});

it('las dos direcciones del mismo par son una sola fila', async () => {
  const { workspaceId, noteId, itemId } = await notaYTarea();
  await enlazar(workspaceId, { fromType: 'note', fromId: noteId, toType: 'list_item', toId: itemId });
  const segunda = await enlazar(workspaceId, { fromType: 'list_item', fromId: itemId, toType: 'note', toId: noteId });
  expect(segunda.status).toBe('applied');
  expect(await contarLinks(workspaceId)).toBe(1);
});

it('rechaza un vinculo entre dos espacios distintos', async () => {
  const { noteId } = await notaYTarea();
  const otro = await espacioCon({ item: true });
  const push = await enlazar(otro.workspaceId, { fromType: 'note', fromId: noteId, toType: 'list_item', toId: otro.itemId });
  expect(push.status).toBe('rejected');
});

it('un bookmark personal se enlaza como vinculo personal', async () => {
  const { itemId, workspaceId } = await notaYTarea();
  const { bookmarkId } = await bookmarkSinEspacio();
  const push = await enlazar(workspaceId, { fromType: 'bookmark', fromId: bookmarkId, toType: 'list_item', toId: itemId });
  expect(push.status).toBe('applied');
  expect(await contarLinksDelEspacio(workspaceId)).toBe(0);
});

it('no enlaza el bookmark personal de otra persona', async () => {
  const { itemId, workspaceId } = await notaYTarea();
  const ajeno = await bookmarkSinEspacioDeOtraPersona();
  const push = await enlazar(workspaceId, { fromType: 'bookmark', fromId: ajeno, toType: 'list_item', toId: itemId });
  expect(push.status).toBe('rejected');
});

it('un viewer no puede enlazar', async () => {
  const { workspaceId, noteId, itemId } = await notaYTarea({ rol: 'viewer' });
  const push = await enlazar(workspaceId, { fromType: 'note', fromId: noteId, toType: 'list_item', toId: itemId });
  expect(push.status).toBe('rejected');
});
```

Las funciones `notaYTarea`, `enlazar`, `espacioCon`, `bookmarkSinEspacio`, `contarLinks` son utilidades locales del archivo nuevo; construilas sobre lo que `bookmarks-sync.test.ts` ya usa para crear un espacio, una nota, una lista con un item y un bookmark. No agregues utilidades compartidas.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/api && npx vitest run test/links-sync.test.ts`
Expected: FAIL — `syncEntitySchema` no acepta `'link'`.

- [ ] **Step 3: Implement the wiring**

- `sync.ts`: agregar `'link'` al final de `syncEntitySchema`.
- `constants.ts`: `link: ['fromType', 'fromId', 'toType', 'toId', 'origin']`. `pairKey`, `workspaceId` y `ownerId` **no** son escribibles: los calcula el servidor.
- `sync-repository.ts`: `case 'link': return links;` en el `switch` de `table()`.

- [ ] **Step 4: Implement the `case 'link'`**

Reglas, en este orden, y cada una con su motivo escrito:

1. Validar las dos puntas con `linkSchema` (tipo cerrado, ids distintos, `origin` del enum).
2. Resolver cada extremo con `findEntity(tipo, id)`. Si no existe, `rejected`.
3. Obtener el `workspaceId` de cada extremo: `workspace` → su `id`; `folder`/`list`/`note`/`collection` → su columna `workspaceId`; `list_item` → el `workspaceId` de su lista; `bookmark` → su columna, que puede ser `null`.
4. Si las dos puntas son de espacios distintos y no nulos → `rejected` con el motivo "un vínculo cruza espacios" (respuesta a la primera pregunta del spec).
5. Si algún extremo es personal: el vínculo es personal (`ownerId = userId`, `workspaceId = null`) y **solo si ese extremo pertenece a `userId`**. Un bookmark personal ajeno es `rejected`.
6. Si los dos son de espacio: `assertCanWrite(workspaceId, userId)` y `workspaceId` seteado, `ownerId` nulo.
7. Calcular `pairKey` con `pairKeyOf`. Buscar una fila con esa clave: si existe y está viva → devolver `applied` con su versión, sin escribir; si existe tombstoned → revivirla (bump de versión, `deleted_at: null`, actualizar `origin` si hace falta); si no existe → insertar.

- [ ] **Step 5: Run tests and typecheck**

Run: `cd apps/api && npx vitest run test/links-sync.test.ts && cd ../.. && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/contracts/src/sync.ts apps/api/src/db/constants.ts apps/api/src/modules/sync/sync-service.ts apps/api/src/modules/sync/sync-repository.ts apps/api/test/links-sync.test.ts
git commit -m "feat(api): escribir vinculos por sync con permisos por extremo"
```

---

### Task 4: El pull entrega los vínculos

**Files:**
- Modify: `apps/api/src/modules/sync/sync-repository.ts` (bloque de proyección después del de `bookmark`, ~línea 1430)
- Test: `apps/api/test/links-sync.test.ts` (mismo archivo: el pull es la segunda mitad de la misma pregunta)

**Interfaces:**
- Consumes: `links` (tarea 2), el patrón del bloque de `collection`/`bookmark` (`accesoDe`, `rolesPorEspacio`, `memberWorkspaceIds`, `espaciosConcedidos`).
- Produces: los cambios de entidad `link` en el pull, con `role`/`shared` calculados por `accesoDe`.

- [ ] **Step 1: Write the failing tests**

En `links-sync.test.ts`:

```ts
it('el vinculo personal no aparece en el pull de otra persona', async () => {
  const { workspaceId, itemId } = await notaYTarea();
  const { bookmarkId } = await bookmarkSinEspacio();
  await enlazar(workspaceId, { fromType: 'bookmark', fromId: bookmarkId, toType: 'list_item', toId: itemId });

  const deOtra = await pullComoOtraPersona(workspaceId);
  expect(deOtra.filter((c) => c.entity === 'link')).toEqual([]);
});

it('el vinculo de un espacio llega a cualquier miembro', async () => {
  const { workspaceId, noteId, itemId } = await notaYTarea();
  await enlazar(workspaceId, { fromType: 'note', fromId: noteId, toType: 'list_item', toId: itemId });

  const deUnMiembro = await pullComoMiembro(workspaceId);
  expect(deMiembro.filter((c) => c.entity === 'link')).toHaveLength(1);
});

it('un vinculo borrado llega como tombstone', async () => {
  const { workspaceId, noteId, itemId } = await notaYTarea();
  const { linkId } = await enlazar(workspaceId, { fromType: 'note', fromId: noteId, toType: 'list_item', toId: itemId });
  await borrarLink(workspaceId, linkId);

  const cambios = await pullComoMiembro(workspaceId);
  const link = cambios.find((c) => c.entity === 'link');
  expect(link?.record['deletedAt']).not.toBeNull();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/api && npx vitest run test/links-sync.test.ts`
Expected: FAIL — el pull no proyecta `link`.

- [ ] **Step 3: Implement the projection**

Copiar la forma del bloque de `collection` (`sync-repository.ts:1310-1345`): consultar `links` filtrando por `inArray(links.workspaceId, memberWorkspaceIds)` **o** `inArray(links.workspaceId, espaciosConcedidos)` **o** `eq(links.ownerId, userId)`; ordenar por `updatedAt` ascendente; limitar al cupo restante; empujar cada fila con `accesoDe` sobre su `workspaceId`.

El `OR ownerId` es el que hace que un vínculo personal llegue a su dueño, y es la diferencia con el bloque de bookmarks —que resuelve lo personal por otra vía—. Escribilo con su comentario: sin esa rama el vínculo personal existe y no llega nunca.

- [ ] **Step 4: Run tests and typecheck**

Run: `cd apps/api && npx vitest run test/links-sync.test.ts && cd ../.. && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/sync/sync-repository.ts apps/api/test/links-sync.test.ts
git commit -m "feat(api): el pull entrega los vinculos con su acceso"
```

---

### Task 5: Cierre de la etapa

**Files:**
- Modify: `docs/architecture/data-model.md` (tabla de contenido y el diagrama de relaciones)
- Modify: `docs/architecture/offline-sync.md` (una fila en la tabla de proyecciones: `link` no deriva nada, la tabla lo tiene todo)

**Interfaces:**
- Consumes: todo lo anterior.

- [ ] **Step 1: Run the full suite**

Run: `npm run check`
Expected: PASS typecheck, API, mobile, scripts y `expo config`. Si algo ya fallaba en `main`, anotalo como fallo ambiental y no como regresión.

- [ ] **Step 2: Update the docs**

`data-model.md`: agregar `links` a la tabla de contenido con las cuatro columnas propias y la razón de `pair_key`; y una línea en el diagrama con flechas hacia nada, porque un vínculo no cuelga de la jerarquía sino que la cruza. `offline-sync.md`: la fila de proyección para `link`.

- [ ] **Step 3: Commit**

```bash
git add docs/architecture/data-model.md docs/architecture/offline-sync.md
git commit -m "docs(architecture): el grafo de vinculos"
```
