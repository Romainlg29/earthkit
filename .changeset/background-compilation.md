---
'@earthkit/globe': minor
'@earthkit/clouds': patch
---

Shaders can compile in the background: `compileInBackground(material)` marks a material whose GPU pipeline the renderer creates asynchronously (WebGPU's `createRenderPipelineAsync`, or WebGL 2's `KHR_parallel_shader_compile` where the browser has it), skipping its draws until it is ready instead of freezing the frame while the driver compiles it; `onReady` is called once it is. The earth turns it on for its renderer in `update` (`enableBackgroundCompilation` for renderers drawn without an earth). The clouds use it for their render pass, the largest shader of the frame: the layer appears once it has compiled (with a frame requested), the map keeps moving meanwhile, and `quality: 'auto'` measures frames only once the clouds draw.
