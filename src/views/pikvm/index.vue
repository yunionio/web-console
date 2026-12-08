<template>
  <div class="pikvm">
    <div class="header text-center d-flex" :class="socketTips.type">
      <div class="header-text flex-fill d-flex justify-content-center align-items-center">
        <span class="secret-level" v-if="secretText">{{ secretText }}</span>{{ instanceName }}{{ socketTips.message }}
      </div>
      <a-button
        type="primary"
        class="custom-button send-text-btn"
        :disabled="hidStatus !== 'ok'"
        @click="sendText"
      >{{ $t('send_text') }}</a-button>
    </div>
    <div
      ref="stage"
      class="stage"
      tabindex="0"
      @click="onStageClick"
      @mousemove="onMouseMove"
      @mousedown="onMouseDown"
      @mouseup="onMouseUp"
      @wheel.prevent="onWheel"
      @contextmenu.prevent
    >
      <canvas ref="canvas"></canvas>
    </div>
    <a-modal
      :title="$t('send_text')"
      :visible="visible"
      @cancel="handleCancle"
      :after-close="handleAfterClose">
      <template v-slot:footer>
        <a-button key="submit" type="primary" @click="handleConfirm">{{ $t('common.ok') }}</a-button>
        <a-button key="back" @click="handleCancle">{{ $t('common.cancel') }}</a-button>
      </template>
      <a-form :form="form" @submit="handleConfirm">
        <a-tag color="orange" class="d-block">{{ $t('common_text1') }}</a-tag>
        <a-form-item :label="$t('common.content')">
          <a-textarea
            ref="textarea"
            :autosize="{ minRows: 4 }"
            v-decorator="['command', {
              rules: [{ required: true, message: $t('common.placeholder.text') }]
            }]">
          </a-textarea>
        </a-form-item>
      </a-form>
    </a-modal>
  </div>
</template>

<script>
import { getConnectParams } from '@utils/auth'
import { buildHidWsCandidates, attachHidSender, createPikvmHidController, parseHidStateMessage } from '@utils/pikvmHid'

// PiKVM Direct H.264 frames: byte 0 is the channel, byte 1 is the keyframe flag.
const PIKVM_PONG = 255
const PIKVM_VIDEO = 1

export default {
  name: 'PiKvmConsole',
  data () {
    return {
      form: this.$form.createForm(this),
      visible: false,
      socketTips: {
        type: 'info',
        message: this.$t('connection.ing')
      },
      connectParams: {},
      ws: null,
      hidWs: null,
      hidPingTimer: null,
      hid: null,
      hidStatus: 'idle',
      hidCandidateIndex: 0,
      decoder: null,
      codec: '',
      frame: null,
      pingTimer: null,
      drawing: false
    }
  },
  computed: {
    instanceName () {
      let name = ''
      const { instance_name: instanceName, ips } = this.connectParams
      if (instanceName) {
        name += instanceName
      }
      if (ips) {
        name += ` (${ips}) `
      }
      return name
    },
    secretText () {
      const { secret_level: secretLevel } = this.connectParams
      if (secretLevel) {
        const str = 'secret_level.' + secretLevel
        return this.$te(str) ? this.$t(str) : null
      }
      return null
    }
  },
  mounted () {
    this.hid = createPikvmHidController({
      getCanvas: () => this.$refs.canvas,
      getWs: () => this.hidWs
    })
    this.connect()
    this._onHide = () => {
      if (document.hidden && this.hid) {
        this.hid.releaseAll()
      }
    }
    document.addEventListener('visibilitychange', this._onHide)
    window.addEventListener('blur', this._onHide)
    this._onKeyDown = (ev) => {
      if (this.$refs.stage && document.activeElement === this.$refs.stage && this.hid) {
        this.hid.onKey(ev, true)
      }
    }
    this._onKeyUp = (ev) => {
      if (this.$refs.stage && document.activeElement === this.$refs.stage && this.hid) {
        this.hid.onKey(ev, false)
      }
    }
    this._onWinMouseUp = () => {
      if (this.hid) {
        this.hid.releaseButtons()
      }
    }
    window.addEventListener('keydown', this._onKeyDown, true)
    window.addEventListener('keyup', this._onKeyUp, true)
    window.addEventListener('mouseup', this._onWinMouseUp, true)
    this._onPaste = (e) => {
      let pastedText = ''
      if (window.clipboardData && window.clipboardData.getData) {
        pastedText = window.clipboardData.getData('Text')
      } else if (e.clipboardData && e.clipboardData.getData('Text')) {
        pastedText = e.clipboardData.getData('Text')
      } else if (e.originalEvent && e.originalEvent.clipboardData) {
        pastedText = e.originalEvent.clipboardData.getData('Text')
      }
      this.sendText(pastedText)
    }
    const appEl = document.getElementById('app')
    if (appEl) {
      appEl.addEventListener('paste', this._onPaste)
    }
  },
  beforeDestroy () {
    document.removeEventListener('visibilitychange', this._onHide)
    window.removeEventListener('blur', this._onHide)
    window.removeEventListener('keydown', this._onKeyDown, true)
    window.removeEventListener('keyup', this._onKeyUp, true)
    window.removeEventListener('mouseup', this._onWinMouseUp, true)
    const appEl = document.getElementById('app')
    if (appEl && this._onPaste) {
      appEl.removeEventListener('paste', this._onPaste)
    }
    this.closeSocket()
    if (this.hid) {
      this.hid.destroy()
      this.hid = null
    }
  },
  methods: {
    connect () {
      const query = getConnectParams(this)
      this.connectParams = query
      if (query.ips) {
        document.title = query.ips
      }
      if (!window.VideoDecoder) {
        this.fail('This browser cannot decode H.264. Open the console over HTTPS in Chrome or Edge.')
        return
      }
      const url = query.ws_url
      if (!url) {
        this.fail('missing websocket url')
        return
      }
      const ws = new WebSocket(url)
      ws.binaryType = 'arraybuffer'
      ws.onopen = () => {
        this.updateStatusMessage()
        this.socketTips.type = 'success'
        this.$nextTick(() => {
          if (this.hid) {
            this.hid.focusStage(this.$refs.stage)
          }
        })
        this.pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(new Uint8Array([0]))
          }
        }, 1000)
      }
      ws.onmessage = (ev) => this.onMessage(ws, ev)
      ws.onerror = () => this.fail(this.$t('connection.fail'))
      ws.onclose = () => {
        this.stopPing()
        if (this.socketTips.type !== 'error') {
          this.fail(this.$t('connection.fail'))
        }
      }
      this.ws = ws
      this.connectHid(query)
    },
    updateStatusMessage () {
      const base = this.socketTips.type === 'error' ? this.socketTips.message : this.$t('connection.success')
      if (this.socketTips.type === 'error') {
        return
      }
      const hidMap = {
        idle: 'HID …',
        ok: 'HID connected',
        'no-url': 'HID: missing hid_ws_url (upgrade webconsole for PiKVM keyboard/mouse)',
        failed: 'HID: connect failed'
      }
      this.socketTips.message = `${base} | ${hidMap[this.hidStatus] || this.hidStatus}`
    },
    connectHid (query) {
      const candidates = buildHidWsCandidates(query)
      if (!candidates.length) {
        this.hidStatus = 'no-url'
        this.updateStatusMessage()
        return
      }
      this.hidCandidateIndex = 0
      this.tryHidConnect(query, candidates, 0)
    },
    tryHidConnect (query, candidates, index) {
      const hidUrl = candidates[index]
      // kvmd HID input uses binary frames (see kvmd web/share/js/kvm/session.js).
      const mode = query.hid_format === 'json' ? 'json' : 'binary'
      let opened = false
      const hidWs = new WebSocket(hidUrl)
      hidWs.binaryType = 'arraybuffer'
      const tryNext = () => {
        if (opened || index + 1 >= candidates.length) {
          if (!opened) {
            this.hidStatus = 'failed'
            this.updateStatusMessage()
          }
          return
        }
        this.tryHidConnect(query, candidates, index + 1)
      }
      hidWs.onopen = () => {
        opened = true
        attachHidSender(hidWs, mode)
        this.hidWs = hidWs
        this.hidStatus = 'ok'
        this.updateStatusMessage()
        this.hidPingTimer = setInterval(() => {
          if (hidWs.readyState === WebSocket.OPEN) {
            hidWs.send(new Uint8Array([0]))
          }
        }, 1000)
      }
      hidWs.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          let msg
          try {
            msg = JSON.parse(ev.data)
          } catch (err) {
            return
          }
          const hidState = parseHidStateMessage(msg)
          if (hidState && this.hid) {
            this.hid.setMouseAbsolute(hidState.mouseAbsolute)
          }
          return
        }
        const data = new Uint8Array(ev.data)
        if (data[0] === PIKVM_PONG) {
          // pong
        }
      }
      hidWs.onclose = () => {
        if (this.hidWs === hidWs) {
          this.hidWs = null
        }
        if (!opened) {
          tryNext()
        }
      }
    },
    onStageClick () {
      if (this.hid) {
        this.hid.focusStage(this.$refs.stage)
      }
    },
    onMouseMove (ev) {
      if (this.hid) {
        this.hid.onMouseMove(ev)
      }
    },
    onMouseDown (ev) {
      if (this.hid) {
        this.hid.onMouseButton(ev, true)
      }
    },
    onMouseUp (ev) {
      if (this.hid) {
        this.hid.onMouseButton(ev, false)
      }
    },
    onWheel (ev) {
      if (this.hid) {
        this.hid.onWheel(ev)
      }
    },
    getFormValue () {
      return this.form.getFieldsValue()
    },
    sendText (pastedText) {
      if (pastedText && typeof pastedText === 'string') {
        this.form.setFieldsValue({
          command: pastedText
        })
      }
      this.visible = true
      this.$nextTick(() => {
        if (this.$refs.textarea && this.$refs.textarea.$el) {
          this.$refs.textarea.$el.focus()
        }
      })
    },
    handleConfirm (e) {
      if (e && e.preventDefault) {
        e.preventDefault()
      }
      this.form.validateFields((err) => {
        if (err) {
          return
        }
        const text = this.getFormValue().command
        if (!this.hid) {
          this.$message.warning(this.$t('connection.fail'))
          return
        }
        if (this.$refs.stage) {
          this.hid.focusStage(this.$refs.stage)
        }
        const result = this.hid.sendText(text)
        if (!result || !result.ok) {
          this.$message.warning(this.$t('connection.fail'))
          return
        }
        if (result.typed === 0) {
          this.$message.warning('No typable characters (US keyboard: ASCII only).')
          return
        }
        this.$nextTick(() => {
          this.handleCancle()
        })
      })
    },
    handleAfterClose () {
      if (this.hid && this.$refs.stage) {
        this.hid.focusStage(this.$refs.stage)
      }
    },
    handleCancle () {
      this.visible = false
      this.form.resetFields()
    },
    onMessage (ws, ev) {
      if (typeof ev.data === 'string') {
        let msg
        try {
          msg = JSON.parse(ev.data)
        } catch (err) {
          return
        }
        if (msg.event_type === 'media' && msg.event && msg.event.video && msg.event.video.h264) {
          this.codec = 'avc1.' + msg.event.video.h264.profile_level_id
          ws.send(JSON.stringify({
            event_type: 'start',
            event: { type: 'video', format: 'h264' }
          }))
        }
        return
      }
      const data = new Uint8Array(ev.data)
      if (data.length < 2) {
        return
      }
      if (data[0] === PIKVM_PONG) {
        return
      }
      if (data[0] !== PIKVM_VIDEO) {
        return
      }
      this.decodeFrame(!!data[1], data.subarray(2))
    },
    decodeFrame (key, raw) {
      if (!this.codec) {
        return
      }
      if (!this.decoder || this.decoder.state === 'closed') {
        this.decoder = new window.VideoDecoder({
          output: (frame) => this.renderFrame(frame),
          error: (err) => this.fail(err && err.message ? err.message : 'decoder error')
        })
      }
      if (this.decoder.state !== 'configured') {
        if (!key) {
          return
        }
        this.decoder.configure({ codec: this.codec, optimizeForLatency: true })
      }
      if (this.decoder.state !== 'configured') {
        return
      }
      const chunk = new window.EncodedVideoChunk({
        timestamp: Math.round((performance.now() + performance.timeOrigin) * 1000),
        type: key ? 'key' : 'delta',
        data: raw
      })
      this.decoder.decode(chunk)
    },
    renderFrame (frame) {
      if (this.frame) {
        this.frame.close()
      }
      this.frame = frame
      if (this.drawing) {
        return
      }
      this.drawing = true
      window.requestAnimationFrame(() => {
        this.drawing = false
        const pending = this.frame
        this.frame = null
        if (!pending) {
          return
        }
        const canvas = this.$refs.canvas
        if (canvas && (canvas.width !== pending.displayWidth || canvas.height !== pending.displayHeight)) {
          canvas.width = pending.displayWidth
          canvas.height = pending.displayHeight
        }
        if (canvas) {
          canvas.getContext('2d').drawImage(pending, 0, 0)
        }
        pending.close()
      })
    },
    fail (message) {
      this.socketTips.message = message
      this.socketTips.type = 'error'
    },
    stopPing () {
      if (this.pingTimer) {
        clearInterval(this.pingTimer)
        this.pingTimer = null
      }
    },
    stopHidPing () {
      if (this.hidPingTimer) {
        clearInterval(this.hidPingTimer)
        this.hidPingTimer = null
      }
    },
    closeSocket () {
      this.stopPing()
      this.stopHidPing()
      if (this.hid) {
        this.hid.destroy()
      }
      if (this.hidWs) {
        this.hidWs.onclose = null
        this.hidWs.close()
        this.hidWs = null
      }
      if (this.ws) {
        this.ws.onclose = null
        this.ws.close()
        this.ws = null
      }
      if (this.decoder && this.decoder.state !== 'closed') {
        this.decoder.close()
      }
      this.decoder = null
      if (this.frame) {
        this.frame.close()
        this.frame = null
      }
    }
  }
}
</script>

<style lang="less" scoped>
.pikvm {
  height: 100vh;
  background: #282828;
  position: relative;
}
.header {
  height: 32px;
  line-height: 32px;
  padding: 0;
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 2;
  overflow: hidden;
  &.info {
    background: #909399;
    color: #000;
    .secret-level {
      color: red;
    }
  }
  &.success {
    background: #67c23a;
    color: #fff;
    .secret-level {
      color: red;
    }
  }
  &.error {
    background: #f56c6c;
    color: #fff;
    .secret-level {
      color: red;
    }
  }
}
.header-text {
  margin-right: 8rem;
  position: relative;
  min-width: 0;
}
.secret-level {
  position: absolute;
  left: 10px;
  color: red;
}
.send-text-btn {
  margin-right: 8px;
  flex-shrink: 0;
}
.stage {
  position: fixed;
  top: 32px;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  outline: none;
  cursor: default;
}
.stage:focus canvas {
  outline: 1px solid rgba(103, 194, 58, 0.6);
}
canvas {
  max-width: 100%;
  max-height: 100%;
  background: #000;
}
</style>
