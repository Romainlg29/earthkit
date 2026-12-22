/** The buttons of the browser's standard gamepad layout, by where they sit: `bottom` is A on an Xbox pad, the cross on a PlayStation one. */
export const GAMEPAD_BUTTONS = {
  bottom: 0,
  right: 1,
  left: 2,
  top: 3,
  leftBumper: 4,
  rightBumper: 5,
  leftTrigger: 6,
  rightTrigger: 7,
  back: 8,
  start: 9,
  leftStick: 10,
  rightStick: 11,
  directionUp: 12,
  directionDown: 13,
  directionLeft: 14,
  directionRight: 15,
} as const

/** A stick's position: right and down positive, as browsers give them, at most 1 long. */
export interface GamepadStick {
  x: number
  y: number
}

/**
 * The sticks, triggers and buttons of a gamepad, for controllers that move while a stick is pushed. It reads the first
 * gamepad with the standard layout (or `index`) each time `poll` is called, once per frame, with a round dead zone. A
 * browser shows a gamepad to the page only after a button is pressed on it.
 *
 * @example
 * ```ts
 * import { GAMEPAD_BUTTONS, GamepadInput } from '@earthkit/controls'
 *
 * const gamepad = new GamepadInput()
 * gamepad.attach()
 * // Once per frame
 * gamepad.poll()
 * const forward = -gamepad.leftStick.y
 * const jump = gamepad.isPressed(GAMEPAD_BUTTONS.bottom)
 * gamepad.detach()
 * ```
 */
export class GamepadInput {
  /** Which gamepad to read (`Gamepad.index`), for local multiplayer; null for the first with the standard layout. Default: null. */
  index: number | null = null
  /** How far a stick or trigger moves before it counts, 0 to 1: worn sticks rest off centre. Default: 0.2. */
  deadZone = 0.2
  /** Called when a stick, trigger or button is pushed clear of the dead zone after rest: the moment input begins. */
  onStart: (() => void) | null = null
  /** The left stick: right and down positive. Read it; `poll` rewrites it. */
  readonly leftStick: GamepadStick = { x: 0, y: 0 }
  /** The right stick: right and down positive. */
  readonly rightStick: GamepadStick = { x: 0, y: 0 }
  protected enabledValue = true
  protected attached = false
  /** Whether the page has seen a gamepad: without one, `poll` asks the browser for nothing. */
  protected connected = false
  protected activeValue = false
  /** The sticks and buttons in use, one bit each: sticks first. */
  protected engaged = 0
  protected gamepad: Gamepad | null = null

  /** False to ignore the gamepad: sticks and buttons read as let go. Default: true. */
  get enabled(): boolean {
    return this.enabledValue
  }

  set enabled(value: boolean) {
    this.enabledValue = value
    if (!value) this.release()
  }

  /** True while a stick, trigger or button is in use, as of the last `poll`. */
  get active(): boolean {
    return this.activeValue
  }

  /** Starts watching for gamepads, those already connected included. */
  attach(): void {
    if (this.attached) return

    this.attached = true
    window.addEventListener('gamepadconnected', this.handleConnection)
    this.connected = readGamepads().some(gamepad => gamepad !== null)
  }

  detach(): void {
    window.removeEventListener('gamepadconnected', this.handleConnection)
    this.attached = false
    this.connected = false
    this.release()
  }

  /** Reads the gamepad for this frame. Costs nothing until one is connected. @hot */
  poll(): void {
    if (!this.connected || !this.enabledValue) return

    const gamepad = findGamepad(readGamepads(), this.index)

    this.gamepad = gamepad
    if (gamepad === null) {
      this.release()

      return
    }

    readStick(gamepad.axes, 0, this.deadZone, this.leftStick)
    readStick(gamepad.axes, 2, this.deadZone, this.rightStick)
    this.updateEngaged(gamepad)
  }

  /** How far a button or trigger is pushed, 0 to 1 (`GAMEPAD_BUTTONS`), past the dead zone. @hot */
  pressure(button: number): number {
    const value = this.gamepad?.buttons[button]?.value ?? 0

    return value <= this.deadZone ? 0 : (value - this.deadZone) / (1 - this.deadZone)
  }

  /** True while a button is down (`GAMEPAD_BUTTONS`). @hot */
  isPressed(button: number): boolean {
    return this.gamepad?.buttons[button]?.pressed ?? false
  }

  /** Lets every stick and button go, until the next `poll`. */
  release(): void {
    this.gamepad = null
    this.activeValue = false
    this.engaged = 0
    this.leftStick.x = this.leftStick.y = this.rightStick.x = this.rightStick.y = 0
  }

  protected readonly handleConnection = (): void => {
    this.connected = true
  }

  /**
   * Sees which sticks and buttons came into use. Each has its own start, a step past the dead zone, so one worn stick that
   * trembles at its edge neither starts input over and over nor hides the start of another.
   *
   * @hot
   */
  protected updateEngaged(gamepad: Gamepad): void {
    const { leftStick, rightStick, engaged } = this
    let next = nextEngaged(engaged, 0, Math.sqrt(leftStick.x * leftStick.x + leftStick.y * leftStick.y))

    next = nextEngaged(next, 1, Math.sqrt(rightStick.x * rightStick.x + rightStick.y * rightStick.y))
    for (let button = 0; button < Math.min(gamepad.buttons.length, MAXIMUM_BUTTONS); button++) {
      next = nextEngaged(next, button + 2, this.isPressed(button) ? 1 : this.pressure(button))
    }

    this.engaged = next
    this.activeValue = next !== 0
    if ((next & ~engaged) !== 0) this.onStart?.()
  }
}

/** How far past the dead zone a stick or trigger goes, 0 to 1, before input counts as begun. */
const START_PUSH = 0.1
/** Buttons with a bit in `engaged`, beside the two sticks'. */
const MAXIMUM_BUTTONS = 28
const NO_GAMEPADS: readonly (Gamepad | null)[] = []

/** The page's gamepads; none where the browser has no Gamepad API or a permissions policy refuses it (some iframes). @hot */
const readGamepads = (): readonly (Gamepad | null)[] => {
  try {
    return (navigator as Partial<Navigator>).getGamepads?.() ?? NO_GAMEPADS
  } catch {
    return NO_GAMEPADS
  }
}

/** @hot */
const findGamepad = (gamepads: readonly (Gamepad | null)[], index: number | null): Gamepad | null => {
  for (const gamepad of gamepads) {
    if (gamepad?.connected === true && (index === null ? gamepad.mapping === 'standard' : gamepad.index === index)) return gamepad
  }

  return null
}

/** A stick past a round dead zone, growing from 0 at its edge to 1, so slow pushes stay slow in every direction. @hot */
const readStick = (axes: readonly number[], firstAxis: number, deadZone: number, target: GamepadStick): void => {
  const x = axes[firstAxis] ?? 0
  const y = axes[firstAxis + 1] ?? 0
  const length = Math.sqrt(x * x + y * y)
  const scale = length <= deadZone ? 0 : (Math.min(length, 1) - deadZone) / (1 - deadZone) / length

  target.x = x * scale
  target.y = y * scale
}

/** `engaged` with the bit of a control set once it is pushed past the start, and cleared once it is back at rest. @hot */
const nextEngaged = (engaged: number, bit: number, push: number): number => {
  if (push > START_PUSH) return engaged | (1 << bit)

  return push === 0 ? engaged & ~(1 << bit) : engaged
}
