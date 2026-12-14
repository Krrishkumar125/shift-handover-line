// Shift Handover Line call flow. Deterministic, so every turn can be tested without a phone call.
// The optional language model only rewrites replies; the state changes here decide what is saved.

const SITES = ["north depot", "south depot", "harbour warehouse", "city clinic"];
const YES = /^(yes|yeah|yep|correct|right|that's right|thats right|confirm|save it|ok|okay)\b/i;
const NO = /^(no|nope|wrong|not right|change)\b/i;

export function classifyItem(text) {
  const t = text.toLowerCase();
  if (/\b(urgent|asap|immediately|right away|danger|leak|alarm)\b/.test(t)) return "urgent";
  if (/\b(done|finished|completed|fixed|resolved)\b/.test(t) && !/\b(not|still|isn't|isnt)\b/.test(t)) return "done";
  return "pending";
}

export function splitItems(text) {
  return text
    .split(/[.;\n]|\band then\b|\balso\b/i)
    .map((s) => s.replace(/^\s*(and|then)\s+/i, "").trim())
    .filter((s) => s.length > 2)
    .map((s) => ({ text: s, kind: classifyItem(s) }));
}

export function findSite(text) {
  const t = text.toLowerCase();
  return SITES.find((s) => t.includes(s)) || null;
}

export class CallSession {
  constructor({ callId, store, direction = "in" }) {
    this.callId = callId;
    this.store = store;
    this.stage = "identify";
    this.site = null;
    this.name = null;
    this.draft = [];
    this.savedThisCall = [];
    this.turns = 0;
    this.direction = direction;
  }

  say(text, extra = {}) {
    return { text, stage: this.stage, ...extra };
  }

  /** Handle one caller utterance. Returns what the agent says. */
  handle(utterance) {
    const text = String(utterance || "").trim();
    this.turns += 1;
    if (!text) return this.say("Sorry, I did not catch that. Could you say it again?");

    if (/\b(goodbye|bye|that's all|thats all|hang up|end call)\b/i.test(text) && this.stage !== "confirm") {
      this.stage = "ended";
      return this.say("Thanks. Goodbye.", { end: true });
    }

    switch (this.stage) {
      case "identify": {
        const site = findSite(text);
        const nameMatch = text.match(/(?:i am|i'm|this is|my name is)\s+([a-z]+)/i);
        if (nameMatch) this.name = nameMatch[1][0].toUpperCase() + nameMatch[1].slice(1).toLowerCase();
        if (!site) return this.say("Which site are you calling about: North Depot, South Depot, Harbour Warehouse or City Clinic?");
        this.site = site;
        this.stage = "menu";
        return this.say(`Thanks${this.name ? " " + this.name : ""}. You are calling about ${title(site)}. Do you want to leave a handover, or hear what is open?`);
      }
      case "menu": {
        if (/\b(hear|what('s| is) open|brief|read|listen|know)\b/i.test(text)) {
          this.stage = "brief";
          return this.brief();
        }
        if (/\b(leave|record|handover|report|log)\b/i.test(text)) {
          this.stage = "capture";
          return this.say("Go ahead. Tell me what is done, what is still pending, and anything urgent. Say finished when you are done.");
        }
        if (/\b(mark|close)\b/i.test(text)) {
          this.stage = "closing";
          return this.say("Which item number should I mark done?");
        }
        return this.say("Please say leave a handover, hear what is open, or mark an item done.");
      }
      case "capture": {
        if (/\b(finished|that's it|thats it|that is all|done talking)\b/i.test(text) && splitItems(text.replace(/\b(finished|that's it|thats it|that is all|done talking)\b/gi, "")).length === 0) {
          if (!this.draft.length) {
            this.stage = "menu";
            return this.say("I have nothing to save yet. Do you want to leave a handover, or hear what is open?");
          }
          this.stage = "confirm";
          return this.say(this.readback());
        }
        const cleaned = text.replace(/\b(finished|that's it|thats it|that is all)\b/gi, "").trim();
        const items = splitItems(cleaned);
        this.draft.push(...items);
        if (/\b(finished|that's it|thats it|that is all)\b/i.test(text)) {
          this.stage = "confirm";
          return this.say(this.readback());
        }
        return this.say(`Noted ${items.length === 1 ? "that" : items.length + " items"}. Anything else? Say finished when you are done.`);
      }
      case "confirm": {
        if (YES.test(text)) {
          const saved = this.store.saveConfirmed({ site: this.site, callId: this.callId, author: this.name || "caller", items: this.draft });
          const repeated = this.draft.length - saved.length;
          this.savedThisCall.push(...saved);
          this.draft = [];
          this.stage = "menu";
          const dup = repeated > 0 ? ` ${repeated} ${repeated === 1 ? "item was" : "items were"} already saved from this call, so I did not save ${repeated === 1 ? "it" : "them"} again.` : "";
          return this.say(`Saved ${saved.length} ${saved.length === 1 ? "item" : "items"} for ${title(this.site)}.${dup} Anything else?`, { saved: saved.map((s) => s.id) });
        }
        if (NO.test(text)) {
          this.draft = [];
          this.stage = "capture";
          return this.say("Okay, I have not saved anything. Please tell me the handover again.");
        }
        return this.say("Please say yes to save it, or no to start again. " + this.readback());
      }
      case "brief":
        this.stage = "menu";
        return this.brief();
      case "closing": {
        const m = text.match(/h?\s*0*(\d+)/i);
        if (!m) return this.say("Please say the item number, for example H0003.");
        const id = "H" + m[1].padStart(4, "0");
        const r = this.store.markDone(this.site, id);
        this.stage = "menu";
        if (!r.ok) return this.say(r.reason + " Anything else?");
        return this.say(r.already ? `${id} was already marked done.` : `Marked ${id} done.` + " Anything else?");
      }
      default:
        return this.say("This call has ended.", { end: true });
    }
  }

  readback() {
    const parts = this.draft.map((d, i) => `${i + 1}, ${d.kind}: ${d.text}`);
    return `Let me read that back. ${parts.join(". ")}. Should I save this handover?`;
  }

  brief() {
    const open = this.store.openItems(this.site);
    this.stage = "menu";
    if (!open.length) return this.say(`There is nothing open for ${title(this.site)}. Anything else?`);
    const lines = open.map((i) => `${i.id}, ${i.kind}: ${i.text}`);
    return this.say(`${open.length} open ${open.length === 1 ? "item" : "items"} for ${title(this.site)}. ${lines.join(". ")}. Anything else?`, { open: open.map((i) => i.id) });
  }

  /** The caller talked over the agent. Nothing unconfirmed is saved or lost. */
  interrupt() {
    return { stage: this.stage, draftCount: this.draft.length };
  }

  /** The call dropped. Draft items that were never confirmed are discarded. */
  hangup() {
    const discarded = this.draft.length;
    this.draft = [];
    this.stage = "ended";
    return { discarded };
  }
}

function title(site) {
  return site.replace(/\b\w/g, (c) => c.toUpperCase());
}
