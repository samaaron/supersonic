// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Sam Aaron
/*
 * test_local_buffers_buses.cpp - a synth's own buffers and buses (upstream PR
 * #7873, SuperCollider 3.15).
 *
 * A version 3 def says how many local buffers, local audio bus channels and
 * local control bus channels its synth holds, and the synth is made with them.
 * LocalBuf fills the buffer its first input names; LocalIn and LocalOut read
 * and write the synth's buses. A version 1 or 2 def says none of this, so its
 * LocalBuf, LocalIn and LocalOut do nothing and say the def must be made again
 * with a newer SuperCollider, as scsynth 3.15 does.
 */
#include "SynthDefBytes.h"
#include "GuestWorld.h"   // the World, whose buffer count local buffer numbers follow

#include "SC_World.h"

#include <limits>
#include <string>

using namespace synthdef_bytes;

namespace {

constexpr int8_t kScalar = 0;
constexpr int8_t kControl = 1;
constexpr int8_t kAudio = 2;
constexpr int32_t kNode = 2100;

void startNode(EngineFixture& fx, const char* def) {
    osc_test::Builder b;
    b.begin("/s_new") << def << kNode << 0 << 0;
    fx.send(b.end());
}

void freeNode(EngineFixture& fx) {
    fx.send(osc_test::message("/n_free", kNode));
    fx.pumpBlock(1);
}

// True once the engine has printed `text`. Printed text can arrive in pieces,
// so it is joined first.
bool printed(EngineFixture& fx, const std::string& text) {
    return fx.pollUntil([&] {
        std::string all;
        for (const auto& m : fx.debugMessages()) all += m;
        return all.find(text) != std::string::npos;
    });
}

} // namespace

TEST_CASE("Local buffers: a LocalBuf makes the buffer its def has room for", "[local]") {
    EngineFixture fx;
    // LocalBuf(slot 0, 2 channels, 64 frames); its number, frames and channels
    // on control buses 0, 1 and 2.
    REQUIRE(loads(fx, graphDefV3("localbuf", {0.0f, 2.0f, 64.0f, 1.0f},
                                 {{"LocalBuf", kScalar, {{-1, 0}, {-1, 1}, {-1, 2}}, 1},
                                  {"BufFrames", kScalar, {{0, 0}}, 1},
                                  {"BufChannels", kScalar, {{0, 0}}, 1},
                                  {"Out", kControl, {{-1, 0}, {0, 0}}, 0},
                                  {"Out", kControl, {{-1, 3}, {1, 0}}, 0},
                                  {"Out", kControl, {{-1, 1}, {2, 0}}, 0}},
                                 0, 1.f, Locals{1})));
    startNode(fx, "localbuf");
    fx.pumpBlock(2);
    // Local buffer numbers follow the World's buffers.
    CHECK(controlBus(fx, 0) == float(guestWorld(fx)->mNumSndBufs));
    CHECK(controlBus(fx, 1) == 64.0f);
    CHECK(controlBus(fx, 2) == 2.0f);
    freeNode(fx);
    poolStillSound(fx);
}

TEST_CASE("Local buffers: a LocalBuf whose slot is out of range or taken makes none", "[local]") {
    EngineFixture fx;
    // LocalBuf(the slot in constant 3, 1 channel, 64 frames), its buffer number
    // on control bus 0: -1 when it made none.
    const UnitSpec localBuf{"LocalBuf", kScalar, {{-1, 3}, {-1, 1}, {-1, 2}}, 1};
    std::vector<float> consts{0.0f, 1.0f, 64.0f, 0.0f};
    std::vector<UnitSpec> units;
    std::string message;
    SECTION("a negative slot") {
        consts[3] = -1.0f;
        units = {localBuf, {"Out", kControl, {{-1, 0}, {0, 0}}, 0}};
        message = "LocalBuf: bufnum -1 out of range";
    }
    SECTION("a slot past the synth's") {
        consts[3] = 1.0f;
        units = {localBuf, {"Out", kControl, {{-1, 0}, {0, 0}}, 0}};
        message = "LocalBuf: bufnum 1 out of range";
    }
    SECTION("a slot another LocalBuf has filled") {
        units = {localBuf, localBuf, {"Out", kControl, {{-1, 0}, {1, 0}}, 0}};
        message = "LocalBuf: buffer 0 already allocated";
    }
    REQUIRE(loads(fx, graphDefV3("taken", consts, units, 0, 1.f, Locals{1})));
    startNode(fx, "taken");
    fx.pumpBlock(2);
    CHECK(controlBus(fx, 0) == -1.0f);
    CHECK(printed(fx, message));
    freeNode(fx);
    poolStillSound(fx);
}

TEST_CASE("Local buffers: a LocalBuf in a version 2 def makes none and says to make the def again", "[local]") {
    EngineFixture fx;
    // As SuperCollider before 3.15 wrote it: MaxLocalBufs(1), then
    // LocalBuf(1 channel, 64 frames) with no slot input.
    REQUIRE(loads(fx, graphDef("old_localbuf", {1.0f, 64.0f, 0.0f},
                               {{"MaxLocalBufs", kScalar, {{-1, 0}}, 1},
                                {"LocalBuf", kScalar, {{-1, 0}, {-1, 1}}, 1},
                                {"Out", kControl, {{-1, 2}, {1, 0}}, 0}})));
    startNode(fx, "old_localbuf");
    fx.pumpBlock(2);
    CHECK(controlBus(fx, 0) == -1.0f);
    CHECK(printed(fx, "MaxLocalBufs UGen has been removed"));
    CHECK(printed(fx, "LocalBuf: Synth without local buffers"));
    freeNode(fx);
    stillRunning(fx);
}

TEST_CASE("Local buffers: a LocalBuf with no slot input in a version 3 def makes none", "[local]") {
    EngineFixture fx;
    REQUIRE(loads(fx, graphDefV3("two_inputs", {1.0f, 64.0f, 0.0f},
                                 {{"LocalBuf", kScalar, {{-1, 0}, {-1, 1}}, 1},
                                  {"Out", kControl, {{-1, 2}, {0, 0}}, 0}},
                                 0, 1.f, Locals{1})));
    startNode(fx, "two_inputs");
    fx.pumpBlock(2);
    CHECK(controlBus(fx, 0) == -1.0f);
    CHECK(printed(fx, "LocalBuf: need at least 3 inputs"));
    freeNode(fx);
}

TEST_CASE("Local buses: what LocalOut writes, LocalIn reads the next block", "[local]") {
    EngineFixture fx;
    // LocalIn (default 0.25) to control bus 0, and LocalOut writing 0.5.
    std::vector<UnitSpec> units;
    Locals locals;
    SECTION("control rate") {
        units = {{"LocalIn", kControl, {{-1, 0}}, 1},
                 {"Out", kControl, {{-1, 2}, {0, 0}}, 0},
                 {"LocalOut", kControl, {{-1, 1}}, 0}};
        locals.controlChannels = 1;
    }
    SECTION("audio rate") {
        units = {{"LocalIn", kAudio, {{-1, 0}}, 1},
                 {"A2K", kControl, {{0, 0}}, 1},
                 {"Out", kControl, {{-1, 2}, {1, 0}}, 0},
                 {"DC", kAudio, {{-1, 1}}, 1},
                 {"LocalOut", kAudio, {{3, 0}}, 0}};
        locals.audioChannels = 1;
    }
    REQUIRE(loads(fx, graphDefV3("feedback", {0.25f, 0.5f, 0.0f}, units, 0, 1.f, locals)));
    startNode(fx, "feedback");
    fx.pumpBlock(4);
    CHECK(controlBus(fx, 0) == 0.5f);
    freeNode(fx);
    poolStillSound(fx);
}

TEST_CASE("Local buses: LocalIn with nothing written gives its default", "[local]") {
    EngineFixture fx;
    REQUIRE(loads(fx, graphDefV3("default", {0.25f, 0.0f},
                                 {{"LocalIn", kControl, {{-1, 0}}, 1},
                                  {"Out", kControl, {{-1, 1}, {0, 0}}, 0}},
                                 0, 1.f, Locals{0, 0, 1})));
    startNode(fx, "default");
    fx.pumpBlock(4);
    CHECK(controlBus(fx, 0) == 0.25f);
    freeNode(fx);
}

TEST_CASE("Local buses: LocalIn in a version 2 def gives 0 and says to make the def again", "[local]") {
    EngineFixture fx;
    REQUIRE(loads(fx, graphDef("old_feedback", {0.25f, 0.5f, 0.0f},
                               {{"LocalIn", kControl, {{-1, 0}}, 1},
                                {"Out", kControl, {{-1, 2}, {0, 0}}, 0},
                                {"LocalOut", kControl, {{-1, 1}}, 0}})));
    startNode(fx, "old_feedback");
    fx.pumpBlock(4);
    CHECK(controlBus(fx, 0) == 0.0f);
    CHECK(printed(fx, "LocalIn: Synth without local control buses"));
    CHECK(printed(fx, "LocalOut: Synth without local control buses"));
    freeNode(fx);
    stillRunning(fx);
}

TEST_CASE("Local buses: LocalIn with more channels than its synth has gives 0", "[local]") {
    EngineFixture fx;
    REQUIRE(loads(fx, graphDefV3("too_many", {0.25f, 0.0f},
                                 {{"LocalIn", kControl, {{-1, 0}, {-1, 0}}, 2},
                                  {"Out", kControl, {{-1, 1}, {0, 0}, {0, 1}}, 0}},
                                 0, 1.f, Locals{0, 0, 1})));
    startNode(fx, "too_many");
    fx.pumpBlock(4);
    CHECK(controlBus(fx, 0) == 0.0f);
    CHECK(printed(fx, "LocalIn: channel count (2) out of range"));
    freeNode(fx);
}

TEST_CASE("Local buses: an audio bus the pool cannot hold leaves the synth without one", "[local]") {
    EngineFixture fx;
    // 65536 channels of a block each: more than the real-time pool holds.
    REQUIRE(loads(fx, graphDefV3("huge_bus", {0.25f, 0.0f},
                                 {{"LocalIn", kAudio, {{-1, 0}}, 1},
                                  {"A2K", kControl, {{0, 0}}, 1},
                                  {"Out", kControl, {{-1, 1}, {1, 0}}, 0}},
                                 0, 1.f, Locals{0, 65536, 0})));
    startNode(fx, "huge_bus");
    fx.pumpBlock(4);
    CHECK(printed(fx, "could not allocate local audio bus"));
    CHECK(controlBus(fx, 0) == 0.0f);
    freeNode(fx);
    poolStillSound(fx);
}

// The synth's size is worked out from the counts in a size_t, which is 32 bits
// on wasm32: a count large enough wrapped it, and the synth was built past the
// end of its own memory. 65536 is far more than a SynthDef makes.
TEST_CASE("Local buffers and buses: a def giving more than 65536 of any, or fewer than none, is refused",
          "[local][security]") {
    EngineFixture fx;
    for (const int32_t count : {65537, -1, std::numeric_limits<int32_t>::max(), std::numeric_limits<int32_t>::min()}) {
        INFO("count " << count);
        CHECK_FALSE(loads(fx, graphDefV3("counts", {0.0f}, {{"DC", kControl, {{-1, 0}}, 1}}, 0, 1.f, Locals{count})));
        CHECK_FALSE(loads(fx, graphDefV3("counts", {0.0f}, {{"DC", kControl, {{-1, 0}}, 1}}, 0, 1.f, Locals{0, count})));
        CHECK_FALSE(loads(fx, graphDefV3("counts", {0.0f}, {{"DC", kControl, {{-1, 0}}, 1}}, 0, 1.f, Locals{0, 0, count})));
    }
    CHECK(loads(fx, graphDefV3("counts", {0.0f}, {{"DC", kControl, {{-1, 0}}, 1}}, 0, 1.f, Locals{65536, 65536, 65536})));
    stillRunning(fx);
}
