/**
 * Puts one turn's text together out of the frames BizChat sends it in, and
 * hands back only what is new.
 *
 * An answer can come as several bot messages (Claude narrates in one and
 * writes its tool call in the next), and each message is sent more than once:
 *
 *  - a frame with a `cursor` names the message that the next deltas extend,
 *    and says what it reads so far;
 *  - `writeAtCursor` deltas carry the text as the model writes it, and no
 *    message id of their own;
 *  - since December 2026, a second `cursor` frame can say that the message
 *    reads "" and one delta then carries its whole text again;
 *  - a last snapshot repeats the message after M365's own clean-up, which
 *    deletes `[word]:` even inside code, so it can differ from what the model
 *    wrote.
 *
 * Taking any of those repeats for new text doubled or tripled the answer, and
 * left a tool call that never closed (#53, #63). What was handed out cannot be
 * taken back, so a repeat only adds what goes past it.
 *
 * The frames are described in github.com/cramt/m365-copilot-proxy (MIT),
 * docs/m365-copilot-api.md §6 and docs/hypotheses.md §77.
 */

interface Message {
  /** What the caller has of this message. */
  shown: string;
  /** What the message reads now: behind `shown` while it is being sent again. */
  text: string;
  /** Its `text` field when the card the deltas extend said less. */
  claimed: string;
}

/** Below this, a text that is repeated may just be an answer that repeats itself. */
const MIN_REPEAT_CHARS = 24;

export class TurnText {
  private readonly messages = new Map<string, Message>();
  private readonly note: (what: string, sizes: Record<string, number>) => void;
  /** The message the next delta extends. */
  private target = "";
  private cursorSeen = false;
  private lastShown: Message | undefined;
  /** Everything handed out so far. */
  private all = "";

  /** `note` hears about the text that was left out, for the deep trace. */
  constructor(note: (what: string, sizes: Record<string, number>) => void = () => {}) {
    this.note = note;
  }

  /** How many messages the turn has had. */
  get messageCount(): number {
    return this.messages.size;
  }

  /** A cursor names the message that the next deltas extend. */
  pointAt(id: string): void {
    this.cursorSeen = true;
    this.target = id;
  }

  /**
   * The message under the cursor, as its frame states it. `card` is the text
   * the deltas extend; `text`, the message's own field, can already hold a
   * first `<` or `(` that the card does not have yet.
   */
  restate(id: string, card: string, text: string): string {
    this.pointAt(id);
    const known = this.messages.get(id);
    if (known && card === "" && known.shown) {
      this.note("the service is sending a message again", { shown: known.shown.length });
      known.text = "";
      return "";
    }
    const added = this.snapshot(id, card);
    const message = this.messages.get(id);
    if (message && text !== card) message.claimed = text;
    return added;
  }

  /** One message's whole text so far. */
  snapshot(id: string | undefined, text: string): string {
    const key = id ?? "";
    // Without cursors in the stream, the deltas extend the last message seen.
    if (!this.cursorSeen) this.target = key;
    const known = this.messages.get(key);
    if (!known) {
      const message: Message = { shown: this.shownElsewhere(text), text, claimed: "" };
      this.messages.set(key, message);
      return this.advance(message);
    }
    if (text.startsWith(known.shown)) {
      known.text = text;
      return this.advance(known);
    }
    // An older snapshot, or the cleaned-up copy: the model's own text stays.
    if (!known.shown.startsWith(text))
      this.note("left out a snapshot that does not match the streamed text", {
        shown: known.shown.length,
        snapshot: text.length,
      });
    return "";
  }

  /** Text written at the cursor. */
  delta(text: string): string {
    let message = this.messages.get(this.target);
    if (!message) {
      message = { shown: "", text: "", claimed: "" };
      this.messages.set(this.target, message);
    }
    const { shown } = message;
    if (message.text !== shown) {
      message.text += text; // being sent again
      return this.advance(message);
    }
    if (shown.length >= MIN_REPEAT_CHARS && text.startsWith(shown)) {
      this.note("a delta repeats the whole message", { shown: shown.length });
      message.text = text;
      return this.advance(message);
    }
    message.shown = message.text = shown + text;
    return this.show(message, text);
  }

  /**
   * The turn is over: what was still waiting. A message that was sent again
   * and came out different is compared with what was shown, and only text that
   * was never shown is added.
   */
  finish(): string {
    let added = "";
    for (const message of this.messages.values()) {
      const { shown, text, claimed } = message;
      if (!shown.startsWith(text)) {
        const end = shown.slice(-MIN_REPEAT_CHARS);
        const at = text.lastIndexOf(end);
        // The same message, changed somewhere before its end: only what follows is new.
        if (at !== -1) added += this.show(message, text.slice(at + end.length));
        // Neither that nor a shorter copy of it: another text took its place.
        else if (!shown.includes(text.slice(-MIN_REPEAT_CHARS)))
          added += this.show(message, text, true);
      } else if (claimed.length > shown.length && claimed.startsWith(shown)) {
        added += this.show(message, claimed.slice(shown.length));
      }
    }
    return added;
  }

  /** What `message` now reads beyond what the caller has of it. */
  private advance(message: Message): string {
    const { shown, text } = message;
    if (text.length <= shown.length || !text.startsWith(shown)) return "";
    message.shown = text;
    return this.show(message, text.slice(shown.length));
  }

  /** `text`, on its own paragraph when the last thing handed out was another message's. */
  private show(
    message: Message,
    text: string,
    apart = this.lastShown !== undefined && this.lastShown !== message,
  ): string {
    if (!text) return "";
    const gap = !apart || this.all.endsWith("\n\n") ? "" : this.all.endsWith("\n") ? "\n" : "\n\n";
    this.lastShown = message;
    this.all += gap + text;
    return gap + text;
  }

  /**
   * What the caller already has of a message with a new id: the service can
   * repeat one under another id (#53).
   */
  private shownElsewhere(text: string): string {
    if (!text) return "";
    for (const { shown } of this.messages.values()) {
      const repeats =
        shown === text ||
        (text.length >= MIN_REPEAT_CHARS && shown.startsWith(text)) ||
        (shown.length >= MIN_REPEAT_CHARS && text.startsWith(shown));
      if (repeats) return shown;
    }
    return text.length >= MIN_REPEAT_CHARS && this.all.endsWith(text) ? text : "";
  }
}
