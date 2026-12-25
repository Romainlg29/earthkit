import { Line3, Vector3 } from 'three'

/** How fast sound travels in air at 15 °C, metres a second. */
export const SPEED_OF_SOUND_METERS_PER_SECOND = 340

/** Thunder is not heard past here, metres: the air bends it upwards. */
const FARTHEST_THUNDER_METERS = 25_000
/** Nearer than this, metres, thunder grows no louder. */
const NEAREST_THUNDER_METERS = 50

/** A flash of lightning where it is, in the globe's world axes (Earth-centred, metres). */
export interface LightningDischarge {
  /** `'ground'` strikes the ground as a bolt; `'cloud'` stays inside the clouds. */
  kind: 'cloud' | 'ground'
  /** The middle of its light, inside the clouds. */
  position: Vector3
  /** The ends of its channel, whose length the thunder comes from: `end` is the point struck when `kind` is `'ground'`. */
  start: Vector3
  end: Vector3
}

/** The thunder of a flash as it reaches the camera. */
export interface LightningThunder {
  /** The flash it comes from: `discharge.position` for a positional sound. */
  discharge: LightningDischarge
  /** How far its nearest part is, metres. */
  distanceMeters: number
  /** How long it rolls, seconds: from the channel's nearest part to its farthest. */
  durationSeconds: number
  /** How loud, for a gain: 1 at a kilometre, falling with the distance (0.1 at ten), 20 at most. */
  loudness: number
}

/** The events of a `Lightning` effect (`lightning.addEventListener('thunder', listener)`). */
export interface LightningEventMap {
  /** A flash lights up, its first stroke in this frame. */
  flash: { discharge: LightningDischarge }
  /** The thunder of a flash reaches the camera, seconds after it. */
  thunder: { thunder: LightningThunder }
}

/** What `addEventListener` of `Lightning` and `Storm` calls: the event, with its `type`. */
export type LightningListener<Type extends keyof LightningEventMap> = (event: LightningEventMap[Type] & { readonly type: Type }) => void

interface WaitingThunder {
  discharge: LightningDischarge
  channel: Line3
  startSeconds: number
}

const scratchNearest = new Vector3()

/**
 * The thunder on its way: each flash's reaches the listener once the sound has covered the distance to where they are by then.
 *
 * @internal
 */
export class ThunderQueue {
  protected readonly waiting: WaitingThunder[] = []

  add(discharge: LightningDischarge, startSeconds: number): void {
    this.waiting.push({ discharge, channel: new Line3(discharge.start, discharge.end), startSeconds })
  }

  get isWaiting(): boolean {
    return this.waiting.length > 0
  }

  clear(): void {
    this.waiting.length = 0
  }

  /** Calls `onThunder` for each flash whose sound has reached `listener` by `seconds`. @hot */
  update(seconds: number, listener: Vector3, onThunder: (thunder: LightningThunder) => void): void {
    for (let index = this.waiting.length - 1; index >= 0; index--) {
      const waiting = this.waiting[index]

      // A listener may remove the effect, which clears the queue.
      if (waiting === undefined) return

      const { discharge, channel, startSeconds } = waiting
      const reachMeters = (seconds - startSeconds) * SPEED_OF_SOUND_METERS_PER_SECOND
      const distanceMeters = channel.closestPointToPoint(listener, true, scratchNearest).distanceTo(listener)

      if (distanceMeters > reachMeters && reachMeters < FARTHEST_THUNDER_METERS) continue

      this.waiting.splice(index, 1)
      if (distanceMeters <= Math.min(reachMeters, FARTHEST_THUNDER_METERS)) onThunder(thunderAt(discharge, listener, distanceMeters))
    }
  }
}

const thunderAt = (discharge: LightningDischarge, listener: Vector3, distanceMeters: number): LightningThunder => {
  const farthestMeters = Math.max(discharge.start.distanceTo(listener), discharge.end.distanceTo(listener))

  return {
    discharge,
    distanceMeters,
    durationSeconds: (farthestMeters - distanceMeters) / SPEED_OF_SOUND_METERS_PER_SECOND,
    loudness: 1000 / Math.max(distanceMeters, NEAREST_THUNDER_METERS),
  }
}
