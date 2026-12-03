/*
 * JtLibraryHost.cpp — see JtLibraryHost.h.
 *
 * (c) 2026 Kris Bishop - MIT licensed.
 */
#include "JtLibraryHost.h"

#if JT8000_HAS_ENGINE
 #include "core/JpMap.h"
 #include "core/ParameterStore.h"
 #include "core/Performance.h"
 #include "gen/FactoryBank.h"
 #include <vector>
#endif

namespace jt
{

#if JT8000_HAS_ENGINE
namespace
{
    // One JP program -> JTF1, exactly as JtXfer::build does it on the Teensy:
    // the scratch store from defaults, the program applied, saved under the
    // program's own name (category 0). Returns base64, "" on failure.
    juce::String build (JT::ParameterStore& s, const JT::JpMap::Program& p, int channelA)
    {
        s.resetToDefaults (JT::Origin::SysEx);
        const JT::Performance::Setup su =
            JT::JpMap::applyProgram (s, p, (uint8_t) juce::jlimit (1, 16, channelA), JT::Origin::SysEx);
        char name[JT::JpMap::kNameLen + 1];
        JT::JpMap::programName (p, name);

        std::vector<uint8_t> out (JT::Performance::kMaxEncodedSize);
        const size_t n = JT::Performance::save (s, name, 0, su, out.data(), out.size());
        return n == 0 ? juce::String() : juce::Base64::toBase64 (out.data(), n);
    }
}
#endif

JtLibraryHost::JtLibraryHost()
{
   #if JT8000_HAS_ENGINE
    _scratch = std::make_unique<JT::ParameterStore>();
   #endif
}

JtLibraryHost::~JtLibraryHost() = default;

bool JtLibraryHost::available() const
{
   #if JT8000_HAS_ENGINE
    return true;
   #else
    return false;
   #endif
}

juce::StringArray JtLibraryHost::factoryImages (int channelA)
{
    juce::StringArray out;
   #if JT8000_HAS_ENGINE
    for (size_t i = 0; i < JT::FactoryBank::kCount; ++i)
        out.add (build (*_scratch, JT::FactoryBank::kPrograms[i], channelA));
    JT::JpMap::Program init;                       // slot 64: INIT (JtXfer::imageOf)
    JT::JpMap::initProgram (init);
    out.add (build (*_scratch, init, channelA));
   #else
    juce::ignoreUnused (channelA);
   #endif
    return out;
}

juce::String JtLibraryHost::convertJp (const juce::String& hex, int channelA)
{
   #if JT8000_HAS_ENGINE
    JT::JpMap::Program p;
    constexpr int kBytes = (int) sizeof p;          // 248 + 248 + 16
    static_assert (sizeof p == JT::JpMap::kPatchBytes * 2 + JT::JpMap::kPerfBytes, "Program is packed");
    if (hex.length() != kBytes * 2 || ! hex.containsOnly ("0123456789abcdefABCDEF"))
        return {};
    auto* b = reinterpret_cast<uint8_t*> (&p);
    for (int i = 0; i < kBytes; ++i)
        b[i] = (uint8_t) (hex.substring (i * 2, i * 2 + 2).getHexValue32() & 0x7F);   // JP bytes are 7-bit
    return build (*_scratch, p, channelA);
   #else
    juce::ignoreUnused (hex, channelA);
    return {};
   #endif
}

} // namespace jt
