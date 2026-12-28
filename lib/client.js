/**
 * dsh-notify 浏览器半区（手写零构建 bundle）。
 *
 * 每秒轮询 Host 的 /api/notify.click 信箱；Toast 被点击后处理脚本写入
 * sessionId，这里拿到后调用 uiWorkspace.openSession() 切到对应对话。
 * 窗口重新获得焦点时立即轮询一次，减少从点击通知到跳转的延迟。
 */
window.__ModuleLoader__.load({
  id: 'dsh-notify',
  factory(require) {
    var module = { exports: {} }
    var exports = module.exports
    var CLICK_ROUTE = 'api/notify.click'
    var POLL_MS = 1000
    var inject = ['uiWorkspace']

    function catalogReady(ctx) {
      try {
        var sessions = ctx.get ? ctx.get('sessions') : ctx.sessions
        var list = sessions && sessions.list
        var snapshot = list && typeof list.getSnapshot === 'function' ? list.getSnapshot() : undefined
        return !snapshot || snapshot.phase === undefined || snapshot.phase === 'ready'
      } catch (error) {
        return true
      }
    }

    function apply(ctx) {
      var stopped = false
      var busy = false

      function poll() {
        if (stopped || busy || !catalogReady(ctx)) return
        var request
        try {
          request = fetch(CLICK_ROUTE, { cache: 'no-store' })
        } catch (error) {
          return
        }
        busy = true
        Promise.resolve(request)
          .then(function (response) {
            if (!response || !response.ok) return null
            return response.json()
          })
          .then(function (payload) {
            if (stopped) return
            var sessionId = payload && payload.sessionId
            if (typeof sessionId !== 'string' || !sessionId) return
            try {
              ctx.uiWorkspace.openSession(sessionId)
            } catch (error) {
              console.warn('[dsh-notify] failed to open session', sessionId, error)
            }
          })
          .catch(function () {
            // Host 暂未就绪或插件卸载中：下一轮再试。
          })
          .then(function () {
            busy = false
          })
      }

      var onFocus = function () { poll() }
      var canListen = typeof window !== 'undefined'
        && typeof window.addEventListener === 'function'
        && typeof window.removeEventListener === 'function'
      if (canListen) window.addEventListener('focus', onFocus)
      var timer = setInterval(poll, POLL_MS)
      if (timer && typeof timer.unref === 'function') timer.unref()
      poll()

      ctx.effect(function () {
        return function () {
          stopped = true
          clearInterval(timer)
          if (canListen) window.removeEventListener('focus', onFocus)
        }
      })
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
