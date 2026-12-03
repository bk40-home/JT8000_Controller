/*
 * jt_core_wasm.cpp — see jt_core_wasm.h. Kept line for line with the plugin's
 * Source/JtLibraryHost.cpp (and so with JtXfer::build on the Teensy).
 *
 * (c) 2026 Kris Bishop - MIT licensed.
 */
#include "jt_core_wasm.h"

#include "core/JpMap.h"
#include "core/ParameterStore.h"
#include "core/Performance.h"
#include "gen/FactoryBank.h"

#include <string.h>

namespace
{
    // Big enough for a program in (512 bytes) and a performance out (kMaxEncodedSize).
    uint8_t g_buf[JT::Performance::kMaxEncodedSize + 64];
    JT::ParameterStore g_scratch;                // built in, never anything live

    uint8_t channel (uint32_t c) { return (uint8_t) (c < 1 ? 1 : c > 16 ? 16 : c); }

    // One JP program -> JTF1 in g_buf (JtXfer::build): defaults, the program, saved under its own name.
    uint32_t build (const JT::JpMap::Program& p, uint32_t channelA)
    {
        g_scratch.resetToDefaults (JT::Origin::SysEx);
        const JT::Performance::Setup su = JT::JpMap::applyProgram (g_scratch, p, channel (channelA), JT::Origin::SysEx);
        char name[JT::JpMap::kNameLen + 1];
        JT::JpMap::programName (p, name);
        return (uint32_t) JT::Performance::save (g_scratch, name, 0, su, g_buf, sizeof g_buf);
    }
}

extern "C" {

uint8_t* jt_buf()               { return g_buf; }
uint32_t jt_buf_size()          { return (uint32_t) sizeof g_buf; }
uint32_t jt_factory_count()     { return (uint32_t) JT::FactoryBank::kCount + 1; }

uint32_t jt_factory (uint32_t index, uint32_t channelA)
{
    if (index < JT::FactoryBank::kCount)
        return build (JT::FactoryBank::kPrograms[index], channelA);
    if (index == JT::FactoryBank::kCount)              // slot 64: INIT (JtXfer::imageOf)
    {
        JT::JpMap::Program init;
        JT::JpMap::initProgram (init);
        return build (init, channelA);
    }
    return 0;
}

uint32_t jt_convert (uint32_t channelA)
{
    JT::JpMap::Program p;
    static_assert (sizeof p == JT::JpMap::kPatchBytes * 2 + JT::JpMap::kPerfBytes, "Program is packed");
    memcpy (&p, g_buf, sizeof p);
    auto* b = reinterpret_cast<uint8_t*> (&p);
    for (size_t i = 0; i < sizeof p; ++i) b[i] &= 0x7F;    // JP bytes are 7-bit
    return build (p, channelA);
}

}
