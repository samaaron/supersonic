/*
 * test_synthdef_params.cpp - a SynthDef whose control name points at a control
 * index the def does not have is answered with /fail, and the engine keeps
 * running.
 *
 * Each control name is a name and the index of the control it names. The
 * loader used to store the index without checking it against the number of
 * controls. /g_dumpTree with controls then wrote each name into an array of
 * numControls entries at that index, so a name past the controls wrote past
 * the array, on the audio thread. That is in upstream scsynth too.
 */
#include "SynthDefBytes.h"

using namespace synthdef_bytes;

namespace {

// One def named `name`: one control (a Control unit, one output), named x at
// control index `index`, and an Out.kr writing it to control bus 0. Valid
// only when `index` is 0.
std::vector<uint8_t> defWithNameAt(const char* name, int32_t index) {
    Def d;
    d.i32(0x53436766).i32(2).i16(1);              // "SCgf", version 2, one def
    d.str(name);
    d.i32(1).f32(0.0f);                           // constants: 0
    d.i32(1).f32(0.0f);                           // one control, initially 0
    d.i32(1).str("x").i32(index);                 // named x, at control `index`
    d.i32(2);                                     // two units
    d.str("Control").i8(1).i32(0).i32(1).i16(0);  // 0: Control.kr, no inputs, one output
    d.i8(1);                                      //    its output, control rate
    d.str("Out").i8(1).i32(2).i32(0).i16(0);      // 1: Out.kr, two inputs, no outputs
    d.i32(-1).i32(0);                             //    bus: constant 0
    d.i32(0).i32(0);                              //    signal: the control
    d.i16(0);                                     // no variants
    return d.bytes();
}

} // namespace

TEST_CASE("SynthDef params: a control name at an index the def has no control for is refused",
          "[synthdef][params]") {
    EngineFixture fx;
    CHECK(loads(fx, defWithNameAt("param_ok", 0)));
    CHECK_FALSE(loads(fx, defWithNameAt("param_one_past", 1)));
    CHECK_FALSE(loads(fx, defWithNameAt("param_far_past", 4096)));
    CHECK_FALSE(loads(fx, defWithNameAt("param_negative", -1)));
    stillRunning(fx);
}

// The exact trigger of the old overflow: load the def, play it, dump the tree
// with controls. Index 1 is just past a one-entry array, so ASan reports the
// write. With the loader refusing the def, /s_new fails and the dump has
// nothing of it to print.
TEST_CASE("SynthDef params: /g_dumpTree with controls after a def with a name past its controls",
          "[synthdef][params]") {
    EngineFixture fx;
    CHECK_FALSE(loads(fx, defWithNameAt("param_dump", 1)));
    osc_test::Builder sNew;
    sNew.begin("/s_new") << "param_dump" << int32_t(1000) << int32_t(0) << int32_t(0);
    fx.send(sNew.end());
    fx.send(osc_test::message("/g_dumpTree", 0, 1));
    stillRunning(fx);
}
