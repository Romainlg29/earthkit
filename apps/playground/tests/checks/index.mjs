import { LIST_CORE } from './listCore.mjs'
import { LIST_EXAMPLES } from './listExamples.mjs'
import { LIST_GALLERY } from './listGallery.mjs'

/** Every browser check as `[id, run]`, in the order they run and list. */
export const CHECKS = [...LIST_CORE, ...LIST_EXAMPLES, ...LIST_GALLERY]
