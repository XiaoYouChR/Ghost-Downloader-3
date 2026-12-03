import {makeStyles, mergeClasses} from "@fluentui/react-components";
import {useState} from "react";

import type {PopupView, ThemePreference} from "../shared/types";
import {AdvancedPage} from "./pages/AdvancedPage";
import {DownloadsPage} from "./pages/DownloadsPage";
import {Header} from "./components/Header";
import {ImagesPage} from "./pages/ImagesPage";
import {ResourcesPage} from "./pages/ResourcesPage";
import {SettingsPage} from "./pages/SettingsPage";
import {ToastHost} from "./components/ToastHost";
import {launchDesktop} from "./launch-desktop";
import {usePopupBridge} from "./usePopupBridge";

const useStyles = makeStyles({
  root: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
  },
  content: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
  },
  contentLocked: {
    overflowY: "hidden",
  },
});

export function App({
  themePreference,
  onThemePreferenceChange,
}: {
  themePreference: ThemePreference;
  onThemePreferenceChange: (nextPreference: ThemePreference) => void;
}) {
  const styles = useStyles();
  const [currentView, setCurrentView] = useState<PopupView>("tasks");
  const bridge = usePopupBridge(currentView);

  return (
    <div className={styles.root}>
      <Header
        currentView={currentView}
        connectionState={bridge.connectionState}
        connectionMessage={bridge.connectionMessage}
        isMediaButtonEnabled={bridge.isMediaButtonEnabled}
        isMediaButtonBusy={bridge.isUpdatingMediaButton}
        shouldTakeDownloads={bridge.shouldTakeDownloads}
        isTakeDownloadsBusy={bridge.isUpdatingTakeDownloads}
        pendingTaskCount={bridge.pendingTaskCount}
        onViewChange={setCurrentView}
        onMediaButtonToggle={(enabled) => void bridge.setMediaButtonEnabled(enabled)}
        onTakeDownloadsToggle={(enabled) => void bridge.setShouldTakeDownloads(enabled)}
        onLaunchDesktop={launchDesktop}
        onRequestPairing={() => void bridge.requestPairing()}
        onRefreshConnection={() => void bridge.refreshConnection()}
      />

      <main
        className={mergeClasses(
          styles.content,
          (currentView === "resources" || currentView === "images") && styles.contentLocked,
        )}
      >
        {currentView === "tasks" ? (
          <DownloadsPage
            tasks={bridge.tasks}
            connected={bridge.isConnected}
            connectionMessage={bridge.connectionMessage}
            pendingTaskCount={bridge.pendingTaskCount}
            isTaskBusy={bridge.isTaskBusy}
            onLaunchDesktop={launchDesktop}
            onTaskAction={(taskId, action) => void bridge.sendTaskAction(taskId, action)}
            onRemoveTasks={(taskIds) => void bridge.removeTasks(taskIds)}
          />
        ) : null}

        {currentView === "images" ? (
          <ImagesPage
            connected={bridge.isConnected}
            onSendImages={bridge.sendImages}
          />
        ) : null}

        {currentView === "resources" ? (
          <ResourcesPage
            currentResources={bridge.currentResources}
            otherResources={bridge.otherResources}
            thumbnails={bridge.thumbnails}
            resourceState={bridge.resourceState}
            connected={bridge.isConnected}
            isResourceBusy={bridge.isResourceBusy}
            onSendResource={bridge.sendResource}
            onSendResources={bridge.sendResources}
            onMergeResources={bridge.mergeResources}
            onRemoveResources={bridge.removeResources}
            onToast={bridge.showToast}
          />
        ) : null}

        {currentView === "advanced" ? (
          <AdvancedPage
            featureStates={bridge.featureStates}
            isFeatureBusy={bridge.isFeatureBusy}
            onFeatureToggle={(feature) => void bridge.toggleFeature(feature)}
            mediaItems={bridge.mediaItems}
            mediaPlaybackState={bridge.mediaPlaybackState}
            onMediaItemChange={(index) => void bridge.setMediaIndex(index)}
            onMediaAction={(action, value) => void bridge.sendMediaAction(action, value)}
          />
        ) : null}

        {currentView === "settings" ? (
          <SettingsPage
            desktopVersion={bridge.desktopVersion}
            token={bridge.token}
            serverUrl={bridge.serverUrl}
            savingToken={bridge.isSavingToken}
            savingServerUrl={bridge.isSavingServerUrl}
            refreshingConnection={bridge.isRefreshingConnection}
            requestingPairing={bridge.isRequestingPairing}
            onSaveToken={bridge.saveToken}
            onSaveServerUrl={bridge.saveServerUrl}
            onRefreshConnection={bridge.refreshConnection}
            onRequestPairing={bridge.requestPairing}
            themePreference={themePreference}
            onThemePreferenceChange={onThemePreferenceChange}
            activePageDomain={bridge.activePageDomain}
          />
        ) : null}
      </main>

      <ToastHost message={bridge.toastMessage} intent={bridge.toastIntent} />
    </div>
  );
}
