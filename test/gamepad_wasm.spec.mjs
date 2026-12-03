/**
 * WASM gamepad: the shared Rust core (state diffing/schema) and the JS
 * GamepadManager running in a real browser. The Gamepad API is mocked so the
 * round-trip is deterministic in headless Chromium (a real pad needs hardware
 * + a user gesture).
 */
import { test, expect } from "@playwright/test";

test.describe("WASM gamepad", () => {
  test("the Rust core runs in the browser: pads, their events, and what each verb comes to", async ({ page }) => {
    await page.goto("/test/gamepad_wasm.html");
    await page.waitForFunction(() => window.gamepadWasmReady === true);

    const r = await page.evaluate(async () => {
      const w = window.wasmGamepad;
      await w.initWasm();

      // What the core hands back, one packet after another: a byte for its
      // kind (0 an event, 1 the devices, 2 an answer, 3 a verb for the pad,
      // 4 a refusal as text), its length, its bytes. Each as [kind, …message],
      // without an event's trailing timetag.
      const unframe = (framed) => {
        const out = [];
        if (!framed) return out;
        const view = new DataView(framed.buffer, framed.byteOffset, framed.byteLength);
        for (let at = 0; at < framed.length;) {
          const kind = framed[at], length = view.getUint32(at + 1, true);
          const body = framed.slice(at + 5, at + 5 + length);
          at += 5 + length;
          if (kind === 4) out.push([kind, new TextDecoder().decode(body)]);
          else {
            const message = w.decodeMessage(body);
            out.push([kind, ...(kind === 0 ? message.slice(0, message[0].endsWith("button") ? 6 : 4) : message)]);
          }
        }
        return out;
      };

      // A pad in the standard mapping arrives: its handle is its name made
      // safe for an address, the rule a native host names it by.
      const pads = new w.WebPads();
      const id = "Pro Controller: USB";
      const pressed = new Uint8Array(17);
      const values = new Float64Array(17);
      const look = (axes, when) => { pads.pad(0, id, true, pressed, values, new Float64Array(axes), when); return unframe(pads.end(when)); };
      const arrived = look([0, 0, 0, 0], 1n);

      // A south press is one event that says it is a press; the same reading
      // again is nothing (no array is made); the browser's down-positive Y is
      // up-positive here; a stick at rest inside the dead zone is silent.
      pressed[0] = 1;
      values[0] = 1;
      const first = look([0, -1, 0, 0], 2n);
      const repeat = look([0, -1, 0, 0], 3n);
      const drift = look([0.03, -1, 0, 0], 4n);

      // An axis beyond the standard four is a vendor's own: numbered, never
      // dpad_x / dpad_y.
      const wider = new w.WebPads();
      wider.pad(0, id, true, pressed, values, new Float64Array([0, 0, 0, 0, 0, 0]), 1n);
      wider.end(1n);
      wider.pad(0, id, true, pressed, values, new Float64Array([0, 0, 0, 0, 1, 0]), 2n);
      const extra = unframe(wider.end(2n));

      // A verb comes to what it does natively: asked what there is, an answer;
      // a mute that names no pad, refused in the words every host uses.
      const listed = unframe(pads.verb(w.encodeOsc("/clockwork/gamepad/devices/list", [])));
      const refused = unframe(pads.verb(w.encodeOsc("/clockwork/gamepad/enable", [])));
      const unknown = unframe(pads.verb(w.encodeOsc("/clockwork/gamepad/bogus", [])));

      // outbound: /gamepad/out/rumble decodes to a flat command
      const rumbleOsc = w.encodeOsc("/clockwork/gamepad/out/rumble", [
        { t: "s", v: "*" }, { t: "f", v: 1.0 }, { t: "f", v: 0.5 }, { t: "i", v: 200 },
      ]);
      const rumble = w.gamepad_out_decode(rumbleOsc);
      const forPads = unframe(pads.verb(rumbleOsc)).map((p) => p.slice(0, 2));

      // foreign addresses are ignored (wasm None → undefined; normalise for
      // the evaluate() serialisation boundary)
      const foreign =
        w.gamepad_out_decode(w.encodeOsc("/midi/out/clock", [{ t: "s", v: "x" }])) ?? null;

      return { arrived, first, repeat, drift, extra, listed, refused, unknown, rumble, forPads, foreign };
    });

    const handle = "pro_controller_usb";   // tidy: one underscore between words, none at an end
    expect(r.arrived).toEqual([[1, "/clockwork/gamepad/devices", 1, handle, 1]]);
    // pad, button, pressed, value, edge: the press says it is a press
    expect(r.first).toContainEqual([0, "/clockwork/gamepad/in/button", handle, "south", 1, 1, 1]);
    expect(r.first).toContainEqual([0, "/clockwork/gamepad/in/axis", handle, "left_y", 1]);
    expect(r.first.length).toBe(2);
    expect(r.repeat).toEqual([]);
    expect(r.drift).toEqual([]);
    expect(r.extra).toEqual([[0, "/clockwork/gamepad/in/axis", handle, "axis_4", 1]]);
    expect(r.listed).toEqual([[2, "/clockwork/gamepad/devices.reply", 1, handle, 1]]);
    expect(r.refused).toEqual([[4, "malformed"]]);
    expect(r.unknown).toEqual([[4, "unknown clockwork verb"]]);
    expect(r.rumble).toEqual(["rumble", "*", 1, 0.5, 200]);
    expect(r.forPads).toEqual([[3, "/clockwork/gamepad/out/rumble"]]);
    expect(r.foreign).toBeNull();
  });

  test("GamepadManager round-trips through a (mocked) Gamepad API", async ({ page }) => {
    await page.goto("/test/gamepad_wasm.html");
    await page.waitForFunction(() => window.gamepadWasmReady === true);

    const r = await page.evaluate(async () => {
      const effects = [];
      const pad = {
        id: "Test Pad",
        index: 0,
        connected: true,
        mapping: "standard",
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
        axes: [0, 0, 0, 0],
        vibrationActuator: {
          playEffect: (type, params) => { effects.push({ type, ...params }); return Promise.resolve("complete"); },
          reset: () => { effects.push({ type: "reset" }); return Promise.resolve("complete"); },
        },
      };
      Object.defineProperty(navigator, "getGamepads", {
        value: () => [pad, null, null, null],
        configurable: true,
      });

      const tick = (ms) => new Promise((res) => setTimeout(res, ms));
      const m = new window.GamepadManager({ pollIntervalMs: 2 });
      const events = [];
      const devices = [];
      m.onEvent((osc) => events.push(window.wasmGamepad.decodeMessage(osc)));
      // The devices push is an OSC packet (/clockwork-sys/gamepad/devices); keep
      // its text, which carries the address and every pad name.
      m.onDevices((osc) => devices.push(new TextDecoder().decode(osc)));
      await m.init();
      await tick(30);

      // device → engine (OSC path): a south press becomes /gamepad/in/button
      pad.buttons[0] = { pressed: true, value: 1 };
      await tick(30);

      pad.axes[1] = -1; // full up
      await tick(30);

      // engine → device: /gamepad/out/rumble reaches the actuator
      m.verb(window.wasmGamepad.encodeOsc("/clockwork/gamepad/out/rumble", [
        { t: "s", v: "test_pad" }, { t: "f", v: 1.0 }, { t: "f", v: 0.25 }, { t: "i", v: 150 },
      ]));
      m.verb(window.wasmGamepad.encodeOsc("/clockwork/gamepad/out/rumble_stop", [{ t: "s", v: "*" }]));

      m.dispose();
      // the address and the fields, without the trailing timetag
      return { events: events.map((e) => e.slice(0, 4)), devices, effects };
    });

    expect(r.devices[0]).toContain("gamepad/devices");
    expect(r.devices[0]).toContain("test_pad");
    expect(r.events.map((e) => e[0])).toContain("/clockwork/gamepad/in/button");
    expect(r.events).toContainEqual(["/clockwork/gamepad/in/axis", "test_pad", "left_y", 1]);
    expect(r.effects[0].type).toBe("dual-rumble");
    expect(r.effects[0].strongMagnitude).toBe(1);
    expect(r.effects[0].weakMagnitude).toBe(0.25);
    expect(r.effects[0].duration).toBe(150);
    expect(r.effects[1].type).toBe("reset");
  });

  test("rumble is not delivered to a different pad that reused the slot", async ({ page }) => {
    await page.goto("/test/gamepad_wasm.html");
    await page.waitForFunction(() => window.gamepadWasmReady === true);

    const r = await page.evaluate(async () => {
      const effects = [];
      const makePad = (id) => ({
        id,
        index: 0,
        connected: true,
        mapping: "standard",
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
        axes: [0, 0, 0, 0],
        vibrationActuator: {
          playEffect: (type, params) => { effects.push({ id, type, ...params }); return Promise.resolve("complete"); },
          reset: () => { effects.push({ id, type: "reset" }); return Promise.resolve("complete"); },
        },
      });
      let current = makePad("Pad A");
      Object.defineProperty(navigator, "getGamepads", {
        value: () => [current, null, null, null],
        configurable: true,
      });

      // Huge poll interval: nothing refreshes the registry between the swap
      // and the send, exposing the stale-slot window.
      const m = new window.GamepadManager({ pollIntervalMs: 60000 });
      await m.init(); // registers Pad A as "pad_a"

      current = makePad("Pad B"); // slot 0 reused by different hardware
      m.verb(window.wasmGamepad.encodeOsc("/clockwork/gamepad/out/rumble", [
        { t: "s", v: "pad_a" }, { t: "f", v: 1.0 }, { t: "f", v: 1.0 }, { t: "i", v: 100 },
      ]));

      m.dispose();
      return { effects };
    });

    // The rumble was addressed to Pad A; Pad B must not vibrate.
    expect(r.effects).toEqual([]);
  });

  test("a same-id pad growing its element count is re-registered, not truncated", async ({ page }) => {
    await page.goto("/test/gamepad_wasm.html");
    await page.waitForFunction(() => window.gamepadWasmReady === true);

    const r = await page.evaluate(async () => {
      const tick = (ms) => new Promise((res) => setTimeout(res, ms));
      const pad = {
        id: "Test Pad",
        index: 0,
        connected: true,
        mapping: "standard",
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
        axes: [0, 0, 0, 0],
      };
      Object.defineProperty(navigator, "getGamepads", {
        value: () => [pad, null, null, null],
        configurable: true,
      });

      const m = new window.GamepadManager({ pollIntervalMs: 2 });
      const messages = [];
      m.onEvent((osc) => messages.push(window.wasmGamepad.decodeMessage(osc).slice(0, 5)));
      await m.init();
      await tick(30);

      // The pad sprouts an 18th button (out-of-spec, but must not become a
      // permanently dead input) and presses it.
      pad.buttons = Array.from({ length: 18 }, () => ({ pressed: false, value: 0 }));
      pad.buttons[17] = { pressed: true, value: 1 };
      await tick(50);

      m.dispose();
      return { messages };
    });

    expect(r.messages).toContainEqual(["/clockwork/gamepad/in/button", "test_pad", "button_17", 1, 1]);
  });

  test("until-stop rumble is retriggered past the 5s effect cap until stopped", async ({ page }) => {
    await page.goto("/test/gamepad_wasm.html");
    await page.waitForFunction(() => window.gamepadWasmReady === true);

    const r = await page.evaluate(async () => {
      const tick = (ms) => new Promise((res) => setTimeout(res, ms));
      const effects = [];
      const pad = {
        id: "Test Pad",
        index: 0,
        connected: true,
        mapping: "standard",
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
        axes: [0, 0, 0, 0],
        vibrationActuator: {
          playEffect: (type, params) => { effects.push({ type, ...params }); return Promise.resolve("complete"); },
          reset: () => { effects.push({ type: "reset" }); return Promise.resolve("complete"); },
        },
      };
      Object.defineProperty(navigator, "getGamepads", {
        value: () => [pad, null, null, null],
        configurable: true,
      });

      // Short refresh period so the test sees several renewals quickly; in
      // production this is ~4.5s against the API's 5s effect ceiling.
      const m = new window.GamepadManager({ pollIntervalMs: 2, rumbleRefreshMs: 20 });
      await m.init();

      m.verb(window.wasmGamepad.encodeOsc("/clockwork/gamepad/out/rumble", [
        { t: "s", v: "test_pad" }, { t: "f", v: 0.8 }, { t: "f", v: 0.2 }, { t: "i", v: 0 },
      ]));
      await tick(100); // several refresh periods

      const playsBeforeStop = effects.filter((e) => e.type === "dual-rumble").length;
      m.verb(window.wasmGamepad.encodeOsc("/clockwork/gamepad/out/rumble_stop", [{ t: "s", v: "*" }]));
      await tick(60);
      const playsAfterStop = effects.filter((e) => e.type === "dual-rumble").length;

      m.dispose();
      return { effects, playsBeforeStop, playsAfterStop };
    });

    // "Until stopped" must keep renewing the capped effect…
    expect(r.playsBeforeStop).toBeGreaterThanOrEqual(3);
    for (const e of r.effects.filter((e) => e.type === "dual-rumble")) {
      expect(e.strongMagnitude).toBeCloseTo(0.8, 5); // f32 on the OSC wire
      expect(e.duration).toBeLessThanOrEqual(5000);
    }
    // …and stop renewing once stopped.
    expect(r.effects.some((e) => e.type === "reset")).toBe(true);
    expect(r.playsAfterStop).toBe(r.playsBeforeStop);
  });
});
