import {useEffect,useState} from "react";
import {getStorage,setStorage} from "@/utils/storage";
import {validLocalReceiverPort} from "@/utils/receiver";
import {sanitizeExtensionSettings} from "@/utils/settings";
import {sendMessage} from "@/utils/messaging";
import {t} from "@/utils/i18n";
interface SettingsPanelProps {onClose:()=>void}
/** Retain owner-controlled local receiver ports; inference options live in
 * Server and VS Code, never the browser companion. */
export function SettingsPanel({onClose}:SettingsPanelProps){
  const [ports,setPorts]=useState("");
  const [busy,setBusy]=useState(false);
  const [saved,setSaved]=useState(false);
  useEffect(()=>{void getStorage("settings").then(settings=>setPorts(settings.receiver.ports.join(", ")));},[]);
  const parsed=ports.split(",").map(p=>p.trim()).filter(Boolean).map(Number);
  const valid=parsed.every(validLocalReceiverPort);
  const save=async()=>{
    if(!valid)return;
    setBusy(true);
    try{
      await setStorage("settings",sanitizeExtensionSettings({receiver:{ports:parsed}}));
      await sendMessage("SETTINGS_CHANGED",undefined);
      setSaved(true);
    }finally{setBusy(false);}
  };
  return <section className="panel" aria-label={t("settings.title")}>
    <h2 className="panel-title">{t("settings.title")}</h2>
    <label className="field"><span className="label">{t("settings.localServer.port")}</span>
      <input className="input" type="text" inputMode="numeric" spellCheck={false} value={ports} disabled={busy}
        onChange={e=>{setPorts(e.target.value);setSaved(false);}}/>
    </label>
    <p className="hint">{t("settings.localServer.hint")}</p>
    {!valid&&<p className="field-error" role="alert">{t("settings.localServer.invalid")}</p>}
    <div className="actions">
      <button className={`button ${saved?"done":"primary"}`} disabled={busy||!valid} onClick={()=>void save()}>
        {t(saved?"settings.saved":"settings.save")}
      </button>
      <button className="button" disabled={busy} onClick={onClose}>{t("settings.close")}</button>
    </div>
  </section>;
}
