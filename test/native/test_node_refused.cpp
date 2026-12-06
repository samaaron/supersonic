/*
 * test_node_refused.cpp — /supersonic/node/refused: a node the engine did not make.
 *
 * A client that has sent /notify is sent /n_go when a node starts and /n_end when it ends. A command that makes a
 * node can be refused: the id is already in use, the synthdef or the target is not there, there is no memory for
 * it. scsynth answers the sender with /fail, which names the command and the reason and not the node. A client
 * that waits for a node's /n_end would then wait for ever, so the engine also sends every /notify client
 *
 *     /supersonic/node/refused <node id> <command> <reason>
 *
 * through the queue /n_go and /n_end go through, in the block that refused the command. /fail is as scsynth sends
 * it. A node requested with id -1 (the engine picks the id) has no id a client knows, and gets no message.
 */
#include <catch2/catch_test_macros.hpp>

#include "EngineFixture.h"
#include "OscTestUtils.h"
#include "clockwork_arena.h"
#include "clockwork_client.h"
#include "lanes/lanes.h"

#include <cstring>
#include <string>
#include <vector>

namespace {

constexpr const char* kRefused = "/supersonic/node/refused";

// /s_new <synthdef> <id> at the head of the root group
osc_test::Packet sNew(const char* def, int32_t id, int32_t target = 0) {
    osc_test::Builder b;
    b.begin("/s_new") << def << id << int32_t{0} << target;
    return b.end();
}

std::vector<OscReply> all(EngineFixture& fx, const char* address) {
    std::vector<OscReply> found;
    for (const auto& r : fx.allReplies()) if (r.address == address) found.push_back(r);
    return found;
}

// An engine with /notify sent and sonic-pi-beep loaded, its replies so far cleared.
void notified(EngineFixture& fx) {
    REQUIRE(fx.loadSynthDef("sonic-pi-beep"));
    fx.send(osc_test::message("/notify", int32_t{1}));
    OscReply done;
    REQUIRE(fx.waitForReply("/done", done));
    fx.clearReplies();
}

// The one refusal among the replies: its node id, command and reason.
struct Refusal { int32_t id; std::string command, reason; };
Refusal theRefusal(EngineFixture& fx) {
    OscReply r;
    REQUIRE(fx.waitForReply(kRefused, r));
    const auto p = r.parsed();
    REQUIRE(p.argCount() == 3);
    CHECK(r.token == 0u);   // a notification answers no message
    return { p.argInt(0), p.argString(1), p.argString(2) };
}

} // namespace

TEST_CASE("node refused: a second /s_new with an id in use is refused by its id, and /fail is as scsynth sends it",
          "[notify][refused]") {
    EngineFixture fx;
    notified(fx);
    fx.send(sNew("sonic-pi-beep", 3000));
    OscReply go;
    REQUIRE(fx.waitForReply("/n_go", go));
    fx.clearReplies();

    fx.send(sNew("sonic-pi-beep", 3000));
    const Refusal refused = theRefusal(fx);
    CHECK(refused.id == 3000);
    CHECK(refused.command == "/s_new");
    CHECK(refused.reason == "duplicate node ID");

    // /fail: the command and the reason, and nothing more
    OscReply fail;
    REQUIRE(fx.waitForReply("/fail", fail));
    const auto f = fail.parsed();
    REQUIRE(f.argCount() == 2);
    CHECK(f.argString(0) == "/s_new");
    CHECK(f.argString(1) == refused.reason);
    CHECK(all(fx, "/n_go").empty());   // no second node started

    fx.send(osc_test::message("/n_free", int32_t{3000}));
}

TEST_CASE("node refused: an unknown synthdef and a missing group each refuse the node the command named",
          "[notify][refused]") {
    EngineFixture fx;
    notified(fx);

    fx.send(sNew("no-such-synthdef", 3001));
    Refusal refused = theRefusal(fx);
    CHECK(refused.id == 3001);
    CHECK(refused.command == "/s_new");
    CHECK(refused.reason == "SynthDef not found");
    fx.clearReplies();

    fx.send(sNew("sonic-pi-beep", 3002, /*target*/ 9999));
    refused = theRefusal(fx);
    CHECK(refused.id == 3002);
    CHECK(refused.command == "/s_new");
    CHECK(refused.reason == "Group 9999 not found");
}

TEST_CASE("node refused: /g_new names the group it could not make, and the groups before it in the message are made",
          "[notify][refused]") {
    EngineFixture fx;
    notified(fx);
    fx.send(osc_test::message("/g_new", int32_t{3010}, int32_t{0}, int32_t{0}));
    OscReply go;
    REQUIRE(fx.waitForReply("/n_go", go));
    fx.clearReplies();

    // three groups in one message: the second has an id in use, and scsynth stops there
    osc_test::Builder three;
    three.begin("/g_new") << int32_t{3011} << int32_t{0} << int32_t{0}
                          << int32_t{3010} << int32_t{0} << int32_t{0}
                          << int32_t{3012} << int32_t{0} << int32_t{0};
    fx.send(three.end());
    const Refusal refused = theRefusal(fx);
    CHECK(refused.id == 3010);
    CHECK(refused.command == "/g_new");
    CHECK(refused.reason == "duplicate node ID");
    const auto started = all(fx, "/n_go");
    REQUIRE(started.size() == 1);
    CHECK(started[0].parsed().argInt(0) == 3011);
    fx.pumpBlock(8);
    CHECK(all(fx, kRefused).empty());   // the one refusal was taken above: the third group gets none
}

TEST_CASE("node refused: a client that has not sent /notify is sent /fail and no refusal",
          "[notify][refused]") {
    EngineFixture fx;
    REQUIRE(fx.loadSynthDef("sonic-pi-beep"));
    fx.clearReplies();
    fx.send(sNew("no-such-synthdef", 3020));
    OscReply fail;
    REQUIRE(fx.waitForReply("/fail", fail));
    fx.pumpBlock(8);
    CHECK(all(fx, kRefused).empty());
}

TEST_CASE("node refused: a node requested with id -1 has no id to name, and gets no refusal",
          "[notify][refused]") {
    EngineFixture fx;
    notified(fx);
    fx.send(sNew("no-such-synthdef", -1));
    OscReply fail;
    REQUIRE(fx.waitForReply("/fail", fail));
    fx.pumpBlock(8);
    CHECK(all(fx, kRefused).empty());
}

TEST_CASE("node refused: the refusal has the time of the block that refused the command, as its /fail has",
          "[notify][refused]") {
    EngineFixture fx;
    notified(fx);
    // A tap reads the replies where they lie, each with the engine's time when it wrote it.
    ClockworkCore* core = fx.engine().core();
    ClockworkStatus st = CLOCKWORK_E_ARG;
    ClockworkClient* client = clockwork_client_open_memory(clockwork_lanes_base(core), clockwork_arena_header(core)->arena_bytes, &st);
    REQUIRE(st == CLOCKWORK_OK);
    fx.pumpBlock(4);
    ClockworkClientTap* tap = clockwork_client_tap_open(client, CLOCKWORK_REGION_EGRESS, &st);
    REQUIRE(st == CLOCKWORK_OK);

    const uint64_t before = clockwork_block_time(core).ntp;
    fx.send(sNew("no-such-synthdef", 3030));
    uint64_t refusedAt = 0, failedAt = 0;
    ClockworkClientMessage messages[32];
    for (int turn = 0; turn < 400 && !(refusedAt && failedAt); ++turn) {
        fx.pumpBlock();
        const uint32_t n = clockwork_client_tap_poll(tap, messages, 32);
        for (uint32_t i = 0; i < n; ++i) {
            const std::string address = osc_test::parseAddress(messages[i].bytes, messages[i].length);
            if (address == kRefused) refusedAt = messages[i].ntp;
            if (address == "/fail") failedAt = messages[i].ntp;
        }
    }
    const uint64_t after = clockwork_block_time(core).ntp;
    clockwork_client_tap_close(tap);
    clockwork_client_close(client);
    REQUIRE(refusedAt != 0u);
    CHECK(refusedAt == failedAt);
    CHECK(refusedAt > before);
    CHECK(refusedAt <= after);
}
