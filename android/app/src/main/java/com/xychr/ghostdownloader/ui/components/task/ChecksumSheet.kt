package com.xychr.ghostdownloader.ui.components.task

import androidx.compose.foundation.clickable
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.bridge.bridge
import kotlinx.serialization.Serializable

@Serializable
private data class ChecksumAlgorithms(val common: List<String> = emptyList(), val others: List<String> = emptyList())

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChecksumSheet(computed: Set<String>, onStart: (String) -> Unit, onDismiss: () -> Unit, modifier: Modifier = Modifier) {
    var algorithms by remember { mutableStateOf(ChecksumAlgorithms()) }
    var isExpanded by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        algorithms = runCatching { bridge.query<ChecksumAlgorithms>("checksumAlgorithms") }
            .getOrDefault(ChecksumAlgorithms())
    }

    fun start(algorithm: String) {
        onStart(algorithm)
        onDismiss()
    }

    ModalBottomSheet(onDismissRequest = onDismiss, modifier = modifier) {
        Text(
            stringResource(R.string.task_hash_title),
            Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
            style = MaterialTheme.typography.titleLarge,
        )
        LazyColumn {
            items(algorithms.common, key = { it }) { AlgorithmRow(it, it in computed) { start(it) } }
            if (algorithms.others.isNotEmpty()) item(key = "more") {
                ListItem(
                    headlineContent = { Text(stringResource(R.string.task_checksum_more)) },
                    trailingContent = {
                        Icon(painterResource(R.drawable.ic_arrow_drop_down), null, Modifier.rotate(if (isExpanded) 180f else 0f))
                    },
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.clickable { isExpanded = !isExpanded },
                )
            }
            if (isExpanded) items(algorithms.others, key = { it }) { AlgorithmRow(it, it in computed) { start(it) } }
        }
    }
}

@Composable
private fun AlgorithmRow(algorithm: String, isComputed: Boolean, onClick: () -> Unit) {
    ListItem(
        headlineContent = { Text(algorithm.uppercase()) },
        trailingContent = if (isComputed) {
            { Icon(painterResource(R.drawable.ic_check), null, tint = MaterialTheme.colorScheme.primary) }
        } else null,
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier.clickable(onClick = onClick),
    )
}
