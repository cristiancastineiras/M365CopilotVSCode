/**
 * Cuerpo del POST /token al servidor local.
 *
 * El contrato es aditivo: el perfil tal cual más una clave `settings` superior.
 * Los receptores existentes (extensión de VS Code, TokenReceiver del TUI)
 * ignoran claves superiores desconocidas, así que añadir `settings` no rompe
 * a nadie y un backend nuevo puede leerlo directamente.
 *
 * Puro a propósito: ni `chrome` ni estado, para poder probarlo en Node.
 */

import type { ExtensionSettings } from "./settings";

export function buildTokenPayload<T extends object>(
  profile: T,
  settings: ExtensionSettings,
): T & { settings: ExtensionSettings } {
  return { ...profile, settings };
}
