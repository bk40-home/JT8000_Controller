/*
 * JtLibraryHost.h — what the LIBRARY page needs from the plugin's C++
 *
 * Library Phase L1 (Kris 2 Dec 2026, juce-ui/library-ui-proposal-2026-12-02.md,
 * U1a / U6). The LIBRARY page (web/library.html: fm1-kit's library page with the
 * JT adapter) holds every performance as its JTF1 image and does part moves
 * itself, byte for byte. Two things it cannot do in JavaScript, and asks here:
 *
 *   factory    the JT-8000 factory bank, built exactly as the Teensy builds a
 *              slot nothing was stored in (JtXfer::build): the 63 JP programs of
 *              FactoryBank through JpMap::applyProgram, then Performance::save;
 *              slot 64 is INIT (JpMap::initProgram, as JtXfer::imageOf).
 *   convertJp  JP-8000 / JP-8080 programs from an opened .syx / .mid (the page
 *              parses the file; one program = upper 248 + lower 248 + M-vance's
 *              16 performance bytes) into JTF1 the same way. No JP<->JT mapping
 *              lives in JavaScript (U6).
 *
 * Images go to the page as standard base64. Message thread only (the page's
 * requests arrive there). Needs the engine's core (JT8000_HAS_ENGINE); without
 * it available() is false and both answer nothing.
 *
 * (c) 2026 Kris Bishop - MIT licensed.
 */
#pragma once

#include <juce_core/juce_core.h>

#include <memory>

namespace JT { class ParameterStore; }

namespace jt
{

class JtLibraryHost
{
public:
    JtLibraryHost();
    ~JtLibraryHost();

    // The engine's core is in this build: the answers below are real.
    bool available() const;

    // The 64 factory performances as base64 JTF1 (empty when !available()).
    // channelA: the layer-A MIDI channel 1..16 the images carry (the Teensy
    // uses its user channel A; the page keeps whatever a slot already has).
    juce::StringArray factoryImages (int channelA);

    // One JP program as hex (1024 characters: upper, lower, the 16 perf bytes)
    // -> base64 JTF1, or "" when it does not read.
    juce::String convertJp (const juce::String& hex, int channelA);

private:
   #if JT8000_HAS_ENGINE
    std::unique_ptr<JT::ParameterStore> _scratch;    // built in, never the live store
   #endif

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (JtLibraryHost)
};

} // namespace jt
