package com.xychr.ghostdownloader.ui.components.settings

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.ui.platform.canInstallPackages
import com.xychr.ghostdownloader.ui.platform.canRequestNotifications
import com.xychr.ghostdownloader.ui.platform.hasNotificationAccess
import com.xychr.ghostdownloader.ui.platform.hasStorageAccess
import com.xychr.ghostdownloader.ui.platform.isBatteryUnrestricted
import com.xychr.ghostdownloader.ui.platform.loadExcludedFromRecents
import com.xychr.ghostdownloader.ui.platform.openAppDetails
import com.xychr.ghostdownloader.ui.platform.openInstallPackagesSettings
import com.xychr.ghostdownloader.ui.platform.openNotificationSettings
import com.xychr.ghostdownloader.ui.platform.openStorageAccessSettings
import com.xychr.ghostdownloader.ui.platform.openUrl
import com.xychr.ghostdownloader.ui.platform.requestBatteryUnrestricted
import com.xychr.ghostdownloader.ui.platform.saveExcludedFromRecents
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private data class PermissionState(
    val hasStorage: Boolean,
    val hasNotification: Boolean,
    val isBatteryUnrestricted: Boolean,
    val canInstallPackages: Boolean,
)

@Composable
fun PermissionRows() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var state by remember { mutableStateOf<PermissionState?>(null) }
    var canAskNotifications by remember { mutableStateOf(true) }

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        scope.launch {
            state = withContext(Dispatchers.IO) {
                PermissionState(
                    hasStorage = context.hasStorageAccess(),
                    hasNotification = context.hasNotificationAccess(),
                    isBatteryUnrestricted = context.isBatteryUnrestricted(),
                    canInstallPackages = context.canInstallPackages(),
                )
            }
        }
    }

    val requestNotifications = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { isGranted ->
        state = state?.copy(hasNotification = isGranted)
        canAskNotifications = isGranted || context.canRequestNotifications()
    }

    PermissionRow(
        icon = R.drawable.ic_folder,
        title = R.string.settings_storage_access,
        deniedSubtitle = R.string.permission_denied,
        isGranted = state?.hasStorage,
        onClick = { context.openStorageAccessSettings() },
    )
    PermissionRow(
        icon = R.drawable.ic_notification_download,
        title = R.string.settings_notifications,
        deniedSubtitle = R.string.permission_denied,
        isGranted = state?.hasNotification,
        onClick = {
            if (state?.hasNotification != true && canAskNotifications && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                requestNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
            } else {
                context.openNotificationSettings()
            }
        },
    )
    PermissionRow(
        icon = R.drawable.ic_download,
        title = R.string.settings_battery_unrestricted,
        deniedSubtitle = R.string.settings_battery_unrestricted_desc,
        isGranted = state?.isBatteryUnrestricted,
        onClick = { context.requestBatteryUnrestricted() },
    )
    PermissionRow(
        icon = R.drawable.ic_permissions,
        title = R.string.settings_install_packages,
        deniedSubtitle = R.string.settings_install_packages_desc,
        isGranted = state?.canInstallPackages,
        onClick = { context.openInstallPackagesSettings() },
    )
}

@Composable
fun BackgroundRows() {
    val context = LocalContext.current
    var isExcluded by remember { mutableStateOf(loadExcludedFromRecents(context)) }
    SwitchSettingRow(
        title = stringResource(R.string.settings_exclude_from_recents),
        subtitle = stringResource(R.string.settings_exclude_from_recents_desc),
        checked = isExcluded,
        onCheckedChange = {
            isExcluded = it
            saveExcludedFromRecents(context, it)
        },
    )
    ActionSettingRow(
        title = stringResource(R.string.settings_background_app_details),
        subtitle = stringResource(R.string.settings_background_app_details_desc),
        onClick = { context.openAppDetails() },
    )
    ActionSettingRow(
        title = stringResource(R.string.settings_background_guide),
        subtitle = stringResource(R.string.settings_background_guide_desc),
        onClick = { context.openUrl("https://dontkillmyapp.com/") },
    )
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun PermissionRow(
    @DrawableRes icon: Int,
    @StringRes title: Int,
    @StringRes deniedSubtitle: Int,
    isGranted: Boolean?,
    onClick: () -> Unit,
) {
    ActionSettingRow(
        title = stringResource(title),
        subtitle = when (isGranted) {
            true -> stringResource(R.string.permission_granted)
            false -> stringResource(deniedSubtitle)
            null -> ""
        },
        leading = { Icon(painterResource(icon), contentDescription = null) },
        trailing = when (isGranted) {
            true -> {
                {
                    Icon(
                        painterResource(R.drawable.ic_check),
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                    )
                }
            }
            false -> { { ChevronIcon() } }
            null -> null
        },
        colors = if (isGranted == false) ListItemDefaults.segmentedColors(
            containerColor = MaterialTheme.colorScheme.secondaryContainer,
            contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
            supportingContentColor = MaterialTheme.colorScheme.onSecondaryContainer,
            leadingContentColor = MaterialTheme.colorScheme.onSecondaryContainer,
        ) else ListItemDefaults.segmentedColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
        onClick = onClick,
    )
}
