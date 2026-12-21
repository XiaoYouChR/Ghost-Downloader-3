package com.xychr.ghostdownloader

import com.xychr.ghostdownloader.model.TaskStatus
import com.xychr.ghostdownloader.ui.util.formatTaskSize
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FormatTaskSizeTest {

    @Test fun completedTaskShowsOnlyFileSize() {
        assertEquals("2.0 KB", formatTaskSize(TaskStatus.COMPLETED, 2048, 2048))
    }

    @Test fun completedTaskWithUnknownSizeIsHidden() {
        assertNull(formatTaskSize(TaskStatus.COMPLETED, 2048, 0))
        assertNull(formatTaskSize(TaskStatus.COMPLETED, 0, -1))
    }

    @Test fun unfinishedTaskShowsReceivedOverTotal() {
        assertEquals("1.0 KB/2.0 KB", formatTaskSize(TaskStatus.RUNNING, 1024, 2048))
        assertEquals("0 B/2.0 KB", formatTaskSize(TaskStatus.WAITING, 0, 2048))
        assertEquals("1.0 KB/2.0 KB", formatTaskSize(TaskStatus.PAUSED, 1024, 2048))
        assertEquals("1.0 KB/2.0 KB", formatTaskSize(TaskStatus.FAILED, 1024, 2048))
    }

    @Test fun unfinishedTaskWithUnknownSizeShowsPlaceholder() {
        assertEquals("1.0 KB/--", formatTaskSize(TaskStatus.RUNNING, 1024, 0))
        assertEquals("0 B/--", formatTaskSize(TaskStatus.PAUSED, 0, -1))
    }
}
