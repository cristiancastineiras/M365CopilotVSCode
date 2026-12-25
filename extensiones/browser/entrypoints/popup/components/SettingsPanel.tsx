import {useEffect,useState} from "react";
import type {AccountKind} from "@m365copilot/core";
import type {ObservedModelGroup} from "@/utils/detectedModels";
import {StatusRow} from "./StatusRow";
import {getStorage,setStorage} from "@/utils/storage";
import {validLocalReceiverPort} from "@/utils/receiver";
import {sanitizeExtensionSettings} from "@/utils/settings";
import {sendMessage} from "@/utils/messaging";
import {t} from "@/utils/i18n";
interface SettingsPanelProps {
  onClose:()=>void;
  kind:AccountKind|null;
  modelDiscovery:ObservedModelGroup[];
  modelDiscoverySource:"live"|"cached"|null;
  requestedTone:string|null;
}
/** Retain owner-controlled local receiver ports; inference options live in
 * Server and VS Code, never the browser companion. */
export function SettingsPanel({onClose,kind,modelDiscovery,modelDiscoverySource,requestedTone}:SettingsPanelProps){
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
    <dl className="list">
        <StatusRow
          label={t("row.account")}
          tone={kind ? "ok" : "neutral"}
          value={t(
            kind === "personal"
              ? "account.personal"
              : kind === "enterprise"
                ? "account.enterprise"
                : "account.none",
          )}
        />
    </dl>
    <section className="technical-details" aria-label={t("detected.title")}>
        <h2 className="panel-title">{t("detected.title")}</h2>
        {modelDiscovery.length>0&&modelDiscoverySource==="cached"&&<p className="hint">{t("detected.cached")}</p>}
        {modelDiscovery.length>0
          ? modelDiscovery.map(group=><div key={group.lane} className="field">
              <span className="label">{t(group.lane==="included"?"detected.included":"detected.paid")}</span>
              <span className="hint">{group.source} · {group.scenario} · {new Date(group.observedAt).toLocaleString()}</span>
              {group.menus?group.menus.map(menu=><div key={menu.index} className="field">
                <span className="label">{menu.experienceName?`${menu.experienceName} (${t("detected.menu",menu.index+1)})`:t("detected.menu",menu.index+1)}</span>
                {menu.selectors.length>0?<ul>{menu.selectors.map(id=><li key={id}>{/^magic$/i.test(id)?t("detected.auto",id):id}</li>)}</ul>
                  :<span className="hint">{t("detected.status.empty")}</span>}
              </div>):group.selectors.length>0?<ul>{group.selectors.map(id=><li key={id}>{id}</li>)}</ul>
                :<span className="hint">{t(`detected.status.${group.status}`)}</span>}
            </div>)
          : <p className="hint">{t("detected.unknown")}</p>}
        {requestedTone&&<p className="hint">{t("detected.requestTone",requestedTone)}</p>}
        <p className="hint">{t("detected.readOnly")}</p>
    </section>
  </section>;
}
