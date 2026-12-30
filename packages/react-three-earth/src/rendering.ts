export {
  EarthRenderPipeline,
  type EarthRenderPipelineAntialiasing,
  type EarthRenderPipelineEventMap,
  type EarthRenderPipelineInputs,
  type EarthRenderPipelineOptions,
  type EarthRenderPipelineOutput,
  type EarthRenderPipelineResolutionScale,
} from './core/EarthRenderPipeline.js'
export { AUTO_RESOLUTION_SCALES } from './core/adaptiveResolutionScale.js'
export { TRANSLUCENT_LAYER, TRANSLUCENT_RENDER_PASS, TRANSLUCENT_RENDER_PASS_NAME } from './core/TranslucentPass.js'
export { prefersWebGLBackend } from './core/renderer.js'
export {
  BackgroundCompilationGroup,
  backgroundCompilationsPending,
  compileInBackground,
  compilesInBackground,
  enableBackgroundCompilation,
  onBackgroundCompilationSettled,
  type BackgroundCompilationOptions,
} from './core/backgroundCompilation.js'
