def N(context, text):
    return text


# 只放 Qt 本地名称不合适的语言
LANGUAGE_TEXTS = {
    "zh_CN": "简体中文 (中国大陆)",
    "zh_TW": "正體中文 (台灣)",
    "yue_HK": "粤语 (香港)",
    "en_US": "English (US)",
    "ja_JP": "日本語 (日本)",
    "ru_RU": "Русский (Россия)",
    "pt_BR": "Português (Brasil)",
    "es_ES": "Español (España)",
    "id_ID": "Bahasa Indonesia",
}


def loadLanguages() -> list[str]:
    from PySide6.QtCore import QDir
    names = QDir(":/i18n").entryList(["gd3.*_*.qm"])
    codes = sorted(name.removeprefix("gd3.").removesuffix(".qm") for name in names)
    # 粤语的设置值是 yue_HK，文件却叫 zh_HK
    return ["yue_HK" if code == "zh_HK" else code for code in codes]


def toLanguageText(code: str) -> str:
    if code in LANGUAGE_TEXTS:
        return LANGUAGE_TEXTS[code]
    from PySide6.QtCore import QLocale
    locale = QLocale(code)
    name = locale.nativeLanguageName()
    return f"{name[:1].upper()}{name[1:]} ({locale.nativeTerritoryName()})"


def toLocalizedError(error) -> str:
    from PySide6.QtCore import QCoreApplication
    text = QCoreApplication.translate("TaskErrors", error.message) or error.message
    return text.format_map(error.params) if error.params else text


def toDurationText(seconds: int) -> str:
    from PySide6.QtCore import QCoreApplication
    if seconds < 60:
        return QCoreApplication.translate("TaskPopup", "{0} 秒").format(seconds)
    minutes, secs = divmod(seconds, 60)
    if seconds < 3600:
        if secs:
            return QCoreApplication.translate("TaskPopup", "{0} 分 {1} 秒").format(minutes, secs)
        return QCoreApplication.translate("TaskPopup", "{0} 分").format(minutes)
    hours, minutes = divmod(minutes, 60)
    if minutes:
        return QCoreApplication.translate("TaskPopup", "{0} 小时 {1} 分").format(hours, minutes)
    return QCoreApplication.translate("TaskPopup", "{0} 小时").format(hours)


N("TaskErrors", "进程异常退出（{code}）：{detail}")
N("TaskErrors", "发生了意外错误：{detail}")
N("TaskErrors", "不支持该链接")
N("TaskErrors", "压缩包包含不安全路径：{path}")
N("TaskErrors", "压缩包未找到：{path}")
N("TaskErrors", "不支持的压缩格式：{name}")
N("TaskErrors", "解压后未找到可执行文件：{name}")
N("TaskErrors", "无法读取校验文件：{path}")
N("TaskErrors", "无法读取文件：{detail}")
N("TaskErrors", "无法写入文件夹 {folder}：{reason}")
N("TaskErrors", "SHA256 校验失败：期望 {expected}，实际 {actual}")
N("TaskErrors", "下载的文件未找到：{path}")
N("TaskErrors", "无法获取 {name} 的最新 release")
N("TaskErrors", "无法获取 {name}/{branch}/{path}")
N("TaskErrors", "无法下载 {name}/{branch}/{path}")
N("TaskErrors", "无法下载 {name}/{tag}/{asset}")
N("TaskErrors", "无法获取 PyPI 包信息: {package}")
N("TaskErrors", "{name} 未安装，请在设置中安装")

N("TaskErrors", "无法获取版本信息")
N("TaskErrors", "校验失败")
N("TaskErrors", "当前平台无可用更新")
N("TaskErrors", "{path} 已被其他文件占用")
N("TaskErrors", "未获得管理员授权")
N("TaskErrors", "DMG 中未找到 .app")

N("TaskErrors", "端口 {port} 被占用，请更换端口")
N("TaskErrors", "没有权限监听端口 {port}，请更换端口")
N("TaskErrors", "无法监听端口 {port}，详情见日志")
N("TaskErrors", "该链接不能用于更换")
N("TaskErrors", "新链接的内容与原任务不同，请重新添加任务")

N("TaskErrors", "压缩包不允许包含符号链接：{path}")
N("TaskErrors", "压缩包为空")
N("TaskErrors", "压缩包须包含根目录或单层目录内的 manifest.toml")
N("TaskErrors", "压缩包缺少 manifest.toml")
N("TaskErrors", "压缩包不存在：{path}")
N("TaskErrors", "无效的 ZIP 压缩包：{detail}")
N("TaskErrors", "manifest.toml 格式无效：{detail}")
N("TaskErrors", "manifest.toml 缺少 [pack] 节")
N("TaskErrors", "manifest.toml 的 entry 无效")
N("TaskErrors", "功能包入口文件不存在：{entry}")
N("TaskErrors", "manifest.toml 缺少有效的 class 字段")
N("TaskErrors", "manifest.toml 的 dependencies 无效")
N("TaskErrors", "无效的市场源地址")
N("TaskErrors", "该市场源已存在")
N("TaskErrors", "不能卸载官方功能包")
N("TaskErrors", "无效的功能包 ID：{packId}")
N("TaskErrors", "功能包 ID 与官方功能包冲突：{packId}")
N("TaskErrors", "功能包需要 Ghost Downloader ≥ {version}")
N("TaskErrors", "缺少依赖功能包：{deps}")
N("TaskErrors", "未提供功能包仓库地址")
N("TaskErrors", "无法获取功能包介绍")
