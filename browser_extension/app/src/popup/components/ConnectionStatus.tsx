import type {JSX} from "react";
import {Button, makeStyles, Spinner, tokens, Tooltip, typographyStyles} from "@fluentui/react-components";
import {
  CheckmarkCircleRegular,
  Open16Regular,
  PlugDisconnectedRegular,
  WarningRegular,
} from "@fluentui/react-icons";

import type {DesktopConnectionState} from "../../shared/types";

export interface ConnectionStatusProps {
  state: DesktopConnectionState;
  message: string;
  pendingCount: number;
  onLaunchDesktop: () => void;
  onRequestPairing: () => void;
  onRefreshConnection: () => void;
}

interface ConnectionView {
  label: string;
  color: string;
  icon: JSX.Element;
  action: { onClick: () => void; hint: string } | null;
}

function buildConnectionView(
  state: DesktopConnectionState,
  message: string,
  onRequestPairing: () => void,
  onRefreshConnection: () => void,
): ConnectionView {
  const customLabel = message.trim();
  switch (state) {
    case "connected":
      return {
        label: chrome.i18n.getMessage("connected"),
        color: tokens.colorStatusSuccessForeground1,
        icon: <CheckmarkCircleRegular />,
        action: null,
      };
    case "connecting":
    case "authenticating":
      return {
        label: customLabel || chrome.i18n.getMessage(state),
        color: tokens.colorNeutralForeground3,
        icon: <Spinner size="extra-tiny" />,
        action: null,
      };
    case "missing_token":
      return {
        label: customLabel || chrome.i18n.getMessage("awaitingPairing"),
        color: tokens.colorStatusWarningForeground1,
        icon: <WarningRegular />,
        action: { onClick: onRequestPairing, hint: chrome.i18n.getMessage("autoPair") },
      };
    case "unauthorized":
      return {
        label: customLabel || chrome.i18n.getMessage("tokenInvalid"),
        color: tokens.colorStatusDangerForeground1,
        icon: <WarningRegular />,
        action: { onClick: onRequestPairing, hint: chrome.i18n.getMessage("autoPair") },
      };
    case "disconnected":
      return {
        label: customLabel || chrome.i18n.getMessage("disconnected"),
        color: tokens.colorStatusDangerForeground1,
        icon: <WarningRegular />,
        action: { onClick: onRefreshConnection, hint: chrome.i18n.getMessage("reconnect") },
      };
    default:
      return {
        label: customLabel || chrome.i18n.getMessage("disconnected"),
        color: tokens.colorNeutralForeground3,
        icon: <PlugDisconnectedRegular />,
        action: null,
      };
  }
}

const useStyles = makeStyles({
  root: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    minWidth: 0,
  },
  statusAction: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    minWidth: 0,
    cursor: "pointer",
  },
  icon: {
    display: "flex",
    flexShrink: 0,
    fontSize: "16px",
  },
  label: {
    ...typographyStyles.caption1,
    color: tokens.colorNeutralForeground2,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  launch: {
    flexShrink: 0,
  },
  launchIcon: {
    fontSize: "16px",
    width: "16px",
    height: "16px",
  },
});

export function ConnectionStatus({
  state,
  message,
  pendingCount,
  onLaunchDesktop,
  onRequestPairing,
  onRefreshConnection,
}: ConnectionStatusProps): JSX.Element {
  const styles = useStyles();
  const { label, color, icon, action } = buildConnectionView(
    state,
    message,
    onRequestPairing,
    onRefreshConnection,
  );
  const text = pendingCount > 0
    ? chrome.i18n.getMessage("pendingQueueBadge", [label, String(pendingCount)])
    : label;
  const tooltipText = action ? `${text} (${action.hint})` : text;

  return (
    <div className={styles.root}>
      <Tooltip content={tooltipText} relationship="description">
        <div
          className={action ? styles.statusAction : styles.root}
          role={action ? "button" : undefined}
          tabIndex={action ? 0 : undefined}
          onClick={action?.onClick}
          onKeyDown={action ? (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              action.onClick();
            }
          } : undefined}
        >
          <span className={styles.icon} style={{ color }}>
            {icon}
          </span>
          <span className={styles.label}>{text}</span>
        </div>
      </Tooltip>
      <Tooltip content={chrome.i18n.getMessage("launchDesktop")} relationship="label">
        <Button
          className={styles.launch}
          appearance="subtle"
          icon={{ className: styles.launchIcon, children: <Open16Regular /> }}
          size="small"
          onClick={onLaunchDesktop}
        />
      </Tooltip>
    </div>
  );
}
