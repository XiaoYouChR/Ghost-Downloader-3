import {
    Body1Strong,
    Button,
    Card,
    Field,
    Input,
    makeStyles,
    MessageBar,
    MessageBarBody,
    Select,
    SpinButton,
    Switch,
    Tag,
    TagGroup,
} from "@fluentui/react-components";
import type {SpinButtonOnChangeData, SwitchOnChangeData} from "@fluentui/react-components";
import {AddRegular, ArrowClockwiseRegular, ClipboardPasteRegular, PlugConnectedRegular,} from "@fluentui/react-icons";
import {useCallback, useEffect, useRef, useState} from "react";

import {DEFAULT_SERVER_URL, EXTENSION_VERSION} from "../../shared/constants";
import {
    BYPASS_SHORTCUT_KEY,
    DOWNLOAD_FOLDER_KEY,
    MIN_TAKE_SIZE_KB_KEY,
    SHOULD_AUTO_SELECT_PORT_KEY,
    SKIP_EXTENSIONS_KEY,
    SKIP_DOMAINS_KEY,
    SHOULD_OPEN_POPUP_ON_SENT_KEY,
    SHOULD_SORT_BY_TYPE_KEY,
    SHOULD_TAKE_UNKNOWN_SIZE_KEY,
    TYPE_FOLDERS_KEY,
} from "../../background/constants";
import {DEFAULT_TYPE_FOLDERS, FOLDER_CATEGORIES, type FolderCategory} from "../../background/type-folders";
import {MEDIA_BUTTON_STYLE_KEY, type MediaButtonStyle, type ThemePreference} from "../../shared/types";
import {
  type BypassShortcut,
  DEFAULT_BYPASS_SHORTCUT,
  parseBypassShortcut,
  toBypassShortcut,
  toShortcutLabel,
} from "../../shared/bypass-shortcut";

const FOLDER_LABEL_KEYS: Record<FolderCategory, string> = {
  video: "folderVideo",
  music: "folderMusic",
  pictures: "folderPictures",
  pdf: "folderPdf",
  documents: "folderDocuments",
  compressed: "folderCompressed",
  programs: "folderPrograms",
  other: "folderOther",
};

const SKIP_CATEGORIES = [
  { key: "catImages", extensions: ["jpg", "jpeg", "png", "gif", "webp", "svg", "avif", "bmp", "ico"] },
  { key: "catDocuments", extensions: ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt"] },
  { key: "catAudio", extensions: ["mp3", "flac", "wav", "aac", "ogg", "m4a", "wma"] },
];

function parseExtSet(raw: string): Set<string> {
  const result = new Set<string>();
  for (const part of raw.split(",")) {
    const ext = part.trim().replace(/^\./, "").toLowerCase();
    if (ext) { result.add(ext); }
  }
  return result;
}

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: "16px",
    padding: "16px",
  },
  card: {
    gap: "16px",
    padding: "16px",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
  },
  inputRow: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  },
  input: {
    flex: 1,
  },
});

export function SettingsPage({
  desktopVersion,
  token,
  serverUrl,
  savingToken,
  savingServerUrl,
  refreshingConnection,
  requestingPairing,
  onSaveToken,
  onSaveServerUrl,
  onRefreshConnection,
  onRequestPairing,
  themePreference,
  onThemePreferenceChange,
  activePageDomain,
}: {
  desktopVersion: string;
  token: string;
  serverUrl: string;
  savingToken?: boolean;
  savingServerUrl?: boolean;
  refreshingConnection?: boolean;
  requestingPairing?: boolean;
  onSaveToken: (value: string) => Promise<boolean>;
  onSaveServerUrl: (value: string) => Promise<boolean>;
  onRefreshConnection: () => Promise<boolean>;
  onRequestPairing: () => Promise<boolean>;
  themePreference: ThemePreference;
  onThemePreferenceChange: (nextPreference: ThemePreference) => void;
  activePageDomain: string;
}) {
  const styles = useStyles();
  const [tokenDraft, setTokenDraft] = useState(token);
  const [serverUrlDraft, setServerUrlDraft] = useState(serverUrl || DEFAULT_SERVER_URL);
  const [tokenDirty, setTokenDirty] = useState(false);
  const [serverDirty, setServerDirty] = useState(false);
  const [shouldAutoSelectPort, setShouldAutoSelectPort] = useState(true);
  const [minSizeKB, setMinSizeKB] = useState(0);
  const [takeUnknownSize, setInterceptUnknown] = useState(true);
  const [skipExtensionsRaw, setSkipExtensionsRaw] = useState("");
  const [skipDomains, setSkipDomains] = useState<string[]>([]);
  const [openPopupOnSent, setOpenPopupOnSent] = useState(true);
  const [sortByType, setSortByType] = useState(false);
  const [downloadFolder, setDownloadFolder] = useState("");
  const [typeFolders, setTypeFolders] = useState<Record<FolderCategory, string>>({ ...DEFAULT_TYPE_FOLDERS });
  const [mediaButtonStyle, setMediaButtonStyle] = useState<MediaButtonStyle>("standard");
  const [bypassShortcut, setBypassShortcut] = useState<BypassShortcut>(DEFAULT_BYPASS_SHORTCUT);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDraft, setRecordingDraft] = useState<BypassShortcut | null>(null);
  const recorderRef = useRef<HTMLButtonElement>(null);

  const saveShortcut = useCallback((next: BypassShortcut) => {
    setBypassShortcut(next);
    setRecordingDraft(null);
    setIsRecording(false);
    void chrome.storage.local.set({ [BYPASS_SHORTCUT_KEY]: next });
  }, []);
  const [installType, setInstallType] = useState("");

  const installLabel = useCallback(() => {
    switch (installType) {
      case "development": return chrome.i18n.getMessage("installTypeDevelopment");
      case "admin": case "normal": return chrome.i18n.getMessage("installTypeStore");
      case "sideload": return chrome.i18n.getMessage("installTypeSideload");
      default: return installType || chrome.i18n.getMessage("installTypeUnknown");
    }
  }, [installType]);

  useEffect(() => {
    chrome.management?.getSelf?.((info) => setInstallType(info.installType));
  }, []);

  useEffect(() => {
    chrome.storage.local.get({
      [SHOULD_AUTO_SELECT_PORT_KEY]: true,
      [MIN_TAKE_SIZE_KB_KEY]: 0,
      [SHOULD_TAKE_UNKNOWN_SIZE_KEY]: true,
      [SKIP_EXTENSIONS_KEY]: "",
      [SKIP_DOMAINS_KEY]: [],
      [SHOULD_OPEN_POPUP_ON_SENT_KEY]: true,
      [BYPASS_SHORTCUT_KEY]: null,
      [MEDIA_BUTTON_STYLE_KEY]: "standard",
      [SHOULD_SORT_BY_TYPE_KEY]: false,
      [DOWNLOAD_FOLDER_KEY]: "",
      [TYPE_FOLDERS_KEY]: DEFAULT_TYPE_FOLDERS,
    }, (result) => {
      setShouldAutoSelectPort(Boolean(result[SHOULD_AUTO_SELECT_PORT_KEY] ?? true));
      setMinSizeKB(Number(result[MIN_TAKE_SIZE_KB_KEY]) || 0);
      setInterceptUnknown(Boolean(result[SHOULD_TAKE_UNKNOWN_SIZE_KEY] ?? true));
      setSkipExtensionsRaw(String(result[SKIP_EXTENSIONS_KEY] ?? ""));
      setSkipDomains(Array.isArray(result[SKIP_DOMAINS_KEY]) ? result[SKIP_DOMAINS_KEY] : []);
      setOpenPopupOnSent(Boolean(result[SHOULD_OPEN_POPUP_ON_SENT_KEY] ?? true));
      setBypassShortcut(parseBypassShortcut(result[BYPASS_SHORTCUT_KEY]));
      setMediaButtonStyle(result[MEDIA_BUTTON_STYLE_KEY] as MediaButtonStyle);
      setSortByType(Boolean(result[SHOULD_SORT_BY_TYPE_KEY]));
      setDownloadFolder(String(result[DOWNLOAD_FOLDER_KEY] ?? ""));
      setTypeFolders({ ...DEFAULT_TYPE_FOLDERS, ...(result[TYPE_FOLDERS_KEY] as Partial<Record<FolderCategory, string>>) });
    });
  }, []);

  useEffect(() => {
    if (!tokenDirty) {
      setTokenDraft(token);
    }
  }, [token, tokenDirty]);

  useEffect(() => {
    if (!serverDirty) {
      setServerUrlDraft(serverUrl || DEFAULT_SERVER_URL);
    }
  }, [serverDirty, serverUrl]);

  async function commitServerUrl() {
    const nextServerUrl = serverUrlDraft.trim() || DEFAULT_SERVER_URL;
    if (savingServerUrl || nextServerUrl === (serverUrl || DEFAULT_SERVER_URL)) {
      setServerDirty(false);
      return;
    }
    const ok = await onSaveServerUrl(nextServerUrl);
    if (ok) {
      setServerDirty(false);
    }
  }

  async function commitToken() {
    const nextToken = tokenDraft.trim();
    if (savingToken || nextToken === token) {
      setTokenDirty(false);
      return;
    }
    const ok = await onSaveToken(nextToken);
    if (ok) {
      setTokenDirty(false);
    }
  }

  async function pasteToken() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        const nextToken = text.trim();
        setTokenDraft(nextToken);
        setTokenDirty(true);
        const ok = await onSaveToken(nextToken);
        if (ok) {
          setTokenDirty(false);
        }
      }
    } catch {
      // Ignore clipboard permission failures.
    }
  }

  return (
    <div className={styles.root}>
      <Card appearance="filled-alternative" className={styles.card}>
        <div className={styles.header}>
          <Body1Strong>{chrome.i18n.getMessage("connectionConfig")}</Body1Strong>
          <Button
            appearance="primary"
            disabled={requestingPairing || savingToken || savingServerUrl}
            icon={<PlugConnectedRegular />}
            onClick={() => void onRequestPairing()}
          >
            {chrome.i18n.getMessage("autoPair")}
          </Button>
        </div>

        <Field label={chrome.i18n.getMessage("autoSelectPort")}>
          <Switch
            checked={shouldAutoSelectPort}
            onChange={(_event, data: SwitchOnChangeData) => {
              setShouldAutoSelectPort(data.checked);
              void chrome.storage.local.set({ [SHOULD_AUTO_SELECT_PORT_KEY]: data.checked });
            }}
          />
        </Field>

        <Field label={chrome.i18n.getMessage("localServerAddress")}>
          <div className={styles.inputRow}>
            <Input
              className={styles.input}
              disabled={shouldAutoSelectPort || savingServerUrl}
              value={serverUrlDraft}
              onBlur={() => void commitServerUrl()}
              onChange={(_event, data) => {
                setServerUrlDraft(data.value);
                setServerDirty(true);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  void commitServerUrl();
                }
              }}
            />
            <Button
              disabled={refreshingConnection || savingServerUrl}
              icon={<ArrowClockwiseRegular />}
              aria-label={chrome.i18n.getMessage("reconnect")}
              onClick={() => void onRefreshConnection()}
            />
          </div>
        </Field>

        <Field label={chrome.i18n.getMessage("pairingToken")}>
          <div className={styles.inputRow}>
            <Input
              className={styles.input}
              disabled={savingToken}
              type="password"
              placeholder={chrome.i18n.getMessage("pairingTokenPlaceholder")}
              value={tokenDraft}
              onBlur={() => void commitToken()}
              onChange={(_event, data) => {
                setTokenDraft(data.value);
                setTokenDirty(true);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  void commitToken();
                }
              }}
            />
            <Button disabled={savingToken} icon={<ClipboardPasteRegular />} aria-label={chrome.i18n.getMessage("pasteToken")} onClick={() => void pasteToken()} />
          </div>
        </Field>
      </Card>

      <Card appearance="filled-alternative" className={styles.card}>
        <Body1Strong>{chrome.i18n.getMessage("general")}</Body1Strong>

        {Boolean(chrome.downloads) && (
          <>
            <Field label={chrome.i18n.getMessage("minInterceptSize")} hint={chrome.i18n.getMessage("minInterceptSizeHint")}>
              <SpinButton
                min={0}
                max={1048576}
                step={100}
                value={minSizeKB}
                displayValue={`${minSizeKB} KB`}
                onChange={(_event, data: SpinButtonOnChangeData) => {
                  const value = data.value ?? 0;
                  setMinSizeKB(value);
                  void chrome.storage.local.set({ [MIN_TAKE_SIZE_KB_KEY]: value });
                }}
              />
            </Field>

            <Field label={chrome.i18n.getMessage("interceptUnknownSize")}>
              <Switch
                checked={takeUnknownSize}
                onChange={(_event, data: SwitchOnChangeData) => {
                  setInterceptUnknown(data.checked);
                  void chrome.storage.local.set({ [SHOULD_TAKE_UNKNOWN_SIZE_KEY]: data.checked });
                }}
              />
            </Field>
          </>
        )}

        <Field label={chrome.i18n.getMessage("openPopupOnSent")}>
          <Switch
            checked={openPopupOnSent}
            onChange={(_event, data: SwitchOnChangeData) => {
              setOpenPopupOnSent(data.checked);
              void chrome.storage.local.set({ [SHOULD_OPEN_POPUP_ON_SENT_KEY]: data.checked });
            }}
          />
        </Field>

        {Boolean(chrome.downloads) && (
          <>
            <Field label={chrome.i18n.getMessage("skipDomains")} hint={chrome.i18n.getMessage("skipDomainsHint")}>
              <Button
                size="small"
                icon={<AddRegular />}
                disabled={!activePageDomain || skipDomains.includes(activePageDomain)}
                onClick={() => {
                  if (!activePageDomain || skipDomains.includes(activePageDomain)) { return; }
                  const next = [...skipDomains, activePageDomain];
                  setSkipDomains(next);
                  void chrome.storage.local.set({ [SKIP_DOMAINS_KEY]: next });
                }}
              >
                {chrome.i18n.getMessage("addCurrentSite")}{activePageDomain ? ` (${activePageDomain})` : ""}
              </Button>
              {skipDomains.length > 0 && (
                <TagGroup
                  onDismiss={(_event, { value }) => {
                    const next = skipDomains.filter((d) => d !== value);
                    setSkipDomains(next);
                    void chrome.storage.local.set({ [SKIP_DOMAINS_KEY]: next });
                  }}
                  style={{ marginTop: "8px", flexWrap: "wrap", gap: "4px" }}
                >
                  {skipDomains.map((domain) => (
                    <Tag key={domain} dismissible value={domain}>{domain}</Tag>
                  ))}
                </TagGroup>
              )}
            </Field>

            <Field label={chrome.i18n.getMessage("skipExtensions")} hint={chrome.i18n.getMessage("skipExtensionsHint")}>
              <div style={{ display: "flex", gap: "4px", marginBottom: "8px", flexWrap: "wrap" }}>
                {SKIP_CATEGORIES.map((cat) => {
                  const currentSet = parseExtSet(skipExtensionsRaw);
                  const active = cat.extensions.every((e) => currentSet.has(e));
                  return (
                    <Button
                      key={cat.key}
                      size="small"
                      appearance={active ? "primary" : "outline"}
                      onClick={() => {
                        const current = parseExtSet(skipExtensionsRaw);
                        if (active) {
                          cat.extensions.forEach((e) => current.delete(e));
                        } else {
                          cat.extensions.forEach((e) => current.add(e));
                        }
                        const next = [...current].join(", ");
                        setSkipExtensionsRaw(next);
                        void chrome.storage.local.set({ [SKIP_EXTENSIONS_KEY]: next });
                      }}
                    >
                      {chrome.i18n.getMessage(cat.key)}
                    </Button>
                  );
                })}
              </div>
              <Input
                value={skipExtensionsRaw}
                placeholder="jpg, png, gif, webp"
                onChange={(_event, data) => {
                  setSkipExtensionsRaw(data.value);
                  void chrome.storage.local.set({ [SKIP_EXTENSIONS_KEY]: data.value });
                }}
              />
            </Field>

            <Field label={chrome.i18n.getMessage("bypassShortcutKey")} hint={chrome.i18n.getMessage("bypassShortcutKeyHint")}>
              <Button
                ref={recorderRef}
                appearance={isRecording ? "primary" : "subtle"}
                style={{ fontFamily: "monospace" }}
                onClick={() => {
                  setIsRecording(true);
                  setRecordingDraft(null);
                  recorderRef.current?.focus();
                }}
                onKeyDown={(event) => {
                  if (!isRecording) return;
                  event.preventDefault();
                  event.stopPropagation();
                  const next = toBypassShortcut(event.nativeEvent);
                  if (next.code) {
                    saveShortcut(next);
                  } else {
                    setRecordingDraft(next);
                  }
                }}
                onKeyUp={(event) => {
                  if (!isRecording || !recordingDraft) return;
                  const noModifiers = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
                  if (noModifiers) {
                    saveShortcut(recordingDraft);
                  }
                }}
                onBlur={() => {
                  if (recordingDraft) {
                    saveShortcut(recordingDraft);
                  } else {
                    setIsRecording(false);
                  }
                }}
              >
                {isRecording
                  ? (recordingDraft ? toShortcutLabel(recordingDraft) : chrome.i18n.getMessage("pressShortcutKey"))
                  : toShortcutLabel(bypassShortcut)}
              </Button>
            </Field>
          </>
        )}

        <Field label={chrome.i18n.getMessage("mediaButtonStyle")} hint={chrome.i18n.getMessage("mediaButtonStyleHint")}>
          <Select
            value={mediaButtonStyle}
            onChange={(event) => {
              const next = event.currentTarget.value as MediaButtonStyle;
              setMediaButtonStyle(next);
              void chrome.storage.local.set({ [MEDIA_BUTTON_STYLE_KEY]: next });
            }}
          >
            <option value="standard">{chrome.i18n.getMessage("mediaButtonStyleStandard")}</option>
            <option value="compact">{chrome.i18n.getMessage("mediaButtonStyleCompact")}</option>
          </Select>
        </Field>

        <Field label={chrome.i18n.getMessage("theme")}>
          <Select
            value={themePreference}
            onChange={(_event) => onThemePreferenceChange(_event.currentTarget.value as ThemePreference)}
          >
            <option value="system">{chrome.i18n.getMessage("followSystem")}</option>
            <option value="light">{chrome.i18n.getMessage("lightTheme")}</option>
            <option value="dark">{chrome.i18n.getMessage("darkTheme")}</option>
          </Select>
        </Field>
      </Card>

      <Card appearance="filled-alternative" className={styles.card}>
        <Body1Strong>{chrome.i18n.getMessage("typeFolders")}</Body1Strong>

        <Field label={chrome.i18n.getMessage("sortByType")} hint={chrome.i18n.getMessage("sortByTypeHint")}>
          <Switch
            checked={sortByType}
            onChange={(_event, data: SwitchOnChangeData) => {
              setSortByType(data.checked);
              void chrome.storage.local.set({ [SHOULD_SORT_BY_TYPE_KEY]: data.checked });
            }}
          />
        </Field>

        {sortByType && (
          <>
            <Field label={chrome.i18n.getMessage("downloadFolder")} hint={chrome.i18n.getMessage("downloadFolderHint")}>
              <Input
                value={downloadFolder}
                placeholder="C:/Users/you/Downloads"
                onChange={(_event, data) => {
                  setDownloadFolder(data.value);
                  void chrome.storage.local.set({ [DOWNLOAD_FOLDER_KEY]: data.value });
                }}
              />
            </Field>
            {FOLDER_CATEGORIES.map((category) => (
              <Field key={category} label={chrome.i18n.getMessage(FOLDER_LABEL_KEYS[category])} orientation="horizontal">
                <Input
                  value={typeFolders[category]}
                  placeholder={DEFAULT_TYPE_FOLDERS[category]}
                  onChange={(_event, data) => {
                    const next = { ...typeFolders, [category]: data.value };
                    setTypeFolders(next);
                    void chrome.storage.local.set({ [TYPE_FOLDERS_KEY]: next });
                  }}
                />
              </Field>
            ))}
          </>
        )}
      </Card>

      <Card appearance="filled-alternative" className={styles.card}>
        <Body1Strong>{chrome.i18n.getMessage("about")}</Body1Strong>
        <MessageBar intent="info">
          <MessageBarBody>{chrome.i18n.getMessage("extensionVersionInfo", [EXTENSION_VERSION])}</MessageBarBody>
        </MessageBar>
        <MessageBar intent="info">
          <MessageBarBody>{chrome.i18n.getMessage("installMethodInfo", [installLabel()])}</MessageBarBody>
        </MessageBar>
        <MessageBar intent={desktopVersion ? "success" : "warning"}>
          <MessageBarBody>{chrome.i18n.getMessage("desktopVersionInfo", [desktopVersion || chrome.i18n.getMessage("notConnected")])}</MessageBarBody>
        </MessageBar>
      </Card>
    </div>
  );
}
