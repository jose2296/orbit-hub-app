import type { LinkType } from '@orbit-hub/contracts';

import type { TranslationKey } from '@/lib/i18n';

/**
 * El nombre de cada tipo de cosa, para el panel y su selector.
 *
 * Un mapa y no `t(\`links.type.${type}\`)`: una clave compuesta con una plantilla
 * no la ve el compilador, y el dia que un tipo cambie de nombre la pantalla
 * imprimiria `links.type.algo` en crudo. Aqui la clave es literal y el tipo la
 * exige.
 */
export const LINK_TYPE_KEY: Record<LinkType, TranslationKey> = {
  workspace: 'links.type.workspace',
  folder: 'links.type.folder',
  list: 'links.type.list',
  list_item: 'links.type.list_item',
  note: 'links.type.note',
  collection: 'links.type.collection',
  bookmark: 'links.type.bookmark',
};
