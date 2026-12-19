package dev.notesapp.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.Button
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import org.json.JSONObject
import java.io.File

data class WidgetTask(
    val text: String,
    val done: Boolean,
)

data class WidgetSnapshot(
    val date: String,
    val tasks: List<WidgetTask>,
    val encrypted: Boolean,
)

class PebbleGlanceWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snapshot = readSnapshot(context)
        val captureIntent = Intent(Intent.ACTION_VIEW, Uri.parse("notesapp://capture"))
            .setPackage(context.packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)

        provideContent {
            GlanceTheme {
                WidgetContent(snapshot = snapshot, captureIntent = captureIntent)
            }
        }
    }

    @Composable
    private fun WidgetContent(snapshot: WidgetSnapshot, captureIntent: Intent) {
        val captureAction = actionStartActivity(captureIntent)
        Column(
            modifier = GlanceModifier
                .fillMaxSize()
                .background(GlanceTheme.colors.surface)
                .padding(12.dp)
                .clickable(captureAction),
        ) {
            Row(
                modifier = GlanceModifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = if (snapshot.date.isNotBlank()) "Pebble • ${snapshot.date}" else "Pebble",
                    style = TextStyle(
                        color = GlanceTheme.colors.onSurface,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                    modifier = GlanceModifier.defaultWeight(),
                )
                Button(
                    text = "+ Capture",
                    onClick = captureAction,
                )
            }

            Spacer(modifier = GlanceModifier.height(8.dp))

            when {
                snapshot.encrypted -> {
                    Text(
                        text = "Encrypted vault",
                        style = TextStyle(
                            color = GlanceTheme.colors.onSurfaceVariant,
                            fontSize = 13.sp,
                        ),
                    )
                }
                snapshot.tasks.isEmpty() -> {
                    Text(
                        text = "No tasks for today",
                        style = TextStyle(
                            color = GlanceTheme.colors.onSurfaceVariant,
                            fontSize = 13.sp,
                        ),
                    )
                }
                else -> {
                    snapshot.tasks.take(5).forEach { task ->
                        val prefix = if (task.done) "[x]" else "[ ]"
                        Text(
                            text = "$prefix ${task.text}",
                            maxLines = 1,
                            style = TextStyle(
                                color = GlanceTheme.colors.onSurface,
                                fontSize = 13.sp,
                            ),
                            modifier = GlanceModifier.padding(vertical = 2.dp),
                        )
                    }
                }
            }
        }
    }

    companion object {
        const val SNAPSHOT_FILE_NAME = "widget_snapshot.json"

        fun readSnapshot(context: Context): WidgetSnapshot {
            val file = File(context.filesDir, SNAPSHOT_FILE_NAME)
            if (!file.exists()) {
                return WidgetSnapshot(date = "", tasks = emptyList(), encrypted = false)
            }
            return try {
                val obj = JSONObject(file.readText(Charsets.UTF_8))
                val date = obj.optString("date", "")
                val encrypted = obj.optBoolean("encrypted", false)
                if (encrypted) {
                    return WidgetSnapshot(date = date, tasks = emptyList(), encrypted = true)
                }
                val tasksArr = obj.optJSONArray("tasks")
                val tasks = mutableListOf<WidgetTask>()
                if (tasksArr != null) {
                    for (i in 0 until tasksArr.length()) {
                        val item = tasksArr.optJSONObject(i) ?: continue
                        val text = item.optString("text", "")
                        val done = item.optBoolean("done", false)
                        if (text.isNotBlank()) {
                            tasks.add(WidgetTask(text = text, done = done))
                        }
                    }
                }
                WidgetSnapshot(date = date, tasks = tasks, encrypted = false)
            } catch (_: Exception) {
                WidgetSnapshot(date = "", tasks = emptyList(), encrypted = false)
            }
        }
    }
}
