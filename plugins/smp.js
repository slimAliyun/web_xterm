/* SMP。升级和导出已落盘的离线日志。只面对当前这台系统蓝牙设备。 */

const SMP_SVC = "8D53DC1D1DB74CD3868B8A527460AA84";
const SMP_CHAR = "DA2E7828FBCE4E01AE9E261174997C48";
const SVG = "http://www.w3.org/2000/svg";

function normUuid(uuid) {
  return String(uuid || "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
}

function hasSmp(profile) {
  const services = profile && profile.services || [];
  if (services.some((uuid) => normUuid(uuid) === SMP_SVC)) return true;
  return (profile && profile.tree || []).some((service) => (
    normUuid(service.uuid) === SMP_SVC || (service.chars || []).some((ch) => normUuid(ch.uuid) === SMP_CHAR)
  ));
}

const TILE_D = "M0 0 H26 A26 26 0 0 1 52 26 V52 H26 A26 26 0 0 1 0 26 Z";

function tileFace(rotate) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 52 52");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", TILE_D);
  if (rotate) path.setAttribute("transform", "rotate(" + rotate + " 26 26)");
  svg.appendChild(path);
  return svg;
}

function tileControl(tag, kind, rotate, text) {
  const node = document.createElement(tag);
  node.className = "smp-tile " + kind;
  if (tag === "button") node.type = "button";
  const caption = document.createElement("span");
  const parts = text.length > 2 ? [text.slice(0, 2), text.slice(2)] : [text];
  parts.forEach((part) => {
    const line = document.createElement("span");
    line.textContent = part;
    caption.appendChild(line);
  });
  node.append(tileFace(rotate), caption);
  return node;
}

function dirIcon(down) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("d", down
    ? "M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"
    : "M9 16h6v-6h4l-7-7-7 7h4v6zm-4 2h14v2H5v-2z");
  svg.appendChild(path);
  return svg;
}

export default {
  id: "smp",
  title: "升级",
  place: "action",
  match: hasSmp,
  mount(el, api) {
    const root = document.createElement("div");
    root.className = "smp";
    const ota = document.createElement("div");
    ota.className = "smp-ota";
    const hint = document.createElement("p");
    hint.className = "smp-hint";
    hint.textContent = "选择 WBX61_NRF54L15_xxxx_ota.zip。电量低于 15% 时设备会拒绝首包。上传后会用次槽里的镜像哈希标记试运行并复位。重连后会自动确认，升级才会生效；否则设备再次重启会退回旧固件。";
    const status = document.createElement("p");
    status.className = "smp-status";
    const pin = document.createElement("div");
    pin.className = "smp-pin";
    const fileLabel = tileControl("label", "file", 0, "选择文件");
    const file = document.createElement("input");
    file.type = "file";
    file.accept = ".zip,.bin,application/zip,application/octet-stream";
    file.hidden = true;
    fileLabel.appendChild(file);
    const refreshBtn = tileControl("button", "refresh", 90, "刷新镜像");
    const resetBtn = tileControl("button", "reset", 270, "复位");
    const startBtn = tileControl("button", "start", 180, "开始升级");
    pin.append(fileLabel, refreshBtn, resetBtn, startBtn);
    const info = document.createElement("p");
    info.className = "smp-info";
    const images = document.createElement("div");
    images.className = "smp-images";
    ota.append(hint, status, pin, info, images);

    const exportBtn = document.createElement("button");
    exportBtn.type = "button";
    exportBtn.textContent = "导出log";
    const logHint = document.createElement("p");
    logHint.className = "smp-hint";
    logHint.textContent = "导出已经落盘的离线日志，按旧到新拼成一个文件。内存里还没写入的内容不会包含在内。";
    const meter = document.createElement("div");
    meter.className = "smp-meter";
    const icon = document.createElement("span");
    icon.className = "smp-dir";
    icon.appendChild(dirIcon(false));
    const bar = document.createElement("progress");
    bar.max = 100;
    bar.value = 0;
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "取消";
    meter.append(icon, bar, cancelBtn);
    const progress = document.createElement("p");
    progress.className = "smp-progress";
    const log = document.createElement("pre");
    log.className = "smp-log";
    root.append(ota, exportBtn, logHint, meter, progress, log);
    el.appendChild(root);

    function paint(snap) {
      const view = snap || {};
      status.textContent = view.status || "未读取镜像";
      info.textContent = view.info || "还没有选择文件。";
      const total = view.total || 0;
      const sent = view.sent || 0;
      const pct = total > 0 ? Math.min(100, Math.round(sent * 100 / total)) : 0;
      bar.value = pct;
      progress.textContent = total > 0
        ? (sent + " / " + total + "（" + pct + "%）" + (view.rate ? " · " + view.rate : ""))
        : "";
      icon.replaceChildren(dirIcon(view.dir === "down"));
      icon.title = view.dir === "down" ? "下载" : "上传";
      images.replaceChildren();
      const list = view.images || [];
      if (!list.length) images.textContent = "还没有读到镜像";
      list.forEach((img) => {
        const line = document.createElement("div");
        const slot = document.createElement("span");
        slot.textContent = "槽 " + img.slot;
        const strong = document.createElement("strong");
        strong.textContent = img.text || "";
        line.append(slot, strong);
        images.appendChild(line);
      });
      log.textContent = (view.log || []).join("\n");
      const busy = !!view.running;
      const blocked = !!view.blocked;
      file.disabled = busy || blocked;
      fileLabel.classList.toggle("is-off", file.disabled);
      refreshBtn.disabled = busy || blocked;
      startBtn.disabled = busy || blocked || !view.hasFile;
      resetBtn.disabled = busy || blocked;
      exportBtn.disabled = busy || blocked;
      cancelBtn.disabled = !busy;
    }

    async function take(chosen) {
      if (!chosen) return;
      try { await api.upgrade.load(chosen); }
      catch (err) { api.toast(err.message || "文件无效", true); }
    }

    file.addEventListener("change", () => {
      const chosen = file.files && file.files[0];
      file.value = "";
      take(chosen);
    });
    ["dragenter", "dragover"].forEach((name) => ota.addEventListener(name, (event) => {
      event.preventDefault();
      ota.classList.add("over");
    }));
    ota.addEventListener("dragleave", (event) => {
      if (event.relatedTarget && ota.contains(event.relatedTarget)) return;
      ota.classList.remove("over");
    });
    ota.addEventListener("drop", (event) => {
      event.preventDefault();
      ota.classList.remove("over");
      const chosen = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      take(chosen);
    });
    refreshBtn.addEventListener("click", () => {
      api.upgrade.refresh().catch((err) => api.toast(err.message || "读取镜像失败", true));
    });
    startBtn.addEventListener("click", () => {
      api.upgrade.start().catch((err) => api.toast(err.message || "升级失败", true));
    });
    cancelBtn.addEventListener("click", () => api.upgrade.cancel());
    resetBtn.addEventListener("click", () => {
      api.upgrade.reset().catch((err) => api.toast(err.message || "复位失败", true));
    });
    exportBtn.addEventListener("click", () => {
      api.upgrade.exportLog().catch((err) => api.toast(err.message || "导出日志失败", true));
    });

    const unbind = api.upgrade.bind(paint);
    api.upgrade.refresh().catch(function () {});
    return function () {
      unbind();
      root.remove();
    };
  }
};
