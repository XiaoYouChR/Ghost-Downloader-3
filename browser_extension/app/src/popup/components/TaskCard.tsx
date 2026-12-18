import {memo, useState} from "react";
import {Avatar, Button, Caption1, Card, makeStyles, MenuItem, MenuList, ProgressBar, tokens} from "@fluentui/react-components";
import {
    ArrowClockwiseRegular,
    DeleteRegular,
    DismissRegular,
    FolderOpenRegular,
    OpenRegular,
    PauseRegular,
    PlayRegular,
} from "@fluentui/react-icons";

import type {TaskAction, TaskSummary} from "../../shared/types";
import {resourceColor, resourceIcon} from "../fluent";
import {toReadableSize} from "../format";
import {toTaskIcon} from "../task-view";

const useStyles = makeStyles({
  root: {
    position: "relative",
    padding: "8px 10px",
    overflow: "hidden",
    contentVisibility: "auto",
    containIntrinsicSize: "auto 54px",
  },
  clickable: {
    cursor: "pointer",
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  },
  body: {
    minWidth: 0,
    flex: 1,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  title: {
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontWeight: 600,
    fontSize: "13px",
    lineHeight: "18px",
  },
  titleStrikethrough: {
    textDecoration: "line-through",
  },
  meta: {
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    cursor: "default",
  },
  metaClickable: {
    cursor: "pointer",
    "&:hover": {
      textDecoration: "underline",
    },
  },
  openWhenDone: {
    color: tokens.colorBrandForeground1,
  },
  actions: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    gap: "2px",
  },
  progress: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    borderRadius: 0,
  },
  contextOverlay: {
    position: "fixed",
    inset: "0",
    zIndex: 1000,
  },
  contextMenu: {
    position: "fixed",
    zIndex: 1001,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow16,
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    padding: "4px",
  },
});

function metaText(task: TaskSummary): string {
  const sizePart = task.fileSize > 0
    ? `${toReadableSize(task.receivedBytes)} / ${toReadableSize(task.fileSize)}`
    : task.receivedBytes > 0
      ? toReadableSize(task.receivedBytes)
      : "";

  if (task.shouldOpenWhenDone && task.status !== "completed") {
    return [chrome.i18n.getMessage("openWhenDone"), sizePart].filter(Boolean).join(" · ");
  }

  switch (task.status) {
    case "running":
      return [task.speed > 0 ? `${toReadableSize(task.speed)}/s` : chrome.i18n.getMessage("downloading"), sizePart].filter(Boolean).join(" · ");
    case "waiting":
      return [chrome.i18n.getMessage("waiting"), sizePart].filter(Boolean).join(" · ");
    case "paused":
      return [chrome.i18n.getMessage("paused"), sizePart].filter(Boolean).join(" · ");
    case "failed":
      return [chrome.i18n.getMessage("failed"), sizePart].filter(Boolean).join(" · ");
    case "completed":
      return [chrome.i18n.getMessage(task.canOpenFile ? "completed" : "fileMissing"), task.fileSize > 0 ? toReadableSize(task.fileSize) : ""].filter(Boolean).join(" · ");
    default:
      return task.status;
  }
}

function progressColor(status: string): "brand" | "warning" | "error" {
  switch (status) {
    case "paused":
      return "warning";
    case "failed":
      return "error";
    default:
      return "brand";
  }
}

export const TaskCard = memo(function TaskCard({
  task,
  busy,
  onAction,
}: {
  task: TaskSummary;
  busy?: boolean;
  onAction: (action: TaskAction) => void;
}) {
  const styles = useStyles();
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const icon = toTaskIcon(task);
  const TaskIcon = resourceIcon(icon.kind, icon.isManifest);
  const isCompleted = task.status === "completed";
  const isRunning = task.status === "running";
  const isActive = isRunning || task.status === "waiting";
  const isPausedOrFailed = task.status === "paused" || task.status === "failed" || task.status === "waiting";
  const showProgress = !isCompleted;
  const progressValue = task.status === "waiting" ? undefined : Math.max(0, Math.min(100, task.progress)) / 100;

  const metaClassName = isActive
    ? `${styles.meta} ${styles.metaClickable}${task.shouldOpenWhenDone ? ` ${styles.openWhenDone}` : ""}`
    : styles.meta;

  return (
    <>
      <Card
        appearance="filled-alternative"
        className={`${styles.root}${isCompleted && task.canOpenFile ? ` ${styles.clickable}` : ""}`}
        onClick={isCompleted && task.canOpenFile && !busy ? () => onAction("open_file") : undefined}
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <div className={styles.row}>
          <Avatar
            color={resourceColor(icon.kind, icon.isManifest)}
            icon={<TaskIcon />}
            shape="square"
            size={24}
          />

          <div className={styles.body}>
            <div className={`${styles.title}${isCompleted && !task.canOpenFile ? ` ${styles.titleStrikethrough}` : ""}`}>{task.name}</div>
            <Caption1
              className={metaClassName}
              onClick={isActive ? () => onAction("open_when_done") : undefined}
            >
              {metaText(task)}
            </Caption1>
          </div>

          <div className={styles.actions} onClick={(event) => event.stopPropagation()}>
            {isCompleted && (
              <>
                <Button
                  appearance="subtle"
                  disabled={busy || !task.canOpenFile}
                  icon={<OpenRegular />}
                  aria-label={chrome.i18n.getMessage("openFile")}
                  size="small"
                  onClick={() => onAction("open_file")}
                />
                <Button
                  appearance="subtle"
                  disabled={busy || !task.canOpenFolder}
                  icon={<FolderOpenRegular />}
                  aria-label={chrome.i18n.getMessage("openFolder")}
                  size="small"
                  onClick={() => onAction("open_folder")}
                />
              </>
            )}
            {isRunning && (
              <Button
                appearance="subtle"
                disabled={busy || !task.canPause}
                icon={<PauseRegular />}
                aria-label={chrome.i18n.getMessage("pause")}
                size="small"
                onClick={() => onAction("toggle_pause")}
              />
            )}
            {isPausedOrFailed && (
              <Button
                appearance="subtle"
                disabled={busy}
                icon={<PlayRegular />}
                aria-label={chrome.i18n.getMessage("resume")}
                size="small"
                onClick={() => onAction("toggle_pause")}
              />
            )}
            <Button
              appearance="subtle"
              disabled={busy}
              icon={<DismissRegular />}
              aria-label={chrome.i18n.getMessage("cancel")}
              size="small"
              onClick={() => onAction("cancel")}
            />
          </div>
        </div>

        {showProgress && (
          <ProgressBar
            className={styles.progress}
            color={progressColor(task.status)}
            thickness="medium"
            value={progressValue}
          />
        )}
      </Card>

      {contextMenu && (
        <>
          <div
            className={styles.contextOverlay}
            onClick={() => setContextMenu(null)}
            onContextMenu={(e) => { e.preventDefault(); setContextMenu(null); }}
          />
          <MenuList
            className={styles.contextMenu}
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            <MenuItem
              icon={<ArrowClockwiseRegular />}
              disabled={busy}
              onClick={() => { onAction("redownload"); setContextMenu(null); }}
            >
              {chrome.i18n.getMessage("redownload")}
            </MenuItem>
            <MenuItem
              icon={<DeleteRegular />}
              disabled={busy}
              onClick={() => { onAction("remove"); setContextMenu(null); }}
            >
              {chrome.i18n.getMessage("removeTask")}
            </MenuItem>
          </MenuList>
        </>
      )}
    </>
  );
});
