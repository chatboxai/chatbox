import { type CSSProperties, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

type Mode = 'idle' | 'play' | 'over'

interface Obstacle {
  glyph: string
  x: number
  width: number
  height: number
  // Ink extents from the glyph's origin, so the ink sits on the ground starting at `x`.
  left: number
  descent: number
}

interface Box {
  x: number
  y: number
  w: number
  h: number
}

// Motion is in px and ms. A jump rises about 90px and lasts about 460ms.
export const jumpVelocity = 0.78
const gravity = 0.0034
const startSpeed = 0.36
const topSpeed = 0.8
// Speed gained per ms of play: top speed after about 70s.
const acceleration = 0.0000065
const fieldHeight = 200
const groundGap = 36
const glyphSize = 40
const dinoX = 40
const dinoSize = 22
// After a crash the scene holds still this long, then the dino runs on while the images generate.
const crashHold = 1000
const restartLock = 500
const bestScoreKey = 'image-creator-dino-best'

// The obstacles spell the app's name, each time followed by one of these words, the same in every language.
const brandName = 'Chatbox'
const brandWords = ['AI', 'Imagine', 'Create', 'Ideas', 'Dream']

// 11×11 sprite drawn at 2px per cell: the body, then one of three leg poses (standing, run A, run B).
const body = [
  '......XXXXX',
  '.....XX.XXX',
  '.....XXXXXX',
  '.....XXX...',
  'X...XXXXXX.',
  'X..XXXXX...',
  'XXXXXXXXX..',
  '.XXXXXXX.X.',
  '..XXXXXX...',
]
const legs = [
  ['...X..X....', '...XX.XX...'],
  ['...X..X....', '...XX......'],
  ['...X..X....', '......XX...'],
]

// A game's obstacle letters: 'ChatboxAI' first, then the name with a random word, over and over.
export function obstacleLetters(random = Math.random) {
  const words = ['AI', ...Array.from({ length: 5 }, () => brandWords[Math.floor(random() * brandWords.length)])]
  return Array.from(words.map((word) => brandName + word).join(''))
}

// One frame of a jump: velocity first, then height, which stops at the ground.
export function stepJump(dino: { y: number; vy: number }, dt: number) {
  dino.vy -= gravity * dt
  dino.y = Math.max(0, dino.y + dino.vy * dt)
  if (!dino.y) dino.vy = 0
}

// The widest run of obstacles `height` tall that a jump clears at `speed`, with slack for timing. The dino's
// hitbox clears an obstacle once it is `height - 4` up, and the two hitboxes overlap across the width plus 10px.
export function clearableWidth(height: number, speed: number) {
  const rise = jumpVelocity ** 2 - 2 * gravity * (height - 4)
  if (rise <= 0) return 0
  return ((2 * Math.sqrt(rise)) / gravity) * speed * 0.8 - 10
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

function readBest() {
  try {
    return Number(localStorage.getItem(bestScoreKey)) || 0
  } catch {
    return 0
  }
}

function writeBest(score: number) {
  try {
    localStorage.setItem(bestScoreKey, String(score))
  } catch {}
}

interface DinoDashProps {
  /** False once the wait is over: the game stops where it is, for the fade out. */
  waiting: boolean
  /** Called when the wait ends while the game has focus, so the page can move focus somewhere useful. */
  onLeaveWithFocus?: () => void
  style?: CSSProperties
}

/**
 * The image generation placeholder: a dino runs along while the images generate, and a click, tap or Space turns
 * it into a runner game over the app's name. Keys only reach it once it has focus, so typing the next prompt
 * never plays it.
 */
export function DinoDash({ waiting, onLeaveWithFocus, style }: DinoDashProps) {
  const { t } = useTranslation()
  const containerRef = useRef<HTMLButtonElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const pressRef = useRef<(repeat: boolean) => void>(() => {})
  const pressedOnDownRef = useRef(false)
  const leaveRef = useRef(onLeaveWithFocus)
  const [mode, setMode] = useState<Mode>('idle')
  const [touch] = useState(() => window.matchMedia?.('(pointer: coarse)').matches ?? false)

  useEffect(() => {
    leaveRef.current = onLeaveWithFocus
  })

  useEffect(() => {
    const container = containerRef.current
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!waiting || !container || !canvas || !context) return

    // Live, so a theme switch mid-game repaints in the new colors.
    const colors = getComputedStyle(container)
    const ground = fieldHeight - groundGap
    const dino = { y: 0, vy: 0 }
    let width = 0
    let ratio = 1
    let state: Mode = 'idle'
    let obstacles: Obstacle[] = []
    let letters: string[] = []
    let nextLetter = 0
    let spawnIn = 0
    let speed = startSpeed
    // Drives the ground and the legs, so the dino keeps running between games.
    let distance = 0
    let score = 0
    let best = readBest()
    let crashedAt = 0

    // The loop reads `state`; the hint and label render from `mode`.
    const enter = (next: Mode) => {
      state = next
      setMode(next)
    }

    const resize = () => {
      width = container.clientWidth
      ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(fieldHeight * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
    }

    const glyphFont = () => `bold ${glyphSize}px ${colors.fontFamily}`

    const toObstacle = (glyph: string, x: number): Obstacle => {
      context.font = glyphFont()
      // Bounding-box metrics are relative to the baseline, and the score drawing leaves it at 'top'.
      context.textBaseline = 'alphabetic'
      const metrics = context.measureText(glyph)
      return {
        glyph,
        x,
        width: metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight,
        height: metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent,
        left: metrics.actualBoundingBoxLeft,
        descent: metrics.actualBoundingBoxDescent,
      }
    }

    // The letters run onto the track one by one. Faster runs string more of them into one jump, never wider than a
    // jump clears, and the next cluster always leaves room to land first.
    const spawnCluster = () => {
      const upcoming = () => letters[nextLetter % letters.length]
      const cluster = [toObstacle(upcoming(), width + 8)]
      nextLetter += 1
      let span = cluster[0].width
      while (cluster.length < 3 && Math.random() < 0.3 + (speed - startSpeed)) {
        const last = cluster[cluster.length - 1]
        const next = toObstacle(upcoming(), last.x + last.width + 3)
        const nextSpan = next.x + next.width - cluster[0].x
        const tallest = Math.max(next.height, ...cluster.map((each) => each.height))
        if (nextSpan > clearableWidth(tallest, speed)) break
        cluster.push(next)
        nextLetter += 1
        span = nextSpan
      }
      obstacles.push(...cluster)
      spawnIn = span / speed + 520 + Math.random() * 800
    }

    const saveBest = () => {
      if (Math.floor(score) <= best) return
      best = Math.floor(score)
      writeBest(best)
    }

    const crashed = () => {
      const dinoBox = { x: dinoX + 3, y: ground - dino.y - dinoSize + 2, w: dinoSize - 8, h: dinoSize - 4 }
      return obstacles.some((each) =>
        overlaps(dinoBox, { x: each.x + 2, y: ground - each.height + 2, w: each.width - 4, h: each.height - 2 })
      )
    }

    const update = (dt: number, now: number) => {
      stepJump(dino, dt)

      if (state !== 'play') {
        if (state === 'over' && now - crashedAt < crashHold) return
        obstacles = []
        distance += startSpeed * dt
        return
      }

      speed = Math.min(speed + dt * acceleration, topSpeed)
      distance += speed * dt
      score += dt * speed * 0.025
      spawnIn -= dt
      if (spawnIn <= 0) spawnCluster()
      for (const each of obstacles) each.x -= speed * dt
      obstacles = obstacles.filter((each) => each.x + each.width > -8)
      if (crashed()) {
        crashedAt = now
        saveBest()
        enter('over')
      }
    }

    const drawDino = () => {
      const moving = state !== 'over' || obstacles.length === 0
      const pose = moving && !dino.y ? legs[1 + (Math.floor(distance / 30) % 2)] : legs[0]
      const top = ground - dino.y - dinoSize
      body.concat(pose).forEach((row, rowIndex) => {
        for (let column = 0; column < row.length; column += 1) {
          if (row[column] === 'X') context.fillRect(dinoX + column * 2, top + rowIndex * 2, 2, 2)
        }
      })
    }

    const draw = () => {
      const ink = colors.color
      const faint = colors.getPropertyValue('--chatbox-tint-tertiary')
      context.clearRect(0, 0, width, fieldHeight)

      // The ground, with pebbles that scroll as the dino runs.
      context.fillStyle = faint
      context.fillRect(0, ground, width, 1)
      const track = width + 40
      for (let index = 0; index * 37 < track; index += 1) {
        const offset = (index * 37 + ((index * index * 13) % 29) - distance) % track
        context.fillRect(((offset + track) % track) - 20, ground + 5 + ((index * 7) % 9), 1 + (index % 3), 1)
      }

      context.fillStyle = ink
      context.font = glyphFont()
      context.textBaseline = 'alphabetic'
      for (const each of obstacles) context.fillText(each.glyph, each.x + each.left, ground - each.descent)
      drawDino()

      if (state !== 'idle' || best) {
        const pad = (value: number) => String(Math.floor(value)).padStart(5, '0')
        context.font = `600 12px ui-monospace, SFMono-Regular, Menlo, monospace`
        context.textAlign = 'right'
        context.textBaseline = 'top'
        const current = state === 'idle' ? '' : pad(score)
        context.fillStyle = ink
        context.fillText(current, width - 16, 14)
        const currentWidth = current ? context.measureText(`${current}  `).width : 0
        context.fillStyle = faint
        if (best) context.fillText(`HI ${pad(best)}`, width - 16 - currentWidth, 14)
        context.textAlign = 'left'
      }
    }

    pressRef.current = (repeat) => {
      if (state === 'play') {
        if (!dino.y) dino.vy = jumpVelocity
        return
      }
      // A key held through a crash never starts the next game.
      if (repeat || (state === 'over' && performance.now() - crashedAt < restartLock)) return
      obstacles = []
      letters = obstacleLetters()
      nextLetter = 0
      speed = startSpeed
      score = 0
      spawnIn = 600
      dino.vy = jumpVelocity
      enter('play')
    }

    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(container)
    let last = performance.now()
    let frame = 0
    const tick = (now: number) => {
      // Zooming or moving to another display changes the pixel ratio without resizing the box.
      if ((window.devicePixelRatio || 1) !== ratio) resize()
      update(Math.min(Math.max(now - last, 0), 32), now)
      last = now
      draw()
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      saveBest()
      pressRef.current = () => {}
      if (document.activeElement === container) leaveRef.current?.()
    }
  }, [waiting])

  const hint =
    mode === 'idle'
      ? touch
        ? t('Tap to play while you wait')
        : t('Click or press Space to play while you wait')
      : touch
        ? t('Tap to play again')
        : t('Click or press Space to play again')

  return (
    <button
      ref={containerRef}
      type="button"
      aria-label={mode === 'play' ? (t('Generating image') ?? undefined) : `${t('Generating image')}. ${hint}`}
      // While fading out it lets clicks through to the images underneath.
      style={{ ...style, pointerEvents: waiting ? undefined : 'none' }}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        // Safari doesn't focus a clicked button, and Space only reaches the game once it has focus.
        if (event.pointerType === 'mouse') event.currentTarget.focus({ preventScroll: true })
        // A touch only starts a game on a tap (the click below), so a swipe that scrolls the page never starts one.
        pressedOnDownRef.current = event.pointerType === 'mouse' || mode === 'play'
        if (pressedOnDownRef.current) pressRef.current(false)
      }}
      onClick={(event) => {
        const handled = pressedOnDownRef.current
        pressedOnDownRef.current = false
        // Keyboard clicks (detail 0) are handled on key down.
        if (!handled && event.detail > 0) pressRef.current(false)
      }}
      onKeyDown={(event) => {
        if (event.key !== ' ' && event.key !== 'ArrowUp') return
        event.preventDefault()
        pressRef.current(event.repeat)
      }}
      className="relative mx-auto block w-full max-w-[560px] cursor-pointer touch-manipulation select-none overflow-hidden rounded-xl border-0 p-0 [-webkit-tap-highlight-color:transparent] bg-chatbox-background-tertiary text-chatbox-tint-primary outline-none focus-visible:ring-2 focus-visible:ring-chatbox-tint-brand"
    >
      <canvas ref={canvasRef} className="block w-full" style={{ height: fieldHeight }} />
      <span className="pointer-events-none absolute left-4 top-3 text-xs text-chatbox-tint-tertiary">
        {t('Generating image')}
      </span>
      {mode !== 'play' && (
        <span className="pointer-events-none absolute inset-x-4 top-[30%] text-center text-sm text-chatbox-tint-secondary">
          {hint}
        </span>
      )}
    </button>
  )
}
