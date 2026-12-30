// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Sam Aaron
/*
 * test_ugen_correctness.cpp - what single units play, sample by sample, where
 * scsynth's own code plays something else: docs/UPSTREAM_SYNC_GUIDE.md lists
 * each under "Fixes to upstream code that upstream does not have".
 * Found by FaustCollision (github.com/vanderaalle/faustcollision,
 * docs/issues), whose numbers the cases carry.
 */
#include "GuestWorld.h"
#include "SynthDefBytes.h"

#include "SC_InlineBinaryOp.h"
#include "SC_World.h"

#include <catch2/catch_approx.hpp>

#include <algorithm>
#include <cmath>
#include <set>
#include <string>
#include <variant>

using namespace synthdef_bytes;
using Catch::Approx;

namespace {

constexpr int8_t kScalar = 0;
constexpr int8_t kControl = 1;
constexpr int8_t kAudio = 2;
constexpr int8_t kDemand = 3;
constexpr int kBlock = 128;
constexpr double kRate = 48000.0;
// MSVC only defines M_PI behind _USE_MATH_DEFINES.
constexpr double kPi = 3.14159265358979323846;

enum Op : int16_t { kSub = 1, kMul = 2, kGreater = 9, kScaleNeg = 41, kRrand = 47 };

using In = std::pair<int32_t, int32_t>;

// A graph built a unit at a time. A number becomes a constant.
class Graph {
public:
    struct Arg {
        Arg(double v) : constant(true), value(static_cast<float>(v)) {}
        Arg(In v) : constant(false), in(v) {}
        bool constant;
        float value = 0.f;
        In in{0, 0};
    };
    In add(const char* ugen, int8_t rate, const std::vector<Arg>& args, int32_t outputs = 1, int16_t special = 0) {
        std::vector<In> inputs;
        for (const Arg& a : args) {
            if (!a.constant) { inputs.push_back(a.in); continue; }
            mConstants.push_back(a.value);
            inputs.emplace_back(-1, static_cast<int32_t>(mConstants.size()) - 1);
        }
        mUnits.push_back({ugen, rate, inputs, outputs, special});
        return {static_cast<int32_t>(mUnits.size()) - 1, 0};
    }
    In op(Op which, int8_t rate, Arg a, Arg b) { return add("BinaryOpUGen", rate, {a, b}, 1, which); }
    In dc(double v) { return add("DC", kAudio, {v}); }
    // 0 before sample `at` of the synth, 1 from it on.
    In stepAt(int at) {
        const In line = add("Line", kAudio, {0.0, 1000.0, 1000.0 / kRate * 1000.0, 0.0});
        return op(kGreater, kAudio, line, (at - 0.5) / 1000.0);
    }
    // 1 in control blocks [from, to), 0 in the others.
    In blocks(int from, int to) {
        const In line = add("Line", kControl, {0.0, 1000.0, 1000.0 * kBlock / kRate, 0.0});
        const In a = op(kGreater, kControl, line, from - 0.5);
        return op(kSub, kControl, a, op(kGreater, kControl, line, to - 0.5));
    }
    std::vector<uint8_t> def(const char* name, Locals locals = {}, int32_t blockSize = 0) const {
        return graphDefV3(name, mConstants, mUnits, blockSize, 1.f, locals);
    }
private:
    std::vector<float> mConstants;
    std::vector<UnitSpec> mUnits;
};

using Samples = std::vector<float>;

// Through the device path from the start: a synth made as the fixture changes to it plays a few blocks late.
void startCapture(EngineFixture& fx) {
    fx.captureOutput();
    fx.pumpBlock(8);
}

Samples playDef(EngineFixture& fx, const std::vector<uint8_t>& def, int numBlocks) {
    startCapture(fx);
    REQUIRE(loads(fx, def));
    osc_test::Builder b;
    b.begin("/s_new") << "t" << 1000 << 0 << 0;
    fx.clearCapture();
    fx.send(b.end());
    fx.pumpBlock(static_cast<uint32_t>(numBlocks));
    Samples out = fx.captured(0);
    fx.send(osc_test::message("/n_free", 1000));
    fx.pumpBlock(2);
    return out;
}

// By reference: a caller's `what` is often a unit it adds in the same call.
Samples play(EngineFixture& fx, const Graph& graph, In what, int numBlocks, Locals locals = {}) {
    Graph g = graph;
    g.add("Out", kAudio, {0.0, what}, 0);
    return playDef(fx, g.def("t", locals), numBlocks);
}

Samples playKr(EngineFixture& fx, const Graph& graph, In what, int numBlocks) {
    Graph g = graph;
    const In up = g.add("K2A", kAudio, {what});
    return play(fx, g, up, numBlocks);
}

float peak(const Samples& s) {
    float p = 0.f;
    for (const float v : s) {
        if (!std::isfinite(v)) return INFINITY;
        p = std::max(p, std::abs(v));
    }
    return p;
}

double furthestApart(const Samples& a, const Samples& b, size_t from = 0) {
    REQUIRE(a.size() == b.size());
    REQUIRE(a.size() > from);
    double d = 0;
    for (size_t i = from; i < a.size(); ++i) {
        if (!std::isfinite(a[i]) || !std::isfinite(b[i])) return INFINITY;
        d = std::max(d, std::abs(double(a[i]) - double(b[i])));
    }
    return d;
}

int changes(const Samples& s) {
    int n = 0;
    for (size_t i = 1; i < s.size(); ++i) n += s[i] != s[i - 1];
    return n;
}

} // namespace

TEST_CASE("01: rrand of audio-rate signals stays between them", "[ugen_correctness]") {
    EngineFixture fx;
    for (const int form : {0, 1, 2, 3, 4}) {
        INFO("form " << form);
        Graph g;
        const In lo = g.dc(2.0), hi = g.dc(3.0);
        const In klo = g.add("DC", kControl, {2.0}), khi = g.add("DC", kControl, {3.0});
        const In r = form == 0 ? g.op(kRrand, kAudio, lo, hi)
            : form == 1 ? g.op(kRrand, kAudio, lo, 3.0)
            : form == 2 ? g.op(kRrand, kAudio, 2.0, hi)
            : form == 3 ? g.op(kRrand, kAudio, lo, khi)
                        : g.op(kRrand, kAudio, klo, hi);
        const Samples s = play(fx, g, r, 40);
        const auto [least, most] = std::minmax_element(s.begin(), s.end());
        CHECK(*least >= 2.f);
        CHECK(*most <= 3.f);
        CHECK(*most - *least > 0.9f);
    }
}

TEST_CASE("03: scaleneg scales a negative number, whatever its type", "[ugen_correctness]") {
    CHECK(sc_scaleneg(-2.0f, 0.5f) == -1.0f);
    CHECK(sc_scaleneg(-2.0, 0.5) == -1.0);
    CHECK(sc_scaleneg(2.0f, 0.5f) == 2.0f);
    CHECK(sc_scaleneg(2.0, 0.5) == 2.0);
}

TEST_CASE("04: APF passes every frequency at the same level", "[ugen_correctness]") {
    EngineFixture fx;
    // An impulse some blocks in, past the sample the constructor plays.
    constexpr int kAt = 300;
    Graph g;
    const In step = g.stepAt(kAt);
    const In impulse = g.op(kSub, kAudio, step, g.stepAt(kAt + 1));
    const Samples s = play(fx, g, g.add("APF", kAudio, {impulse, 1000.0, 0.95}), 24);
    for (const double freq : {100.0, 1000.0, 5000.0, 12000.0}) {
        double re = 0, im = 0;
        for (size_t i = kAt; i < s.size(); ++i) {
            const double w = 2 * kPi * freq * double(i - kAt) / kRate;
            re += s[i] * std::cos(w);
            im += s[i] * std::sin(w);
        }
        INFO(freq << " Hz");
        CHECK(std::hypot(re, im) == Approx(1.0).margin(1e-3));
    }
    // and it is a filter, not a wire
    CHECK(std::abs(s[kAt] - 1.f) > 0.05f);
}

TEST_CASE("05: AllpassC plays its direct path while its delay fills, as AllpassL does", "[ugen_correctness]") {
    EngineFixture fx;
    Samples s[2];
    int k = 0;
    for (const char* ugen : {"AllpassL", "AllpassC"}) {
        Graph g;
        const In in = g.add("SinOsc", kAudio, {300.0, 0.3});
        s[k++] = play(fx, g, g.add(ugen, kAudio, {in, 0.02, 0.02, 0.1}), 7);
    }
    CHECK(peak(s[0]) > 0.1f);
    CHECK(furthestApart(s[0], s[1]) < 1e-5);
}

TEST_CASE("06: a forced release from an audio-rate gate takes the time the gate asks for", "[ugen_correctness]") {
    EngineFixture fx;
    // Shapes: linear, exponential, sine, welch, curve, squared, cubed.
    for (const int shape : {1, 2, 3, 4, 5, 6, 7}) {
        INFO("shape " << shape);
        constexpr int kAt = 128 * 3 + 50, kRelease = 480;
        Graph g;
        // 1, then -1.01 from sample kAt: a release over 10 ms.
        const In gate = g.op(kSub, kAudio, 1.0, g.op(kMul, kAudio, g.stepAt(kAt), 2.01));
        const Samples s = play(fx, g, g.add("EnvGen", kAudio, {gate, 1.0, 0.0, 1.0, 0.0,
            0.1, 2.0, -99.0, -99.0,  1.0, 0.001, 1.0, 0.0,  0.1, 0.5, double(shape), -4.0}), 12);
        const float from = s[kAt - 1];
        CHECK(from > 0.5f);
        CHECK(std::abs(s[kAt] - from) < 0.02f);
        CHECK(s[kAt + kRelease / 2] < from - 0.01f);
        CHECK(s[kAt + kRelease / 2] > 0.1f);
        for (int i = kAt + 1; i < kAt + kRelease; ++i) REQUIRE(s[i] <= s[i - 1] + 1e-5f);
        CHECK(s[kAt + kRelease + 4] == Approx(0.1f).margin(1e-3));
        CHECK(s.back() == Approx(0.1f).margin(1e-3));
    }
}

TEST_CASE("07: LocalIn plays its default in the server's first block", "[ugen_correctness]") {
    for (const int8_t rate : {kAudio, kControl}) {
        INFO("rate " << int(rate));
        EngineFixture fx;
        Graph g;
        const In in = g.add("LocalIn", rate, {0.5});
        g.add("LocalOut", rate, {g.op(kMul, rate, in, 0.0)}, 0);
        const In out = rate == kAudio ? in : g.add("K2A", kAudio, {in});
        g.add("Out", kAudio, {0.0, out}, 0);
        REQUIRE(loads(fx, g.def("t", {0, 1, 1})));
        startCapture(fx);
        fx.clearCapture();
        osc_test::Builder b;
        b.begin("/s_new") << "t" << 1000 << 0 << 0;
        fx.send(b.end());
        guestWorld(fx)->mBufCounter = 0;
        fx.pumpBlock(1);
        CHECK(fx.captured(0).at(kBlock - 1) == 0.5f);
    }
}

TEST_CASE("08: Formant restarts its phases where the fundamental's overshoot puts them", "[ugen_correctness]") {
    EngineFixture fx;
    Graph g;
    const Samples s = play(fx, g, g.add("Formant", kAudio, {440.0, 1760.0, 880.0}), 40);
    // The unit's own arithmetic, in doubles: phases in cycles.
    double p1 = 0, p2 = 0, p3 = 0;
    const double f1 = 440.0 / kRate, f2 = 1760.0 / kRate, f3 = 880.0 / kRate;
    double furthest = 0;
    for (const float v : s) {
        double want = 0;
        if (p3 < 1.0) {
            want = (1.0 - std::cos(2 * kPi * p3)) * std::sin(2 * kPi * p2);
            p3 += f3;
        }
        p1 += f1; p2 += f2;
        if (p1 > 1.0) { p1 -= 1.0; p2 = p1 * f2 / f1; p3 = p1 * f3 / f1; }
        furthest = std::max(furthest, std::abs(want - v));
    }
    CHECK(furthest < 0.01);
}

TEST_CASE("08: Formant's fundamental dropped to 0 from above the sample rate divides by nothing", "[ugen_correctness]") {
    EngineFixture fx;
    Graph g;
    const In freq = g.op(kMul, kControl, g.blocks(0, 4), 70000.0);
    CHECK(peak(play(fx, g, g.add("Formant", kAudio, {freq, 1760.0, 880.0}), 8)) <= 2.01f);
}

TEST_CASE("09: an audio-rate unit holds a constant or control-rate first input for the block", "[ugen_correctness]") {
    EngineFixture fx;
    struct Case { const char* ugen; std::vector<Graph::Arg> rest; int outputs; };
    const std::vector<Case> cases = {
        {"Vibrato", {6.0, 0.02, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0}, 1},
        {"Vibrato", {6.0, 0.02, 0.004, 0.004, 0.0, 0.0, 0.0, 0.0}, 1},
        {"Wrap", {0.0, 0.2}, 1}, {"Fold", {0.0, 0.2}, 1}, {"Clip", {0.0, 0.2}, 1}, {"InRange", {0.0, 0.5}, 1},
        {"LinExp", {0.0, 1.0, 1.0, 10.0}, 1}, {"MantissaMask", {3.0}, 1},
        {"Ball", {10.0, 0.1, 0.01}, 1}, {"Spring", {1.0, 0.01}, 1}, {"Hilbert", {}, 2},
        // The same fault, in units the issues do not name.
        {"TBall", {10.0, 0.1, 0.01}, 1}, {"FreqShift", {100.0, 0.0}, 1}, {"Unwrap", {0.0, 0.2}, 1},
        {"ModDif", {0.0, 1.0}, 1}, {"Limiter", {0.2, 0.001}, 1}, {"Normalizer", {0.2, 0.001}, 1},
        {"Compander", {0.4, 0.1, 1.0, 0.5, 0.01, 0.1}, 1},
        {"Klank", {1.0, 0.0, 1.0, 300.0, 1.0, 0.1}, 1},
        {"Klank", {1.0, 0.0, 1.0, 300.0, 1.0, 0.1, 400.0, 1.0, 0.1, 500.0, 1.0, 0.1, 600.0, 1.0, 0.1, 700.0, 1.0, 0.1}, 1},
        {"DelayN", {0.005, 0.005}, 1}, {"DelayL", {0.005, 0.005}, 1}, {"DelayC", {0.005, 0.005}, 1},
        {"DelayN", {0.005, 0.0}, 1},
        {"CombN", {0.005, 0.005, 0.1}, 1}, {"CombL", {0.005, 0.005, 0.1}, 1}, {"CombC", {0.005, 0.005, 0.1}, 1},
        {"AllpassN", {0.005, 0.005, 0.1}, 1}, {"AllpassL", {0.005, 0.005, 0.1}, 1}, {"AllpassC", {0.005, 0.005, 0.1}, 1},
    };
    for (const Case& c : cases) {
        INFO(c.ugen);
        Samples s[3];
        for (int k = 0; k < 3; ++k) {
            Graph g;
            std::vector<Graph::Arg> args;
            if (k == 0) args.emplace_back(g.dc(0.3));
            else if (k == 1) args.emplace_back(0.3);
            else args.emplace_back(g.add("DC", kControl, {0.3}));
            args.insert(args.end(), c.rest.begin(), c.rest.end());
            s[k] = play(fx, g, g.add(c.ugen, kAudio, args, c.outputs), 12);
        }
        if (std::string(c.ugen) != "TBall") CHECK(peak(s[0]) > 0.f);   // a ball on a still floor makes no trigger
        CHECK(furthestApart(s[0], s[1]) < 1e-4);
        CHECK(furthestApart(s[0], s[2]) < 1e-4);
    }
}

TEST_CASE("Unwrap starts from its first input: a value inside the range plays as it is", "[ugen_correctness]") {
    EngineFixture fx;
    Graph g;
    // Over half the range from 0, so taken for a wrap if the sample before the first is 0.
    const Samples s = play(fx, g, g.add("Unwrap", kAudio, {g.dc(0.15), 0.0, 0.2}), 4);
    REQUIRE_FALSE(s.empty());
    for (const float v : s) REQUIRE(v == Approx(0.15f));
}

TEST_CASE("09: the delays in a buffer hold a constant or control-rate input", "[ugen_correctness]") {
    EngineFixture fx;
    for (const std::string ugen : {"BufDelayN", "BufDelayL", "BufDelayC", "BufCombN", "BufCombL", "BufCombC",
                                   "BufAllpassN", "BufAllpassL", "BufAllpassC", "DelTapWr"}) {
        INFO(ugen);
        Samples s[3];
        for (int k = 0; k < 3; ++k) {
            fx.send(osc_test::message("/b_alloc", 1, 1024, 1));   // silent again
            OscReply done;
            REQUIRE(fx.waitForReply("/done", done));
            Graph g;
            const Graph::Arg in = k == 0 ? Graph::Arg(g.dc(0.3)) : k == 1 ? Graph::Arg(0.3)
                                                                        : Graph::Arg(g.add("DC", kControl, {0.3}));
            In y;
            if (ugen == "DelTapWr") y = g.add("DelTapRd", kAudio, {1.0, g.add("DelTapWr", kAudio, {1.0, in}), 0.005, 1.0});
            else if (ugen.rfind("BufDelay", 0) == 0) y = g.add(ugen.c_str(), kAudio, {1.0, in, 0.005});
            else y = g.add(ugen.c_str(), kAudio, {1.0, in, 0.005, 0.1});
            s[k] = play(fx, g, y, 24);   // round the buffer more than once
        }
        CHECK(peak(s[0]) > 0.1f);
        CHECK(furthestApart(s[0], s[1]) < 1e-4);
        CHECK(furthestApart(s[0], s[2]) < 1e-4);
    }
}

TEST_CASE("09: Latch, Gate and InRect hold a constant or control-rate input", "[ugen_correctness]") {
    EngineFixture fx;
    for (const std::string ugen : {"Latch", "Gate", "Gate with a held trigger", "InRect"}) {
        INFO(ugen);
        Samples s[3];
        for (int k = 0; k < 3; ++k) {
            Graph g;
            const auto held = [&](double v) {
                return k == 0 ? Graph::Arg(g.dc(v)) : k == 1 ? Graph::Arg(v) : Graph::Arg(g.add("DC", kControl, {v}));
            };
            const Graph::Arg in = held(0.3), other = held(0.4);
            const In y = ugen == "InRect" ? g.add("InRect", kAudio, {in, other, 0.0, 0.0, 0.5, 0.5})
                : ugen == "Latch" ? g.add("Latch", kAudio, {in, g.stepAt(200)})
                : ugen == "Gate" ? g.add("Gate", kAudio, {in, g.stepAt(200)})
                                 : g.add("Gate", kAudio, {in, g.blocks(1, 3)});
            s[k] = play(fx, g, y, 5);
        }
        CHECK(peak(s[0]) > 0.f);
        CHECK(furthestApart(s[0], s[1]) == 0.0);
        CHECK(furthestApart(s[0], s[2]) == 0.0);
    }
}

TEST_CASE("09: the bounds of Wrap, Fold and Clip still move under a held input", "[ugen_correctness]") {
    EngineFixture fx;
    for (const char* ugen : {"Wrap", "Fold", "Clip"}) {
        for (const int which : {0, 1, 2}) {   // the low bound, the high, or both at audio rate
            INFO(ugen << " " << which);
            Samples s[2];
            for (int k = 0; k < 2; ++k) {
                Graph g;
                const In in = k ? g.add("DC", kControl, {0.9}) : g.dc(0.9);
                const Graph::Arg lo = which == 1 ? Graph::Arg(-0.5) : Graph::Arg(g.op(kMul, kAudio, g.stepAt(200), -0.5));
                const Graph::Arg hi = which == 0 ? Graph::Arg(0.5)
                    : Graph::Arg(g.op(kSub, kAudio, 0.5, g.op(kMul, kAudio, g.stepAt(300), 0.25)));
                s[k] = play(fx, g, g.add(ugen, kAudio, {in, lo, hi}), 5);
            }
            CHECK(furthestApart(s[0], s[1]) < 1e-5);
        }
    }
}

TEST_CASE("09: an audio-rate unit takes a control-rate trigger once", "[ugen_correctness]") {
    EngineFixture fx;
    // High for three blocks, then again for one: two triggers.
    const auto trigger = [](Graph& g) {
        const In once = g.blocks(4, 7), again = g.blocks(10, 11);
        return g.op(kSub, kControl, once, g.op(kMul, kControl, again, -1.0));
    };
    for (const char* ugen : {"TRand", "TIRand", "TExpRand"}) {
        INFO(ugen);
        Graph g;
        const In trig = trigger(g);
        const Samples s = play(fx, g, g.add(ugen, kAudio, {1.0, 1e6, trig}), 16);
        CHECK(changes(s) == 2);
    }
    for (const char* ugen : {"PulseDivider", "CoinGate"}) {
        INFO(ugen);
        Graph g;
        const In trig = trigger(g);
        const Samples s = std::string(ugen) == "CoinGate" ? play(fx, g, g.add(ugen, kAudio, {1.0, trig}), 16)
                                                          : play(fx, g, g.add(ugen, kAudio, {trig, 1.0, 0.0}), 16);
        CHECK(std::count(s.begin(), s.end(), 1.f) == 2);
        CHECK(std::count(s.begin(), s.end(), 0.f) == static_cast<long>(s.size()) - 2);
    }
    Graph g;
    const In trig = trigger(g);
    CHECK(changes(play(fx, g, g.add("ToggleFF", kAudio, {trig}), 16)) == 2);
}

TEST_CASE("09: TIRand and TExpRand choose once for a trigger held high, as TRand does", "[ugen_correctness]") {
    EngineFixture fx;
    for (const bool audioBounds : {false, true})
        for (const char* ugen : {"TRand", "TIRand", "TExpRand"}) {
            INFO(ugen << (audioBounds ? " with audio-rate bounds" : ""));
            Graph g;
            const Graph::Arg lo = audioBounds ? Graph::Arg(g.dc(1.0)) : Graph::Arg(1.0);
            const Graph::Arg hi = audioBounds ? Graph::Arg(g.dc(1e6)) : Graph::Arg(1e6);
            const In trig = g.stepAt(300);   // high from there on
            CHECK(changes(play(fx, g, g.add(ugen, kAudio, {lo, hi, trig}), 8)) == 1);
        }
}

TEST_CASE("10: LinExp takes each bound at its own rate", "[ugen_correctness]") {
    EngineFixture fx;
    const double bound[] = {0.0, 1.0, 1.0, 10.0};
    for (int mask = 0; mask < 16; ++mask) {
        INFO("audio-rate bounds " << mask);
        Graph g;
        std::vector<Graph::Arg> args{g.dc(0.5)};
        for (int i = 0; i < 4; ++i)
            args.push_back(mask >> i & 1 ? Graph::Arg(g.dc(bound[i])) : Graph::Arg(bound[i]));
        const Samples s = play(fx, g, g.add("LinExp", kAudio, args), 6);
        CHECK(furthestApart(s, Samples(s.size(), std::sqrt(10.f))) < 1e-3);
    }
}

TEST_CASE("11: PeakFollower moves its decay to the new value and stays there", "[ugen_correctness]") {
    EngineFixture fx;
    Graph g;
    const In impulse = g.op(kSub, kAudio, 1.0, g.stepAt(10));   // 1, then silence
    // The decay: 0.999, and 0.99 from the third block on.
    const In decay = g.op(kSub, kControl, 0.999, g.op(kMul, kControl, g.blocks(2, 100), 0.009));
    const Samples s = play(fx, g, g.add("PeakFollower", kAudio, {impulse, decay}), 6);
    for (int i = kBlock; i < 2 * kBlock; ++i) REQUIRE(s[i] / s[i - 1] == Approx(0.999).margin(2e-5));
    double ratio = 0.999;
    for (int i = 2 * kBlock; i < 3 * kBlock; ++i) {
        const double next = s[i] / s[i - 1];
        REQUIRE(next <= ratio + 2e-5);          // down, never up
        REQUIRE(next >= 0.99 - 2e-5);           // and not past it
        ratio = next;
    }
    for (int i = 3 * kBlock + 1; i < 6 * kBlock; ++i) REQUIRE(s[i] / s[i - 1] == Approx(0.99).margin(2e-5));
}

TEST_CASE("12: the B filters follow an audio-rate frequency through the whole block", "[ugen_correctness]") {
    EngineFixture fx;
    const std::vector<std::pair<const char*, bool>> filters = {
        {"BLowPass", false}, {"BHiPass", false}, {"BAllPass", false}, {"BBandPass", false},
        {"BBandStop", false}, {"BPeakEQ", true}, {"BLowShelf", true}, {"BHiShelf", true}};
    for (const auto& [ugen, hasDb] : filters) {
        const auto filtered = [&, ugen = ugen, hasDb = hasDb](int at) {   // 800 Hz, 3000 from sample `at` on
            Graph g;
            const In in = g.add("SinOsc", kAudio, {1500.0, 0.0});
            const In freq = at < 0 ? g.dc(at == -1 ? 800.0 : 3000.0)
                : g.op(kSub, kAudio, 800.0, g.op(kMul, kAudio, g.stepAt(at), -2200.0));
            std::vector<Graph::Arg> args{in, freq, g.dc(0.7)};
            if (hasDb) args.push_back(g.dc(9.0));
            return play(fx, g, g.add(ugen, kAudio, args), 40);
        };
        const Samples low = filtered(-1), high = filtered(-2);
        for (const int offset : {0, 30, 70, 110, 126, 127}) {
            const int at = 10 * kBlock + offset;
            INFO(ugen << ", changed at sample " << offset << " of the block");
            const Samples s = filtered(at);
            for (int i = 0; i < at; ++i) REQUIRE(s[i] == low[i]);
            double moved = 0;
            for (int i = at; i < at + 12; ++i) moved = std::max(moved, std::abs(double(s[i]) - low[i]));
            CHECK(moved > 1e-3);                                  // at once
            CHECK(furthestApart(s, high, 35 * kBlock) < 1e-3);    // and for good
        }
    }
}

TEST_CASE("23: a B filter plays the same whether or not its inputs are used elsewhere", "[ugen_correctness]") {
    EngineFixture fx;
    for (const char* ugen : {"BLowPass", "BBandPass", "BPeakEQ", "BLowShelf", "BHiShelf"}) {
        INFO(ugen);
        // An input used again later keeps its buffer; the filter's output can take any other's.
        Samples all;
        for (int kept = 15; kept >= 0; --kept) {
            INFO("inputs used again " << kept);
            Graph g;
            const auto wobble = [&](double freq, double depth, double middle) {
                return g.op(kSub, kAudio, middle, g.op(kMul, kAudio, g.add("SinOsc", kAudio, {freq, 0.0}), depth));
            };
            const In inputs[] = {g.op(kMul, kAudio, g.add("SinOsc", kAudio, {300.0, 0.0}), 0.3),
                                 wobble(3.0, 500.0, 2000.0), wobble(5.0, 0.3, 0.7), wobble(2.0, 3.0, 3.0)};
            const In y = g.add(ugen, kAudio, {inputs[0], inputs[1], inputs[2], inputs[3]});
            for (int i = 0; i < 4; ++i)
                if (kept >> i & 1) g.add("Out", kAudio, {40.0, inputs[i]}, 0);
            const Samples s = play(fx, g, y, 20);
            if (kept == 15) all = s;
            CHECK(peak(s) > 0.f);
            CHECK(furthestApart(s, all) == 0.0);
        }
    }
}

TEST_CASE("12: a B filter in blocks of one sample follows its frequency", "[ugen_correctness]") {
    EngineFixture fx;
    Samples s[2];
    for (int k = 0; k < 2; ++k) {
        Graph g;
        const In in = g.add("SinOsc", kAudio, {1500.0, 0.0});
        const In freq = k ? g.dc(3000.0) : g.op(kSub, kAudio, 800.0, g.op(kMul, kAudio, g.stepAt(200), -2200.0));
        g.add("Out", kAudio, {0.0, g.add("BLowPass", kAudio, {in, freq, g.dc(0.7)})}, 0);
        s[k] = playDef(fx, g.def("t", {}, 1), 40);
    }
    CHECK(peak(s[1]) > 0.1f);
    CHECK(furthestApart(s[0], s[1], 35 * kBlock) < 1e-3);
}

TEST_CASE("Ramp follows its input, wherever its segments start in the block", "[ugen_correctness]") {
    EngineFixture fx;
    for (const int8_t rate : {kAudio, kControl}) {
        INFO("rate " << int(rate));
        // Segments of 4 samples under a line rising to 1 over 0.1 s, so audio-rate ones start with every block.
        const double sample = rate == kAudio ? 1 / kRate : kBlock / kRate;
        Graph g;
        const In y = g.add("Ramp", rate, {g.add("Line", rate, {0.0, 1.0, 0.1, 0.0}), 4.0 * sample});
        const Samples s = rate == kAudio ? play(fx, g, y, 30) : playKr(fx, g, y, 30);
        for (size_t i = 0; i < s.size(); ++i) {
            const double line = double(i) / (0.1 * kRate);
            REQUIRE(std::abs(s[i] - line) < 11 * sample / 0.1);   // it trails by a segment or two
        }
        CHECK(s.back() > 0.5f);
    }
}

TEST_CASE("13: Saw.kr, Pulse.kr and Blip.kr are finite at any frequency", "[ugen_correctness]") {
    EngineFixture fx;
    for (const char* ugen : {"Saw", "Pulse", "Blip"}) {
        INFO(ugen);
        Graph g;
        const In freq = g.add("Line", kControl, {100.0, 900.0, 0.1, 0.0});
        std::vector<Graph::Arg> args{freq};
        if (std::string(ugen) == "Pulse") args.emplace_back(0.5);
        if (std::string(ugen) == "Blip") args.emplace_back(200.0);
        CHECK(peak(playKr(fx, g, g.add(ugen, kControl, args), 60)) < 100.f);
    }
}

TEST_CASE("14: VarLag stays where it arrived when its time changes", "[ugen_correctness]") {
    EngineFixture fx;
    Graph g;
    const In in = g.add("K2A", kAudio, {g.blocks(1, 1000)});
    const In time = g.op(kSub, kControl, 0.02, g.op(kMul, kControl, g.blocks(20, 1000), -0.01));
    const Samples s = play(fx, g, g.add("VarLag", kAudio, {in, time, 0.0}), 30);
    CHECK(peak(s) <= 1.0001f);
    for (size_t i = 18 * kBlock; i < s.size(); ++i) REQUIRE(s[i] == Approx(1.f).margin(1e-4));
}

TEST_CASE("15: IEnvGen uses the curve it is given, not its whole part", "[ugen_correctness]") {
    EngineFixture fx;
    for (const double curve : {-4.5, 0.7, -0.3, 2.0}) {
        for (const int8_t rate : {kAudio, kControl}) {
            INFO("curve " << curve << " rate " << int(rate));
            Graph g;
            const In at = rate == kAudio ? g.dc(0.4) : g.add("DC", kControl, {0.4});
            const In env = g.add("IEnvGen", kAudio, {at, 0.0, 0.0, 1.0, 1.0,  1.0, 5.0, curve, 1.0});
            const float want = float((1 - std::exp(0.4 * curve)) / (1 - std::exp(curve)));
            CHECK(play(fx, g, env, 2).back() == Approx(want).margin(1e-5));
        }
    }
}

TEST_CASE("17: Lag3UD is three LagUDs", "[ugen_correctness]") {
    EngineFixture fx;
    Samples s[2];
    for (int k = 0; k < 2; ++k) {
        Graph g;
        const In in = g.op(kSub, kAudio, g.stepAt(100), g.stepAt(220));   // turning while each stage is still rising
        In y = in;
        if (k == 0) y = g.add("Lag3UD", kAudio, {in, 0.005, 0.08});
        else for (int i = 0; i < 3; ++i) y = g.add("LagUD", kAudio, {y, 0.005, 0.08});
        s[k] = play(fx, g, y, 40);
    }
    CHECK(furthestApart(s[0], s[1]) < 1e-4);
}

TEST_CASE("18: TWindex chooses one of its weights", "[ugen_correctness]") {
    EngineFixture fx;
    for (const double normalize : {0.0, 1.0}) {
        INFO("normalize " << normalize);
        Graph g;
        const In trig = g.add("Impulse", kAudio, {4000.0, 0.0});
        const Samples s = play(fx, g, g.add("TWindex", kAudio, {trig, normalize, 0.2, 0.3, 0.3}), 200);
        CHECK(std::set<float>(s.begin(), s.end()) == std::set<float>{0.f, 1.f, 2.f});
    }
}

TEST_CASE("19: FreqShift starts at the phase it is given, at any rate", "[ugen_correctness]") {
    EngineFixture fx;
    Samples s[4];
    for (int k = 0; k < 4; ++k) {
        Graph g;
        const In in = g.add("SinOsc", kAudio, {440.0, 0.0});
        const Graph::Arg phase = k == 0 ? Graph::Arg(g.dc(0.5)) : k == 1 ? Graph::Arg(0.5)
            : k == 2 ? Graph::Arg(g.add("DC", kControl, {0.5})) : Graph::Arg(0.0);
        s[k] = play(fx, g, g.add("FreqShift", kAudio, {in, 100.0, phase}), 20);
    }
    // The constructor's sample moves the oscillator on by one at a fixed phase
    // input, and not at an audio-rate one: 100 Hz, so 0.013 radians.
    CHECK(furthestApart(s[0], s[1]) < 0.02);
    CHECK(furthestApart(s[1], s[2]) == 0.0);
    CHECK(furthestApart(s[0], s[3]) > 0.1);
}

TEST_CASE("20, 21: the Gendys stay within -1 and 1", "[ugen_correctness]") {
    EngineFixture fx;
    for (const int which : {1, 2, 3}) {
        for (const int8_t rate : {kAudio, kControl}) {
            for (const auto& [top, step] : {std::pair{1000.0, 0.5}, {1e6, 0.5}, {1000.0, 5.0}}) {
                INFO("Gendy" << which << " rate " << int(rate) << " top frequency " << top << " step " << step);
                Graph g;
                std::vector<Graph::Arg> args{1.0, 1.0, 1.0, 1.0};
                if (which == 3) args.emplace_back(top * 0.44);
                else { args.emplace_back(20.0); args.emplace_back(top); }
                for (const double v : {step, step, 12.0, 12.0}) args.emplace_back(v);
                if (which == 2) { args.emplace_back(1.17); args.emplace_back(0.31); }
                const std::string name = "Gendy" + std::to_string(which);
                const In y = g.add(name.c_str(), rate, args);
                const Samples s = rate == kAudio ? play(fx, g, y, 1500) : playKr(fx, g, y, 1500);
                CHECK(peak(s) <= 1.0001f);
                CHECK(changes(s) > 1000);
            }
        }
    }
}

TEST_CASE("22: NRand with no count draws once", "[ugen_correctness]") {
    EngineFixture fx;
    for (const double n : {0.0, -3.0, 1.0, 3.0}) {
        INFO("n " << n);
        Graph g;
        const In r = g.add("NRand", kScalar, {2.0, 3.0, n});
        const float v = play(fx, g, g.op(kMul, kAudio, g.dc(1.0), r), 2).back();
        CHECK(v >= 2.f);
        CHECK(v <= 3.f);
    }
}

// A position moved, once the synth plays, to one no int32 holds. Blocks of 64 have loops of their own.
TEST_CASE("Pan units: a position past any integer pans hard to its side, and NaN to the left", "[ugen_correctness]") {
    EngineFixture fx;
    for (const int blockSize : {0, 64}) {
        for (const double position : {1e30, -1e30, double(NAN)}) {
            for (const std::string ugen : {"Pan2", "Balance2", "XFade2", "PanB2"}) {
                INFO(ugen << " at " << position << ", block size " << blockSize);
                Graph g;
                const In in = g.dc(0.5), silent = g.dc(0.0);
                const In pos = g.op(kMul, kControl, g.blocks(4, 1000), position);
                const In out = ugen == "Pan2" ? g.add("Pan2", kAudio, {in, pos, 1.0}, 2)
                    : ugen == "Balance2" ? g.add("Balance2", kAudio, {in, in, pos, 1.0}, 2)
                    : ugen == "XFade2" ? g.add("XFade2", kAudio, {in, silent, pos, 1.0})
                                       : g.add("PanB2", kAudio, {in, pos, 1.0}, 3);
                g.add("Out", kAudio, {0.0, out}, 0);
                const Samples s = playDef(fx, g.def("t", {}, blockSize), 24);
                CHECK(peak(s) <= 0.501f);
                if (ugen != "PanB2")
                    CHECK(s.back() == Approx(position > 0 ? 0.0 : 0.5).margin(1e-4));
            }
        }
    }
}

TEST_CASE("PanAz: a position of any size reads inside the sine table", "[ugen_correctness]") {
    EngineFixture fx;
    for (const int8_t rate : {kControl, kAudio}) {
        for (const double position : {1e3 / 3, 1e5 / 3, -1e5 / 3, 1e7 / 3, -1e7 / 3, 1e12, 1e30, -1e30, double(NAN)}) {
            INFO("rate " << int(rate) << " position " << position);
            for (int channel = 0; channel < 3; ++channel) {
                Graph g;
                // Past the first place, more places a little further on.
                const In moved = g.op(kMul, rate, g.add("Line", rate, {1.0, 1.01, 0.05, 0.0}), position);
                const In az = g.add("PanAz", kAudio, {g.dc(0.5), moved, 1.0, 2.0, 0.5}, 3);
                const Samples s = play(fx, g, {az.first, channel}, 24);
                CHECK(peak(s) <= 0.501f);
                CHECK(*std::min_element(s.begin(), s.end()) >= -1e-3f);
            }
        }
    }
}

namespace {
// Sends a command and waits for its /done.
void command(EngineFixture& fx, const char* address, const std::vector<std::variant<int, float, const char*>>& args) {
    osc_test::Builder b;
    auto& m = b.begin(address);
    for (const auto& arg : args) std::visit([&m](auto v) { m << v; }, arg);
    REQUIRE(fx.sendAndExpectDone(b.end()));
}

// A buffer of `frames` zeros but for the samples given.
void bufferOf(EngineFixture& fx, int buffer, int frames, const std::vector<std::pair<int, float>>& samples) {
    command(fx, "/b_alloc", {buffer, frames, 1});
    osc_test::Builder b;
    auto& m = b.begin("/b_set");
    m << buffer;
    for (const auto& [index, value] : samples) m << index << value;
    fx.send(b.end());
}
} // namespace

// PartConv with an fft of 512. A spectrum whose only value is the real part at
// 0 Hz plays the input's mean, so the output tells whose spectrum it reads.
TEST_CASE("PartConv plays from a LocalBuf as it does from a buffer", "[ugen_correctness]") {
    EngineFixture fx;
    bufferOf(fx, 1, 1024, {{0, 1.f}});
    Graph shared;
    const Samples expected = play(fx, shared, shared.add("PartConv", kAudio, {shared.dc(0.5), 512.0, 1.0}), 24);
    REQUIRE(peak(expected) > 0.1f);

    Graph g;
    const In local = g.add("LocalBuf", kScalar, {0.0, 1.0, 1024.0});
    g.add("ClearBuf", kScalar, {local});
    g.add("SetBuf", kScalar, {local, 0.0, 1.0, 1.0});
    const Samples s = play(fx, g, g.add("PartConv", kAudio, {g.dc(0.5), 512.0, local}), 24, Locals{1});
    CHECK(furthestApart(s, expected) < 1e-6);
}

TEST_CASE("PartConv stops when its buffer is replaced", "[ugen_correctness]") {
    EngineFixture fx;
    startCapture(fx);
    bufferOf(fx, 1, 1024, {{0, 1.f}});
    Graph g;
    g.add("Out", kAudio, {0.0, g.add("PartConv", kAudio, {g.dc(0.5), 512.0, 1.0})}, 0);
    REQUIRE(loads(fx, g.def("t")));
    osc_test::Builder b;
    b.begin("/s_new") << "t" << 1000 << 0 << 0;
    fx.send(b.end());
    fx.pumpBlock(24);
    fx.clearCapture();
    fx.pumpBlock(8);
    REQUIRE(peak(fx.captured(0)) > 0.1f);

    command(fx, "/b_alloc", {1, 2048, 1});
    fx.pumpBlock(8);
    fx.clearCapture();
    fx.pumpBlock(8);
    CHECK(peak(fx.captured(0)) == 0.f);
}

TEST_CASE("PreparePartConv writes only a spectrum that fits its buffer", "[ugen_correctness]") {
    EngineFixture fx;
    command(fx, "/b_alloc", {1, 1000, 1});   // the impulse response: 4 partitions of 256
    osc_test::Builder ones;
    ones.begin("/b_fill") << 1 << 0 << 1000 << 0.5f;
    fx.send(ones.end());

    // What /b_gen leaves at index 0 of a buffer that held -1 there.
    const auto prepare = [&fx](int samples, int from, int fftSize) {
        INFO("samples " << samples << " from " << from << " fft " << fftSize);
        bufferOf(fx, 2, samples, {{0, -1.f}});
        command(fx, "/b_gen", {2, "PreparePartConv", from, fftSize});
        fx.clearReplies();
        fx.send(osc_test::message("/b_get", 2, 0));
        OscReply reply;
        REQUIRE(fx.waitForReply("/b_set", reply));
        return reply.parsed().argFloat(2);
    };
    CHECK(prepare(2048, 1, 512) > 1.f);      // 256 samples of 0.5, transformed
    CHECK(prepare(2047, 1, 512) == -1.f);    // a sample short
    CHECK(prepare(64, 1, 512) == -1.f);
    for (const int fftSize : {0, 1, -512, 600}) CHECK(prepare(2048, 1, fftSize) == -1.f);
    CHECK(prepare(2048, 3, 512) == -1.f);    // a buffer never allocated
}

TEST_CASE("PartConv is silent for an fft size it cannot use", "[ugen_correctness]") {
    EngineFixture fx;
    bufferOf(fx, 1, 1536, {{0, 1.f}});
    for (const double size : {768.0, 300.0, 0.0, -512.0, 2e9}) {
        INFO(size);
        Graph g;
        CHECK(peak(play(fx, g, g.add("PartConv", kAudio, {g.dc(0.5), size, 1.0}), 24)) == 0.f);
    }
}
