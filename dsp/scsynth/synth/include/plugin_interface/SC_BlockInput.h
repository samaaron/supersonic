// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Sam Aaron

#pragma once

#include "SC_PlugIn.h"

// An input read a sample at a time. An audio-rate input is a block of samples;
// any other holds one value, so reading on from it reads whatever follows it in
// memory. This steps through the first and stays on the second.
//
// It stands in for `float* in = ZIN(n)`, and is read with ZXP like one.
class BlockInput {
public:
    BlockInput(const Unit* unit, int index):
        mStep(INRATE(index) == calc_FullRate ? 1 : 0),
        mAt(IN(index) - ZOFF * mStep) {}

    float operator*() const { return *mAt; }
    BlockInput& operator++() {
        mAt += mStep;
        return *this;
    }
    BlockInput operator++(int) {
        const BlockInput was = *this;
        mAt += mStep;
        return was;
    }

    // For code that copies a run of samples at once, which only a block has.
    bool isBlock() const { return mStep == 1; }
    // Where the next n samples are, and past them.
    const float* take(long n) {
        const float* run = mAt + ZOFF;
        mAt += n;
        return run;
    }

private:
    int mStep;
    const float* mAt;
};
