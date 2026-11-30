/*
 * JtScopeTap.cpp — see JtScopeTap.h.
 */

#include "JtScopeTap.h"

#include <algorithm>

namespace jt
{

static_assert((JtScopeTap::kSize & (JtScopeTap::kSize - 1)) == 0, "kSize must be a power of two");

void JtScopeTap::push(const float* left, const float* right, size_t numSamples) noexcept
{
    if (left == nullptr || numSamples == 0)
        return;

    constexpr uint32_t mask = (uint32_t) kSize - 1u;
    uint32_t w = _write.load(std::memory_order_relaxed);

    if (right != nullptr)
    {
        for (size_t i = 0; i < numSamples; ++i, ++w)
            _buf[w & mask].store(0.5f * (left[i] + right[i]), std::memory_order_relaxed);
    }
    else
    {
        for (size_t i = 0; i < numSamples; ++i, ++w)
            _buf[w & mask].store(left[i], std::memory_order_relaxed);
    }

    // Publish after the samples, so a reader that sees the new count sees the data.
    _write.store(w, std::memory_order_release);
}

int JtScopeTap::snapshot(float* dest, int count) const noexcept
{
    if (dest == nullptr || count <= 0)
        return 0;

    count = std::min(count, kSize);
    constexpr uint32_t mask = (uint32_t) kSize - 1u;
    const uint32_t end   = _write.load(std::memory_order_acquire);
    const uint32_t start = end - (uint32_t) count;          // unsigned wrap is intended

    for (int i = 0; i < count; ++i)
        dest[i] = _buf[(start + (uint32_t) i) & mask].load(std::memory_order_relaxed);

    return count;
}

} // namespace jt
