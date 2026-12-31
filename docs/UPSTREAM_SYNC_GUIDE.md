# Supersonic ↔ SuperCollider Upstream Sync Guide

**Last Updated**: 2026-12-31
**Last Sync Commit**: 9311a66
**Upstream Branch**: supercollider/develop (tracked to 2026-12-27)
**Verified Against**: SuperCollider 3.15.0-dev (develop HEAD 9311a66)

---

## Overview

SuperSonic's synthesis code was forked from SuperCollider's scsynth (it began as [SuperCollider PR #6569](https://github.com/supercollider/supercollider/pull/6569)) and has diverged. This guide explains how to find upstream changes and take the ones that apply.

---

## License boundary: upstream code goes into SuperSonic, never into clockwork

**Read this before every sync.**

SuperSonic as a whole is **AGPL-3.0-or-later**: clockwork, the substrate it runs
on (ingress/egress, the clock, scheduler, MIDI, the JS client and workers), is
AGPL-3.0-or-later or commercially licensed, and the combined program takes the
AGPL side. The forked scsynth core in `dsp/scsynth` is GPL-3.0-or-later,
inherited from upstream.

### SuperSonic may take GPL and AGPL upstream code

Upstream SuperCollider code — the GPL-3.0 core **and** AGPL-3.0 sources such as
upstream's own wasm port ([PR #7428](https://github.com/supercollider/supercollider/pull/7428):
`server/scsynth/SC_WebAudio.cpp`, `platform/wasm/**`) — may be backported into
SuperSonic, including the `dsp/scsynth` guest. Taking AGPL code into
`dsp/scsynth` makes those parts AGPL; that is accepted.

(Earlier versions of this guide kept AGPL out of SuperSonic entirely. That rule
predates clockwork's extraction and no longer applies.)

Most of upstream's wasm port still does not *apply*: its WebAudio driver, OSC
builder and wasm build glue do what clockwork does for SuperSonic. Treat those
files as "not applicable" on architectural grounds, but read them freely — a
fix there can point at the same bug in SuperSonic's own path.

### clockwork takes no third-party code under a non-MIT-like licence

clockwork (the `clockwork/` submodule, its own repository) is dual-licensed
AGPL/commercial, so everything in it must be code its author owns or can
relicense. **Never copy, port, paraphrase or otherwise derive code from
upstream SuperCollider (GPL or AGPL), JUCE 8+ (AGPL/commercial), or any other
copyleft source into clockwork** — a retyped fragment still carries its
licence. Permissively licensed (MIT/BSD/ISC-style) third-party code is the only
kind clockwork can carry. In practice an upstream sync never touches clockwork:
if a backport needs a new seam between the guest and clockwork, implement the
clockwork side independently, from the behaviour required, not from upstream
code.

The audio device layer is clockwork's `clockwork/smoothie`, its vendored fork
of the four **ISC-licensed** modules of JUCE 7.0.12; the never-JUCE-8 rule and
its changelog live with clockwork.

---

## Quick Start Checklist

When syncing with upstream:

- [ ] **FIRST — read the [License boundary](#license-boundary-upstream-code-goes-into-supersonic-never-into-clockwork): upstream code never goes into clockwork**
- [ ] Fetch latest upstream changes
- [ ] Identify scsynth-relevant commits since the last sync commit
- [ ] Filter out non-applicable changes (sclang, supernova, threads, tests)
- [ ] Check if changes are already applied
- [ ] Cherry-pick or manually apply changes
- [ ] Adapt for the guest (no threads, no malloc on the audio thread)
- [ ] **Leave everything uncommitted** — never `git commit` (or amend, rebase, `cherry-pick --continue`) in this repository; hand the maintainer a suggested commit split with messages in the [format below](#commit-message-format)
- [ ] Update the SuperCollider entry in `docs/components.cdx.json` to the commit synced to (`node clockwork/scripts/sbom.mjs --root . check` holds it to this guide's Last Sync Commit)
- [ ] Update this guide with new sync date

---

## Setup

### 1. Ensure Upstream Remote Exists

```bash
# Check if upstream remote exists
git remote -v | grep supercollider

# If not present, add it
git remote add supercollider https://github.com/supercollider/supercollider.git

# Fetch latest
git fetch supercollider
```

Or, keeping upstream's history out of this repository, a shallow clone
elsewhere reaching back past the last sync commit, with each patch's paths
remapped onto `dsp/scsynth/synth/` and applied to the working tree:

```bash
git clone --filter=blob:none --shallow-since=<a week before the last sync> \
    --branch develop https://github.com/supercollider/supercollider.git /tmp/sc-upstream
git -C /tmp/sc-upstream show --format= <hash> -- server/plugins/NoiseUGens.cpp \
    | sed -E 's#(a|b)/server/plugins/#\1/dsp/scsynth/synth/plugins/#g' > /tmp/<hash>.patch
git apply --check /tmp/<hash>.patch && git apply /tmp/<hash>.patch
```

### 2. Verify Current State

```bash
# Check your current branch
git status

# See last sync commits
git log --oneline --grep="Backported from SuperCollider" | head -10
```

---

## Finding Relevant Upstream Commits

### Step 1: Get All Commits Since Last Sync

Use the **Last Sync Commit** at the top of this file as a range start, not a
date: upstream merges branches whose commits carry older dates, and a
`--since` date filter can miss them.

```bash
LAST_SYNC_COMMIT="9311a66"   # top of this file

# View all upstream commits since then
git log --oneline "$LAST_SYNC_COMMIT"..supercollider/develop
```

### Step 2: Filter for scsynth-Relevant Paths

Focus on these paths ONLY:

```bash
git log --reverse --format='%h %ad %s' --date=short \
    "$LAST_SYNC_COMMIT"..supercollider/develop -- \
    server/scsynth server/plugins \
    include/server include/plugin_interface include/common common/
```

Upstream paths map onto `dsp/scsynth/synth/`: `server/plugins/` →
`plugins/`, `server/scsynth/` → `server/`, `include/` → `include/`,
`common/` → `common/`. An upstream patch can usually be applied directly
once its paths are rewritten (`git show <hash> -- <paths>`, rewrite the
`a/` and `b/` prefixes, then `git apply --check`).

### Step 3: Exclude Non-Applicable Changes

**Always SKIP these**:
- ❌ Upstream's own wasm port (`server/scsynth/SC_WebAudio.cpp`, `platform/wasm/**`) — not applicable, clockwork does that job; read it for bugs that may also be ours
- ❌ Anything that would land in `clockwork/` (see the [License boundary](#license-boundary-upstream-code-goes-into-supersonic-never-into-clockwork))
- ❌ sclang changes (`lang/`, `SCClassLibrary/`, `common/SC_Filesystem*` class-library folder selection)
- ❌ supernova changes (`server/supernova/`)
- ❌ Help files (`HelpSource/`, `*.schelp`)
- ❌ Test files (`testsuite/`)
- ❌ CMake/build system (`CMakeLists.txt`)
- ❌ Documentation (`README`, `*.md` in upstream)
- ❌ Thread/mutex/lock code
- ❌ Print statements (`printf`, `scprintf` for debugging)
- ❌ Link UGens (`server/plugins/LinkUGens.cpp`) - see [Intentionally Excluded Features](#intentionally-excluded-features)

**Only INCLUDE**:
- ✅ scsynth server core (`server/scsynth/`)
- ✅ Plugin UGens (`server/plugins/`)
- ✅ Plugin interface headers (`include/plugin_interface/`)
- ✅ Server headers (`include/server/`)

---

## Categorizing Commits

### Priority Levels

Organize commits by priority before applying:

#### 🔴 **CRITICAL** - Apply immediately
- Crashes, memory corruption, undefined behavior
- Audio glitches (pops, clicks, distortion)
- Timing bugs in envelopes or triggers
- UGen initialization issues (first sample incorrect)

#### 🟡 **HIGH** - Apply soon
- Algorithm improvements affecting output
- Performance optimizations
- Memory leaks
- Edge case fixes

#### 🟢 **MEDIUM** - Apply when convenient
- Code quality improvements
- Refactoring (if it doesn't change behavior)
- Minor optimizations
- Documentation in code

#### ⚪ **LOW** - Optional
- Style changes
- Comment improvements
- Variable renames (unless fixing ambiguity)

---

## Checking If Already Applied

Before applying a commit, check if it's already in supersonic:

### Method 1: Search by Commit Message

```bash
# Search for upstream commit hash in supersonic history
UPSTREAM_HASH="a4c18eef9"
git log --all --grep="$UPSTREAM_HASH"

# If found, it's already applied!
```

### Method 2: Check the Actual Code

```bash
# Read the relevant file to see if the fix is present
# Example: checking if EnvGen has counter_fractional
grep -n "counter_fractional" dsp/scsynth/synth/plugins/LFUGens.cpp
```

### Method 3: Check Function Signatures

```bash
# Example: checking if World_TotalFree exists (for rtMemoryStatus)
grep -r "World_TotalFree" dsp/scsynth/synth/
```

**Always verify by reading code** - commit messages can be misleading!

---

## Applying Changes

Whichever option, the result stays **uncommitted** in the working tree for the
maintainer to review and commit. Always pass `--no-commit` to `cherry-pick`.

### Option A: Cherry-Pick (Preferred When Possible)

```bash
# Fetch the specific commit
UPSTREAM_HASH="a4c18eef9"
git fetch supercollider $UPSTREAM_HASH

# Try to cherry-pick
git cherry-pick $UPSTREAM_HASH --no-commit

# Check what was picked
git status
git diff --cached

# If conflicts occur, see "Handling Conflicts" section below
```

### Option B: Manual Application

When cherry-pick isn't feasible:

1. **View the upstream change**:
   ```bash
   git show supercollider/develop:$UPSTREAM_HASH
   ```

2. **Read the relevant supersonic file**:
   ```bash
   # Use absolute path
   cat dsp/scsynth/synth/plugins/LFUGens.cpp
   ```

3. **Apply changes manually** using the Edit tool

4. **Adapt for WASM** (see next section)

---

## Adapting Upstream Changes

SuperSonic has three build targets (WASM, native, NIF) with a shared engine. Use the [preprocessor conventions](#preprocessor-conventions-for-upstream-files) to mark adaptations clearly.

### 1. Print Functions — `scprintf` / `Print` take the World

A print names the World it is about: `scprintf(inWorld, fmt, ...)`. `scprintf`
is SuperSonic's own (`dsp/scsynth/synth/server/SC_Stubs.cpp`): it formats
into a stack buffer and hands the line to the log of that World's instance
through `supersonic_guest_log` (`dsp/scsynth/guest_doors.h`), on every target.
An upstream `scprintf(fmt, ...)` coming in gains the World in scope as its
first argument (`inWorld`, `world`, `mWorld`, `inGraph->mNode.mWorld`, ...).
A plugin's `Print(...)` needs no change where a `unit` is in scope: the macro
passes `unit->mWorld`. Where there is none (a plugin command's stages, a buffer
generator), call `(*ft->fPrint)(world, ...)` by hand. (The old `ss_log`
substitution is gone.)

### 2. Platform-unavailable APIs — use `#ifndef __EMSCRIPTEN__`

For filesystem, shared memory IPC and other hosted-OS APIs — keep the upstream code in the `#ifndef` block exactly as-is (converting any Boost usage per the Boost-free table below).

### 3. Verify Memory Allocations

```cpp
// ✅ These are fine in supersonic (pre-allocated pool)
RTAlloc(world, size);
RTFree(world, ptr);
World_Alloc(world, size);

// ❌ Avoid direct malloc/free in audio thread
```

### 4. Thread-Related Code

Guard with `#ifndef __EMSCRIPTEN__` if the code requires threading APIs. WASM AudioWorklet is single-threaded. Native SuperSonic also runs NRT (single-threaded) but can link threading libraries.

### 5. Keep the arithmetic defined

Upstream code assumes a well-formed SynthDef. SuperSonic does not: any input can be NaN, infinite, huge or negative, and a SynthDef can give any unit any number of inputs and outputs. Upstream code taken in follows the same rules as SuperSonic's own copy:

- A float or double that becomes an integer goes through `sc_float_to_int32` or `sc_float_to<T>` (`SC_FloatToInt.h`): truncated as a cast truncates, held to the type's range, NaN as 0.
- 32-bit phase arithmetic that wraps on purpose goes through `sc_add_modular`, `sc_sub_modular` and `sc_mul_modular` (`SC_ModularInt.h`), not `SC_NO_SANITIZE("signed-integer-overflow")`.
- An input read a sample at a time that may not be audio rate is a `BlockInput` (`SC_BlockInput.h`), in place of `float* in = ZIN(n)`: `ZXP(in)` then steps through a block and stays on a single value.
- A buffer number is looked up with `sc_unit_buffer` or `sc_unit_buffer_at` (`SC_UnitBuffer.h`), never by indexing `mSndBufs` or `mLocalSndBufs`.
- A count a unit reads from its own inputs (a name length, a number of channels or stages) is checked with `ClearUnitIfInputsMissing` before anything is read or allocated; a count of the synth's controls with `ClearUnitIfMissing(..., "controls")`.
- A unit's ports are read through `IN`, `OUT`, `INRATE`, `INBUFLENGTH` and `INWIRE` (`SC_Unit.h`), which are bounds-checked, not through `mInBuf`, `mOutBuf`, `mInput` or `mOutput`.
- Every buffer a unit is handed starts on `kSCVectorAlign` (`SC_Wire.h`), a wire's single value included: `Wire` keeps `mScalarValue` first and its `alignas`, `Graph_Ctor`'s `sc::linear_allocator` starts each of a synth's arrays on its type's alignment, the wires' included (`GraphDef_SetAllocSizes` counts the padding), and every block the pool hands out starts on it, with the pool off too: on 64 bytes with 64-bit pointers, 32 bytes past them with 32-bit ones. `test_unit_buffer_alignment.cpp` and `test_alloc_pool.cpp` hold it.

Apply them by hand to code taken in. Then `test/native/test_ugen_ports.cpp` plays every unit type with no inputs, with extreme inputs and with control-rate inputs, and the fuzz targets play SynthDefs and set controls: run them under UBSan to catch a conversion or a phase step that was missed. To find where a memory error happens, use a build configured with `-DDISABLE_MEMORY_POOLS` added to ASan and UBSan flags: every real-time allocation is then a `malloc`, so an overrun is reported at the unit that made it, not units later.

### 6. Fixes to upstream code that upstream does not have

Keep these when merging; each is also a candidate to send upstream.

- `AllocPool::Alloc`: a request larger than any chunk could split one (the remainder was cut to `int`).
- Buffer lookup: every copy let a local buffer number one past the last through (`<=`), some read local buffer slots no LocalBuf had filled, and PartConv indexed the World's buffers with a local number. All copies are now `sc_unit_buffer`.
- `PV_PhaseShift` was registered with `PV_Unit`'s size and wrote past it.
- `Unit_New` gives every unit a calc function (zero its outputs) until its constructor sets one.
- A synth's memory ends a block on from its last byte, so a unit reading a block from an input that is not audio rate stays inside it; GraphDef variants take the reblock settings.
- `INBUFLENGTH` of a constant is 1.
- `BufWriteCmd::mFilename` starts as `nullptr`: a `/b_write` refused before it read a filename freed whatever the memory held.
- `RecvSynthDefCmd::Init` returns its error for an empty `/d_recv` instead of throwing, which skipped `Delete` and leaked the command from the real-time pool.
- `BufChannelCommand::InitChannels` (`/b_readChannel`, `/b_allocReadChannel`) reads a channel only while the message holds a whole integer for it, grows its list with `World_Alloc`, and returns an error when the pool refuses. It read for as long as the next type tag was `i`, which never ended on a message whose tags promise integers its data does not hold: the list grew until the pool refused it, `World_Realloc` threw, and the throw skipped `Delete`, so the command, its filename and its channels stayed out of the real-time pool.
- `sc_msg_iter`: the read of a number the data does not hold moves past the number's tag, so a caller that reads for as long as `nextTag()` names a type comes to the end of the tags.
- `sc_rst` and `sc_lst` take the shift count modulo 32, as the instructions do: a count outside 0 to 31 is undefined in C++.
- A run of controls from a client's index (`/n_set`, `/n_setn`, `/s_getn`, `/s_new`, `/s_newargs`) is summed with `IndexPlus` (`SC_Prototypes.h`): `index + i` past `INT32_MAX` is undefined in C++.
- Counts from a unit's own inputs: SendReply, SendPeakRMS, Poll, Dpoll, IEnvGen, Dwrand; Demand's outputs against its inputs; the control units against the synth's controls.
- GVerb: room size 0, room larger than its maximum, room grown after it starts.
- DelTapRd: every read wraps into the buffer (a delay longer than the buffer read before it).
- Vibrato and XLine: a negative delay, attack or duration wrote past a one-sample output.
- Limiter and Normalizer: a lookahead of 0 hung the audio thread.
- LocalBuf: a buffer whose frames times channels overflow (`LocalBuf_allocBuffer`; upstream checks each count alone); SetBuf's offset; GrainTap's buffer number before its first lookup; the grain window macros (assert-only range check).
- PartConv: its check that the buffer is still there looked a local buffer up in the World's table, past its end, and passed a buffer replaced while it played, whose old memory it went on reading. It keeps the buffer it found, and stops when its data is not the data it started with. `PreparePartConv` refuses an fft size it cannot divide by or transform, a buffer not allocated, and a spectrum longer than its buffer, which it wrote past the end.
- `scfft_create` refuses a size that is not a power of two: it rounded the transform up past the end of the caller's data (PartConv, with any fft size the SynthDef gives).
- DegreeToKey: a negative index on a multiple of the table size read one past the table.
- PitchShift window size; Gendy memory size; Pitch bins per octave; PV temporary buffer when the pool is full; LocalIn flag alignment; OffsetOut's saved samples when there are none.
- `Graph_Ctor`: a resample factor that is not a number divided by zero; a factor is at most 64 (`kMaxResampleFactor`).
- `ReadName` / `ReadNodeDefName`: the error for a name too long read the name past the end of a truncated def.
- `sc_loop` / `sc_gloop` (one copy, `SC_LoopPhase.h`, in place of four): a huge buffer phase lost its remainder to `in - hi * floor(in / hi)` and indexed outside the buffer; the remainder is now `fmod`'s.
- `AllocPool::Alloc` with `DISABLE_MEMORY_POOLS`: a request larger than the fixed pool fails, as it does with the pool, and a block starts on 64 bytes, at least as aligned as the pool's.
- `sc_msg_iter::gets4`: a name whose terminating word runs past the message or is not padded with zeros reads as empty. `Hash` and the name tables read a name a word at a time, up to a word whose last byte is zero, so such a name read past the message (`/b_gen`, `/s_new`, `/n_set` by name, `/u_cmd`, `/cmd`).
- A wire's single value starts on `kSCVectorAlign`. An audio-rate unit given a single-value input loads it with an aligned SIMD load (`MulAdd` with a control-rate first input), and `mScalarValue` sat 8 bytes off that alignment in half of all synth layouts: undefined, and a crash on x86.
- `GrainBuf`: a grain refused for its buffer or for a position that is not a number took a slot first and was removed only if the slot's old counter had run out. The slot held a stale grain or memory never written, so the refused grain stayed and played, with its output channel read from that memory. A grain now takes a slot only once it will play.
- `normalize_wsamples`, `add_wpartial`, `add_wchebyshev` (`OscUGens.cpp`): a wavetable is pairs of samples, and in a buffer of odd size the last pair ran one sample past the end. `/b_gen` `sine1`, `sine2`, `sine3` and `cheby` as a wavetable wrote past their copy of the buffer, and `wnormalize` read past the buffer. They now step through whole pairs.
- `meth_b_setn` / `meth_b_fill`: each range is clipped to the buffer's samples, and a buffer never allocated has none: the clip to 0 .. -1 gave index -1, and a negative start wrote below the buffer's null data. They now write nothing to a buffer with no samples.
- `sc_gcd` / `sc_lcm` (`SC_InlineBinaryOp.h`): one implementation on `int` and `std::int64_t` (upstream's `long` is 32 bits on Windows), on unsigned magnitudes, so the most negative integer is an ordinary argument; lcm divides the gcd out before multiplying and holds a multiple the type cannot hold to its range, as `sc_float_to` holds a float.
- `Pitch`: its periods are formed in 64 bits and held to `kPitchMaxPeriod`, and its exec period to twice that, so the buffer, twice the longest period, is never sized from a doubled period that overflowed `int`; the analysis loops run to the period count, and read past a buffer sized short. Its slide right to a peak stops at the longest period, whose next one would be read a sample past the buffer. `Pitch_next_a` takes its input with `IN`: it indexes the pointer, and `ZIN` starts a sample early, so each block began with the sample in memory before the input and lost its own last one.
- `bufAlloc`: an allocation that failed set the buffer's data to null and kept its old frames, channels and samples, so the next `/b_gen` on it wrote to null. It now leaves the buffer as it was.
- `Msg_GetNode`: the `u` step of a node path took the root group's parent through a null pointer. It now names no node.
- `/g_head`, `/g_tail`, `/n_before`, `/n_after`, `/n_order` (and the unregistered `meth_g_insert`): a group could be moved into itself or a group inside it, the root group could be moved, and a node could be moved beside itself or the root. The first two made a cycle that freeing, querying and calculating walk for ever (a stack overflow); the last left a node out of its list with links into it. Such a move is now refused (`Node_CanMoveInto`, `Node_CanMoveBeside`).
- A SynthDef's local buffer and bus counts are at most 65536 each, refused when read (`GraphDef_Read`). The synth's size is worked out from them in a `size_t`, 32 bits on wasm32: a count large enough wrapped it, and `Graph_Ctor` built the synth past the end of its memory.
- `Graph_Ctor`: a synth's local audio bus, channels times block size, is worked out in 64 bits, and one that does not fit is refused as one the pool cannot hold.
- `LocalIn` and `LocalOut` take any number of inputs: upstream asserts one per channel, at least one. With none, nothing is read or written, and a default with no input reads as 0.
- `Graph` and a synth's local `SndBuf`s are given their `mStructSize`. Upstream declares the member in both and sets neither, so it reads as whatever the memory held (`Graph`) or 0.
- `Graph_Dtor`'s check that every local buffer was released prints the slot it names; upstream's format has a `%d` and no argument for it.
- `OSC_IsBundle` (`SC_OSC.h`), the one test for a bundle, compares the eight bytes `#bundle\0`. Upstream's `checkIfBundle` read them as `int32`s from a pointer that need not be aligned for that.
- `AllocPool::LargestFreeChunk` (`/rtMemoryStatus`): with the pool full no bin is marked, and the search began at the bin before the first, outside the pool. It answers 0.
- What units play, each with a case in `test/native/test_ugen_correctness.cpp`. Most were found by FaustCollision (github.com/vanderaalle/faustcollision, `docs/issues`, whose numbers the cases carry):
  - Inputs that are not audio rate, read a sample at a time through `BlockInput`: Vibrato, Wrap, Fold, Clip, Unwrap, ModDif, InRange, InRect, LinExp, PulseDivider, PeakFollower, Latch, Gate, TRand, TIRand, TExpRand, CoinGate, MantissaMask, Spring, Ball, TBall, Hilbert, FreqShift, Compander, Limiter, Normalizer, Klank, DelTapWr, and the Delay, Comb and Allpass units with their Buf versions. Upstream reads on past the one value. LinExp takes each bound at its own rate.
  - `Clip_SelectCalc` without SIMD: the function for an audio-rate high bound (it chose the one for a low bound).
  - `TIRand`, `TExpRand`: an audio-rate trigger chooses once, not at each sample left in the block.
  - `rrand` at audio rate draws from 0 to 1, not -1 to 1. `sc_scaleneg` has no `float` and `double` versions of its own: they gave -a * b.
  - `APF` is an allpass. Upstream's formula is not one, and its unrolled loop mixes up the past samples.
  - `AllpassC`, `BufAllpassC`: the direct path plays while the delay fills, as in the N and L versions.
  - `PanAz`: a large position no longer reads outside the sine table (`PanAz_chanamp`).
  - `Pan2`, `Balance2`, `XFade2` (SIMD) and `PanB2`: the position becomes an index through `sc_float_to`.
  - `DelTapWr`: its constructor reads the input before it writes the output, which can be the same buffer.
  - `EnvGen` with an audio-rate gate: a forced release starts once the segment under way has stored its state, and lasts as long as the gate asks; the envelope ends on its last level.
  - A synth's local buses start as never touched (-2): -1 is the block before the first, whose counter is 0.
  - `Unwrap`: its constructor sets the sample before the first. Upstream leaves it as the memory had it, so the output can start a range out.
  - `Formant`: the phases it restarts are worked out in 64 bits, and a fundamental of 0 does not divide (a trap on x86 and wasm).
  - The B filters with audio-rate inputs (`BPerformFilterLoop` with a coefficient function): upstream reads the first third of the block, spread over all of it, can read an input its own output has already overwritten, and loses a change in the block's last samples.
  - `PeakFollower`: a new decay is ramped to from the old one. `VarLag`: a new time does not move a lag that has arrived. `Lag3UD`: the third stage compares its own input and output. `Ramp`: a segment that starts with a block takes its target from that block, not from past the end of the one before.
  - `IEnvGen`: the curve is not cut to an integer. `TWindex`: weights adding up to less than the number drawn choose the last. `NRand`: between 1 and 65536 draws. `FreqShift`: its constants are set before the starting phase is worked out from them.
  - Gendy1, Gendy2, Gendy3: a speed past one breakpoint a sample stays in range, `Gendyn_mirroring` folds values below its range back into it, and Gendy3's last region has an end level to read.

---

## Handling Conflicts

Common conflicts when cherry-picking. Once they are resolved, end the
cherry-pick with `git cherry-pick --quit`, which leaves the changes in place
uncommitted — **never** `git cherry-pick --continue`, which commits.

### 1. Help Files (.schelp)

```bash
# Supersonic doesn't include help files
git rm -f HelpSource/**/*.schelp
git rm -f SCClassLibrary/**/*.sc

# End the cherry-pick, keeping the changes uncommitted
git cherry-pick --quit
```

### 2. Test Files

```bash
# Supersonic doesn't include test suite
git rm -f testsuite/**/*.sc
git rm -f testsuite/**/*.scd

# End the cherry-pick, keeping the changes uncommitted
git cherry-pick --quit
```

### 3. Missing Files

If a commit modifies a file that doesn't exist in supersonic:

```bash
# Check if the plugin exists
ls dsp/scsynth/synth/plugins/ | grep "PluginName"

# If it doesn't exist, skip this part
git rm -f server/plugins/PluginName.cpp

# Or abort the cherry-pick if entire commit is not applicable
git cherry-pick --abort
```

### 4. Conflicts in Files SuperSonic Has Changed

```bash
# Resolve the conflict markers by hand, then end the cherry-pick,
# keeping the changes uncommitted
git cherry-pick --quit
```

---

## Commit Message Format

The maintainer commits; a sync never does. For each backport, give them a
suggested commit — the files it covers and a message in this format:

```
<component>: <brief description>

Backported from SuperCollider upstream commit <hash>
https://github.com/supercollider/supercollider/commit/<full-hash>

[Optional: Original PR link]
Original PR: https://github.com/supercollider/supercollider/pull/<number>

[Detailed description of what changed]
[Any WASM-specific adaptations made]
```

### Examples

```
plugins: EnvGen: fix endtime bug and add tests (#6664)

Backported from SuperCollider upstream commit a4c18eef9
https://github.com/supercollider/supercollider/commit/a4c18eef9

Uses counter_fractional for accurate envelope calculations and
tracks residual error to prevent timing drift.
```

```
server: Add /g_dumpTree end delimiter

Backported from SuperCollider upstream commit 66b74c05f
https://github.com/supercollider/supercollider/commit/66b74c05f9056acf9fc94f81bc9be834ca18a8a3

Original PR: https://github.com/supercollider/supercollider/pull/7039

Adds END NODE TREE delimiter to both Group_DumpNodeTree and
Group_DumpNodeTreeAndControls functions. Adapted to use ss_log
instead of scprintf for WASM AudioWorklet compatibility.
```

---

## Verification Checklist

After applying changes:

- [ ] **Nothing from upstream landed in `clockwork/`** (see the [License boundary](#license-boundary-upstream-code-goes-into-supersonic-never-into-clockwork))
- [ ] Code compiles on all targets (`scripts/build-all.sh` — native, NIF, web)
- [ ] `scripts/check-guest-boundary.sh` passes (the guest reaches clockwork only through `clockwork/src/dsp_api.h`)
- [ ] SuperSonic-specific changes wrapped in `#ifdef CLOCKWORK_GUEST` with upstream code in `#else`
- [ ] Platform guards use `#ifndef __EMSCRIPTEN__` (not `#ifdef CLOCKWORK_GUEST`)
- [ ] No malloc/free on audio thread paths
- [ ] Nothing committed — every change is left in the working tree
- [ ] Each suggested commit message includes the upstream hash and link
- [ ] Each suggested commit message explains adaptations (if any)
- [ ] Tests pass: `scripts/test-native.sh`, `npx playwright test`, `scripts/test-nif.sh`
- [ ] Updated LAST_SYNC date at top of this file

---

## Common Patterns

### Pattern 1: UGen Initialization Fixes

**What to look for**: Changes to how first sample is computed

```cpp
// Before
OUT0(0) = 0.f;

// After
OUT0(0) = compute_actual_value(input);
```

**Why it matters**: Prevents pops, clicks, incorrect initial values

### Pattern 2: Algorithm Corrections

**What to look for**: Changes to DSP calculations, loop logic, boundary conditions

```cpp
// Example: Phase wrapping
phase = sc_wrap(phase, -1.0, 1.0);  // Added wrapping
```

**Why it matters**: Affects audio output quality and correctness

### Pattern 3: Memory Safety

**What to look for**: RTAlloc failure handling, buffer bounds checking

```cpp
// Before
float* buf = (float*)RTAlloc(world, size);
// use buf without checking

// After
float* buf = (float*)RTAlloc(world, size);
if (!buf) {
    ClearUnitOutputs(unit, 1);
    return;
}
```

**Why it matters**: Prevents crashes in WASM environment

### Pattern 4: Code Quality (Low Priority)

**What to look for**: Replace `Fill` with `Clear`, use macros instead of literals

```cpp
// Before
Fill(count, out, 0.f);

// After
Clear(count, out);
```

**Why it matters**: Better semantic clarity, easier maintenance

---

## Batch Processing

When you have multiple commits to apply:

### 1. Create a TODO List

```bash
# Save commit list to file
git log supercollider/develop --oneline --since="2025-09-25" \
    -- "server/scsynth/*.cpp" "server/plugins/*.cpp" \
    > /tmp/upstream_commits.txt

# Review and categorize by priority
```

### 2. Apply in Priority Order

1. Apply all CRITICAL fixes first
2. Then HIGH priority
3. Then MEDIUM/LOW together

### 3. Track Progress

Keep notes as you go:
- ✅ Applied successfully
- ⏭️ Already present
- ❌ Not applicable
- ⚠️ Needs manual review

---

## Example Workflow

Here's a complete example sync session:

```bash
# 1. Setup
cd /path/to/supersonic
git fetch supercollider
git checkout main
git status  # ensure clean working directory

# 2. Find commits since last sync (Last Sync Commit, top of this file)
LAST_SYNC_COMMIT="9311a66"
git log --reverse --oneline "$LAST_SYNC_COMMIT"..supercollider/develop -- \
    server/scsynth server/plugins \
    include/server include/plugin_interface include/common common/ \
    > /tmp/new_commits.txt

# 3. Review the list
cat /tmp/new_commits.txt

# 4. Check first commit
COMMIT="abc123def"
git show supercollider/develop:$COMMIT

# 5. Check if already applied
git log --all --grep="$COMMIT"

# 6. Not found, so apply it
git cherry-pick $COMMIT --no-commit

# 7. Handle conflicts (help files)
git rm -f HelpSource/*.schelp testsuite/*.sc
git status

# 8. Adapt for the guest if needed (check diff)
git diff --cached

# 9. Do NOT commit. Note the files and a suggested message for the
#    maintainer (see Commit Message Format):
#      plugins: Fix initialization
#
#      Backported from SuperCollider upstream commit $COMMIT
#      https://github.com/supercollider/supercollider/commit/$COMMIT
#
#      [description]

# 10. Repeat for next commit
```

---

## Troubleshooting

### Problem: Cherry-pick produces no changes

```bash
# This means the change is already applied
git cherry-pick --abort

# Verify by checking the code
grep -n "the_fix" dsp/scsynth/synth/plugins/SomeUGen.cpp
```

### Problem: Too many conflicts

```bash
# Abort and apply manually
git cherry-pick --abort

# View the change
git show $COMMIT

# Apply by hand using Edit tool
```

### Problem: File doesn't exist in supersonic

```bash
# Check if plugin exists
ls dsp/scsynth/synth/plugins/ | grep PluginName

# If not, this commit is not applicable
git cherry-pick --abort

# Mark as "not applicable" in your notes
```

### Problem: Commit includes thread code

```bash
# View the commit
git show $COMMIT | grep -i "thread\|mutex\|lock"

# If thread code is core to the fix, skip it
# If it's incidental, cherry-pick and remove the thread parts manually
```

---

## Files to Monitor

### High Priority - Monitor Closely

```
server/scsynth/SC_Group.cpp       # Node tree management
server/scsynth/SC_Graph.cpp       # Synth graph execution
server/scsynth/SC_GraphDef.cpp    # SynthDef handling
server/scsynth/SC_World.cpp       # Server core
server/plugins/LFUGens.cpp        # Envelopes (EnvGen, IEnvGen, etc.)
server/plugins/TriggerUGens.cpp   # Timing-critical triggers
server/plugins/DelayUGens.cpp     # Delay lines
server/plugins/FilterUGens.cpp    # Filters
```

### Medium Priority

```
server/scsynth/SC_BufGen.cpp      # Buffer generation
server/scsynth/SC_MiscCmds.cpp    # OSC commands
server/scsynth/SC_Unit.cpp        # UGen base
include/plugin_interface/*.h      # Plugin API
include/common/*.h                # clz, SC_Types, fftlib headers
```

### Low Priority

```
server/scsynth/SC_Str4.cpp        # String utilities
server/scsynth/SC_Rate.cpp        # Rate structures
```

---

## Reference: Previous Sync Summary

### Full sync — develop 9311a66 (2026-12-31)

Reviewed `c1974f9..9311a66` (48 upstream commits, 9 touching scsynth paths).

**Applied:**
- `0f84e2c` `ZIN0` and `ZOUT0` become `IN0` and `OUT0` ([PR #7969](https://github.com/supercollider/supercollider/pull/7969)) — the same macros under one name. The rename was run over SuperSonic's own files, since a merge conflicts with most of the fixes in section 6; every object file has the same machine code as before, with and without `NOVA_SIMD`. `zin` and `zout` go from `SC_PlugIn.hpp`. `Unroll.h` still defines the old names, as upstream's does.
- `ba9751c` plugin API versioning ([PR #7864](https://github.com/supercollider/supercollider/pull/7864)), the structs — `World`, `Unit`, `Graph`, `SndBuf` and `InterfaceTable` begin with (or, in `Graph`, follow the node with) their size, the table carries the API version and SuperCollider's, `Unit::mExtensions` is gone, and `SC_APIVersion.h` is new. SuperSonic's UGens are all built in, so nothing reads these: they keep the headers the same as upstream's. Adapted:
  - the sizes reach to SuperSonic's own last members (`World::mMissingOutput`, `InterfaceTable::mWorld`).
  - the table is a constant, so its sizes and versions are entries in it, not set in `InterfaceTable_Init`.
  - `Graph` and local buffers are given a size, which upstream leaves out (section 6).
- `0939646` ([PR #7907](https://github.com/supercollider/supercollider/pull/7907)), one part — `/quit` goes through `World_Quit`.
- `a5dad12`, and `ba9751c` — `SC_StringParser` and `ErrorMessage.hpp` are gone. Nothing here used either.

**Already here:**
- `7ceccf8` `Pitch` read a sample before its input and missed the last ([PR #7866](https://github.com/supercollider/supercollider/pull/7866)).

**Not applicable:**
- `ba9751c` (the rest), `5c094d0` — loading plugins from disk, and the summary printed of them.
- `eb0e55e`, `0939646` (the rest) — scsynth's command line, and quitting with the parent process.
- `e322ee4` — where Linux installs look for plugins. `e636c1a` — `SC_ComPort.cpp`, not built.
- The other 39 — sclang, the class library, IDE, supernova, help, tests, packaging and CI.

**Found upstream, to report:**
- `Graph::mStructSize` and a local buffer's `mStructSize` are never set (as above): develop only.

**Testing:**
- `test/native/test_versioned_structs.cpp` (new): the World, its table, a synth, its units and local buffers say their size, and a buffer keeps its size through `/b_alloc`, `/b_zero` and `/b_free`.

### Full sync — develop c1974f9 (2026-12-03)

Reviewed `9a749de..c1974f9` (56 upstream commits, 21 touching scsynth paths).
Each was merged one commit at a time with `git merge-file`, as in the sync
below.

**Applied:**
- `996be35`, `0a6dd2f`, `f869173` Local buffers and buses ([PR #7873](https://github.com/supercollider/supercollider/pull/7873)) — a version 3 SynthDef now says how many local buffers, local audio bus channels and local control bus channels its synth holds, and the synth is made with them. LocalBuf takes the slot it fills as its first input; MaxLocalBufs only warns; LocalIn and LocalOut use the synth's buses; the plugin API version is 8. 🟠 A version 1 or 2 SynthDef carries no counts, so its LocalBuf, LocalIn and LocalOut print an error and do nothing, as in scsynth 3.15 ([SCSYNTH_DIFFERENCES.md](SCSYNTH_DIFFERENCES.md)). SuperSonic follows upstream here rather than working the counts out for old SynthDefs, and its own SynthDefs were made again (below). Adapted:
  - the counts are at most 65536 each, refused when read: the synth's size is a `size_t`, 32 bits on wasm32, and a large count wrapped it (section 6).
  - the local audio bus size is worked out in 64 bits; LocalBuf refuses frames times channels that overflow; LocalIn and LocalOut take any number of inputs where upstream asserts; `Graph_Dtor`'s check prints the slot it names (all section 6).
  - every local buffer lookup stays `sc_unit_buffer`.
- `738e245` Rates inside the synth ([PR #7868](https://github.com/supercollider/supercollider/pull/7868)) — 🔴 a reblocked or resampled synth's two Rates were a second allocation from the real-time pool, never checked: with room in the pool for the synth and none for its Rates, the audio thread wrote through a null pointer. They are now part of the synth's own memory.
- `5cf5e76`, `23d12fd`, `bf710c6`, `374195d` linear allocator, aligned synth memory, `sc_align.hpp`, `sc::is_aligned` — `Graph_Ctor` takes each of a synth's arrays from `sc::linear_allocator`, aligned to its type. SuperSonic's own `sc_align_up` and its padding of the synth's header give way to upstream's; `Wire` keeps its `alignas(kSCVectorAlign)` (section 5), and the allocator lines the wires up on it.
- `a151444` networking refactor — `OSC_Packet.h` becomes `SC_OSC.h`, reply addresses are `const` throughout, `SC_Reply.cpp`'s operators move into `SC_ReplyImpl.hpp`, and `PerformCompletionMsg` asks the packet whether it is a bundle. Adapted:
  - `SC_OSC.cpp` and the ports are not built: a host hands the engine each packet. `SC_OSC.h` keeps the `OSC_Packet` and `OSC_IsBundle`, the one test for a bundle (section 6).
  - `SendDone`, `SendFailure` and their variants take a `const ReplyAddress*`; the piano's command passes its address to `fDoAsynchronousCommand`, which takes `void*`, as upstream's commands do.
  - the unused second copy of `SC_CoreAudio.h` (`include/server/`) is gone, and so is `SC_OscUtils.hpp`, which only upstream's ports use (`91d2304` moves it beside them).
- `038f305` building without networking — `NO_NETWORKING` is set for the engine, in place of `SC_Stubs.cpp`'s Asio stubs.
- `350d990` static plugins — `plugins/SC_StaticPlugins.h` loads the same UGens as SuperSonic's own list did; `NO_X11` is set, so it leaves out the UI UGens; `initializeLibrary` and `deinitializeLibrary` are upstream's names.
- `654c970` server options — `mLoadGraphDefs` is a `bool`; the rest is scsynth's `main`, not built.
- `97e4952`, `bcd5281` endianness and byte swapping; `std::memcpy` in place of union type punning in `ReadWriteMacros.h`.
- `3acf3b3`, `a9d1ff7`, `f2d34f7`, `6578040` — old Windows code, the `IN` and `OUT` macros, `SC_Codecvt.hpp` on C++17, dead code in `SC_Graph.cpp`.

**Not applicable:**
- `0c5a96d`, `75a3fc2` — CMake. The other 35 — sclang, the class library (`d1a931e` adds `SynthDefV1` and `SynthDefV2` for writing the old formats), IDE, supernova, help.

**SynthDefs made again**, with sclang built from develop c1974f9 (`-DSC_QT=OFF -DSC_IDE=OFF -DSUPERNOVA=OFF`; on macOS it needs `-DCMAKE_EXE_LINKER_FLAGS="-framework Foundation"` to link):
- `test/synthdefs/reblock_resample/` (11) and `versions/test_*_v3`: each 12 bytes longer, for the counts. The v1 and v2 fixtures came out byte for byte as before; `compile_version_synthdefs.scd` writes them with `SynthDefV1` and `SynthDefV2`.
- `packages/supersonic-scsynth-synthdefs`: the `fft_*` SynthDefs, `number` and `u_cmd_test`; `compile_fft_synthdefs.scd` and `compile_demo_synthdefs.scd` now write into the package.
- Sonic Pi's `:autotuner`, `:ping_pong` and `:flanger`, in the package: version 2 SynthDefs with LocalBuf, LocalIn and LocalOut. The flanger, an Overtone design, was ported to sclang (`etc/synthdefs/designs/supercollider/flanger.scd` in Sonic Pi). Checked against scsynth 3.14.0-rc1 playing the SynthDefs they replace, the same input and controls on each: `:autotuner` and `:ping_pong` have the same units, inputs and controls once the local buffer plumbing is set aside. `:ping_pong` plays the same samples, and `:autotuner` too at its defaults; shifting to a note it is within 5e-5, from GrainBuf's loop phase, which SuperSonic works out with `fmod` (section 6, `sc_gloop`). `:flanger` is within one float rounding step, and with a 0.9 feedback slide within 4e-6.

**Found upstream, to report:**
- the local counts wrap a 32-bit `size_t` (as above): develop only.
- `Graph_Dtor`'s check has a `%d` with no argument.
- `SynthDefV1` and `SynthDefV2` write LocalBuf with the new inputs (slot, channels, frames) and MaxLocalBufs after it, so a version 1 or 2 SynthDef with a LocalBuf that develop writes does not play on a released scsynth.
- sclang without Qt does not link on macOS: nothing links the Foundation framework.

**Testing:**
- `test/native/test_local_buffers_buses.cpp` (new): LocalBuf makes the buffer its SynthDef has room for, refuses a slot out of range or taken, and does nothing in a version 2 SynthDef or with two inputs; LocalOut to LocalIn at control and audio rate; LocalIn's default; LocalIn in a version 2 SynthDef and with too many channels; an audio bus the pool cannot hold; counts over 65536 or under 0 refused (red without the limit).
- `test_reblock_resample.cpp`: a resampled synth started with only its own size free in the pool is made and runs.
- `test_ugen_ports.cpp`: the local buffer cases rewritten for version 3. `test_sc_msg_iter.cpp`: upstream's round trip of one argument of each type. `test_completion_message.cpp`: a completion bundle, a nested one too, is performed as a bundle.
- Native (`SuperSonicNativeTests`, random order): 751 test cases, all passed.
- wasm: the engine compiles for wasm32 with no warnings. Web (Playwright), the twelve spec files the sync touches (SynthDef versions, reblock and resample, completion messages, OSC commands, audio capture, multichannel output, the pool, big FX bundles, reply buffers, the piano, `rand_buf`) on both transports: 196 passed, 48 skipped (SAB-only cases on postMessage), none failed. The whole web suite runs in CI.
- NIF (`scripts/test-nif.sh`): 30 tests, 0 failures.

### Full sync — develop 9a749de (2026-10-30)

Reviewed `16be628..9a749de` (44 upstream commits, 12 touching scsynth paths).
Each was merged one commit at a time with `git merge-file` (SuperSonic's
file, upstream's before the commit, upstream's after it), because every file
these commits touch has diverged here. Where a fix lands in code SuperSonic
compiles out or does not carry, its intent was checked against SuperSonic's
own version of that job.

**Applied:**
- `9a749de` Server commands ([PR #7805](https://github.com/supercollider/supercollider/pull/7805)) — 🔴 `/d_freeAll` freed every definition even while a synth was playing it, a use-after-free; it now honours the reference count and a definition goes when its last synth ends. Also: `GraphDef_Release` replaces `GraphDef_DeleteMsg`; `/d_free` of a name that is not loaded is a `/fail`; `/status` and `/rtMemoryStatus` are gathered in the command; `/quit` fails a second time; command functions take `const char*`; the sequenced commands use in-class initialisers and lose `CallDestructor`. Adapted:
  - upstream frees a released definition without `/d_removed` outside real-time mode, and SuperSonic is never in real-time mode, so `DeleteGraphDefMsg::Perform` (notify, then free) runs where the definition is released, and there is no FIFO for it. `/d_freeAll` now sends `/d_removed` too.
  - upstream's `/status` calls the audio driver, which SuperSonic does not have: the CPU figures stay 0 and the rates the World's, as before.
  - SuperSonic's own refusals (`/d_load`, `/d_loadDir`, `/quit`, the buffer file reads and `/b_write`) and its idempotent `/notify` are kept; `/b_setSampleRate` stays out.
  - the C++20 build: `path.u8string()` is `std::u8string` there, so paths go through `SC_Codecvt::path_to_utf8_str`.
- `65ff083` `World_GetBuf` and `World_GetNRTBuf` take `>=`, not `>` — SuperSonic already had this fix; upstream's line replaces ours.
- `76db213` `/notify` messages unified — the wording only; SuperSonic's `/notify` stays idempotent.
- `fe223bc`, `6b93e75`, `1cabab1`, `73181de` — code cleanup, `override`, no `using namespace std`, outdated C++ (`if constexpr` for `enable_if` in UnaryOpUGens). SuperSonic's boost-free replacements are kept where upstream still uses boost.
- `4677617` `big_scpacket` holds a UDP payload: 65504 bytes.

**Not applicable:**
- `264e3eb` NRT synthesis — `World_NonRealTimeSynthesis` is compiled out (`NO_LIBSNDFILE`). Its intents hold here already: block time comes from Clockwork's frame clock, so nothing accumulates; the input buses are sized from the configured maximum, and a channel the device does not supply is not marked touched, so it reads as silence.
- `9a749de`'s `/b_allocReadChannel` and `/b_readChannel` channel checks — those reads are the front's (`decodeFor` refuses a negative or missing channel) and the engine's `/supersonic/buffer/read` refuses a channel count that differs from the buffer's, which covers both of upstream's new rules.
- `840f3af`, `76db213`'s supernova half, `4677617`'s `g_query_tree` — supernova. `94229d3` — CMake. The rest — sclang, class library, IDE, help.

**Testing:**
- `test/native/test_definition_lifecycle.cpp`: `/d_freeAll` with a synth playing keeps the definition until the synth ends, then sends `/d_removed`; against the pre-sync `World_FreeAllGraphDefs` it fails (no `/d_removed`: the definition was already freed). `/d_free` of an unknown name fails.
- Native (`SuperSonicNativeTests "~[benchmark]"`) on the sync alone: 622/622.
- Web (Playwright), on the sync together with the reader and SynthDef fixes committed after it: 1478 passed, 72 skipped, none failed.
- NIF (`scripts/test-nif.sh`), on the same tree as the web run: 28 tests, 0 failures.

### Full sync — develop 16be628 (2026-10-08)

Reviewed `7e6f20928..16be628` (12 upstream commits, 3 touching scsynth paths).
Two backported, both applied as upstream patches with paths remapped onto
`dsp/scsynth/synth/`, taken from a shallow clone rather than a remote (see
[Setup](#setup)).

**Applied:**
- `91cc120` RandID on every control block ([PR #6159](https://github.com/supercollider/supercollider/pull/6159)) — 🟡 RandID switched the synth's random generator only when its input changed, so with several RandIDs in one SynthDef the synth stayed on the last one's generator after the first block. `NoiseUGens.cpp`. The class library half of the commit is whitespace only.
- `16be628` `/g_new` always fails on a node ID in use ([PR #7764](https://github.com/supercollider/supercollider/pull/7764)) — 🟢 it used to succeed silently when the group already had the parent asked for, so a client never learned its ID was taken; `addReplace` also drops a redundant `Node_RemoveID`. `SC_MiscCmds.cpp`. Sonic Pi is unaffected: native allocates a fresh ID for every group, and the web runtime creates its studio groups once.

No adaptation was needed.

**Not applicable:**
- `4c9c4ef` terminal client rework ([PR #7747](https://github.com/supercollider/supercollider/pull/7747)) — its one file on the scsynth paths, `common/sc_defer.hpp`, is not carried here.
- `68ba070`, `d81d67f`, `e9c45f1`, `c7bbf31`, `7db41f5`, `73e2c0f`, `28e006b` — sclang and class library.
- `a716d89` — IDE. `0b0dcfc` — issue and PR templates.
- The class library, HelpSource and testsuite parts of `91cc120`.

**Testing:**
- New fixture `randid_two_ids_probe` (`test/synthdefs/compile_randid_synthdefs.scd`), compiled with sclang 3.14.0-rc1: the commit's class library change is whitespace only, so any sclang compiles it the same, and the script reproduces it byte-identical.
- `test/native/test_randid.cpp` (two RandIDs, seeded the same, draw identically on every block) and a duplicate-group case in `test/native/test_error_handling.cpp`. Against the pre-sync engine both fail — the draws differ by up to 1.94, and the second `/g_new` gets no `/fail` — and with the backports both pass.
- `scripts/build-all.sh` (native, NIF, web): built. Native (`scripts/test-native.sh`): 560/560, the 3 `[benchmark]` budget cases left out as the script does. Web (Playwright): 1496 passed, 76 skipped, none failed. NIF: 18 passed. Guest boundary: clean, 174 files.

### Full sync — first since clockwork's extraction (2026-10-01)

Reviewed `b70e7ab7e..7e6f20928` (141 upstream commits, 15 touching scsynth
paths). Four backported, all applied as upstream patches with paths remapped
onto `dsp/scsynth/synth/` (PanUGens by hand, for the Boost-free form).

**Applied:**
- `8a483574d` Median: clip length to 1 ([PR #7672](https://github.com/supercollider/supercollider/pull/7672)) — 🔴 a length below 1 started the insertion at index -1 and wrote outside the median window. `FilterUGens.cpp`.
- `79884629f` PanUGens: `else` before the alignment check — 🟡 `LinPan2`/`XFade2`/`Pan2` chose their 64-sample SIMD path and then overwrote it with the generic aligned one. `PanUGens.cpp`, applied to the Boost-free `((BUFLENGTH & 15) == 0)` form.
- `11193fb00` improve reblocking ([PR #7707](https://github.com/supercollider/supercollider/pull/7707)) — 🟡 a Synth's block size may now exceed the Server's as long as blockSize / resample factor does not (too large is reduced to Server block size × factor), and may be smaller than the factor; wire-buffer offsets are scaled by the Graph's block size in `Graph_Ctor` instead of by the Server's in `DoBufferColoring`; `Graph::mNumTicks`/`mTickCounter` become `uint32`; plugin API version 6 → 7. `SC_Graph.h`, `SC_InterfaceTable.h`, `IOUGens.cpp`, `SC_Graph.cpp`, `SC_GraphDef.cpp`. Nothing else in SuperSonic reads `OutputSpec::mBufferIndex`, and the wire-buffer space is `mMaxWireBufs × mBufLength` as upstream assumes.
- `19954900c` `SC_PlugIn.hpp`: `in`, `zin`, … take `uint32` ([PR #7742](https://github.com/supercollider/supercollider/pull/7742)) — ⚪ type tidy, no behaviour change.

No adaptation was needed: the incoming `scprintf`/`Print` calls go to the host log as they are.

**Not applicable:**
- `25e1ffc99` TCP disconnect deregisters `/notify` clients ([PR #7671](https://github.com/supercollider/supercollider/pull/7671)) — the trigger lives in upstream's `SC_ComPort.cpp`; clockwork owns SuperSonic's sockets and already prunes closed connections from its own notify lists. Clients are identified to the guest by clockwork's `origin`, so a closed TCP origin stays in scsynth's `mUsers` until it sends `/notify 0` — a separate follow-up that would need a clockwork seam, implemented independently.
- `9a070cfe8`, `403a0cb62` — upstream's `SC_WebAudio.cpp` driver (`realTimeMemorySize` passthrough, `try`/`finally` around the reply callback). SuperSonic doesn't build it and already passes `realTimeMemorySize` through (`scsynth_dsp.cpp`).
- `6081aaa63` — sclang class-library platform folders (`SC_Filesystem_*.cpp`).
- `963a8d2d3` — reviewed 2026-06-10.
- `6314d5840`, `0d11c50a3`, `a9c02c442`, `a86e3c411`, `d7801926f`, `558eb939d` — CMake only.
- Supernova, sclang, HelpSource and testsuite parts of the above.

**Testing:**
- New fixtures, compiled with sclang 3.15.0-dev built from `7e6f20928`: `rr_probe_reblock_resample_ctrl` and `rr_audio_reblock_resample_ctrl` (both block size and factor as Synth controls). The nine existing reblock fixtures recompiled byte-identical. `median_length_probe` compiled with sclang 3.14.
- `test/reblock_resample.spec.mjs`: 4 new rate probes (256/2, 512/4, 512/2 → 256, 1/2) and 2 new audio cases (256/2, 512/4). `test/median_length.spec.mjs`: lengths 3, 1, 0, −3. Against the pre-sync engine the Median 0/−3 and the three larger-than-Server block cases fail; 1/2 and the audio cases already passed and guard the new paths.
- Web (Playwright): 1493 passed, 76 skipped, 1 failed — the postMessage "prophet stress: find the breaking point" benchmark, under a load average of ~13; `wasm_benchmark.spec.mjs` passed 6/6 on rerun. Native: 1007/1007 in the per-test run; the shuffled one-process run's only failure was `LinkTempo.kr` reading 60 BPM from a running Sonic Pi on the Link session. NIF: 18 passed. Guest boundary: clean.

---

### Single-commit check — static-plugins build option (2026-06-10)

Reviewed `963a8d2d3` ("build: expose static plugins as a build option",
[PR #7548](https://github.com/supercollider/supercollider/pull/7548)) on
request. **Nothing backported.** Not a full-range sweep — only this commit.

- 5 of 6 files are upstream build system / CI / docs (`CMakeLists.txt`,
  `server/{plugins,scsynth}/CMakeLists.txt`, `.github/workflows/build_wasm.yml`,
  `README_WASM.md`) — all excluded categories.
- `server/scsynth/SC_Lib_Cintf.cpp` (provenance-checked: plain GPL core, ok to
  inspect): upstream switches the STATIC_PLUGINS DiskIO/UIUGens load/unload
  guards from `#ifndef __EMSCRIPTEN__` to capability macros (`NO_LIBSNDFILE`,
  `NO_X11`) driven by new CMake options. **Already present** — SuperSonic
  guards these with `NO_LIBSNDFILE` (dsp/scsynth/synth/server/SC_Lib_Cintf.cpp:74,
  100, 129; `-DNO_LIBSNDFILE` in build-web.sh) and additionally provides no-op
  stubs for `DiskIO_Load`/`DiskIO_Unload`/`UIUGens_Unload` (SC_Stubs.cpp:380),
  implemented independently before this upstream change. The remaining delta
  (a separate `NO_X11` guard for `UIUGens_Unload`) is moot here: the stubs
  make both unloads no-ops on every SuperSonic target.
- PR #7548 is part of upstream's wasm-port work (PR #7428 lineage) — its
  non-core files are not backport sources regardless.

**Testing:** No code changed, so no build/test run required.

---

### No-op sync — upstream's own scsynth.wasm port (2026-06-08)

Reviewed `a27ec6c01..b70e7ab7e` (45 upstream commits). **Nothing backported** — every
scsynth-relevant commit is either already present in SuperSonic (implemented
independently) or not applicable.

The notable finding: the entire batch of "relevant" commits is an **alternative
scsynth.wasm port** ([PR #7428](https://github.com/supercollider/supercollider/pull/7428),
`wasm-audio-worklet`). It targets a WebAudio driver / Emscripten build and takes a
different approach from SuperSonic's AudioWorklet architecture, so its changes don't
apply here.

**Already present (SuperSonic did it independently, its own way):**
- `7a2d326a1` "add endian for wasm" — `SC_Endian.h` already has the `#elif defined(__EMSCRIPTEN__)` block.
- `7e681d089` "remove ReplyAddress.mAddress for wasm" — SuperSonic uses the `kWeb` protocol and has no network address at all: the member is `World* mWorld`, the World the message came to, which names the instance whose host answers (`scsynth_dsp.cpp`: `reply_to_host`). Upstream removes the member entirely.
- `c68cdbbd3` "fix excessive parameters on init-rate UGen constructors" — the param-drop (`void Foo_Ctor(Unit*)` instead of `(Unit*, int)`, which crashes on wasm via fn-pointer signature mismatch) is **already present** in `DelayUGens.cpp`. ⚠️ **Do NOT cherry-pick this commit**: it also reverts `RadiansPerSample_Ctor` back to `unit->mWorld->mFullRate.mRadiansPerSample`, which would regress the per-Graph reblock/resample lookup (`unit->mParent->mFullRate->mRadiansPerSample`) adopted in the 2026-04-25 sync. This is an ordering artifact — c68cdbbd3 was authored before the reblock PR but merged after it.

**Not applicable (upstream's wasm port / build / dynamic loading):**
- `6dad9cae6` WebAudio driver backend (`SC_WebAudio.cpp`) — SuperSonic excludes this in `build-web.sh`.
- `200abb9da` remove NOVA_TT_PRIORITY_RT / `06223d7f1` add webaudio api — `SC_CoreAudio.cpp/.h` driver path.
- `d331037f6` dummy `main()` — SuperSonic has no main; `scsynth_main.cpp` excluded.
- `4ae4513ea` "add plugins to scsynth wasm build" — wraps DiskIO in `#ifndef __EMSCRIPTEN__`; SuperSonic already excludes DiskIO via no-op stubs in `SC_Stubs.cpp` (`DiskIO_Load`/`DiskIO_Unload`/`UIUGens_Unload`) plus source removal.
- `dc04b92a0` "do not skip .so files" (#7484) — Linux dynamic plugin loading; SuperSonic stripped all dynamic-loading infra (2026-02-25) and builds `-DSTATIC_PLUGINS`.
- `640babcd3` add OscMessageBuilder (`platform/wasm/SC_WebOsc.cpp`) — their port's OSC builder; SuperSonic excludes `SC_WasmOscBuilder.cpp`.
- Plus sclang (new lexer #7394), supernova, CMake, and HelpSource commits in the wider 45.

**Testing:** No code changed, so no build/test run required.

---

### Synth reblocking and upsampling (2026-04-25)

Applied SuperCollider PR #7402 (commit a27ec6c01).

**Feature summary:**
- Per-Synth `Reblock(N)` and `Resample(factor)` — a SynthDef can now run at a different block size and/or sample rate than the server. The factor can be a constant or a Synth Control.
- SynthDef v3 format extended with 4 new fields: `mBlockSize`, `mBlockSizeIndex`, `mResampleFactor`, `mResampleIndex`. Old v3 fixtures (compiled before this PR) are not compatible — the new reader expects these 16 bytes.
- Plugin API version bumped 5 → 6 (upstream notes the bump may be temporary; will likely revert to 4 once 3.15 stabilises).

**Applied:**
- **SC_Graph.h** (header): added `mFlags`, `mNumTicks`, `mTickCounter`, `mFullRate*`, `mBufRate*` fields. Moved `mSubsampleOffset` next to `mSampleOffset`. Preserved SuperSonic's `int` typedef preference (instead of upstream's `int32`).
- **SC_InterfaceTable.h**: bumped `sc_api_version` 5 → 6 with upstream's transitional comment. SuperSonic's `ss_log` decl and `DefineSimpleUnit` macro variant preserved (different region).
- **SC_Unit.h**: `FULLRATE`/`FULLBUFLENGTH`/`FULLSAMPLEDUR` macros now read from `mParent->mFullRate->...` (per-Graph rate) instead of `mWorld->mFullRate.X`. Added `REBLOCK_OR_RESAMPLE` macro. Required for reblock/resample correctness — UGens must use these macros to pick up the local rate.
- **ErrorMessage.hpp**: added API version 4 → "3.15" entry.
- **SC_GraphDef.cpp/.h**: read 4 new fields when `inVersion > 2`, default to `(0, 0, 1.0, 0)` for older versions.
- **SC_Prototypes.h** + **SC_Unit.cpp**: `Unit_New` now takes `Graph* graph`. The unit's `mRate` is now `graph->mFullRate` or `graph->mBufRate` (per-Graph) instead of `inUnitSpec->mRateInfo` (global). Note `mRateInfo` is still set up in `SC_GraphDef.cpp` but is now effectively dead code.
- **SC_Graph.cpp**: new `Graph_Ctor` block (~100 lines) reads `mBlockSize`/`mResampleFactor` from the GraphDef (or from a Synth Control if they're negative), allocates per-Graph `Rate*` via `World_Alloc` only when reblock/resample is requested, otherwise points to `inWorld->mFullRate`/`mBufRate`. `Graph_Dtor` frees the allocated rates if non-shared. `Graph_Calc` and `Graph_CalcTrace` wrap their existing loops in an outer `for k < numTicks` to drive sub-block ticks. `Graph_New` reformatted (signature on one line, comment moved out). SuperSonic's `Graph_InitUnits` split, `ss_log` substitutions, and `[Graph_New] ERROR` log all preserved.
- **SC_MiscCmds.cpp**: factored `meth_s_new` and `meth_s_newargs` into a shared `meth_s_do_new(...)` per upstream. SuperSonic's eager `Graph_InitUnits(graph)` call (commit `7438a8fe2`) moved into the unified function — both `s_new` and `s_newargs` still get eager init, now from a single call site. Note: upstream removed the `Node_RemoveID(replaceThisNode)` call from case 4 (replace) — `Node_Replace → Node_Delete → Graph_Dtor → Node_Dtor` still emits `kNode_End` with the original node ID, which is what the SAB mirror expects.
- **DelayUGens.cpp**: `RadiansPerSample_Ctor` now reads `unit->mParent->mFullRate->mRadiansPerSample` instead of `mWorld->mFullRate.mRadiansPerSample`. SuperSonic's ctor signature (no `inNumSamples`) preserved.
- **IOUGens.cpp**: 1091-line rewrite — every IO UGen (`In`, `Out`, `XOut`, `OffsetOut`, `ReplaceOut`, `LocalIn`, `LocalOut`, `AudioControl`, `LagControl`, `LagIn`, `InFeedback`, `InTrig`, `SharedIn`, `SharedOut`) gains a `_reblock` variant and per-channel `m_busTouchedCache` for first-tick buffer state. AudioBusGuard improved (privatised + `isValid()`). SuperSonic's `extern "C"` before `PluginLoad(IO)` preserved.

**v3 SynthDef fixtures recompiled:**
- `test/synthdefs/versions/test_simple_v3.scsyndef` (214 → 230 bytes)
- `test/synthdefs/versions/test_multi_v3.scsyndef` (514 → 530 bytes)
- `packages/supersonic-scsynth-synthdefs/synthdefs/u_cmd_test.scsyndef` (130 → 146 bytes)
- `packages/supersonic-scsynth-synthdefs/synthdefs/number.scsyndef` (106 → 122 bytes)

Each gained 16 bytes per def: `00 00 00 00` (mBlockSize=0) + `00 00 00 00` (mBlockSizeIndex=0) + `3F 80 00 00` (mResampleFactor=1.0 BE) + `00 00 00 00` (mResampleIndex=0). The v3 per-def size header was bumped accordingly. Compiled with sclang built from supercollider commit `a27ec6c01`.

**WASM Adaptations:**
- New error/warning prints in `Graph_Ctor` (block size out of range, resample factor not power-of-two, etc.) use `ss_log` instead of upstream's `scprintf`.
- `Graph_CalcTrace` debug output uses `ss_log`.

**Skipped (not applicable):**
- `SCClassLibrary/Common/Audio/SynthDef.sc`, `Reblock.sc`, `Resample.sc` — sclang only.
- `HelpSource/` schelp files — not in SuperSonic.
- `testsuite/classlibrary/TestReblock.sc`, `TestResample.sc` — sclang test suite.
- `server/supernova/sc/*` — supernova not in SuperSonic.

**Testing:**
- Native: 6480 assertions, 579 test cases passed.
- Web (Playwright): 1358 passed, 60 skipped, 0 failed across SAB and postMessage modes (pre-feature-tests).
- Existing v3 synthdef tests (`test/synthdef_versions.spec.mjs`) verified that the new format reads correctly.
- New `test/reblock_resample.spec.mjs` (22 tests across SAB+PM, 1 skipped in PM where audio capture is unavailable). Probe-based: each fixture writes `BlockSize.ir` and `SampleRate.ir` to two control buses, the test reads them via `/c_get` and asserts the *observed* per-Graph rate matches the requested Reblock/Resample. This is what proves the feature is actually wired up — a no-op Reblock would still produce audio, but only the rate observation distinguishes "feature is active" from "feature was silently ignored". Coverage:
  - 6 constant configurations (baseline, Reblock(32), Reblock(64), Resample(2), Resample(4), Reblock(32)+Resample(2))
  - 2 control-driven Reblock cases (default + override via `/s_new` args)
  - 2 control-driven Resample cases (default + override)
  - 1 audio-output smoke test for combined Reblock+Resample (SAB only)
- Fixtures generated by `test/synthdefs/compile_reblock_resample_synthdefs.scd` and committed to `test/synthdefs/reblock_resample/`.

**Upstream:**
- https://github.com/supercollider/supercollider/commit/a27ec6c01ac78fba2967c136ba8cfc94414d1c61
- https://github.com/supercollider/supercollider/pull/7402

---

### Convolution UGen fixes (2026-03-18)

Applied SuperCollider PR #7418 (commit b365366bc).

**Applied:**
- **Convolution.cpp**: `ConvGetBuffer()` changed `uint32 bufnum` parameter to `int32` — negative buffer numbers (invalid) previously wrapped to huge positive values and indexed out of bounds. Added explicit negative check. Also changed `uint32` to `int32` for buffer number variables throughout Convolution2, Convolution2L, StereoConvolution2L, and Convolution3 constructors and next functions. Added missing null check after `ConvGetBuffer()` in `Convolution3_next_a`.

**Skipped:**
- Test file changes (`testsuite/classlibrary/TestUGen_RTAlloc.sc`) — not applicable

**Upstream:**
- https://github.com/supercollider/supercollider/commit/b365366bc
- https://github.com/supercollider/supercollider/pull/7418

---

### ISPOWEROFTWO fix for zero (2026-03-14)

Applied SuperCollider PR #7409 (commit d991af0b8).

**Applied:**
- **clz.h**: `ISPOWEROFTWO(0)` now correctly returns false. The previous implementation `(x & (x-1)) == 0` returned true for 0, which is not a power of two.

**Upstream:**
- https://github.com/supercollider/supercollider/commit/d991af0b8642eab4ca3e114b5e2d2c7ccfbe86d3
- https://github.com/supercollider/supercollider/pull/7409

---

### Plugin command and unit command extensions (2026-03-12)

Applied SuperCollider PR #7405 (commit 613f26f9) which adds extended plugin commands, async unit commands, and Graph refcounting.

**New Plugin API (v4 → v5):**
- `DoAsynchronousCommandEx` — async plugin commands with reply address passed to stage functions
- `DefineUnitCmdEx` — unit commands with reply address (for async unit commands)
- `DoAsyncUnitCommand` — async unit commands with Graph refcounting to keep the graph alive

**Applied:**
- **SC_Command.h** (NEW): Central typedef declarations for command function types, extracted from multiple headers
- **SC_InterfaceTable.h**: API version bumped to 5, added function pointers and macros for new functions
- **SC_Graph.h**: Added `int32 mRefCount` to Graph struct
- **SC_Graph.cpp**: Added `Graph_AddRef`, `Graph_Release`, `Graph_Delete`, `Graph_HasParent`. Made `Graph_Dtor` static. Added `mRefCount = 1` in Graph_Ctor. Updated `Graph_QueueUnitCmd` to pass ReplyAddress
- **SC_Node.cpp**: Added null-parent guard in `Node_Remove`. Changed `Node_Delete` to call `Graph_Delete` instead of `Graph_Dtor`
- **SC_UnitDef.h**: `UnitCmd` struct now uses union for `mFunc`/`mFuncEx` with `mHasFuncEx` bool
- **SC_UnitDef.cpp**: Templated `UnitDef_DoAddCmd`. Added `UnitDef_AddCmdEx`, `Unit_RunCommand`. Updated `Unit_DoCmd` to pass ReplyAddress
- **SC_Prototypes.h**: Updated declarations for new graph functions and async command functions
- **SC_SequencedCommand.h**: Templated `AsyncPlugInCmd_<StageFn>` with `if constexpr` stage dispatch. Added `AsyncUnitCmd` class with Graph refcounting
- **SC_SequencedCommand.cpp**: Added `PerformAsynchronousCommandEx` and `PerformAsyncUnitCommand`. Full `AsyncUnitCmd` implementation
- **SC_MiscCmds.cpp**: `meth_u_cmd` now passes reply address to `Unit_DoCmd`
- **SC_World.cpp**: Registered new function pointers in interface table
- **SC_GraphDef.h**: Removed redundant typedef
- **SC_Lib_Cintf.cpp**: Added DemoUGens plugin loading
- **DemoUGens.cpp**: Updated to match upstream — uses `DoAsynchronousCommandEx`, adds `UnitCmdDemo` with async `testCommand`, `DefineDtorUnit`, destructor with `SendMsgFromRT`

**WASM Adaptations:**
- `ss_log` used for error messages in `PerformAsyncUnitCommand` (instead of upstream `scprintf`)
- `DemoUGens_Load` declared outside `extern "C"` block in `SC_Lib_Cintf.cpp` to match C++ linkage of `PluginLoad()` macro
- In WASM NRT mode (`mRealTime=false`), `CallEveryStage()` processes all async command stages synchronously — no RT/NRT thread interleaving. This means concurrent synth free during async commands cannot happen

**Testing:**
- Compiled `u_cmd_test` and `number` test synthdefs using sclang 3.15.0-dev (commit 613f26f9)
- 24 new Playwright tests (12 per mode) across SAB and postMessage covering:
  - Async plugin commands: success with /done, failure with no /done, minimal args
  - Synchronous unit commands: setValue queued and non-queued
  - Async unit commands: success /done, failure no /done, concurrent free safety, multiple commands
  - Graph refcounting: null parent guard, ID reuse after async free, rapid create-command-free cycles

**Upstream:**
- https://github.com/supercollider/supercollider/commit/613f26f9549693f1d3032145048f1fc14a863981
- https://github.com/supercollider/supercollider/pull/7405

---

### SynthDef v3 format support (2026-03-09)

Applied SuperCollider PR #7395 (commit 99be55460) which introduces SynthDef version 3 and substantially improves the GraphDef parser.

**Format Change:**
- v3 adds a 4-byte size field before each synthdef definition, enabling forward-compatible parsing. Parsers can skip unknown fields in future versions without breaking.

**Applied:**
- **ReadWriteMacros.h**: All buffer-based read functions now take `const char*& buf, const char* end` and perform bounds checking via `checkBufferSpace()`. Fixes UB on truncated data. Return types corrected (e.g. `readInt8` returns `int8` not `int32`).
- **SC_GraphDef.cpp**: Major refactor:
  - Unified `GraphDef_Read`/`GraphDef_ReadVer1` into single version-aware `GraphDef_Read` with `readCount()` helper
  - Unified `calcParamSpecs`/`calcParamSpecs1`, `ParamSpec_Read`/`ParamSpec_ReadVer1`, `InputSpec_Read`/`InputSpec_ReadVer1`, `UnitSpec_Read`/`UnitSpec_ReadVer1`
  - v3 support in `GraphDefLib_Read` with per-definition size field parsing
  - `GraphDefLib_Read` and `GraphDef_Recv` signatures changed to take `const char* buffer, size_t size`
  - `malloc`/`calloc`/`free` replaced with `new`/`delete` throughout
  - `std::unique_ptr` with custom deleter for exception-safe GraphDef cleanup
  - `BufColorAllocator` modernized from raw arrays to `std::vector`
  - Throws on invalid magic/version instead of silently returning
- **SC_GraphDef.h**: `GraphDef_Recv` signature updated (adds `size_t size` parameter)
- **SC_SequencedCommand.h**: Added `mSize` field to `RecvSynthDefCmd`
- **SC_SequencedCommand.cpp**: `RecvSynthDefCmd` stores and passes buffer size through to `GraphDef_Recv`

**JS Changes:**
- **js/lib/synthdef_parser.js**: `extractSynthDefName` updated to handle v3 format (name offset is 14 instead of 10 due to size field prefix)

**WASM Adaptations:**
- Kept `ss_log` instead of upstream `scprintf`
- Kept `g_lastGraphDefError` static for Emscripten exception handling
- Kept `std::string* outErrorMsg` parameter on `GraphDef_Recv` for error reporting to JS

**Filesystem code guarded:**
- Wrapped filesystem-based synthdef loading in `#ifndef __EMSCRIPTEN__`: `load_file`, `GraphDef_Load`, `GraphDef_LoadDir`, `GraphDef_LoadGlob` (SC_GraphDef.cpp/.h), `LoadSynthDefCmd`, `LoadSynthDefDirCmd` (SC_SequencedCommand.h/.cpp), `meth_d_load`, `meth_d_loadDir` (SC_MiscCmds.cpp), `World_LoadGraphDefs` body (SC_World.cpp)
- Code inside guards matches upstream exactly (uses `scprintf`, not `ss_log`) for easy future syncing

**Bug Fix:**
- Bounds checking on all buffer reads now prevents server crashes from truncated/corrupted synthdef data. Previously, truncated v2 synthdefs could crash the WASM server by reading past buffer boundaries.

**Testing:**
- Compiled v1, v2, and v3 test fixtures using sclang 3.15.0-dev (commit 99be55460)
- 36 new Playwright tests across SAB and postMessage modes covering:
  - Loading and name extraction for all versions
  - Synth creation and control for all versions
  - Synthdef count verification for all versions
  - Corruption resilience (truncated data) for all versions

**Upstream:**
- https://github.com/supercollider/supercollider/commit/99be55460
- https://github.com/supercollider/supercollider/pull/7395

---

### World_Cleanup ordering fix + dead code removal (2026-02-25)

Reviewed upstream commits 5076833 and 71813a9.

**Applied:**
- **SC_World.cpp**: Moved `deinitialize_library()` call from before `Group_DeleteAll()` to after it, matching upstream commit 5076833. This fixes a bug where plugins could be unloaded while nodes still reference them during cleanup.
- **SC_Lib_Cintf.cpp**: Removed ~150 lines of dead dynamic-loading code (`PlugIn_Load`, `PlugIn_LoadDir`, `checkAPIVersion`, `checkServerVersion`, `open_handles`, directory scanning, Apple mach-o preloading). SuperSonic always compiles with `-DSTATIC_PLUGINS` so none of this code could execute. Also removed unused includes (`dirent.h`, `dlfcn.h`, `libgen.h`, `filesystem`, `iostream`, etc.).

**Skipped (not applicable to WASM):**
- Plugin loading rework (71813a9) — dynamic loading infrastructure changes
- CoreAudio boost→std::optional migration — platform-specific audio driver code

**Upstream commits:**
- https://github.com/supercollider/supercollider/commit/5076833
- https://github.com/supercollider/supercollider/commit/71813a9

---

### Plugin API v4 Update (2026-01-25)

Applied SuperCollider PR #7329 which converts the Plugin API from C++ to C:

**Key Changes:**
- API version bumped from 3 to 4
- Replaced C++ `SCFFT_Allocator` virtual class with C struct using function pointers
- Changed `bool` to `SCBool` typedef (uint8_t in C, bool in C++)
- Changed `int` to `int32` for explicit sizing
- Changed C++ references to C pointers (`FifoMsg&` → `FifoMsg*`, `ScopeBufferHnd&` → `ScopeBufferHnd*`, `SCFFT_Allocator&` → `SCFFT_Allocator*`)
- Removed `bool mUnused0` field from InterfaceTable
- Added `SC_INLINE` macro for C/C++ compatible inline functions
- Added `kSCTrue`/`kSCFalse` enum constants

**Files Modified:**
- `dsp/scsynth/synth/include/common/SC_Types.h`
- `dsp/scsynth/synth/include/common/SC_fftlib.h`
- `dsp/scsynth/synth/common/SC_fftlib.hpp` (new - private header)
- `dsp/scsynth/synth/common/SC_fftlib.cpp`
- `dsp/scsynth/synth/include/plugin_interface/SC_InterfaceTable.h`
- `dsp/scsynth/synth/include/plugin_interface/SC_World.h`
- `dsp/scsynth/synth/include/plugin_interface/SC_Unit.h`
- `dsp/scsynth/synth/include/plugin_interface/SC_FifoMsg.h`
- `dsp/scsynth/synth/server/SC_World.cpp`
- `dsp/scsynth/synth/server/SC_Prototypes.h`
- `dsp/scsynth/synth/server/SC_SequencedCommand.h`
- `dsp/scsynth/synth/server/SC_SequencedCommand.cpp`
- `dsp/scsynth/synth/plugins/DelayUGens.cpp`

**Benefits for WASM:**
- Eliminates C++ vtable overhead for FFT allocator
- Simpler function pointer dispatch (better for WASM indirect calls)
- C-compatible plugin interface enables future C plugin support

**Upstream PR:** https://github.com/supercollider/supercollider/pull/7329
**Commit:** 765ac9982ebca76079f75db9555a940fa2e8f35c

---

### Verification: SuperCollider 3.14.1 (2025-11-24)

Verified SuperSonic is aligned with SuperCollider 3.14.1 (released 2025-11-23):

**Analysis:**
- Examined all commits between last sync (2025-09-25) and Version-3.14.1 tag
- Found 3 server directory commits:
  1. fdd4db02f1 - portaudio CMake cleanup (build system only - skipped)
  2. 04a9350261 - Boost CMake integration (build system only - skipped)
  3. 66b74c05f9 - /g_dumpTree end delimiter (already applied with ss_log adaptation)

**3.14.1 Release Content:**
- Single sclang fix: keyword arguments crash (PR #7206)
- No scsynth or plugin changes since 3.14.1-rc2
- Not applicable to SuperSonic (sclang-only)

**Conclusion:** No changes needed. SuperSonic is current with all relevant upstream changes.

### Last major sync (2025-10-20)

Applied:
- 20 new commits
- 9 commits found already applied
- 13 commits marked not applicable

Key fixes included:
- EnvGen timing bug (counter_fractional)
- 16 UGen initialization fixes
- Server infrastructure (/g_dumpTree delimiter)
- Code quality improvements (Fill→Clear, macros)

See `BACKPORT_COMPLETION_SUMMARY.md` for full details.

---

## Tips for Future Maintainers

1. **Batch related fixes together** - Apply all initialization fixes in one session
2. **Trust but verify** - Even if commit message matches, check the actual code
3. **Document adaptations** - Note every change made to fit the guest (Boost-free conversions, `#ifdef CLOCKWORK_GUEST` blocks)
4. **Test critical fixes** - EnvGen, triggers, delays are high-risk areas
5. **Keep upstream links** - Future maintainers need to trace back to original PRs
6. **Update this guide** - Add new patterns, pitfalls, or workflow improvements
7. **Use `cherry-pick --no-commit` (or a path-remapped `git apply`) when possible** - Applies the upstream change exactly; the maintainer's commit carries the attribution
8. **Never commit** - Leave the sync uncommitted for the maintainer to review and commit

---

## Intentionally Excluded Features

Some upstream features are excluded due to AudioWorklet constraints:

- ❌ **Link UGens** (`server/plugins/LinkUGens.cpp`) - requires network sockets for tempo sync ([PR #6947](https://github.com/supercollider/supercollider/pull/6947))
- ❌ **Threading UGens** - no thread spawning in AudioWorklet
- ❌ **Disk I/O UGens** (DiskIn, DiskOut, VDiskIn) - no filesystem access
- ❌ **OSC Network UGens** (SendReply via UDP) - no network sockets

## Preprocessor Conventions for Upstream Files

SuperSonic uses two preprocessor guards in upstream scsynth files. Each serves a distinct purpose for upstream sync.

### `#ifdef CLOCKWORK_GUEST` — Fork Divergence

Marks where SuperSonic intentionally diverges from upstream scsynth. The original upstream code is preserved in the `#else` branch for merge reference. `CLOCKWORK_GUEST` is defined for every target by `dsp/scsynth/CMakeLists.txt` (it replaced the old `SUPERSONIC` guard when clockwork was extracted).

```bash
# Find all fork divergence points
grep -rn "CLOCKWORK_GUEST" dsp/scsynth/synth/
```

**During upstream syncs:** Update the `#else` branch to match upstream. Then check whether the `CLOCKWORK_GUEST` branch needs corresponding changes.

Current `CLOCKWORK_GUEST` sites in upstream files:

- **SC_Constants.h**: `constexpr` constants (upstream uses runtime `const` with `std::acos` etc.)
- **SC_World.cpp**: the guest's doors to the host (`guest_doors.h`, implemented in `scsynth_dsp.cpp`) and `sc_malloc`/`sc_free` on the instance's heap; the constant interface table (see the plural-guest section below)
- **SC_fftlib.cpp**, **Samp.cpp**, **SC_Complex.h**: the lookup tables are constants (plural-guest section below); upstream's load-time filling stays in the `#else`/`#ifndef` branches
- **SC_InterfaceTable.h**: `DefineSimpleUnit` macro (without trailing semicolon); the constant table's declaration
- **SC_Lib.cpp**: direct `SendFailure` error reporting (upstream uses staged `CallSendFailureCommand`)
- **SC_ReplyImpl.hpp**: `kWeb` protocol enum value
- **SC_OSC_Commands.h**: `cmd_b_allocPtr` and `cmd_supersonic_piano_wavetable` command numbers
- **LFUGens.cpp**: signed squared/cubed envelope warps (sonic-pi#169) + zero-safe exponential warp endpoints (sonic-pi#881) — `sc_signed_sqrt`/`sc_signed_square`/`sc_exp_safe` helpers, EnvGen segment init/next/fill, duplicated `GET_ENV_VAL` macro
- **DemandUGens.cpp**: signed squared/cubed + zero-safe exponential envelope warps — helpers + demand-rate envelope init/next (sonic-pi#169, sonic-pi#881)
- Empty `#ifdef CLOCKWORK_GUEST` blocks in SC_Graph.cpp, SC_Lib.cpp and SC_MiscCmds.cpp are where the old `ss_log` declarations were.

### Plural guest — the World carries its instance (2026-11-05)

scsynth declares `DSP_INSTANCES_ANY`: any number of it in one process, held
to "no mutable variable with static storage" by clockwork's
`scripts/check-guest-globals.sh` and SuperSonic's ratchet
(`scripts/check-guest-globals.sh`, `scripts/guest-globals.budget` at 0, the
`guest-globals` job in `native.yml`), and to rendering beside another engine
exactly what it renders alone by `test/native/test_plural_engines.cpp` (two
in lockstep, three at once on three threads, the latter under ThreadSanitizer
in CI) and by the whole pumped suite run with `SUPERSONIC_TEST_ENGINES=3`
(docs/BUILDING.md, "Native tests"): three engines per case, each held to the
first block for block and reply for reply. Upstream scsynth is one per process, so
its statics had to go somewhere, and they went to three places. Every change
in an upstream file carries the comment marker **`SuperSonic (plural guest)`**
(`grep -rn "plural guest" dsp/scsynth/synth`), and a sync that brings in a new
static of any of these kinds treats it the same way:

1. **Per-World state → `HiddenWorld`** (`SC_HiddenWorld.h`). One block of
   fields, all SuperSonic's: `mGuest` (the instance, `guest_doors.h`),
   `mGuestMalloc`, the real-time pool's first area and arena area, the seeds
   (`mSeedBase`, `mSeedCounter`), `mMissingNodeID`, the `Node_SendReply`
   counters, `mDumpTabCount`, `mLastGraphDefError`, and the **registries**
   upstream keeps process-wide: `mInterfaceTable` (this World's copy of the
   table, naming the World), `mCmdLib`, `mCmdArray`, `mUnitDefLib`,
   `mBufGenLib`, `mPlugInCmds`, `mGroupNodeDef`. `initializeLibrary(World*)`
   builds them from the plugins' loads and `deinitializeLibrary(World*)`
   frees them (`SC_Lib_Cintf.cpp`).
2. **Constants** where upstream fills a table at load. The sine tables
   (`Samp.hpp`), the polar LUTs (`SC_Complex.h`) and the FFT windows and
   cosine tables (`SC_fftlib.h`) are `const` arrays generated by
   `scripts/gen-scsynth-tables.sh` into `dsp/scsynth/scsynth_tables.cpp`
   with upstream's own formulas; `test/native/test_scsynth_tables.cpp` holds
   the data to the formulas. The interface table `gInterfaceTable` is a
   `const` with a designated initializer in `SC_World.cpp`, the same entries
   `InterfaceTable_Init` (kept in the `#else`) assigns. `kFSQRT2M1` /
   `kDSQRT2M1` are literals. The Green FFT is the one backend on every
   target (`SC_FFT_GREEN`), so no vDSP setups or scratch.
3. **A leading `World*` (or `InterfaceTable*`) argument** on every function
   that reached a static. The function keeps its upstream name and body;
   only the first argument is new, so an upstream diff applies with a
   one-line conflict at most:
   - `World_New(options, SupersonicGuest*, char* outReason, size_t)` (the
     reason replaces `World_NewError`), `EngineCore_New` likewise
   - `zalloc(World*, n, size)`, `zfree(World*, ptr)`, `bufAlloc(World*, …)`
     and `fBufAlloc`; `sc_malloc`/`sc_free`/`malloc_alig`/`free_alig` in
     `SC_World.cpp`; `guest_heap.h`'s `guest_new`/`guest_delete`/… take the
     World, `GuestAllocator` and `GuestMalloc` hold it
   - `server_timeseed(World*)` and `fRanSeed(World*)`
   - `scprintf(World*, fmt, ...)` and `fPrint(World*, fmt, ...)`; the `Print`
     macro passes `unit->mWorld` (section "Print Functions" above)
   - `SC_ErrorString(err, str, missingNodeID)`
   - `GraphDef_Free(World*, def)`, `checkArrayCount`/`readArrayCount`/
     `CheckInputSpecs`/`UnitSpec_Read` with `World*`
   - `AllocPool(NewAreaFunc, FreeAreaFunc, void* areaCtx, …)`: the area
     callbacks take the context (`SC_AllocPool.h`)
   - `ReplyAddress::mWorld` (`SC_ReplyImpl.hpp`) in place of the address
     placeholder: the World a message came to, whose instance answers
   - `UnitDef_Create`, `UnitDef_AddCmd(Ex)`, `PlugIn_DefineCmd`,
     `BufGen_Create`, `NewCommand`, `initMiscCommands`, `GroupNodeDef_Init`,
     `Add/Remove/Get{UnitDef,BufGen,PlugInCmd}`: a `World*` or the
     `InterfaceTable*` of the World
   - the `Define*` macros in `SC_InterfaceTable.h` register through
     `inTable` (PluginLoad's argument), and every plugin's `ft` is
     `static const InterfaceTable* const ft = &gInterfaceTable;` with its
     `ft = inTable;` line gone; a load function's table argument must be
     named `inTable`
   - the doors (`guest_doors.h`) all take the World:
     `supersonic_guest_alloc_bytes(World*, …)`, `supersonic_assets_*`,
     `supersonic_returns_*`, `supersonic_flush_schedule`,
     `supersonic_scsynth_session_clock`/`block_ntp`,
     `supersonic_scope_write`, the piano table, the node-tree mirror
     (`supersonic_node_tree(World*)`, `node_tree.h`)

Removed rather than adapted, because the engine cannot run them: engine-side
synthdef file loading (`GraphDef_Load`/`LoadDir`/`LoadGlob`, `load_file`,
`World_LoadGraphDefs`, `SC_Filesystem`, the `LoadSynthDef(Dir)Cmd` bodies
under `CLOCKWORK_GUEST`), `SetPrintFunc`/`gPrint` under `CLOCKWORK_GUEST`,
TLSF (nothing linked it). `host/scsynth_synthdef_dirs.cpp` is where `-D`
looks now, in the host.

What a sync does with a new upstream static: a table filled at load becomes
a constant (add it to the generator and the test); state a World owns goes
into `HiddenWorld`; a function that reaches either gains the `World*`.

### Boost-free conversions — global, unconditional divergence

SuperSonic carries **no Boost** (the vendored bcp subset was removed 2026-08-04;
there is nothing for a `boost/...` include to resolve against). Unlike the
`#ifdef CLOCKWORK_GUEST` sites above, these divergences are deliberately
**unconditional** — an `#else` branch preserving the upstream Boost code could
never compile here, so this table is the merge reference instead.

**During upstream syncs:** apply these mechanical conversions to any incoming
upstream code that uses them:

| Upstream (Boost) | SuperSonic replacement |
|---|---|
| `boost::optional<T>` / `<boost/optional.hpp>` | `std::optional<T>` / `<optional>` |
| `boost::enable_if_c<C, T>::type` / `boost::disable_if_c<C, T>::type` | `std::enable_if<C, T>::type` / `std::enable_if<!C, T>::type` (`<type_traits>`) |
| `<boost/predef/hardware.h>` + `BOOST_HW_SIMD_X86 >= BOOST_HW_SIMD_X86_SSE_VERSION` | `defined(__SSE__) \|\| defined(_M_X64) \|\| (defined(_M_IX86_FP) && _M_IX86_FP >= 1)` |
| `boost::sync::semaphore` (via the old NativeShim stub) | `sc::sync::semaphore` — no-op stub in `dsp/scsynth/synth/include/common/SC_QuitSemaphore.hpp` |
| `boost::alignment::aligned_alloc/aligned_free` (in `malloc_aligned.hpp`) | `_aligned_malloc/_aligned_free` (Windows) / `posix_memalign` + `free` (elsewhere) |
| `boost::iequals` (in `SC_SndFileHelpers.hpp`) | local ASCII `iequals` helper defined in the same file |

Files converted (2026-08-04): `plugins/{Pan,Trigger,BinaryOp,Delay,LF,IO,UnaryOp}UGens.cpp`,
`server/SC_CoreAudio.h`, `server/SC_World.cpp`,
`server/SC_HiddenWorld.h`, `common/malloc_aligned.hpp`, `common/SC_SndFileHelpers.hpp`.
Upstream replaced `boost::alignment::is_aligned` with its own `sc::is_aligned` (`sc_align.hpp`, develop 374195d), which SuperSonic now uses as upstream does.

Never reintroduce a `boost/` include into `dsp/scsynth/synth` — the build has no
resolver for it, and keeping the engine Boost-free is part of keeping the
dependency surface auditable (see the licence boundary above).

### `#ifndef __EMSCRIPTEN__` — Platform Capability

Guards upstream code that requires APIs unavailable in WASM (filesystem, shared memory IPC, threading primitives). These are NOT SuperSonic-specific changes — they're platform exclusions.

```bash
# Find all platform guards
grep -rn "__EMSCRIPTEN__" dsp/scsynth/
```

**During upstream syncs:** Update the guarded code to match upstream exactly. Don't skip these blocks — they contain the upstream code that native builds use.

Current `__EMSCRIPTEN__` sites in upstream files:

- **SC_CoreAudio.h**: `SC_AUDIO_API_WEBAUDIO` selection
- **SC_Endian.h**, **SC_Platform.h**: wasm endianness and `SCP_TARGET_WASM`

SuperSonic's own files use it too: **scsynth_dsp.cpp**.

---

## Questions?

If uncertain about a commit:

1. **Check the upstream PR** - Often has discussion about scope/impact
2. **Ask on SuperCollider forums** - Community can clarify intent
3. **When in doubt about a _fix_, apply it** - Easier to revert than to miss a critical fix. **But never put upstream code in clockwork** - see the [License boundary](#license-boundary-upstream-code-goes-into-supersonic-never-into-clockwork).
4. **Test in browser** - Some issues only manifest in WASM environment

---

**Last Updated**: 2026-10-30
**Maintainer**: See git log for recent contributors
**Upstream**: https://github.com/supercollider/supercollider
