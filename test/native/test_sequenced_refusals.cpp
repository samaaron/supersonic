// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Sam Aaron
/*
 * test_sequenced_refusals.cpp - sequenced commands whose Init returns early.
 *
 * CallSequencedCommand builds a command in memory from the real-time pool,
 * calls Init, and calls Delete if Init returns an error. That memory still holds
 * whatever was there before. The destructor runs on a command Init may not have
 * finished, so every pointer it frees needs a value before Init runs.
 */
#include "SynthDefBytes.h"
#include "GuestWorld.h"   // the engine's World, whose pool holds the commands

#include "SC_Prototypes.h"   // World_Alloc
#include "SC_SequencedCommand.h"

#include <catch2/catch_template_test_macros.hpp>

#include <cstring>
#include <new>
#include <string>
#include <vector>

using namespace synthdef_bytes;

// AudioQuitCmd has no arguments to refuse and nothing to free. LoadSynthDefCmd
// and LoadSynthDefDirCmd are not built into the engine: it does not read files.
TEMPLATE_TEST_CASE("Sequenced commands: Delete after an Init with no arguments frees only what Init allocated",
                   "[osc][security]", BufAllocCmd, BufAllocReadCmd, BufAllocReadChannelCmd, BufCloseCmd, BufFreeCmd,
                   BufGenCmd, BufReadCmd, BufReadChannelCmd, BufWriteCmd, BufZeroCmd, NotifyCmd, RecvSynthDefCmd,
                   SendReplyCmd, SyncCmd) {
    EngineFixture fx;
    World* world = guestWorld(fx);
    void* space = World_Alloc(world, sizeof(TestType));
    REQUIRE(space);
    std::memset(space, 0xBE, sizeof(TestType));
    auto* cmd = new (space) TestType(world, nullptr);
    const char noArguments[4] = {};
    (void)cmd->Init(noArguments, 0);
    cmd->Delete();
    stillRunning(fx);
}

TEST_CASE("Sequenced commands: /b_write refused before it reads a filename leaves the engine running",
          "[osc][security]") {
    EngineFixture fx;
    // The first command leaves its filename pointer in freed memory, where the
    // next command of the same size lands.
    osc_test::Builder named;
    named.begin("/b_write") << 0 << "gone.wav";
    fx.send(named.end());
    fx.pumpBlock(2);
    fx.send(osc_test::message("/b_write"));
    fx.send(osc_test::message("/b_write", 0));
    fx.send(osc_test::message("/b_write", 99999));
    fx.pumpBlock(2);
    stillRunning(fx);
}

// The engine's real-time pool: the bytes free, from /rtMemoryStatus.
static int32_t poolBytesFree(EngineFixture& fx) {
    fx.clearReplies();
    fx.send(osc_test::message("/rtMemoryStatus"));
    OscReply r;
    REQUIRE(fx.waitForReply("/rtMemoryStatus.reply", r));
    return r.parsed().argInt(0);
}

TEST_CASE("Sequenced commands: /d_recv with no data gives its command back to the pool", "[osc][security]") {
    EngineFixture fx;
    const auto bareRecv = [&](int times) {
        for (int i = 0; i < times; ++i) {
            fx.send(osc_test::message("/d_recv"));
            fx.pumpBlock(1);
        }
    };
    bareRecv(1);   // anything the first refusal sets up stays set up
    const int32_t before = poolBytesFree(fx);
    bareRecv(200);
    CHECK(poolBytesFree(fx) == before);
    stillRunning(fx);
}

// /b_readChannel and /b_allocReadChannel end with the channels to read, an
// integer each. This is one with `tagged` channels in its type tags and the
// data of only `held` of them.
static osc_test::Packet channelsCutShort(const std::string& verb, int tagged, int held) {
    osc_test::Builder b;
    auto& args = b.begin(verb.c_str());
    args << int32_t(0) << "a.wav" << int32_t(0) << int32_t(-1);
    if (verb == "/b_readChannel")
        args << int32_t(0) << int32_t(0);
    for (int32_t c = 0; c < tagged; ++c)
        args << c;
    osc_test::Packet p = b.end();
    p.data.resize(p.data.size() - 4 * size_t(tagged - held));
    return p;
}

// The engine reads no files, so a channel read that gets as far as the file is
// refused there. That refusal shows the command read its arguments and went on.
static void refusedAtTheFile(EngineFixture& fx, const std::string& verb, const osc_test::Packet& p) {
    INFO(verb);
    fx.clearReplies();
    fx.send(p);
    OscReply r;
    REQUIRE(fx.waitForReply("/fail", r));
    CHECK(r.parsed().argString(0) == verb);
    CHECK(r.parsed().argString(1).find("does not read files") != std::string::npos);
}

// Type tags that promise more channels than the message holds promise nothing:
// the command reads the channels the message holds and goes on, and the pool
// has what it had.
TEST_CASE("Sequenced commands: channels the type tags promise but the message does not hold are not read",
          "[osc][security]") {
    EngineFixture fx;
    for (const std::string verb : { "/b_readChannel", "/b_allocReadChannel" }) {
        refusedAtTheFile(fx, verb, channelsCutShort(verb, 4, 4));   // anything the first refusal sets up stays set up
        const int32_t before = poolBytesFree(fx);
        for (const int held : { 3, 1, 0 })
            refusedAtTheFile(fx, verb, channelsCutShort(verb, 4, held));
        CHECK(poolBytesFree(fx) == before);
    }
    stillRunning(fx);
}

// The list of channels grows as it is read. When the pool cannot hold it the
// command is refused, and the command and the channels read so far go back to
// the pool.
TEST_CASE("Sequenced commands: a channel list the pool cannot hold is refused and gives back what it took",
          "[osc][security]") {
    EngineFixture fx;
    World* world = guestWorld(fx);
    for (const std::string verb : { "/b_readChannel", "/b_allocReadChannel" }) {
        INFO(verb);
        refusedAtTheFile(fx, verb, channelsCutShort(verb, 4, 4));
        const int32_t before = poolBytesFree(fx);

        // Take the pool until no block of 4096 bytes is left: room for the
        // command and its filename, not for 4000 channels (16000 bytes).
        std::vector<void*> taken;
        for (size_t size = size_t(1) << 22; size >= 4096; size /= 2)
            while (void* p = World_Alloc(world, size))
                taken.push_back(p);
        REQUIRE(!taken.empty());

        fx.clearReplies();
        fx.send(channelsCutShort(verb, 4000, 4000));
        OscReply r;
        REQUIRE(fx.waitForReply("/fail", r));
        CHECK(r.parsed().argString(0) == verb);
        CHECK(r.parsed().argString(1).find("does not read files") == std::string::npos);

        for (void* p : taken)
            World_Free(world, p);
        CHECK(poolBytesFree(fx) == before);
    }
    stillRunning(fx);
}
