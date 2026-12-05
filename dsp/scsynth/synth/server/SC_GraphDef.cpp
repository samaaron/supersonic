/*
    SuperCollider real time audio synthesis system
    Copyright (c) 2002 James McCartney. All rights reserved.
    http://www.audiosynth.com

    This program is free software; you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation; either version 2 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program; if not, write to the Free Software
    Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301  USA
*/

#include "clz.h"
#include "SC_Graph.h"
#include "SC_GraphDef.h"
#include "SC_Wire.h"
#include "SC_WireSpec.h"
#include "SC_UnitSpec.h"
#include "SC_UnitDef.h"
#include "SC_HiddenWorld.h"
#include "SC_WorldOptions.h"
#include "ReadWriteMacros.h"
#include "SC_Prototypes.h"
#include "SC_Errors.h"

#include <cassert>
#include <stdio.h>
#include <stdlib.h>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>
#include <memory>
#include <algorithm>

// =============================================================================
// TAU MODIFICATIONS
// =============================================================================
// This file has the following changes from upstream SuperCollider:
//
// 1. scprintf: Replaces scprintf throughout (declaration from SC_InterfaceTable.h)
// 2. Filesystem functions guarded with #ifndef __EMSCRIPTEN__ (GraphDef_Load,
//    GraphDef_LoadDir, GraphDef_LoadGlob, load_file — not available in WASM)
// 3. GraphDef_Recv: Extra std::string* outErrorMsg parameter for WASM error reporting
// 4. g_lastGraphDefError: Static error storage for Emscripten/WASM exception handling
//
// Backported from SuperCollider upstream commit 99be55460
// https://github.com/supercollider/supercollider/commit/99be55460
// Original PR: https://github.com/supercollider/supercollider/pull/7395
//
// Key changes from upstream:
// - SynthDef v3 format support (per-definition size field)
// - Unified GraphDef_Read/GraphDef_ReadVer1 into single version-aware reader
// - Bounds checking on all buffer reads (prevents crashes on truncated data)
// - malloc/calloc/free replaced with the guest's heap (guest_new_array and the rest, below)
// - unique_ptr for exception-safe GraphDef cleanup
// - BufColorAllocator modernized with std::vector (over the guest's heap)
// =============================================================================

const size_t ERR_BUF_SIZE(256);

// ── Where a synth definition is kept ─────────────────────────────────────────
// Upstream makes a definition's parts with new and frees them with delete,
// which is the system allocator. Here they come from the guest's heap
// (guest_heap.h: guest_new, guest_new_array and their frees, over
// supersonic_guest_alloc_bytes): a definition is read while sound plays, and
// clockwork's rule is that nothing on the audio thread reaches malloc. The
// heap being out is std::bad_alloc, as new would be: GraphDef_Recv catches
// it and the definition is refused whole.
//
// The parser's scratch too (GuestAllocator): the index map calcParamSpecs
// sorts and the two stacks of the buffer colouring were std::vectors on the
// system allocator — three mallocs on the audio thread for every definition
// loaded, measured by clockwork's census (2026-10-15), and the last ones
// this path made.

// SuperSonic (plural guest): the parser's reason for refusing a definition, kept on the World before the
// throw: the wasm build's catch-all cannot ask the exception for it
// (GraphDef_Recv).
static void rememberError(World* inWorld, const char* str) {
    snprintf(inWorld->hw->mLastGraphDefError, sizeof(inWorld->hw->mLastGraphDefError), "%s", str);
}

int32 GetHash(ParamSpec* inParamSpec) { return inParamSpec->mHash; }

int32* GetKey(ParamSpec* inParamSpec) { return inParamSpec->mName; }

// this is used for reading count fields that have been changed from int16 to int32 in SynthDef v2.
inline int32 readCount(const char*& buffer, const char* end, int version) {
    if (version >= 2)
        return readInt32_be(buffer, end);
    else
        return readInt16_be(buffer, end);
}

// A count is read before the array it sizes, and each element of the array
// takes at least `minBytes` of the def. A count the bytes that follow cannot
// hold is refused before anything is allocated from it: allocated first, it
// could exhaust the heap or, where size_t is 32 bits, wrap the array's size.
static uint32 checkArrayCount(World* inWorld, int64 count, const char* buffer, const char* end, size_t minBytes,
                              const char* what) {
    const size_t remaining = (size_t)(end - buffer);
    if (count >= 0 && (uint64)count <= remaining / minBytes)
        return (uint32)count;
    char str[ERR_BUF_SIZE];
    snprintf(str, ERR_BUF_SIZE, "SynthDef: %lld %s claimed, but only %zu bytes follow.", (long long)count, what,
             remaining);
    rememberError(inWorld, str);
    throw std::runtime_error(str);
}

static uint32 readArrayCount(World* inWorld, const char*& buffer, const char* end, int version, size_t minBytes,
                             const char* what) {
    const int32 count = readCount(buffer, end, version);
    return checkArrayCount(inWorld, count, buffer, end, minBytes, what);
}

// The fewest bytes a count field takes in a def of this version.
inline size_t countBytes(int version) { return version >= 2 ? 4 : 2; }

// The length of the name that follows: the byte before it, checked against
// `limit`, the bytes a name of its kind is kept in. One too long is refused,
// and the refusal quotes what of the name these bytes hold: the length byte
// can say more than there are. Every reader of a name asks here, so none
// quotes past the end (SkipName once did: a heap over-read the fuzzer found,
// test/fuzz/corpus/synthdef/regressions).
static uint32 readNameLen(const char*& buffer, const char* end, uint32 limit, const char* what) {
    const uint32 namelen = readUInt8(buffer, end);
    if (namelen >= limit) {
        std::ostringstream os;
        os << what << " too long (> " << limit - 1 << " chars): "
           << std::string(buffer, std::min<size_t>(namelen, end - buffer));
        throw std::runtime_error(os.str());
    }
    return namelen;
}

void ReadName(const char*& buffer, const char* end, int32* name) {
    const uint32 namelen = readNameLen(buffer, end, kSCNameByteLen, "name");
    memset(name, 0, kSCNameByteLen);
    readData(buffer, end, (char*)name, namelen);
}

void SkipName(const char*& buffer, const char* end) {
    const uint32 namelen = readNameLen(buffer, end, kSCNameByteLen, "name");
    checkBufferSpace(buffer, end, namelen);
    buffer += namelen;
}

void ReadNodeDefName(const char*& buffer, const char* end, int32* name) {
    const uint32 namelen = readNameLen(buffer, end, kSCNodeDefNameByteLen, "node definition name");
    memset(name, 0, kSCNodeDefNameByteLen);
    readData(buffer, end, (char*)name, namelen);
}

void ParamSpec_Read(ParamSpec* inParamSpec, const char*& buffer, const char* end, int version) {
    ReadName(buffer, end, inParamSpec->mName);
    inParamSpec->mIndex = readCount(buffer, end, version);
    inParamSpec->mHash = Hash(inParamSpec->mName);
}

void InputSpec_Read(InputSpec* inInputSpec, const char*& buffer, const char* end, int version) {
    inInputSpec->mFromUnitIndex = readCount(buffer, end, version);
    inInputSpec->mFromOutputIndex = readCount(buffer, end, version);

    inInputSpec->mWireIndex = -1;
}

void OutputSpec_Read(OutputSpec* inOutputSpec, const char*& buffer, const char* end) {
    inOutputSpec->mCalcRate = readInt8(buffer, end);
    inOutputSpec->mWireIndex = -1;
    inOutputSpec->mBufferIndex = -1;
    inOutputSpec->mNumConsumers = 0;
}

void UnitSpec_Read(World* inWorld, UnitSpec* inUnitSpec, const char*& buffer, const char* end, int version) {
    int32 name[kSCNameLen];
    ReadName(buffer, end, name);

    inUnitSpec->mUnitDef = GetUnitDef(inWorld, name);
    if (!inUnitSpec->mUnitDef) {
        char str[ERR_BUF_SIZE];
        snprintf(str, ERR_BUF_SIZE, "UGen '%s' not installed.", (char*)name);
        scprintf(inWorld, "ERROR: UGen '%s' not installed", (char*)name);
        rememberError(inWorld, str);
        throw std::runtime_error(str);
    }
    inUnitSpec->mCalcRate = readInt8(buffer, end);

    const int32 numInputs = readCount(buffer, end, version);
    const int32 numOutputs = readCount(buffer, end, version);
    inUnitSpec->mSpecialIndex = readInt16_be(buffer, end);
    // Each input is two counts and each output its rate, one byte; the inputs
    // come first.
    const size_t inputBytes = 2 * countBytes(version);
    inUnitSpec->mNumInputs = checkArrayCount(inWorld, numInputs, buffer, end, inputBytes, "unit inputs");
    inUnitSpec->mNumOutputs =
        checkArrayCount(inWorld, numOutputs, buffer + inputBytes * inUnitSpec->mNumInputs, end, 1, "unit outputs");
    inUnitSpec->mInputSpec = guest_new_array<InputSpec>(inWorld, inUnitSpec->mNumInputs);
    inUnitSpec->mOutputSpec = guest_new_array<OutputSpec>(inWorld, inUnitSpec->mNumOutputs);
    for (uint32 i = 0; i < inUnitSpec->mNumInputs; ++i) {
        InputSpec_Read(inUnitSpec->mInputSpec + i, buffer, end, version);
    }
    for (uint32 i = 0; i < inUnitSpec->mNumOutputs; ++i) {
        OutputSpec_Read(inUnitSpec->mOutputSpec + i, buffer, end);
    }
    uint64 numPorts = inUnitSpec->mNumInputs + inUnitSpec->mNumOutputs;
    inUnitSpec->mAllocSize = inUnitSpec->mUnitDef->mAllocSize + numPorts * (sizeof(Wire*) + sizeof(float*));
}

GraphDef* GraphDef_Read(World* inWorld, const char*& buffer, const char* end, GraphDef* inList, int32 inVersion);

GraphDef* GraphDefLib_Read(World* inWorld, const char* buffer, size_t size, GraphDef* inList) {
    const char* end = buffer + size;

    // check header ('SCgf')
    int32 magic = readInt32_be(buffer, end);
    if (magic != (('S' << 24) | ('C' << 16) | ('g' << 8) | 'f'))
        throw std::runtime_error("not a synthdef");

    int32 version = readInt32_be(buffer, end);
    if (version > 3)
        throw std::runtime_error("version " + std::to_string(version) + " not supported");

    int32 numDefs = readInt16_be(buffer, end);
    if (numDefs < 0)
        throw std::runtime_error("bad synthdef count " + std::to_string(numDefs));

    if (version >= 3) {
        // in version 3, every synth definition starts with a size field (int32) that tells
        // the size of the entire definition in bytes (including the size field itself).
        // NB: GraphDef_Read() might not read all the fields so we must explicitly set
        // the begin and end on each iteration!
        for (int i = 0; i < numDefs; ++i) {
            // The size counts its own four bytes; the def must lie inside
            // what was sent, which is checked before its end is worked out.
            const int32 synthDefSize = readInt32_be(buffer, end);
            if (synthDefSize < 4 || (size_t)(synthDefSize - 4) > (size_t)(end - buffer))
                throw std::runtime_error("wrong synthdef size");
            const char* synthDefEnd = buffer + (synthDefSize - 4);

            inList = GraphDef_Read(inWorld, buffer, synthDefEnd, inList, version);

            buffer = synthDefEnd;
        }
    } else {
        for (int i = 0; i < numDefs; ++i) {
            inList = GraphDef_Read(inWorld, buffer, end, inList, version);
        }
    }

    return inList;
}

void DoBufferColoring(World* inWorld, GraphDef* inGraphDef);

void GraphDef_ReadVariant(World* inWorld, const char*& buffer, const char* end, const GraphDef& inGraphDef,
                          GraphDef& inVariant) {
    memcpy(&inVariant, &inGraphDef, sizeof(GraphDef));

    inVariant.mNumVariants = 0;
    inVariant.mVariants = nullptr;

    ReadName(buffer, end, inVariant.mNodeDef.mName);
    inVariant.mNodeDef.mHash = Hash(inVariant.mNodeDef.mName);

    inVariant.mInitialControlValues = guest_new_array<float32>(inWorld, inGraphDef.mNumControls);
    for (uint32 i = 0; i < inGraphDef.mNumControls; ++i) {
        inVariant.mInitialControlValues[i] = readFloat_be(buffer, end);
    }
}

void GraphDef_SkipVariant(const char*& buffer, const char* end, const GraphDef& inGraphDef) {
    SkipName(buffer, end);

    const size_t controlSize = inGraphDef.mNumControls * sizeof(float);
    checkBufferSpace(buffer, end, controlSize);
    buffer += controlSize;
}


typedef struct IndexMap {
    uint32 index;
    uint32 paramSpecIndex;
} IndexMap;

inline static void calcParamSpecs(World* inWorld, GraphDef* graphDef, const char*& buffer, const char* end,
                                  int version) {
    uint32 numSpecs = graphDef->mNumParamSpecs;
    if (numSpecs > 0) {
        int hashTableSize = NEXTPOWEROFTWO(numSpecs);
        graphDef->mParamSpecTable = guest_new<ParamSpecTable>(inWorld, &inWorld->hw->mGuestMalloc, hashTableSize, false);
        graphDef->mParamSpecs = guest_new_array<ParamSpec>(inWorld, numSpecs);
        std::vector<IndexMap, GuestAllocator<IndexMap>> tempMaps(numSpecs, GuestAllocator<IndexMap>(inWorld));

        for (uint32 i = 0; i < numSpecs; ++i) {
            ParamSpec* paramSpec = &graphDef->mParamSpecs[i];
            ParamSpec_Read(paramSpec, buffer, end, version);
            // SuperSonic: a name's index is the control it names, so it must be
            // one of the def's controls. Upstream does not check: a name past
            // the controls gives a negative or wrapped mNumChannels below, and
            // the old /g_dumpTree with controls wrote past its array with it.
            if (paramSpec->mIndex < 0 || static_cast<uint32>(paramSpec->mIndex) >= graphDef->mNumControls) {
                char str[ERR_BUF_SIZE];
                snprintf(str, ERR_BUF_SIZE, "SynthDef '%s': control name '%s' is at control %d, but the def has %u controls.",
                         (const char*)graphDef->mNodeDef.mName, (const char*)paramSpec->mName, paramSpec->mIndex,
                         graphDef->mNumControls);
                rememberError(inWorld, str);
                throw std::runtime_error(str);
            }
            graphDef->mParamSpecTable->Add(paramSpec);
            tempMaps[i].index = i;
            tempMaps[i].paramSpecIndex = paramSpec->mIndex;
        }
        // calculate numChannels for each spec
        std::sort(tempMaps.begin(), tempMaps.end(),
                  [](const auto& a, const auto& b) { return a.paramSpecIndex < b.paramSpecIndex; });
        for (uint32 i = 0; i < (numSpecs - 1); ++i) {
            const auto& tempMap = tempMaps[i];
            const auto& nextTempMap = tempMaps[i + 1];
            auto& paramSpec = graphDef->mParamSpecs[tempMap.index];
            paramSpec.mNumChannels = nextTempMap.paramSpecIndex - tempMap.paramSpecIndex;
        }

        // last spec
        const auto& tempMap = tempMaps.back();
        auto& paramSpec = graphDef->mParamSpecs[tempMap.index];
        paramSpec.mNumChannels = graphDef->mNumControls - tempMap.paramSpecIndex;
    } else {
        // empty table to eliminate test in Graph_SetControl
        graphDef->mParamSpecTable = guest_new<ParamSpecTable>(inWorld, &inWorld->hw->mGuestMalloc, 4, false);
        graphDef->mParamSpecs = nullptr;
    }
}

static void GraphDef_SetAllocSizes(GraphDef* graphDef) {
    // SuperSonic: a Wire is aligned to kSCVectorAlign (SC_Wire.h), wider than the pointers before it.
    graphDef->mNodeDef.mAllocSize += graphDef->mNumWires * sizeof(Wire) + alignof(Wire);
    graphDef->mNodeDef.mAllocSize += graphDef->mNumUnitSpecs * sizeof(Unit*);
    graphDef->mNodeDef.mAllocSize += graphDef->mNumCalcUnits * sizeof(Unit*);

    // float* mControls + int32* mControlRates + int32* mAudioBusOffset + float** mMapControls
    size_t controlAllocSize = sizeof(float) + 2 * sizeof(int32) + sizeof(float*);
    // mMapControls may need to be aligned!
    graphDef->mNodeDef.mAllocSize += graphDef->mNumControls * controlAllocSize + alignof(float*);

    if (graphDef->mMaybeResampleOrReblock) {
        // The rates may need to be aligned!
        graphDef->mNodeDef.mAllocSize += sizeof(Rate) * 2 + alignof(Rate);
    }

    // The SndBufs may need to be aligned! See Graph_Ctor().
    graphDef->mNodeDef.mAllocSize += graphDef->mNumLocalSndBufs * sizeof(SndBuf) + alignof(SndBuf);

    // NOTE: the local audio bus channels themselves can only be allocated in Graph_Ctor()
    // once we know the actual Graph block size.

    // The local audio bus touched array may need to be aligned!
    graphDef->mNodeDef.mAllocSize += graphDef->mNumLocalAudioBusChannels * sizeof(int64) + alignof(int64);

    // The control bus channels can be allocated statically.
    graphDef->mNodeDef.mAllocSize += graphDef->mNumLocalControlBusChannels * sizeof(float);

    // The local control bus touched array might need to be aligned!
    graphDef->mNodeDef.mAllocSize += graphDef->mNumLocalControlBusChannels * sizeof(int64) + alignof(int64);

    // The actual Units
    for (int i = 0; i < graphDef->mNumUnitSpecs; ++i) {
        // The Unit may need to be aligned!
        graphDef->mNodeDef.mAllocSize += graphDef->mUnitSpecs[i].mAllocSize + alignof(Unit);
    }
}


// Every input must name a constant that exists or an output of an earlier
// unit; a negative unit index means a constant. Buffer colouring and graph
// construction index arrays with these numbers unchecked.
static void CheckInputSpecs(World* inWorld, const GraphDef* graphDef) {
    for (uint32 j = 0; j < graphDef->mNumUnitSpecs; ++j) {
        const UnitSpec* unitSpec = graphDef->mUnitSpecs + j;
        for (uint32 i = 0; i < unitSpec->mNumInputs; ++i) {
            const InputSpec* in = unitSpec->mInputSpec + i;
            const int32 unit = in->mFromUnitIndex;
            const int32 index = in->mFromOutputIndex;
            const bool exists = unit < 0
                ? index >= 0 && uint32(index) < graphDef->mNumConstants
                : uint32(unit) < j && index >= 0 && uint32(index) < graphDef->mUnitSpecs[unit].mNumOutputs;
            if (exists)
                continue;
            char str[ERR_BUF_SIZE];
            if (unit < 0)
                snprintf(str, ERR_BUF_SIZE, "SynthDef '%s': unit %u input %u reads constant %d, which does not exist.",
                         (const char*)graphDef->mNodeDef.mName, j, i, index);
            else
                snprintf(str, ERR_BUF_SIZE,
                         "SynthDef '%s': unit %u input %u reads output %d of unit %d, which is not an earlier unit's output.",
                         (const char*)graphDef->mNodeDef.mName, j, i, index, unit);
            rememberError(inWorld, str);
            throw std::runtime_error(str);
        }
    }
}

/** \note Relevant supernova code: \c sc_synthdef::sc_synthdef() */
GraphDef* GraphDef_Read(World* inWorld, const char*& buffer, const char* end, GraphDef* inList, int32 inVersion) {
    int32 name[kSCNodeDefNameLen];
    ReadNodeDefName(buffer, end, name);

    // Use custom deleter for automatic cleanup in case an exception is thrown.
    auto deleter = [inWorld](GraphDef* def) { GraphDef_Free(inWorld, def); };
    // value-initialize so that all members of GraphDef are initially set to zero!
    std::unique_ptr<GraphDef, decltype(deleter)> graphDef(guest_new<GraphDef>(inWorld), deleter);

    graphDef->mOriginal = graphDef.get();

    graphDef->mNodeDef.mAllocSize = sizeof(Graph);

    memcpy(graphDef->mNodeDef.mName, name, kSCNodeDefNameByteLen);

    graphDef->mNodeDef.mHash = Hash(graphDef->mNodeDef.mName);

    graphDef->mNumConstants = readArrayCount(inWorld, buffer, end, inVersion, sizeof(float32), "constants");
    graphDef->mConstants = guest_new_array<float32>(inWorld, graphDef->mNumConstants);
    for (uint32 i = 0; i < graphDef->mNumConstants; ++i) {
        graphDef->mConstants[i] = readFloat_be(buffer, end);
    }
    graphDef->mNumWires = graphDef->mNumConstants;

    graphDef->mNumControls = readArrayCount(inWorld, buffer, end, inVersion, sizeof(float32), "controls");
    graphDef->mInitialControlValues = guest_new_array<float32>(inWorld, graphDef->mNumControls);
    for (uint32 i = 0; i < graphDef->mNumControls; ++i) {
        graphDef->mInitialControlValues[i] = readFloat_be(buffer, end);
    }

    // A control name is its length byte and its control index at the least.
    graphDef->mNumParamSpecs =
        readArrayCount(inWorld, buffer, end, inVersion, 1 + countBytes(inVersion), "control names");
    calcParamSpecs(inWorld, graphDef.get(), buffer, end, inVersion);

    // A unit is its name's length byte, its rate, two counts and its special index at the least.
    uint32 numUnitSpecs =
        readArrayCount(inWorld, buffer, end, inVersion, 1 + 1 + 2 * countBytes(inVersion) + 2, "units");
    graphDef->mUnitSpecs = guest_new_array<UnitSpec>(inWorld, numUnitSpecs);
    graphDef->mNumCalcUnits = 0;
    graphDef->mNumUnitSpecs = 0;
    for (uint32 i = 0; i < numUnitSpecs; ++i) {
        UnitSpec* unitSpec = &graphDef->mUnitSpecs[i];
        UnitSpec_Read(inWorld, unitSpec, buffer, end, inVersion);

        switch (unitSpec->mCalcRate) {
        case calc_ScalarRate:
            unitSpec->mRateInfo = &inWorld->mBufRate;
            break;
        case calc_BufRate:
            graphDef->mNumCalcUnits++;
            unitSpec->mRateInfo = &inWorld->mBufRate;
            break;
        case calc_FullRate:
            graphDef->mNumCalcUnits++;
            unitSpec->mRateInfo = &inWorld->mFullRate;
            break;
        case calc_DemandRate:
            unitSpec->mRateInfo = &inWorld->mBufRate;
            break;
        }

        // increment mNumUnitSpecs after every successful call to UnitSpec_Read() so that we
        // can safely call GraphDef_Free() when we catch an exception.
        graphDef->mNumUnitSpecs++;
        graphDef->mNumWires += unitSpec->mNumOutputs;
    }

    CheckInputSpecs(inWorld, graphDef.get());
    DoBufferColoring(inWorld, graphDef.get());

    // we cannot create the variants yet because we have not read all GraphDef members.
    // instead we store the begin and end of the variant data, so we can read it later.
    int32 numVariants = 0;
    const char* variantDataBegin = nullptr;
    const char* variantDataEnd = nullptr;
    if (inVersion >= 1) {
        numVariants = readInt16_be(buffer, end);
        if (numVariants < 0) {
            throw std::runtime_error("bad variant count " + std::to_string(numVariants));
        }
        // skip variant data (if any)
        variantDataBegin = buffer;
        for (int i = 0; i < numVariants; ++i) {
            GraphDef_SkipVariant(buffer, end, *graphDef);
        }
        variantDataEnd = buffer;
    }

    if (inVersion >= 3) {
        // reblock
        graphDef->mBlockSize = readInt32_be(buffer, end);
        graphDef->mBlockSizeIndex = readInt32_be(buffer, end);
        // did the user provide a fixed (non-default) block size or assign a control?
        if (graphDef->mBlockSize != 0) {
            graphDef->mMaybeResampleOrReblock = true;
        }
        // resample
        graphDef->mResampleFactor = readFloat_be(buffer, end);
        graphDef->mResampleIndex = readInt32_be(buffer, end);
        // did the user provide a fixed (non-default) resample factor or assign a control?
        if (graphDef->mResampleFactor != 1.0 && graphDef->mResampleFactor != 0.0) {
            graphDef->mMaybeResampleOrReblock = true;
        }

        // local SndBufs
        graphDef->mNumLocalSndBufs = readInt32_be(buffer, end);

        // local Bus
        graphDef->mNumLocalAudioBusChannels = readInt32_be(buffer, end);
        graphDef->mNumLocalControlBusChannels = readInt32_be(buffer, end);

        // SuperSonic: the synth's size is worked out from these counts in a size_t, 32 bits on wasm32. 65536 is far
        // more than a SynthDef makes, and a negative count reads as more.
        constexpr uint32 kMaxLocalCount = 1 << 16;
        if (graphDef->mNumLocalSndBufs > kMaxLocalCount || graphDef->mNumLocalAudioBusChannels > kMaxLocalCount
            || graphDef->mNumLocalControlBusChannels > kMaxLocalCount)
            throw std::runtime_error("bad local buffer or bus count");
    } else {
        graphDef->mBlockSize = 0;
        graphDef->mBlockSizeIndex = 0;
        graphDef->mResampleFactor = 1.0;
        graphDef->mResampleIndex = 0;
        graphDef->mNumLocalSndBufs = 0;
        graphDef->mNumLocalAudioBusChannels = 0;
        graphDef->mNumLocalControlBusChannels = 0;
    }

    // only after all members have been set!
    GraphDef_SetAllocSizes(graphDef.get());

    // SuperSonic: a unit that reads a whole block from an input reads a block on from the input's buffer, and an
    // input that is not audio rate holds one value in its wire, inside the synth's own memory. A SynthDef can give
    // any unit any input, so the synth ends a block on from its last byte.
    const size_t maxBlock = graphDef->mMaybeResampleOrReblock
        ? (size_t)inWorld->hw->mMaxWireBufs * inWorld->mBufLength
        : (size_t)inWorld->mBufLength;
    graphDef->mNodeDef.mAllocSize += maxBlock * sizeof(float);

    // create variants after setting the alloc sizes!
    if (numVariants > 0) {
        graphDef->mVariants = guest_new_array<GraphDef>(inWorld, numVariants);
        for (int i = 0; i < numVariants; ++i) {
            GraphDef_ReadVariant(inWorld, variantDataBegin, variantDataEnd, *graphDef, graphDef->mVariants[i]);
            // increment mNumVariants after every successful call to GraphDef_ReadVariant()
            // so that we can safely call GraphDef_Free() when we catch an exception.
            graphDef->mNumVariants++;
        }
    }

    // finally add to list
    graphDef->mNext = inList;
    graphDef->mRefCount = 1;
    // mAssetId stays 0 (the GraphDef is value-initialised); dsp_asset sets it when the definition came from an asset

    return graphDef.release();
}

void GraphDef_Define(World* inWorld, GraphDef* inList) {
    GraphDef* graphDef = inList;
    while (graphDef) {
        GraphDef* next = graphDef->mNext;

        GraphDef* previousDef = World_GetGraphDef(inWorld, graphDef->mNodeDef.mName);
        if (previousDef) {
            World_RemoveGraphDef(inWorld, previousDef);
            GraphDef_ReleaseAsset(inWorld, previousDef);   // SuperSonic: the replaced one's asset, if nothing else uses it
            GraphDef_Release(inWorld, previousDef);
        }
        World_AddGraphDef(inWorld, graphDef);
        graphDef->mNext = nullptr;
        graphDef = next;
    }
}

/** @brief Remove a GraphDef.
 *  Removes the GraphDef from the GraphDefLib and decrements its reference count.
 *  Implements the \c /d_free command, see \c meth_d_free().
 */
SCErr GraphDef_Remove(World* inWorld, int32* inName) {
    GraphDef* graphDef = World_GetGraphDef(inWorld, inName);
    if (graphDef) {
        World_RemoveGraphDef(inWorld, graphDef);
        GraphDef_ReleaseAsset(inWorld, graphDef);   // SuperSonic: /d_free lets its asset go, if nothing else uses it
        return GraphDef_Release(inWorld, graphDef);
    }
    return kSCErr_SynthDefNotFound;
}

/** @brief SuperSonic: a definition read from an asset (definition_assets.h) has left the library. When no definition
 *  still in the library was read from the same asset, release it, so the client can reuse its bytes. Not called when an
 *  instance is torn down: the asset must stay held so Clockwork hands it to the next instance.
 */
void GraphDef_ReleaseAsset(World* inWorld, GraphDef* inGone) {
    if (inGone->mAssetId == 0)
        return;
    GrafDefTable* lib = inWorld->hw->mGraphDefLib;
    for (int i = 0; i < lib->TableSize(); ++i) {
        GraphDef* def = lib->AtIndex(i);
        if (def && def != inGone && def->mOriginal == def && def->mAssetId == inGone->mAssetId)
            return;
    }
    supersonic_guest_release_asset(inWorld, inGone->mAssetId);
}

/** @brief Release a GraphDef.
 *  Decrements the GraphDef's reference count.
 *  When the count reaches zero, the GraphDef is actually freed.
 */
SCErr GraphDef_Release(World* inWorld, GraphDef* inGraphDef) {
    assert(inGraphDef->mRefCount > 0);
    if (--inGraphDef->mRefCount == 0) {
        // Freed here, with clients told: see DeleteGraphDefMsg (SC_HiddenWorld.h).
        DeleteGraphDefMsg msg;
        msg.mWorld = inWorld;
        msg.mDefList = inGraphDef;
        msg.Perform();
    }
    return kSCErr_None;
}

GraphDef* GraphDef_Recv(World* inWorld, const char* buffer, size_t size, GraphDef* inList, std::string* outErrorMsg) {
    char* lastError = inWorld->hw->mLastGraphDefError;
    lastError[0] = '\0';
    try {
        inList = GraphDefLib_Read(inWorld, buffer, size, inList);
    } catch (std::exception& exc) {
        scprintf(inWorld, "exception in GraphDef_Recv: %s\n", exc.what());
        if (outErrorMsg) {
            *outErrorMsg = exc.what();
        }
    } catch (...) {
        // Emscripten WASM exception handling may not preserve std::exception type info,
        // so use the reason the parser kept on the World before throwing
        if (lastError[0]) {
            scprintf(inWorld, "exception in GraphDef_Recv: %s\n", lastError);
            if (outErrorMsg) {
                *outErrorMsg = lastError;
            }
        } else {
            scprintf(inWorld, "unknown exception in GraphDef_Recv\n");
            if (outErrorMsg) {
                *outErrorMsg = "unknown exception";
            }
        }
    }

    return inList;
}

static void UnitSpec_Free(World* inWorld, UnitSpec* inUnitSpec) {
    guest_delete_array(inWorld, inUnitSpec->mInputSpec);
    guest_delete_array(inWorld, inUnitSpec->mOutputSpec);
}

void GraphDef_Free(World* inWorld, GraphDef* inGraphDef) {
    if (inGraphDef != inGraphDef->mOriginal)
        return;

    for (uint32 i = 0; i < inGraphDef->mNumUnitSpecs; ++i) {
        UnitSpec_Free(inWorld, inGraphDef->mUnitSpecs + i);
    }
    for (uint32 i = 0; i < inGraphDef->mNumVariants; ++i) {
        guest_delete_array(inWorld, inGraphDef->mVariants[i].mInitialControlValues);
    }
    guest_delete(inWorld, inGraphDef->mParamSpecTable);
    guest_delete_array(inWorld, inGraphDef->mParamSpecs);
    guest_delete_array(inWorld, inGraphDef->mInitialControlValues);
    guest_delete_array(inWorld, inGraphDef->mConstants);
    guest_delete_array(inWorld, inGraphDef->mUnitSpecs);
    guest_delete_array(inWorld, inGraphDef->mVariants);
    guest_delete(inWorld, inGraphDef);
}

void NodeDef_Dump(World* inWorld, NodeDef* inNodeDef) {
    scprintf(inWorld, "mName '%s'\n", (char*)inNodeDef->mName);
    scprintf(inWorld, "mHash %d\n", inNodeDef->mHash);
    scprintf(inWorld, "mAllocSize %lu\n", inNodeDef->mAllocSize);
}

void GraphDef_Dump(World* inWorld, GraphDef* inGraphDef) {
    NodeDef_Dump(inWorld, &inGraphDef->mNodeDef);

    scprintf(inWorld, "mNumControls %d\n", inGraphDef->mNumControls);
    scprintf(inWorld, "mNumWires %d\n", inGraphDef->mNumWires);
    scprintf(inWorld, "mNumUnitSpecs %d\n", inGraphDef->mNumUnitSpecs);
    scprintf(inWorld, "mNumWireBufs %d\n", inGraphDef->mNumWireBufs);

    for (uint32 i = 0; i < inGraphDef->mNumControls; ++i) {
        scprintf(inWorld, "   %d mInitialControlValues %g\n", i, inGraphDef->mInitialControlValues[i]);
    }

    for (uint32 i = 0; i < inGraphDef->mNumWires; ++i) {
        // WireSpec_Dump(inGraphDef->mWireSpec + i);
    }
    for (uint32 i = 0; i < inGraphDef->mNumUnitSpecs; ++i) {
        // UnitSpec_Dump(inGraphDef->mUnitSpecs + i);
    }
}

class BufColorAllocator {
public:
    explicit BufColorAllocator(World* inWorld);

    uint32 alloc(uint32 count);
    bool release(int inIndex);
    int NumBufs() { return mRefs.size(); }

private:
    std::vector<int16, GuestAllocator<int16>> mRefs;
    std::vector<int16, GuestAllocator<int16>> mStack;
};

inline BufColorAllocator::BufColorAllocator(World* inWorld)
    : mRefs(GuestAllocator<int16>(inWorld)), mStack(GuestAllocator<int16>(inWorld)) {
    mRefs.reserve(32);
    mStack.reserve(32);
}

inline uint32 BufColorAllocator::alloc(uint32 count) {
    uint32 outIndex;
    if (!mStack.empty()) {
        // pop index from stack
        outIndex = mStack.back();
        mStack.pop_back();
        mRefs[outIndex] = count;
    } else {
        // make new index
        outIndex = mRefs.size();
        mRefs.push_back(count);
    }
    return outIndex;
}

inline bool BufColorAllocator::release(int inIndex) {
    if (mRefs[inIndex] == 0)
        return false;
    if (--mRefs[inIndex] == 0) {
        mStack.push_back(inIndex);
    }
    return true;
}

static void ReleaseInputBuffers(GraphDef* inGraphDef, UnitSpec* unitSpec, BufColorAllocator& bufColor) {
    for (int64 i = (int64)(unitSpec->mNumInputs) - 1; i >= 0; --i) {
        InputSpec* inputSpec = unitSpec->mInputSpec + i;
        if (inputSpec->mFromUnitIndex >= 0) {
            UnitSpec* outUnit = inGraphDef->mUnitSpecs + inputSpec->mFromUnitIndex;
            OutputSpec* outputSpec = outUnit->mOutputSpec + inputSpec->mFromOutputIndex;
            inputSpec->mWireIndex = outputSpec->mWireIndex;
            if (outputSpec->mCalcRate == calc_FullRate) {
                if (unitSpec->mCalcRate == calc_DemandRate)
                    // we never release any input buffers of demand-rate ugens
                    continue;

                if (!bufColor.release(outputSpec->mBufferIndex)) {
                    throw std::runtime_error("buffer coloring error.");
                }
            }
        } else {
            inputSpec->mWireIndex = inputSpec->mFromOutputIndex;
        }
    }
}

static void AllocOutputBuffers(UnitSpec* unitSpec, BufColorAllocator& bufColor, int32& wireIndexCtr) {
    for (uint32 i = 0; i < unitSpec->mNumOutputs; ++i) {
        OutputSpec* outputSpec = unitSpec->mOutputSpec + i;
        outputSpec->mWireIndex = wireIndexCtr++;
        if (outputSpec->mCalcRate == calc_FullRate) {
            uint32 bufIndex = bufColor.alloc(outputSpec->mNumConsumers);
            outputSpec->mBufferIndex = bufIndex;
        }
    }
}

void DoBufferColoring(World* inWorld, GraphDef* inGraphDef) {
    // count consumers of outputs
    for (uint32 j = 0; j < inGraphDef->mNumUnitSpecs; ++j) {
        UnitSpec* unitSpec = inGraphDef->mUnitSpecs + j;
        for (uint32 i = 0; i < unitSpec->mNumInputs; ++i) {
            InputSpec* inputSpec = unitSpec->mInputSpec + i;
            if (inputSpec->mFromUnitIndex >= 0) {
                UnitSpec* outUnit = inGraphDef->mUnitSpecs + inputSpec->mFromUnitIndex;
                OutputSpec* outputSpec = outUnit->mOutputSpec + inputSpec->mFromOutputIndex;
                outputSpec->mNumConsumers++;
            }
        }
    }

    // buffer coloring
    {
        BufColorAllocator bufColor(inWorld);
        int32 wireIndexCtr = inGraphDef->mNumConstants; // mNumConstants is a uint32, but limited to int32 in OSC
        for (uint32 j = 0; j < inGraphDef->mNumUnitSpecs; ++j) {
            UnitSpec* unitSpec = inGraphDef->mUnitSpecs + j;
            if (unitSpec->mUnitDef->mFlags & kUnitDef_CantAliasInputsToOutputs) {
                // set wire index, alloc outputs
                AllocOutputBuffers(unitSpec, bufColor, wireIndexCtr);
                // set wire index, release inputs
                ReleaseInputBuffers(inGraphDef, unitSpec, bufColor);
            } else {
                // set wire index, release inputs
                ReleaseInputBuffers(inGraphDef, unitSpec, bufColor);
                // set wire index, alloc outputs
                AllocOutputBuffers(unitSpec, bufColor, wireIndexCtr);
            }
        }

        inGraphDef->mNumWireBufs = bufColor.NumBufs();
        if (inWorld->mRunning) {
            // cannot reallocate interconnect buffers while running audio.
            if (inGraphDef->mNumWireBufs > inWorld->hw->mMaxWireBufs) {
                throw std::runtime_error("exceeded number of interconnect buffers.");
            }
        } else {
            inWorld->hw->mMaxWireBufs = sc_max(inWorld->hw->mMaxWireBufs, inGraphDef->mNumWireBufs);
        }
    }
}
