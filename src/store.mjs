// Handover store. Every write is idempotent: the same call and item saved twice stays one item.
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";

export class HandoverStore {
  constructor(file = null) {
    this.file = file;
    this.items = [];
    this.seen = new Set();
    if (file && existsSync(file)) {
      const data = JSON.parse(readFileSync(file, "utf8"));
      this.items = data.items || [];
      this.seen = new Set(data.seen || []);
    }
  }

  persist() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify({ items: this.items, seen: [...this.seen] }, null, 2));
    renameSync(tmp, this.file);
  }

  static key(site, callId, text) {
    return [site, callId, text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()].join("|");
  }

  /**
   * Save confirmed items from one call. Returns the items that were newly saved.
   * A repeated save with the same call id and text is ignored, so a redial or a
   * retried turn never duplicates a handover item.
   */
  saveConfirmed({ site, callId, author, items, now = new Date() }) {
    const saved = [];
    for (const item of items) {
      const key = HandoverStore.key(site, callId, item.text);
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      const record = {
        id: "H" + String(this.items.length + 1).padStart(4, "0"),
        site,
        callId,
        author,
        kind: item.kind,
        text: item.text,
        status: "open",
        createdAt: now.toISOString(),
      };
      this.items.push(record);
      saved.push(record);
    }
    if (saved.length) this.persist();
    return saved;
  }

  openItems(site) {
    const rank = { urgent: 0, pending: 1, done: 2 };
    return this.items
      .filter((i) => i.site === site && i.status === "open" && i.kind !== "done")
      .sort((a, b) => rank[a.kind] - rank[b.kind] || a.createdAt.localeCompare(b.createdAt));
  }

  doneSince(site, sinceIso) {
    return this.items.filter((i) => i.site === site && i.kind === "done" && i.createdAt >= sinceIso);
  }

  markDone(site, id, now = new Date()) {
    const item = this.items.find((i) => i.site === site && i.id.toLowerCase() === String(id).toLowerCase());
    if (!item) return { ok: false, reason: "No open item has that number." };
    if (item.status === "done") return { ok: true, item, already: true };
    item.status = "done";
    item.closedAt = now.toISOString();
    this.persist();
    return { ok: true, item, already: false };
  }

  all(site) {
    return this.items.filter((i) => !site || i.site === site);
  }
}
