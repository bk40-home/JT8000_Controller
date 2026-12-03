/*
 * PluginProcessor.h — JT-8000 Controller Processor (Phase 6)
 *
 * SysEx-only output. The plugin emits SET_PARAM and BANK_DUMP messages in
 * the JT-8000 editor protocol (see SyxProtocol.h). CC output is gone.
 * Hardware controllers can still SEND CCs into the plugin (those reflect
 * into APVTS via applyIncomingCC) — only the OUTPUT side is SysEx.
 *
 * ABLETON WORKAROUND:
 *   Ableton refuses to load VST3 plugins with no audio buses (ABLDEV-00057).
 *   We declare dummy stereo I/O buses and silence them in processBlock().
 *   isMidiEffect() returns false for the same reason — Ableton ignores
 *   MIDI-only plugins. Unchanged from previous phases.
 *
 * MIDI ECHO SUPPRESSION:
 *   Both processBlock (VST) and handleIncomingMidiMessage (standalone)
 *   consume incoming CCs without forwarding them back out. Incoming CCs
 *   update the APVTS/UI via applyIncomingCC() which sets _suppressEcho
 *   so parameterChanged() doesn't fire a SysEx round-trip.
 *
 * LAYER ROUTING:
 *   Phase 6 replaces channel-based routing with explicit layer bytes in the
 *   SysEx message. editTarget still selects which layer a UI change affects
 *   (LayerA / LayerB / Both → SyxProto::kLayerA / kLayerB / kLayerBoth).
 *   The channelA / channelB atomics still exist because hardware MIDI input
 *   uses MIDI channels — each incoming CC is matched to a layer based on
 *   which channel it arrived on.
 *
 * PACED SEND REMOVED:
 *   The 1ms-per-CC paced output (timer + _pacedQueue) is gone. Phase 2's
 *   BANK_DUMP delivers an entire patch in one SysEx message; the firmware
 *   applies it under AudioNoInterrupts. No pacing required.
 */

#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include "CCDefinitions.h"
#include "SyxProtocol.h"
#include "NrpnLink.h"

// Forward declaration: the generated row type (gen/JtParamTable.h).  Only the
// .cpp needs the table itself; the header just names the row in sendParamValue.
namespace JtParams { struct Param; }

// Phase J2: the embedded firmware engine.  JT8000_HAS_ENGINE is defined by
// CMake only when JT_ENGINE_DIR is set — see CMakeLists.txt.
#ifndef JT8000_HAS_ENGINE
 #define JT8000_HAS_ENGINE 0
#endif
#ifndef JT8000_SYNTH_TARGET
 #define JT8000_SYNTH_TARGET 0
#endif
#include "JtScopeTap.h"        // output tap for the web UI display (Phase 2 D1a)
#include "JtPatchLink.h"       // the Teensy's 64 performances (patch store Phase 3a)
#if JT8000_HAS_ENGINE
 #include "EngineHost.h"
#endif

class JT8000ControllerProcessor : public juce::AudioProcessor,
                                   private juce::AudioProcessorValueTreeState::Listener,
                                   private juce::MidiInputCallback
{
public:
    JT8000ControllerProcessor();
    ~JT8000ControllerProcessor() override;

    // --- AudioProcessor overrides -------------------------------------------
    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override {}
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return "JT-8000 Controller"; }
    bool acceptsMidi()  const override { return true; }
    bool producesMidi() const override { return true; }

    // FALSE — Ableton cannot load MIDI-only VST3 plugins. Dummy audio
    // buses workaround. See class-level comment.
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 0.0; }

    int  getNumPrograms()    override { return 1; }
    int  getCurrentProgram() override { return 0; }
    void setCurrentProgram(int) override {}
    const juce::String getProgramName(int) override { return {}; }
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock&) override;
    void setStateInformation(const void*, int) override;

    // --- Public API ---------------------------------------------------------
    juce::AudioProcessorValueTreeState apvts;

    // =========================================================================
    // LAYER ROUTING STATE — atomic mirrors of the APVTS perf params.
    //
    // editTarget selects which layer byte goes into outbound SysEx messages
    // for UI-driven changes. channelA/B are used only on the INPUT side
    // (matching incoming hardware CCs to a layer).
    // =========================================================================
    enum class EditTarget : int { LayerA = 0, LayerB = 1, Both = 2 };

    std::atomic<int>         channelA   { 1 };
    std::atomic<int>         channelB   { 1 };
    std::atomic<EditTarget>  editTarget { EditTarget::LayerA };

    // Which layer an INBOUND broadcast must be tagged with to be applied.
    // Both resolves to A — see the definition for why.
    int inboundLayer() const;

    // When a BANK_DUMP_REQUEST is in flight, this records which layer's
    // values should be applied to APVTS when the reply arrives.
    // 0xFF = no sync pending. Set by requestLayerSync(), cleared by the
    // incoming BANK_DUMP handler.
    std::atomic<uint8_t>     pendingSyncLayer { 0xFF };

    void setMidiOutput(std::unique_ptr<juce::MidiOutput> output);

    // The identifier of the currently-open direct MIDI-out device, or "" if
    // none.  The editor uses this to restore the MIDI-Out dropdown's shown
    // selection when it is rebuilt (the processor keeps the device open across
    // editor lifetimes, so the combo must be told what is already selected —
    // otherwise it wrongly reads "No MIDI Output" while control traffic still
    // flows).  Reads under midiOutLock: safe from the message thread.
    juce::String getDirectMidiOutId() const
    {
        const juce::ScopedLock sl(midiOutLock);
        return directMidiOutId;
    }

    // =========================================================================
    // SysEx output API (Phase 6)
    // =========================================================================

    // Send one SET_PARAM message. layer is one of SyxProto::kLayerA / kLayerB
    // / kLayerBoth / kLayerPerf / kLayerGlobalFx.
    void sendSysExSetParam(uint8_t layer, uint16_t paramId14, float nativeValue);

    // SEND ALL: every APVTS-bound param's current value — Patch scope to the
    // layer(s) of the current editTarget, every other scope once.
    void sendBankDump();

    // A scoped dump (DumpPlan::What bits) with Patch scope sent to `target`
    // (Both = A and B).  The importer uses it so a load sends only what it
    // owns and each layer's patch reaches its own layer (Kris 5 Nov, 1a / 2a).
    void sendDump(uint8_t what, EditTarget target);

    // --- Phase E: NRPN wire (see NrpnLink.h for the protocol contract) ------
    void sendParamNrpn(int v1cc, int ccVal);       // one edit -> 6 short msgs
    // Option B: send a v2-only param (no v1 CC) by ParamID directly — the seq
    // aux lane.  Same 6-CC NRPN, addressed by ParamID instead of via the bridge.
    void sendParamNrpnById(uint16_t paramId, int ccVal, uint8_t layer = 0);
    // Normalised APVTS value -> wire: 7-bit for every param that used it,
    // full 14-bit for integer params with > 128 values (bass.seed etc.).
    // Patch scope goes to the editTarget's layer(s); other scopes once (1a).
    void sendParamValue(const JtParams::Param& p, float norm01);
    // The same for one explicit layer (0 = A, 1 = B): the single wire path.
    void sendParamValueToLayer(const JtParams::Param& p, float norm01, uint8_t layer);
    void requestResync();                          // full-state pull (0x3F00)

    // --- Bass sequencer actions (skin buttons; message thread only) --------
    // Each writes bass.seed / bass.mutation through the APVTS, so the pattern
    // is saved, automatable and reaches the engine by the normal path.
    void bassNewSeed();     // random new seed, mutation -> 0
    void bassMutate();      // mutation + 1 (ceiling 255)
    void bassUndo();        // restore the previous (seed, mutation), one level
private:
    void bassRememberForUndo();
    int  _bassUndoSeed     = 0;
    int  _bassUndoMutation = 0;
    bool _bassUndoValid    = false;

    void queueShortMidi(const NrpnLink::Short3* msgs, size_t n);
    // One decoder per independent input stream (VST3 bus vs standalone
    // direct-in) — NRPN selection state must never interleave.
    NrpnLink::Decoder nrpnDecodeHost_;
    NrpnLink::Decoder nrpnDecodeDirect_;

    // ---- Embedded engine (Phase J2) ----------------------------------------
    // Compiled only when CMake's JT_ENGINE_DIR points at a jteensy8000-v2
    // checkout; without it this class builds exactly as before (controller
    // only) and every engine call site compiles away.
#if JT8000_HAS_ENGINE
public:
    // Modes: Controller = today's behaviour, engine silent, MIDI to hardware.
    //        Sound      = embedded engine audible, hardware MIDI SUPPRESSED.
    //        Both       = engine audible AND hardware fed — A/B the desktop
    //                     engine against the Teensy on the same wire bytes.
    enum EngineMode { kModeController = 0, kModeSound = 1, kModeBoth = 2 };
private:
    std::unique_ptr<EngineHost> _engine;        // created in ctor: no lifecycle
                                                // races vs the audio thread
    juce::MidiMessageCollector  _engineInbox;   // cross-thread MIDI funnel —
                                                // audio thread is the ONLY
                                                // caller into _engine itself

    /* Computer-keyboard note entry (standalone). _kbState is toggled by the
     * editor on the message thread; _kbCollector timestamps those events for
     * the audio thread, which merges them into the MIDI stream in processBlock. */
    juce::MidiKeyboardState     _kbState;
    juce::MidiMessageCollector  _kbCollector;
    std::atomic<int> _engineMode {
    #if JT8000_SYNTH_TARGET
        kModeSound                              // the Synth target exists to sound
    #else
        kModeController                         // the Controller stays a controller
    #endif
    };
    int    _engineModePrev   = -1;              // audio-thread edge detect
    double _hostSampleRate   = 0.0;             // for the 44.1 k warning
    std::atomic<bool> _inboxReady { false };    // collector reset() has run —
                                                // producers must not enqueue
                                                // before the rate is known
    bool engineAudible() const
    {
        return _engine != nullptr && _engineMode.load() != kModeController;
    }
    // Sound mode keeps the hardware wire silent: no notes, no wheel.
    bool hardwareWireSilent() const { return _engineMode.load() == kModeSound; }
#else
    bool engineAudible() const { return false; }
    bool hardwareWireSilent() const { return false; }   // controller-only build
#endif

    // Host-bus CCs that are PERFORMANCE controls, not parameters: forwarded
    // to the hardware like notes (see processBlock).  Only the mod wheel for
    // now; extend here (e.g. 64 sustain) only with an explicit decision.
    static constexpr bool isPerformanceCC(int cc) { return cc == 1; }

    // ---- Engine status feed (Phase J1d, NRPN 0x3FFF) -----------------------
    // Word layout per firmware SynthCore::statusWord() — unpack with the
    // ValueLaw::status* helpers.  _statusCount increments once per received
    // status cluster (including the >= 1 Hz heartbeat), so the editor can
    // derive link liveness from count movement, not word changes.
    std::atomic<uint16_t> _statusWord  { 0 };
    std::atomic<uint32_t> _statusCount { 0 };
    // Bass-sequencer playhead, latched from the EMBEDDED engine only (Sound
    // mode; grid decision 7b).  [5..1] step, [0] running.  Stays 0 — "not
    // running" — when the engine is silent or not compiled in.
    std::atomic<uint16_t> _bassStatusWord { 0 };
    jt::JtScopeTap        _scopeTap;          // see scopeTap()
public:
    uint16_t statusWord()  const { return _statusWord.load(); }
    // 0 ("not running") whenever the engine is not the sound source, so a
    // switch back to Controller mode cannot leave a stale playhead behind.
    uint16_t bassStatusWord() const
    { return engineAudible() ? _bassStatusWord.load() : (uint16_t) 0; }
    uint32_t statusCount() const { return _statusCount.load(std::memory_order_relaxed); }

    // Output tap for the web UI's OUTPUT display. Filled on the audio thread
    // only while an editor has enabled it AND the embedded engine is sounding.
    jt::JtScopeTap&       scopeTap()       { return _scopeTap; }
    const jt::JtScopeTap& scopeTap() const { return _scopeTap; }

    // Editor-facing engine surface — real when the engine is compiled in,
    // inert stubs otherwise so the editor code needs no #if forest.
#if JT8000_HAS_ENGINE
    bool   engineAvailable() const  { return _engine != nullptr; }
    int    engineMode() const       { return _engineMode.load(); }
    void   setEngineMode(int m);
    double hostSampleRate() const   { return _hostSampleRate; }
    static constexpr double engineSampleRate() { return EngineHost::kEngineSampleRate; }
#else
    bool   engineAvailable() const  { return false; }
    int    engineMode() const       { return 0; }
    void   setEngineMode(int)       {}
    double hostSampleRate() const   { return 0.0; }
    static constexpr double engineSampleRate() { return 44100.0; }
#endif


    // Request a BANK_DUMP from the firmware (7-byte BANK_DUMP_REQUEST).
    // The firmware replies with a full per-layer state dump that the plugin
    // parses in handleIncomingSysEx to update APVTS with the requested
    // layer's values.
    void sendBankDumpRequest();

    // Called when editTarget changes. Sends a BANK_DUMP_REQUEST to the
    // firmware so the UI can show the newly-selected layer's actual values.
    void requestLayerSync();

    // Step sequencer atomic edit — two SET_PARAMs back-to-back (Step Select
    // 0x0E10, then Step Value 0x0E11). Called by PluginEditor's grid handler
    // to bypass APVTS for transient step writes.
    void sendStepSeqEdit(int step, int value);
    // Aux lane (Stage B/C/D): step write + dest/depth, all by ParamID (Option B).
    void sendStepSeqAuxEdit(int step, int value);
    // Phase 9: arp per-step pattern edit.  lane 0=OnOff,1=Accent,2=Ratchet.
    // value is already in wire (0..127) form.  Select-then-value by ParamID,
    // exactly like the seq aux lane.
    void sendArpStepEdit(int step, int lane, int value);

    juce::String getPatchName() const;
    void         setPatchName(const juce::String& name);

    /* Selected skin file path, persisted in plugin state so a reopened editor
     * (e.g. after an Ableton track switch destroys and recreates it) restores
     * the chosen skin instead of reverting to the embedded factory. Empty means
     * factory. Guarded by a lock because the editor sets it from the message
     * thread and state save reads it. */
    juce::String getSkinPath() const;
    void         setSkinPath(const juce::String& path);

    /* Computer-keyboard note entry (standalone). The editor drives this
     * MidiKeyboardState from key presses; processBlock merges the resulting
     * note messages into the MIDI stream, so typed notes reach BOTH the engine
     * and the MIDI output (Controller, Sound and Both modes alike). */
    juce::MidiKeyboardState& getKeyboardState() { return _kbState; }

    // --- MIDI input (standalone) --------------------------------------------
    // Multi-input: any number of devices may be open simultaneously. The
    // editor presents a checklist; each ticked device is opened here.
    //   openMidiInputs()  — open exactly the given set, closing the rest.
    //   isMidiInputOpen() — query for the editor checklist state.
    // The legacy single-device methods are retained as thin wrappers so any
    // existing caller keeps working.
    void openMidiInput(const juce::String& deviceIdentifier);   // legacy: open just this one
    void closeMidiInput();                                       // legacy: close all
    juce::String getActiveMidiInputId() const;                  // legacy: first open id, or ""

    void openMidiInputs(const juce::StringArray& deviceIdentifiers);
    bool isMidiInputOpen(const juce::String& deviceIdentifier) const;

    void sendNoteOn(int channel, int note, float velocity);
    void sendNoteOff(int channel, int note);
    void sendPitchWheel(int channel, int value);

    // Forward an already-formed short MIDI message (note/PB/CC/etc.) to the
    // Teensy via the direct output port. Used by the input router. No-op if
    // no direct device is open.
    void forwardToTeensy(const juce::MidiMessage& msg);

    /* Patch store (Phase 3a): the link to the Teensy's 64 performances
     * (select, names, WRITE, the panel following the Teensy), and the entry
     * its paired MIDI input uses — the same routing as any Teensy input. */
    jt::JtPatchLink* patchLink() const { return _patchLink.get(); }
    void onTeensyInput(const juce::MidiMessage& msg);

    // =========================================================================
    // Echo suppression — public so JP8000SyxImporter can guard the BANK_DUMP
    // construction phase. Set true around bulk APVTS writes; the parameterChanged
    // callback skips firing SET_PARAM when it's true.
    // =========================================================================
    std::atomic<bool> _suppressEcho { false };

    bool isStandaloneMode() const;

private:
    static juce::AudioProcessor::BusesProperties makeBusLayout();
    static juce::AudioProcessorValueTreeState::ParameterLayout createParameterLayout();
    void parameterChanged(const juce::String& id, float newValue) override;

    // --- Incoming CC reflection (echo suppression) --------------------------
    // Hardware controllers send CCs; we update APVTS without firing a
    // round-trip SysEx by setting _suppressEcho around setValueNotifyingHost.
    void applyIncomingCC(int cc, int value);

    // --- Incoming SysEx (firmware -> plugin) --------------------------------
    // Phase 2 PARAM_VALUE replies and (future) unsolicited firmware pushes
    // arrive here. handleIncomingSysEx parses and reflects into APVTS the
    // same way applyIncomingCC does.
    void handleIncomingSysEx(const uint8_t* data, int length);

    // =========================================================================
    // SysEx-output FIFO
    //
    // Each slot holds one full SET_PARAM (15 bytes). BANK_DUMP is too large
    // for a fixed-size slot; it goes through a separate dynamic buffer
    // queued for output via the bigOutBuf member below.
    //
    // FIFO is single-producer (UI / parameterChanged on message thread)
    // single-consumer (audio thread, processBlock). juce::AbstractFifo
    // handles the lock-free synchronisation.
    // =========================================================================
    static constexpr int kSysExSlotBytes = 16;   // SET_PARAM is 15; round up
    // Phase E: every param is a 6-message NRPN cluster.  A performance load
    // (layer A Patch, then layer B Patch + PatchShared + Performance) is
    // (221 + 221 + 70 + 9) x 6 = 3126 messages, and SEND ALL to Both about
    // 3200, all queued on the message thread before processBlock drains them.
    // 1024 overflowed and silently dropped the tail of the table — perf.*,
    // reverb, master (Kris 5 Nov, option 2a).  4096 slots = about 70 KB.
    // (With a direct MIDI device open the FIFO is bypassed, as before.)
    static constexpr int kQueueSize      = 4096;

    struct SysExSlot { uint8_t data[kSysExSlotBytes]; uint8_t numBytes; };
    juce::AbstractFifo fifo { kQueueSize };
    SysExSlot          messageBuffer[kQueueSize];

    // Push a fully-formed SysEx message (F0 .. F7) onto the per-param FIFO.
    // Used by sendSysExSetParam and sendStepSeqEdit. Both callers know the
    // message fits in kSysExSlotBytes; longer messages should go via the
    // bigOutBuf path.
    void queueSysEx(const uint8_t* data, int len);

    // --- Large SysEx buffer (BANK_DUMP) -------------------------------------
    // BANK_DUMP can run ~1500-1700 bytes. Held in a dynamic byte buffer with
    // a flag set to indicate "ready for next processBlock to flush". Mutex
    // guards the buffer between message-thread writer and audio-thread
    // reader.
    juce::Array<uint8_t>   bigOutBuf;
    std::atomic<bool>      bigOutReady { false };
    juce::CriticalSection  bigOutLock;

    // --- MIDI output device (standalone AND VST3) ---------------------------
    std::unique_ptr<juce::MidiOutput> directMidiOut;
    juce::String          directMidiOutId;   // identifier of the open out device,
                                              // "" if none. Read by the input
                                              // router to apply the Auto rule
                                              // (input == this id => listen-only).
    mutable juce::CriticalSection midiOutLock;

    // --- MIDI input devices (standalone, multi-input) -----------------------
    // Any number of inputs open at once. handleIncomingMidiMessage dispatches
    // by source: the device whose identifier matches directMidiOutId is the
    // Teensy return channel (listen-only); every other device is a controller
    // whose performance MIDI is forwarded to the Teensy.
    juce::OwnedArray<juce::MidiInput> midiInputDevices;
    juce::CriticalSection midiInLock;
    /* Input routing, split so the patch link's own input can use it: tee to
     * the embedded engine, then route by source (Teensy listen-only or a
     * controller). */
    void teeToEngine(const juce::MidiMessage& msg);
    void routeIncomingMidi(const juce::MidiMessage& msg, bool fromTeensy);

    std::unique_ptr<jt::JtPatchLink> _patchLink;   // made in the ctor, reset first in the dtor

    void handleIncomingMidiMessage(juce::MidiInput* source,
                                   const juce::MidiMessage& msg) override;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(JT8000ControllerProcessor)
};
