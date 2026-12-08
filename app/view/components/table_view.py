from __future__ import annotations

import sys
from collections.abc import Callable, Hashable, Sequence
from dataclasses import dataclass
from typing import Any, Generic, TypeVar

from PySide6.QtCore import (
    QAbstractAnimation, QAbstractItemModel, QAbstractTableModel, QModelIndex,
    QObject, QPersistentModelIndex, QPoint, QRect, Qt,
)
from PySide6.QtGui import QColor, QCursor, QMouseEvent
from PySide6.QtWidgets import QAbstractItemView, QHeaderView, QStyle, QWidget
from qfluentwidgets import TableItemDelegate as FluentTableItemDelegate, TableView as FluentTableView, isDarkTheme
from qfluentwidgets.common.font import getFont
from qfluentwidgets.components.widgets.tool_tip import ItemViewToolTipDelegate, ItemViewToolTipType

from app.view.components.scroll_area import SCROLL_BAR_WIDTH

T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class TableColumn(Generic[T]):
    header: str
    text: Callable[[T], str]
    sortKey: Callable[[T], Any] | None = None
    stretch: bool = False
    width: int = 80


class TableModel(QAbstractTableModel, Generic[T]):
    """直接模型内 Timsort 排序；PySide6 下 QSortFilterProxyModel 跨语言比较在大表每秒刷新时慢数十倍。"""

    def __init__(
        self,
        columns: Sequence[TableColumn[T]],
        rowKey: Callable[[T], Hashable] | None = None,
        toolTip: Callable[[T], str] | None = None,
        parent: QObject | None = None,
    ) -> None:
        super().__init__(parent)
        self._columns = tuple(columns)
        self._sortKeys = tuple(
            col.sortKey if col.sortKey is not None else (lambda item, text=col.text: text(item).casefold())
            for col in self._columns
        )
        self._rowKey = rowKey
        self._toolTip = toolTip
        self._items: list[T] = []
        self._sortColumn = -1
        self._sortOrder = Qt.SortOrder.AscendingOrder
        self._isSortPaused = False
        self._hasPendingSort = False

    @property
    def columns(self) -> tuple[TableColumn[T], ...]:
        return self._columns

    @property
    def sortColumn(self) -> int:
        return self._sortColumn

    def rowCount(self, parent: QModelIndex = QModelIndex()) -> int:
        return 0 if parent.isValid() else len(self._items)

    def columnCount(self, parent: QModelIndex = QModelIndex()) -> int:
        return 0 if parent.isValid() else len(self._columns)

    def headerData(
        self, section: int, orientation: Qt.Orientation, role: int = Qt.ItemDataRole.DisplayRole,
    ) -> Any:
        if orientation == Qt.Orientation.Horizontal and role == Qt.ItemDataRole.DisplayRole:
            return self._columns[section].header
        return None

    def data(self, index: QModelIndex, role: int = Qt.ItemDataRole.DisplayRole) -> Any:
        if not index.isValid():
            return None
        item = self._items[index.row()]
        if role == Qt.ItemDataRole.DisplayRole:
            return self._columns[index.column()].text(item)
        if role == Qt.ItemDataRole.ToolTipRole:
            return self._toolTip(item) if self._toolTip is not None else self._columns[index.column()].text(item)
        return None

    def setItems(self, items: Sequence[T]) -> None:
        if self._rowKey is None:
            newItems = list(items)
            if self._sortColumn >= 0:
                newItems.sort(
                    key=self._sortKeys[self._sortColumn],
                    reverse=self._sortOrder == Qt.SortOrder.DescendingOrder,
                )
            self.beginResetModel()
            self._items = newItems
            self._hasPendingSort = False
            self.endResetModel()
            return

        rowKey = self._rowKey
        incoming = {rowKey(item): item for item in items}

        if not self._items:
            if not incoming:
                return
            newItems = list(incoming.values())
            if self._sortColumn >= 0:
                newItems.sort(
                    key=self._sortKeys[self._sortColumn],
                    reverse=self._sortOrder == Qt.SortOrder.DescendingOrder,
                )
            self.beginInsertRows(QModelIndex(), 0, len(newItems) - 1)
            self._items = newItems
            self.endInsertRows()
            return

        if not incoming:
            self.beginRemoveRows(QModelIndex(), 0, len(self._items) - 1)
            self._items.clear()
            self._hasPendingSort = False
            self.endRemoveRows()
            return

        gone = [i for i, item in enumerate(self._items) if rowKey(item) not in incoming]
        if gone:
            end = start = gone[-1]
            for idx in reversed(gone[:-1]):
                if idx == start - 1:
                    start = idx
                else:
                    self.beginRemoveRows(QModelIndex(), start, end)
                    del self._items[start:end + 1]
                    self.endRemoveRows()
                    start = end = idx
            self.beginRemoveRows(QModelIndex(), start, end)
            del self._items[start:end + 1]
            self.endRemoveRows()

        existingKeys: set[Hashable] = set()
        firstChanged = -1
        lastChanged = -1
        for i, oldItem in enumerate(self._items):
            key = rowKey(oldItem)
            existingKeys.add(key)
            newItem = incoming[key]
            if newItem != oldItem:
                self._items[i] = newItem
                if firstChanged < 0:
                    firstChanged = i
                lastChanged = i

        if firstChanged >= 0:
            self.dataChanged.emit(
                self.index(firstChanged, 0),
                self.index(lastChanged, len(self._columns) - 1),
                [Qt.ItemDataRole.DisplayRole, Qt.ItemDataRole.ToolTipRole],
            )

        added = [item for key, item in incoming.items() if key not in existingKeys]
        if added:
            start = len(self._items)
            self.beginInsertRows(QModelIndex(), start, start + len(added) - 1)
            self._items.extend(added)
            self.endInsertRows()

        if self._sortColumn >= 0 and (firstChanged >= 0 or added):
            self.resort()

    def refreshRange(self, firstRow: int, lastRow: int) -> None:
        count = len(self._items)
        if count == 0:
            return
        first = max(0, firstRow)
        last = min(count - 1, lastRow)
        if first <= last:
            self.dataChanged.emit(
                self.index(first, 0),
                self.index(last, len(self._columns) - 1),
                [Qt.ItemDataRole.DisplayRole, Qt.ItemDataRole.ToolTipRole],
            )

    def setSortPaused(self, paused: bool) -> None:
        self._isSortPaused = paused
        if not paused and self._hasPendingSort and self._sortColumn >= 0:
            self._applySort()

    def resort(self) -> None:
        if self._sortColumn < 0:
            return
        if self._isSortPaused:
            self._hasPendingSort = True
        else:
            self._applySort()

    def sort(self, column: int, order: Qt.SortOrder = Qt.SortOrder.AscendingOrder) -> None:
        if column < 0 or column >= len(self._columns):
            self._sortColumn = -1
            self._hasPendingSort = False
            return
        self._sortColumn = column
        self._sortOrder = order
        self._applySort()

    def _applySort(self) -> None:
        count = len(self._items)
        if count <= 1 or self._sortColumn < 0:
            self._hasPendingSort = False
            return
        keyFn = self._sortKeys[self._sortColumn]
        reverse = self._sortOrder == Qt.SortOrder.DescendingOrder
        # map + list.__getitem__ 让 C 实现的 attrgetter 和 Timsort 全程不进 Python lambda 栈帧
        keys = list(map(keyFn, self._items))
        order = sorted(range(count), key=keys.__getitem__, reverse=reverse)
        if all(order[i] == i for i in range(count)):
            self._hasPendingSort = False
            return

        # Qt6 契约：persistentIndexList() 须在 layoutAboutToBeChanged.emit() 之后读取，
        # 否则 QItemSelectionModel 尚未把选区转为持久索引，排序后选区会丢失
        self.layoutAboutToBeChanged.emit()
        persistent = self.persistentIndexList()
        self._items = [self._items[i] for i in order]
        if persistent:
            oldToNew = {oldRow: newRow for newRow, oldRow in enumerate(order)}
            self.changePersistentIndexList(
                persistent,
                [self.index(oldToNew[idx.row()], idx.column()) if idx.isValid() else QModelIndex() for idx in persistent],
            )
        self._hasPendingSort = False
        self.layoutChanged.emit()


class TableToolTipDelegate(ItemViewToolTipDelegate):
    """用持久索引守卫 100ms 延迟触发，避免高频刷新期间行位变化读到过期单元格。"""

    def helpEvent(self, event, view, option, index) -> bool:
        handled = super().helpEvent(event, view, option, index)
        if self.currentIndex is not None:
            self.currentIndex = QPersistentModelIndex(self.currentIndex)
        return handled

    def showToolTip(self) -> None:
        index = QModelIndex(self.currentIndex) if self.currentIndex is not None else QModelIndex()
        if not index.isValid():
            self.hideToolTip()
            return
        text = index.data(Qt.ItemDataRole.ToolTipRole)
        if not text:
            self.hideToolTip()
            return
        self.text = text
        super().showToolTip()

    def _placeToolTip(self, tooltip) -> None:
        view = self.parent()
        index = QModelIndex(self.currentIndex) if self.currentIndex is not None else QModelIndex()
        tooltip.setDuration(self.tooltipDuration)
        tooltip.setText(self.text)
        tooltip.adjustPos(view, view.visualRect(index), self.tooltipType)


class TableItemDelegate(FluentTableItemDelegate):
    """直接读 option.state 的 State_Selected，避免 QFW selectedRows 在排序或增删行后脱节。"""

    def __init__(self, parent: FluentTableView) -> None:
        super().__init__(parent)
        self._font = getFont(13)
        old = self.tooltipDelegate
        parent.removeEventFilter(old)
        parent.viewport().removeEventFilter(old)
        old.deleteLater()
        self.tooltipDelegate = TableToolTipDelegate(parent, 100, ItemViewToolTipType.TABLE)

    def initStyleOption(self, option, index) -> None:
        super().initStyleOption(option, index)
        option.font = index.data(Qt.ItemDataRole.FontRole) or self._font

    def paint(self, painter, option, index) -> None:
        painter.save()
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setRenderHint(painter.RenderHint.Antialiasing)
        painter.setClipping(True)
        painter.setClipRect(option.rect)

        option.rect.adjust(0, self.margin, 0, -self.margin)

        isSelected = bool(option.state & QStyle.StateFlag.State_Selected)
        isHover = self.hoverRow == index.row()
        isPressed = self.pressedRow == index.row()
        isAlternate = index.row() % 2 == 0 and self.parent().alternatingRowColors()
        isDark = isDarkTheme()

        c = 255 if isDark else 0
        alpha = 0
        if not isSelected:
            if isPressed:
                alpha = 9 if isDark else 6
            elif isHover:
                alpha = 12
            elif isAlternate:
                alpha = 5
        else:
            if isPressed:
                alpha = 15 if isDark else 9
            elif isHover:
                alpha = 25
            else:
                alpha = 17

        background = index.data(Qt.ItemDataRole.BackgroundRole)
        painter.setBrush(background if background else QColor(c, c, c, alpha))
        self._drawBackground(painter, option, index)

        if isSelected and index.column() == 0 and self.parent().horizontalScrollBar().value() == 0:
            self._drawIndicator(painter, option, index)

        if index.data(Qt.ItemDataRole.CheckStateRole) is not None:
            self._drawCheckBox(painter, option, index)

        painter.restore()
        # 跳过 FluentTableItemDelegate.paint，直接走 QStyledItemDelegate.paint 绘制文本
        super(FluentTableItemDelegate, self).paint(painter, option, index)


class TableView(FluentTableView):
    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        oldTip = self.delegate.tooltipDelegate
        self.removeEventFilter(oldTip)
        self.viewport().removeEventFilter(oldTip)
        oldTip.deleteLater()
        self.setItemDelegate(TableItemDelegate(self))
        self.setEditTriggers(QAbstractItemView.EditTrigger.NoEditTriggers)
        self.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.setWordWrap(False)
        self.verticalHeader().hide()
        self.verticalHeader().setSectionResizeMode(QHeaderView.ResizeMode.Fixed)

        if sys.platform == "win32":
            self.scrollDelagate.useAni = True
            smoothBar = self.scrollDelagate.vScrollBar
            nativeBar = self.verticalScrollBar()
            smoothBar.valueChanged.disconnect(nativeBar.setValue)
            smoothBar.valueChanged.connect(self._onScrollValueChanged)
            nativeBar.valueChanged.connect(self._onNativeScrollChanged)

    def setModel(self, model: QAbstractItemModel | None) -> None:
        super().setModel(model)
        if not isinstance(model, TableModel):
            return
        header = self.horizontalHeader()
        header.setStretchLastSection(False)
        header.setMinimumSectionSize(48)
        for i, col in enumerate(model.columns):
            if col.stretch:
                header.setSectionResizeMode(i, QHeaderView.ResizeMode.Stretch)
            else:
                header.setSectionResizeMode(i, QHeaderView.ResizeMode.Interactive)
                header.resizeSection(i, col.width)
        header.setSortIndicator(-1, Qt.SortOrder.AscendingOrder)
        self.setSortingEnabled(True)

    def refreshVisibleRows(self) -> None:
        model = self.model()
        if not isinstance(model, TableModel) or model.rowCount() == 0:
            return
        first = self.rowAt(0)
        if first < 0:
            return
        last = self.rowAt(self.viewport().height() - 1)
        if last < 0:
            last = model.rowCount() - 1
        model.refreshRange(first, last)

    def updateSelectedRows(self) -> None:
        pass

    def _setHoverRow(self, row: int) -> None:
        oldRow = self.delegate.hoverRow
        if row == oldRow:
            return
        self.delegate.setHoverRow(row)
        self.delegate.tooltipDelegate.hideToolTip()
        self._updateRowRect(oldRow)
        self._updateRowRect(row)
        model = self.model()
        if isinstance(model, TableModel):
            model.setSortPaused(row >= 0)

    def _updateRowRect(self, row: int) -> None:
        if row < 0 or self.model() is None or row >= self.model().rowCount():
            return
        rect = self.visualRect(self.model().index(row, 0))
        if rect.isValid():
            self.viewport().update(QRect(0, rect.y(), self.viewport().width(), rect.height()))

    def mouseMoveEvent(self, e: QMouseEvent) -> None:
        super().mouseMoveEvent(e)
        if not self.indexAt(e.pos()).isValid():
            self._setHoverRow(-1)

    if sys.platform == "win32":
        def updateGeometries(self) -> None:
            super().updateGeometries()
            margins = self.viewportMargins()
            if margins.right() != SCROLL_BAR_WIDTH:
                self.setViewportMargins(margins.left(), margins.top(), SCROLL_BAR_WIDTH, margins.bottom())

        def scrollContentsBy(self, dx: int, dy: int) -> None:
            if dx == 0 and dy != 0 and self.state() != QAbstractItemView.State.EditingState:
                viewport = self.viewport()
                viewport.setAttribute(Qt.WidgetAttribute.WA_OpaquePaintEvent)
                viewport.scroll(0, dy)
                viewport.setAttribute(Qt.WidgetAttribute.WA_OpaquePaintEvent, False)
                pos = viewport.mapFromGlobal(QCursor.pos())
                if viewport.rect().contains(pos):
                    for point in (pos, QPoint(pos.x(), pos.y() + dy)):
                        index = self.indexAt(point)
                        if index.isValid():
                            rect = self.visualRect(index)
                            viewport.update(0, rect.y(), viewport.width(), rect.height())
                return
            super().scrollContentsBy(dx, dy)

        def _onScrollValueChanged(self, value: int) -> None:
            bar = self.verticalScrollBar()
            if value < bar.maximum():
                ratio = self.devicePixelRatioF()
                value -= value % next((n for n in (1, 2, 4) if (n * ratio).is_integer()), 1)
            bar.setValue(value)

        def _onNativeScrollChanged(self, value: int) -> None:
            smoothBar = self.scrollDelagate.vScrollBar
            if smoothBar.ani.state() != QAbstractAnimation.State.Running:
                smoothBar.resetValue(value)


__all__ = ["TableColumn", "TableModel", "TableView"]
