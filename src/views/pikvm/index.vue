<template>
  <div class="pikvm">
    <div class="header" :class="socketTips.type">
      <span class="secret-level" v-if="secretText">{{ secretText }}</span>{{ instanceName }}{{ socketTips.message }}
    </div>
    <div class="stage">
      <canvas ref="canvas"></canvas>
    </div>
  </div>
</template>

<script>
import { getConnectParams } from '@utils/auth'

// PiKVM Direct H.264 frames: byte 0 is the channel, byte 1 is the keyframe flag.
const PIKVM_PONG = 255
const PIKVM_VIDEO = 1

export default {
  name: 'PiKvmConsole',
  data () {
    return {
      socketTips: {
        type: 'info',
        message: this.$t('connection.ing')
      },
      connectParams: {},
      ws: null,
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
    this.connect()
  },
  beforeDestroy () {
    this.closeSocket()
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
        this.socketTips.message = this.$t('connection.success')
        this.socketTips.type = 'success'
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
        this.decoder = new VideoDecoder({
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
      const chunk = new EncodedVideoChunk({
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
    closeSocket () {
      this.stopPing()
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
  text-align: center;
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 2;
  &.info {
    background: #909399;
    color: #000;
  }
  &.success {
    background: #67c23a;
    color: #fff;
  }
  &.error {
    background: #f56c6c;
    color: #fff;
  }
}
.secret-level {
  position: absolute;
  left: 10px;
  color: red;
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
}
canvas {
  max-width: 100%;
  max-height: 100%;
  background: #000;
}
</style>
