// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sam Aaron
/**
 * The synthdefs scsynth holds, and the buffers that hold samples.
 *
 * scsynth sets them as guest counters in the engine's metrics (dsp/scsynth/scsynth_dsp.cpp, through clockwork's
 * DspHost::metric), and getMetrics() reports them under the names js/scsynth_profile.js declares: synthDefs,
 * buffers, bufferBytes. They are the engine's figures, so a page reads the same ones whether the page's client
 * loaded the synthdefs and samples or a host loaded them natively, as the plugin does.
 */
import { test, expect } from "./fixtures.mjs";

test("getMetrics() reports the synthdefs and the buffers scsynth holds", async ({ page, sonicConfig }) => {
  await page.goto("/test/harness.html");
  const r = await page.evaluate(async ({ config, url }) => {
    const sonic = new window.SuperSonic(config);
    await sonic.init();
    const held = () => { const m = sonic.getMetrics(); return { synthDefs: m.synthDefs, buffers: m.buffers, bufferBytes: m.bufferBytes }; };
    const until = async (want) => {
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline) {
        if (JSON.stringify(held()) === JSON.stringify(want)) return true;
        await new Promise((res) => setTimeout(res, 20));
      }
      return false;
    };
    const atBoot = held();
    await sonic.loadSynthDef(new Uint8Array(await (await fetch(url)).arrayBuffer()));
    sonic.send("/b_alloc", 7, 1000, 2);
    const loaded = await until({ synthDefs: 1, buffers: 1, bufferBytes: 1000 * 2 * 4 });
    const afterLoad = held();
    sonic.send("/b_free", 7);
    const freed = await until({ synthDefs: 1, buffers: 0, bufferBytes: 0 });
    const afterFree = held();
    await sonic.destroy();
    return { atBoot, loaded, afterLoad, freed, afterFree };
  }, { config: sonicConfig, url: "/test/synthdefs/versions/test_simple_v2.scsyndef" });
  expect(r.atBoot).toEqual({ synthDefs: 0, buffers: 0, bufferBytes: 0 });
  expect(r.loaded, `after loading: ${JSON.stringify(r.afterLoad)}`).toBe(true);
  expect(r.freed, `after freeing the buffer: ${JSON.stringify(r.afterFree)}`).toBe(true);
});
