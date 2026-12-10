import { useMemo, useState } from 'react'

export const Layer = () => {
  const bad = useMemo(() => new Map(), [])
  const alsoBad = useState(() => new Set())
  const fine = useMemo(() => new URLSearchParams('a=1').has('a'), [])
  const handler = useMemo(() => () => new Map(), [])
  return [bad, alsoBad, fine, handler]
}
