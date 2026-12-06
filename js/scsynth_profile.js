// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2025-2026 Sam Aaron
/*
 * scsynth_profile.js — scsynth's vocabulary, for SuperSonic's client.
 *
 * Clockwork carries no DSP and no definition format, so it cannot know that
 * a definition is called a synthdef, that it arrives on /d_recv, or that its
 * name is a length-prefixed string eleven bytes in. Those are scsynth's, and
 * this is where SuperSonic says so: its client reads the verbs to keep the
 * definitions it puts back after a reload, and hands clockwork the metrics
 * below as `guestMetrics` / `guestMetricsPanels`.
 */

import { extractSynthDefName } from "./lib/synthdef_parser.js";

/*
 * Name extraction is `synthdef_parser.js`, not a reimplementation here.
 *
 * This file carried its own thirteen-line SCgf reader until 2026-08-31. It
 * looked right and got v3 wrong, and it also could not take a path or URL —
 * so every synthdef_versions case asking for a name got `undefined` back.
 * The real parser was already sitting in js/lib, brought across with the rest
 * of the product code and never wired up.
 */
export const scsynthProfile = Object.freeze({
  defineVerb: "/d_recv",
  nameOf: extractSynthDefName,
  forgetVerb: "/d_free",
  forgetAllVerb: "/d_freeAll",

  /*
   * What scsynth exposes that clockwork cannot name.
   *
   * Its sample buffer pool: how much is in it, how much is left, how often it
   * has had to grow. These sat at fixed offsets in clockwork's own metrics
   * files until 2026-08-31, which meant a guest with different numbers — and
   * clockwork-vm's are entirely different — could not report them at all.
   *
   * `slot` is an index into the reserved guest range, not an absolute offset.
   */
  metrics: {
    bufferPoolUsedBytes:      { slot: 0, type: "u32", unit: "bytes",
                                description: "sample buffer pool bytes in use" },
    bufferPoolAvailableBytes: { slot: 1, type: "u32", unit: "bytes",
                                description: "sample buffer pool bytes free" },
    bufferPoolAllocations:    { slot: 2, type: "u32",
                                description: "buffers currently allocated" },
    bufferPoolTotalCapacity:  { slot: 3, type: "u32", unit: "bytes",
                                description: "committed capacity across all pool segments" },
    bufferPoolMaxCapacity:    { slot: 4, type: "u32", unit: "bytes",
                                description: "hard ceiling the pool may grow to" },
    bufferPoolGrowthCount:    { slot: 5, type: "u32",
                                description: "times the pool has grown" },
    bufferPoolPoolCount:      { slot: 6, type: "u32",
                                description: "pool segments; 1 means it has never grown" },
    loadedSynthDefs:          { slot: 7, type: "u32",
                                description: "definitions this client holds, and will replay after a reload" },
    // The synthdefs and buffers scsynth holds. scsynth sets these three in the engine's metrics itself
    // (dsp/scsynth/scsynth_dsp.cpp, through clockwork's DspHost::metric), so they read the same on every target,
    // whether this client loaded the synthdefs and samples or a host loaded them natively.
    synthDefs:                { slot: 8, type: "u32",
                                description: "synthdefs scsynth holds" },
    buffers:                  { slot: 9, type: "u32",
                                description: "buffers that hold samples" },
    bufferBytes:              { slot: 10, type: "u32", unit: "bytes",
                                description: "the bytes of the samples those buffers hold" },
  },

  /*
   * Where those numbers appear in the metrics UI.
   *
   * clockwork's static layout carried this panel until 2026-08-31, which
   * meant a shared layout naming one guest's counters — and a guest with no
   * sample pool got four rows that could only ever read zero. A panel is a
   * claim about what a guest HAS, so it travels with the declaration.
   */
  metricsPanels: [
    {
      title: "Buffers & SynthDefs",
      // Counts scsynth keeps, so the panel reads the same in a browser, the desktop app and a plugin. The sample
      // pool's figures are the web client's alone and stay in getMetrics().
      rows: [
        { label: "synthdefs", cells: [{ key: "synthDefs" }] },
        { label: "buffers",   cells: [{ key: "buffers" }] },
        { label: "buf used",  cells: [{ key: "bufferBytes", format: "bytes" }] },
      ],
    },
  ],
});
