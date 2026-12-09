package com.relay.p2pshare

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

class MainActivity : Activity() {
    private lateinit var storageStatus: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(buildScreen())
    }

    private fun buildScreen(): View {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(28, 28, 28, 28)
            setBackgroundColor(Color.rgb(246, 240, 230))
        }

        val brand = TextView(this).apply {
            text = "R  relay"
            textSize = 25f
            setTextColor(Color.rgb(23, 23, 22))
            setPadding(0, 0, 0, 36)
        }
        root.addView(brand)

        val eyebrow = TextView(this).apply {
            text = "NATIVE FOUNDATION / ANDROID"
            textSize = 11f
            setTextColor(Color.rgb(185, 78, 28))
        }
        root.addView(eyebrow)

        val title = TextView(this).apply {
            text = "A direct handoff\nstarts here."
            textSize = 40f
            setTextColor(Color.rgb(23, 23, 22))
            setPadding(0, 18, 0, 18)
        }
        root.addView(title)

        val description = TextView(this).apply {
            text = "This Android base is ready for native file browsing and future WebRTC transfer features. It does not request broad storage access yet."
            textSize = 16f
            setTextColor(Color.rgb(80, 75, 69))
            setPadding(0, 0, 0, 28)
        }
        root.addView(description)

        val chooseFolder = Button(this).apply {
            text = "Choose a folder"
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.rgb(23, 23, 22))
            setOnClickListener { openFolderPicker() }
        }
        root.addView(chooseFolder, LinearLayout.LayoutParams(-1, 56).apply { bottomMargin = 12 })

        storageStatus = TextView(this).apply {
            text = "No folder connected yet."
            textSize = 13f
            setTextColor(Color.rgb(113, 106, 97))
        }
        root.addView(storageStatus)

        val spacer = View(this)
        root.addView(spacer, LinearLayout.LayoutParams(1, 0, 1f))

        val footer = TextView(this).apply {
            text = "PRIVATE BY DEFAULT  ·  WEBRTC READY"
            textSize = 10f
            gravity = Gravity.CENTER_HORIZONTAL
            setTextColor(Color.rgb(113, 106, 97))
        }
        root.addView(footer)
        return root
    }

    private fun openFolderPicker() {
        startActivityForResult(
            Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
            },
            REQUEST_FOLDER,
        )
    }

    @Deprecated("Kept small for the starter module; replace with Activity Result APIs when the file browser lands.")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQUEST_FOLDER && resultCode == RESULT_OK) {
            val uri: Uri = data?.data ?: return
            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            storageStatus.text = "Folder connected: ${uri.lastPathSegment ?: uri}"
        }
    }

    companion object {
        private const val REQUEST_FOLDER = 42
    }
}
