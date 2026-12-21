package com.xychr.ghostdownloader.ui.components.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.packs.PackRegistry
import com.xychr.ghostdownloader.ui.navigation.*

data class SearchableItem(
    val titleRes: Int,
    val subtitleRes: Int? = null,
    val breadcrumbRes: Int,
    val route: Route,
)

private fun MutableList<SearchableItem>.section(
    breadcrumbRes: Int,
    route: Route,
    items: List<Pair<Int, Int?>>,
) = items.forEach { (title, subtitle) ->
    add(SearchableItem(title, subtitle, breadcrumbRes, route))
}

val settingsIndex: List<SearchableItem> by lazy { buildList {
    section(
        R.string.settings_section_download, DownloadSettingsRoute,
        listOf(
            R.string.settings_download_folder to null,
            R.string.settings_use_last_folder to R.string.settings_use_last_folder_desc,
            R.string.settings_name_conflict to null,
            R.string.settings_preserve_modified to R.string.settings_preserve_modified_desc,
            R.string.settings_remove_missing_tasks to R.string.settings_remove_missing_tasks_desc,
            R.string.settings_external_task to R.string.settings_external_task_desc,
            R.string.settings_max_task_num to null,
            R.string.settings_pre_block_num to null,
            R.string.settings_auto_speed_up to R.string.settings_auto_speed_up_desc,
            R.string.settings_reassign_size to null,
            R.string.settings_speed_limit_enabled to null,
            R.string.settings_speed_limit to null,
        ),
    )
    section(
        R.string.settings_section_download, CategorySettingsRoute(),
        listOf(
            R.string.category_enabled to R.string.category_enabled_desc,
            R.string.category_manage to R.string.settings_summary_category,
        ),
    )
    add(SearchableItem(R.string.settings_proxy, breadcrumbRes = R.string.settings_section_network, route = ProxySettingsRoute))
    add(SearchableItem(R.string.settings_verify_ssl, breadcrumbRes = R.string.settings_section_network, route = NetworkSettingsRoute))
    add(SearchableItem(R.string.identity_default_profile, breadcrumbRes = R.string.settings_section_network, route = ClientProfileRoute))
    add(SearchableItem(R.string.identity_rules, R.string.identity_rules_desc, R.string.settings_section_network, IdentityPresetsRoute))
    add(SearchableItem(R.string.identity_headers_presets, R.string.identity_headers_presets_desc, R.string.settings_section_network, HeadersPresetsRoute))
    section(
        R.string.settings_section_local_service, ServiceSettingsRoute,
        listOf(
            R.string.settings_browser_extension to R.string.settings_browser_extension_desc,
            R.string.settings_browser_auto_port to R.string.settings_browser_auto_port_desc,
            R.string.settings_browser_port to null,
            R.string.settings_browser_token to null,
            R.string.settings_browser_install to R.string.settings_browser_install_desc,
            R.string.settings_browser_export_crx to null,
            R.string.settings_aria2_rpc to R.string.settings_aria2_rpc_desc,
            R.string.settings_aria2_rpc_port to null,
            R.string.settings_aria2_rpc_token to R.string.settings_aria2_rpc_token_desc,
            R.string.settings_aria2_rpc_emulate to R.string.settings_aria2_rpc_emulate_desc,
        ),
    )
    section(
        R.string.settings_section_runtimes, RuntimesSettingsRoute,
        listOf(R.string.settings_section_runtimes to R.string.settings_summary_runtimes),
    )
    section(
        R.string.settings_section_permissions, PermissionsSettingsRoute,
        listOf(
            R.string.settings_storage_access to null,
            R.string.settings_notifications to null,
            R.string.settings_battery_unrestricted to R.string.settings_battery_unrestricted_desc,
            R.string.settings_install_packages to R.string.settings_install_packages_desc,
            R.string.settings_exclude_from_recents to R.string.settings_exclude_from_recents_desc,
            R.string.settings_background_app_details to R.string.settings_background_app_details_desc,
            R.string.settings_background_guide to R.string.settings_background_guide_desc,
        ),
    )
    section(
        R.string.settings_section_appearance, AppearanceSettingsRoute,
        listOf(
            R.string.settings_theme to null,
            R.string.settings_theme_light to null,
            R.string.settings_theme_dark to null,
            R.string.settings_section_language to null,
        ),
    )
    section(
        R.string.settings_section_about, AboutSettingsRoute,
        listOf(
            R.string.settings_check_update to null,
            R.string.settings_check_update_at_startup to R.string.settings_check_update_at_startup_desc,
            R.string.settings_pack_info to null,
            R.string.settings_licenses to null,
        ),
    )

    PackRegistry.withSettings().forEach { entry ->
        val pack = entry.packUi
        section(pack.settingsTitle, PackSettingsRoute(pack.packId), pack.searchItems)
    }
} }

@Composable
fun rememberSearchResults(query: String): List<SearchableItem> {
    val configuration = LocalConfiguration.current
    val resources = LocalContext.current.resources
    val haystack = remember(configuration) {
        settingsIndex.map { item ->
            item to (resources.getString(item.titleRes) + " " + item.subtitleRes?.let(resources::getString).orEmpty())
        }
    }
    return remember(query, haystack) {
        if (query.isBlank()) emptyList()
        else haystack.filter { (_, text) -> text.contains(query, ignoreCase = true) }.map { it.first }
    }
}

@Composable
fun SearchResults(
    results: List<SearchableItem>,
    onNavigate: (Route, String) -> Unit,
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(0.dp),
) {
    if (results.isEmpty()) {
        EmptyRow(stringResource(R.string.settings_search_empty))
        return
    }

    LazyColumn(
        modifier.padding(horizontal = 16.dp),
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        items(results, key = { "${it.route}:${it.titleRes}" }) { item ->
            val title = stringResource(item.titleRes)
            ActionSettingRow(
                title = title,
                subtitle = breadcrumbOf(item),
                onClick = { onNavigate(item.route, title) },
            )
        }
    }
}

@Composable
private fun breadcrumbOf(item: SearchableItem): String {
    val leaf = stringResource(item.breadcrumbRes)
    return if (item.route is PackSettingsRoute) {
        "${stringResource(R.string.settings_section_packs)} / $leaf"
    } else {
        leaf
    }
}
