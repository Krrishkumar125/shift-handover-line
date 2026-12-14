import assert from "node:assert/strict";
import test from "node:test";
import { HandoverStore } from "../src/store.mjs";
import { CallSession, classifyItem, splitItems } from "../src/dialog.mjs";

function call(store, callId) {
  return new CallSession({ callId, store });
}

function leaveHandover(s) {
  s.handle("This is Asha from North Depot");
  s.handle("I want to leave a handover");
  s.handle("Pump two was fixed. The spare valve is still pending.");
  s.handle("Urgent: gas smell near bay four. Finished.");
  return s.handle("yes");
}

test("items are classified by words", () => {
  assert.equal(classifyItem("urgent leak in bay 2"), "urgent");
  assert.equal(classifyItem("pump two was fixed"), "done");
  assert.equal(classifyItem("pump two is not fixed"), "pending");
  assert.equal(splitItems("a was done. b pending; c urgent").length, 3);
});

test("a handover is saved only after the caller confirms", () => {
  const store = new HandoverStore();
  const s = call(store, "CA1");
  s.handle("This is Asha from North Depot");
  s.handle("leave a handover");
  s.handle("The spare valve is still pending. Finished.");
  assert.equal(s.stage, "confirm");
  assert.equal(store.all("north depot").length, 0);
  const r = s.handle("yes");
  assert.equal(store.all("north depot").length, 1);
  assert.match(r.text, /Saved 1 item/);
});

test("saying no discards the draft and saves nothing", () => {
  const store = new HandoverStore();
  const s = call(store, "CA2");
  s.handle("Ravi, south depot");
  s.handle("leave a handover");
  s.handle("Filter change pending. Finished.");
  const r = s.handle("no");
  assert.equal(store.items.length, 0);
  assert.equal(s.stage, "capture");
  assert.match(r.text, /not saved/);
});

test("a dropped call before confirmation saves nothing, and the redial saves once", () => {
  const store = new HandoverStore();
  const first = call(store, "CA3");
  first.handle("Asha from North Depot");
  first.handle("leave a handover");
  first.handle("Urgent: gas smell near bay four. Finished.");
  assert.equal(first.stage, "confirm");
  assert.deepEqual(first.hangup(), { discarded: 1 });
  assert.equal(store.items.length, 0);

  const redial = call(store, "CA3");
  const r = leaveHandover(redial);
  assert.equal(store.all("north depot").length, 3);
  assert.equal(r.saved.length, 3);
});

test("confirming the same call twice does not duplicate items", () => {
  const store = new HandoverStore();
  const s = call(store, "CA4");
  leaveHandover(s);
  s.stage = "confirm";
  s.draft = [{ text: "Pump two was fixed", kind: "done" }, { text: "Urgent: gas smell near bay four", kind: "urgent" }];
  const again = s.handle("yes");
  assert.equal(store.all("north depot").length, 3);
  assert.match(again.text, /already saved/);
});

test("the next shift hears open items with urgent first, and done work is not listed as open", () => {
  const store = new HandoverStore();
  leaveHandover(call(store, "CA5"));
  const next = call(store, "CA6");
  next.handle("Imran from North Depot");
  const brief = next.handle("what is open?");
  assert.match(brief.text, /2 open items/);
  assert.ok(brief.text.indexOf("urgent") < brief.text.indexOf("pending"));
  assert.ok(!brief.text.includes("Pump two was fixed"));
});

test("an item can be marked done by its number, and twice is harmless", () => {
  const store = new HandoverStore();
  leaveHandover(call(store, "CA7"));
  const open = store.openItems("north depot");
  const urgent = open[0];
  const s = call(store, "CA8");
  s.handle("North Depot");
  s.handle("mark an item done");
  const r = s.handle("number " + urgent.id.slice(1));
  assert.match(r.text, /Marked/);
  assert.equal(store.openItems("north depot").length, open.length - 1);
  assert.equal(store.markDone("north depot", urgent.id).already, true);
});

test("sites are kept apart", () => {
  const store = new HandoverStore();
  leaveHandover(call(store, "CA9"));
  const other = call(store, "CA10");
  other.handle("South Depot");
  assert.match(other.handle("hear what is open").text, /nothing open/);
});

test("an interruption keeps the draft and the stage", () => {
  const store = new HandoverStore();
  const s = call(store, "CA11");
  s.handle("North Depot");
  s.handle("leave a handover");
  s.handle("Valve pending");
  assert.deepEqual(s.interrupt(), { stage: "capture", draftCount: 1 });
  assert.equal(store.items.length, 0);
});

test("an unknown site is asked again", () => {
  const store = new HandoverStore();
  const s = call(store, "CA12");
  assert.match(s.handle("hello there").text, /Which site/);
  assert.equal(s.stage, "identify");
});

test("goodbye ends the call from the menu", () => {
  const store = new HandoverStore();
  const s = call(store, "CA13");
  s.handle("North Depot");
  const r = s.handle("goodbye");
  assert.equal(r.end, true);
});
