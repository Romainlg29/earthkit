/** What a loader says when a decoder is missing, and how to give it one. */
const MISSING_DECODERS: readonly (readonly [RegExp, string])[] = [
  [/DRACOLoader/i, 'Its geometry is Draco-compressed: pass dracoLoader (new DRACOLoader(), from three/addons/loaders/DRACOLoader.js).'],
  [/KTX2Loader/i, 'Its textures are KTX2: pass ktx2Loader (three/addons/loaders/KTX2Loader.js, with its transcoder path set and detectSupport called).'],
  [/MeshoptDecoder/i, 'Its geometry is Meshopt-compressed: pass meshoptDecoder (three/addons/libs/meshopt_decoder.module.js).'],
  [/status 40[13]|\b40[13]\b/, 'The server refused it: check the token, or the fetchOptions headers.'],
]

/** The error's message, with the fix in front of it when it is a known one. */
export const explainLoadError = (error: Error): string => {
  const known = MISSING_DECODERS.find(([pattern]) => pattern.test(error.message))

  return known === undefined ? error.message : `${known[1]} (${error.message})`
}
