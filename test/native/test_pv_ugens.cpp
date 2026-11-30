/*
 * test_pv_ugens.cpp - phase vocoder UGens change the sound as they should,
 * measured from what the engine plays (EngineFixture::captureOutput). The
 * test renders every block, so each case hears the same samples on any
 * machine, however loaded. Every target builds scsynth with the same FFT
 * (Green, dsp/scsynth/CMakeLists.txt), so this is the browser's sound too.
 *
 * A sine (fft_test_sine) plays on private audio bus 10, and the effect reads
 * it from there and plays on bus 0, the first output channel.
 *
 * These replaced browser tests (test/audio_capture.spec.mjs) that waited on
 * the wall clock with setTimeout. Before that, from 26 Nov 2025 (b82a4ba19),
 * the PV_MagFreeze test only checked that the synths could be made, its note
 * saying MagFreeze "produces very low output with Green FFT backend"; it does
 * not now. The PV_BrickWall test computed a ratio and never checked it.
 */
#include "EngineFixture.h"
#include "OscTestUtils.h"

#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <string>
#include <vector>

namespace {

constexpr int32_t kSine = 1000;
constexpr int32_t kEffect = 1001;
constexpr int32_t kSourceBus = 10;
// Blocks rendered before measuring, for the FFT's window to fill and the
// sound to settle, then blocks measured: 0.5 s and 0.25 s at 48 kHz.
constexpr uint32_t kSettleBlocks = 188;
constexpr uint32_t kMeasureBlocks = 94;

osc_test::Packet sine(float freq) {
    osc_test::Builder b;
    b.begin("/s_new") << "fft_test_sine" << kSine << int32_t(0) << int32_t(0)
                      << "out" << float(kSourceBus) << "freq" << freq << "amp" << 0.5f;
    return b.end();
}

// `def` at the tail of the default group, reading bus 10 and playing on 0,
// with one control set.
osc_test::Packet effect(const char* def, const char* control, float value) {
    osc_test::Builder b;
    b.begin("/s_new") << def << kEffect << int32_t(1) << int32_t(0)
                      << "in_bus" << float(kSourceBus) << "out" << 0.0f << control << value;
    return b.end();
}

osc_test::Packet passthrough() {
    osc_test::Builder b;
    b.begin("/s_new") << "fft_passthrough" << kEffect << int32_t(1) << int32_t(0)
                      << "in_bus" << float(kSourceBus) << "out" << 0.0f;
    return b.end();
}

osc_test::Packet nodeSet(int32_t node, const char* control, float value) {
    osc_test::Builder b;
    b.begin("/n_set") << node << control << value;
    return b.end();
}

// The level of the first output channel over the next kMeasureBlocks blocks,
// after kSettleBlocks.
float settledLevel(EngineFixture& fx) {
    fx.pumpBlock(kSettleBlocks);
    fx.clearCapture();
    fx.pumpBlock(kMeasureBlocks);
    const std::vector<float> out = fx.captured(0);
    REQUIRE(!out.empty());
    double sum = 0;
    for (float s : out) sum += double(s) * s;
    return float(std::sqrt(sum / out.size()));
}

void loadAll(EngineFixture& fx, std::initializer_list<const char*> defs) {
    for (const char* def : defs) {
        INFO(def);
        REQUIRE(fx.loadSynthDef(def));
    }
    fx.captureOutput();
}

// The level of a sine at `freq` through `def` with `control` at `value`.
float levelThrough(float freq, const char* def, const char* control, float value) {
    EngineFixture fx;
    loadAll(fx, {"fft_test_sine", def});
    fx.send(sine(freq));
    fx.send(effect(def, control, value));
    return settledLevel(fx);
}

}  // namespace

TEST_CASE("PV_MagFreeze: unfrozen it plays as loud as the FFT alone; frozen it holds the sound after the source stops",
          "[pv][fft]") {
    EngineFixture fx;
    loadAll(fx, {"fft_test_sine", "fft_passthrough", "fft_magfreeze"});
    fx.send(sine(440.0f));
    fx.send(passthrough());
    const float throughFft = settledLevel(fx);
    REQUIRE(throughFft > 0.1f);

    fx.send(osc_test::message("/n_free", kEffect));
    fx.send(effect("fft_magfreeze", "freeze", 0.0f));
    const float unfrozen = settledLevel(fx);

    fx.send(nodeSet(kEffect, "freeze", 1.0f));
    fx.pumpBlock(kSettleBlocks);
    fx.send(osc_test::message("/n_free", kSine));
    const float frozen = settledLevel(fx);

    INFO("through the FFT alone " << throughFft << ", MagFreeze unfrozen " << unfrozen << ", frozen " << frozen);
    CHECK(unfrozen / throughFft > 0.9f);
    CHECK(frozen > 0.01f);
}

TEST_CASE("PV_BrickWall: a negative wipe keeps the bottom of the spectrum, a positive one the top",
          "[pv][fft]") {
    // wipe x the bin count: a negative wipe clears the top -wipe of the bins,
    // a positive one the bottom wipe of them. At 48 kHz, -0.9 keeps up to
    // 2.4 kHz and 0.5 keeps from 12 kHz. Each level is over the same tone
    // through wipe 0, which keeps everything.
    auto kept = [](float freq, float wipe) {
        return levelThrough(freq, "fft_brickwall", "wipe", wipe)
             / levelThrough(freq, "fft_brickwall", "wipe", 0.0f);
    };
    const float lowPassLow = kept(440.0f, -0.9f);
    const float lowPassHigh = kept(10000.0f, -0.9f);
    const float highPassLow = kept(440.0f, 0.5f);
    const float highPassHigh = kept(16000.0f, 0.5f);
    INFO("kept: 440 Hz through -0.9 " << lowPassLow << ", 10 kHz through -0.9 " << lowPassHigh
         << ", 440 Hz through 0.5 " << highPassLow << ", 16 kHz through 0.5 " << highPassHigh);
    CHECK(lowPassLow > 0.9f);
    CHECK(lowPassHigh < 0.01f);
    CHECK(highPassLow < 0.01f);
    CHECK(highPassHigh > 0.9f);
}
