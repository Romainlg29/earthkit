import { commentLength } from './rules/commentLength.js'
import { noAbbreviations } from './rules/noAbbreviations.js'
import { noAllocationInHotCode } from './rules/noAllocationInHotCode.js'
import { noDottedCompoundParts } from './rules/noDottedCompoundParts.js'
import { noFillerComments } from './rules/noFillerComments.js'
import { noGlsl } from './rules/noGlsl.js'
import { noHardcodedUrls } from './rules/noHardcodedUrls.js'
import { noNewInRender } from './rules/noNewInRender.js'
import { noObjectDictionaries } from './rules/noObjectDictionaries.js'
import { noPrivateFields } from './rules/noPrivateFields.js'

/** The earthkit rules no published oxlint plugin has. Each one is an AGENTS.md rule; see README.md. */
export default {
  meta: { name: 'earthkit' },
  rules: {
    'comment-length': commentLength,
    'no-abbreviations': noAbbreviations,
    'no-allocation-in-hot-code': noAllocationInHotCode,
    'no-dotted-compound-parts': noDottedCompoundParts,
    'no-filler-comments': noFillerComments,
    'no-glsl': noGlsl,
    'no-hardcoded-urls': noHardcodedUrls,
    'no-new-in-render': noNewInRender,
    'no-object-dictionaries': noObjectDictionaries,
    'no-private-fields': noPrivateFields,
  },
}
