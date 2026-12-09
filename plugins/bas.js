/* Battery Service（0x180F）。电量显示在信息区右上角。 */

const BAS = "180F";
const LEVEL = "2A19";

function uuid16(uuid) {
  const hex = String(uuid || "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (hex.length === 4) return hex;
  if (hex.length === 8 && hex.startsWith("0000")) return hex.slice(4);
  if (hex.length === 32 && hex.startsWith("0000") && hex.endsWith("00001000800000805F9B34FB")) return hex.slice(4, 8);
  return "";
}

function levelOf(bytes) {
  if (!bytes || !bytes.length) return null;
  const n = bytes[0];
  if (n > 100) return null;
  return n;
}

export default {
  id: "bas",
  place: "corner",
  match(profile) {
    return (profile.tree || []).some((service) => {
      if (uuid16(service.uuid) !== BAS) return false;
      return (service.chars || []).some((ch) => uuid16(ch.uuid) === LEVEL);
    });
  },
  async mount(el, api) {
    let alive = true;
    let stopNote = function () {};
    const stop = function () {
      alive = false;
      stopNote();
    };
    this._stop = stop;
    const badge = document.createElement("div");
    badge.className = "bas-badge";
    badge.innerHTML = '<svg viewBox="0 0 36 16" aria-hidden="true"><rect x="1" y="1" width="28" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="30.5" y="5" width="3.5" height="6" rx="1" fill="currentColor"/><rect class="bas-fill" x="3" y="3" width="0" height="10" rx="1" fill="currentColor"/></svg><span class="bas-pct"></span>';
    const fill = badge.querySelector(".bas-fill");
    const text = badge.querySelector(".bas-pct");
    let shown = false;
    const paint = (bytes) => {
      const n = levelOf(bytes);
      if (n == null || !alive) return;
      fill.setAttribute("width", String(24 * n / 100));
      text.textContent = n + "%";
      badge.classList.toggle("low", n <= 20);
      if (!shown) {
        shown = true;
        el.appendChild(badge);
      }
    };
    const pull = async () => {
      if (!alive || shown) return;
      if (typeof api.peek === "function") {
        try {
          const cached = api.peek(uuid);
          if (cached) paint(cached);
        } catch (err) { /* 还没有缓存值 */ }
      }
      if (!alive || shown) return;
      try { paint(await api.read(uuid)); }
      catch (err) { /* 和健康页同时读时会忙，等通知或重试 */ }
    };
    let uuid = "";
    (api.tree || []).some((service) => {
      if (uuid16(service.uuid) !== BAS) return false;
      const ch = (service.chars || []).find((item) => uuid16(item.uuid) === LEVEL);
      if (!ch) return false;
      uuid = ch.uuid;
      return true;
    });
    if (!uuid) return stop;
    if (typeof api.subscribe === "function") {
      try {
        const stopSub = await api.subscribe(uuid, paint);
        if (!alive) {
          stopSub();
          return stop;
        }
        stopNote = stopSub;
      } catch (err) { /* 没有通知时只靠读取 */ }
    }
    await pull();
    if (!alive || shown) return stop;
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (!alive) return stop;
    await pull();
    return stop;
  },
  unmount() {
    if (this._stop) this._stop();
  }
};
