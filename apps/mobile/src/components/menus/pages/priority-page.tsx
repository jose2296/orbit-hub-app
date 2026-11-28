import { Pressable, View } from "react-native";

import { prioritySchema } from "@orbit-hub/contracts";
import type { Priority } from "@orbit-hub/contracts";

import { tonesFor } from "@/components/ui/badge";
import { AppText } from "@/components/ui/text";
import { useTranslation } from "@/lib/i18n";
import { PRIORITY_TONE } from "@/lib/lists/item-presentation";
import { useTheme } from "@/theme";

/**
 * ------------------------------------------------------------------
 * POR QUE NO RECIBE `ctx`
 * ------------------------------------------------------------------
 *
 * Porque poner urgencia no depende del tipo de entidad: el valor que se esta
 * mirando y el handler son lo unico que la pagina necesita, y la hoja los tiene.
 * `DeletePage` si recibe el `ctx` porque su cuerpo de confirmacion cambia con el
 * tipo; esta pagina no dice una palabra que cambie, asi que un `ctx` sin usar
 * seria una firma que miente sobre lo que necesita. Es el mismo reparto que
 * `RenamePage`, que recibe `nombre`, `borrador` y `titulo` con nombre propio.
 *
 * ------------------------------------------------------------------
 * POR QUE LAS CUATRO OPCIONES SE DERIVAN Y NO SE ESCRIBEN
 * ------------------------------------------------------------------
 *
 * Porque la escala es del contrato (`prioritySchema`), no del menu. Escrita a
 * mano aca seria una segunda copia de `none | low | medium | high`, y la que se
 * desincroniza es siempre la que nadie prueba: el dia que la escala gane un
 * valor, esta pagina lo ignoraria sin que el typecheck dijera nada.
 *
 * ------------------------------------------------------------------
 * POR QUE EL BORDE ES LO QUE MARCA EL ACTIVO
 * ------------------------------------------------------------------
 *
 * Porque el color ya lo dice el tono, y el tono es el de la insignia que la fila
 * va a mostrar despues (`PRIORITY_TONE`, el mismo mapa que usa `PRIORITY_ICON` al
 * lado). Si el activo se distinguiera por el color, los cuatro botones no se
 * distinguirian entre si por su estado sino por su urgencia, que es otra cosa: se
 * elige a ciegas y se confirma al salir. El relleno y la tinta salen de
 * `tonesFor`, que es el mismo par que pinta un `Badge` de esa prioridad, asi que
 * el boton se ve como la insignia antes y despues de elegir.
 */
export interface PriorityPageProps {
  /** La prioridad que tiene la entidad ahora. */
  value: Priority;
  /**
   * El handler, **ya envuelto por la hoja**: corre, avisa el fallo sin cerrar y
   * deja el menu abierto cuando va bien. Por eso la pagina no hace try/catch, y
   * por eso elegir no cierra nada: se elige, se cambia de opinion y se elige otra
   * vez.
   */
  onPick: (priority: Priority) => void;
  /**
   * Que hay una escritura en vuelo, y por eso los cuatro botones dejan de tomar
   * toques.
   *
   * Es la misma convencion que `IconPage` y `RenamePage`: `correrEnLaPagina` corta
   * la segunda escritura con `if (trabajando) return`, asi que sin esto el segundo
   * toque se pierde sin que nadie diga nada. El corte es de los botones y no de la
   * pagina: el "Guardando" de abajo tiene que seguir leyendose.
   */
  trabajando: boolean;
}

/**
 * Elegir la urgencia de un enlace, y la misma pagina no sirve para otra entidad
 * porque ninguna otra la tiene.
 *
 * Se escribe al elegir y el menu **no** se cierra, que es la regla de la pagina
 * de icono: cuatro opciones pegadas se prueban en el mismo panel, y cerrarlo en
 * cada toque obligaria a reabrirlo para cada intento.
 */
export function PriorityPage({ value, onPick, trabajando }: PriorityPageProps) {
  const theme = useTheme();
  const t = useTranslation();

  return (
    <View style={{ gap: theme.spacing.sm }}>
      <View
        pointerEvents={trabajando ? "none" : "auto"}
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          gap: theme.spacing.xs,
        }}
      >
        {prioritySchema.options.map((option) => {
          const activo = option === value;
          const { background: relleno, text: tinta } = tonesFor(
            theme.colors,
            PRIORITY_TONE[option],
          );
          // El borde del activo lleva el color del tono, y `tonesFor` ya lo
          // devolvio como `text`: para `neutral` ese color es `textMuted` y no
          // existe una entrada `theme.colors.neutral`, asi que el borde sale de
          // ahi y no de indexar el tema por el tono.
          const borde = tinta;

          return (
            <Pressable
              key={option}
              testID={`priority-${option}`}
              accessibilityRole="button"
              accessibilityState={{ selected: activo }}
              accessibilityLabel={t(`items.priority.${option}`)}
              onPress={() => onPick(option)}
              style={({ pressed }) => ({
                minHeight: theme.spacing.xxl,
                justifyContent: "center",
                paddingHorizontal: theme.spacing.md,
                paddingVertical: theme.spacing.xs,
                borderRadius: theme.radius.pill,
                backgroundColor: relleno,
                borderWidth: activo ? 2 : 0,
                borderColor: borde,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <AppText variant="caption" style={{ color: tinta }}>
                {t(`items.priority.${option}`)}
              </AppText>
            </Pressable>
          );
        })}
      </View>
      {trabajando ? (
        <AppText variant="caption" tone="muted">
          {t("common.saving")}
        </AppText>
      ) : null}
    </View>
  );
}
