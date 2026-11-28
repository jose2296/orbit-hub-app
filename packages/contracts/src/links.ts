import { z } from 'zod';

import { syncableEntitySchema } from './api.js';
import { uuidSchema } from './common.js';
import { nodeAccessSchema } from './workspace.js';

/**
 * Los dos extremos de un vinculo.
 *
 * Es la union de las menciones y las colecciones: un vinculo nace de un chip en
 * una nota o se crea a mano, y en los dos casos las puntas son cosas que la app
 * sabe abrir. Un tipo que no se puede abrir seria un vinculo muerto, asi que el
 * conjunto es cerrado y no se toca sin una ruta detras.
 *
 * Los tipos son los mismos que `MENTION_TYPES` de `note-document.ts` mas
 * `list_item` y `collection`, que no se pueden mencionar pero si enlazar. La
 * duplicacion es a proposito: el dia que una mencion deje de ser un vinculo, lo
 * que cambia es la lista del extractor, no esta.
 */
export const LINK_TYPES = [
  'workspace',
  'folder',
  'list',
  'list_item',
  'note',
  'collection',
  'bookmark',
] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export const linkTypeSchema = z.enum(LINK_TYPES);

/**
 * De donde salio el vinculo.
 *
 * `mention` es un chip que alguien escribio en una nota: se deriva del documento
 * y se puede volver a derivar. `manual` es un acto explicito de la persona, y no
 * se puede reconstruir de nada, que es exactamente por lo que se guarda.
 */
export const linkOriginSchema = z.enum(['manual', 'mention']);
export type LinkOrigin = z.infer<typeof linkOriginSchema>;

export const linkSchema = syncableEntitySchema
  .extend({
    /** `null` = el vinculo no vive en ningun espacio y es solo de quien lo creo. */
    workspaceId: uuidSchema.nullable(),
    ownerId: uuidSchema.nullable(),
    fromType: linkTypeSchema,
    fromId: uuidSchema,
    toType: linkTypeSchema,
    toId: uuidSchema,
    origin: linkOriginSchema.default('manual'),
  })
  .extend(nodeAccessSchema.shape)
  /**
   * Un elemento no se enlaza consigo mismo.
   *
   * No es una regla de estilo: un vinculo que apunta a su origen se dibuja como
   * una relacion que no existe, y el grafo que lo recorre tiene que llevar un
   * conjunto de visitados para no quedarse dando vueltas. El tipo de las dos
   * puntas puede coincidir --una nota enlazada a otra nota--, lo que no puede
   * coincidir es el par.
   */
  .refine((value) => value.fromId !== value.toId, {
    message: 'A link cannot point at itself',
    path: ['toId'],
  });
export type Link = z.infer<typeof linkSchema>;

/**
 * La clave de un par, sin importar de que lado esta cada punta.
 *
 * Ordena los dos `"<type>:<id>"` por **unidades de codigo UTF-16**, con `<=`, y
 * no con `localeCompare`. La diferencia no es teorica: `localeCompare` compara
 * pesos de collation, y para el par mas natural del modelo --una lista y su
 * item-- da el orden contrario. En este motor:
 *
 *     "list:…".localeCompare("list_item:…")  →  1   (list va despues)
 *     "list:…" <= "list_item:…"              →  true (list va antes)
 *
 * Porque `:` y `_` son signos, y la collation no los ordena por su valor: los
 * ordena por peso, y ahi `_` va antes que `:`. Con `localeCompare`, la misma
 * lista y el mismo item producen dos claves distintas segun la version de ICU
 * del telefono y del servidor, que es exactamente lo unico que una clave
 * canonica no puede permitirse.
 *
 * `<=` compara valores, y esos son los mismos en todo motor de JavaScript que
 * corra el mismo string. Eso es lo que hace que la clave sea la misma en el
 * telefono, en el servidor y en la proxima plataforma.
 *
 * El separador es `|`, que no puede salir de un UUID, y por eso la clave se
 * puede volver a partir sin ambiguedad.
 */
export function pairKeyOf(
  fromType: LinkType,
  fromId: string,
  toType: LinkType,
  toId: string,
): string {
  const from = `${fromType}:${fromId}`;
  const to = `${toType}:${toId}`;
  return from <= to ? `${from}|${to}` : `${to}|${from}`;
}
