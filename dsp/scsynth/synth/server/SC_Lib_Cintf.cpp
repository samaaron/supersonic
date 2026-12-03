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


#include "SC_Lib_Cintf.h"
#include "SC_UnitDef.h"
#include "SC_BufGen.h"
#include "SC_World.h"
#include "SC_WorldOptions.h"
#include "SC_InterfaceTable.h"
#include <stdexcept>

// TAU NOTE: Dynamic plugin loading code has been removed.
// SuperSonic compiles with -DSTATIC_PLUGINS — all UGen plugins are statically
// linked and loaded by loadStaticPlugins() (plugins/SC_StaticPlugins.h) in initializeLibrary().
// The upstream SC_Lib_Cintf.cpp contains additional code for:
//   - PlugIn_Load() / PlugIn_LoadDir() — dynamic loading via dlopen/LoadLibrary
//   - checkAPIVersion() / checkServerVersion() — runtime API version checks
//   - Directory scanning for .scx plugin files
//   - Apple mach-o section preloading to avoid page-fault glitches
// None of this applies to SuperSonic builds (both WASM and native use STATIC_PLUGINS).
// See upstream: server/synth/SC_Lib_Cintf.cpp

#include "SC_HiddenWorld.h"   // the World's registries (SuperSonic, plural guest)
#include "SC_UnitDef.h"
#include "SC_BufGen.h"

void initMiscCommands(World* inWorld);

#ifdef STATIC_PLUGINS
#    include "../plugins/SC_StaticPlugins.h"
#endif // STATIC_PLUGINS

// SuperSonic (plural guest): every entry of a World's registry, given back to the World's heap, then the
// table; a unit definition's own commands first.
void deinitializeLibrary(World* inWorld) {
#ifdef STATIC_PLUGINS
    unloadStaticPlugins();
#endif // STATIC_PLUGINS
    HiddenWorld* hw = inWorld->hw;
    if (hw->mUnitDefLib) {
        for (int32 i = 0; i < hw->mUnitDefLib->TableSize(); ++i) {
            UnitDef* def = hw->mUnitDefLib->AtIndex(i);
            if (!def) continue;
            if (def->mCmds) {
                for (int32 c = 0; c < def->mCmds->TableSize(); ++c) guest_delete(inWorld, def->mCmds->AtIndex(c));
                guest_delete(inWorld, def->mCmds);
            }
            guest_delete(inWorld, def);
        }
        guest_delete(inWorld, hw->mUnitDefLib);
        hw->mUnitDefLib = nullptr;
    }
    if (hw->mBufGenLib) {
        for (int32 i = 0; i < hw->mBufGenLib->TableSize(); ++i) guest_delete(inWorld, hw->mBufGenLib->AtIndex(i));
        guest_delete(inWorld, hw->mBufGenLib);
        hw->mBufGenLib = nullptr;
    }
    if (hw->mPlugInCmds) {
        for (int32 i = 0; i < hw->mPlugInCmds->TableSize(); ++i) guest_delete(inWorld, hw->mPlugInCmds->AtIndex(i));
        guest_delete(inWorld, hw->mPlugInCmds);
        hw->mPlugInCmds = nullptr;
    }
    if (hw->mCmdLib) {
        for (int32 i = 0; i < hw->mCmdLib->TableSize(); ++i) guest_delete(inWorld, hw->mCmdLib->AtIndex(i));
        guest_delete(inWorld, hw->mCmdLib);
        hw->mCmdLib = nullptr;
    }
    for (SC_LibCmd*& cmd : hw->mCmdArray) cmd = nullptr;
}

// SuperSonic (plural guest): the World's registries, from its heap, filled by the plugins' loads through
// the World's own copy of the interface table (which names the World).
void initializeLibrary(World* inWorld) {
    HiddenWorld* hw = inWorld->hw;
    GuestMalloc* heap = &hw->mGuestMalloc;
    hw->mCmdLib = guest_new<HashTable<SC_LibCmd, GuestMalloc>>(inWorld, heap, 64, true);
    hw->mUnitDefLib = guest_new<HashTable<UnitDef, GuestMalloc>>(inWorld, heap, 512, true);
    hw->mBufGenLib = guest_new<HashTable<BufGen, GuestMalloc>>(inWorld, heap, 512, true);
    hw->mPlugInCmds = guest_new<HashTable<PlugInCmd, GuestMalloc>>(inWorld, heap, 64, true);

    initMiscCommands(inWorld);

#ifdef STATIC_PLUGINS
    loadStaticPlugins(&hw->mInterfaceTable);
#endif // STATIC_PLUGINS
}
