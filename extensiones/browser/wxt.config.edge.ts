import { defineConfig } from "wxt";
import { fileURLToPath } from "node:url";
import { manifestFor, sharedViteBuild } from "./wxt.config.base";

export default defineConfig({
  extensionApi: "chrome",
  outDir: "../../releases/edge",
  alias: {
    "@": fileURLToPath(new URL(".", import.meta.url)),
    "@m365copilot/core": fileURLToPath(new URL("../../packages/core/src", import.meta.url)),
  },
  runner: {
    disabled: true,
  },
  // Sin `version`: WXT usa la de package.json, que Changesets sube en cada
  // release junto con las de los otros dos paquetes.
  manifest: env => {
    const manifest=manifestFor(env);
    // Local staged builds may carry a distinct patch receipt without
    // changing the fixed-package Changesets release versions.
    const version=process.env.M365_EDGE_LOCAL_VERSION;
    if(version!==undefined&&!/^\d+\.\d+\.\d+$/.test(version))throw new Error("Invalid local Edge build version");
    return version?{...manifest,version}:manifest;
  },
  // Build (Rolldown + Oxc) compartido por los tres navegadores.
  vite: () => sharedViteBuild,
  publicDir: "public",
});
