import * as vscode from "vscode";
import { accountKind } from "@m365copilot/core";
import {
  describeProfile,
  parsePastedProfile,
  type CopilotProfile,
  debug,
} from "@m365copilot/core/bizchat";
import { t } from "./i18n";

const SECRET_KEY = "m365copilot.profile.v1";

/** What to do about a token that cannot be used, which depends on the kind of account. */
export function unusableTokenMessage(profile: CopilotProfile): string {
  return t(accountKind(profile) === "personal" ? "watcher.rejectedPersonal" : "token.expired");
}

/**
 * Stores the captured Copilot profile in VS Code SecretStorage (encrypted,
 * per-machine) and notifies listeners when it changes so the model picker can
 * refresh its warning state.
 */
export class ProfileStore {
  private cached: CopilotProfile | null | undefined;
  private revision = 0;
  // Local credential mutations are ordered at admission, not completion.
  // Recover the queue after failure so an attempted write cannot block a
  // later sign-out. This is per-store protection, not cross-window CAS.
  private mutationTail: Promise<void> = Promise.resolve();

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationTail.then(operation);
    this.mutationTail = result.then(() => {}, () => {});
    return result;
  }
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;
  private readonly secrets: vscode.SecretStorage;

  constructor(secrets: vscode.SecretStorage) {
    this.secrets = secrets;
    // Cross-window sync: another window writing the secret should refresh
    // this window's cache and picker.
    this.disposable = secrets.onDidChange((e) => {
      if (e.key === SECRET_KEY) {
        debug("profile", "the stored secret changed (this or another window); cache dropped");
        this.publish(undefined);
      }
    });
  }

  private readonly disposable: vscode.Disposable;

  async get(): Promise<CopilotProfile | null> {
    await this.mutationTail;
    return this.readCurrent();
  }

  private async readCurrent(): Promise<CopilotProfile | null> {
    while (this.cached === undefined) {
      const revision = this.revision;
      const raw = await this.secrets.get(SECRET_KEY);
      if (revision !== this.revision) continue;
      try {
        this.cached = raw ? (JSON.parse(raw) as CopilotProfile) : null;
      } catch {
        this.cached = null;
      }
    }
    return this.cached;
  }

  private publish(profile: CopilotProfile | null | undefined): void {
    this.revision++;
    this.cached = profile;
    this.changeEmitter.fire();
  }

  async has(): Promise<boolean> {
    return (await this.get()) !== null;
  }

  /**
   * Store what the browser pushed. Returns the normalized profile. The browser
   * also sends the same token again (a model it saw, its retries), which does
   * not bring a rejected one back to life.
   */
  async setFromPaste(pasted: string): Promise<CopilotProfile> {
    const profile = parsePastedProfile(pasted);
    return this.mutate(async () => {
      const current = await this.readCurrent();
      const stillRejected = current?.tokenRejected && current.accessToken === profile.accessToken;
      return this.persist(stillRejected ? { ...profile, tokenRejected: true } : profile);
    });
  }

  /** The service refused this token: from now on it counts as expired. */
  async markRejected(accessToken: string): Promise<void> {
    await this.mutate(async () => {
      const current = await this.readCurrent();
      if (!current || current.accessToken !== accessToken || current.tokenRejected) return;
      await this.persist({ ...current, tokenRejected: true });
    });
  }

  /** Store an already parsed profile (see {@link parsePastedProfile}). */
  async set(profile: CopilotProfile): Promise<CopilotProfile> {
    return this.mutate(() => this.persist(profile));
  }

  private async persist(profile: CopilotProfile): Promise<CopilotProfile> {
    await this.secrets.store(SECRET_KEY, JSON.stringify(profile));
    debug("profile", "profile stored in SecretStorage", () => describeProfile(profile));
    this.publish(profile);
    return profile;
  }

  async clear(): Promise<void> {
    await this.mutate(async () => {
      await this.secrets.delete(SECRET_KEY);
      debug("profile", "profile deleted from SecretStorage");
      this.publish(null);
    });
  }

  dispose(): void {
    this.disposable.dispose();
    this.changeEmitter.dispose();
  }
}
