/*
    SuperSonic - SuperCollider AudioWorklet WebAssembly port
    Copyright (c) 2025 Sam Aaron

    Based on SuperCollider by James McCartney and community
    GPL v3 or later
*/

/*
 * The three entry points of buffer_commands.cpp.
 *
 * Why these exist at all: /b_alloc allocates a buffer for the engine, and none
 * of these do. On web JavaScript decodes a sample and passes the block in; on
 * native the sample loader reads it on its own I/O thread. Both then need to
 * hand the engine memory it did not allocate.
 */
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "synth/include/plugin_interface/SC_SndBuf.h"

struct World;

extern "C" {

// Buffer information structure for queries
typedef struct {
    int bufnum;
    int frames;
    int channels;
    int samples;
    double samplerate;
} buffer_info_t;

// Guard frames allocated around a sample's audio. They are constants and
// inline functions in this header because two files need them:
// buffer_commands.cpp, which applies them, and front/supersonic_commands.cpp,
// which lays out the buffer. In a sandboxed build the front end is native
// and is not linked with the guest, so it cannot call a function defined in
// buffer_commands.cpp.
#define SUPERSONIC_BUFFER_GUARD_BEFORE 3u   // frames before the start, read by cubic interpolation
#define SUPERSONIC_BUFFER_GUARD_AFTER  1u   // frames after the end, read by linear interpolation
static inline uint32_t supersonic_buffer_guard_before(void) { return SUPERSONIC_BUFFER_GUARD_BEFORE; }
static inline uint32_t supersonic_buffer_guard_after(void)  { return SUPERSONIC_BUFFER_GUARD_AFTER; }

// Set buffer data from pre-allocated memory.
// When hasGuardSamples is true (WASM/JS path), the data pointer includes
// guard samples: [GUARD_BEFORE * ch] [audio] [GUARD_AFTER * ch]
// and buf->data is advanced past the guard prefix.
// When false, data points directly at audio with no guard frames around it.
// Returns 0 on success, -1 on error
int buffer_set_data(
    World* world,
    int bufnum,
    float* data,
    int numFrames,
    int numChannels,
    double sampleRate,
    bool hasGuardSamples
);

// Read data into existing buffer (for /b_readPtr)
// Copies from source data into buffer at specified offset
// Returns 0 on success, -1 on error
int buffer_read_data(
    World* world,
    int bufnum,
    float* data,        // Source data to copy
    int numFrames,
    int numChannels,
    int bufStartFrame,  // Offset in buffer to write to
    double sampleRate
);

// Get buffer information (for queries)
// Returns 0 on success, -1 on error
int buffer_get_info(
    World* world,
    int bufnum,
    buffer_info_t* info
);
}
