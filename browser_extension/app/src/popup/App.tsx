import {makeStyles, mergeClasses} from "@fluentui/react-components";
import {useState, type JSX} from "react";

import type {PopupView, ThemePreference} from "../shared/types";
import {Header} from "./components/Header";
import {ToastHost} from "./components/ToastHost";
import {launchDesktop} from "./launch-desktop";
import {AdvancedPage} from "./pages/AdvancedPage";
import {DownloadsPage} from "./pages/DownloadsPage";
import {ImagesPage} from "./pages/ImagesPage";
import {ResourcesPage} from "./pages/ResourcesPage";
import {SettingsPage} from "./pages/SettingsPage";
import {usePopup} from "./usePopup";

export interface AppProps {
  themePreference: ThemePreference;
  onThemePreferenceChange: (nextPreference: ThemePreference) => void;
}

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
}: AppProps): JSX.Element {
  const styles = useStyles();
  const [currentView, setCurrentView] = useState<PopupView>("tasks");
  const popup = usePopup(currentView);

  function renderPage(): JSX.Element {
    switch (currentView) {
      case "tasks":
        return (
          <DownloadsPage
            tasks={popup.tasks}
            connected={popup.isConnected}
            connectionMessage={popup.connectionMessage}
            pendingTaskCount={popup.pendingTaskCount}
            isTaskBusy={popup.isTaskBusy}
            onLaunchDesktop={launchDesktop}
            onTaskAction={(taskId, action) => void popup.sendTaskAction(taskId, action)}
            onRemoveTasks={(taskIds) => void popup.removeTasks(taskIds)}
          />
        );
      case "images":
        return (
          <ImagesPage
            isConnected={popup.isConnected}
            onSendImages={popup.sendImages}
          />
        );
      case "resources":
        return (
          <ResourcesPage
            currentResources={popup.currentResources}
            otherResources={popup.otherResources}
            thumbnails={popup.thumbnails}
            resourceState={popup.resourceState}
            isConnected={popup.isConnected}
            isResourceBusy={popup.isResourceBusy}
            onSendResources={popup.sendResources}
            onRemoveResources={popup.removeResources}
            onToast={popup.showToast}
          />
        );
      case "advanced":
        return (
          <AdvancedPage
            featureStates={popup.featureStates}
            isFeatureBusy={popup.isFeatureBusy}
            onFeatureToggle={(feature) => void popup.toggleFeature(feature)}
            mediaItems={popup.mediaItems}
            mediaPlaybackState={popup.mediaPlaybackState}
            onMediaItemChange={(index) => void popup.setMediaIndex(index)}
            onMediaAction={(action, value) => void popup.sendMediaAction(action, value)}
          />
        );
      case "settings":
        return (
          <SettingsPage
            desktopVersion={popup.desktopVersion}
            token={popup.token}
            serverUrl={popup.serverUrl}
            savingToken={popup.isSavingToken}
            savingServerUrl={popup.isSavingServerUrl}
            refreshingConnection={popup.isRefreshingConnection}
            requestingPairing={popup.isRequestingPairing}
            onSaveToken={popup.saveToken}
            onSaveServerUrl={popup.saveServerUrl}
            onRefreshConnection={popup.refreshConnection}
            onRequestPairing={popup.requestPairing}
            themePreference={themePreference}
            onThemePreferenceChange={onThemePreferenceChange}
            activePageDomain={popup.activePageDomain}
          />
        );
    }
  }

  return (
    <div className={styles.root}>
      <Header
        currentView={currentView}
        connectionState={popup.connectionState}
        connectionMessage={popup.connectionMessage}
        isMediaButtonEnabled={popup.isMediaButtonEnabled}
        isMediaButtonBusy={popup.isUpdatingMediaButton}
        shouldTakeDownloads={popup.shouldTakeDownloads}
        isTakeDownloadsBusy={popup.isUpdatingTakeDownloads}
        pendingTaskCount={popup.pendingTaskCount}
        onViewChange={setCurrentView}
        onMediaButtonToggle={(enabled) => void popup.setMediaButtonEnabled(enabled)}
        onTakeDownloadsToggle={(enabled) => void popup.setShouldTakeDownloads(enabled)}
        onLaunchDesktop={launchDesktop}
        onRequestPairing={() => void popup.requestPairing()}
        onRefreshConnection={() => void popup.refreshConnection()}
      />

      <main
        className={mergeClasses(
          styles.content,
          (currentView === "resources" || currentView === "images") && styles.contentLocked,
        )}
      >
        {renderPage()}
      </main>

      <ToastHost message={popup.toastMessage} intent={popup.toastIntent} />
    </div>
  );
}
