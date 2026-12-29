const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const parts = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "parts.json"), "utf8"));
const geometryBase64 = fs.readFileSync(path.join(__dirname, "..", "geometry.b64.txt"), "utf8").trim();
const viewIds = ["all", "cut", "water", "fins", "stack", "chips"];

test("inline application script parses", () => {
  const inlineScripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1])
    .filter(source => source.trim());
  assert.ok(inlineScripts.length >= 1);
  for (const source of inlineScripts) {
    assert.doesNotThrow(() => new Function(source));
  }
});

test("all view presets have buttons and teaching notes", () => {
  for (const id of viewIds) {
    assert.match(html, new RegExp(`data-view="${id}"`));
    assert.match(html, new RegExp(`${id}:\\{label:`));
  }
});

test("share, reset, and image-export controls are present", () => {
  for (const id of ["reset-view", "save-view", "copy-view", "view-note"]) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /searchParams\.set\("view",v\)/);
  assert.match(html, /setView\(params\.get\("view"\)\);\s*restoreSettings\(params\)/);
});

test("part visibility controls and live status are present", () => {
  for (const id of ["parts-show-all", "parts-hide-all", "part-status"]) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /function updatePartStatus\(\)/);
  assert.match(html, /show\(GROUPS\.map\(g=>g\.id\)\)/);
  assert.match(html, /show\(\[\]\)/);
});

test("page contains no AI co-author attribution", () => {
  assert.doesNotMatch(html, /Claude|Anthropic|Co-Authored-By/i);
});

test("HTML IDs are unique", () => {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
  assert.ok(ids.length > 0);
  assert.equal(new Set(ids).size, ids.length);
});

test("required local assets are referenced and present", () => {
  for (const file of ["favicon.svg", "parts.json", "geometry.b64.txt"]) {
    assert.match(html, new RegExp(file.replace(".", "\\.")));
    assert.ok(fs.statSync(path.join(__dirname, "..", file)).size > 0);
  }
});

test("part ranges and names are internally consistent", () => {
  assert.ok(Number.isInteger(parts.nverts) && parts.nverts > 0);
  assert.ok(Number.isInteger(parts.nidx) && parts.nidx > 0);
  assert.ok(Array.isArray(parts.parts) && parts.parts.length > 0);

  const names = new Set();
  for (const part of parts.parts) {
    assert.equal(typeof part.name, "string");
    assert.ok(!names.has(part.name), `duplicate part name: ${part.name}`);
    names.add(part.name);
    assert.ok(part.vstart >= 0 && part.vcount > 0 && part.vstart + part.vcount <= parts.nverts);
    assert.ok(part.istart >= 0 && part.icount > 0 && part.istart + part.icount <= parts.nidx);
    assert.equal(part.bbox.length, 6);
    assert.ok(part.bbox.every(Number.isFinite));
  }
});

test("geometry payload size matches its metadata", () => {
  const decoded = Buffer.from(geometryBase64, "base64");
  const expectedBytes = (parts.nverts * 3 + parts.nidx) * Float32Array.BYTES_PER_ELEMENT;
  assert.equal(decoded.byteLength, expectedBytes);
});

test("each mesh has finite coordinates and valid local triangle indices", () => {
  const data = Buffer.from(geometryBase64, "base64");
  const indexOffset = parts.nverts * 12;
  for (const part of parts.parts) {
    assert.equal(part.icount % 3, 0, `${part.name}: incomplete triangle`);
    for (let i = part.vstart * 3; i < (part.vstart + part.vcount) * 3; i++) {
      if (!Number.isFinite(data.readFloatLE(i * 4))) {
        assert.fail(`${part.name}: non-finite coordinate at component ${i}`);
      }
    }
    for (let i = part.istart; i < part.istart + part.icount; i++) {
      const vertex = data.readUInt32LE(indexOffset + i * 4);
      if (vertex >= part.vcount) {
        assert.fail(`${part.name}: index ${i} references vertex ${vertex} outside the mesh`);
      }
    }
  }
});

test("reduced motion pauses flow and allows explicit playback", () => {
  const setup = html.match(/function setPlaying\(active\)[\s\S]*?\n  \}\);/)[0];
  for (const matches of [true, false]) {
    const pb = { addEventListener(type, fn) { this[type] = fn; } };
    const motion = { matches, addEventListener: pb.addEventListener };
    const playing = new Function("pb", "motion",
      "let playing=false, tween=1; " + setup + " return () => playing;")(pb, motion);
    assert.equal(playing(), !matches);
    assert.equal(pb.textContent, matches ? "Play" : "Pause");
    motion.matches = true;
    motion.change();
    assert.equal(playing(), false);
    pb.click();
    assert.equal(playing(), true);
    assert.equal(pb.textContent, "Pause");
    pb.click();
    assert.equal(playing(), false);
  }
  assert.match(html, /if\(playing\) clock\+=dt/);
});

test("geometry loader reports missing assets and rejects partial downloads", async () => {
  const source = html.match(/async function fetchAsset[\s\S]*?(?=const GEO =)/)[0];
  const load = new Function("fetch", source + " return loadGeometry();");
  const meta = { nverts: 3, nidx: 3 };
  const mock = (missing, size = 48) => path => ({
    ok: path !== missing, status: path === missing ? 404 : 200,
    json: () => meta, text: () => Buffer.alloc(size).toString("base64")
  });
  for (const path of ["parts.json", "geometry.b64.txt"]) {
    await assert.rejects(load(mock(path)), { message: path + " returned HTTP 404" });
  }
  await assert.rejects(load(mock(null, 44)), /size does not match/);
  const [metadata, buffer] = await load(mock(null));
  assert.equal(metadata, meta);
  assert.equal(buffer.byteLength, 48);
});

test("shared links accept only defined presets", () => {
  const source = html.slice(html.indexOf("function validView"), html.indexOf("function setView("));
  const validate = new Function("VIEW_INFO", source + " return validView;")(
    Object.fromEntries(viewIds.map(id => [id, {}]))
  );
  for (const id of viewIds) assert.equal(validate(id), id);
  for (const id of [null, "", "unknown", "constructor", "__proto__", "toString"]) {
    assert.equal(validate(id), "all");
  }
});

test("switching views discards late clipboard feedback and preserves teaching notes", async () => {
  const source = html.slice(html.indexOf("let copyRequest="), html.indexOf('document.addEventListener("keydown"'));
  const message = { textContent: "" };
  const button = { addEventListener(type, handler) { this[type] = handler; } };
  const document = { getElementById: id => ({ "copy-status": message, "copy-view": button })[id] };
  let finish;
  const clipboard = { writeText: () => new Promise(resolve => { finish = resolve; }) };
  const clear = new Function("document", "navigator", "window", "location", "VIEW_INFO", "currentView",
    "const copyUrl=()=>location.href;" + source + " return clearCopyStatus;")(document, { clipboard }, { isSecureContext: true },
    { href: "https://example.org/?view=fins" }, { fins: { label: "Fins" } }, "fins");
  assert.match(html, /function setView\(v\)\{\s*v=validView\(v\);\s*clearCopyStatus\(\)/);
  const pending = button.click();
  clear();
  finish();
  await pending;
  assert.equal(message.textContent, "");
  const next = button.click();
  finish();
  await next;
  assert.equal(message.textContent, "Link copied for Fins.");
  clear();
  assert.equal(message.textContent, "");
});

test("tour camera reaches the same intermediate position and endpoint across frame rates", () => {
  const source = html.match(/function advanceCamera\(dt\)\{[\s\S]*?\n  \}/)[0];
  for (const fps of [24, 60, 120]) {
    const vector = () => ({ lerpVectors(a, b, t) { this.value = a + (b-a)*t; } });
    const position = vector(), target = vector();
    const advance = new Function("cam", "controls", "camStart", "camGoal",
      "let tween=0;" + source + " return advanceCamera;")(
      { position }, { target }, { p: 2, t: 8 }, { p: 10, t: 0 });
    for (let frame=0; frame<fps/3; frame++) advance(1/fps);
    assert.ok(Math.abs(position.value - 8.272) < 1e-9);
    for (let frame=0; frame<fps; frame++) advance(1/fps);
    assert.equal(position.value, 10);
    assert.equal(target.value, 0);
  }
});

test("paused water renders initially and refreshes highlights only on step changes", () => {
  const source = html.match(/let renderedStep=-1;[\s\S]*?\n  \}/)[0];
  const attributes = { position: {}, color: {} };
  let calls = 0;
  const update = new Function("pg", "place", "drops",
    "let playing, step, clock=0, N=drops.length;" + source +
    " return (active, k) => { playing=active; step=k; updateParticles(); };")(
    { attributes }, () => calls++, [1, 2]);
  update(false, 0);
  assert.equal(calls, 2);
  attributes.position.needsUpdate = attributes.color.needsUpdate = false;
  for (let i=0; i<60; i++) update(false, 0);
  assert.equal(calls, 2);
  assert.equal(attributes.position.needsUpdate, false);
  assert.equal(attributes.color.needsUpdate, false);
  update(false, 4);
  assert.equal(attributes.color.needsUpdate, true);
  assert.equal(calls, 4);
  update(true, 4);
  update(true, 4);
  assert.equal(calls, 8);
});

test("shared settings round-trip and malformed values leave preset defaults intact", () => {
  const source = html.slice(html.indexOf("function sharedViewUrl"), html.indexOf("function copyUrl"));
  const state = {};
  const { sharedViewUrl, restoreSettings } = new Function("state", `
    const GROUPS=[{id:"water"},{id:"gpu"}];
    const cutIn={min:-45,max:45}, exIn={min:0,max:12};
    let explode;
    function show(ids){ state.ids=ids; }
    function setCut(mode,pos){ state.cut=[mode,pos]; }
    function applyExplode(){ state.spacing=explode; }
    ${source}
    return {sharedViewUrl,restoreSettings};
  `)(state);
  const original = "https://example.org/?view=fins#assembly";
  restoreSettings(new URL(original).searchParams);
  restoreSettings(new URLSearchParams("parts=unknown&cut=x&offset=99&spacing=-1"));
  assert.deepEqual(state, {});
  const url = new URL(sharedViewUrl(original, ["water","gpu"], "x", -4.25, 3.2));
  assert.equal(url.searchParams.get("view"), "fins");
  assert.equal(url.hash, "#assembly");
  restoreSettings(url.searchParams);
  assert.deepEqual(state, { ids:["water","gpu"], cut:["x",-4.25], spacing:3.2 });
  restoreSettings(new URL(sharedViewUrl(original, [], "off", 0, 0)).searchParams);
  assert.deepEqual(state, { ids:[], cut:["off",0], spacing:0 });
});
