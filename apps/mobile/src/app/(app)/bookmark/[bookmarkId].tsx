import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Image, Linking, Pressable, View } from "react-native";

import type { Bookmark } from "@orbit-hub/contracts";

import { DocumentView } from "@/components/bookmarks/document-view";
import { LinkedEntitiesSection } from "@/components/links/linked-entities-section";
import { safeLinkTarget } from "@/lib/bookmarks/safe-link";
import { Button } from "@/components/ui/button";
import { useHeaderAction } from "@/components/ui/header-action";
import { Screen } from "@/components/ui/screen";
import { AppText } from "@/components/ui/text";
import { useBookmark } from "@/hooks/use-bookmarks";
import { fetchBookmarkDocument, triggerExtract } from "@/lib/api/bookmarks";
import { toggleBookmarkDone } from "@/lib/bookmarks/actions";
import { puedeEscribir } from "@/lib/bookmarks/writability";
import { useTranslation } from "@/lib/i18n";
import { useTheme } from "@/theme";

export type RamaLector = "esqueleto" | "pendiente" | "lista" | "metadata" | "fallida";

/**
 * Que rama pinta el lector, solo con la fila y el cargando.
 *
 * Pura y exportada para probarse sin React: las cuatro ramas del contrato mas
 * el esqueleto, que cubre cargando y fila ausente (borrada o aun sin llegar).
 * Un quinto estado no compila aqui, que es mejor que pintarse sin rama.
 */
export function ramaLector(bookmark: Bookmark | null, isLoading: boolean): RamaLector {
  if (isLoading || !bookmark) return "esqueleto";
  switch (bookmark.extractionState) {
    case "pending":
      return "pendiente";
    case "ready":
      return "lista";
    case "metadata_only":
      return "metadata";
    case "failed":
      return "fallida";
  }
}

/**
 * Pide la extraccion si el bookmark sigue pendiente y aun no se pidio.
 *
 * Exportada y con el conjunto fuera para probarse sin montar: la primera vez
 * dispara, la segunda con el mismo conjunto ya no. El conjunto vive en un ref
 * de la pantalla, asi que cada montaje dispara una vez por id como mucho.
 */
export function disparoSiPendiente(bookmark: Bookmark | null, disparados: Set<string>): void {
  if (!bookmark || bookmark.extractionState !== "pending") return;
  if (disparados.has(bookmark.id)) return;
  disparados.add(bookmark.id);
  triggerExtract(bookmark.id);
}

/**
 * El lector de un enlace guardado, con sus cuatro estados.
 *
 * Lee de la cache y de nada mas, como la lista: la app sirve igual sin red.
 * El texto sale de la fila completa (`document`), y la fila cacheada puede no
 * traerlo porque el listado REST recorta `document` y `plainText` (pesan hasta
 * 512 KB y la lista no los usa). No se pide `GET /:id` aqui a proposito:
 *
 * - Un fetch romperia la regla local-first: sin red el lector quedaria vacio
 *   en vez de leer lo que ya tiene, que es justo lo que esta pantalla promete.
 * - El texto llega solo por el pull (fase 2), asi que hay una sola fuente de
 *   verdad y no dos compitiendo (cache recortada contra detalle fresco).
 * - Mientras el pull no llega, un `ready` sin documento ensena metadata y un
 *   aviso, no un hueco: la fila recortada no es un dato roto.
 *
 * `metadata_only` no es un fallo (un video no es un articulo) y por eso se
 * muestra sin disculpa y sin boton de reintentar: reintentar no lo arregla.
 */
export default function BookmarkReaderScreen() {
  const { bookmarkId } = useLocalSearchParams<{ bookmarkId: string }>();
  const id = bookmarkId ?? null;
  const { bookmark, isLoading } = useBookmark(id);
  const theme = useTheme();
  const t = useTranslation();

  // Al montar y si sigue pendiente: fire-and-forget, sin await y sin toast.
  // Sin red no pasa nada y el estado sigue `pending`, que ya dice que pasa.
  const disparados = useRef(new Set<string>());
  useEffect(() => {
    disparoSiPendiente(bookmark, disparados.current);
  }, [bookmark]);

  // El unico destino que el boton puede abrir, o nulo si la URL no es
  // http(s). El guardado acepta esquema opcional, asi que la fila puede
  // traer `javascript:` o texto sin esquema: eso no se abre, se oculta.
  // Mismo predicado que `DocumentView`, importado y no copiado.
  const destinoSeguro = bookmark ? safeLinkTarget(bookmark.url) : null;

  const abrirOriginal = useCallback(() => {
    if (!destinoSeguro) return;
    // El fallo no se anuncia: si el sistema no puede abrir el enlace no hay
    // nada que la pantalla pueda arreglar, y un toast lo diria dos veces.
    void Linking.openURL(destinoSeguro).catch(() => {});
  }, [destinoSeguro]);

  // A ready page whose cached row has no text (the list drops it): ask once for the
  // full document so reading mode works without waiting for a sync. Best effort.
  const [documentoRemoto, setDocumentoRemoto] = useState<string | null>(null);
  const pedidos = useRef(new Set<string>());
  useEffect(() => {
    if (!bookmark || bookmark.extractionState !== "ready" || bookmark.document.length > 0) return;
    if (pedidos.current.has(bookmark.id)) return;
    pedidos.current.add(bookmark.id);
    void fetchBookmarkDocument(bookmark.id).then(setDocumentoRemoto);
  }, [bookmark]);

  const reintentar = useCallback(() => {
    if (!bookmark) return;
    triggerExtract(bookmark.id);
  }, [bookmark]);

  /*
    La cabecera del lector: abrir el original y marcar como leido.

    ------------------------------------------------------------------
    POR QUE EL ORDEN ES ESE
    ------------------------------------------------------------------

    El toque que ya existia —abrir el original— **conserva su sitio**, pegado al
    borde derecho: lo que se mueve deja de encontrarse. El control nuevo entra a la
    izquierda porque es el secundario de la pantalla, y un dedo que ya sabia donde
    estaba el otro no tiene que reaprenderlo.

    ------------------------------------------------------------------
    Y POR QUE EL VERBO SE INVIERTE
    ------------------------------------------------------------------

    Porque es una casilla, la misma que marca y desmarca: una etiqueta fija diria
    "marcar como leido" sobre un enlace que ya esta leido, y el lector de pantalla
    anunciaria la accion contraria a la que va a hacer. Los dos verbos ya existen
    en el diccionario y son los mismos que nombran la casilla de la fila.

    Y sin destino seguro el boton del original no se pinta —un `javascript:` en la
    cabecera es el mismo riesgo que en el cuerpo—, pero el de marcar si: leer no
    necesita que la URL se pueda abrir.

    Y el de marcar **solo si el enlace se puede escribir**: un viewer veria la
    casilla cambiar y el servidor rechazaria la escritura en el proximo push. La
    regla es la misma que la de la fila y la del menu, y vive en `puedeEscribir`.
  */
  const accionCabecera = useCallback(
    () =>
      bookmark ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: theme.spacing.xs,
          }}
        >
          {puedeEscribir(bookmark) ? (
            <Button
              testID="bookmark-done-button"
              label={t(bookmark.completed ? "bookmarks.markNotDone" : "bookmarks.markDone")}
              variant="ghost"
              size="sm"
              icon={bookmark.completed ? "checkmark-circle" : "ellipse-outline"}
              iconOnly
              fullWidth={false}
              onPress={() => void toggleBookmarkDone(bookmark)}
            />
          ) : null}
          {destinoSeguro ? (
            <Pressable
              testID="bookmark-open-original"
              accessibilityRole="button"
              accessibilityLabel={t("bookmarks.reader.openOriginal")}
              /*
                Solo a la derecha, arriba y abajo: el boton mide 24 y el de al
                lado 36, separados por 4. Con `8` simetrico el area del original
                invadia la casilla por la izquierda y un toque en su borde podia
                sacar a la persona de la app.
              */
              hitSlop={{
                top: theme.spacing.sm,
                bottom: theme.spacing.sm,
                right: theme.spacing.sm,
                left: 0,
              }}
              onPress={abrirOriginal}
              style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1 }]}
            >
              <Ionicons name="open-outline" size={24} color={theme.colors.text} />
            </Pressable>
          ) : null}
        </View>
      ) : null,
    // Todo lo que este bloque pinta va en la lista: `bookmark` decide el icono y
    // el verbo, y `theme` y `t` los escriben.
    [abrirOriginal, bookmark, destinoSeguro, t, theme],
  );
  useHeaderAction(accionCabecera, [accionCabecera]);

  const rama = ramaLector(bookmark, isLoading);

  if (rama === "esqueleto") {
    return (
      <Screen width="reading">
        <View
          testID="bookmark-skeleton"
          style={{ gap: theme.spacing.md }}
        >
          <Esqueleto alto={20} ancho="70%" />
          <Esqueleto alto={14} ancho="40%" />
          <Esqueleto alto={120} />
          <Esqueleto alto={14} />
          <Esqueleto alto={14} ancho="85%" />
        </View>
      </Screen>
    );
  }

  // Desde aqui `bookmark` existe: la guarda es `ramaLector`, no un `!` suelto.
  const fila = bookmark as Bookmark;
  const host = hostDe(fila.url);
  const titulo = fila.title.length > 0 ? fila.title : host || fila.url;
  const fecha = fechaDe(fila.updatedAt);
  const lineaMeta = [host, fecha].filter((parte) => parte.length > 0).join(" · ");

  /*
    Lo enlazado con este bookmark, y por que es un nodo y no cuatro copias.

    Las cuatro ramas del lector devuelven su propia pantalla, asi que el panel se
    arma una vez aqui y cada rama lo monta al final de su contenido. Una copia
    por rama seria el mismo panel escrito cuatro veces, que es la forma de que
    tres digan lo mismo y la cuarta no.
  */
  const enlaces = (
    <LinkedEntitiesSection entity={{ type: "bookmark", id: fila.id }} />
  );

  if (rama === "pendiente") {
    return (
      <Screen width="reading">
        <View style={{ gap: theme.spacing.md }}>
          <AppText variant="heading">{titulo}</AppText>
          {lineaMeta.length > 0 ? (
            <AppText variant="caption" tone="muted">
              {lineaMeta}
            </AppText>
          ) : null}
          <View
            testID="bookmark-pending-skeleton"
            style={{ gap: theme.spacing.sm }}
          >
            <Esqueleto alto={120} />
            <Esqueleto alto={14} />
            <Esqueleto alto={14} ancho="85%" />
          </View>
          <AppText variant="caption" tone="muted">
            {t("bookmarks.reader.pendingBody")}
          </AppText>
          {enlaces}
        </View>
      </Screen>
    );
  }

  if (rama === "lista") {
    return (
      <Screen width="reading">
        <View style={{ gap: theme.spacing.md }}>
          {fila.imageUrl ? (
            <Image
              testID="bookmark-cover"
              source={{ uri: fila.imageUrl }}
              accessibilityIgnoresInvertColors
              style={{
                width: "100%",
                height: 180,
                borderRadius: theme.radius.md,
              }}
            />
          ) : null}
          <AppText variant="heading">{titulo}</AppText>
          {lineaMeta.length > 0 ? (
            <AppText variant="caption" tone="muted">
              {lineaMeta}
            </AppText>
          ) : null}
          {(fila.document.length > 0 ? fila.document : documentoRemoto) ? (
            <DocumentView document={fila.document.length > 0 ? fila.document : (documentoRemoto as string)} />
          ) : (
            <AppText variant="caption" tone="muted">
              {t("bookmarks.reader.waitingText")}
            </AppText>
          )}
          {enlaces}
        </View>
      </Screen>
    );
  }

  if (rama === "metadata") {
    return (
      <Screen width="reading">
        <View style={{ gap: theme.spacing.md }}>
          {fila.imageUrl ? (
            <Image
              testID="bookmark-cover"
              source={{ uri: fila.imageUrl }}
              accessibilityIgnoresInvertColors
              style={{
                width: "100%",
                height: 180,
                borderRadius: theme.radius.md,
              }}
            />
          ) : null}
          <AppText variant="heading">{titulo}</AppText>
          {lineaMeta.length > 0 ? (
            <AppText variant="caption" tone="muted">
              {lineaMeta}
            </AppText>
          ) : null}
          {fila.description ? (
            <AppText variant="body" tone="muted">
              {fila.description}
            </AppText>
          ) : null}
          <AppText variant="caption" tone="muted">
            {t("bookmarks.reader.metadataBody")}
          </AppText>
          {/* Sin destino seguro no hay boton, igual que en la cabecera. */}
          {destinoSeguro ? (
            <Button
              testID="bookmark-open-original-body"
              label={t("bookmarks.reader.openOriginal")}
              icon="open-outline"
              onPress={abrirOriginal}
            />
          ) : null}
          {enlaces}
        </View>
      </Screen>
    );
  }

  if (rama === "fallida") {
    return (
      <Screen width="reading">
        <View style={{ gap: theme.spacing.md }}>
          <AppText variant="heading">{titulo}</AppText>
          <AppText variant="caption" tone="muted">
            {fila.url}
          </AppText>
          <AppText variant="body" tone="muted">
            {fila.extractionError ?? t("bookmarks.reader.failedBody")}
          </AppText>
          <Button
            testID="bookmark-retry"
            label={t("common.retry")}
            icon="refresh-outline"
            onPress={reintentar}
          />
          {enlaces}
        </View>
      </Screen>
    );
  }

  // `ramaLector` ya cubre el esqueleto (cargando o sin fila) y las cuatro
  // ramas de arriba devuelven: aqui solo queda lo imposible, que el
  // typecheck conoce como `never` y por eso no pide otro return.
  const imposible: never = rama;
  return imposible;
}

/**
 * Una barra gris donde algo viene, del alto de lo que vendra.
 *
 * Copia local del `Esqueleto` de `item/[itemId].tsx`: no hay esqueleto
 * generico en el repo y esta pantalla no es motivo para crear uno global.
 */
function Esqueleto({ alto, ancho = "100%" }: { alto: number; ancho?: `${number}%` | "auto" }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        height: alto,
        width: ancho,
        borderRadius: theme.radius.sm,
        backgroundColor: theme.colors.skeleton,
      }}
    />
  );
}

/** El host de una URL, o vacio si no hay nada que ensenar. */
function hostDe(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** La fecha en corto, o vacio si el ISO no parsea. */
function fechaDe(iso: string): string {
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return "";
  return fecha.toLocaleDateString();
}
