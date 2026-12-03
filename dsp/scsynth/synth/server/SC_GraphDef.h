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

#pragma once

#include "SC_SynthDef.h"
#include "guest_heap.h"
#include "HashTable.h"
#include <filesystem>
#include <string>

struct ParamSpec {
    int32 mName[kSCNameLen];
    int32 mIndex;
    int32 mHash;
    int32 mNumChannels;
};

// The table's storage from the guest's heap (guest_heap.h), where the rest
// of a synth definition is kept: upstream's Malloc is the system's.
typedef HashTable<ParamSpec, GuestMalloc> ParamSpecTable;

/** \note Relevant scsynth code: `GraphDef_Read(World *, char*&, GraphDef*, int32)`
 *  \note Relevant supernova code: `sc_synthdef::prepare()`
 */
struct GraphDef {
    NodeDef mNodeDef;

    struct GraphDef* mNext;

    int32 mRefCount;

    uint32 mNumControls;
    uint32 mNumAudioControls;

    uint32 mNumWires;
    uint32 mNumConstants;
    uint32 mNumUnitSpecs;
    uint32 mNumWireBufs;
    uint32 mNumCalcUnits;

    float32* mInitialControlValues;
    float32* mConstants;

    struct UnitSpec* mUnitSpecs;

    uint32 mNumParamSpecs;
    ParamSpec* mParamSpecs;
    ParamSpecTable* mParamSpecTable;

    int32 mBlockSize;
    uint32 mBlockSizeIndex;

    float32 mResampleFactor;
    uint32 mResampleIndex;

    // a quick way for a Synth to know whether it might need to resample or reblock.
    bool mMaybeResampleOrReblock;

    uint32 mNumLocalSndBufs;

    uint32 mNumLocalAudioBusChannels;
    uint32 mNumLocalControlBusChannels;

    uint32 mNumVariants;
    struct GraphDef* mVariants;
    struct GraphDef* mOriginal;

    // SuperSonic: the id of the Clockwork asset this definition was read from (definition_assets.h), or 0 when it came
    // in a /d_recv message. Set on the original only: a variant is a copy made while reading, and keeps 0. The asset
    // is released when no original read from it is left in the library.
    uint32 mAssetId;
};

GraphDef* GraphDef_Recv(World* inWorld, const char* buffer, size_t size, GraphDef* inList, std::string* outErrorMsg = nullptr);
// SuperSonic (plural guest): upstream's GraphDef_Load / GraphDef_LoadDir / GraphDef_LoadGlob are not here:
// the engine reads no files. A host reads the directories and hands the
// definitions over as bytes (GraphDef_Recv).
SCErr GraphDef_Remove(World* inWorld, int32* inName);
SCErr GraphDef_Release(World* inWorld, GraphDef* inGraphDef);
void GraphDef_Dump(World* inWorld, GraphDef* inGraphDef);
int32 GetHash(ParamSpec* inParamSpec);
int32* GetKey(ParamSpec* inParamSpec);
