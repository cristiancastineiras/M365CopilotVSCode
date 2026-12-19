/**
 * Tests de los ajustes de la extensión: `sanitizeExtensionSettings`
 * (utils/settings.ts) y `buildTokenPayload` (utils/syncPayload.ts).
 *
 * Ambos son puros a propósito, así que se prueban aquí directamente.
 *
 * Run: node --experimental-strip-types test/settings.mts
 */
import assert from "node:assert/strict";

import {
  DEFAULT_EXTENSION_SETTINGS,
  MAX_TURN_MINUTES,
  MIN_TURN_MINUTES,
  sanitizeExtensionSettings,
} from "../utils/settings.ts";
import { buildTokenPayload } from "../utils/syncPayload.ts";

function testSanitizeDefaults() {
  // Cualquier cosa que no sea un objeto cae en los defaults enteros.
  for (const raw of [undefined, null, 42, "es", []]) {
    assert.deepEqual(sanitizeExtensionSettings(raw), DEFAULT_EXTENSION_SETTINGS);
  }
  // Un objeto vacío también: cada clave es opcional.
  assert.deepEqual(sanitizeExtensionSettings({}), DEFAULT_EXTENSION_SETTINGS);
  // Y un objeto parcial conserva lo válido y rellena el resto.
  assert.deepEqual(sanitizeExtensionSettings({ language: "es" }), {
    ...DEFAULT_EXTENSION_SETTINGS,
    language: "es",
  });

  console.log("  ✓ sanitize: defaults ante entradas vacías o inválidas");
}

function testSanitizeLanguageAndModel() {
  assert.equal(sanitizeExtensionSettings({ language: "en" }).language, "en");
  assert.equal(sanitizeExtensionSettings({ language: "fr" }).language, "auto");
  assert.equal(sanitizeExtensionSettings({ language: 7 }).language, "auto");

  assert.equal(sanitizeExtensionSettings({ editor: { model: "Claude_Sonnet" } }).editor.model, "Claude_Sonnet");
  assert.equal(sanitizeExtensionSettings({ editor: { model: "" } }).editor.model, "auto");
  assert.equal(sanitizeExtensionSettings({ editor: { model: 42 } }).editor.model, "auto");
  assert.equal(sanitizeExtensionSettings({ editor: "roto" }).editor.model, "auto");

  console.log("  ✓ sanitize: language y editor.model se validan");
}

function testSanitizeMaxDurationClamp() {
  const minutes = (v: unknown) => sanitizeExtensionSettings({ chat: { maxDurationMinutes: v } }).chat.maxDurationMinutes;

  assert.equal(minutes(0), MIN_TURN_MINUTES);
  assert.equal(minutes(-5), MIN_TURN_MINUTES);
  assert.equal(minutes(999), MAX_TURN_MINUTES);
  assert.equal(minutes(8), 8);
  assert.equal(minutes(3.6), 4); // redondeo
  assert.equal(minutes("30"), 30); // string numérico (input del popup)
  assert.equal(minutes("abc"), DEFAULT_EXTENSION_SETTINGS.chat.maxDurationMinutes);
  assert.equal(minutes(Number.NaN), DEFAULT_EXTENSION_SETTINGS.chat.maxDurationMinutes);
  assert.equal(minutes(undefined), DEFAULT_EXTENSION_SETTINGS.chat.maxDurationMinutes);

  console.log("  ✓ sanitize: maxDurationMinutes se clamppea a 1..120");
}

function testSanitizeCustomModels() {
  // Válidos: strings no vacíos y {tone[, name]}.
  assert.deepEqual(sanitizeExtensionSettings({ models: { custom: ["Chat", { tone: "Claude_Sonnet", name: "Sonnet" }] } }).models.custom, [
    "Chat",
    { tone: "Claude_Sonnet", name: "Sonnet" },
  ]);
  // Inválidos se tiran: no-strings, strings vacíos, objetos sin tone.
  assert.deepEqual(
    sanitizeExtensionSettings({ models: { custom: ["", "  ", 42, null, {}, { tone: "" }, { tone: "Reasoning" }] } }).models.custom,
    [{ tone: "Reasoning" }],
  );
  // name vacío -> sólo tone; lo que no es array -> [] (default).
  assert.deepEqual(
    sanitizeExtensionSettings({ models: { custom: [{ tone: "Chat", name: " " }] } }).models.custom,
    [{ tone: "Chat" }],
  );
  assert.deepEqual(sanitizeExtensionSettings({ models: { custom: "Chat" } }).models.custom, []);
  assert.deepEqual(sanitizeExtensionSettings({ models: "roto" }).models.custom, []);

  console.log("  ✓ sanitize: models.custom filtra entradas inválidas");
}

function testSanitizeFlags() {
  assert.equal(sanitizeExtensionSettings({ debug: { deep: true } }).debug.deep, true);
  assert.equal(sanitizeExtensionSettings({ debug: { deep: "sí" } }).debug.deep, false);
  // notifications.tokenExpiry por defecto es true: sólo baja con false explícito.
  assert.equal(sanitizeExtensionSettings({}).notifications.tokenExpiry, true);
  assert.equal(sanitizeExtensionSettings({ notifications: { tokenExpiry: false } }).notifications.tokenExpiry, false);
  assert.equal(sanitizeExtensionSettings({ notifications: { tokenExpiry: 0 } }).notifications.tokenExpiry, true);

  console.log("  ✓ sanitize: flags booleanos con default correcto");
}

function testBuildTokenPayload() {
  const profile = { accessToken: "tok", capturedAt: "2026-01-01T00:00:00.000Z", exp: 123 };
  const settings = sanitizeExtensionSettings({ language: "es", chat: { maxDurationMinutes: 30 } });

  const payload = buildTokenPayload(profile, settings);

  // Aditivo: el perfil va intacto y `settings` cuelga en la raíz.
  assert.equal(payload.accessToken, "tok");
  assert.equal(payload.capturedAt, "2026-01-01T00:00:00.000Z");
  assert.deepEqual(payload.settings, settings);
  assert.deepEqual(Object.keys(payload), [...Object.keys(profile), "settings"]);

  // Serializa a lo que se hace POST: JSON con la clave settings.
  const body = JSON.parse(JSON.stringify(payload));
  assert.equal(body.settings.language, "es");
  assert.equal(body.settings.chat.maxDurationMinutes, 30);

  // No muta el perfil original.
  assert.deepEqual(profile, { accessToken: "tok", capturedAt: "2026-01-01T00:00:00.000Z", exp: 123 });

  console.log("  ✓ buildTokenPayload: perfil intacto + settings en la raíz del POST");
}

console.log("settings.ts / syncPayload.ts");
testSanitizeDefaults();
testSanitizeLanguageAndModel();
testSanitizeMaxDurationClamp();
testSanitizeCustomModels();
testSanitizeFlags();
testBuildTokenPayload();

function testSanitizeReceiverPorts() {
  // Default cuando falta o es inválido.
  assert.deepEqual(sanitizeExtensionSettings({}).receiver.ports, [51827, 51829]);
  assert.deepEqual(sanitizeExtensionSettings({ receiver: {} }).receiver.ports, [51827, 51829]);
  assert.deepEqual(sanitizeExtensionSettings({ receiver: { ports: "nope" } }).receiver.ports, [51827, 51829]);
  assert.deepEqual(sanitizeExtensionSettings({ receiver: { ports: [] } }).receiver.ports, [51827, 51829]);

  // Enteros en rango, strings numéricos aceptados, duplicados fuera.
  assert.deepEqual(
    sanitizeExtensionSettings({ receiver: { ports: [51827, "51829", 51827, 70000, 80, 1.5] } }).receiver.ports,
    [51827, 51829],
  );

  // Tope de la lista.
  const many = Array.from({ length: 12 }, (_, i) => 20000 + i);
  assert.equal(sanitizeExtensionSettings({ receiver: { ports: many } }).receiver.ports.length, 8);

  console.log("  ✓ sanitizeExtensionSettings: receiver.ports (default, rango, duplicados, tope)");
}

testSanitizeReceiverPorts();
console.log("\nAll tests passed.");

