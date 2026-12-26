/**
 * Minimal `vscode` module stub so tokenServer.ts (the only src module the
 * tests import that needs `vscode`) can run without a VS Code host.
 * Configuration values come from `globalThis.__vscodeConfig`, set by tests.
 */
export class Disposable {
  private readonly fn: (() => void) | undefined;
  constructor(fn?: () => void) { this.fn = fn; }
  dispose(): void {
    this.fn?.();
  }
}

export class EventEmitter<T> {
  private listeners: Array<(event: T) => void> = [];
  readonly event = (listener: (event: T) => void): Disposable => {
    this.listeners.push(listener);
    return new Disposable(() => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    });
  };
  fire(data: T): void {
    for (const listener of [...this.listeners]) listener(data);
  }
  dispose(): void {
    this.listeners = [];
  }
}

interface StubConfig {
  [section: string]: { [key: string]: unknown };
}

export const workspace = {
  getConfiguration(section?: string): { get: (key: string) => unknown } {
    const store = (globalThis as { __vscodeConfig?: StubConfig }).__vscodeConfig ?? {};
    const values = store[section ?? ""] ?? {};
    return { get: (key: string) => values[key] };
  },
};
