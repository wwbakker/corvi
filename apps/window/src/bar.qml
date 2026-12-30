// A bar for the hidden desktop of drive.ts (`--bar`): each icon in the tray, with its whole menu under it. Run by `quickshell -p`.
import QtQuick
import Quickshell
import Quickshell.Services.SystemTray

PanelWindow {
  anchors { top: true; left: true; right: true }
  implicitHeight: 240
  color: "#222222"
  Row {
    padding: 10
    spacing: 40
    Repeater {
      model: SystemTray.items
      Column {
        id: item
        required property var modelData
        spacing: 2
        Row {
          spacing: 12
          Image { width: 48; height: 48; source: item.modelData.icon; sourceSize: Qt.size(48, 48) }
          Text { color: "white"; text: item.modelData.title; font.pixelSize: 18 }
        }
        QsMenuOpener { id: menu; menu: item.modelData.menu }
        Repeater {
          model: menu.children
          Row {
            id: row
            required property var modelData
            spacing: 16
            Text {
              color: row.modelData.enabled ? "white" : "gray"
              text: row.modelData.isSeparator ? "―" : row.modelData.text
              font.pixelSize: 15
            }
            QsMenuOpener { id: under; menu: row.modelData.hasChildren ? row.modelData : null }
            Repeater {
              model: under.children
              Text { required property var modelData; color: "#88ccff"; text: "› " + modelData.text; font.pixelSize: 15 }
            }
          }
        }
      }
    }
  }
}
