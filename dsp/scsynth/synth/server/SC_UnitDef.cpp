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

#include <stdlib.h>
#include <type_traits>

#include "SC_Endian.h" // first to avoid win32 IN clash

#include "SC_Graph.h"
#include "SC_InterfaceTable.h"
#include "SC_Lib_Cintf.h"
#include "SC_Prototypes.h"
#include "SC_Str4.h"
#include "SC_Unit.h"
#include "SC_UnitDef.h"
#include "SC_World.h"
#include "SC_WorldOptions.h"
#include "sc_msg_iter.h"
#include "SC_HiddenWorld.h"
#include "sc_align.hpp"

bool UnitDef_Create(InterfaceTable* inTable, const char* inName, size_t inAllocSize, UnitCtorFunc inCtor,
                    UnitDtorFunc inDtor, uint32 inFlags) {
    World* world = inTable->mWorld;
    if (strlen(inName) >= kSCNameByteLen) {
        scprintf(world, "ERROR: DefineUnit: name too long\n");
        return false;
    }

    // A UGen class must meet the alignment requirement of the Unit "base class".
    if (!sc::is_aligned(inAllocSize, alignof(Unit))) {
        scprintf(world, "ERROR: DefineUnit: bad alloc size (%zu)\n", inAllocSize);
        return false;
    }

    UnitDef* unitDef = guest_new<UnitDef>(world);
    if (!unitDef)
        return false;

    str4cpy(unitDef->mUnitDefName, inName);
    unitDef->mHash = Hash(unitDef->mUnitDefName);

    unitDef->mAllocSize = inAllocSize;
    unitDef->mUnitCtorFunc = inCtor;
    unitDef->mUnitDtorFunc = inDtor;

    unitDef->mCmds = nullptr;
    unitDef->mFlags = inFlags;

    if (!AddUnitDef(world, unitDef)) {
        guest_delete(world, unitDef);
        return false;
    }
    return true;
}


template <typename Func>
static SCBool UnitDef_DoAddCmd(InterfaceTable* inTable, const char* inUnitDefName, const char* inCmdName,
                               Func inFunc) {
    if (strlen(inUnitDefName) >= kSCNameByteLen || strlen(inCmdName) >= kSCNameByteLen)
        return false;

    int32 unitDefName[kSCNameLen];
    strncpy((char*)unitDefName, inUnitDefName, kSCNameByteLen);

    World* world = inTable->mWorld;
    UnitDef* unitDef = GetUnitDef(world, unitDefName);
    if (!unitDef)
        return false;

    if (!unitDef->mCmds)
        unitDef->mCmds = guest_new<HashTable<UnitCmd, GuestMalloc>>(world, &world->hw->mGuestMalloc, 4, true);

    UnitCmd* cmd = guest_new<UnitCmd>(world);
    strncpy((char*)cmd->mCmdName, inCmdName, kSCNameByteLen);

    if constexpr (std::is_same_v<Func, UnitCmdFuncEx>) {
        cmd->mFuncEx = inFunc;
        cmd->mHasFuncEx = true;
    } else {
        cmd->mFunc = inFunc;
        cmd->mHasFuncEx = false;
    }
    cmd->mHash = Hash(cmd->mCmdName);
    unitDef->mCmds->Add(cmd);

    return true;
}

bool UnitDef_AddCmd(InterfaceTable* inTable, const char* inUnitDefName, const char* inCmdName, UnitCmdFunc inFunc) {
    return UnitDef_DoAddCmd(inTable, inUnitDefName, inCmdName, inFunc);
}

SCBool UnitDef_AddCmdEx(InterfaceTable* inTable, const char* inUnitDefName, const char* inCmdName,
                        UnitCmdFuncEx inFunc) {
    return UnitDef_DoAddCmd(inTable, inUnitDefName, inCmdName, inFunc);
}

bool PlugIn_DefineCmd(InterfaceTable* inTable, const char* inCmdName, PlugInCmdFunc inFunc, void* inUserData) {
    if (strlen(inCmdName) >= kSCNameByteLen)
        return false;

    World* world = inTable->mWorld;
    PlugInCmd* cmd = guest_new<PlugInCmd>(world);
    strncpy((char*)cmd->mCmdName, inCmdName, kSCNameByteLen);

    cmd->mFunc = inFunc;
    cmd->mHash = Hash(cmd->mCmdName);
    cmd->mUserData = inUserData;
    AddPlugInCmd(world, cmd);

    return true;
}

void Graph_FirstCalc(Graph* inGraph);
void Graph_NullFirstCalc(Graph* inGraph);
void Graph_QueueUnitCmd(Graph* inGraph, int inSize, const char* inData, const ReplyAddress* inReplyAddress);

SCErr Unit_DoCmd(World* inWorld, int inSize, const char* inData, const ReplyAddress* inReplyAddress) {
    sc_msg_iter msg(inSize, inData);
    int nodeID = msg.geti();
    inWorld->hw->mMissingNodeID = nodeID;
    Graph* graph = World_GetGraph(inWorld, nodeID);
    if (!graph)
        return kSCErr_NodeNotFound;

    uint32 unitID = msg.geti();
    if (unitID >= graph->mNumUnits)
        return kSCErr_IndexOutOfRange;

    Unit* unit = graph->mUnits[unitID];

    UnitDef* unitDef = unit->mUnitDef;

    int32* cmdName = msg.gets4();
    if (!cmdName)
        return kSCErr_Failed;

    if (!unitDef->mCmds)
        return kSCErr_Failed;
    UnitCmd* cmd = unitDef->mCmds->Get(cmdName);
    if (!cmd)
        throw std::runtime_error(std::string((char*)cmdName) + " not found");

    // only run unit command if the ctor has been called!
    if (graph->mNode.mCalcFunc == (NodeCalcFunc)&Graph_FirstCalc
        || graph->mNode.mCalcFunc == (NodeCalcFunc)&Graph_NullFirstCalc) {
        Graph_QueueUnitCmd(graph, inSize, inData, inReplyAddress);
    } else {
        Unit_RunCommand(cmd, unit, &msg, inReplyAddress);
    }

    return kSCErr_None;
}

void Unit_RunCommand(const UnitCmd* cmd, Unit* unit, sc_msg_iter* msg, const ReplyAddress* inReplyAddr) {
    if (cmd->mHasFuncEx) {
        cmd->mFuncEx(unit, msg, (void*)inReplyAddr);
    } else {
        cmd->mFunc(unit, msg);
    }
}

SCErr PlugIn_DoCmd(World* inWorld, int inSize, const char* inData, const ReplyAddress* inReply) {
    sc_msg_iter msg(inSize, inData);

    int32* cmdName = msg.gets4();
    if (!cmdName)
        return kSCErr_Failed;

    PlugInCmd* cmd = GetPlugInCmd(inWorld, cmdName);
    if (!cmd)
        throw std::runtime_error(std::string((char*)cmdName) + " not found");

    (cmd->mFunc)(inWorld, cmd->mUserData, &msg, (void*)inReply);

    return kSCErr_None;
}
