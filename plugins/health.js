/* 健康测量。有对应特征才占一格：没读到时图标为灰色、数值为 --；读到后图标上色。 */

const ICO = {
  hr: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 20.5s-7-4.4-9.2-8.4C1 9.2 1.6 6 4.4 4.8 6.5 3.8 8.6 4.6 12 7.8c3.4-3.2 5.5-4 7.6-3 2.8 1.2 3.4 4.4 1.6 7.3C19 16.1 12 20.5 12 20.5z"/></svg>',
  spo2: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M6.5 13H9l1.2-3 2.2 6L13.6 13H17.5"/></svg>',
  temp: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M14 13.2V5.5a2 2 0 1 0-4 0v7.7a3.5 3.5 0 1 0 4 0zM12 4.2a1.2 1.2 0 0 1 1.2 1.3v6.2h-2.4V5.5A1.2 1.2 0 0 1 12 4.2z"/></svg>',
  bp: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" d="M5 15a7 7 0 0 1 14 0"/><path fill="currentColor" d="M12 15l4.2-5.2 1.3 1L13 16.4zM4 18h16v1.6H4z"/></svg>',
  glucose: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 3c2.4 3.4 6 6.6 6 10.4a6 6 0 0 1-12 0C6 9.6 9.6 6.4 12 3z"/></svg>',
  weight: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="10" width="18" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path fill="none" stroke="currentColor" stroke-width="1.8" d="M8 10V8.5A4 4 0 0 1 12 4.5 4 4 0 0 1 16 8.5V10"/><circle cx="12" cy="14.5" r="1.4" fill="currentColor"/></svg>',
  height: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" d="M8 3v18M8 4h6M8 8h4M8 12h6M8 16h4M8 20h6"/></svg>',
  sex: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path fill="none" stroke="currentColor" stroke-width="1.8" d="M6.5 20c.6-3.2 2.7-4.8 5.5-4.8s4.9 1.6 5.5 4.8"/></svg>'
};

function uuid16(uuid) {
  const hex = String(uuid || "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (hex.length === 4) return hex;
  if (hex.length === 8 && hex.startsWith("0000")) return hex.slice(4);
  if (hex.length === 32 && hex.startsWith("0000") && hex.endsWith("00001000800000805F9B34FB")) return hex.slice(4, 8);
  return "";
}

function u16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function u32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function sfloat(raw) {
  if (raw === 0x07ff || raw === 0x0800 || raw === 0x0802 || raw === 0x0805) return null;
  let mant = raw & 0x0fff;
  let exp = raw >> 12;
  if (mant >= 0x0800) mant -= 0x1000;
  if (exp >= 0x8) exp -= 0x10;
  const value = mant * Math.pow(10, exp);
  return Number.isFinite(value) ? value : null;
}

function medfloat(raw) {
  let mantissa = raw & 0x00ffffff;
  if (mantissa & 0x00800000) mantissa -= 0x01000000;
  let exponent = (raw >>> 24) & 0xff;
  if (exponent >= 0x80) exponent -= 0x100;
  if (exponent === 0 && (mantissa === 0x7fffff || mantissa === 0x800000 || mantissa === 0x7ffffe || mantissa === 0x800001 || mantissa === 0x800002)) return null;
  const value = mantissa * Math.pow(10, exponent);
  return Number.isFinite(value) ? value : null;
}

function parseHr(bytes) {
  if (!bytes || bytes.length < 2) return null;
  if (bytes[0] & 1) {
    if (bytes.length < 3) return null;
    return u16(bytes, 1) + " bpm";
  }
  return bytes[1] + " bpm";
}

function parseSpo2(bytes) {
  if (!bytes || bytes.length < 3) return null;
  const value = sfloat(u16(bytes, 1));
  if (value == null) return null;
  return Math.round(value) + "%";
}

function parseTemp(bytes) {
  if (!bytes || bytes.length < 5) return null;
  let value = medfloat(u32(bytes, 1));
  if (value == null) return null;
  if (bytes[0] & 1) value = (value - 32) * 5 / 9;
  return value.toFixed(1) + "°C";
}

function parseBp(bytes) {
  if (!bytes || bytes.length < 7) return null;
  let systolic = sfloat(u16(bytes, 1));
  let diastolic = sfloat(u16(bytes, 3));
  if (systolic == null || diastolic == null) return null;
  if (bytes[0] & 1) {
    systolic *= 7.50062;
    diastolic *= 7.50062;
  }
  return Math.round(systolic) + "/" + Math.round(diastolic);
}

function parseGlucose(bytes) {
  if (!bytes || bytes.length < 10 || (bytes[0] & 2) === 0) return null;
  let offset = 10;
  if (bytes[0] & 1) offset += 2;
  if (bytes.length < offset + 2) return null;
  const value = sfloat(u16(bytes, offset));
  if (value == null) return null;
  if (bytes[0] & 4) return (value * 1000).toFixed(1) + " mmol/L";
  return Math.round(value * 100000) + " mg/dL";
}

function parseWeightMeas(bytes) {
  if (!bytes || bytes.length < 3) return null;
  const raw = u16(bytes, 1);
  if (!raw) return null;
  const kg = (bytes[0] & 1) ? raw * 0.01 * 0.45359237 : raw * 0.005;
  return kg.toFixed(1) + " kg";
}

function parseWeightUser(bytes) {
  if (!bytes || bytes.length < 2) return null;
  const raw = u16(bytes, 0);
  if (!raw) return null;
  return (raw * 0.005).toFixed(1) + " kg";
}

function parseHeight(bytes) {
  if (!bytes || bytes.length < 2) return null;
  const raw = u16(bytes, 0);
  if (!raw) return null;
  return raw + " cm";
}

function parseSex(bytes) {
  if (!bytes || !bytes.length) return null;
  if (bytes[0] === 0) return "男";
  if (bytes[0] === 1) return "女";
  if (bytes[0] === 2) return "未指定";
  return null;
}

const ITEMS = [
  { id: "hr", char: "2A37", parse: parseHr },
  { id: "spo2", char: "2A5E", alt: "2A5F", both: true, parse: parseSpo2 },
  { id: "temp", char: "2A1C", alt: "2A1E", parse: parseTemp },
  { id: "bp", char: "2A35", parse: parseBp },
  { id: "glucose", char: "2A18", parse: parseGlucose },
  { id: "weight", char: "2A9D", alt: "2A98", parse: parseWeightMeas, altParse: parseWeightUser },
  { id: "height", char: "2A8E", parse: parseHeight },
  { id: "sex", char: "2A8C", parse: parseSex }
];

function charsOf(tree) {
  const map = new Map();
  (tree || []).forEach((service) => {
    (service.chars || []).forEach((ch) => {
      const id = uuid16(ch.uuid);
      if (id && !map.has(id)) map.set(id, ch);
    });
  });
  return map;
}

function choices(map, item) {
  const found = [];
  if (map.has(item.char)) found.push({ ch: map.get(item.char), parse: item.parse });
  if (item.alt && map.has(item.alt) && (item.both || !found.length)) {
    found.push({ ch: map.get(item.alt), parse: item.altParse || item.parse });
  }
  return found;
}

function pick(map, item) {
  const found = choices(map, item);
  return found.length ? found[0] : null;
}

export default {
  id: "health",
  match(profile) {
    const map = charsOf(profile.tree);
    return ITEMS.some((item) => pick(map, item));
  },
  async mount(el, api) {
    let alive = true;
    const stops = [];
    const stop = function () {
      alive = false;
      stops.splice(0).forEach((fn) => { try { fn(); } catch (err) { /* 卸掉失败时继续 */ } });
    };
    this._stop = stop;
    const map = charsOf(api.tree);
    const grid = document.createElement("div");
    grid.className = "vitals";
    const jobs = [];
    ITEMS.forEach((item) => {
      const found = choices(map, item);
      if (!found.length) return;
      const cell = document.createElement("div");
      cell.className = "vital " + item.id;
      cell.innerHTML = '<span class="vital-ico">' + ICO[item.id] + '</span><span class="vital-val">--</span>';
      const text = cell.querySelector(".vital-val");
      grid.appendChild(cell);
      found.forEach((chosen) => {
        jobs.push({ chosen: chosen, text: text, cell: cell, uuid: chosen.ch.uuid });
      });
    });
    if (!jobs.length) return stop;
    el.appendChild(grid);
    const paint = (job, bytes) => {
      if (!alive) return;
      const value = job.chosen.parse(bytes);
      if (value == null || value === "") return;
      job.text.textContent = value;
      job.cell.classList.add("on");
    };
    const pull = async (job) => {
      if (!alive || job.cell.classList.contains("on")) return;
      if (typeof api.peek === "function") {
        try {
          const cached = api.peek(job.uuid);
          if (cached) paint(job, cached);
        } catch (err) { /* 还没有缓存值 */ }
      }
      if (!alive || job.cell.classList.contains("on")) return;
      try { paint(job, await api.read(job.uuid)); }
      catch (err) { /* 忙或不可读时等通知 */ }
    };
    for (const job of jobs) {
      if (!alive) break;
      if (typeof api.subscribe === "function") {
        try {
          const stopSub = await api.subscribe(job.uuid, (bytes) => paint(job, bytes));
          if (!alive) {
            stopSub();
            break;
          }
          stops.push(stopSub);
        } catch (err) { /* 没有通知时只靠读取 */ }
      }
      await pull(job);
    }
    if (alive && jobs.some((job) => !job.cell.classList.contains("on"))) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      for (const job of jobs) await pull(job);
    }
    return stop;
  },
  unmount() {
    if (this._stop) this._stop();
  }
};
