import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type * as vscode from "vscode";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") {
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent(`
          export class EventEmitter {
            listeners = new Set();
            event = (listener) => {
              this.listeners.add(listener);
              return { dispose: () => this.listeners.delete(listener) };
            };
            fire() { for (const listener of this.listeners) listener(); }
            dispose() { this.listeners.clear(); }
          }
          export const workspace = {
            getConfiguration: () => ({ get: (_, fallback) => fallback }),
            onDidChangeConfiguration: () => ({ dispose() {} }),
          };
          export const window = { showInformationMessage: async () => undefined };
        `)}`,
      };
    }
    return nextResolve(specifier, context);
  },
});

const { installModelRegistry } = await import("../src/models.ts");
const { ProfileStore } = await import("../src/secrets.ts");
const { parsePastedProfile } = await import("@m365copilot/core/bizchat");

function profile(tenant: string, signature: string) {
  const claims = Buffer.from(JSON.stringify({ oid: "same-user", tid: tenant })).toString("base64url");
  return parsePastedProfile(`eyJhbGciOiJub25lIn0.${claims}.${signature}`);
}

function storage(get: vscode.SecretStorage["get"]): vscode.SecretStorage {
  return {
    get,
    store: async () => {},
    delete: async () => {},
    keys: async () => [],
    onDidChange: () => ({ dispose() {} }),
  };
}

function menu(...tones: string[]): Response {
  return Response.json({
    gptList: [
      {
        clientPreferences: {
          modelSelectorMetadata: {
            availableModelSelectionOptions: tones.map((id) => ({ id, menuItemTitle: id })),
          },
        },
      },
    ],
  });
}

test("picker isolates menus and flags across tenants, refreshes and sign-out", async (t) => {
  const a = profile("tenant-a", "first");
  const renewedA = profile("tenant-a", "renewed");
  const b = profile("tenant-b", "first");
  const late = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  let delayA = false;
  let offline = false;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    if (offline) throw new Error("offline");
    const token = new Headers(init?.headers).get("Authorization");
    if (token === `Bearer ${a.accessToken}`) {
      if (delayA) {
        requested.resolve();
        await late.promise;
        return menu("Chat", "StaleA");
      }
      return menu("Chat", "TenantA");
    }
    assert.equal(token, `Bearer ${b.accessToken}`);
    return menu("Chat", "TenantB");
  });

  const values = new Map<string, unknown>([
    ["m365copilot.models.account", { entries: [{ tone: "Unscoped" }] }],
    ["m365copilot.models.unavailable", { Chat: { reason: "unscoped", at: Date.now() } }],
  ]);
  const memento = {
    keys: () => [...values.keys()],
    get: <T,>(key: string, fallback?: T) => (values.has(key) ? values.get(key) : fallback),
    update: async (key: string, value: unknown) => {
      if (value === undefined) values.delete(key);
      else values.set(key, value);
    },
  } as vscode.Memento;
  const store = new ProfileStore(storage(async () => JSON.stringify(a)));
  const registry = installModelRegistry(memento, store, () => {});
  t.after(() => {
    registry.dispose();
    store.dispose();
  });
  const tones = () => registry.models.map((model) => model.tone);

  assert.equal(await registry.refresh(), undefined);
  assert.ok(tones().includes("TenantA"));
  assert.ok(!tones().includes("Unscoped"));
  assert.equal(registry.unavailability("Chat"), undefined);
  await registry.setAvailability(a, "Chat", false, "A only");

  delayA = true;
  const pendingA = registry.refresh();
  await requested.promise;
  await store.set(b);
  assert.ok(!tones().includes("TenantA"));
  assert.equal(registry.unavailability("Chat"), undefined);
  assert.equal(await registry.refresh(), undefined);
  assert.ok(tones().includes("TenantB"));
  await registry.setAvailability(b, "Chat", false, "B only");
  await registry.setAvailability(a, "Chat", true);
  assert.equal(registry.unavailability("Chat")?.reason, "B only");

  late.resolve();
  await pendingA;
  assert.ok(tones().includes("TenantB"));
  assert.ok(!tones().includes("StaleA"));

  offline = true;
  await store.set(renewedA);
  assert.equal(await registry.refresh(), "offline");
  assert.ok(tones().includes("TenantA"));
  assert.ok(!tones().includes("StaleA"));
  assert.equal(registry.unavailability("Chat")?.reason, "A only");

  await store.clear();
  assert.ok(!tones().includes("TenantA"));
  assert.equal(registry.unavailability("Chat"), undefined);
});

test("a profile read started before a credential change cannot restore the old profile", async () => {
  const old = profile("tenant-a", "first");
  const current = profile("tenant-b", "first");
  const read = Promise.withResolvers<string>();
  const store = new ProfileStore(storage(() => read.promise));
  try {
    const pending = store.get();
    await store.set(current);
    read.resolve(JSON.stringify(old));
    assert.equal(await pending, current);
    assert.equal(await store.get(), current);
  } finally {
    store.dispose();
  }
});
