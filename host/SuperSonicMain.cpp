// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2025-2026 Sam Aaron
/*
 * SuperSonicMain.cpp — SuperSonic's process.
 *
 * SuperSonic is a client of clockwork: it embeds the engine as a library,
 * opens the command socket with clockwork's comms client library, and stands
 * supersonic::Commands (front/supersonic_commands.h) between the two, answering scsynth's
 * file verbs itself. The pieces this composes are in EngineHost.h; what is
 * added here is the order they run in, the name on the banner, and the
 * front. The engine opens no socket and reads no command line: everything a
 * launcher passes is read here.
 *
 * The CLI is scsynth's, so Sonic Pi's daemon starts this binary as it
 * started scsynth.
 */
#include "clockwork_product.h"
#include "EngineHost.h"
#include "supersonic_commands.h"
#include "scsynth_synthdef_dirs.h"
#include "OscFront.h"
#include "ClockworkEngine.h"
#if CLOCKWORK_HAS_PLUGIN_TRACKS
#include "TrackControl.h"
#endif
#include "clockwork_config.h"

#include <cstdio>
#include <cstring>
#include <string>
#ifdef _WIN32
#include <windows.h>
#endif

using namespace supersonic_host;

int main(int argc, char* argv[]) {
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif
    // ── -v / --help: before JUCE init (no COM, no audio) ─────────────────────
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "-v") == 0) {   // -V is scsynth's verbosity, not this
            // The product's version (CMakeLists.txt: project(SuperSonic VERSION)).
            fprintf(stdout, CLOCKWORK_PRODUCT_NAME " %s\n", SUPERSONIC_VERSION_STRING);
            return 0;
        }
        if (std::strcmp(argv[i], "--help") == 0 || std::strcmp(argv[i], "-h") == 0) {
            fputs(usage(CLOCKWORK_PRODUCT_NAME).c_str(), stdout);
            return 0;
        }
    }

    auto log = [](const std::string& s) { fprintf(stderr, CLOCKWORK_LOG_PREFIX "%s\n", s.c_str()); fflush(stderr); };

    // ── --list-devices: enumerate and exit ────────────────────────────────────
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--list-devices") == 0) {
            ClockworkEngine engine;
            engine.onDebug = [](const std::string&) {};
            engine.onReply = [](const uint8_t*, uint32_t, uint32_t) {};
            ClockworkEngine::Config cfg;
            cfg.headless = false;
            cfg.shmSegment = false;
            engine.init(cfg);
            printDeviceList(engine);
            engine.shutdown();
            return 0;
        }
    }

    // ── The command line ──────────────────────────────────────────────────────
    Options o;
    std::string err;
    if (!parseArgs(argc, argv, o, &err)) { log("ERROR: " + err); return 1; }
    for (const auto& w : o.warnings) log(w);
    // The launcher's secret, before anything listens: no secret, no ports.
    if (!readSecret(o, stdin, &err)) { log("ERROR: " + err); return 1; }
    if (o.exitWhenStdinCloses)
        watchForClose(stdin, [log] { log("stdin closed"); requestShutdown(); });
#ifdef __APPLE__
    const std::string micStatus = applyMicPermissionGuard(o);
#endif

    installSignalHandlers();
    installCrashHandlers(CLOCKWORK_LOG_PREFIX);

    // ── Engine, transport, front ──────────────────────────────────────────────
    // This process owns the command transport; the engine owns no socket.
    // The transports are declared before the engine so they outlive its
    // teardown; the front after it, so it is torn down first — its thread
    // feeds the engine. Going down, shutDown (EngineHost.h) says the order.
    CallGate           gate;
    CommandTransports  transports;
    shm_attach::server shmAttach;
    FrontedTransport   fronted;
    ClockworkEngine    engine;
    engine.onDebug = [](const std::string& s) {
        const size_t end = s.find_last_not_of("\r\n");
        if (end == std::string::npos) return;
        fprintf(stderr, "[synth] %.*s\n", static_cast<int>(end + 1), s.c_str());
        fflush(stderr);
    };

    supersonic::Commands* front = nullptr;
    IOscTransport* transport = transports.select(o, engine.peerPlaneSlot(),
        [&gate, &engine, &front](const uint8_t* d, uint32_t n) {
            gate.pass([&] {
                // A socket's message carries no token.
                if (front && front->ingress(d, n, /*token*/ 0)) return;   // a file verb: the front's
                engine.ingest(d, n, /*token*/ 0);
            });
        }, &err);
    if (!transport) { log("ERROR: " + err); return 1; }

    // The front answers through the transport the engine's replies leave by,
    // and sees those replies first. The replies themselves are pulled by
    // this process's pump, below.
    const Identity identity { CLOCKWORK_PRODUCT_NAME, CLOCKWORK_PRODUCT_BANNER, SUPERSONIC_VERSION_STRING };
    // The front is built on a client handle, which there is once the engine
    // has an arena: made after init, below. Until then replies pass straight
    // through the fronted transport, and nothing is heard from a client.
    std::unique_ptr<supersonic::Commands> theFront;
    fronted.attach(transport, nullptr);
    engine.setTransport(&fronted);
    o.cfg.hostDrainsEgress = true;
    // The debug channel, to the log. A summary's leading \x01 is for a GUI
    // (show this as it is); the log has no use for it.
    EgressPump pump(engine, fronted, [&log](const std::string& s) {
        log(!s.empty() && s[0] == '\x01' ? s.substr(1) : s);
    });

    // --render-on-request: call Commands::runPending() on the rendering thread before each rendered block, instead
    // of on the Commands worker thread (Work::Host below). A file command such as /b_allocRead or /d_load sent
    // before /clockwork/render then finishes before that render's first block, on every run. `front` is set below,
    // before the transport starts, so it is set before any client can send /clockwork/render.
    if (o.renderOnRequest)
        o.cfg.beforeRenderedBlock = [&gate, &front] { gate.pass([&] { if (front) front->runPending(); }); };

#if CLOCKWORK_HAS_PLUGIN_TRACKS
    // The tracks' lanes, reserved by the engine as it boots: they are laid
    // out when memory is. The plugins live in the bridge process the engine
    // spawns once it is up (TrackControl.h).
    o.cfg.reservedLanes = TrackControl::kLanes;
#endif

    try {
        engine.init(o.cfg);
    } catch (const std::exception& e) {
        log(std::string("ERROR: ") + e.what());
        return 1;
    } catch (...) {
        log("ERROR: unknown exception during init");
        return 1;
    }

    theFront = std::make_unique<supersonic::Commands>(engine.newClient(), transport,
        o.renderOnRequest ? supersonic::Commands::Work::Host : supersonic::Commands::Work::Own);
    theFront->setSummary(bannerSummary(identity));
    theFront->setQuit([] { requestShutdown(); });   // scsynth's /quit ends the server
    front = theFront.get();
    fronted.attach(transport, front);
    log(std::string("commands: ") + theFront->describe());

    const auto down = [&] {
        shutDown(shmAttach, gate, pump, [&] { fronted.detachFront(); front = nullptr; theFront.reset(); },
                 transports, engine, log);
    };

    // The engine's replies flow from here, before any client is heard: the -D
    // load below waits on them, and nothing goes to a client the transport has
    // not yet met.
    pump.start();
    log("egress: both rings drained here, through the client API");

    // scsynth's -D: the synthdef directory, loaded before the transport starts,
    // so a client's first /s_new finds what is there.
    // With --render-on-request nothing renders until a client sends /clockwork/render, so a load started here would
    // never finish. Skip it: the client sends /d_loadDir and calls /clockwork/render until /done arrives.
    if (o.loadDefinitionsAtBoot && o.renderOnRequest)
        log("synthdefs: not loaded at boot with --render-on-request; send /d_loadDir, then /clockwork/render until /done arrives");
    if (o.loadDefinitionsAtBoot && !o.renderOnRequest) {
        for (const std::string& dir : scsynth_synthdef_directories()) {
            std::string why;
            if (theFront->loadDefinitions(dir, &why)) log("synthdefs: loaded " + dir);
            else                                     log("synthdefs: none from " + dir + " (" + why + ")");
        }
    }

    // The transport starts now that the engine's rings exist for it to feed.
    // An alternative transport that cannot bind is fatal: the caller chose it
    // for its guarantees and must not get a deaf server.
    if (!transports.start()) {
        log("ERROR: command transport failed to start (" + transports.description() + ")");
        down();
        return 1;
    }
    serveSegment(shmAttach, engine, o, log);

    // Inputs as asked for, once the boot-time guard has passed.
    if (o.desiredInputChannels != 0 && o.desiredInputChannels != o.cfg.numInputChannels)
        engine.setConfiguredInputChannels(o.desiredInputChannels);

    printBanner(identity, engine.currentDevice(), transports.kind());

#ifdef __APPLE__
    // Booted with inputs off because the microphone permission was pending:
    // watch for the grant and enable them.
    bool needsInputEnable = inputsWaitForPermission(o.desiredInputChannels, micStatus);
    runUntilShutdown(engine, log, [&] {
        if (needsInputEnable && micPermissionStatus() == "authorized") {
            log("[mic-permission] status now authorized — enabling inputs");
            engine.enableInputChannels(-1);
            needsInputEnable = false;
        }
    });
#else
    runUntilShutdown(engine, log);
#endif

    fprintf(stderr, "\n  shutting down...\n");
    down();
    return 0;
}
