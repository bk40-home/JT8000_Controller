/*
 * JtPatchLink.h — the plugin's side of the Teensy's 64 performances
 *
 * Patch-store Phase 3a (Kris 2 Dec 2026, juce-ui/patch-store-phase3-plan-2026-12-02.md,
 * P1-P5 as recommended). The Teensy is the master; this class is how the plugin
 * talks to its slots, over the protocol in Jteensy8000/src/core/JtXfer.h:
 *
 *   P1  hearing the Teensy: when a MIDI output is chosen, the input with the
 *       same name is opened here (unless the user already has it open). If the
 *       OS refuses (a DAW holds it) the state is Busy: select and WRITE still
 *       go out, names and following do not come back.
 *   P2  following: after a select (ours, or a Program Change the Teensy passes
 *       on from the ESP32 / a keyboard) or an A/B switch, ask for what plays as
 *       a JTF1 (RQ1 01 00 71), decode it with the engine's own code and put the
 *       edit-target layer, the shared and the performance values into APVTS
 *       with the echo suppressed (the Teensy already has them). Every
 *       parameter, full resolution - the NRPN resync carries only the 139
 *       v1-mapped ones at 7 bits.
 *   P3  names: all 64 on connect and after every WRITE (RQ1 commons, 2 KB).
 *   P4  step(): Program Change on layer A's channel, wrapping 1..64.
 *   P5  write(): store what plays into a slot under a name (DT1 03 pp 7F).
 *
 * Threads: MIDI arrives on the MIDI thread and is queued; everything else
 * (requests, decoding, APVTS writes, onChanged) runs on the message thread
 * (this class's Timer). Needs the engine's core code (JT8000_HAS_ENGINE);
 * without it the class is inert and canSend() is false.
 *
 * (c) 2026 Kris Bishop - MIT licensed.
 */
#pragma once

#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_events/juce_events.h>

#include <array>
#include <functional>
#include <memory>
#include <vector>

class JT8000ControllerProcessor;
namespace JT { class ParameterStore; }

namespace jt
{

class JtPatchLink : private juce::Timer,
                    private juce::MidiInputCallback
{
public:
    static constexpr int kSlots = 64;

    // The Teensy's MIDI input, as far as this class knows.
    enum class Input { None, Open, Busy };

    explicit JtPatchLink (JT8000ControllerProcessor& proc);
    ~JtPatchLink() override;

    // ---- message thread ----------------------------------------------------
    // The chosen MIDI output changed ("" = none): pair its input (P1), then
    // read the names (P3).
    void outputChanged (const juce::String& outputName);

    bool canSend() const;      // there is a Teensy output and the wire is live
    bool canFollow() const;    // ... and its input is heard

    void step (int delta);                                  // P4: +1 / -1
    void select (int slot);                                 // 0..63
    bool write (int slot, const juce::String& name);        // P5
    void refreshNames();                                    // P3
    void requestLiveImage();                                // P2

    int                 currentSlot() const { return _current; }   // -1: unknown
    const juce::String& slotName (int slot) const;
    bool                namesValid() const  { return _namesValid; }
    Input               input() const       { return _input; }

    // Names, slot or input state changed (message thread). The web editor
    // sends "jtInfo" from here.
    std::function<void()> onChanged;

    // ---- any thread --------------------------------------------------------
    // SysEx (JP-8080 0x41 / Universal 0x7E) and Program Change from the
    // Teensy, routed here by the processor.
    void receive (const juce::MidiMessage& msg);

    // The input this class opened (its id, "" if none), so the processor can
    // tell its traffic comes from the Teensy.
    juce::String openInputId() const;

    // ---- Library L1: the LIBRARY page reads and writes the slots itself ----
    // A whole SysEx (F0 .. F7) to the Teensy, as the page built it.
    void sendRaw (const uint8_t* full, size_t n);
    // Every SysEx from the Teensy, on the message thread, while set (the
    // LIBRARY page's replies; the web editor forwards them).
    std::function<void (const juce::MidiMessage&)> onSysEx;
    // Quiet: ask the Teensy nothing of our own (names, following a Program
    // Change) - it answers one request at a time, and the page's slot reads
    // must not be cut short. Leaving quiet re-reads what plays, then the names
    // (the page may have written slots or auditioned).
    void setQuiet (bool quiet);

private:
    void handleIncomingMidiMessage (juce::MidiInput* source, const juce::MidiMessage& msg) override;
    void timerCallback() override;

    void process (const juce::MidiMessage& msg);
    void takeSysEx (const uint8_t* body, int n);
    void applyImage (size_t total);
    void send (const juce::MidiMessage& msg);
    void sendSysExBody (const uint8_t* body, size_t n);
    void notify();

    JT8000ControllerProcessor& _proc;

    // P1 — the paired input
    std::unique_ptr<juce::MidiInput> _in;
    juce::String                     _inId;
    mutable juce::CriticalSection    _inLock;
    Input                            _input = Input::None;

    // MIDI thread -> message thread
    juce::CriticalSection         _qLock;
    std::vector<juce::MidiMessage> _queue;

    // P3 — names
    std::array<juce::String, kSlots> _names;
    bool   _namesValid = false;
    int    _namesSeen  = 0;
    juce::uint32 _namesDueMs = 0;             // a refresh planned (after a WRITE), 0: none

    // P2 — the live image being gathered
    std::vector<uint8_t> _img;
    std::array<bool, 128> _seen {};
    bool   _imgWanted = false;
    juce::uint32 _imgAskedMs = 0;
   #if JT8000_HAS_ENGINE
    std::unique_ptr<JT::ParameterStore> _scratch;   // decode target (needs the engine's core)
   #endif

    int _current = -1;
    bool _quiet = false;                      // Library L1: the page owns the wire

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (JtPatchLink)
};

} // namespace jt
