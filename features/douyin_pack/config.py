from __future__ import annotations

from typing import TYPE_CHECKING

from app.config.cfg import ConfigItem, OptionsConfigItem, OptionsValidator
from app.i18n import N
from app.models.pack import PackConfig

if TYPE_CHECKING:
    from PySide6.QtWidgets import QWidget
    from app.view.components.setting_card_group import CollapsibleSettingCardGroup

QUALITY_VALUES = [0, 1080, 720, 480]
QUALITY_LABELS = [N("DouyinConfig", "最高"), "1080P", "720P", "480P"]


class DouyinConfig(PackConfig):
    userCookie = ConfigItem("Douyin", "UserCookie", "")
    defaultQuality = OptionsConfigItem("Douyin", "DefaultQuality", 0, OptionsValidator(QUALITY_VALUES))

    def settingGroups(self, parent: QWidget) -> list[CollapsibleSettingCardGroup]:
        from qfluentwidgets import ComboBoxSettingCard, FluentIcon
        from app.view.components.setting_card_group import CollapsibleSettingCardGroup

        from .setting_cards import DouyinCookieSettingCard

        group = CollapsibleSettingCardGroup(self.tr("抖音下载"), "douyin", parent)
        group.addSettingCards([
            DouyinCookieSettingCard(group),
            ComboBoxSettingCard(
                self.defaultQuality,
                FluentIcon.VIDEO,
                self.tr("默认画质"),
                self.tr("选择偏好的最高视频画质"),
                texts=[self.tr(x) for x in QUALITY_LABELS],
                parent=group,
            ),
        ])
        return [group]


douyinConfig = DouyinConfig()
