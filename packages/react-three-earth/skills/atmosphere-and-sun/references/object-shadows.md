# Shadows from models and buildings

```tsx
import { Anchor, Atmosphere, AtmosphereObjectShadows, RenderPipeline } from '@earthkit/globe/react'

export function ShadowedScene() {
  return (
    <RenderPipeline>
      <Atmosphere>
        <AtmosphereObjectShadows distanceMeters={1500} />
      </Atmosphere>
      <Anchor position={[-74.0115, 40.7075, 10]}>
        <mesh castShadow position={[0, 0, 50]}>
          <boxGeometry args={[20, 20, 100]} />
          <meshStandardMaterial color="orange" />
        </mesh>
      </Anchor>
    </RenderPipeline>
  )
}
```

In vanilla: `atmosphere.objectShadows.set({ distanceMeters: 1500 })`, and `atmosphere.objectShadows.enabled = false` to turn
them off. Mounting, unmounting and every setting apply live, with no shader rebuilt.

## What casts, what is shaded

- **Cast**: the map style's `fill-extrusion` buildings standing in 3D, on their own; and every visible mesh whose `castShadow`
  is true. A loaded glTF sets it on none: `model.traverse(object => { object.castShadow = true })`.
- **Shaded**: everything the atmosphere's light shades (terrain, sea, buildings, models with a lit node material).
  `receiveShadow` is not read. The sky's light stays, so shadows are blue, not black; moonlight casts none.
- Terrain does not cast: a mountain leaves its far side dark, not the valley behind it. Neither do `@earthkit/scatter`'s
  objects (they have contact shadows). Clouds have their own shadows (`<CloudShadows>`).
- `AtmosphereLight.castShadow` stays false and `renderer.shadowMap` is not used: do not set either.

## Reach and sharpness

One to three depth maps (`cascades`, default 3) follow the camera, each five times as wide as the one before.

| Setting | Default | Effect |
| --- | --- | --- |
| `distanceMeters` | 1500 | How far past the nearest caster shadows reach, farther from high up (three more times the distance to that caster). Less is sharper. |
| `mapSize` | 1024 | Texels across each map. 2048 is crisper, for four times the memory: 3 × 4 MB at 1024, 3 × 16 MB at 2048. |
| `cascades` | 3 | Fewer cost less and are coarser near the camera. |

## Cost

- A map is drawn again only when the view leaves it, a caster in it moved enough to show (about a quarter of its texel) or changed, or the sun turned by 0.006°. A still
  camera over a still city draws none, whatever the frame rate; rendering on demand gets the frames it needs by itself.
- A moving caster costs two maps a frame at most: the nearest at once, the wider ones in turn, less often the wider they
  are: their texels are larger. A map redraws every caster in it, so in a city turn `castShadow` off on small things that move.
- Skinned, morphing and batched meshes, and materials with a `positionNode`, count as moving in every frame there is. Turn
  `castShadow` off on those too small to matter.
- Every lit pixel costs four texture reads, eight where two maps meet. Off, one branch.
- Every lit shader binds one more texture, on or off: a WebGPU fragment shader has 16 at most, and the sea with every feature uses 13.
- `atmosphere.objectShadows.inspect()` gives the casters, the maps drawn in the last frame and in all, and the CPU time.

## Common mistakes

- **The shadow keeps an old shape**: a uniform behind an `opacityNode`, `maskNode` or `alphaTestNode` changed, a cut-out texture scrolled (`offset`), or vertices were written on the GPU. Call
  `atmosphere.objectShadows.invalidate()` and `earth.requestFrame()`.
- **Two views of one scene**: the maps follow the first camera that renders in a frame. A second view far from it has few shadows or none.
- **No shadow from a model**: `castShadow` is on the group, not its meshes. three does not inherit it.
- **No shadow at all**: the map is flat (it is unlit), the sun is down, or the scene has its own lights instead of `<Atmosphere>`.
- **A thin object's shadow breaks up** far away: it is narrower than a texel there. Lower `distanceMeters` or raise `mapSize`.
- **An animated shadow lags in the distance**: with `frameloop="demand"`, keep calling `earth.requestFrame()` while it moves.
