/*
 * JtScopeTap.h — lock-free tap of the embedded engine's output for the
 * web UI's OUTPUT display (Phase 2 decision D1a).
 *
 * Producer: the audio thread, right after EngineHost::render(), calls push().
 * Consumer: the editor's message-thread timer calls snapshot() ~30 times a
 * second, then trigger-aligns and decimates for the display.
 *
 * COST
 *   Nothing at all unless an editor has called setEnabled(true) AND the engine
 *   is sounding (processBlock only pushes in Sound/Both). When active: one
 *   add + one relaxed atomic store per sample (mono mix of L/R) — no locks,
 *   no allocation, no system calls on the audio thread.
 *
 * WHY ATOMIC FLOATS
 *   The reader may overlap a write. A torn read of a few samples is harmless
 *   for a display, but a plain-float data race is undefined behaviour in C++,
 *   so each slot is a relaxed std::atomic<float> (lock-free on x86/ARM).
 */

#pragma once

#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>

namespace jt
{

class JtScopeTap
{
public:
    /* Ring length in samples. Power of two (index wraps with a mask).
     * 4096 @ 44.1 kHz ≈ 93 ms — enough for a trigger search plus a window. */
    static constexpr int kSize = 4096;

    /* Editor open/closed. The audio thread checks this before doing any work. */
    void setEnabled(bool on) noexcept            { _enabled.store(on, std::memory_order_relaxed); }
    bool isEnabled() const noexcept              { return _enabled.load(std::memory_order_relaxed); }

    /* Audio thread. Mono mix of the two channels (right may be null for a mono
     * host). Never blocks. */
    void push(const float* left, const float* right, size_t numSamples) noexcept;

    /* Message thread. Copies the most recent `count` samples (oldest first)
     * into dest. count is clamped to kSize. Returns the number copied. */
    int snapshot(float* dest, int count) const noexcept;

    /* Total samples ever pushed (wraps). Lets the reader skip work when no new
     * audio has arrived since its last look. */
    uint32_t writeCount() const noexcept         { return _write.load(std::memory_order_acquire); }

private:
    std::array<std::atomic<float>, kSize> _buf {};
    std::atomic<uint32_t>                 _write   { 0 };
    std::atomic<bool>                     _enabled { false };
};

} // namespace jt
