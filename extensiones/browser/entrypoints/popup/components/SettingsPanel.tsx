import { useEffect, useRef, useState } from "react";

import { getStorage, setStorage } from "@/utils/storage";
import {
  BUILTIN_EDITOR_MODELS,
  DEFAULT_EXTENSION_SETTINGS,
  MAX_TURN_MINUTES,
  MIN_TURN_MINUTES,
  sanitizeExtensionSettings,
  SETTINGS_LANGUAGES,
  type CustomModelEntry,
  type SettingsLanguage,
} from "@/utils/settings";
import { sendMessage } from "@/utils/messaging";
import { validServerPeer } from "@/utils/pairingJournal";
import { t } from "@/utils/i18n";

interface SettingsPanelProps {
  onClose: () => void;
}

/**
 * Panel de ajustes de la extensión. Al guardar: sanitiza, escribe en
 * `chrome.storage.local` y avisa al background (`SETTINGS_CHANGED`) para que
 * reenvíe el POST /token con los settings nuevos si hay perfil.
 */
export function SettingsPanel({ onClose }: SettingsPanelProps) {
  const [model, setModel] = useState(DEFAULT_EXTENSION_SETTINGS.editor.model);
  const [language, setLanguage] = useState<SettingsLanguage>(DEFAULT_EXTENSION_SETTINGS.language);
  const [maxDuration, setMaxDuration] = useState(
    String(DEFAULT_EXTENSION_SETTINGS.chat.maxDurationMinutes),
  );
  const [customJson, setCustomJson] = useState("[]");
  const [receiverPorts, setReceiverPorts] = useState(
    DEFAULT_EXTENSION_SETTINGS.receiver.ports.join(", "),
  );
  const [deep, setDeep] = useState(DEFAULT_EXTENSION_SETTINGS.debug.deep);
  const [customError, setCustomError] = useState<string | null>(null);
  const [portsError, setPortsError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pairStatus, setPairStatus] = useState<{configured:boolean;held:boolean;port?:number}>();
  const [pairFile, setPairFile] = useState<File | null>(null);
  const pairFileInput = useRef<HTMLInputElement>(null);
  const [freshConfirmed, setFreshConfirmed] = useState(false);
  const [pairNotice, setPairNotice] = useState("");

  const provisionPair = async () => {
    if (!freshConfirmed || !pairFile) return;
    setBusy(true);
    setPairNotice("");
    try {
      // A native local picker is the only key input. Never put key contents
      // in React state, rendered controls, clipboard, or console diagnostics.
      if (pairFile.size > 8192) throw new Error("Invalid pairing file");
      const peer: unknown = JSON.parse(await pairFile.text());
      if (!validServerPeer(peer)) throw new Error("Invalid pairing file");
      await sendMessage("PROVISION_SERVER_PAIR", {peer,freshConfirmed:true});
      setPairStatus(await sendMessage("GET_SERVER_PAIR_STATUS",undefined));
      setPairNotice("Fresh local pairing saved. No credentials sent by provisioning.");
    } catch {
      setPairNotice("Pairing not saved. Verify the fresh server pair and local journal. Do not reuse an old key.");
    } finally {
      setPairFile(null);
      if (pairFileInput.current) pairFileInput.current.value = "";
      setFreshConfirmed(false);
      setBusy(false);
    }
  };

  useEffect(() => {
    void (async () => {
      const settings = await getStorage("settings");
      setModel(settings.editor.model);
      setLanguage(settings.language);
      setMaxDuration(String(settings.chat.maxDurationMinutes));
      setCustomJson(JSON.stringify(settings.models.custom, null, 2));
      setReceiverPorts(settings.receiver.ports.join(", "));
      setDeep(settings.debug.deep);
      try { setPairStatus(await sendMessage("GET_SERVER_PAIR_STATUS",undefined)); }
      catch { setPairStatus({configured:false,held:true}); }
    })();
  }, []);

  const save = async () => {
    setBusy(true);
    setCustomError(null);
    setPortsError(null);
    setSaved(false);
    try {
      // El textarea se valida aquí: tiene que ser un array JSON de tones u
      // objetos {tone, name}; sanitizeExtensionSettings tira lo que no valga.
      let custom: CustomModelEntry[];
      try {
        const parsed: unknown = JSON.parse(customJson);
        if (!Array.isArray(parsed)) throw new Error("not an array");
        custom = parsed as CustomModelEntry[];
      } catch {
        setCustomError(t("settings.customModels.error"));
        return;
      }

      // Puertos del receptor separados por comas; sanitizeTokenServerPorts
      // tira los inválidos y, si no queda ninguno, cae en el defecto.
      const ports = receiverPorts
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean)
        .map(Number);
      if (ports.some((p) => !Number.isInteger(p) || p < 1024 || p > 65535)) {
        setPortsError(t("settings.receiverPorts.error"));
        return;
      }

      const sanitized = sanitizeExtensionSettings({
        language,
        editor: { model },
        chat: { maxDurationMinutes: Number(maxDuration) },
        models: { custom },
        receiver: { ports },
        debug: { deep },
      });
      await setStorage("settings", sanitized);
      // El background reenvía el perfil+settings al backend si hay perfil.
      await sendMessage("SETTINGS_CHANGED", undefined);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setBusy(false);
    }
  };

  const modelOptions = ["auto", ...BUILTIN_EDITOR_MODELS];

  return (
    <section className="panel" aria-label={t("settings.title")}>
      <h2 className="panel-title">{t("settings.title")}</h2>

      <label className="field">
        <span className="label">{t("settings.model")}</span>
        <select
          className="input"
          value={model}
          disabled={busy}
          onChange={(e) => setModel(e.target.value)}
        >
          {modelOptions.map((m) => (
            <option key={m} value={m}>
              {m === "auto" ? t("settings.model.auto") : m}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span className="label">{t("settings.language")}</span>
        <select
          className="input"
          value={language}
          disabled={busy}
          onChange={(e) => setLanguage(e.target.value as SettingsLanguage)}
        >
          {SETTINGS_LANGUAGES.map((l) => (
            <option key={l} value={l}>
              {l === "auto" ? t("settings.language.auto") : l}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span className="label">{t("settings.timeout")}</span>
        <input
          className="input"
          type="number"
          min={MIN_TURN_MINUTES}
          max={MAX_TURN_MINUTES}
          value={maxDuration}
          disabled={busy}
          onChange={(e) => setMaxDuration(e.target.value)}
        />
      </label>

      <label className="field">
        <span className="label">{t("settings.customModels")}</span>
        <textarea
          className="input textarea"
          rows={4}
          spellCheck={false}
          value={customJson}
          disabled={busy}
          onChange={(e) => {
            setCustomJson(e.target.value);
            setCustomError(null);
          }}
        />
        <span className="hint">{t("settings.customModels.hint")}</span>
        {customError && (
          <span className="field-error" role="alert">
            {customError}
          </span>
        )}
      </label>

      <label className="field">
        <span className="label">{t("settings.receiverPorts")}</span>
        <input
          className="input"
          type="text"
          inputMode="numeric"
          spellCheck={false}
          placeholder="51827"
          value={receiverPorts}
          disabled={busy}
          onChange={(e) => {
            setReceiverPorts(e.target.value);
            setPortsError(null);
          }}
        />
        <span className="hint">{t("settings.receiverPorts.hint")}</span>
        {portsError && (
          <span className="field-error" role="alert">
            {portsError}
          </span>
        )}
      </label>

      <label className="field checkbox-row">
        <input
          type="checkbox"
          checked={deep}
          disabled={busy}
          onChange={(e) => setDeep(e.target.checked)}
        />
        <span className="label">{t("settings.debugDeep")}</span>
      </label>

      <fieldset className="field">
        <legend className="label">Secure local M365 Server pairing</legend>
        <p className="hint">
          {pairStatus?.held ? "HELD: repair with a separately provisioned fresh pair. Never replay an unknown sign-out."
            : pairStatus?.configured ? `Configured on loopback port ${pairStatus.port}` : "Not provisioned. Credential transfer is held."}
        </p>
        <p className="hint">Provision the matching server peer first with a new 256-bit random key and fresh IDs.
          For repair, revoke the old server pair before replacing it here. This is only credential refresh, not browser inference fallback.</p>
        <label className="field"><span className="label">Owner-provisioned local pairing JSON file</span>
          <input className="input" type="file" accept=".json,application/json" ref={pairFileInput} disabled={busy}
            onChange={e=>setPairFile(e.target.files?.[0]??null)} /></label>
        <p className="hint">Select the owner-only pairing file. Its contents are not displayed or logged. Remove the temporary local file after import.</p>
        <label className="field checkbox-row"><input type="checkbox" checked={freshConfirmed} disabled={busy}
          onChange={e=>setFreshConfirmed(e.target.checked)} />
          <span className="label">I provisioned a new matching server pair and revoked any old pair.</span></label>
        <button className="button" disabled={busy||!freshConfirmed||!pairFile}
          onClick={()=>void provisionPair()}>Provision fresh server pair</button>
        {pairNotice&&<p className="hint" role="status">{pairNotice}</p>}
      </fieldset>

      <div className="actions">
        <button
          className={`button ${saved ? "done" : "primary"}`}
          disabled={busy || customError !== null || portsError !== null}
          onClick={() => void save()}
        >
          {t(saved ? "settings.saved" : "settings.save")}
        </button>
        <button className="button" disabled={busy} onClick={onClose}>
          {t("settings.close")}
        </button>
      </div>
    </section>
  );
}
