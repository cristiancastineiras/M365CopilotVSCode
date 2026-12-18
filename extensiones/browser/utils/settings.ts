/**
 * Ajustes de la extensión de navegador.
 *
 * Viven en `chrome.storage.local` (clave `settings`) y viajan dentro del
 * POST /token como una clave `settings` adicional junto al perfil: así el
 * backend (hoy la extensión de VS Code, mañana un servidor independiente)
 * puede aplicarlos. Los receptores existentes ignoran claves superiores
 * desconocidas, así que el envío es aditivo.
 *
 * Este módulo es puro a propósito (sin `chrome`, sin estado): el popup, el
 * background y los tests lo usan tal cual.
 */
import { DEFAULT_TOKEN_SERVER_PORTS, sanitizeTokenServerPorts } from "@m365copilot/core";

/** Idiomas de la interfaz: automático (el del navegador), inglés o español. */
export type SettingsLanguage = "auto" | "en" | "es";

/** Modelo personalizado: o bien un `tone` en crudo, o bien `{ tone, name }`. */
export type CustomModelEntry = string | { tone: string; name?: string };

export interface ExtensionSettings {
  language: SettingsLanguage;
  editor: {
    /** "auto" o un tone/id de modelo conocido. */
    model: string;
  };
  chat: {
    /** Tiempo máximo de un turno, en minutos (1..120). */
    maxDurationMinutes: number;
  };
  models: {
    custom: CustomModelEntry[];
  };
  receiver: {
    /**
     * Puertos locales donde puede escuchar el receptor (la extensión de VS
     * Code, hoy 51827 por defecto). Se prueban en orden hasta que uno
     * responda: así el servidor puede moverse de puerto sin tocar el
     * navegador.
     */
    ports: number[];
  };
  debug: {
    deep: boolean;
  };
  notifications: {
    tokenExpiry: boolean;
  };
}

export const SETTINGS_LANGUAGES: readonly SettingsLanguage[] = ["auto", "en", "es"];

export const MIN_TURN_MINUTES = 1;
export const MAX_TURN_MINUTES = 120;

/**
 * Tones de M365 Copilot que el selector del popup ofrece además de
 * "auto" (los mismos que el catálogo raíz `models.json`).
 */
export const BUILTIN_EDITOR_MODELS: readonly string[] = [
  "Chat",
  "Reasoning",
  "Gpt_5_5_Chat",
  "Gpt_5_5_Reasoning",
  "Gpt_5_6_Chat",
  "Gpt_5_6_Reasoning",
  "Gpt_6_Sol_Reasoning",
  "Gpt_61_Sol_Reasoning",
  "Gpt_62_Chat",
  "Gpt_62_Sol_Reasoning",
  "Claude_Sonnet",
  "Claude_Sonnet_Reasoning",
];

export const DEFAULT_EXTENSION_SETTINGS: ExtensionSettings = {
  language: "auto",
  editor: { model: "auto" },
  chat: { maxDurationMinutes: 8 },
  models: { custom: [] },
  receiver: { ports: [...DEFAULT_TOKEN_SERVER_PORTS] },
  debug: { deep: false },
  notifications: { tokenExpiry: true },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeLanguage(value: unknown): SettingsLanguage {
  return value === "en" || value === "es" || value === "auto"
    ? value
    : DEFAULT_EXTENSION_SETTINGS.language;
}

function sanitizeModel(value: unknown): string {
  return typeof value === "string" && value.trim() ? value : DEFAULT_EXTENSION_SETTINGS.editor.model;
}

/** Clamp a 1..120, redondeando; lo que no sea número cae en el default. */
function sanitizeMaxDurationMinutes(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) {
    return DEFAULT_EXTENSION_SETTINGS.chat.maxDurationMinutes;
  }
  return Math.min(MAX_TURN_MINUTES, Math.max(MIN_TURN_MINUTES, Math.round(n)));
}

/** Se queda sólo con entradas válidas: strings no vacíos o `{tone[, name]}`. */
function sanitizeCustomModels(value: unknown): CustomModelEntry[] {
  if (!Array.isArray(value)) return [];
  const out: CustomModelEntry[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      if (entry.trim()) out.push(entry);
    } else if (isRecord(entry) && typeof entry.tone === "string" && entry.tone.trim()) {
      const name = typeof entry.name === "string" && entry.name.trim() ? entry.name : undefined;
      out.push(name === undefined ? { tone: entry.tone } : { tone: entry.tone, name });
    }
  }
  return out;
}

/**
 * Valida/normaliza ajustes leídos de cualquier sitio (storage, un JSON pegado
 * por el usuario…): lo que falta cae en los defaults y lo numérico se clamppea,
 * así en storage nunca queda un valor inválido.
 */
export function sanitizeExtensionSettings(raw: unknown): ExtensionSettings {
  const r = isRecord(raw) ? raw : {};
  const editor = isRecord(r.editor) ? r.editor : {};
  const chat = isRecord(r.chat) ? r.chat : {};
  const models = isRecord(r.models) ? r.models : {};
  const receiver = isRecord(r.receiver) ? r.receiver : {};
  const debug = isRecord(r.debug) ? r.debug : {};
  const notifications = isRecord(r.notifications) ? r.notifications : {};
  return {
    language: sanitizeLanguage(r.language),
    editor: { model: sanitizeModel(editor.model) },
    chat: { maxDurationMinutes: sanitizeMaxDurationMinutes(chat.maxDurationMinutes) },
    models: { custom: sanitizeCustomModels(models.custom) },
    receiver: { ports: sanitizeTokenServerPorts(receiver.ports) },
    debug: { deep: debug.deep === true },
    notifications: { tokenExpiry: notifications.tokenExpiry !== false },
  };
}
