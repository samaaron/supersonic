// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2025 Sam Aaron

/**
 * BufferManager - Handles loading and managing audio buffers
 *
 * Responsibilities:
 * - Load audio files and decode with WebAudio
 * - Allocate memory in buffer pool
 * - Copy decoded audio to SharedArrayBuffer
 * - Manage concurrent buffer operations
 *
 * Supports two modes:
 * - 'sab': Direct SharedArrayBuffer access (default)
 * - 'postMessage': Buffer loading via worklet postMessage transfers
 */

import { GrowableBufferPool } from '../../clockwork/js/lib/growable_buffer_pool.js';
import { isAiff, aiffToWav } from './aiff_converter.js';

/** A 32-bit float WAV of interleaved `samples`, as a Blob. */
export function encodeFloatWav(samples, channels, sampleRate) {
    const dataBytes = samples.length * 4;
    const buf = new ArrayBuffer(44 + dataBytes);
    const v = new DataView(buf);
    const ascii = (at, text) => { for (let i = 0; i < text.length; i++) v.setUint8(at + i, text.charCodeAt(i)); };
    ascii(0, "RIFF"); v.setUint32(4, 36 + dataBytes, true); ascii(8, "WAVE");
    ascii(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 3, true);   // 3: IEEE float
    v.setUint16(22, channels, true); v.setUint32(24, sampleRate, true);
    v.setUint32(28, sampleRate * channels * 4, true); v.setUint16(32, channels * 4, true); v.setUint16(34, 32, true);
    ascii(36, "data"); v.setUint32(40, dataBytes, true);
    new Float32Array(buf, 44, samples.length).set(samples);
    return new Blob([buf], { type: "audio/wav" });
}

export class BufferManager {
    // Private configuration
    #mode;
    #sampleBaseURL;
    #assetLoader;
    #onBufferWritten = null;
    #readSlots = new Map();        // bufnum -> slots staged for /supersonic/buffer/read, freed as it answers
    #writeLock = Promise.resolve(); // /b_write, one at a time over the returns area
    #writePending = null;

    // Private implementation
    #audioContext;
    #sharedBuffer;
    #clockwork;
    #wasmMemory;
    #bufferPool;
    #allocatedBuffers;
    #pendingBufferOps;
    #bufferLocks;

    constructor(options) {
        const {
            mode = 'sab',
            audioContext,
            sharedBuffer,
            bufferPoolConfig,
            sampleBaseURL,
            maxBuffers = 1024,
            assetLoader = null,
            onBufferWritten = null,
            clockwork = null,
            wasmMemory = null,
            maxBufferMemory = null,
            bufferGrowIncrement = 32 * 1024 * 1024,
            onBufferPoolGrowth = null,
            growFn = null,
        } = options;

        this.#mode = mode;

        // Validate required dependencies
        if (!audioContext) {
            throw new Error('BufferManager requires audioContext');
        }

        // SAB mode requires SharedArrayBuffer
        if (mode === 'sab') {
            if (!sharedBuffer || !(sharedBuffer instanceof SharedArrayBuffer)) {
                throw new Error('BufferManager requires sharedBuffer (SharedArrayBuffer) in SAB mode');
            }
            if (!bufferPoolConfig || typeof bufferPoolConfig !== 'object') {
                throw new Error('BufferManager requires bufferPoolConfig (object with start, size, align)');
            }
            if (!Number.isFinite(bufferPoolConfig.start) || bufferPoolConfig.start < 0) {
                throw new Error('bufferPoolConfig.start must be a non-negative number');
            }
            if (!Number.isFinite(bufferPoolConfig.size) || bufferPoolConfig.size <= 0) {
                throw new Error('bufferPoolConfig.size must be a positive number');
            }
        }

        // postMessage mode requires bufferPoolConfig
        if (mode === 'postMessage') {
            if (!bufferPoolConfig || typeof bufferPoolConfig !== 'object') {
                throw new Error('BufferManager requires bufferPoolConfig in postMessage mode');
            }
        }

        // Validate optional dependencies
        if (!Number.isInteger(maxBuffers) || maxBuffers <= 0) {
            throw new Error('maxBuffers must be a positive integer');
        }

        this.#audioContext = audioContext;
        this.#sharedBuffer = sharedBuffer;
        this.#clockwork = clockwork;
        this.#wasmMemory = wasmMemory;
        this.#sampleBaseURL = sampleBaseURL;
        this.#assetLoader = assetLoader;
        this.#onBufferWritten = onBufferWritten;

        // Determine max pool size (user config → memory layout default → initial size)
        const effectiveMaxSize = maxBufferMemory || bufferPoolConfig.maxSize || bufferPoolConfig.size;

        const buf = (mode === 'sab')
            ? sharedBuffer
            : new ArrayBuffer(bufferPoolConfig.start + bufferPoolConfig.size);

        this.#bufferPool = new GrowableBufferPool({
            buf,
            start: bufferPoolConfig.start,
            size: bufferPoolConfig.size,
            wasmMemory: (mode === 'sab') ? wasmMemory : null,
            maxSize: effectiveMaxSize,
            growIncrement: bufferGrowIncrement,
            // In SAB mode GrowableBufferPool grows the shared memory itself.
            // In postMessage mode only the worklet has a heap to grow, and
            // asking it is `growAssets` — the same call, whatever the mode.
            growFn: (mode === 'postMessage')
                ? (growFn || ((pages) => clockwork.growAssets(pages * 65536)))
                : null,
            onGrowth: onBufferPoolGrowth,
        });

        // Create and own buffer state
        this.#allocatedBuffers = new Map();  // bufnum -> { ptr, size, pendingToken, ... }
        this.#pendingBufferOps = new Map();  // UUID -> { resolve, reject, timeout }
        this.#bufferLocks = new Map();       // bufnum -> promise chain tail

        // Guard samples prevent interpolation artifacts at buffer boundaries.
        // SuperCollider uses 3 guard samples before (for cubic interpolation) and 1 after (for linear interpolation).
        this.GUARD_BEFORE = 3;
        this.GUARD_AFTER = 1;

        // Maximum buffer count (from config)
        this.MAX_BUFFERS = maxBuffers;

        const poolSizeMB = (bufferPoolConfig.size / (1024 * 1024)).toFixed(0);
        const poolOffsetMB = (bufferPoolConfig.start / (1024 * 1024)).toFixed(0);
        if (__DEV__) console.log(`[Dbg-BufferManager] Initialized (${mode} mode): ${poolSizeMB}MB pool at offset ${poolOffsetMB}MB`);
    }

    /**
     * Hash a Float32Array via SHA-256, returning a hex string
     * @param {Float32Array} float32Array
     * @returns {Promise<string>} hex digest
     */
    async #hash(float32Array) {
        const buf = float32Array.byteOffset === 0 && float32Array.byteLength === float32Array.buffer.byteLength
            ? float32Array.buffer
            : float32Array.buffer.slice(float32Array.byteOffset, float32Array.byteOffset + float32Array.byteLength);
        const digest = await crypto.subtle.digest('SHA-256', buf);
        return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    /**
     * Fetch (if path) or convert source, decode audio, interleave with guard samples
     * @returns {Promise<{interleaved: Float32Array, numFrames: number, numChannels: number, sampleRate: number, sourceInfo: object|null}>}
     */
    async #fetchAndDecode({ source, startFrame = 0, numFrames = 0, channels = null, guards = true }) {
        let arrayBuffer;
        let sourceInfo;

        if (typeof source === 'string') {
            const resolvedPath = this.#resolveAudioPath(source);
            const sampleName = source.split('/').pop();
            arrayBuffer = await this.#assetLoader.fetch(resolvedPath, { type: 'sample', name: sampleName });
            sourceInfo = { type: 'file', path: source, startFrame, numFrames, channels };
        } else {
            arrayBuffer = source instanceof ArrayBuffer
                ? source
                : source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
            // In postMessage mode the frames live in the worklet's memory, which a reload does not keep: the bytes
            // are kept to load them from again (SuperSonic.restoreClientState), as a file is loaded again from its
            // path. A copy, because decoding takes the buffer it is given.
            sourceInfo = this.#mode === 'postMessage'
                ? { type: 'bytes', bytes: arrayBuffer.slice(0), startFrame, numFrames, channels }
                : null;
        }

        const audioBuffer = await this.#decodeAudioData(arrayBuffer);

        const start = Math.max(0, Math.floor(startFrame || 0));
        const availableFrames = audioBuffer.length - start;
        const framesRequested = numFrames && numFrames > 0
            ? Math.min(Math.floor(numFrames), availableFrames)
            : availableFrames;

        if (framesRequested <= 0) {
            throw new Error(`No audio frames available`);
        }

        const selectedChannels = this.#normalizeChannels(channels, audioBuffer.numberOfChannels);
        const numCh = selectedChannels.length;
        const guardBefore = guards ? this.GUARD_BEFORE : 0, guardAfter = guards ? this.GUARD_AFTER : 0;
        const totalSamples = (framesRequested * numCh) + ((guardBefore + guardAfter) * numCh);
        const interleaved = new Float32Array(totalSamples);
        const dataOffset = guardBefore * numCh;

        for (let frame = 0; frame < framesRequested; frame++) {
            for (let ch = 0; ch < numCh; ch++) {
                const channelData = audioBuffer.getChannelData(selectedChannels[ch]);
                interleaved[dataOffset + (frame * numCh) + ch] = channelData[start + frame];
            }
        }

        return { interleaved, numFrames: framesRequested, numChannels: numCh, sampleRate: audioBuffer.sampleRate, sourceInfo };
    }

    /**
     * Allocate memory and write interleaved data
     * @returns {Promise<number>} pointer
     */
    async #allocAndWrite(interleaved) {
        const ptr = await this.#malloc(interleaved.length);
        await this.#writeBufferData(ptr, interleaved);
        return ptr;
    }

    /**
     * Execute a buffer operation with parallel hashing
     * Wraps #executeBufferOperation, forking hash computation alongside malloc+write
     * @returns {Promise<Object>} Result with hash field added
     */
    async #executeBufferOperationWithHash(bufnum, timeoutMs, decoded, source) {
        let hash;

        const result = await this.#executeBufferOperation(bufnum, timeoutMs, async () => {
            const [hashResult, ptr] = await Promise.all([
                this.#hash(decoded.interleaved),
                this.#allocAndWrite(decoded.interleaved)
            ]);
            hash = hashResult;

            return {
                ptr,
                sizeBytes: decoded.interleaved.length * 4,
                numFrames: decoded.numFrames,
                numChannels: decoded.numChannels,
                sampleRate: decoded.sampleRate,
                source: source || null
            };
        });

        // Store hash on allocation record
        const entry = this.#allocatedBuffers.get(bufnum);
        if (entry) entry.hash = hash;

        return { ...result, hash };
    }

    /**
     * Decode audio data, converting AIFF to WAV if necessary
     * Web Audio API doesn't support AIFF, so we convert in-memory first
     * @param {ArrayBuffer} arrayBuffer - Raw audio file data
     * @returns {Promise<AudioBuffer>} Decoded audio buffer
     */
    async #decodeAudioData(arrayBuffer) {
        // Convert AIFF to WAV if needed (Web Audio API doesn't support AIFF)
        if (isAiff(arrayBuffer)) {
            if (__DEV__) console.log('[Dbg-BufferManager] Converting AIFF to WAV');
            arrayBuffer = aiffToWav(arrayBuffer);
        }
        return this.#audioContext.decodeAudioData(arrayBuffer);
    }

    #resolveAudioPath(scPath) {
        // Validate path to prevent directory traversal attacks
        if (typeof scPath !== 'string' || scPath.length === 0) {
            throw new Error(`Invalid audio path: must be a non-empty string`);
        }

        // Reject directory traversal patterns
        if (scPath.includes('..')) {
            throw new Error(`Invalid audio path: path cannot contain '..' (got: ${scPath})`);
        }

        // Reject URL-encoded traversal attempts
        if (scPath.includes('%2e') || scPath.includes('%2E')) {
            throw new Error(`Invalid audio path: path cannot contain URL-encoded characters (got: ${scPath})`);
        }

        // Reject backslash (Windows path separator) to ensure consistent behaviour
        if (scPath.includes('\\')) {
            throw new Error(`Invalid audio path: use forward slashes only (got: ${scPath})`);
        }

        // If path looks like a URL or already-resolved path, use it directly
        // - URLs (http://, https://, etc.)
        // - Absolute paths (/foo/bar)
        // - Explicit relative paths (./foo or ../foo - though .. is rejected above)
        if (scPath.includes('://') || scPath.startsWith('/') || scPath.startsWith('./')) {
            return scPath;
        }

        // Simple filenames need sampleBaseURL
        if (!this.#sampleBaseURL) {
            throw new Error(
                'sampleBaseURL not configured. Please set it in SuperSonic constructor options.\n' +
                'Example: new SuperSonic({ sampleBaseURL: "./dist/samples/" })\n' +
                'Or use CDN: new SuperSonic({ sampleBaseURL: "https://unpkg.com/supersonic-scsynth-samples@latest/samples/" })\n' +
                'Or install: npm install supersonic-scsynth-samples'
            );
        }

        // Prepend base URL for simple filenames
        return this.#sampleBaseURL + scPath;
    }

    #validateBufferNumber(bufnum) {
        if (!Number.isInteger(bufnum) || bufnum < 0 || bufnum >= this.MAX_BUFFERS) {
            throw new Error(`Invalid buffer number ${bufnum} (must be 0-${this.MAX_BUFFERS - 1})`);
        }
    }

    /**
     * Execute a buffer operation with proper locking, registration, and cleanup
     * @private
     * @param {number} bufnum - Buffer number
     * @param {number} timeoutMs - Operation timeout
     * @param {Function} operation - Async function that performs the actual buffer work
     *                                Should return {ptr, sizeBytes, ...extraProps}
     * @returns {Promise<Object>} Result object with ptr, uuid, allocationComplete, and extra props
     */
    async #executeBufferOperation(bufnum, timeoutMs, operation) {
        let allocatedPtr = null;
        let pendingToken = null;
        let allocationRegistered = false;

        const releaseLock = await this.#acquireBufferLock(bufnum);
        let lockReleased = false;

        try {
            await this.#awaitPendingReplacement(bufnum);

            // Execute the actual operation (loading the file into a slot)
            const { ptr, sizeBytes, numFrames, numChannels, sampleRate, source, ...extraProps } = await operation();
            allocatedPtr = ptr;

            // scsynth's replace semantics, from this side, as the native front
            // does it: whatever the buffer held goes first, and the guest lets
            // its asset go with it — the release (handleAssetReleased) frees
            // the old slot. A buffer never allocated has nothing to free.
            if (this.#allocatedBuffers.has(bufnum)) await this.#clockwork.send("/b_free", bufnum);

            // Register pending operation
            const { uuid, allocationComplete } = this.#registerPending(bufnum, timeoutMs);
            pendingToken = uuid;
            this.#recordAllocation(bufnum, allocatedPtr, sizeBytes, uuid, allocationComplete, {
                numFrames, numChannels, sampleRate, source
            });
            allocationRegistered = true;

            const managedCompletion = this.#attachFinalizer(bufnum, uuid, allocationComplete);
            releaseLock();
            lockReleased = true;

            // What the commit names: the payload's position as an OFFSET from
            // the assets area base (dsp_api.h: offsets, never addresses), past the
            // guard frames this side laid before it, and the payload's bytes.
            // The base is known here and nowhere else, so this is the one
            // place it is subtracted; every sender reads these fields.
            const laneOffset = allocatedPtr - this.#clockwork.assets().offset;
            return {
                ptr: allocatedPtr,
                laneOffset,
                payloadOffset: laneOffset + this.GUARD_BEFORE * numChannels * 4,
                byteCount: numFrames * numChannels * 4,
                uuid,
                allocationComplete: managedCompletion,
                numFrames,
                numChannels,
                sampleRate,
                ...extraProps
            };
        } catch (error) {
            if (allocationRegistered && pendingToken) {
                this.#finalizeReplacement(bufnum, pendingToken, false);
            } else if (allocatedPtr) {
                this.#bufferPool.free(allocatedPtr);
            }
            throw error;
        } finally {
            if (!lockReleased) {
                releaseLock();
            }
        }
    }

    async prepareFromBlob(params) {
        const { bufnum, blob, startFrame = 0, numFrames = 0, channels = null } = params;
        this.#validateBufferNumber(bufnum);

        if (!blob || !(blob instanceof ArrayBuffer || ArrayBuffer.isView(blob))) {
            throw new Error('/b_allocFile requires audio data as ArrayBuffer or typed array');
        }

        const decoded = await this.#fetchAndDecode({ source: blob, startFrame, numFrames, channels });

        return this.#executeBufferOperationWithHash(bufnum, 30000, decoded, decoded.sourceInfo);
    }

    async prepareFromFile(params) {
        const { bufnum, path, startFrame = 0, numFrames = 0, channels = null } = params;
        this.#validateBufferNumber(bufnum);

        const decoded = await this.#fetchAndDecode({ source: path, startFrame, numFrames, channels });

        return this.#executeBufferOperationWithHash(bufnum, 60000, decoded, decoded.sourceInfo);
    }

    /**
     * Frames for a buffer that already exists (/b_read, /b_readChannel):
     * decoded here, staged in the assets area with no guard frames, for the engine
     * to copy into the buffer (/supersonic/buffer/read). The slot goes back
     * when the engine answers, either way (handleBufferReadAnswered).
     */
    async prepareReadInto({ bufnum, path, bufStart = 0, startFrame = 0, numFrames = 0, channels = null }) {
        this.#validateBufferNumber(bufnum);
        const decoded = await this.#fetchAndDecode({ source: path, startFrame, numFrames, channels, guards: false });
        const ptr = await this.#allocAndWrite(decoded.interleaved);
        const slots = this.#readSlots.get(bufnum) ?? [];
        slots.push(ptr);
        this.#readSlots.set(bufnum, slots);
        return {
            bufnum, bufStart,
            laneOffset: ptr - this.#clockwork.assets().offset,
            numFrames: decoded.numFrames, numChannels: decoded.numChannels, sampleRate: decoded.sampleRate,
        };
    }

    /**
     * A buffer's frames out (/b_write): the engine copies them into the
     * returns (/supersonic/buffer/publish) and handleBufferPublished takes
     * them from there. One at a time: the returns area is one slot here.
     */
    async prepareWrite({ bufnum, path, numFrames = -1, startFrame = 0 }) {
        this.#validateBufferNumber(bufnum);
        const previous = this.#writeLock;
        let release;
        this.#writeLock = new Promise((r) => { release = r; });
        await previous;
        this.#writePending = { bufnum, path, release };
        return { bufnum, startFrame, numFrames };
    }

    #normalizeChannels(requestedChannels, fileChannels) {
        if (!requestedChannels || requestedChannels.length === 0) {
            return Array.from({ length: fileChannels }, (_, i) => i);
        }

        requestedChannels.forEach((channel) => {
            if (!Number.isInteger(channel) || channel < 0 || channel >= fileChannels) {
                throw new Error(`Channel ${channel} is out of range (file has ${fileChannels} channels)`);
            }
        });

        return requestedChannels;
    }

    /** Try malloc, grow if needed, return pointer or 0 */
    async #mallocWithGrow(sizeBytes) {
        let ptr = this.#bufferPool.malloc(sizeBytes);
        if (ptr === 0 && this.#bufferPool.canGrow()) {
            // A browser that will not give the memory says so by throwing (WebAssembly.Memory.grow: a RangeError,
            // worded by each browser). To a caller that is the same as a pool at its ceiling: no room.
            let grew = false;
            try { grew = await this.#bufferPool.grow(sizeBytes); }
            catch (e) { if (!(e instanceof RangeError)) throw e; }
            if (grew) ptr = this.#bufferPool.malloc(sizeBytes);
        }
        return ptr;
    }

    async #malloc(totalSamples) {
        const bytesNeeded = totalSamples * 4;
        const ptr = await this.#mallocWithGrow(bytesNeeded);

        if (ptr === 0) {
            const stats = this.#bufferPool.stats();
            const availableMB = ((stats.available || 0) / (1024 * 1024)).toFixed(2);
            const totalMB = ((stats.total || 0) / (1024 * 1024)).toFixed(2);
            const maxMB = ((this.#bufferPool.maxCapacity || 0) / (1024 * 1024)).toFixed(2);
            const requestedMB = (bytesNeeded / (1024 * 1024)).toFixed(2);
            // The reason a caller can test for, and the two sums it can act on: what a native client reads from
            // /fail's "full", needed and free. Free can be the larger: the pool's free space is in pieces.
            const error = new Error(
                `Buffer pool allocation failed: requested ${requestedMB}MB, ` +
                `available ${availableMB}MB of ${totalMB}MB total (max ${maxMB}MB)`
            );
            error.code = 'full';
            error.needed = bytesNeeded;
            error.free = stats.available || 0;
            throw error;
        }

        return ptr;
    }

    /**
     * Write frames into the guest's memory.
     *
     * TAU DOES THIS. It used to be forty lines here: a direct
     * SharedArrayBuffer write in SAB mode, and in postMessage mode a
     * transferable over the worklet port with its own copyId, handler and
     * ten-second timeout. That is not scsynth knowledge — it is "get bytes
     * into the guest's heap whichever way this browser allows" — and
     * clockwork owns it now, identically, for every guest.
     *
     * What stays here is everything about WHAT the bytes are: decoding,
     * interleaving, guard frames, the bufnum table. `ptr` came from this
     * class's own allocator over its slice of the ASSETS — the lane the client
     * writes and the guest reads. The guest reads these frames IN PLACE for as
     * long as the buffer lives, which the lane's contract allows and which is
     * why nothing copies them anywhere.
     *
     * THE POINTER IS ABSOLUTE AND THIS CALL IS RELATIVE, so it is converted
     * here. The allocator hands out addresses into the whole SharedArrayBuffer
     * because that is what /b_allocPtr sends the guest — the guest
     * dereferences it. writeAssets takes an offset from the base of the region
     * instead, so that a caller cannot name memory outside it. Passing the
     * absolute address straight through made every buffer write fail its
     * range check with a number 58MB too large.
     */
    async #writeBufferData(ptr, data) {
        const base = this.#clockwork.assets().offset;
        await this.#clockwork.writeAssets(ptr - base, data);
    }

    #createPendingOperation(uuid, bufnum, timeoutMs) {
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                this.#pendingBufferOps.delete(bufnum);
                reject(new Error(`Buffer ${bufnum} allocation timeout (${timeoutMs}ms)`));
            }, timeoutMs);

            this.#pendingBufferOps.set(bufnum, { uuid, resolve, reject, timeout });
        });
    }

    #registerPending(bufnum, timeoutMs) {
        const uuid = crypto.randomUUID();
        const allocationComplete = this.#createPendingOperation(uuid, bufnum, timeoutMs);
        return { uuid, allocationComplete };
    }

    async #acquireBufferLock(bufnum) {
        const prev = this.#bufferLocks.get(bufnum) || Promise.resolve();
        let releaseLock;
        const current = new Promise((resolve) => {
            releaseLock = resolve;
        });
        this.#bufferLocks.set(bufnum, prev.then(() => current));
        await prev;

        return () => {
            if (releaseLock) {
                releaseLock();
                releaseLock = null;
            }
            if (this.#bufferLocks.get(bufnum) === current) {
                this.#bufferLocks.delete(bufnum);
            }
        };
    }

    #recordAllocation(bufnum, ptr, sizeBytes, pendingToken, pendingPromise, metadata = {}) {
        const previousEntry = this.#allocatedBuffers.get(bufnum);
        const entry = {
            ptr,
            size: sizeBytes,
            numFrames: metadata.numFrames || 0,
            numChannels: metadata.numChannels || 1,
            sampleRate: metadata.sampleRate || 48000,
            pendingToken,
            pendingPromise,
            previousAllocation: previousEntry
                ? { ptr: previousEntry.ptr, size: previousEntry.size }
                : null,
            // Where it came from. postMessage mode loads it again from there after a reload, the worklet's memory
            // having gone with it; in SAB mode the frames stay where they are, and the engine hands them to a new
            // instance itself.
            source: metadata.source || null
        };
        this.#allocatedBuffers.set(bufnum, entry);
        return entry;
    }

    async #awaitPendingReplacement(bufnum) {
        const existing = this.#allocatedBuffers.get(bufnum);
        if (existing && existing.pendingToken && existing.pendingPromise) {
            try {
                await existing.pendingPromise;
            } catch {
                // Ignore failures; finalizer already handled cleanup
            }
        }
    }

    #attachFinalizer(bufnum, pendingToken, promise) {
        if (!promise || typeof promise.then !== 'function') {
            this.#finalizeReplacement(bufnum, pendingToken, true);
            return Promise.resolve();
        }

        return promise.then((value) => {
            this.#finalizeReplacement(bufnum, pendingToken, true);
            return value;
        }).catch((error) => {
            this.#finalizeReplacement(bufnum, pendingToken, false);
            throw error;
        });
    }

    #finalizeReplacement(bufnum, pendingToken, success) {
        const entry = this.#allocatedBuffers.get(bufnum);
        if (!entry || entry.pendingToken !== pendingToken) {
            return;
        }

        const previous = entry.previousAllocation;

        if (success) {
            entry.pendingToken = null;
            entry.pendingPromise = null;
            entry.previousAllocation = null;
            if (previous?.ptr) {
                this.#bufferPool.free(previous.ptr);
            }
            return;
        }

        if (entry.ptr) {
            this.#bufferPool.free(entry.ptr);
        }

        entry.pendingPromise = null;

        if (previous?.ptr) {
            this.#allocatedBuffers.set(bufnum, {
                ptr: previous.ptr,
                size: previous.size,
                pendingToken: null,
                previousAllocation: null
            });
        } else {
            this.#allocatedBuffers.delete(bufnum);
        }
    }

    /** /clockwork/asset/committed id: the engine bound the buffer to the slot. */
    handleAssetCommitted(args) {
        const bufnum = Number(args[0]);
        const pending = this.#pendingBufferOps.get(bufnum);
        if (!pending) return;
        clearTimeout(pending.timeout);
        this.#pendingBufferOps.delete(bufnum);
        pending.resolve({ bufnum });
    }

    /** /clockwork/asset/refused id reason: the commit was not honoured; the slot goes back. */
    handleAssetRefused(args) {
        const bufnum = Number(args[0]);
        const pending = this.#pendingBufferOps.get(bufnum);
        if (!pending) return;
        clearTimeout(pending.timeout);
        this.#pendingBufferOps.delete(bufnum);
        pending.reject(new Error(`buffer ${bufnum}: ${args[1] ?? "the engine refused the asset"}`));
    }

    /**
     * /clockwork/asset/released id: the guest let go of the slot — a /b_free,
     * or the old frames of a buffer being replaced, which go before the new
     * ones are committed.
     */
    handleAssetReleased(args) {
        const bufnum = Number(args[0]);
        const entry = this.#allocatedBuffers.get(bufnum);
        if (!entry) return;
        if (entry.pendingToken && entry.previousAllocation?.ptr) {
            this.#bufferPool.free(entry.previousAllocation.ptr);
            entry.previousAllocation = null;
            return;
        }
        this.#bufferPool.free(entry.ptr);
        this.#allocatedBuffers.delete(bufnum);
    }

    /** /done or /fail for /supersonic/buffer/read: the staged frames are the engine's no longer. */
    handleBufferReadAnswered(bufnum) {
        const slots = this.#readSlots.get(bufnum);
        if (!slots?.length) return;
        this.#bufferPool.free(slots.shift());
        if (!slots.length) this.#readSlots.delete(bufnum);
    }

    /**
     * /supersonic/buffer/published bufnum channels frames rate: the frames
     * of a /b_write are in the returns area. Encoded here as a 32-bit float WAV and
     * handed to the product (onBufferWritten), since a browser has no path to
     * write to.
     */
    async handleBufferPublished(args) {
        const p = this.#writePending;
        if (!p) return;
        this.#writePending = null;
        const [bufnum, channels, frames, rate] = args.map(Number);
        try {
            const out = await this.#clockwork.readReturns(0, frames * channels * 4);
            const u8 = out instanceof Uint8Array ? out : new Uint8Array(out);
            const samples = new Float32Array(u8.buffer.slice(u8.byteOffset, u8.byteOffset + frames * channels * 4));
            const blob = encodeFloatWav(samples, channels, rate);
            this.#onBufferWritten?.({ bufnum, path: p.path, blob, numFrames: frames, numChannels: channels, sampleRate: rate });
        } finally {
            p.release();
        }
    }

    /**
     * Allocate raw buffer memory
     * @param {number} numSamples - Number of Float32 samples
     * @returns {Promise<number>} Byte offset, or 0 if failed
     */
    async allocate(numSamples) {
        return this.#mallocWithGrow(numSamples * 4);
    }

    /**
     * Free previously allocated buffer
     * @param {number} addr - Buffer address
     * @returns {boolean} true if freed successfully
     */
    free(addr) {
        return this.#bufferPool.free(addr);
    }

    /**
     * Get Float32Array view of buffer
     * @param {number} addr - Buffer address
     * @param {number} numSamples - Number of samples
     * @returns {Float32Array} Typed array view
     */
    getView(addr, numSamples) {
        const buf = this.#wasmMemory?.buffer || this.#sharedBuffer;
        return new Float32Array(buf, addr, numSamples);
    }

    /**
     * Get buffer pool statistics
     * @returns {Object} Stats including total, available, used
     */
    getStats() {
        if (!this.#bufferPool) {
            return { total: 0, available: 0, used: 0, allocations: 0 };
        }
        return this.#bufferPool.stats();
    }

    /**
     * Get buffer pool growth statistics
     * @returns {Object} Growth-specific stats
     */
    getGrowthStats() {
        if (!this.#bufferPool) {
            return { totalCapacity: 0, maxCapacity: 0, growthCount: 0, poolCount: 0 };
        }
        return {
            totalCapacity: this.#bufferPool.totalCapacity,
            maxCapacity: this.#bufferPool.maxCapacity,
            growthCount: this.#bufferPool.growthCount,
            poolCount: this.#bufferPool.poolCount,
        };
    }

    /**
     * Get sample info (including content hash) without allocating a buffer
     * @param {Object} params - { source, startFrame, numFrames, channels }
     * @returns {Promise<{hash, source, numFrames, numChannels, sampleRate, duration}>}
     */
    async sampleInfo({ source, startFrame = 0, numFrames = 0, channels = null }) {
        const decoded = await this.#fetchAndDecode({ source, startFrame, numFrames, channels });
        const hash = await this.#hash(decoded.interleaved);
        return {
            hash,
            source: decoded.sourceInfo?.path || null,
            numFrames: decoded.numFrames,
            numChannels: decoded.numChannels,
            sampleRate: decoded.sampleRate,
            duration: decoded.sampleRate > 0 ? decoded.numFrames / decoded.sampleRate : 0,
        };
    }

    /**
     * What is loaded, by buffer number: its shape, where it came from, and its content hash.
     * @returns {Array<{bufnum, numFrames, numChannels, sampleRate, source, hash}>}
     */
    getAllocatedBuffers() {
        const buffers = [];
        for (const [bufnum, entry] of this.#allocatedBuffers.entries()) {
            if (!entry || !entry.ptr) continue;
            buffers.push({
                bufnum,
                numFrames: entry.numFrames,
                numChannels: entry.numChannels,
                sampleRate: entry.sampleRate,
                source: entry.source || null,
                hash: entry.hash || null
            });
        }
        return buffers;
    }

    /**
     * Update the AudioContext reference after reload
     * Called by SuperSonic during #partialInit() when AudioContext is recreated
     * @param {AudioContext} audioContext - New AudioContext instance
     */
    updateAudioContext(audioContext) {
        if (!audioContext) {
            throw new Error('BufferManager.updateAudioContext requires audioContext');
        }
        this.#audioContext = audioContext;
        if (__DEV__) console.log('[Dbg-BufferManager] AudioContext updated');
    }

    /**
     * Clean up resources
     */
    destroy() {
        // Cancel all pending operations
        for (const [uuid, pending] of this.#pendingBufferOps.entries()) {
            clearTimeout(pending.timeout);
            pending.reject(new Error('BufferManager destroyed'));
        }
        this.#pendingBufferOps.clear();

        // Free all allocated buffers
        for (const [bufnum, entry] of this.#allocatedBuffers.entries()) {
            if (entry.ptr) {
                this.#bufferPool.free(entry.ptr);
            }
        }
        this.#allocatedBuffers.clear();

        // Clear buffer locks
        this.#bufferLocks.clear();

        if (__DEV__) console.log('[Dbg-BufferManager] Destroyed');
    }
}
