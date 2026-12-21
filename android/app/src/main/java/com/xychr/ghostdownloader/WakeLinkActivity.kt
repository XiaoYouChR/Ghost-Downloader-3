package com.xychr.ghostdownloader

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import com.xychr.ghostdownloader.service.startKeepAlive

class WakeLinkActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 只有可见的 Activity 能从后台启动前台服务，Listener 就绪时本 Activity 早已结束
        when (intent.data?.host) {
            "wake" -> startKeepAlive(this)
            "launch" -> startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        finish()
    }
}
