---
name: optimize-webgpu
description: >-
  WebGPU performance patterns for render and compute code: mapped buffers on creation, packed and interleaved
  vertices, uniform buffers split by update frequency, one large uniform buffer with offsets, and mapped-buffer
  uploads. Use when writing or optimizing WebGPU, TSL or three.js WebGPU render code, reducing draw-call or
  upload overhead, or reviewing GPU performance.
---

# Optimizing WebGPU

Adapted from [WebGPU Speed and Optimization](https://github.com/webgpu/webgpufundamentals/blob/main/webgpu/lessons/webgpu-optimization.md)
(webgpufundamentals, BSD-3-Clause). The full guide with code is in [reference.md](reference.md); read the section you need.

The guide's own caveat applies: most apps do not need these. Measure first, and optimize only what the profile shows.

## Patterns

1. **Mapped on creation.** Create buffers with `mappedAtCreation: true` and fill them directly instead of creating then `writeBuffer`.
2. **Pack and interleave vertices.** Use compact formats (`unorm8x4`, `snorm16x2`) and one interleaved vertex buffer per mesh.
3. **Split uniform buffers by update frequency.** Shared (per frame), material, and per-model data in separate buffers and bind groups, so only what changed is written.
4. **Separate more uniforms.** Keep rarely changing values apart from per-frame ones so uploads stay small.
5. **One large uniform buffer with dynamic offsets.** Many objects share one buffer and bind group, with offsets instead of one buffer per object.
6. **Mapped buffers for uploads.** Reuse a pool of mapped staging buffers rather than `writeBuffer` for large per-frame data, and avoid stalls waiting for `mapAsync`.

## Rules of thumb

- Reduce JavaScript work per draw (setBindGroup, setVertexBuffer, writes) before reducing GPU work; render bundles help for static scenes.
- Never create buffers, bind groups or pipelines inside the frame loop.
- Batch uploads into one `writeBuffer` of contiguous data where possible.
- In this repo: TSL and node materials only, no GLSL. Apply these ideas through three's WebGPU renderer APIs.
