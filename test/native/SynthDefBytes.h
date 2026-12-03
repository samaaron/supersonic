// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Sam Aaron
// SynthDef files written byte by byte, for the cases that send the reader a
// def it must refuse, and the checks those cases share.
#pragma once

#include "EngineFixture.h"

#include <cstdint>
#include <cstring>
#include <utility>
#include <vector>

namespace synthdef_bytes {

// A SynthDef file, written field by field.
class Def {
public:
    Def& i8(int8_t v)   { mBytes.push_back(static_cast<uint8_t>(v)); return *this; }
    Def& i16(int16_t v) { for (int k = 1; k >= 0; --k) mBytes.push_back(uint8_t(uint16_t(v) >> (8 * k))); return *this; }
    Def& i32(int32_t v) { for (int k = 3; k >= 0; --k) mBytes.push_back(uint8_t(uint32_t(v) >> (8 * k))); return *this; }
    Def& f32(float v)   { uint32_t u; std::memcpy(&u, &v, 4); return i32(static_cast<int32_t>(u)); }
    Def& str(const char* s) {
        const auto n = std::strlen(s);
        mBytes.push_back(static_cast<uint8_t>(n));
        mBytes.insert(mBytes.end(), s, s + n);
        return *this;
    }
    const std::vector<uint8_t>& bytes() const { return mBytes; }
private:
    std::vector<uint8_t> mBytes;
};

// A unit in a graph: its name, rate (1 control, 2 audio, 3 demand), inputs
// as (unit, output) pairs, with (-1, k) the k-th constant, and output count.
struct UnitSpec {
    const char* ugen;
    int8_t rate;
    std::vector<std::pair<int32_t, int32_t>> inputs;
    int32_t outputs;
    int16_t special = 0;   // the unit's special index: an operator's number
};

// Constants first through first + n - 1, as inputs.
inline std::vector<std::pair<int32_t, int32_t>> constants(int32_t first, int32_t n) {
    std::vector<std::pair<int32_t, int32_t>> in;
    for (int32_t i = 0; i < n; ++i)
        in.emplace_back(-1, first + i);
    return in;
}

// One def named `name` with these constants and units, no controls.
inline std::vector<uint8_t> graphDef(const char* name, const std::vector<float>& consts,
                                     const std::vector<UnitSpec>& units) {
    Def d;
    d.i32(0x53436766).i32(2).i16(1);
    d.str(name);
    d.i32(static_cast<int32_t>(consts.size()));
    for (const float c : consts) d.f32(c);
    d.i32(0);                                  // no controls
    d.i32(0);                                  // no control names
    d.i32(static_cast<int32_t>(units.size()));
    for (const auto& u : units) {
        d.str(u.ugen).i8(u.rate).i32(static_cast<int32_t>(u.inputs.size())).i32(u.outputs).i16(u.special);
        for (const auto& [unit, index] : u.inputs) d.i32(unit).i32(index);
        for (int32_t o = 0; o < u.outputs; ++o) d.i8(u.rate);
    }
    d.i16(0);                                  // no variants
    return d.bytes();
}

// What a version 3 def says its synth holds for LocalBuf, LocalIn and LocalOut.
struct Locals {
    int32_t buffers = 0;
    int32_t audioChannels = 0;     // local audio bus channels
    int32_t controlChannels = 0;   // local control bus channels
};

// A file holding one version 2 def, as a version 3 file: the def's size before
// it, and after its variants the block size and resample factor it asks for (0
// and 1 ask for the server's), then its local buffer and bus counts.
inline std::vector<uint8_t> asVersion3(const std::vector<uint8_t>& v2, int32_t blockSize = 0,
                                       float resampleFactor = 1.f, Locals locals = {}) {
    std::vector<uint8_t> body(v2.begin() + 10, v2.end());   // past "SCgf", version and def count
    Def tail;
    tail.i32(blockSize).i32(0).f32(resampleFactor).i32(0);
    tail.i32(locals.buffers).i32(locals.audioChannels).i32(locals.controlChannels);
    body.insert(body.end(), tail.bytes().begin(), tail.bytes().end());

    Def d;
    d.i32(0x53436766).i32(3).i16(1);
    d.i32(static_cast<int32_t>(body.size() + 4));            // the size counts itself
    std::vector<uint8_t> file = d.bytes();
    file.insert(file.end(), body.begin(), body.end());
    return file;
}

// One def as graphDef makes it, in a version 3 file.
inline std::vector<uint8_t> graphDefV3(const char* name, const std::vector<float>& consts,
                                       const std::vector<UnitSpec>& units, int32_t blockSize = 0,
                                       float resampleFactor = 1.f, Locals locals = {}) {
    return asVersion3(graphDef(name, consts, units), blockSize, resampleFactor, locals);
}

// Sends `def` with /d_recv: true when it is answered with /done, false when
// with /fail.
inline bool loads(EngineFixture& fx, const std::vector<uint8_t>& def) {
    fx.clearReplies();
    fx.send(osc_test::messageWithBlob("/d_recv", def.data(), def.size()));
    OscReply reply;
    if (fx.waitForReply("/done", reply)) return true;
    REQUIRE(fx.waitForReply("/fail", reply));
    return false;
}

// The engine still answers after a refusal.
inline void stillRunning(EngineFixture& fx) {
    fx.send(osc_test::message("/sync", 77));
    OscReply synced;
    REQUIRE(fx.waitForReply("/synced", synced));
}

// The pool units allocate from is still sound: allocate and free through it,
// then the engine still answers. Buffer 0 is left alone.
inline void poolStillSound(EngineFixture& fx) {
    for (int32_t b = 1; b < 9; ++b) {
        fx.send(osc_test::message("/b_alloc", b, 4096, 2));
        fx.pumpBlock(2);
        fx.send(osc_test::message("/b_free", b));
        fx.pumpBlock(2);
    }
    stillRunning(fx);
}

// The value on control bus `bus`.
inline float controlBus(EngineFixture& fx, int32_t bus) {
    fx.clearReplies();
    fx.send(osc_test::message("/c_get", bus));
    OscReply reply;
    REQUIRE(fx.waitForReply("/c_set", reply));
    const auto parsed = reply.parsed();
    REQUIRE(parsed.argCount() >= 2);
    return parsed.argFloat(1);
}

} // namespace synthdef_bytes
