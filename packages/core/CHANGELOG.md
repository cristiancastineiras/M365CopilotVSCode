# @m365copilot/core

## 4.2.1

### Patch Changes

- 43f8be5: Answers no longer come out twice (#63, #53).

  Since mid-December the service empties a message and sends it again, and at the end it sends a cleaned-up copy of the whole text. The extension took each copy for new text: answers came out two or three times, and the tool calls of the agent were reported as cut off and did not run. It now follows each message as it changes and only adds what is new. Thanks to @jvalenzuelasanz, who found the conflicting copies (#65).

## 4.2.0

### Patch Changes

- The token now reaches VS Code when port 51827 cannot be opened (#57).

  On Windows, Hyper-V, WSL2 and Docker reserve random port ranges on every boot. When 51827 landed in one, the local server failed with `listen EACCES: permission denied 127.0.0.1:51827` and the browser extension kept saying "VS Code is not answering", with nothing to configure.

  - The local server (VS Code and the TUI) now tries `51827`, then `41827`, then `31827`, and the log says which port it is using and why the others were skipped.
  - The browser extension and the userscript ask `/health` on the three ports and send the token to the one that answers as M365 Copilot. A port taken by another program never receives the token.
  - A second window or a TUI still leaves the receiver to whoever already has it, instead of opening another port.

  Update the browser extension (or the userscript) together with the VS Code extension: an older one only looks at 51827.

- The model menu now has every model of a Microsoft 365 Copilot licence, such as the MAI models (#42).

- Text that the service sends again under another message id is not shown twice (#53).

- With Copilot Studio open in the same browser, its token no longer replaces the one that Copilot's chat needs (#61).

## 4.1.0

### Minor Changes

- 9e2f338: The model list is now your account's own model menu, the one the M365 Copilot web app shows.

  - VS Code and the TUI ask for it with the chat token (`GET /m365Copilot/getgptlist`): on start, with every new token, and from **M365 Copilot: Update models**. The last menu is kept for when the network is down; the built-in list is only used until the first one loads.
  - With a Microsoft 365 Copilot licence the menu also has the licence's models (Claude Opus 5.5, Claude Sonnet 5 / 5.5, GPT-6, GPT-6.1 Sol…), and their turns go on the licence.
  - The online catalog (`models.json` in the repository) is gone, and so are the `m365copilot.models.updateFromCatalog` and `m365copilot.models.detectFromBrowser` settings.
  - The browser extension and the userscript no longer record which models the web app uses.
  - **M365 Copilot: Check models**, which sent a message to every model, is gone: the menu already says which models your account has. `m365copilot.models.custom` still adds a model that is not in it.

- c6b738e: The `@m365` chat participant is now the **M365 Copilot** agent and its skills.

  VS Code is retiring chat participants: the Copilot harness, which replaces the Local one in February 2027, does not support them. Custom agents and skills work in both.

  - Pick **M365 Copilot** in the chat's agent picker. It answers with Microsoft 365 Copilot (`M365 Copilot (Auto)` when you switch to it) and works on your workspace with the chat's tools.
  - `/explain`, `/fix`, `/doc`, `/tests` and `/terminal` are now the skills `/m365-explain`, `/m365-fix`, `/m365-doc`, `/m365-tests` and `/m365-terminal`. Use them with the agent, or with any agent and model. They only run when you invoke them.
  - **Explain**, **Fix**, **Document**, **Generate tests**, **Ask about this code…** and **Explain last terminal command** open the agent with the right skill and the code you were on attached (for **Fix**, with the problems VS Code reports there). The model is the one in `m365copilot.editor.model`.
  - New tool `m365_last_terminal_command`: the model reads the last command of the active terminal (its output, exit code and working directory) instead of asking you to paste it.
  - `m365copilot.chat.maxToolCalls` is gone: it only limited `@m365`. In the chat, VS Code's own `chat.agent.maxRequests` applies. `m365copilot.chat.maxDurationMinutes` still limits each sub-agent.

## 4.0.1

### Patch Changes

- 6ae0746: Automatic sending now tells you what is going on with both kinds of account.

  - The userscript panel and the browser extension popup show whether the account is personal or work/school, and what that means for renewing the token.
  - They no longer say "Connected" when VS Code is rejecting the token: they say so and tell you to update the VS Code extension. VS Code also warns once per reason, and confirms a token it received even when the token does not say when it expires.
  - The browser extension no longer lets another Microsoft frame replace the token in use with an older one, or with none at all.
  - The popup copies the whole profile for a personal account, because its token alone cannot be pasted.
  - When the service refuses a token (401), VS Code marks it as expired right away and says what to do. For a personal account, whose token does not say when it expires, that is send a message in the web chat: the new token arrives by itself.
  - A very long chat address no longer loses the captured endpoint, which says what kind of account it is.

## 4.0.0

### Major Changes

- Mejora en uso de tools y agregado captura de tokens personales en la extension

### Minor Changes

- 2827a29: `@m365` edits now use VS Code's own review of chat edits, the one GitHub Copilot's have: red and green inline, Keep/Undo on each change, "files changed" next to the chat input, and checkpoints. Edits are saved as they land, so the next command the model runs sees them, and only files that can run code or hold secrets ask for confirmation first.

  The review that remains for inline edits and quick fixes no longer leaves files marked as modified after Undo, removes the tab of a created file, follows Ctrl+Z and Ctrl+Y on disk, and shows the previous text when hovering over a change.

  The model is less likely to say it cannot use tools: the prompt now asks for a way of working in the user's voice instead of claiming it has access, tools are called with code blocks instead of JSON, the catalog is shorter and always includes one tool for each basic capability, a shell block runs through the terminal tool when the reply opens with it, and a reply that gives up or claims work no tool did is retried at any step of a task. Based on measurements published by github.com/cramt/m365-copilot-proxy.

### Patch Changes

- 4c01307: Support personal Microsoft 365 subscriptions (Personal, Family), whose Copilot token is an encrypted 5-part JWE: the browser extension and the userscript capture it from the chat WebSocket (also on copilot.com), and the paste command accepts it in the chat URL or in a copied profile. Its account comes from the URL, the turn uses the scenario the web app used, and logs hide all five parts. The token's expiry cannot be read, so it stays usable until Microsoft rejects it with a 401. The browser extension now asks for access to copilot.com. Also updates `@vscode/vsce` and its dependencies to clear six security alerts.

## 3.0.6

## 3.0.5

## 3.0.4

### Patch Changes

- 47b08c4: **Los errores se leen como una frase, no como un volcado técnico.**

  - **Sin pila en el chat:** cuando una petición falla, el chat de Copilot ya no
    añade la traza (`Error: … at serviceResultError (client.ts:357)…`) tras el
    motivo; sólo queda el mensaje.
  - **Mensajes más claros:** fuera los códigos (`PerUserThrottled`, `401
    Unauthorized`, `403 Forbidden`, `429`, el código de cierre del socket) y la
    cita repetida del servidor cuando el mensaje ya explica lo que pasa (límite de
    peticiones, cuota, licencia). Los códigos siguen en el error y en la traza del
    modo debug profundo.

## 3.0.3

## 3.0.2

### Patch Changes

- **Arreglado: el token no se capturaba cuando el chat de Copilot vivía en un iframe o fuera de `m365.cloud.microsoft`.**

  Los content scripts (interceptor y puente) sólo se inyectaban en el documento
  de arriba y en una lista de dominios más estrecha que los permisos del
  manifest. Ahora comparten una única lista (`COPILOT_CONTENT_MATCHES` en
  `@m365copilot/core`: `*.cloud.microsoft`, `*.microsoft365.com`,
  `*.office.com` y `teams.microsoft.com`) y corren en todos los frames, así que
  el chat embebido en el portal de Microsoft 365, Outlook u Office en la web o
  Teams también entrega el token.

  Además, `diagnoseToken` explica por qué se acepta o se descarta cada token
  candidato (no es un JWT, no es de Copilot, ha caducado, es el mismo o es más
  viejo que el guardado), con trazas de diagnóstico opcionales para el WebSocket
  y la caché de MSAL. El userscript de Tampermonkey usa la misma lógica de
  captura y se ha regenerado con ella.

## 3.0.1

## 3.0.0

### Major Changes

- 823d551: **Everything is `m365` again — plus code review as comments, the Accounts menu and "Fix all problems".**

  - **Rename:** `ms365` → `m365` everywhere, as in 1.0: the VS Code extension is `m365-copilot-vscode.m365-copilot-vscode`, its settings and commands `m365copilot.*`, its tools `m365_*`, its models `m365-copilot-*`, the shared package `@m365copilot/core`, the userscript `m365copilot-token.user.js` and the artifacts `m365-copilot-vscode-<version>.vsix`.
  - **Migration:** the `ms365copilot.*` settings of 1.3–2.0 are copied to `m365copilot.*` once (user settings, and each workspace when opened; model ids renamed too, values you already set in the new keys win). If the old `ms365-copilot-vscode` extension is still installed, a notification offers to uninstall it — both would compete for the token port and `@m365`.
  - **Code review as comments:** _Review code_ (editor context menu) reviews the selection or the file, and ☑ _Review changes with M365 Copilot_ (Source Control title bar) reviews every uncommitted change — modified files against HEAD plus untracked ones — commenting only on the changed lines. Findings appear as comment threads on the lines and in the Comments panel, each with _Apply fix_ (an inline edit under Keep/Undo) and _Dismiss_.
  - **Accounts menu:** M365 Copilot is an authentication provider: the account shows in VS Code's Accounts menu, _Sign Out_ deletes the token, and without a token the menu offers _Sign in with M365 Copilot_ (opens M365 Copilot in the browser and waits for the token, or lets you paste it).
  - **Fix all problems in this file** (lightbulb, when a file has two or more errors/warnings, and context menu): one inline edit per block with problems, from the bottom up, each under Keep/Undo.
  - _Edit code…_ now offers common instructions (simplify, add types, clearer names…) after the recent ones.

  ***

  **Todo vuelve a ser `m365` — y además revisión de código como comentarios, el menú Cuentas y «Corregir todos los problemas».**

  - **Renombrado:** `ms365` → `m365` en todo, como en la 1.0: la extensión de VS Code es `m365-copilot-vscode.m365-copilot-vscode`, sus ajustes y comandos `m365copilot.*`, sus herramientas `m365_*`, sus modelos `m365-copilot-*`, el paquete compartido `@m365copilot/core`, el userscript `m365copilot-token.user.js` y los artefactos `m365-copilot-vscode-<versión>.vsix`.
  - **Migración:** los ajustes `ms365copilot.*` de la 1.3–2.0 se copian a `m365copilot.*` una vez (los de usuario, y los de cada workspace al abrirlo; también se renombran los ids de modelo, y lo que ya hayas puesto en las claves nuevas gana). Si sigue instalada la extensión antigua `ms365-copilot-vscode`, un aviso ofrece desinstalarla: las dos se pelearían por el puerto del token y por `@m365`.
  - **Revisión de código como comentarios:** _Revisar código_ (menú contextual del editor) revisa la selección o el archivo, y ☑ _Revisar cambios con M365 Copilot_ (barra de título de Source Control) revisa todos los cambios sin commitear — archivos modificados respecto a HEAD y los nuevos sin seguimiento — comentando sólo las líneas cambiadas. Los hallazgos aparecen como hilos de comentarios en las líneas y en el panel Comentarios, cada uno con _Aplicar corrección_ (una edición en línea bajo Keep/Undo) y _Descartar_.
  - **Menú Cuentas:** M365 Copilot es un proveedor de autenticación: la cuenta aparece en el menú Cuentas de VS Code, _Cerrar sesión_ borra el token y, sin token, el menú ofrece _Iniciar sesión con M365 Copilot_ (abre M365 Copilot en el navegador y espera el token, o te deja pegarlo).
  - **Corregir todos los problemas del archivo** (bombilla, cuando un archivo tiene dos o más errores/avisos, y menú contextual): una edición en línea por bloque con problemas, de abajo arriba, cada una bajo Keep/Undo.
  - _Editar código…_ ofrece ahora instrucciones habituales (simplificar, añadir tipos, nombres más claros…) después de las recientes.

### Minor Changes

- 52fae21: **A cleaner, native-looking popup and userscript panel, with a connection signal instead of the arrow.**

  - The M365 → VS Code illustration (`connectionArtSvg`, shared by the browser popup and the Tampermonkey panel) replaces the arrow with a three-ring signal (based on the "wifi loader" by mobinkakei on Uiverse.io, MIT): it spins in grey while looking for the token, in blue while looking for VS Code, stops and points at VS Code once connected, and turns into a weak amber signal when the token expired or you have to sign in.
  - Popup and panel are light and simple, in Segoe UI with Windows 11 (Fluent 2) colours and controls: a short status list with coloured dots, one main button and two secondary ones. In the popup the main button is always the next step — **Open M365 Copilot** without a token, **Renew now** when it expired, **Send to VS Code** otherwise — and **Copy token** is disabled for an expired token. The technical "Endpoint" row is gone.
  - The guide's screenshots show the new design.

- 823d551: **It understands your project (local RAG index) and can search the internet again.**

  - **Project index:** a local index of the workspace — no embeddings service, nothing leaves the machine but what a request includes. It honours `.gitignore`, `files.exclude`, `search.exclude` and `m365copilot.index.exclude`, skips binaries, lock files and generated code, knows each file's symbols (TypeScript/JavaScript, Python, Go, Rust, Java/Kotlin/C#, C/C++, PHP, Ruby, shell, SQL, Markdown) and imports — resolved to files, monorepo packages and `@/` aliases included — and ranks code with BM25 over identifier-aware terms, with boosts for file and symbol names, query coverage and closeness to the active file. Questions in Spanish find English code. It builds in the background and updates file by file.
  - **Automatic context:** every chat request (M365 models and `@m365`) carries a short project map and the most relevant code (`m365copilot.context.autoRetrieve`, `m365copilot.context.maxChars`); `@m365` commands add the code around the selection.
  - **Agent tools:** `m365_search_project` (ranked code search) and `m365_project_map` (structure, packages, entry points, most imported modules; or a file's outline, imports and importers).
  - **Commands:** _Search the project…_, _Show project map_, _Rebuild project index_ (also in the M365 menu). Settings `m365copilot.index.*`.
  - **Web search:** chat turns from VS Code had no internet (the lean request has no web plugins). `m365_web_search` runs a separate turn the way the web app does — the request captured by the browser extension or the userscript, with web search — and returns the answer with its sources; requests without tools (Ask mode) go out that way directly and list the sources, falling back to a plain answer if BizChat rejects it. Setting `m365copilot.web.enabled`.

  ***

  **Entiende tu proyecto (índice RAG local) y vuelve a poder buscar en internet.**

  - **Índice del proyecto:** un índice local del workspace — sin servicio de embeddings; no sale del equipo más que lo que incluye una petición. Respeta `.gitignore`, `files.exclude`, `search.exclude` y `m365copilot.index.exclude`, se salta binarios, lockfiles y código generado, conoce los símbolos de cada archivo (TypeScript/JavaScript, Python, Go, Rust, Java/Kotlin/C#, C/C++, PHP, Ruby, shell, SQL, Markdown) y sus imports — resueltos a archivos, incluidos los paquetes del monorepo y los alias `@/` — y ordena el código con BM25 sobre términos que entienden identificadores, puntuando más los nombres de archivo y de símbolo, la cobertura de la pregunta y la cercanía al archivo activo. Las preguntas en español encuentran código en inglés. Se construye en segundo plano y se actualiza archivo a archivo.
  - **Contexto automático:** cada petición del chat (modelos M365 y `@m365`) lleva un mapa breve del proyecto y el código más relevante (`m365copilot.context.autoRetrieve`, `m365copilot.context.maxChars`); los comandos de `@m365` añaden el código de alrededor de la selección.
  - **Herramientas del agente:** `m365_search_project` (búsqueda de código por relevancia) y `m365_project_map` (estructura, paquetes, puntos de entrada, módulos más importados; o el esquema, imports y quién importa un archivo).
  - **Comandos:** _Buscar en el proyecto…_, _Ver el mapa del proyecto_, _Reconstruir el índice del proyecto_ (también en el menú M365). Ajustes `m365copilot.index.*`.
  - **Búsqueda web:** los turnos de chat desde VS Code no tenían internet (la petición mínima no lleva los plugins web). `m365_web_search` hace un turno aparte como lo hace la web — con la petición capturada por la extensión de navegador o el userscript, con búsqueda web — y devuelve la respuesta con sus fuentes; las peticiones sin herramientas (modo Ask) salen así directamente y listan las fuentes, con una respuesta normal si BizChat la rechaza. Ajuste `m365copilot.web.enabled`.

## 2.0.0

### Major Changes

- **Models that update themselves.**

  - The model list is no longer fixed. It merges the built-in models, the online catalog [`models.json`](https://github.com/cristiancastineiras/M365CopilotVSCode/blob/main/models.json) (downloaded on start and every 12 h, cached for offline use; `"hidden": true` retires a model), the models the M365 Copilot web app actually uses — the browser extension and the userscript record each chat's `tone` and send it with the token — and `m365copilot.models.custom`. The chat's model picker updates by itself, new models are announced once, and _M365 Copilot: Update models_ refreshes and lists them.
  - New settings: `m365copilot.models.updateFromCatalog`, `m365copilot.models.detectFromBrowser`, `m365copilot.models.custom`.
  - If BizChat rejects a model that is not built in, the error says it may not be available in the tenant and suggests Auto.

  ***

  **Modelos que se actualizan solos.**

  - La lista de modelos ya no es fija. Junta los modelos de serie, el catálogo en línea [`models.json`](https://github.com/cristiancastineiras/M365CopilotVSCode/blob/main/models.json) (descargado al arrancar y cada 12 h, con caché para usarlo sin conexión; `"hidden": true` retira un modelo), los modelos que usa de verdad la web de M365 Copilot — la extensión de navegador y el userscript apuntan el `tone` de cada chat y lo envían con el token — y `m365copilot.models.custom`. El selector de modelos del chat se actualiza solo, los modelos nuevos se anuncian una vez y _M365 Copilot: Actualizar modelos_ los refresca y los lista.
  - Ajustes nuevos: `m365copilot.models.updateFromCatalog`, `m365copilot.models.detectFromBrowser`, `m365copilot.models.custom`.
  - Si BizChat rechaza un modelo que no viene de serie, el error indica que puede no estar disponible en el tenant y sugiere Auto.

- 3e7b328: **English / Spanish everywhere — and deeper editor integration.**

  - **i18n (en/es):** the VS Code extension, the browser extension, the userscript and the docs are now available in English and Spanish. New `m365copilot.language` setting (`auto` follows VS Code's display language); it also switches the language of the instructions sent to the model and BizChat's `locale`. Manifest text via `package.nls*.json`; browser manifest via `_locales`.
  - **`@m365` chat participant** with `/explain`, `/fix`, `/doc` and `/tests`, always answered by M365 Copilot, using the selection or the function at the cursor as context, with live streaming, tool progress and follow-ups.
  - **Editor:** "M365 Copilot" context submenu, lightbulb actions (_Fix with M365 Copilot_ on errors, _Explain/Document_ on a selection), Keep/Undo/Diff buttons in the editor title for pending agent changes.
  - **Status bar hub** with token state, countdown and a quick menu; notifications when the token is about to expire or expires; the model picker flags expired tokens.
  - **Source Control:** ✨ _Generate commit message with M365 Copilot_ (Conventional Commits) in the SCM title bar.
  - **Get started** walkthrough; inline completions skip output/diff views and the `inlineCompletions.disabledLanguages` setting.
  - Fix: the browser popup showed "✓ Sent" even when sending to VS Code failed (handler errors were returned as data instead of thrown).

  ***

  **Inglés / español en todo — e integración más profunda con el editor.**

  - **i18n (en/es):** la extensión de VS Code, la de navegador, el userscript y la documentación están en inglés y español. Nuevo ajuste `m365copilot.language` (`auto` sigue el idioma de VS Code), que cambia también el idioma de las instrucciones que se envían al modelo y el `locale` de BizChat.
  - **Participante `@m365`** con `/explain`, `/fix`, `/doc` y `/tests`, que responde siempre con M365 Copilot usando como contexto la selección o la función del cursor, con respuesta en vivo, progreso de herramientas y sugerencias de continuación.
  - **Editor:** submenú contextual «M365 Copilot», acciones en la bombilla (_Corregir con M365 Copilot_ en errores, _Explicar/Documentar_ sobre una selección) y botones Keep/Undo/Diff en la barra de título para los cambios pendientes del agente.
  - **Barra de estado** con el estado del token, cuenta atrás y un menú rápido; avisos cuando el token va a caducar o caduca; el selector de modelos marca los tokens caducados.
  - **Source Control:** ✨ _Generar mensaje de commit con M365 Copilot_ (Conventional Commits) en la barra de título.
  - Recorrido de **primeros pasos**; el autocompletado ya no se dispara en vistas de salida/diff y añade el ajuste `inlineCompletions.disabledLanguages`.
  - Corrección: el popup del navegador mostraba «✓ Enviado» aunque el envío a VS Code fallara.

- **Inline edit, per-hunk review and terminal help.**

  - **Edit code in place** (_Edit code…_, **Ctrl+Shift+Alt+I**): rewrite the selection — or the function at the cursor — from an instruction, with recent instructions offered again; the result lands under Keep/Undo, no chat involved. The lightbulb's _Fix with M365 Copilot_ now uses it too, with the diagnostic as the instruction. New setting `m365copilot.editor.model`.
  - **Per-hunk review:** agent changes are diffed for real (Myers), each block highlighted on its own (removed lines marked), with Keep/Undo per block plus Keep all / Undo all, previous/next change navigation in the editor title, and a live diff that follows your typing.
  - **`@m365 /terminal`** and _Explain last terminal command_ (terminal context menu): explains the last command's output and exit code, captured in memory through shell integration (`m365copilot.terminal.captureOutput`).
  - _Paste profile or token_ detects a token already in the clipboard.
  - Fix: a second agent edit to a file still waiting for review replaced its baseline, so Undo only reverted the latest edit and the earlier one was silently accepted.

  ***

  **Edición en línea, revisión por bloques y ayuda en el terminal.**

  - **Editar código en el sitio** (_Editar código…_, **Ctrl+Mayús+Alt+I**): reescribe la selección — o la función del cursor — a partir de una instrucción, recordando las recientes; el resultado queda bajo Keep/Undo, sin pasar por el chat. El _Corregir con M365 Copilot_ de la bombilla también lo usa, con el diagnóstico como instrucción. Nuevo ajuste `m365copilot.editor.model`.
  - **Revisión por bloques:** los cambios del agente se comparan con un diff real (Myers), cada bloque resaltado por separado (con las líneas borradas marcadas), con Keep/Undo por bloque además de Keep todo / Undo todo, navegación al cambio anterior/siguiente en la barra de título y un diff en vivo que sigue lo que escribes.
  - **`@m365 /terminal`** y _Explicar el último comando del terminal_ (menú contextual del terminal): explica la salida y el código de salida del último comando, capturados en memoria mediante la shell integration (`m365copilot.terminal.captureOutput`).
  - _Pegar perfil o token_ detecta un token que ya esté en el portapapeles.
  - Corrección: una segunda edición del agente sobre un archivo pendiente de revisar sustituía su línea base, así que Undo sólo revertía la última edición y la anterior quedaba aceptada sin avisar.

- **Userscript rebuilt on the browser extension's capture, and an animated M365 → VS Code illustration.**

  - The Tampermonkey userscript is now generated (`extensiones/vscode/userscript/main.ts` → `m365copilot-token.user.js`) from the same capture logic as the browser extension, moved to `@m365copilot/core` (`capture.ts`): strict JWT/claims validation, never an older/expired/foreign token, the MSAL cache scanned continuously (the old script stopped once it had a token and never picked up the renewed one), rescans on focus/visibility/storage, bounded frames and templates.
  - It sends the token to VS Code automatically (`GM_xmlhttpRequest` → `localhost:51827`, `@connect localhost`), re-syncs when VS Code starts later, can reload a hidden tab whose token expired, and updates itself (`@updateURL`). `pnpm test` fails if the committed userscript is out of date, and runs it against a fake page and Tampermonkey.
  - New panel for the userscript and new popup hero for the browser extension: an animated illustration with the M365 Copilot and VS Code logos, where VS Code stays grey until it has the token, then lights up and the token flows along the arrow (`connectionArtSvg` in core, shared by both).
  - Fix: the browser extension discarded the chat hub's endpoint (`substrate.office.com` was not accepted as a Microsoft host), so the popup showed "Endpoint: pending" forever.

  ***

  **Userscript reconstruido sobre la captura de la extensión de navegador, e ilustración animada M365 → VS Code.**

  - El userscript de Tampermonkey ahora se genera (`extensiones/vscode/userscript/main.ts` → `m365copilot-token.user.js`) desde la misma lógica de captura que la extensión de navegador, movida a `@m365copilot/core` (`capture.ts`): validación estricta del JWT y sus claims, nunca un token más viejo, caducado o de otra audiencia, la caché de MSAL escaneada siempre (el script antiguo dejaba de mirar en cuanto tenía un token y nunca recogía el renovado), re-escaneo al volver a la pestaña o al cambiar el storage, y frames y plantillas acotados.
  - Envía el token a VS Code automáticamente (`GM_xmlhttpRequest` → `localhost:51827`, `@connect localhost`), re-sincroniza si VS Code arranca después, puede recargar una pestaña oculta cuyo token caducó, y se actualiza solo (`@updateURL`). `pnpm test` falla si el userscript del repo está desactualizado, y lo ejecuta contra una página y un Tampermonkey simulados.
  - Nuevo panel del userscript y nueva cabecera del popup de la extensión de navegador: una ilustración animada con los logos de M365 Copilot y VS Code, en la que VS Code está en gris hasta que tiene el token, y entonces se enciende y el token recorre la flecha (`connectionArtSvg` en core, compartida por ambos).
  - Corrección: la extensión de navegador descartaba el endpoint del hub del chat (`substrate.office.com` no se aceptaba como host de Microsoft), así que el popup mostraba «Endpoint: pendiente» para siempre.

## 1.3.0

### Minor Changes

- Añade delegación en sub-agentes (`m365_spawn_agents`) para tareas independientes en paralelo, y dos herramientas de git: `m365_generate_commit_message` (dispara la función nativa de VS Code de generar mensaje de commit) y `m365_git_commit` (crea el commit, validando Conventional Commits, con confirmación explícita del usuario).

## 1.0.3

### Patch Changes

- Corrige el empaquetado de la extensión de VS Code añadiendo el campo `repository`, necesario para que `vsce` resuelva los enlaces relativos del README.

## 1.0.2

### Patch Changes

- Corrige el workflow de release (Node 22 en CI, requerido por tsdown 0.22).

## 1.0.1

### Patch Changes

- Primera release publicada mediante el pipeline de GitHub Actions.

## 1.0.0

Primera versión.

- Tipos y contratos del perfil capturado (`CopilotProfile`, `TokenClaims`).
- Decodificación de JWT y extracción de claims (`decodeJwtPayload`, `extractClaims`).
- Comprobación de validez/caducidad del token (`isTokenUsable`, `minutesUntilExpiry`, `isSydneyToken`).
- Constantes del servidor local compartidas por las dos extensiones (puerto, rutas, claves de almacenamiento).
