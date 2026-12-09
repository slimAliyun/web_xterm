/* Nordic UART 行式终端。挂上就订阅 TX，回车把一行加 \r\n 写到 RX，发送前先显示这一行。 */

const SVC = "6E400001-B5A3-F393-E0A9-E50E24DCCA9E";
const RX = "6E400002-B5A3-F393-E0A9-E50E24DCCA9E";
const TX = "6E400003-B5A3-F393-E0A9-E50E24DCCA9E";

function normUuid(uuid) {
  return String(uuid || "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
}

function findChar(tree, serviceId, charId) {
  const svc = normUuid(serviceId);
  const want = normUuid(charId);
  for (const service of tree || []) {
    if (normUuid(service.uuid) !== svc) continue;
    const ch = (service.chars || []).find((item) => normUuid(item.uuid) === want);
    if (ch) return ch.uuid;
  }
  return "";
}

function showText(bytes, decoder) {
  return decoder.decode(bytes, { stream: true }).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function icon(paths) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  paths.forEach((d) => {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  });
  return svg;
}

function toolButton(label, paths) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "nus-tool";
  button.append(icon(paths), document.createTextNode(label));
  return button;
}

function stampName(date) {
  const when = date || new Date();
  const p = (n) => String(n).padStart(2, "0");
  const day = when.getFullYear() + p(when.getMonth() + 1) + p(when.getDate());
  const clock = p(when.getHours()) + p(when.getMinutes()) + p(when.getSeconds());
  return "nus_" + day + "_" + clock + ".txt";
}

function saveText(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export default {
  id: "nus",
  title: "Nordic UART",
  place: "action",
  match(profile) {
    const tree = profile.tree || [];
    return !!(findChar(tree, SVC, RX) && findChar(tree, SVC, TX));
  },
  async mount(el, api) {
    const tree = api.tree || [];
    const rxUuid = findChar(tree, SVC, RX);
    const txUuid = findChar(tree, SVC, TX);
    let alive = true;
    let stopNotify = function () {};
    const history = [];
    let histAt = 0;
    let draft = "";
    let sendChain = Promise.resolve();
    const decoder = new TextDecoder("utf-8");

    const root = document.createElement("div");
    root.className = "nus";
    const log = document.createElement("div");
    log.className = "nus-log";
    log.setAttribute("role", "log");
    const row = document.createElement("div");
    row.className = "nus-row";
    const clearBtn = toolButton("清空", [
      "M3 6h18",
      "M8 6V4h8v2",
      "M19 6l-1 14H6L5 6",
      "M10 11v6",
      "M14 11v6"
    ]);
    const saveBtn = toolButton("导出", [
      "M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z",
      "M17 21v-8H7v8",
      "M7 3v5h8"
    ]);
    const input = document.createElement("input");
    input.type = "text";
    input.className = "nus-input";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = "回车发送，末尾自动加 \\r\\n";
    row.append(clearBtn, saveBtn, input);
    root.append(log, row);
    el.appendChild(root);

    function append(text) {
      if (!text) return;
      const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
      log.textContent += text;
      if (stick) log.scrollTop = log.scrollHeight;
    }

    function pushHistory(text) {
      if (text) history.push(text);
      histAt = history.length;
      draft = "";
    }

    function recall(step) {
      if (!history.length) return;
      if (histAt === history.length) draft = input.value;
      const next = histAt + step;
      if (next < 0 || next > history.length) return;
      histAt = next;
      input.value = histAt === history.length ? draft : history[histAt];
    }

    function sendLine(text) {
      append(text + "\n");
      const bytes = new TextEncoder().encode(text + "\r\n");
      sendChain = sendChain.catch(() => {}).then(() => {
        if (!alive) return;
        return api.write(rxUuid, bytes);
      }).catch((err) => {
        if (!alive) return;
        append("发送失败：" + ((err && err.message) || "写入失败") + "\n");
      });
    }

    clearBtn.addEventListener("click", () => {
      log.textContent = "";
    });

    saveBtn.addEventListener("click", () => {
      saveText(stampName(new Date()), log.textContent);
    });

    input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "ArrowUp") {
        event.preventDefault();
        recall(-1);
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        recall(1);
        return;
      }
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (input.disabled) return;
      const text = input.value;
      input.value = "";
      pushHistory(text);
      sendLine(text);
    });

    try {
      const stop = await api.subscribe(txUuid, (bytes) => {
        if (!alive || !bytes || !bytes.length) return;
        append(showText(bytes, decoder));
      });
      if (!alive) {
        if (typeof stop === "function") stop();
        return function () {};
      }
      if (typeof stop === "function") stopNotify = stop;
    } catch (err) {
      append("通知订阅失败：" + ((err && err.message) || "无法打开通知") + "\n");
    }

    return function () {
      alive = false;
      try { stopNotify(); } catch (err) { /* 断开时通知可能已经停了 */ }
    };
  }
};
