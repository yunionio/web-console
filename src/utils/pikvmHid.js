/** PiKVM HID over kvmd /api/ws (JSON or binary). */

const ASCII_ENCODER = new TextEncoder('ascii')

/** Match webconsole session.PikvmProxyURL(api_server, token). */
export function pikvmProxyWsUrl (apiServer, accessToken) {
  try {
    const raw = apiServer.includes('://') ? apiServer : `https://${apiServer}`
    const u = new URL(raw)
    if (!u.host || !accessToken) {
      return ''
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      return ''
    }
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
    u.pathname = '/wsproxy/'
    u.search = `access_token=${encodeURIComponent(accessToken)}`
    u.hash = ''
    return u.toString()
  } catch (e) {
    return ''
  }
}

export function buildHidWsCandidates (query = {}) {
  const candidates = []
  const push = (url) => {
    if (url && typeof url === 'string') {
      candidates.push(url)
    }
  }

  // Backend (mac-support + hid session) must pass a separate hid_ws_url / hid_access_token.
  push(query.hid_ws_url)
  push(query.hid_url)
  push(query.pikvm_hid_ws_url)

  const hidToken = query.hid_access_token || query.hid_token || query.pikvm_hid_access_token
  if (query.api_server && hidToken) {
    push(pikvmProxyWsUrl(query.api_server, hidToken))
  }

  return [...new Set(candidates)]
}

/** Resolve api_server for PikvmProxyURL when only ws_url is present. */
export function resolveApiServerForPikvm (query = {}) {
  if (query.api_server) {
    return query.api_server
  }
  const ws = query.ws_url
  if (!ws) {
    return ''
  }
  try {
    const u = new URL(ws)
    return `${u.protocol === 'wss:' ? 'https:' : 'http:'}//${u.host}`
  } catch (e) {
    return ''
  }
}

export function resolveHidWsUrl (mediaWsUrl, hidWsUrlOrQuery) {
  if (typeof hidWsUrlOrQuery === 'string') {
    return hidWsUrlOrQuery || buildHidWsCandidates({ ws_url: mediaWsUrl })[0] || ''
  }
  const query = hidWsUrlOrQuery || {}
  if (!query.ws_url && mediaWsUrl) {
    query.ws_url = mediaWsUrl
  }
  return buildHidWsCandidates(query)[0] || ''
}

const MOUSE_BUTTONS = {
  0: 'left',
  1: 'middle',
  2: 'right',
  3: 'up',
  4: 'down'
}

/** US QWERTY: map a character to PiKVM HID key steps (KeyboardEvent.code names). */
const PLAIN_PUNCT_TO_CODE = {
  '`': 'Backquote',
  '-': 'Minus',
  '=': 'Equal',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash'
}

const SHIFT_CHAR_TO_CODE = {
  '~': 'Backquote',
  '!': 'Digit1',
  '@': 'Digit2',
  '#': 'Digit3',
  $: 'Digit4',
  '%': 'Digit5',
  '^': 'Digit6',
  '&': 'Digit7',
  '*': 'Digit8',
  '(': 'Digit9',
  ')': 'Digit0',
  _: 'Minus',
  '+': 'Equal',
  '{': 'BracketLeft',
  '}': 'BracketRight',
  '|': 'Backslash',
  ':': 'Semicolon',
  '"': 'Quote',
  '<': 'Comma',
  '>': 'Period',
  '?': 'Slash'
}

/** PiKVM kvmd expects binary HID frames; normal keys use press then release (no finish). */
function tapKey (key) {
  return [
    { key, state: true, finish: false },
    { key, state: false, finish: false }
  ]
}

function withShift (key) {
  return [
    { key: 'ShiftLeft', state: true, finish: false },
    { key, state: true, finish: false },
    { key, state: false, finish: false },
    { key: 'ShiftLeft', state: false, finish: false }
  ]
}

export function keystrokesForChar (ch) {
  if (ch === '\r') {
    ch = '\n'
  }
  if (ch === '\n') {
    return tapKey('Enter')
  }
  if (ch === '\t') {
    return tapKey('Tab')
  }
  if (ch === ' ') {
    return tapKey('Space')
  }
  if (ch >= 'a' && ch <= 'z') {
    return tapKey('Key' + ch.toUpperCase())
  }
  if (ch >= 'A' && ch <= 'Z') {
    return withShift('Key' + ch)
  }
  if (ch >= '0' && ch <= '9') {
    return tapKey('Digit' + ch)
  }
  if (PLAIN_PUNCT_TO_CODE[ch]) {
    return tapKey(PLAIN_PUNCT_TO_CODE[ch])
  }
  if (SHIFT_CHAR_TO_CODE[ch]) {
    return withShift(SHIFT_CHAR_TO_CODE[ch])
  }
  return []
}

export function buildTextHidSteps (text, charDelayMs = 40) {
  const steps = []
  let typed = 0
  const chars = Array.from(String(text))
  for (let i = 0; i < chars.length; i++) {
    const ks = keystrokesForChar(chars[i])
    if (!ks.length) {
      continue
    }
    typed++
    if (steps.length) {
      steps.push({ wait: charDelayMs })
    }
    steps.push(...ks)
  }
  return { steps, typed }
}

function sendBinaryHid (ws, packet) {
  const evType = packet.event_type
  const ev = packet.event || {}
  if (evType === 'key') {
    const data = ASCII_ENCODER.encode('\x01\x00' + ev.key)
    data[1] = ev.state ? 1 : 0
    if (ev.finish === true) {
      data[1] |= 0x02
    }
    ws.send(data)
  } else if (evType === 'mouse_button') {
    const data = ASCII_ENCODER.encode('\x02\x00' + ev.button)
    data[1] = ev.state ? 1 : 0
    ws.send(data)
  } else if (evType === 'mouse_move') {
    const x = ev.to.x
    const y = ev.to.y
    ws.send(new Uint8Array([
      3,
      (x >> 8) & 0xff, x & 0xff,
      (y >> 8) & 0xff, y & 0xff
    ]))
  } else if (evType === 'mouse_relative' || evType === 'mouse_wheel') {
    let data
    if (Array.isArray(ev.delta)) {
      data = new Int8Array(2 + ev.delta.length * 2)
      let index = 0
      for (const delta of ev.delta) {
        data[index + 2] = delta.x
        data[index + 3] = delta.y
        index += 2
      }
    } else {
      data = new Int8Array([0, 0, ev.delta.x, ev.delta.y])
    }
    data[0] = evType === 'mouse_relative' ? 4 : 5
    data[1] = ev.squash ? 1 : 0
    ws.send(data)
  }
}

export function attachHidSender (ws, mode = 'json') {
  ws.hidSendMode = mode === 'binary' ? 'binary' : 'json'
  ws.sendHidEvent = function sendHidEvent (packet) {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return
    }
    if (ws.hidSendMode === 'binary') {
      sendBinaryHid(ws, packet)
    } else {
      ws.send(JSON.stringify(packet))
    }
  }
}

function remap (value, fromMin, fromMax, toMin, toMax) {
  if (fromMax <= fromMin) {
    return toMin
  }
  const t = (value - fromMin) / (fromMax - fromMin)
  return Math.round(toMin + t * (toMax - toMin))
}

export function createPikvmHidController ({ getCanvas, getWs, scrollRate = 5, textDelayMs = 40, textStepDelayMs = 12 }) {
  let absPos = null
  let moveTimer = null
  let mouseAbsolute = true
  const pressedKeys = new Set()
  const pressedButtons = new Set()
  let textQueue = null
  let textTimer = null

  const send = (eventType, event) => {
    const ws = getWs()
    if (ws && ws.sendHidEvent) {
      ws.sendHidEvent({ event_type: eventType, event })
    }
  }

  const flushMove = () => {
    const canvas = getCanvas()
    if (!canvas || absPos === null) {
      return
    }
    if (mouseAbsolute) {
      const rect = canvas.getBoundingClientRect()
      const w = Math.max(rect.width - 1, 1)
      const h = Math.max(rect.height - 1, 1)
      const to = {
        x: remap(absPos.x, 0, w, -32768, 32767),
        y: remap(absPos.y, 0, h, -32768, 32767)
      }
      send('mouse_move', { to })
    }
    absPos = null
  }

  const scheduleMove = () => {
    if (moveTimer) {
      return
    }
    moveTimer = window.setInterval(() => {
      flushMove()
    }, 10)
  }

  const releaseAllKeys = () => {
    for (const key of pressedKeys) {
      send('key', { key, state: false })
    }
    pressedKeys.clear()
  }

  const releaseAllButtons = () => {
    for (const button of pressedButtons) {
      send('mouse_button', { button, state: false })
    }
    pressedButtons.clear()
  }

  const drainTextQueue = () => {
    textTimer = null
    if (!textQueue || textQueue.pending.length === 0) {
      const done = textQueue && textQueue.onDone
      textQueue = null
      if (done) {
        done()
      }
      return
    }
    const step = textQueue.pending.shift()
    if (step.wait) {
      textTimer = window.setTimeout(drainTextQueue, step.wait)
      return
    }
    send('key', step)
    textTimer = window.setTimeout(drainTextQueue, textQueue.stepDelayMs)
  }

  const stopTextQueue = () => {
    if (textTimer) {
      clearTimeout(textTimer)
      textTimer = null
    }
    textQueue = null
  }

  return {
    setMouseAbsolute (abs) {
      if (typeof abs === 'boolean') {
        mouseAbsolute = abs
      }
    },
    releaseAll () {
      releaseAllKeys()
      releaseAllButtons()
    },
    releaseButtons () {
      releaseAllButtons()
    },
    destroy () {
      if (moveTimer) {
        clearInterval(moveTimer)
        moveTimer = null
      }
      stopTextQueue()
      releaseAllKeys()
      releaseAllButtons()
      absPos = null
    },
    /**
     * Type text on the remote host (US keymap).
     * @returns {{ ok: boolean, typed?: number }} false if HID is not ready
     */
    sendText (text, { delayMs = textDelayMs, stepDelayMs = textStepDelayMs } = {}) {
      const ws = getWs()
      if (!ws || ws.readyState !== WebSocket.OPEN || !ws.sendHidEvent) {
        return { ok: false }
      }
      const { steps, typed } = buildTextHidSteps(text, delayMs)
      if (!steps.length) {
        return { ok: true, typed: 0 }
      }
      if (textQueue) {
        textQueue.pending.push({ wait: delayMs }, ...steps)
        return { ok: true, typed }
      }
      textQueue = { pending: steps.slice(), stepDelayMs, onDone: null }
      drainTextQueue()
      return { ok: true, typed }
    },
    onKey (ev, state) {
      if (ev.repeat) {
        return
      }
      ev.preventDefault()
      ev.stopPropagation()
      const key = ev.code
      if (!key) {
        return
      }
      if (state) {
        pressedKeys.add(key)
      } else {
        pressedKeys.delete(key)
      }
      send('key', { key, state })
    },
    onMouseMove (ev) {
      const canvas = getCanvas()
      if (!canvas) {
        return
      }
      if (!mouseAbsolute && document.pointerLockElement) {
        const sens = 1
        const dx = Math.max(-127, Math.min(127, Math.floor(ev.movementX * sens)))
        const dy = Math.max(-127, Math.min(127, Math.floor(ev.movementY * sens)))
        if (dx || dy) {
          send('mouse_relative', { delta: { x: dx, y: dy } })
        }
        return
      }
      const rect = canvas.getBoundingClientRect()
      absPos = {
        x: Math.max(0, Math.min(rect.width, ev.clientX - rect.left)),
        y: Math.max(0, Math.min(rect.height, ev.clientY - rect.top))
      }
      scheduleMove()
    },
    onMouseButton (ev, state) {
      ev.preventDefault()
      if (!mouseAbsolute && state && !document.pointerLockElement) {
        const el = ev.currentTarget || getCanvas()
        if (el && el.requestPointerLock) {
          el.requestPointerLock()
        }
      }
      flushMove()
      const button = MOUSE_BUTTONS[ev.button]
      if (!button) {
        return
      }
      if (state) {
        pressedButtons.add(button)
      } else {
        pressedButtons.delete(button)
      }
      send('mouse_button', { button, state })
    },
    onWheel (ev) {
      ev.preventDefault()
      flushMove()
      const delta = { x: 0, y: 0 }
      if (ev.deltaY) {
        delta.y = Math.sign(ev.deltaY) * -scrollRate
      }
      if (ev.deltaX) {
        delta.x = Math.sign(ev.deltaX) * -scrollRate
      }
      if (delta.x || delta.y) {
        send('mouse_wheel', { delta })
      }
    },
    focusStage (el) {
      if (el && el.focus) {
        el.focus()
      }
    }
  }
}

export function parseHidStateMessage (msg) {
  if (!msg || msg.event_type !== 'hid' || !msg.event || !msg.event.mouse) {
    return null
  }
  return { mouseAbsolute: !!msg.event.mouse.absolute }
}
