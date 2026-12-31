#!/usr/bin/env node
/**
 * Junta, para una versión dada, la sección de cada CHANGELOG.md del monorepo
 * (uno por paquete) en un único cuerpo de notas de versión en Markdown. Lo
 * usa el workflow de release (`.github/workflows/release.yml`) para rellenar
 * la release de GitHub que se crea al hacer push de un tag `vX.Y.Z`.
 *
 * Un cambio que toca varios paquetes está en el changelog de cada uno: aquí sale
 * una sola vez, bajo a quién le afecta.
 *
 * Uso: node scripts/release-notes.mjs <versión>   (con o sin "v" delante)
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const version = (process.argv[2] || "").replace(/^v/, "").trim();
if (!version) {
  console.error("Uso: node scripts/release-notes.mjs <versión>");
  process.exit(1);
}

/**
 * Las entradas de `## <versión>` de un changelog, sin el commit que les pone
 * Changesets delante ni las que sólo dicen qué paquete interno ha subido.
 */
function entriesOf(path) {
  const text = readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
  const section = text.split(/^## /m).find((part) => part.startsWith(`${version}\n`)) ?? "";
  return section
    .split(/^(?=- |### )/m)
    .filter((part) => part.startsWith("- ") && !part.startsWith("- Updated dependencies"))
    .map((part) => part.trim().replace(/^- [0-9a-f]{7,}: /, "- "));
}

const vscode = entriesOf("extensiones/vscode/CHANGELOG.md");
const browser = entriesOf("extensiones/browser/CHANGELOG.md");
const core = entriesOf("packages/core/CHANGELOG.md");

const groups = [
  ["🧩 VS Code extension · Extensión de VS Code", vscode.filter((e) => !browser.includes(e))],
  ["🌐 Browser extension · Extensión de navegador", browser.filter((e) => !vscode.includes(e))],
  ["🔗 Both extensions · Las dos extensiones", vscode.filter((e) => browser.includes(e))],
  [
    "⚙️ Shared core · Núcleo compartido (@m365copilot/core)",
    core.filter((e) => !vscode.includes(e) && !browser.includes(e)),
  ],
].filter(([, entries]) => entries.length > 0);

console.log(
  groups.length > 0
    ? groups.map(([title, entries]) => `## ${title}\n\n${entries.join("\n\n")}`).join("\n\n")
    : `_No release notes found for version ${version} · No se encontraron notas de cambios para la versión ${version}._`,
);
