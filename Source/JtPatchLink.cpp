/*
 * JtPatchLink.cpp — the plugin's side of the Teensy's 64 performances
 * See JtPatchLink.h.
 *
 * (c) 2026 Kris Bishop - MIT licensed.
 */
#include "JtPatchLink.h"

#include "PluginProcessor.h"
#include "gen/JtParamTable.h"

#if JT8000_HAS_ENGINE
 #include "core/JtXfer.h"           // the protocol helpers (rq1, dt1, unpack7)
 #include "core/ParameterStore.h"
 #include "core/Performance.h"
#endif

namespace jt
{

namespace
{
    constexpr int    kTimerMs      = 20;     // message-thread housekeeping
    constexpr juce::uint32 kImageTimeout = 2000;   // give up on a live image after this
    constexpr juce::uint32 kNamesAfterWriteMs = 400;   // re-read names after a WRITE
    constexpr juce::uint32 kNamesAfterQuietMs = 800;   // after the live image, leaving quiet
    constexpr int    kChunk        = 64;     // JTF1 bytes per area-71 message (JtXfer::kChunk)
    constexpr int    kModeSound    = 1;      // engine mode: the hardware wire is silent

    const juce::String kNoName;

    juce::uint32 nowMs() { return juce::Time::getMillisecondCounter(); }
}

JtPatchLink::JtPatchLink (JT8000ControllerProcessor& proc)
    : _proc (proc)
{
   #if JT8000_HAS_ENGINE
    _scratch = std::make_unique<JT::ParameterStore>();
    _img.resize ((size_t) JT::Performance::kMaxEncodedSize);
   #endif
    startTimer (kTimerMs);
}

JtPatchLink::~JtPatchLink()
{
    stopTimer();
    const juce::ScopedLock sl (_inLock);
    if (_in != nullptr) _in->stop();
    _in.reset();
}

// =============================================================================
// P1 — pairing the Teensy's input with the chosen output
// =============================================================================
void JtPatchLink::outputChanged (const juce::String& outputName)
{
    {
        const juce::ScopedLock sl (_inLock);
        if (_in != nullptr) _in->stop();
        _in.reset();
        _inId.clear();
    }
    _input = Input::None;
    _namesValid = false;
    _current = -1;

   #if JT8000_HAS_ENGINE
    if (outputName.isNotEmpty())
    {
        for (const auto& d : juce::MidiInput::getAvailableDevices())
        {
            if (d.name != outputName)
                continue;
            if (_proc.isMidiInputOpen (d.identifier))
            {
                _input = Input::Open;          // the user opened it: its traffic already arrives
                break;
            }
            if (auto in = juce::MidiInput::openDevice (d.identifier, this))
            {
                in->start();
                const juce::ScopedLock sl (_inLock);
                _inId = d.identifier;
                _in = std::move (in);
                _input = Input::Open;
            }
            else
            {
                _input = Input::Busy;          // another program (the DAW) holds it
            }
            break;
        }
    }
    if (_input == Input::Open)
        refreshNames();
   #else
    juce::ignoreUnused (outputName);
   #endif
    notify();
}

juce::String JtPatchLink::openInputId() const
{
    const juce::ScopedLock sl (_inLock);
    return _inId;
}

bool JtPatchLink::canSend() const
{
   #if JT8000_HAS_ENGINE
    return _proc.getDirectMidiOutId().isNotEmpty() && _proc.engineMode() != kModeSound;
   #else
    return false;
   #endif
}

bool JtPatchLink::canFollow() const
{
    return canSend() && _input == Input::Open;
}

const juce::String& JtPatchLink::slotName (int slot) const
{
    return (slot >= 0 && slot < kSlots) ? _names[(size_t) slot] : kNoName;
}

// =============================================================================
// Sending
// =============================================================================
void JtPatchLink::send (const juce::MidiMessage& msg)
{
    _proc.forwardToTeensy (msg);          // direct output; silent in Sound mode
}

void JtPatchLink::sendSysExBody (const uint8_t* full, size_t n)
{
    // 'full' is F0 .. F7 as the core helpers build it; JUCE wants the body.
    if (n >= 2)
        send (juce::MidiMessage::createSysExMessage (full + 1, (int) n - 2));
}

void JtPatchLink::sendRaw (const uint8_t* full, size_t n)
{
    if (canSend())
        sendSysExBody (full, n);
}

void JtPatchLink::setQuiet (bool quiet)
{
    if (_quiet == quiet) return;
    _quiet = quiet;
    if (_quiet)
    {
        _imgWanted  = false;                 // nothing of ours is being answered now
        _namesDueMs = 0;
        return;
    }
    // Back: what plays may have changed (an audition), and the slots (a SEND).
    // One request at a time on the Teensy: the image now, the names after it.
    requestLiveImage();
    _namesDueMs = nowMs() + kNamesAfterQuietMs;
}

void JtPatchLink::refreshNames()
{
   #if JT8000_HAS_ENGINE
    if (! canSend() || _quiet) return;
    uint8_t m[16];
    // RQ1 03 00 00 00, size 00 40 00 14: the commons of all 64 (JtXfer.h)
    const size_t n = JT::JtXfer::rq1 (m, 0x03, 0x00, 0x00, 0x00, 0x00, kSlots, 0x00, 0x14);
    _namesSeen = 0;
    _namesDueMs = 0;
    sendSysExBody (m, n);
   #endif
}

void JtPatchLink::requestLiveImage()
{
   #if JT8000_HAS_ENGINE
    if (! canFollow() || _quiet) return;
    uint8_t m[16];
    const size_t n = JT::JtXfer::rq1 (m, 0x01, 0x00, 0x71, 0x00, 0, 0, 0, 0);
    _seen.fill (false);
    _imgWanted  = true;
    _imgAskedMs = nowMs();
    sendSysExBody (m, n);
   #endif
}

void JtPatchLink::select (int slot)
{
    if (! canSend() || slot < 0 || slot >= kSlots) return;
    // P4: Program Change on layer A's channel (the Teensy takes A's or B's).
    send (juce::MidiMessage::programChange (_proc.channelA.load(), slot));
    _current = slot;
    if (_names[(size_t) slot].isNotEmpty())
        _proc.setPatchName (_names[(size_t) slot]);
    requestLiveImage();                   // P2: the panel follows
    notify();
}

void JtPatchLink::step (int delta)
{
    const int base = _current < 0 ? 0 : _current;
    select (((base + delta) % kSlots + kSlots) % kSlots);
}

bool JtPatchLink::write (int slot, const juce::String& name)
{
   #if JT8000_HAS_ENGINE
    if (! canSend() || slot < 0 || slot >= kSlots) return false;
    // DT1 03 pp 7F 00: 01, then 16 name bytes (ASCII 32..125, space padded)
    uint8_t d[17];
    d[0] = 1;
    const auto ascii = name.substring (0, 16).toStdString();
    for (size_t i = 0; i < 16; ++i)
    {
        const int c = i < ascii.size() ? (unsigned char) ascii[i] : ' ';
        d[1 + i] = (uint8_t) ((c < 32 || c > 125) ? ' ' : c);
    }
    uint8_t m[32];
    const size_t n = JT::JtXfer::dt1 (m, 0x03, (uint8_t) slot, 0x7F, 0x00, d, sizeof d);
    sendSysExBody (m, n);

    const auto trimmed = name.substring (0, 16).trimEnd();
    _current = slot;
    if (trimmed.isNotEmpty())
    {
        _names[(size_t) slot] = trimmed;
        _proc.setPatchName (trimmed);
    }
    _namesDueMs = nowMs() + kNamesAfterWriteMs;   // read them back from the Teensy
    notify();
    return true;
   #else
    juce::ignoreUnused (slot, name);
    return false;
   #endif
}

// =============================================================================
// Receiving
// =============================================================================
void JtPatchLink::handleIncomingMidiMessage (juce::MidiInput*, const juce::MidiMessage& msg)
{
    // Everything from the Teensy goes through the processor's normal input
    // path (NRPN mirror, status feed, engine tee); it hands SysEx and Program
    // Change back to receive().
    _proc.onTeensyInput (msg);
}

void JtPatchLink::receive (const juce::MidiMessage& msg)
{
    const juce::ScopedLock sl (_qLock);
    _queue.push_back (msg);
}

void JtPatchLink::timerCallback()
{
    std::vector<juce::MidiMessage> batch;
    {
        const juce::ScopedLock sl (_qLock);
        batch.swap (_queue);
    }
    for (const auto& m : batch)
        process (m);

    const juce::uint32 now = nowMs();
    if (_imgWanted && now - _imgAskedMs > kImageTimeout)
        _imgWanted = false;                                  // the Teensy did not answer
    if (! _quiet && _namesDueMs != 0 && (juce::int32) (now - _namesDueMs) >= 0)
        refreshNames();
}

void JtPatchLink::process (const juce::MidiMessage& msg)
{
    if (msg.isProgramChange())
    {
        // Selected elsewhere (the ESP32, a keyboard): the Teensy passed it on.
        const int slot = msg.getProgramChangeNumber();
        if (slot < 0 || slot >= kSlots) return;
        _current = slot;
        if (_names[(size_t) slot].isNotEmpty())
            _proc.setPatchName (_names[(size_t) slot]);
        requestLiveImage();
        notify();
        return;
    }
    if (msg.isSysEx())
    {
        if (onSysEx) onSysEx (msg);           // Library L1: the page's replies
        takeSysEx (msg.getSysExData(), msg.getSysExDataSize());
    }
}

void JtPatchLink::takeSysEx (const uint8_t* b, int n)
{
   #if JT8000_HAS_ENGINE
    // DT1 from the Teensy: 41 dev 00 06 12 a3 a2 a1 a0 data.. sum
    if (n < 11 || b[0] != 0x41 || b[2] != 0x00 || b[3] != 0x06 || b[4] != 0x12)
        return;
    const uint8_t* a = b + 5;
    const uint8_t* d = b + 9;
    const int len = n - 10;

    // P3: a slot's common area -> its name
    if (a[0] == 0x03 && a[1] < kSlots && a[2] == 0x00 && a[3] == 0x00 && len >= 16)
    {
        _names[a[1]] = juce::String (juce::CharPointer_ASCII ((const char*) d), 16).trimEnd();
        if (++_namesSeen >= kSlots)
            _namesValid = true;
        if (_namesSeen >= kSlots || a[1] == _current)
            notify();
        return;
    }

    // P2: a chunk of what plays (01 00 71 kk)
    if (_imgWanted && a[0] == 0x01 && a[1] == 0x00 && a[2] == 0x71 && a[3] < _seen.size())
    {
        uint8_t raw[kChunk];
        const size_t m = JT::JtXfer::unpack7 (d, (size_t) len, raw, sizeof raw);
        const size_t at = (size_t) a[3] * kChunk;
        if (m == 0 || at + m > _img.size()) { _imgWanted = false; return; }
        std::memcpy (_img.data() + at, raw, m);
        _seen[a[3]] = true;

        if (! _seen[0]) return;                     // the length is in chunk 0
        auto get32 = [this] (size_t o)
        {
            return (size_t) _img[o] | ((size_t) _img[o + 1] << 8)
                 | ((size_t) _img[o + 2] << 16) | ((size_t) _img[o + 3] << 24);
        };
        const size_t total = JT::Performance::kHeaderSize + get32 (32) + get32 (36)
                           + JT::Performance::kCrcSize;
        if (total > _img.size()) { _imgWanted = false; return; }
        for (size_t c = 0; c < (total + kChunk - 1) / kChunk; ++c)
            if (! _seen[c]) return;                 // not all here yet
        _imgWanted = false;
        applyImage (total);
    }
   #else
    juce::ignoreUnused (b, n);
   #endif
}

// =============================================================================
// P2 — a JTF1 into APVTS
// =============================================================================
void JtPatchLink::applyImage (size_t total)
{
   #if JT8000_HAS_ENGINE
    JT::ParameterStore& s = *_scratch;
    const auto lr = JT::Performance::load (_img.data(), total, s, JT::Origin::SysEx);
    if (lr.status != JT::Performance::Status::Ok)
        return;

    const auto& su = lr.info.setup;
    const auto layer = (uint8_t) _proc.inboundLayer();   // the layer on screen

    // perf.* come from the setup (Scope::Performance is the caller's, not the
    // image's); perf.edit_target is the user's and is left alone.
    auto perfValue = [&su] (const juce::String& key, float& out)
    {
        if (key == "perf.mode")           { out = su.perfMode;                 return true; }
        if (key == "perf.split_note")     { out = su.splitNote;                return true; }
        if (key == "perf.balance")        { out = su.balance;                  return true; }
        if (key == "perf.voice_split")    { out = su.voiceSplit;               return true; }
        if (key == "perf.midi_channel_a") { out = (float) (su.midiChannelA - 1); return true; }
        if (key == "perf.midi_channel_b") { out = (float) (su.midiChannelB - 1); return true; }
        return false;
    };

    // The Teensy already has these values: nothing goes back out.
    _proc._suppressEcho.store (true);
    for (int i = 0; i < JtParams::kNumParams; ++i)
    {
        const auto& p = JtParams::kParams[i];
        auto* ap = _proc.apvts.getParameter (p.juceId);
        if (ap == nullptr)
            continue;

        float eng = 0.0f;
        switch (p.scope)
        {
            case JtParams::Scope::Patch:
            case JtParams::Scope::PatchShared:
                if (JT::ParameterStore::indexOf (p.paramId) >= JT::ParameterStore::kCount)
                    continue;                       // a parameter this engine lacks
                eng = s.getEngineering (p.paramId,
                                        p.scope == JtParams::Scope::Patch ? layer : (uint8_t) 0);
                break;
            case JtParams::Scope::Performance:
                if (! perfValue (p.key, eng))
                    continue;
                break;
            default:
                continue;                           // Global: not part of a performance
        }
        const float norm = ap->convertTo0to1 (eng);
        if (std::abs (ap->getValue() - norm) > 1.0e-6f)
            ap->setValueNotifyingHost (norm);
    }
    _proc._suppressEcho.store (false);

    const auto name = juce::String (juce::CharPointer_ASCII (lr.info.name)).trimEnd();
    if (name.isNotEmpty())
        _proc.setPatchName (name);
    notify();
   #else
    juce::ignoreUnused (total);
   #endif
}

void JtPatchLink::notify()
{
    if (onChanged)
        onChanged();
}

} // namespace jt
