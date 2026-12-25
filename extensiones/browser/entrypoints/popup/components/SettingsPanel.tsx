import { useEffect,useState } from "react";
import { getStorage,setStorage } from "@/utils/storage";
import { LOCAL_SERVER_RECEIVER_PORT,LOCAL_SERVER_RECEIVER_HOST,validLocalReceiverPort } from "@/utils/receiver";
import { sanitizeExtensionSettings } from "@/utils/settings";
import { sendMessage } from "@/utils/messaging";
import { t } from "@/utils/i18n";
interface SettingsPanelProps { onClose:()=>void }
/** The companion only configures its local credential receiver. Model and
 * inference settings belong to the Server and VS Code, never this popup. */
export function SettingsPanel({onClose}:SettingsPanelProps) {
  const [enabled,setEnabled]=useState(false);
  const [port,setPort]=useState(String(LOCAL_SERVER_RECEIVER_PORT));
  const [busy,setBusy]=useState(false);
  const [saved,setSaved]=useState(false);
  useEffect(()=>{void getStorage("settings").then(settings=>{
    setEnabled(settings.receiver.ports.length===1);
    setPort(String(settings.receiver.ports[0]??LOCAL_SERVER_RECEIVER_PORT));
  });},[]);
  const save=async()=>{
    setBusy(true);
    try{
      await setStorage("settings",sanitizeExtensionSettings({receiver:{ports:enabled?[Number(port)]:[]}}));
      await sendMessage("SETTINGS_CHANGED",undefined);
      setSaved(true);
    }finally{setBusy(false);}
  };
  return <section className="panel" aria-label={t("settings.title")}>
    <h2 className="panel-title">{t("settings.title")}</h2>
    <label className="field checkbox-row">
      <input type="checkbox" checked={enabled} disabled={busy} onChange={e=>{setEnabled(e.target.checked);setSaved(false);}} />
      <span className="label">{t("settings.localServer")}</span>
    </label>
    <label className="field"><span className="label">{t("settings.localServer.port")}</span>
      <input className="input" type="number" min={1024} max={65535} value={port} disabled={busy||!enabled}
        onChange={e=>{setPort(e.target.value);setSaved(false);}}/>
    </label>
    <p className="hint">{t("settings.localServer.hint",LOCAL_SERVER_RECEIVER_HOST,port)}</p>
    <div className="actions">
      <button className={`button ${saved?"done":"primary"}`} disabled={busy||(enabled&&!validLocalReceiverPort(Number(port)))} onClick={()=>void save()}>
        {t(saved?"settings.saved":"settings.save")}
      </button>
      <button className="button" disabled={busy} onClick={onClose}>{t("settings.close")}</button>
    </div>
  </section>;
}
