// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Sam Aaron
/*
 * test_versioned_structs.cpp - the structs of the plugin interface say how
 * big they are (upstream PR #7864, SuperCollider 3.15).
 *
 * mStructSize reaches to the end of the last member the server fills in, so a
 * UGen can ask whether a later one is there (SC_IMPLEMENTS_FIELD). It is part
 * of a buffer that commands copy and clear whole, so it has to outlive them.
 */
#include "SynthDefBytes.h"
#include "GuestWorld.h"

#include "SC_APIVersion.h"
#include "SC_Graph.h"
#include "SC_InterfaceTable.h"
#include "SC_Prototypes.h"
#include "SC_World.h"

using namespace synthdef_bytes;

namespace {

constexpr int8_t kScalar = 0;
constexpr int32_t kNode = 2150;
constexpr size_t kSndBufSize = SC_IMPLEMENTED_STRUCT_SIZE(SndBuf, sndfile);

void checkBuffer(EngineFixture& fx, uint32 bufnum) {
    CHECK(World_GetBuf(guestWorld(fx), bufnum)->mStructSize == kSndBufSize);
    CHECK(World_GetNRTBuf(guestWorld(fx), bufnum)->mStructSize == kSndBufSize);
}

} // namespace

TEST_CASE("Versioned structs: the World and its interface table say their size and version", "[structs]") {
    EngineFixture fx;
    const World* world = guestWorld(fx);
    CHECK(world->mStructSize == SC_IMPLEMENTED_STRUCT_SIZE(World, mMissingOutput));
    CHECK(world->ft->mStructSize == SC_IMPLEMENTED_STRUCT_SIZE(InterfaceTable, mWorld));
    CHECK(world->ft->mApiVersion == SC_API_VERSION);
    CHECK(world->ft->mWorld == world);
}

TEST_CASE("Versioned structs: a buffer keeps its size when it is allocated, zeroed and freed", "[structs]") {
    EngineFixture fx;
    const uint32 last = guestWorld(fx)->mNumSndBufs - 1;
    checkBuffer(fx, 0);
    checkBuffer(fx, last);
    OscReply done;
    for (const char* command : {"/b_alloc", "/b_zero", "/b_free"}) {
        INFO(command);
        fx.clearReplies();
        if (std::string(command) == "/b_alloc") fx.send(osc_test::message(command, 1, 64, 2));
        else fx.send(osc_test::message(command, 1));
        REQUIRE(fx.waitForReply("/done", done));
        checkBuffer(fx, 1);
    }
}

TEST_CASE("Versioned structs: a synth, its units and its local buffers say their size", "[structs]") {
    EngineFixture fx;
    REQUIRE(loads(fx, graphDefV3("structs", {0.0f, 1.0f, 64.0f},
                                 {{"LocalBuf", kScalar, {{-1, 0}, {-1, 1}, {-1, 2}}, 1}}, 0, 1.f, Locals{2})));
    osc_test::Builder b;
    b.begin("/s_new") << "structs" << kNode << 0 << 0;
    fx.send(b.end());
    fx.pumpBlock(2);
    const Graph* graph = World_GetGraph(guestWorld(fx), kNode);
    REQUIRE(graph != nullptr);
    CHECK(graph->mStructSize == SC_IMPLEMENTED_STRUCT_SIZE(Graph, mPrivate));
    REQUIRE(graph->mNumUnits == 1u);
    CHECK(graph->mUnits[0]->mStructSize == SC_IMPLEMENTED_STRUCT_SIZE(Unit, mBufLength));
    REQUIRE(graph->mNumLocalSndBufs == 2u);
    CHECK(graph->mLocalSndBufs[0].mStructSize == kSndBufSize);   // the one LocalBuf filled in
    CHECK(graph->mLocalSndBufs[1].mStructSize == kSndBufSize);
}
