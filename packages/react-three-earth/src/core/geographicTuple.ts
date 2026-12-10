/**
 * A place as `[longitudeDegrees, latitudeDegrees, heightMeters]`, the height above the WGS84 ellipsoid (default 0).
 * @example
 * const fuji: GeographicTuple = [138.73, 35.36, 3776]
 */
export type GeographicTuple = [longitudeDegrees: number, latitudeDegrees: number, heightMeters?: number]

/**
 * A place for something that can sit on the ground: `heightMeters` may be `'terrain'`, the loaded terrain's height
 * (0 until a tile is loaded there, then read again as finer tiles arrive).
 * @example
 * const summit: GroundedTuple = [138.73, 35.36, 'terrain']
 */
export type GroundedTuple = [longitudeDegrees: number, latitudeDegrees: number, heightMeters?: number | 'terrain']

/**
 * A place whose height is always known, as the camera reads one back (`getView().center`, `unproject`, pointer events).
 * @example
 * const [longitudeDegrees, latitudeDegrees, heightMeters] = earth.camera.getView().center
 */
export type ElevatedTuple = [longitudeDegrees: number, latitudeDegrees: number, heightMeters: number]
