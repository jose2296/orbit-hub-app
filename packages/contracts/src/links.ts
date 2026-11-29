import { z } from 'zod';

import { syncableEntitySchema } from './api.js';
import { uuidSchema } from './common.js';
import { uuidV5 } from './uuid-v5.js';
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

/**
 * Las puntas de un vinculo y de donde salio.
 *
 * Es el reclamo que manda el cliente, y no lleva espacio ni dueno: esas dos
 * columnas las deriva el servidor de las puntas, asi que un create por sync no
 * las conoce. Por eso esta parte del contrato vive sola y el create la valida
 * tal cual.
 */
const linkEndsShape = {
  fromType: linkTypeSchema,
  fromId: uuidSchema,
  toType: linkTypeSchema,
  toId: uuidSchema,
  origin: linkOriginSchema.default('manual'),
};

/** Dos ids que solo difieren en mayusculas son el mismo elemento. */
function pointsAtItself(value: { fromId: string; toId: string }): boolean {
  return value.fromId.toLowerCase() === value.toId.toLowerCase();
}

/** Un vinculo no apunta a su origen; la explicacion esta en `linkSchema`. */
export const linkClaimSchema = z.object(linkEndsShape).refine(
  (value) => !pointsAtItself(value),
  {
    message: 'A link cannot point at itself',
    path: ['toId'],
  },
);
export type LinkClaim = z.infer<typeof linkClaimSchema>;

export const linkSchema = syncableEntitySchema
  .extend({
    /** `null` = el vinculo no vive en ningun espacio y es solo de quien lo creo. */
    workspaceId: uuidSchema.nullable(),
    ownerId: uuidSchema.nullable(),
    ...linkEndsShape,
  })
  .extend(nodeAccessSchema.shape)
  /**
   * Un elemento no se enlaza consigo mismo.
   *
   * No es una regla de estilo: un vinculo que apunta a su origen se dibuja como
   * una relacion que no existe, y el grafo que lo recorre tiene que llevar un
   * conjunto de visitados para no quedarse dando vueltas. El tipo de las dos
   * puntas puede coincidir --una nota enlazada a otra nota--, lo que no puede
   * coincidir es el par. La comparacion ignora mayusculas: el id de un elemento
   * es el mismo escrito `AA` que `aa`, y dos ids que solo difieren ahi pasan el
   * contrato y mueren en el CHECK de la tabla con un mensaje del driver.
   */
  .refine((value) => !pointsAtItself(value), {
    message: 'A link cannot point at itself',
    path: ['toId'],
  })
  /**
   * Un vinculo vive en un espacio o es de una persona, y **exactamente una** de
   * las dos cosas.
   *
   * Sin esto el contrato aceptaba las dos columnas puestas --y las dos en
   * `null`--: la fila de un espacio con dueno se lee por dos caminos de acceso
   * que no coinciden, y una sin ninguna de las dos no le pertenece a nadie. La
   * regla tambien esta en el CHECK de la tabla; aca esta para que el cliente no
   * pueda creer que mando algo valido.
   */
  .refine((value) => (value.workspaceId === null) !== (value.ownerId === null), {
    message: 'A link lives in a workspace or belongs to a person, never both and never neither',
    path: ['ownerId'],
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
 *
 * Los ids se normalizan a minusculas antes de ordenar y de unir. `z.uuid()`
 * acepta mayusculas y Postgres guarda un `uuid` en minusculas, asi que sin esta
 * linea el mismo par escrito desde dos dispositivos producia dos claves
 * distintas, y la tabla tenia dos filas del mismo vinculo. Despues de que hay
 * filas las claves ya no se pueden reescribir: la normalizacion va aca, en el
 * unico lugar que las produce.
 */
export function pairKeyOf(
  fromType: LinkType,
  fromId: string,
  toType: LinkType,
  toId: string,
): string {
  const from = `${fromType}:${fromId.toLowerCase()}`;
  const to = `${toType}:${toId.toLowerCase()}`;
  return from <= to ? `${from}|${to}` : `${to}|${from}`;
}

/**
 * El namespace en el que se derivan los ids de los vinculos.
 *
 * Un UUID v4 cualquiera, fijo para siempre y **documentado como namespace**: no
 * se deriva de ninguna pareja ni de ninguna persona, porque cambiarlo mueve cada
 * id y los vinculos ya sincronizados quedan sin fila a la que volver. Un UUID v5
 * necesita un namespace que exista en todos los dispositivos sin consultarlo, y
 * este es el mismo numero que el del diario en espiritu: una constante, no un
 * calculo.
 */
export const LINK_NAMESPACE = '3f1c8c62-5b1a-4b7e-9c2d-6f0a4d8e2b71';

/**
 * El id de un vinculo, derivado de la pareja y no inventado por el cliente.
 *
 * Dos dispositivos que crean el mismo par sin haberse visto tienen que fabricar
 * el mismo id. Si cada uno mandara el suyo, el servidor guardaria la fila del
 * primero y el segundo se quedaria con la operacion aplicada sobre una fila que
 * su cache nunca recibe: el fantasma que encontro la revision de la etapa 1. El
 * servidor comprueba el id contra esta misma funcion antes de escribir.
 *
 * La entrada es la clave canonica, asi que las dos direcciones del par dan el
 * mismo id y las mayusculas de los ids ya estan normalizadas ahi.
 */
export function linkIdFor(pairKey: string): string {
  return uuidV5(LINK_NAMESPACE, pairKey);
}
