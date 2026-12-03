/*
 * JtWebEditor.h — JT-8000 Controller editor hosted in a WebView (Phase 0b spike)
 *
 * Built only when the CMake option JT_UI_WEB is ON (compile definition
 * JT_UI_WEB=1). With it OFF nothing here is compiled and the RmlUi editor
 * (PluginEditor.h) is used exactly as before.
 *
 * WHAT IT IS
 *   The whole panel is the HTML/CSS/JS UI in web/ (panel.html), shown in a
 *   juce::WebBrowserComponent (WebView2 on Windows). A thin native strip on
 *   top keeps what must stay native: MIDI Out (all modes), MIDI In (standalone),
 *   the embedded-engine mode (Controller / Sound / Both, engine builds only)
 *   and a Reload button for live web edits.
 *
 * THE BRIDGE (decision 4b — one generic bridge, normalised values)
 *   JS -> C++   one event "jt" with an object payload:
 *                 { t:"ready" }             page loaded: send the full state
 *                 { t:"begin", k }          start of a gesture (host undo/automation)
 *                 { t:"set",   k, v }       new normalised value 0..1
 *                 { t:"end",   k }          end of the gesture
 *                 { t:"note",  n, v }       computer-keyboard note (standalone), v 0 = off
 *                 { t:"action", a }         patch bar: init | load | save | sendall | library
 *                 { t:"action", a:"prog+" | "prog-" }       patch select (Phase 3a, P4)
 *                 { t:"action", a:"write", slot, name }     store what plays (P5)
 *                 { t:"action", a:"names" }                 re-read the slot names (P3)
 *   C++ -> JS   event "jtValues"  { key: norm, ... }  changed params only,
 *               batched by a 30 Hz timer, own echoes suppressed.
 *               event "jtInfo"    { patch, standalone }  patch name for the LCD,
 *                                 and whether keyboard note entry is allowed;
 *                                 plus (patch store, Phase 3a) slot (0..63, -1
 *                                 unknown), names [64] once read, link: "ok" |
 *                                 "busy" (Teensy input held elsewhere) | "none"
 *                                 (no Teensy output, or Sound mode).
 *               event "jtScope"   { p:[256 floats] } trigger-aligned output of the
 *                                 embedded engine (30 Hz, only while it sounds);
 *                                 { p:null } once when it stops (page shows PREVIEW).
 *
 *   Keys are the APVTS parameter IDs, which are the dotted params.yaml keys
 *   (e.g. "filter.cutoff"), so web and plugin share one vocabulary.
 *
 * THREADING
 *   parameterValueChanged can arrive on the audio thread (host automation,
 *   incoming NRPN). It only sets an atomic dirty flag. Everything else —
 *   reading values, building the event, talking to the WebView — happens on
 *   the message thread in timerCallback / the event listener.
 *
 * WEB FILES (decision 5a)
 *   Release: web/ is zipped at build time into binary data (JtWebData) and
 *   served by the resource provider. Debug: files are read straight from the
 *   source tree (JT_WEB_SOURCE_DIR) first, so an edit + Reload shows instantly.
 */

#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_extra/juce_gui_extra.h>

#include <atomic>
#include <memory>
#include <optional>
#include <unordered_map>
#include <vector>

class JT8000ControllerProcessor;
namespace jt { class JtPatchActions; class JtLibraryHost; }

namespace jt
{

class JtWebEditor : public juce::AudioProcessorEditor,
                    private juce::AudioProcessorParameter::Listener,
                    private juce::Timer
{
public:
    explicit JtWebEditor(JT8000ControllerProcessor& proc);
    ~JtWebEditor() override;

    void paint(juce::Graphics& g) override;
    void resized() override;

    /* Design canvas of the web panel (panel.css). The window keeps this aspect
     * plus the native strip, so the page's own scale-to-width fills it. */
    static constexpr int kDesignW     = 1440;
    static constexpr int kDesignH     = 490;
    static constexpr int kStripHeight = 30;

private:
    // ---- WebView ------------------------------------------------------------
    /* Builds the browser options: native integration, our "jt" event listener,
     * the resource provider and the WebView2 user-data folder (plugins cannot
     * write to the default location, so it goes under the temp folder). */
    juce::WebBrowserComponent::Options makeBrowserOptions();

    /* Serves web files for a URL path such as "/js/params.js". */
    std::optional<juce::WebBrowserComponent::Resource> getResource(const juce::String& url);

    /* Handles one "jt" event from the page (message thread). */
    void handleEvent(const juce::var& payload);

    /* Sends every parameter value (used when the page says "ready"). */
    void sendFullState();

    /* Sends "jtInfo" (patch name, standalone flag) — after ready and after any
     * patch-bar action that changes the patch. */
    void sendInfo();

    // ---- LIBRARY view (Library L1) ------------------------------------------
    /* One {t:"lib", op, id, ...} event from web/library.html: "hello" (the page
     * is up: the library view), "send" (raw SysEx to the Teensy), "state" (is
     * the Teensy there), "factory" / "jp" (JtLibraryHost). Replies go back as
     * "jtLib" {id, ...}; the Teensy's SysEx as "jtMidi" {b: [...]}. */
    void handleLibrary(const juce::var& payload);
    void replyLibrary(const juce::var& id, juce::DynamicObject* body);

    /* PANEL <-> LIBRARY: the panel keeps its design aspect; the library is
     * resized freely (taller: two banks and the parts strip) and its size is
     * kept for the next visit this session. The Teensy link goes quiet while
     * the library owns the wire. */
    void enterView(bool library);
    int  channelA() const;                   // perf.midi_channel_a as 1..16

    // ---- Parameters -----------------------------------------------------------
    /* Index into _params for a dotted key, or -1 if unknown. */
    int indexOf(const juce::String& key) const;

    void parameterValueChanged(int parameterIndex, float newValue) override;
    void parameterGestureChanged(int, bool) override {}

    /* 30 Hz: collect dirty params, drop our own echoes, emit "jtValues";
     * then sendScope(). */
    void timerCallback() override;

    /* OUTPUT display feed (Phase 2 D1a): when the embedded engine is sounding,
     * take the latest output from the processor's JtScopeTap, align to a rising
     * zero crossing, decimate to kScopePoints and emit "jtScope". */
    void sendScope();

    static constexpr int kScopeWindow = 1024;   // samples shown (~23 ms @ 44.1 kHz)
    static constexpr int kScopePoints = 256;    // points sent to the page
    std::vector<float>   _scopeScratch;         // reused, sized once in the ctor
    uint32_t             _scopeLastWrite = 0;   // skip when no new audio
    bool                 _scopeLive      = false;

    // ---- Native strip -------------------------------------------------------
    void refreshMidiOutputList();
    void showMidiInputMenu();

    JT8000ControllerProcessor& _proc;

    /* All APVTS parameters, indexed by AudioProcessorParameter::getParameterIndex(). */
    std::vector<juce::RangedAudioParameter*>     _params;
    std::unordered_map<juce::String, int>        _keyToIndex;

    /* Set from any thread by parameterValueChanged; cleared by the timer. */
    std::unique_ptr<std::atomic<bool>[]>         _dirty;

    /* Last value the PAGE sent for each param (message thread only). When the
     * APVTS reports that same value back, it is our own echo and is not sent —
     * otherwise a knob being dragged would be pulled back by stale echoes. */
    std::vector<float>                           _lastFromUi;

    /* Gestures the page opened and has not closed, so they can be closed if the
     * editor is destroyed mid-drag (a host would otherwise keep a dangling
     * automation gesture). */
    std::vector<bool>                            _gestureOpen;

    bool _pageReady = false;
    bool _libraryView = false;               // web/library.html is the page shown
    juce::Rectangle<int> _librarySize;       // its size last time (empty: none yet)
    bool _notesSent = false;                 // keyboard notes played: allNotesOff on close

    juce::ComboBox   _midiOutSelector;
    juce::ComboBox   _engineModeCombo;       // Controller / Sound / Both (engine builds only)
    juce::TextButton _midiInButton  { "MIDI In" };
    juce::TextButton _reloadButton  { "Reload" };
    int              _devicePollTicks = 0;   // MIDI hot-plug scan every ~2 s

    /* Patch bar actions; owns the native library browser while it is open. */
    std::unique_ptr<JtPatchActions> _patch;

    /* Library L1: the factory bank and JP conversion for the LIBRARY page. */
    std::unique_ptr<JtLibraryHost> _library;

    /* Declared last so it is destroyed first: its callbacks capture `this`. */
    std::unique_ptr<juce::WebBrowserComponent> _web;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(JtWebEditor)
};

} // namespace jt
