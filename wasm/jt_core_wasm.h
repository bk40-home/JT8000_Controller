/*
 * jt_core_wasm.h — the JT-8000 engine core's conversions as WebAssembly, for
 * the LIBRARY page as a web page (GitHub Pages, H-2; juce-ui/web-hosting-
 * proposal-2026-12-02.md H3b). The same answers as the plugin's JtLibraryHost:
 *
 *   factory   the 64 factory performances as the Teensy builds an unstored slot
 *             (JtXfer::build: FactoryBank through JpMap::applyProgram, then
 *             Performance::save; slot 64 INIT)
 *   convert   one JP-8000 / JP-8080 program (upper 248 + lower 248 + the 16
 *             M-vance performance bytes) -> JTF1, the same way
 *
 * One shared buffer carries data both ways (the page writes a program into it,
 * reads an image out of it): jt_buf() is its address in the module's memory,
 * jt_buf_size() its size. Each call returns the JTF1 length, 0 on failure.
 * Built by tools/build_wasm.py (zig c++, wasm32-wasi reactor: no JS glue).
 *
 * (c) 2026 Kris Bishop - MIT licensed.
 */
#pragma once

#include <stdint.h>

#define JT_WASM_EXPORT(name) __attribute__((export_name(#name)))

extern "C" {

JT_WASM_EXPORT(jt_buf)           uint8_t* jt_buf();
JT_WASM_EXPORT(jt_buf_size)      uint32_t jt_buf_size();
JT_WASM_EXPORT(jt_factory_count) uint32_t jt_factory_count();     // 64 (63 programs + INIT)
JT_WASM_EXPORT(jt_factory)       uint32_t jt_factory (uint32_t index, uint32_t channelA);
JT_WASM_EXPORT(jt_convert)       uint32_t jt_convert (uint32_t channelA);

}
