#!/usr/bin/env node
/**
 * Busca en el repositorio las formas habituales de colar código malicioso en una
 * PR, las que se escapan al leer el diff. El CI lo pasa antes de instalar nada.
 *
 *   - Caracteres invisibles o que cambian el orden del texto, y letras de otro
 *     alfabeto que parecen latinas: esconden código a la vista (Trojan Source) o
 *     cargas enteras (GlassWorm, en extensiones de VS Code).
 *   - Binarios que no son imágenes ni tipografías, SVG con código y líneas
 *     larguísimas, que es como viaja el código ofuscado.
 *   - Dependencias que no vienen del registro de npm con su hash.
 *   - Código que se ejecuta solo: scripts de instalación, .npmrc, .pnpmfile.cjs y
 *     tareas que arrancan al abrir la carpeta.
 *   - Actions sin fijar a un commit, y workflows que dan los secretos del
 *     repositorio al código de una PR.
 *
 * No demuestra que el código sea bueno: para eso está la revisión. Lo que aquí se
 * admite, abajo, sólo cambia con una PR que lo enseñe.
 *
 * Uso: node scripts/check-supply-chain.mjs
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Los únicos scripts que `pnpm install` puede ejecutar en este repositorio. */
const ALLOWED_INSTALL_SCRIPTS = new Set([
  "extensiones/browser/package.json: postinstall: wxt prepare",
]);

const INSTALL_SCRIPTS = [
  "preinstall",
  "install",
  "postinstall",
  "preprepare",
  "prepare",
  "postprepare",
];

/** Invisibles, de control del orden del texto, de uso privado y etiquetas Unicode. */
const HIDDEN =
  /[\u{AD}\u{34F}\u{61C}\u{115F}\u{1160}\u{17B4}\u{17B5}\u{180B}-\u{180F}\u{200B}-\u{200F}\u{2028}-\u{202E}\u{2060}-\u{206F}\u{3164}\u{E000}-\u{F8FF}\u{FE00}-\u{FE0F}\u{FEFF}\u{FFA0}\u{FFF0}-\u{FFFB}\u{E0000}-\u{10FFFF}]/gu;

/** Lo único normal con dos de ellos: el dibujo en color de un símbolo (⚙️) y los emojis compuestos. */
const EMOJI =
  /[\p{Extended_Pictographic}\p{Emoji}]\u{FE0F}?(?:\u{200D}\p{Extended_Pictographic}\u{FE0F}?)*/gu;

/** Una palabra que mezcla letras latinas con cirílicas o griegas. */
const MIXED_ALPHABETS =
  /[A-Za-z_$][\p{Script=Cyrillic}\p{Script=Greek}]|[\p{Script=Cyrillic}\p{Script=Greek}][A-Za-z_$]/u;

const MAX_LINE = 1000;
/** El trazado de un logotipo: largo, pero sólo números y atributos. */
const SVG_PATH = /^\s*<path [\w\s="#.,-]*\/>\s*$/;
const SVG_CODE = /<script|<foreignObject|\son[a-z]+\s*=|javascript:/i;

/** Los primeros bytes de los binarios admitidos: PNG, JPEG, GIF, WebP, ICO y WOFF2. */
const MEDIA = [/^\x89PNG\r\n/, /^\xff\xd8\xff/, /^GIF8/, /^RIFF.{4}WEBP/s, /^\0\0\x01\0/, /^wOF2/];

const problems = [];
const report = (file, line, what) => problems.push(`${file}${line ? `:${line}` : ""}: ${what}`);

const codePoint = (char) => `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`;

function checkText(file, text) {
  const svg = file.endsWith(".svg");
  if (svg && SVG_CODE.test(text)) report(file, 0, "SVG con código");
  text.split(/\r?\n/).forEach((line, index) => {
    const hidden = line.replace(EMOJI, "").match(HIDDEN);
    if (hidden) {
      const kinds = [...new Set(hidden.map(codePoint))].slice(0, 5).join(", ");
      report(file, index + 1, `${hidden.length} caracteres invisibles (${kinds})`);
    }
    if (MIXED_ALPHABETS.test(line))
      report(file, index + 1, "letras de dos alfabetos en una palabra");
    if (line.length > MAX_LINE && !svg && !SVG_PATH.test(line))
      report(file, index + 1, `línea de ${line.length} caracteres`);
  });
}

function checkPackageJson(file, text) {
  const scripts = JSON.parse(text).scripts ?? {};
  for (const name of INSTALL_SCRIPTS) {
    if (name in scripts && !ALLOWED_INSTALL_SCRIPTS.has(`${file}: ${name}: ${scripts[name]}`))
      report(file, 0, `script que se ejecuta al instalar: "${name}": "${scripts[name]}"`);
  }
}

function checkLockfile(file, text) {
  text.split(/\r?\n/).forEach((line, index) => {
    const from = /^\s+resolution: (.*)$/.exec(line)?.[1];
    if (from && !/^\{integrity: sha512-[A-Za-z0-9+/]+=*\}$/.test(from))
      report(file, index + 1, `dependencia que no viene del registro con su hash: ${from}`);
  });
}

function checkWorkflow(file, text) {
  text.split(/\r?\n/).forEach((line, index) => {
    const action = /^\s*(?:- )?uses:\s*([^\s#]+)/.exec(line)?.[1];
    if (action && !action.startsWith("./") && !/@[0-9a-f]{40}$/.test(action))
      report(file, index + 1, `action sin fijar a un commit: ${action}`);
    if (/^\s*(?:- )?["']?(?:pull_request_target|workflow_run)\b/.test(line))
      report(file, index + 1, "disparador que da los secretos del repositorio al código de una PR");
  });
}

const files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
  .split("\0")
  .filter(Boolean);

for (const file of files) {
  const name = basename(file);
  if (name === ".npmrc" || name.startsWith(".pnpmfile"))
    report(file, 0, "cambia de dónde o cómo se instalan las dependencias");

  let bytes;
  try {
    bytes = readFileSync(join(ROOT, file));
  } catch {
    continue; // borrado en la copia de trabajo, todavía sin confirmar
  }
  if (bytes.includes(0)) {
    const head = bytes.subarray(0, 16).toString("latin1");
    if (!MEDIA.some((magic) => magic.test(head))) report(file, 0, "binario que no es una imagen");
    continue;
  }

  const text = bytes.toString("utf8");
  if (name === "pnpm-lock.yaml") {
    checkLockfile(file, text);
    continue;
  }
  checkText(file, text);
  if (name === "package.json") checkPackageJson(file, text);
  if (/^\.github\/.*\.ya?ml$/.test(file)) checkWorkflow(file, text);
  if (/\.(?:json|code-workspace)$/.test(name) && /"runOn"\s*:\s*"folderOpen"/.test(text))
    report(file, 0, "tarea que se ejecuta sola al abrir la carpeta");
}

if (problems.length > 0) {
  console.error(`${problems.length} cosas que revisar a mano:\n`);
  for (const problem of problems) console.error(`  ✗ ${problem}`);
  process.exit(1);
}
console.log(`✓ ${files.length} archivos: nada oculto, nada que se ejecute solo.`);
