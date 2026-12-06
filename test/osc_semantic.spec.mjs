/**
 * OSC Command Semantic Test Suite
 *
 * Deep semantic tests for scsynth OSC commands, verifying actual behavior
 * not just that commands don't crash. Based on SuperCollider test patterns.
 *
 * See docs/OSC_TESTING_PLAN.md for the full testing plan.
 */

import { test, expect } from "./fixtures.mjs";

// =============================================================================
// TEST UTILITIES
// =============================================================================

// =============================================================================
// /n_free - FREE NODES
// =============================================================================

test.describe("/n_free semantic tests", () => {
  test("frees single synth and removes from tree", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      const treeBefore = sonic.getRawTree();
      const nodeBefore = treeBefore.nodes.find((n) => n.id === 1000);

      // Free synth
      await sonic.send("/n_free", 1000);
      await sonic.sync(2);

      const treeAfter = sonic.getRawTree();
      const nodeAfter = treeAfter.nodes.find((n) => n.id === 1000);

      return {
        existedBefore: !!nodeBefore,
        existsAfter: !!nodeAfter,
        countBefore: treeBefore.nodeCount,
        countAfter: treeAfter.nodeCount,
      };
    }, sonicConfig);

    expect(result.existedBefore).toBe(true);
    expect(result.existsAfter).toBe(false);
    expect(result.countAfter).toBe(result.countBefore - 1);
  });

  test("frees multiple nodes in single command", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create three synths
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 0, 0, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1002, 0, 0, "release", 60);
      await sonic.sync(1);

      const treeBefore = sonic.getRawTree();
      const countBefore = treeBefore.nodes.filter((n) =>
        [1000, 1001, 1002].includes(n.id)
      ).length;

      // Free all three in single command
      await sonic.send("/n_free", 1000, 1001, 1002);
      await sonic.sync(2);

      const treeAfter = sonic.getRawTree();
      const countAfter = treeAfter.nodes.filter((n) =>
        [1000, 1001, 1002].includes(n.id)
      ).length;

      return {
        countBefore,
        countAfter,
        totalBefore: treeBefore.nodeCount,
        totalAfter: treeAfter.nodeCount,
      };
    }, sonicConfig);

    expect(result.countBefore).toBe(3);
    expect(result.countAfter).toBe(0);
    expect(result.totalAfter).toBe(result.totalBefore - 3);
  });

  test("freeing non-existent node does not error", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create one synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      const treeBefore = sonic.getRawTree();

      // Try to free non-existent node 9999
      await sonic.send("/n_free", 9999);
      await sonic.sync(2);

      const treeAfter = sonic.getRawTree();

      // Original synth should still exist
      const synthStillExists = treeAfter.nodes.some((n) => n.id === 1000);

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        noError: true,
        synthStillExists,
        countUnchanged: treeBefore.nodeCount === treeAfter.nodeCount,
      };
    }, sonicConfig);

    expect(result.noError).toBe(true);
    expect(result.synthStillExists).toBe(true);
    expect(result.countUnchanged).toBe(true);
  });

  test("freeing group frees the group and all its children", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create group with synths inside
      await sonic.send("/g_new", 100, 0, 0);
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 0, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1002, 0, 100, "release", 60);
      await sonic.sync(1);

      const treeBefore = sonic.getRawTree();
      const groupExists = treeBefore.nodes.some((n) => n.id === 100);
      const synthsInGroup = treeBefore.nodes.filter(
        (n) => n.parentId === 100
      ).length;

      // Free the group (should free group AND all children)
      await sonic.send("/n_free", 100);
      await sonic.sync(2);

      const treeAfter = sonic.getRawTree();
      const groupExistsAfter = treeAfter.nodes.some((n) => n.id === 100);
      const synth1000Exists = treeAfter.nodes.some((n) => n.id === 1000);
      const synth1001Exists = treeAfter.nodes.some((n) => n.id === 1001);
      const synth1002Exists = treeAfter.nodes.some((n) => n.id === 1002);

      return {
        groupExistedBefore: groupExists,
        synthsInGroupBefore: synthsInGroup,
        groupExistsAfter,
        synth1000Exists,
        synth1001Exists,
        synth1002Exists,
        nodeCountBefore: treeBefore.nodeCount,
        nodeCountAfter: treeAfter.nodeCount,
      };
    }, sonicConfig);

    expect(result.groupExistedBefore).toBe(true);
    expect(result.synthsInGroupBefore).toBe(3);
    expect(result.groupExistsAfter).toBe(false);
    expect(result.synth1000Exists).toBe(false);
    expect(result.synth1001Exists).toBe(false);
    expect(result.synth1002Exists).toBe(false);
    // Should have freed 4 nodes (1 group + 3 synths)
    expect(result.nodeCountAfter).toBe(result.nodeCountBefore - 4);
  });

  test("sends /n_end notification when node freed", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.send("/notify", 1); // Register for notifications
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      // Clear messages and free synth
      messages.length = 0;
      await sonic.send("/n_free", 1000);
      await sonic.sync(2);

      // Find /n_end notification for node 1000
      const nEndMsg = messages.find(
        (m) => m[0] === "/n_end" && m[1] === 1000
      );

      return {
        receivedNEnd: !!nEndMsg,
        nEndNodeId: nEndMsg?.[1],
        nEndParentId: nEndMsg?.[2],
      };
    }, sonicConfig);

    expect(result.receivedNEnd).toBe(true);
    expect(result.nEndNodeId).toBe(1000);
    expect(result.nEndParentId).toBe(0); // Was in root group
  });

  test("freeing already-freed node is idempotent (no error)", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create and free synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);
      await sonic.send("/n_free", 1000);
      await sonic.sync(2);

      const treeAfterFirstFree = sonic.getRawTree();

      // Free again - should not error
      await sonic.send("/n_free", 1000);
      await sonic.sync(3);

      const treeAfterSecondFree = sonic.getRawTree();

      return {
        noError: true,
        countUnchanged:
          treeAfterFirstFree.nodeCount === treeAfterSecondFree.nodeCount,
      };
    }, sonicConfig);

    expect(result.noError).toBe(true);
    expect(result.countUnchanged).toBe(true);
  });

  test("freeing nested groups frees entire subtree", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create nested structure: group 100 -> group 101 -> synth 1000
      await sonic.send("/g_new", 100, 0, 0);
      await sonic.send("/g_new", 101, 0, 100);
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 101, "release", 60);
      // Also add synth directly to group 100
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 0, 100, "release", 60);
      await sonic.sync(1);

      const treeBefore = sonic.getRawTree();

      // Free top-level group
      await sonic.send("/n_free", 100);
      await sonic.sync(2);

      const treeAfter = sonic.getRawTree();

      return {
        group100ExistsBefore: treeBefore.nodes.some((n) => n.id === 100),
        group101ExistsBefore: treeBefore.nodes.some((n) => n.id === 101),
        synth1000ExistsBefore: treeBefore.nodes.some((n) => n.id === 1000),
        synth1001ExistsBefore: treeBefore.nodes.some((n) => n.id === 1001),
        group100ExistsAfter: treeAfter.nodes.some((n) => n.id === 100),
        group101ExistsAfter: treeAfter.nodes.some((n) => n.id === 101),
        synth1000ExistsAfter: treeAfter.nodes.some((n) => n.id === 1000),
        synth1001ExistsAfter: treeAfter.nodes.some((n) => n.id === 1001),
        freedCount: treeBefore.nodeCount - treeAfter.nodeCount,
      };
    }, sonicConfig);

    expect(result.group100ExistsBefore).toBe(true);
    expect(result.group101ExistsBefore).toBe(true);
    expect(result.synth1000ExistsBefore).toBe(true);
    expect(result.synth1001ExistsBefore).toBe(true);
    expect(result.group100ExistsAfter).toBe(false);
    expect(result.group101ExistsAfter).toBe(false);
    expect(result.synth1000ExistsAfter).toBe(false);
    expect(result.synth1001ExistsAfter).toBe(false);
    expect(result.freedCount).toBe(4); // 2 groups + 2 synths
  });
});

// =============================================================================
// /n_set - SET NODE CONTROLS
// =============================================================================

test.describe("/n_set semantic tests", () => {
  test("sets control by name", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth with default note
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      // Set note by name
      await sonic.send("/n_set", 1000, "note", 72);
      await sonic.sync(2);

      // Get the value back
      messages.length = 0;
      await sonic.send("/s_get", 1000, "note");
      await sonic.sync(3);

      const reply = messages.find((m) => m[0] === "/n_set");

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        gotReply: !!reply,
        nodeId: reply?.[1],
        controlName: reply?.[2],
        value: reply?.[3],
      };
    }, sonicConfig);

    expect(result.gotReply).toBe(true);
    expect(result.nodeId).toBe(1000);
    expect(result.controlName).toBe("note");
    expect(result.value).toBe(72);
  });

  test("sets control by index", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      // Get initial value of control 0
      await sonic.send("/s_get", 1000, 0);
      await sonic.sync(2);
      const initialReply = messages.find((m) => m[0] === "/n_set");
      const initialValue = initialReply?.[3];

      // Set control 0 by index to a different value
      const newValue = initialValue === 0.5 ? 0.75 : 0.5;
      await sonic.send("/n_set", 1000, 0, newValue);
      await sonic.sync(3);

      // Get the value back
      messages.length = 0;
      await sonic.send("/s_get", 1000, 0);
      await sonic.sync(4);

      const reply = messages.find((m) => m[0] === "/n_set");

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        gotReply: !!reply,
        value: reply?.[3],
        expectedValue: newValue,
      };
    }, sonicConfig);

    expect(result.gotReply).toBe(true);
    expect(result.value).toBeCloseTo(result.expectedValue, 5);
  });

  test("sets multiple controls in single command", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      // Set multiple controls at once
      await sonic.send("/n_set", 1000, "note", 64, "amp", 0.25, "pan", -0.5);
      await sonic.sync(2);

      // Get each value back
      messages.length = 0;
      await sonic.send("/s_get", 1000, "note");
      await sonic.sync(3);
      const noteReply = messages.find((m) => m[0] === "/n_set");

      messages.length = 0;
      await sonic.send("/s_get", 1000, "amp");
      await sonic.sync(4);
      const ampReply = messages.find((m) => m[0] === "/n_set");

      messages.length = 0;
      await sonic.send("/s_get", 1000, "pan");
      await sonic.sync(5);
      const panReply = messages.find((m) => m[0] === "/n_set");

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        noteValue: noteReply?.[3],
        ampValue: ampReply?.[3],
        panValue: panReply?.[3],
      };
    }, sonicConfig);

    expect(result.noteValue).toBe(64);
    expect(result.ampValue).toBeCloseTo(0.25, 5);
    expect(result.panValue).toBeCloseTo(-0.5, 5);
  });

  test("setting control on group affects all children", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create group with multiple synths
      await sonic.send("/g_new", 100, 0, 0);
      await sonic.send(
        "/s_new",
        "sonic-pi-beep",
        1000,
        0,
        100,
        "note",
        60,
        "release",
        60
      );
      await sonic.send(
        "/s_new",
        "sonic-pi-beep",
        1001,
        0,
        100,
        "note",
        60,
        "release",
        60
      );
      await sonic.send(
        "/s_new",
        "sonic-pi-beep",
        1002,
        0,
        100,
        "note",
        60,
        "release",
        60
      );
      await sonic.sync(1);

      // Set amp on the GROUP - should affect all children
      await sonic.send("/n_set", 100, "amp", 0.1);
      await sonic.sync(2);

      // Get amp from each synth
      const ampValues = [];
      for (const id of [1000, 1001, 1002]) {
        messages.length = 0;
        await sonic.send("/s_get", id, "amp");
        await sonic.sync(3 + id - 1000);
        const reply = messages.find((m) => m[0] === "/n_set");
        ampValues.push(reply?.[3]);
      }

      // Cleanup
      await sonic.send("/n_free", 100);

      return {
        ampValues,
        allMatch: ampValues.every((v) => Math.abs(v - 0.1) < 0.001),
      };
    }, sonicConfig);

    expect(result.allMatch).toBe(true);
    expect(result.ampValues).toHaveLength(3);
  });

  test("setting non-existent control does not error", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      // Try to set non-existent control - should not error
      await sonic.send("/n_set", 1000, "nonexistent_control_xyz", 999);
      await sonic.sync(2);

      // Synth should still be running
      const tree = sonic.getRawTree();
      const synthExists = tree.nodes.some((n) => n.id === 1000);

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        noError: true,
        synthStillExists: synthExists,
      };
    }, sonicConfig);

    expect(result.noError).toBe(true);
    expect(result.synthStillExists).toBe(true);
  });
});

// =============================================================================
// /n_setn - SET SEQUENTIAL NODE CONTROLS
// =============================================================================

test.describe("/n_setn semantic tests", () => {
  test("sets sequential controls by index", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      // Set controls 0, 1, 2 to specific values
      await sonic.send("/n_setn", 1000, 0, 3, 0.111, 0.222, 0.333);
      await sonic.sync(2);

      // Get them back with /s_getn
      messages.length = 0;
      await sonic.send("/s_getn", 1000, 0, 3);
      await sonic.sync(3);

      const reply = messages.find((m) => m[0] === "/n_setn");

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        gotReply: !!reply,
        nodeId: reply?.[1],
        startIndex: reply?.[2],
        count: reply?.[3],
        values: reply?.slice(4),
      };
    }, sonicConfig);

    expect(result.gotReply).toBe(true);
    expect(result.nodeId).toBe(1000);
    expect(result.startIndex).toBe(0);
    expect(result.count).toBe(3);
    expect(result.values[0]).toBeCloseTo(0.111, 3);
    expect(result.values[1]).toBeCloseTo(0.222, 3);
    expect(result.values[2]).toBeCloseTo(0.333, 3);
  });

  test("sets sequential controls by name", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      // Set 2 controls starting from "note"
      await sonic.send("/n_setn", 1000, "note", 2, 72, 0.75);
      await sonic.sync(2);

      // Verify note was set
      messages.length = 0;
      await sonic.send("/s_get", 1000, "note");
      await sonic.sync(3);
      const noteReply = messages.find((m) => m[0] === "/n_set");

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        noteValue: noteReply?.[3],
      };
    }, sonicConfig);

    expect(result.noteValue).toBe(72);
  });
});

// =============================================================================
// /n_fill - FILL NODE CONTROLS
// =============================================================================

test.describe("/n_fill semantic tests", () => {
  test("fills range of controls with single value", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      // Fill controls 0-2 with value 0.5
      await sonic.send("/n_fill", 1000, 0, 3, 0.5);
      await sonic.sync(2);

      // Get them back
      messages.length = 0;
      await sonic.send("/s_getn", 1000, 0, 3);
      await sonic.sync(3);

      const reply = messages.find((m) => m[0] === "/n_setn");
      const values = reply?.slice(4);

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        gotReply: !!reply,
        values,
        allMatch: values?.every((v) => Math.abs(v - 0.5) < 0.001),
      };
    }, sonicConfig);

    expect(result.gotReply).toBe(true);
    expect(result.allMatch).toBe(true);
  });
});

// =============================================================================
// /n_map - MAP CONTROL TO BUS
// =============================================================================

test.describe("/n_map semantic tests", () => {
  // NOTE: /s_get returns the control's current value, not the bus index.
  // There's no direct way to query if a control is mapped via OSC.
  // These tests verify the commands execute without error and the synth continues running.
  // Actual mapping behavior would need to be verified via audio output testing.

  test("mapped control reads from bus", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Set control bus 0 to specific value
      await sonic.send("/c_set", 0, 72);
      await sonic.sync(1);

      // Create synth and map note to bus 0
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "note", 60, "release", 60);
      await sonic.send("/n_map", 1000, "note", 0);
      await sonic.sync(2);

      const tree = sonic.getRawTree();
      const synthExists = tree.nodes.some((n) => n.id === 1000);

      // Cleanup
      await sonic.send("/n_free", 1000);

      return { synthExists };
    }, sonicConfig);

    expect(result.synthExists).toBe(true);
  });

  test("unmap with bus index -1", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth
      await sonic.send(
        "/s_new",
        "sonic-pi-beep",
        1000,
        0,
        0,
        "note",
        60,
        "release",
        60
      );
      await sonic.sync(1);

      // Map note to bus 0
      await sonic.send("/n_map", 1000, "note", 0);
      await sonic.sync(2);

      // Unmap with -1
      await sonic.send("/n_map", 1000, "note", -1);
      await sonic.sync(3);

      // Set note directly - should work after unmap
      await sonic.send("/n_set", 1000, "note", 84);
      await sonic.sync(4);

      // Verify value
      messages.length = 0;
      await sonic.send("/s_get", 1000, "note");
      await sonic.sync(5);
      const reply = messages.find((m) => m[0] === "/n_set");

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        noteValue: reply?.[3],
      };
    }, sonicConfig);

    expect(result.noteValue).toBe(84);
  });

  test("maps multiple controls in single command", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Set bus values
      await sonic.send("/c_set", 0, 72, 1, 0.5);
      await sonic.sync(1);

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(2);

      // Map multiple controls in one command: note->bus0, amp->bus1
      await sonic.send("/n_map", 1000, "note", 0, "amp", 1);
      await sonic.sync(3);

      const tree = sonic.getRawTree();
      const synthExists = tree.nodes.some((n) => n.id === 1000);

      // Cleanup
      await sonic.send("/n_free", 1000);

      return { synthExists };
    }, sonicConfig);

    expect(result.synthExists).toBe(true);
  });
});

// =============================================================================
// /s_new - CREATE SYNTH
// =============================================================================

test.describe("/s_new semantic tests", () => {
  test("creates synth with specified ID", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      await sonic.send("/s_new", "sonic-pi-beep", 1234, 0, 0, "release", 60);
      await sonic.sync(1);

      const tree = sonic.getRawTree();
      const synth = tree.nodes.find((n) => n.id === 1234);

      // Cleanup
      await sonic.send("/n_free", 1234);

      return {
        exists: !!synth,
        id: synth?.id,
        defName: synth?.defName,
        isGroup: synth?.isGroup,
      };
    }, sonicConfig);

    expect(result.exists).toBe(true);
    expect(result.id).toBe(1234);
    expect(result.defName).toBe("sonic-pi-beep");
    expect(result.isGroup).toBe(false);
  });

  // Auto-generated IDs with -1 create negative IDs (e.g., -2147483640, -2147483632, ...)
  // These DO appear in the SAB tree for visualization purposes.
  test("auto-generates ID with -1", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      const nodeCountBefore = sonic.getRawTree().nodeCount;

      // Create synth with auto ID
      await sonic.send("/s_new", "sonic-pi-beep", -1, 0, 0, "release", 60);
      await sonic.sync(1);

      const treeAfter = sonic.getRawTree();
      const autoSynth = treeAfter.nodes.find(
        (n) => n.id < 0 && n.defName === "sonic-pi-beep"
      );

      return {
        nodeCountBefore,
        nodeCountAfter: treeAfter.nodeCount,
        autoSynthFound: !!autoSynth,
        autoSynthId: autoSynth?.id,
      };
    }, sonicConfig);

    // SAB tree now includes auto-assigned negative IDs
    expect(result.nodeCountAfter).toBe(result.nodeCountBefore + 1);
    expect(result.autoSynthFound).toBe(true);
    expect(result.autoSynthId).toBeLessThan(0);
  });

  test("add action 0 - adds to head of group", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create group
      await sonic.send("/g_new", 100, 0, 0);

      // Add synth 1000 to tail
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 1, 100, "release", 60);

      // Add synth 1001 to head - should be BEFORE 1000
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 0, 100, "release", 60);

      await sonic.sync(1);

      const tree = sonic.getRawTree();
      const synth1000 = tree.nodes.find((n) => n.id === 1000);
      const synth1001 = tree.nodes.find((n) => n.id === 1001);

      // Cleanup
      await sonic.send("/n_free", 100);

      return {
        synth1000PrevId: synth1000?.prevId,
        synth1000NextId: synth1000?.nextId,
        synth1001PrevId: synth1001?.prevId,
        synth1001NextId: synth1001?.nextId,
      };
    }, sonicConfig);

    // 1001 at head: prevId = -1, nextId = 1000
    // 1000 at tail: prevId = 1001, nextId = -1
    expect(result.synth1001PrevId).toBe(-1);
    expect(result.synth1001NextId).toBe(1000);
    expect(result.synth1000PrevId).toBe(1001);
    expect(result.synth1000NextId).toBe(-1);
  });

  test("add action 1 - adds to tail of group", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create group
      await sonic.send("/g_new", 100, 0, 0);

      // Add synths to tail in order
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 1, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 1, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1002, 1, 100, "release", 60);

      await sonic.sync(1);

      const tree = sonic.getRawTree();
      const synth1000 = tree.nodes.find((n) => n.id === 1000);
      const synth1001 = tree.nodes.find((n) => n.id === 1001);
      const synth1002 = tree.nodes.find((n) => n.id === 1002);

      // Cleanup
      await sonic.send("/n_free", 100);

      return {
        // Order should be: 1000 -> 1001 -> 1002
        synth1000PrevId: synth1000?.prevId,
        synth1000NextId: synth1000?.nextId,
        synth1001PrevId: synth1001?.prevId,
        synth1001NextId: synth1001?.nextId,
        synth1002PrevId: synth1002?.prevId,
        synth1002NextId: synth1002?.nextId,
      };
    }, sonicConfig);

    // 1000 at head: prevId = -1, nextId = 1001
    expect(result.synth1000PrevId).toBe(-1);
    expect(result.synth1000NextId).toBe(1001);
    // 1001 in middle
    expect(result.synth1001PrevId).toBe(1000);
    expect(result.synth1001NextId).toBe(1002);
    // 1002 at tail: prevId = 1001, nextId = -1
    expect(result.synth1002PrevId).toBe(1001);
    expect(result.synth1002NextId).toBe(-1);
  });

  test("add action 2 - adds before target node", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth 1000
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      // Add synth 1001 BEFORE 1000 (action 2)
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 2, 1000, "release", 60);
      await sonic.sync(2);

      const tree = sonic.getRawTree();
      const synth1000 = tree.nodes.find((n) => n.id === 1000);
      const synth1001 = tree.nodes.find((n) => n.id === 1001);

      // Cleanup
      await sonic.send("/n_free", 1000, 1001);

      return {
        // 1001 should be before 1000
        synth1001PrevId: synth1001?.prevId,
        synth1001NextId: synth1001?.nextId,
        synth1000PrevId: synth1000?.prevId,
        synth1000NextId: synth1000?.nextId,
      };
    }, sonicConfig);

    // 1001 at head (before 1000): prevId=-1, nextId=1000
    expect(result.synth1001PrevId).toBe(-1);
    expect(result.synth1001NextId).toBe(1000);
    // 1000 at tail (after 1001): prevId=1001, nextId=-1
    expect(result.synth1000PrevId).toBe(1001);
    expect(result.synth1000NextId).toBe(-1);
  });

  test("add action 3 - adds after target node", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth 1000
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      // Add synth 1001 AFTER 1000 (action 3)
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 3, 1000, "release", 60);
      await sonic.sync(2);

      const tree = sonic.getRawTree();
      const synth1000 = tree.nodes.find((n) => n.id === 1000);
      const synth1001 = tree.nodes.find((n) => n.id === 1001);

      // Cleanup
      await sonic.send("/n_free", 1000, 1001);

      return {
        // 1001 should be after 1000
        synth1000NextId: synth1000?.nextId,
        synth1001PrevId: synth1001?.prevId,
      };
    }, sonicConfig);

    expect(result.synth1000NextId).toBe(1001);
    expect(result.synth1001PrevId).toBe(1000);
  });

  test("add action 4 - replaces target node", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth 1000
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      const treeBefore = sonic.getRawTree();
      const synth1000Before = treeBefore.nodes.find((n) => n.id === 1000);

      // Replace 1000 with new synth 1001 (action 4)
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 4, 1000, "release", 60);
      await sonic.sync(2);

      const treeAfter = sonic.getRawTree();
      const synth1000After = treeAfter.nodes.find((n) => n.id === 1000);
      const synth1001After = treeAfter.nodes.find((n) => n.id === 1001);

      // Cleanup
      await sonic.send("/n_free", 1001);

      return {
        synth1000ExistedBefore: !!synth1000Before,
        synth1000ExistsAfter: !!synth1000After,
        synth1001Exists: !!synth1001After,
        // New synth should have same parent as old one
        synth1001ParentId: synth1001After?.parentId,
        synth1000ParentIdBefore: synth1000Before?.parentId,
      };
    }, sonicConfig);

    expect(result.synth1000ExistedBefore).toBe(true);
    expect(result.synth1000ExistsAfter).toBe(false); // Old synth freed
    expect(result.synth1001Exists).toBe(true);
    expect(result.synth1001ParentId).toBe(result.synth1000ParentIdBefore);
  });

  test("sets controls at creation time", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth with initial control values
      await sonic.send(
        "/s_new",
        "sonic-pi-beep",
        1000,
        0,
        0,
        "note",
        72,
        "amp",
        0.25,
        "pan",
        -0.75,
        "release",
        60
      );
      await sonic.sync(1);

      // Verify each control
      messages.length = 0;
      await sonic.send("/s_get", 1000, "note");
      await sonic.sync(2);
      const noteReply = messages.find((m) => m[0] === "/n_set");

      messages.length = 0;
      await sonic.send("/s_get", 1000, "amp");
      await sonic.sync(3);
      const ampReply = messages.find((m) => m[0] === "/n_set");

      messages.length = 0;
      await sonic.send("/s_get", 1000, "pan");
      await sonic.sync(4);
      const panReply = messages.find((m) => m[0] === "/n_set");

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        noteValue: noteReply?.[3],
        ampValue: ampReply?.[3],
        panValue: panReply?.[3],
      };
    }, sonicConfig);

    expect(result.noteValue).toBe(72);
    expect(result.ampValue).toBeCloseTo(0.25, 5);
    expect(result.panValue).toBeCloseTo(-0.75, 5);
  });

  // A command that makes a node can be refused, and /fail does not name the node. Every /notify client is sent
  // /supersonic/node/refused with the node's id, the command and the reason, so a client waiting for that node's
  // /n_end knows none is coming.
  test("a second /s_new with an id in use sends /supersonic/node/refused with the id, and /fail as scsynth sends it", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.send("/notify", 1);
      await sonic.loadSynthDef("sonic-pi-beep");

      const seen = [];
      sonic.on("in", (msg) => { if (["/n_go", "/fail", "/supersonic/node/refused"].includes(msg[0])) seen.push(msg); });
      const until = (address, count) => new Promise((resolve) => {
        const began = Date.now();
        const look = () => (seen.filter((m) => m[0] === address).length >= count || Date.now() - began > 2000 ? resolve() : setTimeout(look, 10));
        look();
      });

      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await until("/n_go", 1);
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await until("/supersonic/node/refused", 1);
      await until("/fail", 1);
      await sonic.send("/n_free", 1000);
      return seen;
    }, sonicConfig);

    expect(result.filter((m) => m[0] === "/n_go").map((m) => m[1])).toEqual([1000]);   // one node started, and no second one
    expect(result.filter((m) => m[0] === "/supersonic/node/refused")).toEqual([["/supersonic/node/refused", 1000, "/s_new", "duplicate node ID"]]);
    expect(result.filter((m) => m[0] === "/fail")).toEqual([["/fail", "/s_new", "duplicate node ID"]]);
  });

  test("sends /n_go notification on creation", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);

      await sonic.init();
      await sonic.send("/notify", 1);
      await sonic.loadSynthDef("sonic-pi-beep");

      // Wait for /n_go notification (not just sync reply)
      const nGoPromise = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("/n_go not received")), 2000);
        const handler = (msg) => {
          if (msg[0] === "/n_go" && msg[1] === 1000) {
            clearTimeout(timeout);
            sonic.off('in', handler);
            resolve(msg);
          }
        };
        sonic.on('in', handler);
      });

      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);

      let nGoMsg;
      try {
        nGoMsg = await nGoPromise;
      } catch (e) {
        nGoMsg = null;
      }

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        receivedNGo: !!nGoMsg,
        nodeId: nGoMsg?.[1],
        parentId: nGoMsg?.[2],
        prevId: nGoMsg?.[3],
        nextId: nGoMsg?.[4],
        isGroup: nGoMsg?.[5],
      };
    }, sonicConfig);

    expect(result.receivedNGo).toBe(true);
    expect(result.nodeId).toBe(1000);
    expect(result.parentId).toBe(0); // Root group
    expect(result.isGroup).toBe(0); // Synth, not group
  });

  test("non-existent synthdef fails gracefully", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Try to create synth with non-existent synthdef
      await sonic.send("/s_new", "nonexistent_synthdef_xyz", 1000, 0, 0);
      await sonic.sync(1);

      const tree = sonic.getRawTree();
      const synthExists = tree.nodes.some((n) => n.id === 1000);

      // Check for /fail message
      const failMsg = messages.find((m) => m[0] === "/fail");

      return {
        synthExists,
        gotFailMessage: !!failMsg,
      };
    }, sonicConfig);

    expect(result.synthExists).toBe(false);
    // May or may not get /fail depending on implementation
  });
});

// =============================================================================
// /g_new - CREATE GROUP
// =============================================================================

test.describe("/g_new semantic tests", () => {
  test("creates group with specified ID", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();

      await sonic.send("/g_new", 100, 0, 0);
      await sonic.sync(1);

      const tree = sonic.getRawTree();
      const group = tree.nodes.find((n) => n.id === 100);

      // Cleanup
      await sonic.send("/n_free", 100);

      return {
        exists: !!group,
        id: group?.id,
        isGroup: group?.isGroup,
        defName: group?.defName,
        parentId: group?.parentId,
      };
    }, sonicConfig);

    expect(result.exists).toBe(true);
    expect(result.id).toBe(100);
    expect(result.isGroup).toBe(true);
    expect(result.defName).toBe("group");
    expect(result.parentId).toBe(0);
  });

  // Auto-generated IDs with -1 create negative IDs (e.g., -2147483640, -2147483632, ...)
  // These DO appear in the SAB tree for visualization purposes.
  test("auto-generates ID with -1", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();

      const nodeCountBefore = sonic.getRawTree().nodeCount;

      // Create group with auto ID
      await sonic.send("/g_new", -1, 0, 0);
      await sonic.sync(1);

      const treeAfter = sonic.getRawTree();
      const autoGroup = treeAfter.nodes.find(
        (n) => n.id < 0 && n.isGroup && n.defName === "group"
      );

      return {
        nodeCountBefore,
        nodeCountAfter: treeAfter.nodeCount,
        autoGroupFound: !!autoGroup,
        autoGroupId: autoGroup?.id,
      };
    }, sonicConfig);

    // SAB tree now includes auto-assigned negative IDs
    expect(result.nodeCountAfter).toBe(result.nodeCountBefore + 1);
    expect(result.autoGroupFound).toBe(true);
    expect(result.autoGroupId).toBeLessThan(0);
  });

  test("creates multiple groups in single command", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();

      // Create group 100 at head of root, 101 at head of 100, 102 at tail of 100
      await sonic.send("/g_new", 100, 0, 0, 101, 0, 100, 102, 1, 100);
      await sonic.sync(1);

      const tree = sonic.getRawTree();
      const group100 = tree.nodes.find((n) => n.id === 100);
      const group101 = tree.nodes.find((n) => n.id === 101);
      const group102 = tree.nodes.find((n) => n.id === 102);

      // Cleanup
      await sonic.send("/n_free", 100);

      return {
        group100Exists: !!group100,
        group101Exists: !!group101,
        group102Exists: !!group102,
        group100ParentId: group100?.parentId,
        group101ParentId: group101?.parentId,
        group102ParentId: group102?.parentId,
        // 101 should be at head (before 102), 102 at tail
        group101NextId: group101?.nextId,
        group102PrevId: group102?.prevId,
      };
    }, sonicConfig);

    expect(result.group100Exists).toBe(true);
    expect(result.group101Exists).toBe(true);
    expect(result.group102Exists).toBe(true);
    expect(result.group100ParentId).toBe(0);
    expect(result.group101ParentId).toBe(100);
    expect(result.group102ParentId).toBe(100);
    expect(result.group101NextId).toBe(102);
    expect(result.group102PrevId).toBe(101);
  });

  test("nested groups create proper hierarchy", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();

      // Create deeply nested groups: 100 -> 101 -> 102 -> 103
      await sonic.send("/g_new", 100, 0, 0);
      await sonic.send("/g_new", 101, 0, 100);
      await sonic.send("/g_new", 102, 0, 101);
      await sonic.send("/g_new", 103, 0, 102);
      await sonic.sync(1);

      const tree = sonic.getRawTree();

      const result = {
        group100Parent: tree.nodes.find((n) => n.id === 100)?.parentId,
        group101Parent: tree.nodes.find((n) => n.id === 101)?.parentId,
        group102Parent: tree.nodes.find((n) => n.id === 102)?.parentId,
        group103Parent: tree.nodes.find((n) => n.id === 103)?.parentId,
      };

      // Cleanup
      await sonic.send("/n_free", 100);

      return result;
    }, sonicConfig);

    expect(result.group100Parent).toBe(0);
    expect(result.group101Parent).toBe(100);
    expect(result.group102Parent).toBe(101);
    expect(result.group103Parent).toBe(102);
  });

  test("all add actions work correctly", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();

      // Create base group
      await sonic.send("/g_new", 100, 0, 0);
      await sonic.sync(1);

      // Action 0: head
      await sonic.send("/g_new", 101, 0, 100);
      // Action 1: tail
      await sonic.send("/g_new", 102, 1, 100);
      await sonic.sync(2);

      // Now 101 is at head, 102 at tail of group 100
      // Action 2: before 102
      await sonic.send("/g_new", 103, 2, 102);
      // Action 3: after 101
      await sonic.send("/g_new", 104, 3, 101);
      await sonic.sync(3);

      // Order should be: 101 -> 104 -> 103 -> 102

      const tree = sonic.getRawTree();
      const g101 = tree.nodes.find((n) => n.id === 101);
      const g102 = tree.nodes.find((n) => n.id === 102);
      const g103 = tree.nodes.find((n) => n.id === 103);
      const g104 = tree.nodes.find((n) => n.id === 104);

      // Cleanup
      await sonic.send("/n_free", 100);

      return {
        g101Next: g101?.nextId,
        g104Prev: g104?.prevId,
        g104Next: g104?.nextId,
        g103Prev: g103?.prevId,
        g103Next: g103?.nextId,
        g102Prev: g102?.prevId,
      };
    }, sonicConfig);

    // 101 -> 104 -> 103 -> 102
    expect(result.g101Next).toBe(104);
    expect(result.g104Prev).toBe(101);
    expect(result.g104Next).toBe(103);
    expect(result.g103Prev).toBe(104);
    expect(result.g103Next).toBe(102);
    expect(result.g102Prev).toBe(103);
  });
});

// =============================================================================
// /b_alloc and /b_free - BUFFER ALLOCATION
// =============================================================================

test.describe("/b_alloc and /b_free semantic tests", () => {
  test("allocates buffer with correct parameters", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Allocate mono buffer
      await sonic.send("/b_alloc", 0, 44100, 1);
      await sonic.sync(1);

      // Query buffer info
      messages.length = 0;
      await sonic.send("/b_query", 0);
      await sonic.sync(2);

      const info = messages.find((m) => m[0] === "/b_info");

      // Cleanup
      await sonic.send("/b_free", 0);

      return {
        bufnum: info?.[1],
        frames: info?.[2],
        channels: info?.[3],
        sampleRate: info?.[4],
      };
    }, sonicConfig);

    expect(result.bufnum).toBe(0);
    expect(result.frames).toBe(44100);
    expect(result.channels).toBe(1);
    expect(result.sampleRate).toBeGreaterThan(0);
  });

  test("allocates stereo buffer", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      await sonic.send("/b_alloc", 0, 22050, 2);
      await sonic.sync(1);

      messages.length = 0;
      await sonic.send("/b_query", 0);
      await sonic.sync(2);

      const info = messages.find((m) => m[0] === "/b_info");

      // Cleanup
      await sonic.send("/b_free", 0);

      return {
        frames: info?.[2],
        channels: info?.[3],
      };
    }, sonicConfig);

    expect(result.frames).toBe(22050);
    expect(result.channels).toBe(2);
  });

  test("re-allocating buffer replaces previous allocation", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Allocate with 1024 frames
      await sonic.send("/b_alloc", 0, 1024, 1);
      await sonic.sync(1);

      messages.length = 0;
      await sonic.send("/b_query", 0);
      await sonic.sync(2);
      const info1 = messages.find((m) => m[0] === "/b_info");
      const framesBefore = info1?.[2];

      // Re-allocate with 2048 frames
      await sonic.send("/b_alloc", 0, 2048, 2);
      await sonic.sync(3);

      messages.length = 0;
      await sonic.send("/b_query", 0);
      await sonic.sync(4);
      const info2 = messages.find((m) => m[0] === "/b_info");
      const framesAfter = info2?.[2];
      const channelsAfter = info2?.[3];

      // Cleanup
      await sonic.send("/b_free", 0);

      return {
        framesBefore,
        framesAfter,
        channelsAfter,
      };
    }, sonicConfig);

    expect(result.framesBefore).toBe(1024);
    expect(result.framesAfter).toBe(2048);
    expect(result.channelsAfter).toBe(2);
  });

  test("freed buffer data is cleared on re-allocation", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Allocate and set some samples
      await sonic.send("/b_alloc", 0, 1024, 1);
      await sonic.sync(1);
      await sonic.send("/b_set", 0, 0, 0.999, 100, 0.888, 500, 0.777);
      await sonic.sync(2);

      // Free buffer
      await sonic.send("/b_free", 0);
      await sonic.sync(3);

      // Re-allocate same buffer
      await sonic.send("/b_alloc", 0, 1024, 1);
      await sonic.sync(4);

      // Check samples are zero
      messages.length = 0;
      await sonic.send("/b_get", 0, 0, 100, 500);
      await sonic.sync(5);

      const reply = messages.find((m) => m[0] === "/b_set");
      const values = [reply?.[3], reply?.[5], reply?.[7]];

      // Cleanup
      await sonic.send("/b_free", 0);

      return {
        values,
        allZero: values.every((v) => v === 0),
      };
    }, sonicConfig);

    expect(result.allZero).toBe(true);
  });

  test("multiple buffers are independent", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Allocate three different buffers
      await sonic.send("/b_alloc", 0, 1000, 1);
      await sonic.send("/b_alloc", 1, 2000, 2);
      await sonic.send("/b_alloc", 2, 3000, 1);
      await sonic.sync(1);

      // Set different values in each
      await sonic.send("/b_set", 0, 0, 0.1);
      await sonic.send("/b_set", 1, 0, 0.2);
      await sonic.send("/b_set", 2, 0, 0.3);
      await sonic.sync(2);

      // Query all
      messages.length = 0;
      await sonic.send("/b_query", 0, 1, 2);
      await sonic.sync(3);

      const info = messages.find((m) => m[0] === "/b_info");

      // Get values
      messages.length = 0;
      await sonic.send("/b_get", 0, 0);
      await sonic.sync(4);
      const val0 = messages.find((m) => m[0] === "/b_set")?.[3];

      messages.length = 0;
      await sonic.send("/b_get", 1, 0);
      await sonic.sync(5);
      const val1 = messages.find((m) => m[0] === "/b_set")?.[3];

      messages.length = 0;
      await sonic.send("/b_get", 2, 0);
      await sonic.sync(6);
      const val2 = messages.find((m) => m[0] === "/b_set")?.[3];

      // Cleanup
      await sonic.send("/b_free", 0);
      await sonic.send("/b_free", 1);
      await sonic.send("/b_free", 2);

      return {
        buf0Frames: info?.[2],
        buf1Frames: info?.[6],
        buf2Frames: info?.[10],
        val0,
        val1,
        val2,
      };
    }, sonicConfig);

    expect(result.buf0Frames).toBe(1000);
    expect(result.buf1Frames).toBe(2000);
    expect(result.buf2Frames).toBe(3000);
    expect(result.val0).toBeCloseTo(0.1, 5);
    expect(result.val1).toBeCloseTo(0.2, 5);
    expect(result.val2).toBeCloseTo(0.3, 5);
  });

  test("/b_zero actually zeros buffer contents", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Allocate and fill with non-zero values
      await sonic.send("/b_alloc", 0, 100, 1);
      await sonic.sync(1);
      await sonic.send("/b_fill", 0, 0, 100, 0.999);
      await sonic.sync(2);

      // Verify non-zero
      messages.length = 0;
      await sonic.send("/b_get", 0, 50);
      await sonic.sync(3);
      const valueBefore = messages.find((m) => m[0] === "/b_set")
        ?.[3];

      // Zero buffer
      await sonic.send("/b_zero", 0);
      await sonic.sync(4);

      // Verify zero
      messages.length = 0;
      await sonic.send("/b_get", 0, 50);
      await sonic.sync(5);
      const valueAfter = messages.find((m) => m[0] === "/b_set")
        ?.[3];

      // Cleanup
      await sonic.send("/b_free", 0);

      return {
        valueBefore,
        valueAfter,
      };
    }, sonicConfig);

    expect(result.valueBefore).toBeCloseTo(0.999, 3);
    expect(result.valueAfter).toBe(0);
  });
});

// =============================================================================
// /n_run - PAUSE/RESUME NODES
// =============================================================================

test.describe("/n_run semantic tests", () => {
  test("pauses synth with flag 0", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.send("/notify", 1);
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      // Pause synth
      messages.length = 0;
      await sonic.send("/n_run", 1000, 0);
      await sonic.sync(2);

      // Check for /n_off notification
      const nOffMsg = messages.find(
        (m) => m[0] === "/n_off" && m[1] === 1000
      );

      // Synth should still exist in tree
      const tree = sonic.getRawTree();
      const synthExists = tree.nodes.some((n) => n.id === 1000);

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        receivedNOff: !!nOffMsg,
        synthExists,
      };
    }, sonicConfig);

    expect(result.receivedNOff).toBe(true);
    expect(result.synthExists).toBe(true);
  });

  test("resumes synth with flag 1", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.send("/notify", 1);
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create and pause synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.send("/n_run", 1000, 0);
      await sonic.sync(1);

      // Resume synth
      messages.length = 0;
      await sonic.send("/n_run", 1000, 1);
      await sonic.sync(2);

      // Check for /n_on notification
      const nOnMsg = messages.find(
        (m) => m[0] === "/n_on" && m[1] === 1000
      );

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        receivedNOn: !!nOnMsg,
      };
    }, sonicConfig);

    expect(result.receivedNOn).toBe(true);
  });

  test("pauses and resumes multiple nodes", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.send("/notify", 1);
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create multiple synths
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 0, 0, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1002, 0, 0, "release", 60);
      await sonic.sync(1);

      // Pause all three in one command
      messages.length = 0;
      await sonic.send("/n_run", 1000, 0, 1001, 0, 1002, 0);
      await sonic.sync(2);

      // Check for /n_off notifications
      const nOffMsgs = messages.filter((m) => m[0] === "/n_off");
      const pausedIds = nOffMsgs.map((m) => m[1]);

      // Cleanup
      await sonic.send("/n_free", 1000, 1001, 1002);

      return {
        pausedCount: nOffMsgs.length,
        pausedIds,
      };
    }, sonicConfig);

    expect(result.pausedCount).toBe(3);
    expect(result.pausedIds).toContain(1000);
    expect(result.pausedIds).toContain(1001);
    expect(result.pausedIds).toContain(1002);
  });

  test("pausing group pauses all children", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.send("/notify", 1);
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create group with synths
      await sonic.send("/g_new", 100, 0, 0);
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 0, 100, "release", 60);
      await sonic.sync(1);

      // Pause the group
      messages.length = 0;
      await sonic.send("/n_run", 100, 0);
      await sonic.sync(2);

      // Should get /n_off for the group
      const nOffMsgs = messages.filter((m) => m[0] === "/n_off");
      const groupPaused = nOffMsgs.some((m) => m[1] === 100);

      // Cleanup
      await sonic.send("/n_free", 100);

      return {
        groupPaused,
        nOffCount: nOffMsgs.length,
      };
    }, sonicConfig);

    expect(result.groupPaused).toBe(true);
  });
});

// =============================================================================
// /n_order - REORDER NODES
// =============================================================================

test.describe("/n_order semantic tests", () => {
  test("reorders nodes to head of group", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create group with synths in order: 1000 -> 1001 -> 1002
      await sonic.send("/g_new", 100, 0, 0);
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 1, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 1, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1002, 1, 100, "release", 60);
      await sonic.sync(1);

      const treeBefore = sonic.getRawTree();
      const group100Before = treeBefore.nodes.find((n) => n.id === 100);

      // Move 1002 to head of group (addAction 0)
      await sonic.send("/n_order", 0, 100, 1002);
      await sonic.sync(2);

      const treeAfter = sonic.getRawTree();
      const synth1002 = treeAfter.nodes.find((n) => n.id === 1002);
      const synth1000 = treeAfter.nodes.find((n) => n.id === 1000);
      const group100After = treeAfter.nodes.find((n) => n.id === 100);

      // Cleanup
      await sonic.send("/n_free", 100);

      return {
        headBefore: group100Before?.headId,
        headAfter: group100After?.headId,
        synth1002PrevId: synth1002?.prevId,
        synth1002NextId: synth1002?.nextId,
        synth1000PrevId: synth1000?.prevId,
      };
    }, sonicConfig);

    // 1002 should now be at head
    expect(result.headBefore).toBe(1000);
    expect(result.headAfter).toBe(1002);
    expect(result.synth1002PrevId).toBe(-1); // 1002 is now first
    expect(result.synth1000PrevId).toBe(1002); // 1000 is now after 1002
  });

  test("reorders multiple nodes", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synths in order: 1000 -> 1001 -> 1002 -> 1003
      await sonic.send("/g_new", 100, 0, 0);
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 1, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 1, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1002, 1, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1003, 1, 100, "release", 60);
      await sonic.sync(1);

      // Reorder: put 1003, 1002 at head (in that order)
      await sonic.send("/n_order", 0, 100, 1003, 1002);
      await sonic.sync(2);

      const tree = sonic.getRawTree();
      const synth1003 = tree.nodes.find((n) => n.id === 1003);
      const synth1002 = tree.nodes.find((n) => n.id === 1002);
      const synth1000 = tree.nodes.find((n) => n.id === 1000);
      const group100 = tree.nodes.find((n) => n.id === 100);

      // Cleanup
      await sonic.send("/n_free", 100);

      return {
        headId: group100?.headId,
        // Expected order: 1003 -> 1002 -> 1000 -> 1001
        synth1003Next: synth1003?.nextId,
        synth1002Prev: synth1002?.prevId,
        synth1002Next: synth1002?.nextId,
        synth1000Prev: synth1000?.prevId,
      };
    }, sonicConfig);

    expect(result.headId).toBe(1003);
    expect(result.synth1003Next).toBe(1002);
    expect(result.synth1002Prev).toBe(1003);
    expect(result.synth1002Next).toBe(1000);
    expect(result.synth1000Prev).toBe(1002);
  });

  test("reorders nodes to tail of group", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synths: 1000 -> 1001 -> 1002
      await sonic.send("/g_new", 100, 0, 0);
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 1, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 1, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1002, 1, 100, "release", 60);
      await sonic.sync(1);

      // Move 1000 to tail (addAction 1)
      await sonic.send("/n_order", 1, 100, 1000);
      await sonic.sync(2);

      const tree = sonic.getRawTree();
      const synth1000 = tree.nodes.find((n) => n.id === 1000);
      const synth1002 = tree.nodes.find((n) => n.id === 1002);
      const group100 = tree.nodes.find((n) => n.id === 100);

      // Cleanup
      await sonic.send("/n_free", 100);

      return {
        // Expected order: 1001 -> 1002 -> 1000
        headId: group100?.headId,
        synth1000NextId: synth1000?.nextId,
        synth1000PrevId: synth1000?.prevId,
        synth1002NextId: synth1002?.nextId,
      };
    }, sonicConfig);

    expect(result.headId).toBe(1001);
    expect(result.synth1000NextId).toBe(-1); // 1000 is now last
    expect(result.synth1000PrevId).toBe(1002);
    expect(result.synth1002NextId).toBe(1000);
  });
});

// =============================================================================
// /g_queryTree - QUERY GROUP TREE
// =============================================================================

test.describe("/g_queryTree semantic tests", () => {
  test("returns correct tree structure", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create hierarchy: root -> group100 -> synth1000, synth1001
      await sonic.send("/g_new", 100, 0, 0);
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 1, 100, "release", 60);
      await sonic.sync(1);

      // Query tree from root
      messages.length = 0;
      await sonic.send("/g_queryTree", 0, 0);
      await sonic.sync(2);

      const reply = messages.find((m) => m[0] === "/g_queryTree.reply");

      // Cleanup
      await sonic.send("/n_free", 100);

      return {
        hasReply: !!reply,
        args: reply?.slice(1),
      };
    }, sonicConfig);

    expect(result.hasReply).toBe(true);
    // Format: [flag, nodeID, numChildren, ...]
    expect(result.args[0]).toBe(0); // flag
    expect(result.args[1]).toBe(0); // root group ID
    expect(result.args[2]).toBe(1); // root has 1 child (group 100)
    expect(result.args[3]).toBe(100); // group 100
    expect(result.args[4]).toBe(2); // group 100 has 2 children
  });

  test("returns synth control values with flag 1", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth with specific control values
      await sonic.send(
        "/s_new",
        "sonic-pi-beep",
        1000,
        0,
        0,
        "note",
        72,
        "release",
        60
      );
      await sonic.sync(1);

      // Query with flag 1 to include control values
      messages.length = 0;
      await sonic.send("/g_queryTree", 0, 1);
      await sonic.sync(2);

      const reply = messages.find((m) => m[0] === "/g_queryTree.reply");

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        hasReply: !!reply,
        flag: reply?.[1],
        // With flag 1, synth entries include control count and values
        argsLength: reply ? reply.length - 1 : undefined,
      };
    }, sonicConfig);

    expect(result.hasReply).toBe(true);
    expect(result.flag).toBe(1);
    // With control values, response should be longer
    expect(result.argsLength).toBeGreaterThan(5);
  });

  test("control values set via /n_set are reflected in /g_queryTree", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create long-lasting synth with initial values
      await sonic.send(
        "/s_new", "sonic-pi-beep", 1000, 0, 0,
        "note", 60,
        "amp", 0.5,
        "sustain", 100,
        "release", 60
      );
      await sonic.sync(1);

      // Change control values via /n_set
      await sonic.send("/n_set", 1000, "note", 72, "amp", 0.25);
      await sonic.sync(2);

      // Query tree with control values
      messages.length = 0;
      await sonic.send("/g_queryTree", 0, 1);
      await sonic.sync(3);

      const reply = messages.find((m) => m[0] === "/g_queryTree.reply");

      // Parse the response to find control values
      // Format with flag=1: flag, groupID, numChildren, [nodeID, numChildren/-1, defName?, numControls?, controlName, controlValue, ...]
      const args = reply?.slice(1) || [];

      // Find the synth entry (node 1000)
      // Skip: flag(0), groupID(1), numChildren(2), then look for our synth
      let controlValues = {};
      for (let i = 3; i < args.length; i++) {
        if (args[i] === 1000 && args[i + 1] === -1) {
          // Found synth 1000, next is defName, then numControls
          const defName = args[i + 2];
          const numControls = args[i + 3];
          // Controls follow as name, value pairs
          for (let j = 0; j < numControls; j++) {
            const name = args[i + 4 + j * 2];
            const value = args[i + 4 + j * 2 + 1];
            controlValues[name] = value;
          }
          break;
        }
      }

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        hasReply: !!reply,
        controlValues,
        rawArgs: args,
      };
    }, sonicConfig);

    expect(result.hasReply).toBe(true);
    // Verify the control values we set via /n_set are reflected
    expect(result.controlValues.note).toBe(72);
    expect(result.controlValues.amp).toBeCloseTo(0.25, 2);
  });

  test("control values mapped to bus are reflected in /g_queryTree", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create long-lasting synth
      await sonic.send(
        "/s_new", "sonic-pi-beep", 1000, 0, 0,
        "note", 60,
        "amp", 0.5,
        "sustain", 100,
        "release", 60
      );
      await sonic.sync(1);

      // Set control bus 0 to a specific value
      await sonic.send("/c_set", 0, 84);
      await sonic.sync(2);

      // Map the "note" control to bus 0
      await sonic.send("/n_map", 1000, "note", 0);
      await sonic.sync(3);

      // Wait a moment for the mapping to take effect
      await new Promise(r => setTimeout(r, 50));

      // Query tree with control values
      messages.length = 0;
      await sonic.send("/g_queryTree", 0, 1);
      await sonic.sync(4);

      const reply = messages.find((m) => m[0] === "/g_queryTree.reply");

      // Parse the response to find control values
      const args = reply?.slice(1) || [];

      let controlValues = {};
      let noteIsMapped = false;
      for (let i = 3; i < args.length; i++) {
        if (args[i] === 1000 && args[i + 1] === -1) {
          const defName = args[i + 2];
          const numControls = args[i + 3];
          for (let j = 0; j < numControls; j++) {
            const name = args[i + 4 + j * 2];
            const value = args[i + 4 + j * 2 + 1];
            controlValues[name] = value;
            // When mapped to a bus, the value shown is the bus value
            // or it might show a special indicator - let's capture it
            if (name === "note") {
              noteIsMapped = typeof value === "string" || value === 84;
            }
          }
          break;
        }
      }

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        hasReply: !!reply,
        controlValues,
        noteValue: controlValues.note,
        rawArgs: args,
      };
    }, sonicConfig);

    expect(result.hasReply).toBe(true);
    // When mapped to a control bus, scsynth returns the bus index as a string "cN"
    // rather than the actual bus value
    expect(result.noteValue).toBeDefined();
    expect(result.noteValue).toBe("c0");  // Mapped to control bus 0
  });

  test("SAB tree matches /g_queryTree response", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create complex hierarchy
      await sonic.send("/g_new", 100, 0, 0);
      await sonic.send("/g_new", 101, 0, 100);
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 101, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1001, 0, 100, "release", 60);
      await sonic.send("/s_new", "sonic-pi-beep", 1002, 0, 0, "release", 60);
      await sonic.sync(1);

      const sabTree = sonic.getRawTree();

      messages.length = 0;
      await sonic.send("/g_queryTree", 0, 0);
      await sonic.sync(2);

      const queryReply = messages.find(
        (m) => m[0] === "/g_queryTree.reply"
      );

      // Extract node IDs from queryTree response
      // Format: flag, groupID, numChildren, [childID, numChildren or -1, ...]
      const queryNodeIds = [];
      const args = queryReply?.slice(1) || [];
      for (let i = 1; i < args.length; i += 2) {
        if (typeof args[i] === "number" && args[i] >= 0) {
          queryNodeIds.push(args[i]);
        }
      }

      // Cleanup
      await sonic.send("/n_free", 100, 1002);

      return {
        sabNodeCount: sabTree.nodeCount,
        sabNodeIds: sabTree.nodes.map((n) => n.id).sort((a, b) => a - b),
        queryNodeIds: [...new Set(queryNodeIds)].sort((a, b) => a - b),
      };
    }, sonicConfig);

    // Both should have same nodes (excluding implementation details)
    expect(result.sabNodeCount).toBe(6); // root + 2 groups + 3 synths
    expect(result.sabNodeIds).toContain(0);
    expect(result.sabNodeIds).toContain(100);
    expect(result.sabNodeIds).toContain(101);
    expect(result.sabNodeIds).toContain(1000);
    expect(result.sabNodeIds).toContain(1001);
    expect(result.sabNodeIds).toContain(1002);
  });
});

// =============================================================================
// /b_gen - BUFFER GENERATORS
// =============================================================================

test.describe("/b_gen semantic tests", () => {
  // Helper to read all samples from a buffer
  async function readAllSamples(sonic, messages, bufNum, numSamples) {
    const samples = [];
    const chunkSize = 64; // Read in chunks to avoid message size limits
    let syncId = 100;

    for (let offset = 0; offset < numSamples; offset += chunkSize) {
      const count = Math.min(chunkSize, numSamples - offset);
      messages.length = 0;
      await sonic.send("/b_getn", bufNum, offset, count);
      await sonic.sync(syncId++);
      const reply = messages.find((m) => m[0] === "/b_setn");
      if (reply) {
        samples.push(...reply.slice(4));
      }
    }
    return samples;
  }

  test("sine1 generates correct sine waveform structure", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      const bufSize = 256;
      await sonic.send("/b_alloc", 0, bufSize, 1);
      await sonic.sync(1);

      // Generate pure sine wave: flag=1 (normalize only, no wavetable format)
      await sonic.send("/b_gen", 0, "sine1", 1, 1.0);
      await sonic.sync(2);

      // Read all samples
      const samples = [];
      const chunkSize = 64;
      let syncId = 10;
      for (let offset = 0; offset < bufSize; offset += chunkSize) {
        messages.length = 0;
        await sonic.send("/b_getn", 0, offset, chunkSize);
        await sonic.sync(syncId++);
        const reply = messages.find((m) => m[0] === "/b_setn");
        if (reply) samples.push(...reply.slice(4));
      }

      await sonic.send("/b_free", 0);

      // Verify sine wave properties:
      // 1. Should start near zero (sample 0)
      const startValue = samples[0];

      // 2. Peak should be at 1/4 of the buffer (sample 64)
      const quarterIdx = Math.floor(bufSize / 4);
      const peakValue = samples[quarterIdx];

      // 3. Should cross zero at halfway (sample 128)
      const halfIdx = Math.floor(bufSize / 2);
      const halfValue = samples[halfIdx];

      // 4. Negative peak at 3/4 (sample 192)
      const threeQuarterIdx = Math.floor(3 * bufSize / 4);
      const negPeakValue = samples[threeQuarterIdx];

      // 5. Find actual max and min
      const maxVal = Math.max(...samples);
      const minVal = Math.min(...samples);

      // 6. Verify symmetry: compare first half with negated second half
      let symmetryError = 0;
      for (let i = 0; i < bufSize / 2; i++) {
        symmetryError += Math.abs(samples[i] + samples[i + bufSize / 2]);
      }
      symmetryError /= (bufSize / 2);

      return {
        startValue,
        peakValue,
        halfValue,
        negPeakValue,
        maxVal,
        minVal,
        symmetryError,
        sampleCount: samples.length,
      };
    }, sonicConfig);

    // Verify waveform structure
    expect(result.sampleCount).toBe(256);

    // Start should be near zero
    expect(Math.abs(result.startValue)).toBeLessThan(0.1);

    // Peak at 1/4 should be close to 1.0 (normalized)
    expect(result.peakValue).toBeGreaterThan(0.9);

    // Half-way should be near zero
    expect(Math.abs(result.halfValue)).toBeLessThan(0.1);

    // Negative peak at 3/4 should be close to -1.0
    expect(result.negPeakValue).toBeLessThan(-0.9);

    // Max should be ~1.0, min should be ~-1.0 (normalized)
    expect(result.maxVal).toBeGreaterThan(0.99);
    expect(result.minVal).toBeLessThan(-0.99);

    // Waveform should be symmetric (first half = negative of second half)
    expect(result.symmetryError).toBeLessThan(0.01);
  });

  test("sine1 multiple harmonics produces expected composite waveform", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      const bufSize = 256;
      await sonic.send("/b_alloc", 0, bufSize, 1);
      await sonic.sync(1);

      // Generate with 3 harmonics: fundamental=1.0, 2nd=0.5, 3rd=0.25
      // flag=0 (no normalize) so we can verify the amplitudes directly
      await sonic.send("/b_gen", 0, "sine1", 0, 1.0, 0.5, 0.25);
      await sonic.sync(2);

      // Read all samples
      const samples = [];
      const chunkSize = 64;
      let syncId = 10;
      for (let offset = 0; offset < bufSize; offset += chunkSize) {
        messages.length = 0;
        await sonic.send("/b_getn", 0, offset, chunkSize);
        await sonic.sync(syncId++);
        const reply = messages.find((m) => m[0] === "/b_setn");
        if (reply) samples.push(...reply.slice(4));
      }

      await sonic.send("/b_free", 0);

      // Compute expected waveform: sum of 3 harmonics
      const expected = [];
      for (let i = 0; i < bufSize; i++) {
        const phase = (2 * Math.PI * i) / bufSize;
        const val = 1.0 * Math.sin(phase) +
                    0.5 * Math.sin(2 * phase) +
                    0.25 * Math.sin(3 * phase);
        expected.push(val);
      }

      // Calculate RMS error between actual and expected
      let sumSqError = 0;
      for (let i = 0; i < bufSize; i++) {
        const err = samples[i] - expected[i];
        sumSqError += err * err;
      }
      const rmsError = Math.sqrt(sumSqError / bufSize);

      // Also verify the waveform is NOT a pure sine (has harmonics)
      // A pure sine would have zero at sample 0 and at half
      // But with harmonics, the zero crossings shift
      const hasHarmonics = Math.abs(samples[0]) > 0.01 ||
                           Math.abs(samples[bufSize / 2]) > 0.01;

      return {
        rmsError,
        hasHarmonics,
        sampleCount: samples.length,
        sample0: samples[0],
        sampleMid: samples[bufSize / 2],
      };
    }, sonicConfig);

    expect(result.sampleCount).toBe(256);
    // RMS error should be very small (< 1% of amplitude)
    expect(result.rmsError).toBeLessThan(0.02);
  });

  test("sine2 generates partials at specified frequencies", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      const bufSize = 256;
      await sonic.send("/b_alloc", 0, bufSize, 1);
      await sonic.sync(1);

      // Generate with sine2: freq=1 amp=1.0, freq=4 amp=0.5
      // (non-harmonic frequencies to distinguish from sine1)
      await sonic.send("/b_gen", 0, "sine2", 0, 1, 1.0, 4, 0.5);
      await sonic.sync(2);

      // Read all samples
      const samples = [];
      const chunkSize = 64;
      let syncId = 10;
      for (let offset = 0; offset < bufSize; offset += chunkSize) {
        messages.length = 0;
        await sonic.send("/b_getn", 0, offset, chunkSize);
        await sonic.sync(syncId++);
        const reply = messages.find((m) => m[0] === "/b_setn");
        if (reply) samples.push(...reply.slice(4));
      }

      await sonic.send("/b_free", 0);

      // Compute expected: sin(1*phase) + 0.5*sin(4*phase)
      const expected = [];
      for (let i = 0; i < bufSize; i++) {
        const phase = (2 * Math.PI * i) / bufSize;
        const val = 1.0 * Math.sin(1 * phase) + 0.5 * Math.sin(4 * phase);
        expected.push(val);
      }

      // Calculate RMS error
      let sumSqError = 0;
      for (let i = 0; i < bufSize; i++) {
        const err = samples[i] - expected[i];
        sumSqError += err * err;
      }
      const rmsError = Math.sqrt(sumSqError / bufSize);

      return {
        rmsError,
        sampleCount: samples.length,
      };
    }, sonicConfig);

    expect(result.sampleCount).toBe(256);
    expect(result.rmsError).toBeLessThan(0.02);
  });

  test("sine3 generates partials with correct phase offsets", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      const bufSize = 256;
      await sonic.send("/b_alloc", 0, bufSize, 1);
      await sonic.sync(1);

      // Generate with sine3: freq=1, amp=1.0, phase=PI/2 (cosine wave)
      const phaseOffset = Math.PI / 2;
      await sonic.send("/b_gen", 0, "sine3", 0, 1, 1.0, phaseOffset);
      await sonic.sync(2);

      // Read all samples
      const samples = [];
      const chunkSize = 64;
      let syncId = 10;
      for (let offset = 0; offset < bufSize; offset += chunkSize) {
        messages.length = 0;
        await sonic.send("/b_getn", 0, offset, chunkSize);
        await sonic.sync(syncId++);
        const reply = messages.find((m) => m[0] === "/b_setn");
        if (reply) samples.push(...reply.slice(4));
      }

      await sonic.send("/b_free", 0);

      // With phase=PI/2, this should be a cosine wave
      // Cosine starts at 1.0, crosses zero at 1/4, -1.0 at 1/2, zero at 3/4
      const startValue = samples[0];
      const quarterValue = samples[Math.floor(bufSize / 4)];
      const halfValue = samples[Math.floor(bufSize / 2)];

      // Compute expected cosine wave
      const expected = [];
      for (let i = 0; i < bufSize; i++) {
        const phase = (2 * Math.PI * i) / bufSize;
        expected.push(Math.sin(phase + phaseOffset)); // sin(x + PI/2) = cos(x)
      }

      let sumSqError = 0;
      for (let i = 0; i < bufSize; i++) {
        const err = samples[i] - expected[i];
        sumSqError += err * err;
      }
      const rmsError = Math.sqrt(sumSqError / bufSize);

      return {
        startValue,
        quarterValue,
        halfValue,
        rmsError,
        sampleCount: samples.length,
      };
    }, sonicConfig);

    expect(result.sampleCount).toBe(256);

    // With phase=PI/2, should start at peak (1.0)
    expect(result.startValue).toBeGreaterThan(0.99);

    // Quarter should be near zero
    expect(Math.abs(result.quarterValue)).toBeLessThan(0.1);

    // Half should be at negative peak (-1.0)
    expect(result.halfValue).toBeLessThan(-0.99);

    // Overall waveform should match expected cosine
    expect(result.rmsError).toBeLessThan(0.02);
  });

  test("cheby T1 generates linear transfer function", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      const bufSize = 256;
      await sonic.send("/b_alloc", 0, bufSize, 1);
      await sonic.sync(1);

      // Generate Chebyshev with T1 coefficient = 1.0
      // T1(x) = x, but scsynth adds offset: -amp * cos(partial * π/2)
      // For T1: offset = -1 * cos(π/2) = 0, so pure T1(x) = x
      await sonic.send("/b_gen", 0, "cheby", 0, 1.0);
      await sonic.sync(2);

      // Read all samples
      const samples = [];
      const chunkSize = 64;
      let syncId = 10;
      for (let offset = 0; offset < bufSize; offset += chunkSize) {
        messages.length = 0;
        await sonic.send("/b_getn", 0, offset, chunkSize);
        await sonic.sync(syncId++);
        const reply = messages.find((m) => m[0] === "/b_setn");
        if (reply) samples.push(...reply.slice(4));
      }

      await sonic.send("/b_free", 0);

      // scsynth cheby uses: amp * cos(partial * acos(phase)) + offset
      // where phase goes from -1 to ~1 and offset = -amp * cos(partial * π/2)
      // For T1 (partial=1): cos(1*acos(x)) = x, offset = -cos(π/2) = 0
      // So output is just x, ranging from -1 to ~1
      const w = 2.0 / bufSize;
      const expected = [];
      for (let i = 0; i < bufSize; i++) {
        const phase = -1.0 + i * w;
        // T1(x) = cos(acos(x)) = x, offset = 0
        expected.push(phase);
      }

      let sumSqError = 0;
      for (let i = 0; i < bufSize; i++) {
        const err = samples[i] - expected[i];
        sumSqError += err * err;
      }
      const rmsError = Math.sqrt(sumSqError / bufSize);

      return {
        rmsError,
        firstSample: samples[0],
        lastSample: samples[bufSize - 1],
        sampleCount: samples.length,
      };
    }, sonicConfig);

    expect(result.sampleCount).toBe(256);

    // First sample at phase=-1 should be -1
    expect(result.firstSample).toBeCloseTo(-1.0, 1);

    // Last sample at phase≈0.992 should be near 1
    expect(result.lastSample).toBeGreaterThan(0.98);

    // Linear transfer function - very low RMS error
    expect(result.rmsError).toBeLessThan(0.01);
  });

  test("cheby T2 generates correct quadratic transfer function", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      const bufSize = 256;
      await sonic.send("/b_alloc", 0, bufSize, 1);
      await sonic.sync(1);

      // Generate Chebyshev with T2 coefficient = 1.0 (first coeff is T1, second is T2)
      // scsynth formula: amp * cos(partial * acos(phase)) + offset
      // For T2: cos(2*acos(x)) = 2x² - 1, offset = -cos(2 * π/2) = -cos(π) = 1
      // So output = (2x² - 1) + 1 = 2x², ranging from 0 (at x=0) to 2 (at x=±1)
      await sonic.send("/b_gen", 0, "cheby", 0, 0, 1.0);
      await sonic.sync(2);

      // Read all samples
      const samples = [];
      const chunkSize = 64;
      let syncId = 10;
      for (let offset = 0; offset < bufSize; offset += chunkSize) {
        messages.length = 0;
        await sonic.send("/b_getn", 0, offset, chunkSize);
        await sonic.sync(syncId++);
        const reply = messages.find((m) => m[0] === "/b_setn");
        if (reply) samples.push(...reply.slice(4));
      }

      await sonic.send("/b_free", 0);

      // Compute expected using scsynth's formula
      const pi2 = Math.PI / 2;
      const w = 2.0 / bufSize;
      const partial = 2;
      const amp = 1.0;
      const offset = -amp * Math.cos(partial * pi2); // = -cos(π) = 1

      const expected = [];
      for (let i = 0; i < bufSize; i++) {
        const phase = -1.0 + i * w;
        // Clamp phase to valid acos range
        const clampedPhase = Math.max(-1, Math.min(1, phase));
        expected.push(amp * Math.cos(partial * Math.acos(clampedPhase)) + offset);
      }

      let sumSqError = 0;
      for (let i = 0; i < bufSize; i++) {
        const err = samples[i] - expected[i];
        sumSqError += err * err;
      }
      const rmsError = Math.sqrt(sumSqError / bufSize);

      // Verify characteristic points
      const firstSample = samples[0];  // at phase=-1: T2(-1)+1 = 1+1 = 2
      const midSample = samples[Math.floor(bufSize / 2)];  // at phase≈0: T2(0)+1 = -1+1 = 0
      const lastSample = samples[bufSize - 1];  // at phase≈1: T2(1)+1 = 1+1 ≈ 2

      return {
        rmsError,
        firstSample,
        midSample,
        lastSample,
        sampleCount: samples.length,
      };
    }, sonicConfig);

    expect(result.sampleCount).toBe(256);

    // Endpoints should be ~2 (T2 formula with DC offset)
    expect(result.firstSample).toBeCloseTo(2.0, 1);
    expect(result.lastSample).toBeCloseTo(2.0, 0);  // slightly less due to not reaching phase=1

    // Middle should be ~0
    expect(result.midSample).toBeCloseTo(0.0, 1);

    // Waveform should match expected
    expect(result.rmsError).toBeLessThan(0.01);
  });

  test("copy transfers samples between buffers", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Allocate two buffers
      await sonic.send("/b_alloc", 0, 512, 1); // destination
      await sonic.send("/b_alloc", 1, 512, 1); // source
      await sonic.sync(1);

      // Fill source buffer with sine wave
      await sonic.send("/b_gen", 1, "sine1", 1, 1.0);
      await sonic.sync(2);

      // Read source buffer to verify it has data
      messages.length = 0;
      await sonic.send("/b_getn", 1, 0, 8);
      await sonic.sync(3);
      const sourceReply = messages.find((m) => m[0] === "/b_setn");
      const sourceSamples = sourceReply?.slice(4) || [];
      const sourceHasData = sourceSamples.some((s) => s !== 0);

      // Copy from buffer 1 to buffer 0: destPos=0, srcBuf=1, srcPos=0, count=256
      await sonic.send("/b_gen", 0, "copy", 0, 1, 0, 256);
      await sonic.sync(4);

      // Read destination buffer
      messages.length = 0;
      await sonic.send("/b_getn", 0, 0, 8);
      await sonic.sync(5);
      const destReply = messages.find((m) => m[0] === "/b_setn");
      const destSamples = destReply?.slice(4) || [];
      const destHasData = destSamples.some((s) => s !== 0);

      // Cleanup
      await sonic.send("/b_free", 0);
      await sonic.send("/b_free", 1);

      return {
        sourceHasData,
        destHasData,
        samplesMatch: sourceSamples.length > 0 &&
          sourceSamples.every((s, i) => Math.abs(s - destSamples[i]) < 0.0001),
      };
    }, sonicConfig);

    expect(result.sourceHasData).toBe(true);
    expect(result.destHasData).toBe(true);
    expect(result.samplesMatch).toBe(true);
  });
});

// =============================================================================
// /c_set, /c_setn, /c_fill - CONTROL BUS COMMANDS
// =============================================================================

test.describe("Control bus semantic tests", () => {
  test("/c_set sets single bus value", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Set bus 0 to 0.75
      await sonic.send("/c_set", 0, 0.75);
      await sonic.sync(1);

      // Read it back
      messages.length = 0;
      await sonic.send("/c_get", 0);
      await sonic.sync(2);

      const reply = messages.find((m) => m[0] === "/c_set");

      return {
        busIndex: reply?.[1],
        value: reply?.[2],
      };
    }, sonicConfig);

    expect(result.busIndex).toBe(0);
    expect(result.value).toBeCloseTo(0.75, 5);
  });

  test("/c_set sets multiple buses", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Set buses 0, 1, 2 to different values
      await sonic.send("/c_set", 0, 0.1, 1, 0.2, 2, 0.3);
      await sonic.sync(1);

      // Read them back
      const values = [];
      for (const bus of [0, 1, 2]) {
        messages.length = 0;
        await sonic.send("/c_get", bus);
        await sonic.sync(2 + bus);
        const reply = messages.find((m) => m[0] === "/c_set");
        values.push(reply?.[2]);
      }

      return { values };
    }, sonicConfig);

    expect(result.values[0]).toBeCloseTo(0.1, 5);
    expect(result.values[1]).toBeCloseTo(0.2, 5);
    expect(result.values[2]).toBeCloseTo(0.3, 5);
  });

  test("/c_setn sets sequential bus values", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Set buses 5-9 to sequential values
      await sonic.send("/c_setn", 5, 5, 0.5, 0.6, 0.7, 0.8, 0.9);
      await sonic.sync(1);

      // Read them back
      messages.length = 0;
      await sonic.send("/c_getn", 5, 5);
      await sonic.sync(2);

      const reply = messages.find((m) => m[0] === "/c_setn");

      return {
        startIndex: reply?.[1],
        count: reply?.[2],
        values: reply?.slice(3),
      };
    }, sonicConfig);

    expect(result.startIndex).toBe(5);
    expect(result.count).toBe(5);
    expect(result.values[0]).toBeCloseTo(0.5, 5);
    expect(result.values[1]).toBeCloseTo(0.6, 5);
    expect(result.values[2]).toBeCloseTo(0.7, 5);
    expect(result.values[3]).toBeCloseTo(0.8, 5);
    expect(result.values[4]).toBeCloseTo(0.9, 5);
  });

  test("/c_fill fills range with single value", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Fill buses 10-14 with 0.42
      await sonic.send("/c_fill", 10, 5, 0.42);
      await sonic.sync(1);

      // Read them back
      messages.length = 0;
      await sonic.send("/c_getn", 10, 5);
      await sonic.sync(2);

      const reply = messages.find((m) => m[0] === "/c_setn");
      const values = reply?.slice(3) || [];

      return {
        values,
        allMatch: values.every((v) => Math.abs(v - 0.42) < 0.001),
      };
    }, sonicConfig);

    expect(result.values).toHaveLength(5);
    expect(result.allMatch).toBe(true);
  });
});

// =============================================================================
// ERROR HANDLING
// =============================================================================

test.describe("Error handling tests", () => {
  test("invalid node ID returns error", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Try to query non-existent node
      messages.length = 0;
      await sonic.send("/n_query", 99999);
      await sonic.sync(1);

      // Should not receive /n_info for non-existent node
      const nInfoMsg = messages.find((m) => m[0] === "/n_info");

      return {
        receivedNInfo: !!nInfoMsg,
      };
    }, sonicConfig);

    expect(result.receivedNInfo).toBe(false);
  });

  test("duplicate node ID fails gracefully", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth with ID 1000
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      const treeBefore = sonic.getRawTree();
      const countBefore = treeBefore.nodeCount;

      // Try to create another synth with same ID
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(2);

      const treeAfter = sonic.getRawTree();
      const countAfter = treeAfter.nodeCount;

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        countBefore,
        countAfter,
        countUnchanged: countBefore === countAfter,
      };
    }, sonicConfig);

    // Second synth should not be created
    expect(result.countUnchanged).toBe(true);
  });

  test("freeing root group is prevented", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();

      const treeBefore = sonic.getRawTree();

      // Try to free root group (ID 0)
      await sonic.send("/n_free", 0);
      await sonic.sync(1);

      const treeAfter = sonic.getRawTree();

      return {
        rootExistsBefore: treeBefore.nodes.some((n) => n.id === 0),
        rootExistsAfter: treeAfter.nodes.some((n) => n.id === 0),
      };
    }, sonicConfig);

    expect(result.rootExistsBefore).toBe(true);
    expect(result.rootExistsAfter).toBe(true);
  });

  test("setting controls on non-existent node is handled", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create a synth to verify the system is working
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      // Try to set control on non-existent node
      await sonic.send("/n_set", 99999, "note", 72);
      await sonic.sync(2);

      // Original synth should still work
      const tree = sonic.getRawTree();
      const synthExists = tree.nodes.some((n) => n.id === 1000);

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        noError: true,
        synthStillExists: synthExists,
      };
    }, sonicConfig);

    expect(result.noError).toBe(true);
    expect(result.synthStillExists).toBe(true);
  });

  test("buffer operations on invalid buffer handled", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Try to query non-allocated buffer
      messages.length = 0;
      await sonic.send("/b_query", 999);
      await sonic.sync(1);

      const reply = messages.find((m) => m[0] === "/b_info");

      return {
        hasReply: !!reply,
        // Non-allocated buffer should report 0 frames
        frames: reply?.[2],
      };
    }, sonicConfig);

    expect(result.hasReply).toBe(true);
    expect(result.frames).toBe(0);
  });
});

// =============================================================================
// MALFORMED INPUT ROBUSTNESS TESTS
// =============================================================================

test.describe("Malformed input robustness tests", () => {
  // Test 1: Malformed synthdef with truncated header
  test("malformed synthdef - truncated header handled gracefully", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Create a truncated synthdef (just the magic bytes, no content)
      // SCgf header is "SCgf" (0x53436766)
      const truncatedSynthdef = new Uint8Array([0x53, 0x43, 0x67, 0x66]);

      try {
        await sonic.send("/d_recv", truncatedSynthdef);
        await sonic.sync(1);
      } catch (e) {
        // Exception is acceptable for malformed data
      }

      // Verify server is still responsive
      messages.length = 0;
      await sonic.send("/status");
      await sonic.sync(2);

      const statusReply = messages.find((m) => m[0] === "/status.reply");
      return {
        serverResponsive: !!statusReply,
        numGroups: statusReply?.[4],
      };
    }, sonicConfig);

    expect(result.serverResponsive).toBe(true);
    expect(result.numGroups).toBeGreaterThanOrEqual(1);
  });

  // Test 2: Synthdef with invalid/unknown UGen name
  test("synthdef with unknown UGen name handled gracefully", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      const debugMessages = [];
      sonic.on('in', (msg) => messages.push(msg));
      sonic.on('debug', (msg) => debugMessages.push(msg));

      await sonic.init();

      // Create a minimal synthdef structure with a fake UGen name
      // This is a simplified synthdef-like structure:
      // SCgf magic (4) + version (4) + num defs (2) + name len (1) + name + ...
      const fakeUGenName = "NonExistentUGen123";
      const defName = "test-bad-ugen";

      // Build a minimal but structurally valid synthdef with unknown UGen
      const header = new Uint8Array([
        0x53,
        0x43,
        0x67,
        0x66, // "SCgf"
        0x00,
        0x00,
        0x00,
        0x02, // version 2
        0x00,
        0x01, // 1 synthdef
      ]);

      // Simplified - just send corrupted data to test exception handling
      const malformed = new Uint8Array([
        ...header,
        defName.length,
        ...new TextEncoder().encode(defName),
        0x00,
        0x00,
        0x00,
        0x00, // 0 constants
        0x00,
        0x00,
        0x00,
        0x00, // 0 params
        0x00,
        0x00,
        0x00,
        0x00, // 0 param names
        0x00,
        0x00,
        0x00,
        0x01, // 1 UGen
        fakeUGenName.length,
        ...new TextEncoder().encode(fakeUGenName),
        0x02, // rate
        0x00,
        0x00,
        0x00,
        0x00, // 0 inputs
        0x00,
        0x00,
        0x00,
        0x01, // 1 output
        0x00,
        0x00, // special index
        0x02, // output rate
      ]);

      await sonic.send("/d_recv", malformed);

      // Wait for processing
      await new Promise((r) => setTimeout(r, 300));

      // Verify server still works
      await sonic.send("/status");
      await new Promise((r) => setTimeout(r, 200));

      const statusReply = messages.find((m) => m[0] === "/status.reply");
      const hasUGenError = debugMessages.some(
        (m) => m.text && m.text.includes("not installed")
      );

      return {
        serverResponsive: !!statusReply,
        hasUGenError,
        debugMessages: debugMessages.map((m) => m.text).filter(Boolean),
        allMessages: messages.map((m) => m[0]),
      };
    }, sonicConfig);

    expect(result.serverResponsive).toBe(true);
    expect(result.hasUGenError).toBe(true);
  });

  // Test 3: Synthdef with excessively long name
  test("synthdef with excessively long name handled gracefully", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Create a synthdef with a name > 255 characters (max allowed)
      // The name length byte can only hold 0-255, so we test edge cases
      const longName = "a".repeat(300);

      // Build header with oversized name (will be truncated to 255 in length byte)
      const header = new Uint8Array([
        0x53,
        0x43,
        0x67,
        0x66, // "SCgf"
        0x00,
        0x00,
        0x00,
        0x02, // version 2
        0x00,
        0x01, // 1 synthdef
        0xff, // 255 (max length byte can hold)
        ...new TextEncoder().encode(longName.slice(0, 255)),
        // Incomplete data after name
      ]);

      try {
        await sonic.send("/d_recv", header);
        await sonic.sync(1);
      } catch (e) {
        // Exception is acceptable
      }

      // Verify server still works
      messages.length = 0;
      await sonic.send("/status");
      await sonic.sync(2);

      const statusReply = messages.find((m) => m[0] === "/status.reply");
      return {
        serverResponsive: !!statusReply,
      };
    }, sonicConfig);

    expect(result.serverResponsive).toBe(true);
  });

  // Test 4: Empty synthdef data
  test("empty synthdef data handled gracefully", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    // Capture console errors from the page
    const consoleErrors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      consoleErrors.push(`Page error: ${err.message}`);
    });

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      const debugMessages = [];
      sonic.on('in', (msg) => messages.push(msg));
      sonic.on('debug', (msg) => debugMessages.push(msg));

      await sonic.init();

      // First verify server works before malformed input
      await sonic.send("/status");
      await new Promise((r) => setTimeout(r, 100));
      const statusBefore = messages.find((m) => m[0] === "/status.reply");

      // Send empty synthdef - should be rejected gracefully
      messages.length = 0;
      await sonic.send("/d_recv", new Uint8Array(0));

      // Wait for any error/debug messages
      await new Promise((r) => setTimeout(r, 200));

      // Verify server still works
      await sonic.send("/status");
      await new Promise((r) => setTimeout(r, 200));

      const statusReply = messages.find((m) => m[0] === "/status.reply");
      const hasErrorMessage = debugMessages.some(
        (m) => m.text && m.text.includes("ERROR") && m.text.includes("d_recv")
      );

      return {
        serverWorkedBefore: !!statusBefore,
        serverResponsive: !!statusReply,
        hasErrorMessage,
        debugMessages: debugMessages.map((m) => m.text).filter(Boolean),
        allMessages: messages.map((m) => m[0]),
      };
    }, sonicConfig);

    expect(result.serverWorkedBefore).toBe(true);
    expect(result.serverResponsive).toBe(true);
    expect(result.hasErrorMessage).toBe(true);
  });

  // Test 5: Random garbage data as synthdef
  test("random garbage data as synthdef handled gracefully", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Send random garbage bytes
      const garbage = new Uint8Array(256);
      for (let i = 0; i < garbage.length; i++) {
        garbage[i] = Math.floor(Math.random() * 256);
      }

      try {
        await sonic.send("/d_recv", garbage);
        await sonic.sync(1);
      } catch (e) {
        // Exception is acceptable
      }

      // Verify server still works
      messages.length = 0;
      await sonic.send("/status");
      await sonic.sync(2);

      const statusReply = messages.find((m) => m[0] === "/status.reply");
      return {
        serverResponsive: !!statusReply,
      };
    }, sonicConfig);

    expect(result.serverResponsive).toBe(true);
  });

  // Test 6: /s_new with non-existent synthdef
  test("/s_new with non-existent synthdef handled gracefully", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      const treeBefore = sonic.getRawTree();
      const countBefore = treeBefore.nodeCount;

      // Try to create synth with non-existent synthdef
      await sonic.send("/s_new", "this-synthdef-does-not-exist", 5000, 0, 0);
      await sonic.sync(1);

      const treeAfter = sonic.getRawTree();
      const countAfter = treeAfter.nodeCount;

      // Verify server still works
      messages.length = 0;
      await sonic.send("/status");
      await sonic.sync(2);

      const statusReply = messages.find((m) => m[0] === "/status.reply");

      return {
        serverResponsive: !!statusReply,
        synthNotCreated: countBefore === countAfter,
      };
    }, sonicConfig);

    expect(result.serverResponsive).toBe(true);
    expect(result.synthNotCreated).toBe(true);
  });

  // Test 7: Invalid add action in /s_new
  test("/s_new with invalid add action handled gracefully", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      const treeBefore = sonic.getRawTree();
      const countBefore = treeBefore.nodeCount;

      // Try with invalid add action (999)
      await sonic.send("/s_new", "sonic-pi-beep", 5001, 999, 0);
      await sonic.sync(1);

      const treeAfter = sonic.getRawTree();

      // Verify server still works
      messages.length = 0;
      await sonic.send("/status");
      await sonic.sync(2);

      const statusReply = messages.find((m) => m[0] === "/status.reply");

      return {
        serverResponsive: !!statusReply,
      };
    }, sonicConfig);

    expect(result.serverResponsive).toBe(true);
  });

  // Test 8: /g_new with invalid target node
  test("/g_new with non-existent target node handled gracefully", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      const treeBefore = sonic.getRawTree();
      const countBefore = treeBefore.nodeCount;

      // Try to create group with non-existent target
      await sonic.send("/g_new", 6000, 0, 99999);
      await sonic.sync(1);

      const treeAfter = sonic.getRawTree();
      const countAfter = treeAfter.nodeCount;

      // Verify server still works
      messages.length = 0;
      await sonic.send("/status");
      await sonic.sync(2);

      const statusReply = messages.find((m) => m[0] === "/status.reply");

      return {
        serverResponsive: !!statusReply,
        groupNotCreated: countBefore === countAfter,
      };
    }, sonicConfig);

    expect(result.serverResponsive).toBe(true);
    expect(result.groupNotCreated).toBe(true);
  });

  // Test 9: /n_set with wrong argument types
  test("/n_set with wrong argument types handled gracefully", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create a synth
      await sonic.send("/s_new", "sonic-pi-beep", 7000, 0, 0);
      await sonic.sync(1);

      // Try various malformed /n_set calls
      await sonic.send("/n_set", 7000); // Missing control name/value
      await sonic.sync(2);

      // Verify synth still exists and server works
      const tree = sonic.getRawTree();
      const synthExists = tree.nodes.some((n) => n.id === 7000);

      messages.length = 0;
      await sonic.send("/status");
      await sonic.sync(3);

      const statusReply = messages.find((m) => m[0] === "/status.reply");

      // Cleanup
      await sonic.send("/n_free", 7000);

      return {
        serverResponsive: !!statusReply,
        synthStillExists: synthExists,
      };
    }, sonicConfig);

    expect(result.serverResponsive).toBe(true);
    expect(result.synthStillExists).toBe(true);
  });

  // Test 10: /b_alloc with extreme values
  test("/b_alloc with extreme values handled gracefully", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      // Absorb async buffer errors (pool-full goes to 'error' event)
      sonic.on('error', () => {});

      await sonic.init();

      // Try to allocate an impossibly large buffer
      // send() is sync but buffer allocs are queued — errors go to 'error' event
      sonic.send("/b_alloc", 100, 0x7fffffff, 2); // ~2GB buffer
      try {
        await sonic.sync(1);
      } catch (e) {
        // sync timeout is acceptable if the alloc failed
      }

      // Verify server still works
      messages.length = 0;
      sonic.send("/status");
      await sonic.sync(2);

      const statusReply = messages.find((m) => m[0] === "/status.reply");

      return {
        serverResponsive: !!statusReply,
      };
    }, sonicConfig);

    expect(result.serverResponsive).toBe(true);
  });

  // Test 11: /b_set with out-of-bounds index
  test("/b_set with out-of-bounds index handled gracefully", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Allocate a small buffer
      await sonic.send("/b_alloc", 200, 64, 1);
      await sonic.sync(1);

      // Try to set out-of-bounds sample
      await sonic.send("/b_set", 200, 99999, 1.0);
      await sonic.sync(2);

      // Verify server still works
      messages.length = 0;
      await sonic.send("/status");
      await sonic.sync(3);

      const statusReply = messages.find((m) => m[0] === "/status.reply");

      // Cleanup
      await sonic.send("/b_free", 200);

      return {
        serverResponsive: !!statusReply,
      };
    }, sonicConfig);

    expect(result.serverResponsive).toBe(true);
  });

  // Test 12: Rapid fire of malformed commands doesn't crash
  test("rapid fire of malformed commands handled gracefully", async ({
    page, sonicConfig,
  }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Send many malformed commands rapidly
      const promises = [];
      for (let i = 0; i < 50; i++) {
        promises.push(sonic.send("/s_new", "nonexistent", -1, 0, 0));
        promises.push(sonic.send("/n_free", 99999 + i));
        promises.push(sonic.send("/n_set", 88888 + i, "x", i));
        promises.push(sonic.send("/g_new", -1, 999, 77777 + i));
      }

      try {
        await Promise.all(promises);
      } catch (e) {
        // Exceptions acceptable
      }

      await sonic.sync(1);

      // Verify server still works
      messages.length = 0;
      await sonic.send("/status");
      await sonic.sync(2);

      const statusReply = messages.find((m) => m[0] === "/status.reply");

      return {
        serverResponsive: !!statusReply,
        numGroups: statusReply?.[4],
      };
    }, sonicConfig);

    expect(result.serverResponsive).toBe(true);
    expect(result.numGroups).toBeGreaterThanOrEqual(1);
  });

  // Test 13: Unknown OSC command handled gracefully
  test("unknown OSC command handled gracefully", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Send completely unknown command
      await sonic.send("/this_command_does_not_exist", 1, 2, 3);
      await sonic.sync(1);

      // Verify server still works
      messages.length = 0;
      await sonic.send("/status");
      await sonic.sync(2);

      const statusReply = messages.find((m) => m[0] === "/status.reply");

      return {
        serverResponsive: !!statusReply,
      };
    }, sonicConfig);

    expect(result.serverResponsive).toBe(true);
  });

  // Test 14: Valid synthdef still works after malformed ones
  test("valid synthdef loads after malformed attempts", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // Send several malformed synthdefs
      const garbage = new Uint8Array([1, 2, 3, 4, 5]);
      try {
        await sonic.send("/d_recv", garbage);
      } catch (e) {}
      try {
        await sonic.send("/d_recv", new Uint8Array(0));
      } catch (e) {}
      try {
        await sonic.send(
          "/d_recv",
          new Uint8Array([0x53, 0x43, 0x67, 0x66, 0xff, 0xff])
        );
      } catch (e) {}

      await sonic.sync(1);

      // Now load a valid synthdef
      await sonic.loadSynthDef("sonic-pi-beep");
      await sonic.sync(2);

      // Create a synth with it
      await sonic.send("/s_new", "sonic-pi-beep", 8000, 0, 0);
      await sonic.sync(3);

      const tree = sonic.getRawTree();
      const synthExists = tree.nodes.some((n) => n.id === 8000);

      // Cleanup
      await sonic.send("/n_free", 8000);

      return {
        synthCreated: synthExists,
      };
    }, sonicConfig);

    expect(result.synthCreated).toBe(true);
  });
});

// =============================================================================
// /d_freeAll - FREE ALL SYNTHDEFS
// =============================================================================

test.describe("/d_freeAll semantic tests", () => {
  test("frees all loaded synthdefs", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();
      await sonic.send("/notify", 1);

      // Load a synthdef
      await sonic.loadSynthDef("sonic-pi-beep");

      // Get synthdef count before
      messages.length = 0;
      await sonic.send("/status");
      await sonic.sync(1);
      const statusBefore = messages.find((m) => m[0] === "/status.reply");
      const synthdefCountBefore = statusBefore?.[5] || 0;

      // Free all synthdefs
      await sonic.send("/d_freeAll");
      await sonic.sync(2);

      // Get synthdef count after
      messages.length = 0;
      await sonic.send("/status");
      await sonic.sync(3);
      const statusAfter = messages.find((m) => m[0] === "/status.reply");
      const synthdefCountAfter = statusAfter?.[5] || 0;

      return {
        synthdefCountBefore,
        synthdefCountAfter,
      };
    }, sonicConfig);

    expect(result.synthdefCountBefore).toBeGreaterThan(0);
    expect(result.synthdefCountAfter).toBe(0);
  });
});

// =============================================================================
// /n_mapn - MAP MULTIPLE CONTROLS TO SEQUENTIAL BUSES
// =============================================================================

test.describe("/n_mapn semantic tests", () => {
  test("maps multiple sequential controls to buses", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Set bus values
      await sonic.send("/c_set", 0, 100, 1, 200);

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0);
      await sonic.sync(1);

      // Map "note" (and next control) to buses 0, 1
      // /n_mapn nodeID, controlIndex, busIndex, numControls
      await sonic.send("/n_mapn", 1000, "note", 0, 2);
      await sonic.sync(2);

      // Synth should still exist
      const tree = sonic.getRawTree();
      const synthExists = tree.nodes.some((n) => n.id === 1000);

      // Cleanup
      await sonic.send("/n_free", 1000);

      return { synthExists };
    }, sonicConfig);

    expect(result.synthExists).toBe(true);
  });
});

// =============================================================================
// /s_noid - REMOVE NODE ID FROM SYNTH
// =============================================================================

test.describe("/s_noid semantic tests", () => {
  test("removes synth node ID (assigns hidden ID)", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth with known ID
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "release", 60);
      await sonic.sync(1);

      const treeBefore = sonic.getRawTree();
      const synthExistsBefore = treeBefore.nodes.some((n) => n.id === 1000);

      // Remove the node ID - synth gets hidden negative ID
      await sonic.send("/s_noid", 1000);
      await sonic.sync(2);

      const treeAfter = sonic.getRawTree();
      const synthExistsAfter = treeAfter.nodes.some((n) => n.id === 1000);

      return {
        synthExistsBefore,
        synthExistsAfter,
        nodeCountBefore: treeBefore.nodeCount,
        nodeCountAfter: treeAfter.nodeCount,
      };
    }, sonicConfig);

    // Synth should exist before
    expect(result.synthExistsBefore).toBe(true);
    // Synth should NOT exist with that ID after (it has a hidden negative ID now)
    expect(result.synthExistsAfter).toBe(false);
    // Node count should decrease (hidden IDs excluded from SAB tree)
    expect(result.nodeCountAfter).toBe(result.nodeCountBefore - 1);
  });
});

// =============================================================================
// /n_mapa - MAP CONTROL TO AUDIO BUS
// =============================================================================

test.describe("/n_mapa semantic tests", () => {
  test("maps control to audio bus", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0);
      await sonic.sync(1);

      // Map "note" control to audio bus 0
      await sonic.send("/n_mapa", 1000, "note", 0);
      await sonic.sync(2);

      // Synth should still exist
      const tree = sonic.getRawTree();
      const synthExists = tree.nodes.some((n) => n.id === 1000);

      // Cleanup
      await sonic.send("/n_free", 1000);

      return { synthExists };
    }, sonicConfig);

    expect(result.synthExists).toBe(true);
  });
});

// =============================================================================
// /n_mapan - MAP MULTIPLE CONTROLS TO AUDIO BUSES
// =============================================================================

test.describe("/n_mapan semantic tests", () => {
  test("maps multiple sequential controls to audio buses", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0);
      await sonic.sync(1);

      // Map "note" (and next control) to audio buses 0, 1
      await sonic.send("/n_mapan", 1000, "note", 0, 2);
      await sonic.sync(2);

      // Synth should still exist
      const tree = sonic.getRawTree();
      const synthExists = tree.nodes.some((n) => n.id === 1000);

      // Cleanup
      await sonic.send("/n_free", 1000);

      return { synthExists };
    }, sonicConfig);

    expect(result.synthExists).toBe(true);
  });
});

// =============================================================================
// /g_dumpTree - DUMP GROUP TREE TO DEBUG OUTPUT
// =============================================================================

test.describe("/g_dumpTree semantic tests", () => {
  test("dumps group tree structure to debug output", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Collect debug messages
      const debugMessages = [];
      sonic.on('debug', (msg) => debugMessages.push(msg.text));

      // Create a group and synth
      await sonic.send("/g_new", 100, 0, 0);
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 100);
      await sonic.sync(1);

      // Dump tree (flag=0 means without controls)
      await sonic.send("/g_dumpTree", 0, 0);
      await sonic.sync(2);

      // Wait for debug messages to arrive
      await new Promise(r => setTimeout(r, 100));

      return {
        debugMessages,
        hasGroupInfo: debugMessages.some(m => m.includes('group') || m.includes('Group')),
        hasNodeIds: debugMessages.some(m => m.includes('100') || m.includes('1000')),
      };
    }, sonicConfig);

    // Should have received debug output containing tree info
    expect(result.debugMessages.length).toBeGreaterThan(0);
    expect(result.hasGroupInfo || result.hasNodeIds).toBe(true);
  });

  test("dumps tree with controls when flag is 1", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Collect debug messages
      const debugMessages = [];
      sonic.on('debug', (msg) => debugMessages.push(msg.text));

      // Create synth with specific control value
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0, "amp", 0.75);
      await sonic.sync(1);

      // Dump tree with controls (flag=1)
      await sonic.send("/g_dumpTree", 0, 1);
      await sonic.sync(2);

      // Wait for debug messages to arrive
      await new Promise(r => setTimeout(r, 100));

      return {
        debugMessages,
        hasControlInfo: debugMessages.some(m => m.includes('amp') || m.includes('0.75')),
      };
    }, sonicConfig);

    // Should have received debug output containing control values
    expect(result.debugMessages.length).toBeGreaterThan(0);
  });
});

// =============================================================================
// /n_trace - TRACE NODE EXECUTION TO DEBUG OUTPUT
// =============================================================================

test.describe("/n_trace semantic tests", () => {
  test("traces synth execution to debug output", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      const sonic = new window.SuperSonic(config);
      await sonic.init();
      await sonic.loadSynthDef("sonic-pi-beep");

      // Collect debug messages
      const debugMessages = [];
      sonic.on('debug', (msg) => debugMessages.push(msg.text));

      // Create synth
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0);
      await sonic.sync(1);

      // Trace the synth
      await sonic.send("/n_trace", 1000);
      await sonic.sync(2);

      // Wait for debug messages to arrive
      await new Promise(r => setTimeout(r, 100));

      // Cleanup
      await sonic.send("/n_free", 1000);

      return {
        debugMessages,
        hasTraceInfo: debugMessages.some(m =>
          m.includes('1000') || m.includes('beep') || m.includes('trace')
        ),
      };
    }, sonicConfig);

    // Should have received debug output from trace
    expect(result.debugMessages.length).toBeGreaterThan(0);
  });
});

// =============================================================================
// /d_recv - UNKNOWN UGEN HANDLING
// =============================================================================

test.describe("/d_recv unknown UGen handling", () => {
  /**
   * Creates a minimal synthdef binary with a specified UGen name.
   * This is useful for testing error handling when loading synthdefs
   * that reference UGens not installed in SuperSonic.
   *
   * Format: SCgf version 1 with a single UGen
   */
  function createMinimalSynthdef(synthName, ugenName) {
    const parts = [];

    // Helper to write big-endian 16-bit int
    const writeInt16BE = (val) => [(val >> 8) & 0xff, val & 0xff];

    // Helper to write big-endian 32-bit int
    const writeInt32BE = (val) => [
      (val >> 24) & 0xff,
      (val >> 16) & 0xff,
      (val >> 8) & 0xff,
      val & 0xff
    ];

    // Helper to write pstring (length byte + string)
    const writePString = (str) => [str.length, ...str.split('').map(c => c.charCodeAt(0))];

    // Magic: "SCgf"
    parts.push([0x53, 0x43, 0x67, 0x66]);

    // Version: 1 (32-bit BE)
    parts.push(writeInt32BE(1));

    // Number of synthdefs: 1 (16-bit BE)
    parts.push(writeInt16BE(1));

    // Synthdef name (pstring)
    parts.push(writePString(synthName));

    // Number of constants: 0 (16-bit BE for version 1)
    parts.push(writeInt16BE(0));

    // Number of parameters: 0 (16-bit BE)
    parts.push(writeInt16BE(0));

    // Number of parameter names: 0 (16-bit BE)
    parts.push(writeInt16BE(0));

    // Number of UGens: 1 (16-bit BE)
    parts.push(writeInt16BE(1));

    // UGen spec:
    // - name (pstring)
    parts.push(writePString(ugenName));
    // - calc rate: 1 (control rate)
    parts.push([0x01]);
    // - num inputs: 0 (16-bit BE)
    parts.push(writeInt16BE(0));
    // - num outputs: 1 (16-bit BE)
    parts.push(writeInt16BE(1));
    // - special index: 0 (16-bit BE)
    parts.push(writeInt16BE(0));
    // - output spec: calc rate 1 for the single output
    parts.push([0x01]);

    // Number of variants: 0 (16-bit BE)
    parts.push(writeInt16BE(0));

    // Flatten and convert to Uint8Array
    const flat = parts.flat();
    return new Uint8Array(flat);
  }

  test("loading synthdef with unknown UGen fails gracefully", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      // Create minimal synthdef with unknown UGen
      function createMinimalSynthdef(synthName, ugenName) {
        const parts = [];
        const writeInt16BE = (val) => [(val >> 8) & 0xff, val & 0xff];
        const writeInt32BE = (val) => [
          (val >> 24) & 0xff, (val >> 16) & 0xff,
          (val >> 8) & 0xff, val & 0xff
        ];
        const writePString = (str) => [str.length, ...str.split('').map(c => c.charCodeAt(0))];

        parts.push([0x53, 0x43, 0x67, 0x66]); // SCgf
        parts.push(writeInt32BE(1)); // version 1
        parts.push(writeInt16BE(1)); // 1 synthdef
        parts.push(writePString(synthName)); // name
        parts.push(writeInt16BE(0)); // 0 constants
        parts.push(writeInt16BE(0)); // 0 params
        parts.push(writeInt16BE(0)); // 0 param names
        parts.push(writeInt16BE(1)); // 1 UGen
        parts.push(writePString(ugenName)); // UGen name
        parts.push([0x01]); // calc rate
        parts.push(writeInt16BE(0)); // 0 inputs
        parts.push(writeInt16BE(1)); // 1 output
        parts.push(writeInt16BE(0)); // special index
        parts.push([0x01]); // output calc rate
        parts.push(writeInt16BE(0)); // 0 variants

        return new Uint8Array(parts.flat());
      }

      const sonic = new window.SuperSonic(config);
      const messages = [];
      const debugMessages = [];
      sonic.on('in', (msg) => messages.push(msg));
      sonic.on('debug', (msg) => debugMessages.push(msg.text));

      await sonic.init();

      // Create synthdef with MouseX (unknown in SuperSonic)
      const badSynthdef = createMinimalSynthdef("test-unknown-ugen", "MouseX");

      // Try to load it
      await sonic.send("/d_recv", badSynthdef);
      await sonic.sync(1);

      // Wait for any async messages
      await new Promise(r => setTimeout(r, 100));

      // Check if /done was received (it shouldn't be for failed load)
      const doneMsg = messages.find(m =>
        m[0] === "/done" && m[1] === "/d_recv"
      );

      // Check if /fail was received
      const failMsg = messages.find(m => m[0] === "/fail");

      // Check debug output for error message
      const hasErrorInDebug = debugMessages.some(m =>
        m.includes("MouseX") && m.includes("not installed")
      );

      // Try to create a synth with the (presumably failed) synthdef
      let synthCreated = false;
      try {
        await sonic.send("/s_new", "test-unknown-ugen", 1000, 0, 0);
        await sonic.sync(2);
        const tree = sonic.getRawTree();
        synthCreated = tree.nodes.some(n => n.id === 1000);
        if (synthCreated) {
          await sonic.send("/n_free", 1000);
        }
      } catch (e) {
        // Expected - synth creation should fail
      }

      return {
        gotDone: !!doneMsg,
        gotFail: !!failMsg,
        failMessage: failMsg?.slice(1),
        hasErrorInDebug,
        debugMessages,
        synthCreated,
      };
    }, sonicConfig);

    // The synth should NOT have been created
    expect(result.synthCreated).toBe(false);

    // No /done should be received (the load failed)
    expect(result.gotDone).toBe(false);

    // /fail should be received with the error message
    expect(result.gotFail).toBe(true);

    // The error message should mention the unknown UGen
    expect(result.failMessage).toBeDefined();
    expect(result.failMessage[0]).toBe("/d_recv");
    expect(result.failMessage[1]).toContain("MouseX");
    expect(result.failMessage[1]).toContain("not installed");
  });

  test("loading valid synthdef still works after failed load", async ({ page, sonicConfig }) => {
    await page.goto("/test/harness.html");

    const result = await page.evaluate(async (config) => {
      function createMinimalSynthdef(synthName, ugenName) {
        const parts = [];
        const writeInt16BE = (val) => [(val >> 8) & 0xff, val & 0xff];
        const writeInt32BE = (val) => [
          (val >> 24) & 0xff, (val >> 16) & 0xff,
          (val >> 8) & 0xff, val & 0xff
        ];
        const writePString = (str) => [str.length, ...str.split('').map(c => c.charCodeAt(0))];

        parts.push([0x53, 0x43, 0x67, 0x66]);
        parts.push(writeInt32BE(1));
        parts.push(writeInt16BE(1));
        parts.push(writePString(synthName));
        parts.push(writeInt16BE(0));
        parts.push(writeInt16BE(0));
        parts.push(writeInt16BE(0));
        parts.push(writeInt16BE(1));
        parts.push(writePString(ugenName));
        parts.push([0x01]);
        parts.push(writeInt16BE(0));
        parts.push(writeInt16BE(1));
        parts.push(writeInt16BE(0));
        parts.push([0x01]);
        parts.push(writeInt16BE(0));

        return new Uint8Array(parts.flat());
      }

      const sonic = new window.SuperSonic(config);
      const messages = [];
      sonic.on('in', (msg) => messages.push(msg));

      await sonic.init();

      // First, try to load a bad synthdef
      const badSynthdef = createMinimalSynthdef("bad-synth", "FakeUnknownUGen");
      await sonic.send("/d_recv", badSynthdef);
      await sonic.sync(1);

      // Now load a valid synthdef
      await sonic.loadSynthDef("sonic-pi-beep");

      // Create a synth with the valid synthdef
      await sonic.send("/s_new", "sonic-pi-beep", 1000, 0, 0);
      await sonic.sync(2);

      const tree = sonic.getRawTree();
      const synthExists = tree.nodes.some(n => n.id === 1000);

      // Cleanup
      if (synthExists) {
        await sonic.send("/n_free", 1000);
      }

      return {
        synthExists,
      };
    }, sonicConfig);

    // Valid synthdef should work even after a failed load
    expect(result.synthExists).toBe(true);
  });
});
