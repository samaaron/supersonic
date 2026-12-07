/*
 * test_notifications_dropped.cpp — node notifications scsynth has no room to queue in a block.
 *
 * scsynth queues /n_go, /n_end, /n_on, /n_off, /n_move, /supersonic/node/refused and /tr as it makes them, and
 * sends the contents of each queue at the end of the block (EngineCore_FlushNotifications). The queue for the node
 * notifications holds SC_NODE_ENDS_FIFO_SIZE - 1 of them, and the queue for /tr holds as many. One more than that
 * in a block is dropped. The engine counts each one dropped and logs a line, a second of audio apart at most,
 * giving the drops since the last line and the drops since boot (dsp_process, scsynth_dsp.cpp).
 *
 * The engine is the fixture's default: no device, and the test thread renders every block and runs every control
 * pass. A message sent before a block is run by that block, and the replies that block wrote are delivered before
 * pumpBlock returns.
 */
#include <catch2/catch_test_macros.hpp>

#include "EngineFixture.h"
#include "OscTestUtils.h"
#include "scsynth_config.h"

#include <string>
#include <vector>

namespace {

constexpr int kHeld = SC_NODE_ENDS_FIFO_SIZE - 1;   // the notifications one block can queue

// /n_run for one group with `pairs` (node, flag) pairs, the flag 0, 1, 0, 1 and so on. The group is running before
// the message, so every pair changes it, and each change is one /n_off or one /n_on.
osc_test::Packet toggles(int32_t group, int pairs) {
    osc_test::Builder b;
    auto& s = b.begin("/n_run");
    for (int i = 0; i < pairs; ++i) s << group << int32_t{i % 2};
    return b.end();
}

size_t count(EngineFixture& fx, const char* address) {
    size_t n = 0;
    for (const auto& r : fx.allReplies()) if (r.address == address) ++n;
    return n;
}

std::vector<std::string> linesWith(EngineFixture& fx, const std::string& text) {
    std::vector<std::string> found;
    for (const auto& line : fx.debugMessages()) if (line.find(text) != std::string::npos) found.push_back(line);
    return found;
}

std::string line(int dropped, int sinceStart) {
    return "ERROR: " + std::to_string(dropped) + " node notifications dropped: more than " + std::to_string(kHeld)
         + " in one block (" + std::to_string(sinceStart) + " since start)";
}

} // namespace

TEST_CASE("notifications dropped: the node notifications a block has no room to queue are dropped, counted and "
          "logged a second apart at most, each line giving how many", "[notify][dropped]") {
    EngineFixture fx;
    REQUIRE(fx.testIsTheHost());
    fx.send(osc_test::message("/notify", int32_t{1}));
    OscReply done;
    REQUIRE(fx.waitForReply("/done", done));
    fx.send(osc_test::message("/g_new", int32_t{3100}, int32_t{0}, int32_t{0}));
    OscReply go;
    REQUIRE(fx.waitForReply("/n_go", go));
    fx.clearReplies();
    fx.clearDebugMessages();

    // 77 more changes of state in one block than the queue holds: the queue's worth are sent and 77 are dropped.
    fx.send(toggles(3100, kHeld + 77));
    fx.pumpBlock();
    CHECK(count(fx, "/n_off") + count(fx, "/n_on") == static_cast<size_t>(kHeld));

    // The same again in the next block: 77 more dropped, in the same second of audio as the first line.
    fx.send(toggles(3100, kHeld + 77));
    fx.pumpBlock();
    CHECK(count(fx, "/n_off") + count(fx, "/n_on") == static_cast<size_t>(2 * kHeld));

    // A second of audio later the second 77 have a line too, and there is no third.
    fx.pumpBlock(fx.blocksOfAudio(1100));
    fx.pumpBlock(fx.blocksOfAudio(2500));
    const auto lines = linesWith(fx, "node notifications dropped");
    INFO(fx.debugMessagesDump());
    REQUIRE(lines.size() == 2);
    CHECK(lines[0].find(line(77, 77)) != std::string::npos);
    CHECK(lines[1].find(line(77, 154)) != std::string::npos);

    fx.send(osc_test::message("/n_free", int32_t{3100}));
    fx.pumpBlock(2);
}
