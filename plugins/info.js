/* GAP（0x1800）和 Device Information（0x180A）。没有读到内容的项不显示。 */

const GAP = "1800";
const DIS = "180A";

const SECTIONS = [
  {
    id: GAP,
    title: "GAP",
    fields: [
      ["2A00", "Device Name", "name"],
      ["2A01", "Appearance", "appearance"]
    ]
  },
  {
    id: DIS,
    title: "DIS",
    fields: [
      ["2A29", "制造商名称", "text"],
      ["2A24", "型号", "text"],
      ["2A25", "序列号", "text"],
      ["2A27", "硬件版本", "text"],
      ["2A26", "固件版本", "text"],
      ["2A28", "软件版本", "text"],
      ["2A23", "系统 ID", "system"]
    ]
  }
];

const APPEARANCE = {
  0x0000: "未知",
  0x0040: "手机",
  0x0080: "电脑",
  0x0081: "台式电脑",
  0x0083: "笔记本电脑",
  0x0087: "平板电脑",
  0x00C0: "手表",
  0x00C1: "运动手表",
  0x00C2: "智能手表",
  0x0100: "时钟",
  0x0140: "显示器",
  0x0180: "遥控器",
  0x01C0: "眼镜",
  0x0200: "标签",
  0x0240: "钥匙扣",
  0x0280: "媒体播放器",
  0x02C0: "条码扫描器",
  0x0300: "体温计",
  0x0301: "耳温计",
  0x0340: "心率传感器",
  0x0341: "胸带心率传感器",
  0x0380: "血压计",
  0x0381: "上臂血压计",
  0x0382: "腕式血压计",
  0x03C0: "HID",
  0x03C1: "键盘",
  0x03C2: "鼠标",
  0x03C3: "摇杆",
  0x03C4: "游戏手柄",
  0x03C5: "数位板",
  0x03C6: "读卡器",
  0x03C7: "触控笔",
  0x03C8: "条码扫描器",
  0x0400: "血糖仪",
  0x0440: "跑步步行传感器",
  0x0441: "鞋内跑步传感器",
  0x0442: "鞋上跑步传感器",
  0x0443: "髋部跑步传感器",
  0x0480: "骑行设备",
  0x0481: "码表",
  0x0482: "速度传感器",
  0x0483: "踏频传感器",
  0x0484: "功率计",
  0x0485: "速度踏频传感器",
  0x04C0: "控制设备",
  0x0580: "灯具",
  0x05C0: "风扇",
  0x0600: "暖通空调",
  0x0640: "空调",
  0x0680: "加湿器",
  0x06C0: "加热器",
  0x0780: "电源设备",
  0x07C0: "光源",
  0x0800: "窗帘",
  0x0900: "家用电器",
  0x0D40: "胰岛素泵",
  0x1440: "运动设备",
  0x1441: "位置显示",
  0x3100: "脉搏血氧仪",
  0x3137: "指夹式脉搏血氧仪",
  0x3138: "腕式脉搏血氧仪",
  0x3200: "体重秤"
};

function uuid16(uuid) {
  const hex = String(uuid || "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (hex.length === 4) return hex;
  if (hex.length === 8 && hex.startsWith("0000")) return hex.slice(4);
  if (hex.length === 32 && hex.startsWith("0000") && hex.endsWith("00001000800000805F9B34FB")) return hex.slice(4, 8);
  return "";
}

function textOf(bytes) {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end -= 1;
  const slice = bytes.subarray(0, end);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(slice).trim();
  } catch (err) {
    return [...slice].map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
  }
}

function systemId(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(":");
}

function appearanceOf(bytes) {
  if (!bytes || bytes.length < 2) return "";
  const value = bytes[0] | (bytes[1] << 8);
  if (APPEARANCE[value]) return APPEARANCE[value];
  const category = value & 0xFFC0;
  if (APPEARANCE[category]) return APPEARANCE[category];
  return "0x" + value.toString(16).padStart(4, "0").toUpperCase();
}

export function formatInfo(kind, bytes) {
  if (!bytes || !bytes.length) return "";
  if (kind === "system") return systemId(bytes);
  if (kind === "appearance") return appearanceOf(bytes);
  return textOf(bytes);
}

function charsOf(tree, serviceId) {
  const have = new Map();
  (tree || []).forEach((service) => {
    if (uuid16(service.uuid) !== serviceId) return;
    (service.chars || []).forEach((ch) => {
      const id = uuid16(ch.uuid);
      if (id && !have.has(id)) have.set(id, ch.uuid);
    });
  });
  return have;
}

export default {
  id: "info",
  match(profile) {
    return (profile.services || []).some((uuid) => {
      const id = uuid16(uuid);
      return id === GAP || id === DIS;
    });
  },
  async mount(el, api) {
    let alive = true;
    const stop = function () { alive = false; };
    this._stop = stop;
    el.replaceChildren();
    const blocks = [];
    SECTIONS.forEach((section) => {
      const have = charsOf(api.tree, section.id);
      const fields = section.fields.filter((field) => have.has(field[0]));
      if (!fields.length) return;
      const block = document.createElement("div");
      const head = document.createElement("div");
      head.className = "info-section";
      head.textContent = section.title;
      block.appendChild(head);
      fields.forEach((field) => {
        const row = document.createElement("div");
        row.className = "info-row";
        row.dataset.id = field[0];
        const title = document.createElement("span");
        title.className = "info-title";
        title.textContent = field[1];
        const value = document.createElement("span");
        value.className = "info-value";
        value.textContent = "读取中";
        row.append(title, value);
        block.appendChild(row);
      });
      el.appendChild(block);
      blocks.push({ section, have, block });
    });
    for (const item of blocks) {
      for (const field of item.section.fields) {
        if (!item.have.has(field[0])) continue;
        const row = item.block.querySelector('[data-id="' + field[0] + '"]');
        const value = row.querySelector(".info-value");
        let text = "";
        try {
          text = formatInfo(field[2], await api.read(item.have.get(field[0])));
        } catch (err) {
          text = field[2] === "name" || field[2] === "appearance" ? "" : "读取失败";
        }
        if (!alive) return stop;
        if (!text) row.remove();
        else value.textContent = text;
      }
      if (!alive) return stop;
      if (!item.block.querySelector(".info-row")) item.block.remove();
    }
    return stop;
  },
  unmount() {
    if (this._stop) this._stop();
  }
};
