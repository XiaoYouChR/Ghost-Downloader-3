package com.xychr.ghostdownloader.ui.pages.settings

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Badge
import androidx.compose.material3.ExpandedFullScreenSearchBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeFlexibleTopAppBar
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SearchBar
import androidx.compose.material3.SearchBarDefaults
import androidx.compose.material3.SearchBarValue
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberSearchBarState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.packs.PackRegistry
import com.xychr.ghostdownloader.ui.components.settings.ActionSettingRow
import com.xychr.ghostdownloader.ui.components.settings.ChevronIcon
import com.xychr.ghostdownloader.ui.components.settings.EmptyRow
import com.xychr.ghostdownloader.ui.components.settings.SearchResults
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.rememberSearchResults
import com.xychr.ghostdownloader.ui.navigation.*
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun SettingsHomePage(
    onNavigate: (Route) -> Unit,
    onSearchResult: (Route, String) -> Unit,
    updateVersion: String?,
    updateRuntime: String?,
    modifier: Modifier = Modifier,
    bottomContentPadding: Dp = 0.dp,
) {
    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    val scrollState = rememberScrollState()
    val keyboard = LocalSoftwareKeyboardController.current
    val searchState = rememberSearchBarState()
    val query = rememberTextFieldState()
    val scope = rememberCoroutineScope()
    val packs = remember { PackRegistry.withSettings() }
    val inputField = @Composable {
        SearchBarDefaults.InputField(
            textFieldState = query,
            searchBarState = searchState,
            onSearch = { keyboard?.hide() },
            placeholder = { Text(stringResource(R.string.settings_search_hint)) },
            leadingIcon = {
                if (searchState.currentValue == SearchBarValue.Expanded) {
                    IconButton(onClick = {
                        scope.launch {
                            searchState.animateToCollapsed()
                            query.edit { replace(0, length, "") }
                        }
                    }) {
                        Icon(
                            painterResource(R.drawable.ic_arrow_back),
                            contentDescription = stringResource(R.string.action_back),
                        )
                    }
                } else {
                    Icon(painterResource(R.drawable.ic_search), contentDescription = null)
                }
            },
            trailingIcon = if (query.text.isNotEmpty()) {
                {
                    IconButton(onClick = { query.edit { replace(0, length, "") } }) {
                        Icon(
                            painterResource(R.drawable.ic_close),
                            contentDescription = stringResource(R.string.settings_search_clear),
                        )
                    }
                }
            } else {
                null
            },
        )
    }

    Scaffold(
        contentWindowInsets = WindowInsets.systemBars.union(WindowInsets.displayCutout),
        topBar = {
            LargeFlexibleTopAppBar(
                title = { Text(stringResource(R.string.nav_settings)) },
                scrollBehavior = scrollBehavior,
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                    scrolledContainerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        containerColor = MaterialTheme.colorScheme.surface,
        modifier = modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
    ) { innerPadding ->
        val layoutDirection = LocalLayoutDirection.current
        Box(
            Modifier.fillMaxSize()
                .padding(
                    start = innerPadding.calculateStartPadding(layoutDirection),
                    top = innerPadding.calculateTopPadding(),
                    end = innerPadding.calculateEndPadding(layoutDirection),
                )
                .consumeWindowInsets(innerPadding),
            contentAlignment = Alignment.TopCenter,
        ) {
            Column(Modifier.widthIn(max = 600.dp).fillMaxSize()) {
                SearchBar(
                    state = searchState,
                    inputField = inputField,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                )
                Column(
                    Modifier.fillMaxWidth().weight(1f).verticalScroll(scrollState)
                        .padding(top = 8.dp, bottom = innerPadding.calculateBottomPadding() + bottomContentPadding + 16.dp),
                ) {
                    SettingSection(title = stringResource(R.string.settings_group_download)) {
                        HomeRow(R.string.settings_section_download, stringResource(R.string.settings_summary_download), R.drawable.ic_download) {
                            onNavigate(DownloadSettingsRoute)
                        }
                        HomeRow(R.string.settings_section_network, stringResource(R.string.settings_summary_network), R.drawable.ic_network) {
                            onNavigate(NetworkSettingsRoute)
                        }
                        HomeRow(R.string.settings_section_local_service, stringResource(R.string.settings_summary_service), R.drawable.ic_service) {
                            onNavigate(ServiceSettingsRoute)
                        }
                    }

                    SettingSection(title = stringResource(R.string.settings_section_packs)) {
                        if (packs.isEmpty()) {
                            EmptyRow(stringResource(R.string.settings_packs_empty))
                        } else {
                            packs.forEach { entry ->
                                HomeRow(
                                    titleRes = entry.packUi.settingsTitle,
                                    iconRes = entry.packUi.settingsIcon ?: R.drawable.ic_packs,
                                ) {
                                    onNavigate(PackSettingsRoute(entry.packUi.packId))
                                }
                            }
                        }
                    }

                    SettingSection(title = stringResource(R.string.settings_group_app)) {
                        HomeRow(R.string.settings_section_appearance, stringResource(R.string.settings_summary_language), R.drawable.ic_language) {
                            onNavigate(AppearanceSettingsRoute)
                        }
                        HomeRow(
                            titleRes = R.string.settings_section_runtimes,
                            subtitle = updateRuntime?.let { stringResource(R.string.settings_runtime_update, it) }
                                ?: stringResource(R.string.settings_summary_runtimes),
                            iconRes = R.drawable.ic_runtimes,
                            hasBadge = updateRuntime != null,
                        ) {
                            onNavigate(RuntimesSettingsRoute)
                        }
                        HomeRow(R.string.settings_section_permissions, stringResource(R.string.settings_summary_permissions), R.drawable.ic_permissions) {
                            onNavigate(PermissionsSettingsRoute)
                        }
                        HomeRow(
                            titleRes = R.string.settings_section_about,
                            subtitle = updateVersion?.let { stringResource(R.string.settings_update_ready, it) }
                                ?: stringResource(R.string.settings_summary_about),
                            iconRes = R.drawable.ic_about,
                            hasBadge = updateVersion != null,
                        ) {
                            onNavigate(AboutSettingsRoute)
                        }
                    }
                }
            }
        }
    }

    ExpandedFullScreenSearchBar(state = searchState, inputField = inputField) {
        if (query.text.isBlank()) {
            EmptyRow(stringResource(R.string.settings_search_hint))
        } else {
            val results = rememberSearchResults(query.text.toString())
            SearchResults(
                results = results,
                modifier = Modifier.align(Alignment.CenterHorizontally).widthIn(max = 600.dp).fillMaxWidth(),
                contentPadding = PaddingValues(vertical = 16.dp),
                onNavigate = { route, title ->
                    scope.launch {
                        searchState.animateToCollapsed()
                        query.edit { replace(0, length, "") }
                        onSearchResult(route, title)
                    }
                },
            )
        }
    }
}

@Composable
private fun HomeRow(
    @StringRes titleRes: Int,
    subtitle: String? = null,
    @DrawableRes iconRes: Int,
    hasBadge: Boolean = false,
    onClick: () -> Unit,
) {
    ActionSettingRow(
        title = stringResource(titleRes),
        subtitle = subtitle,
        onClick = onClick,
        leading = {
            Icon(
                painterResource(iconRes),
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        },
        trailing = {
            if (hasBadge) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Badge()
                    ChevronIcon()
                }
            } else {
                ChevronIcon()
            }
        },
    )
}
