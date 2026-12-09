/* A5 登录、拉取日志和点测血氧。只在点登录时打开 A501。登录成功后才能拉 log_file.log，也才能开关血氧。 */

const SVC = "A500";
const INDICATE = "A501";
const WRITE = "A502";
const NOTIFY = "A503";
const FILE = "A508";
const LOG_NAME = new TextEncoder().encode("log_file.log\0");
const INFO_ACK = Uint8Array.of(0xAA, 0x01, 0x50, 0x00);
const LOGIN_WAIT = 8000;
const CMD_WAIT = 30000;
const DATA_WAIT = 50000;
const RETRY_MAX = 3;
const AIR = 20;
const AIR_FIRST = 16;
const AIR_NEXT = 19;

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let b = 0; b < 8; b += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function uuid16(uuid) {
  const hex = String(uuid || "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (hex.length === 4) return hex;
  if (hex.length === 8 && hex.startsWith("0000")) return hex.slice(4);
  if (hex.length === 32 && hex.startsWith("0000") && hex.endsWith("00001000800000805F9B34FB")) return hex.slice(4, 8);
  return "";
}

function findChar(tree, serviceId, charId) {
  for (const service of tree || []) {
    if (uuid16(service.uuid) !== serviceId) continue;
    const ch = (service.chars || []).find((item) => uuid16(item.uuid) === charId);
    if (ch) return ch.uuid;
  }
  return "";
}

function crc32(bytes) {
  let crc = 0;
  for (let i = 0; i < bytes.length; i += 1) crc = (CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8)) >>> 0;
  return crc >>> 0;
}

function u32le(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function putU32le(bytes, offset, value) {
  bytes[offset] = value & 255;
  bytes[offset + 1] = (value >>> 8) & 255;
  bytes[offset + 2] = (value >>> 16) & 255;
  bytes[offset + 3] = (value >>> 24) & 255;
}

function spo2Body(state) {
  const out = new Uint8Array(8);
  out[0] = 0xAA;
  out[1] = 0x01;
  out[2] = 0xA9;
  out[7] = state & 255;
  return out;
}

function loginBody(now) {
  const date = now || new Date();
  const stamp = Math.floor(date.getTime() / 1000);
  if (stamp <= 1388534400) throw new Error("本机时间早于 2014 年，设备会拒绝这次对时");
  const quarters = Math.round(-date.getTimezoneOffset() * 60 / 900);
  const tz = 48 + Math.min(56, Math.max(-48, quarters));
  const out = new Uint8Array(9);
  out[0] = 0xAA;
  out[1] = 0x01;
  out[2] = 0x01;
  out[3] = (stamp >>> 24) & 255;
  out[4] = (stamp >>> 16) & 255;
  out[5] = (stamp >>> 8) & 255;
  out[6] = stamp & 255;
  out[7] = tz & 255;
  out[8] = 2;
  return out;
}

function fileRequest(sid, kind, name) {
  const out = new Uint8Array(9 + name.length);
  out[0] = 0xAA;
  out[1] = 0x01;
  out[2] = 0x41;
  putU32le(out, 3, sid);
  out[7] = kind & 255;
  out[8] = name.length;
  out.set(name, 9);
  return out;
}

function startAck() {
  const out = new Uint8Array(10);
  out[0] = 0xAA;
  out[1] = 0x01;
  out[2] = 0x22;
  return out;
}

function blockAck(offset) {
  const out = new Uint8Array(8);
  out[0] = 0xAA;
  out[1] = 0x01;
  out[2] = 0x23;
  putU32le(out, 4, offset);
  return out;
}

function airChunks(seq, body) {
  if (seq < 0 || seq > 32767) throw new Error("A5 包序号超出范围");
  const n = body.length + 4;
  if (n > 250) throw new Error("A5 包太长");
  const logical = new Uint8Array(n);
  logical.set(body);
  const sum = crc32(body);
  logical[n - 4] = (sum >>> 24) & 255;
  logical[n - 3] = (sum >>> 16) & 255;
  logical[n - 2] = (sum >>> 8) & 255;
  logical[n - 1] = sum & 255;
  const chunks = [];
  const first = new Uint8Array(AIR);
  first[0] = ((seq >>> 8) & 127) | 128;
  first[1] = seq & 255;
  first[2] = n;
  first[3] = 1;
  const take = Math.min(AIR_FIRST, n);
  first.set(logical.subarray(0, take), 4);
  chunks.push(first);
  let offset = take;
  let frameNo = 1;
  while (offset < n) {
    frameNo += 1;
    const part = new Uint8Array(AIR);
    part[0] = frameNo & 255;
    const size = Math.min(AIR_NEXT, n - offset);
    part.set(logical.subarray(offset, offset + size), 1);
    chunks.push(part);
    offset += size;
  }
  return chunks;
}

function FrameFeed() {
  this.active = false;
  this.seq = 0;
  this.pkgLen = 0;
  this.filled = 0;
  this.buf = new Uint8Array(0);
}

FrameFeed.prototype.reset = function () {
  this.active = false;
  this.filled = 0;
  this.pkgLen = 0;
};

FrameFeed.prototype.push = function (bytes) {
  if (!bytes || !bytes.length) return;
  const frame = bytes.length > AIR ? bytes.subarray(0, AIR) : bytes;
  if (frame[0] & 128) {
    if (frame.length < 4) return;
    const len = frame[2];
    if (len < 6 || len > 250) {
      this.active = false;
      return;
    }
    this.seq = ((frame[0] & 127) << 8) | frame[1];
    this.pkgLen = len;
    this.buf = new Uint8Array(len);
    this.filled = 0;
    this.active = true;
    this.take(frame.subarray(4), AIR_FIRST);
    return this.finish();
  }
  if (!this.active || frame.length < 2) return;
  this.take(frame.subarray(1), AIR_NEXT);
  return this.finish();
};

FrameFeed.prototype.take = function (bytes, limit) {
  const n = Math.min(limit, this.pkgLen - this.filled, bytes.length);
  if (n <= 0) return;
  this.buf.set(bytes.subarray(0, n), this.filled);
  this.filled += n;
};

FrameFeed.prototype.finish = function () {
  if (!this.active || this.filled < this.pkgLen) return;
  this.active = false;
  const body = this.buf.subarray(0, this.pkgLen - 4);
  const got = ((this.buf[this.pkgLen - 4] << 24) | (this.buf[this.pkgLen - 3] << 16) | (this.buf[this.pkgLen - 2] << 8) | this.buf[this.pkgLen - 1]) >>> 0;
  if (got !== crc32(body)) return "crc";
  const payload = new Uint8Array(body.length);
  payload.set(body);
  return { seq: this.seq, payload: payload };
};

function ByteBuf() {
  this.buf = new Uint8Array(0);
  this.length = 0;
}

ByteBuf.prototype.append = function (bytes) {
  const need = this.length + bytes.length;
  if (need > this.buf.length) {
    const next = new Uint8Array(Math.max(need, this.buf.length * 2, 4096));
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
  }
  this.buf.set(bytes, this.length);
  this.length += bytes.length;
};

ByteBuf.prototype.rewind = function (length) {
  this.length = length;
};

ByteBuf.prototype.slice = function (start, end) {
  return this.buf.subarray(start, end);
};

ByteBuf.prototype.snapshot = function (length) {
  const out = new Uint8Array(length);
  out.set(this.buf.subarray(0, length));
  return out;
};

function fileText(bytes) {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end -= 1;
  return new TextDecoder("latin1").decode(bytes.subarray(0, end)).replace(/[\\/:*?"<>|]/g, "_").trim();
}

function parseStart(payload) {
  if (payload.length < 17) throw new Error("文件开始包太短");
  const nameLen = payload[16];
  return {
    total: u32le(payload, 12),
    name: fileText(payload.subarray(17, 17 + nameLen)) || "log_file.log"
  };
}

function parseBlock(payload) {
  if (payload.length < 14) throw new Error("块确认包太短");
  const size = payload[4] | (payload[5] << 8);
  if (size === 0) throw new Error("块长度为 0");
  return { size: size, crc: u32le(payload, 6), offset: u32le(payload, 10) };
}

function statusText(code) {
  if (code === 1) return "不支持或参数错误";
  if (code === 2) return "设备正忙";
  if (code === 3) return "文件不存在或尚未准备";
  if (code === 4) return "准备失败";
  return "状态 0x" + code.toString(16).padStart(2, "0");
}

function bondText(flag) {
  if (flag === 3) return "已绑定";
  if (flag === 4) return "未绑定";
  return "绑定标志 0x" + flag.toString(16).padStart(2, "0");
}

function isLogin(pkt) {
  const payload = pkt.payload;
  return pkt.seq === 1 && payload.length >= 19 && payload[0] === 0xAA && payload[1] === 0x01;
}

function isInfo(pkt) {
  const payload = pkt.payload;
  return payload.length >= 3 && payload[0] === 0xAA && payload[1] === 0x01 && payload[2] === 0x50;
}

function seqOf(bytes) {
  return ((bytes[0] & 127) << 8) | bytes[1];
}

function crcAt(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function asPacket(bytes, seq, body) {
  const payload = new Uint8Array(body.length);
  payload.set(body);
  return { seq: seq, payload: payload };
}

function logicalPacket(bytes) {
  if (!bytes || bytes.length < 7 || (bytes[0] & 128) === 0) return null;
  const len = bytes[2];
  if (len < 4 || len > 250 || bytes.length < 3 + len) return null;
  const body = bytes.subarray(3, 3 + len - 4);
  if (crcAt(bytes, 3 + len - 4) !== crc32(body)) return null;
  return asPacket(bytes, seqOf(bytes), body);
}

function airComplete(bytes) {
  if (!bytes || bytes.length < 8 || (bytes[0] & 128) === 0) return null;
  const len = bytes[2];
  if (len < 4 || len > 250 || bytes.length < 4 + len) return null;
  const body = bytes.subarray(4, 4 + len - 4);
  if (crcAt(bytes, 4 + len - 4) !== crc32(body)) return null;
  return asPacket(bytes, seqOf(bytes), body);
}

function takeControl(feed, bytes) {
  if (!bytes || !bytes.length) return [];
  const whole = logicalPacket(bytes) || airComplete(bytes);
  if (whole) {
    feed.reset();
    return [whole];
  }
  const out = [];
  const pushOne = (part) => {
    const pkt = feed.push(part);
    if (pkt) out.push(pkt);
  };
  if (bytes.length > 20) {
    for (let i = 0; i < bytes.length; i += 20) pushOne(bytes.subarray(i, Math.min(i + 20, bytes.length)));
    return out;
  }
  pushOne(bytes);
  return out;
}

function cmdOf(pkt) {
  const payload = pkt.payload;
  if (!payload || payload.length < 3 || payload[0] !== 0xAA || payload[1] !== 0x01) return -1;
  return payload[2];
}

function progressLine(message, offset, total) {
  if (!total) return message;
  const n = Math.min(Math.max(offset, 0), total);
  const pct = Math.floor(n / total * 100);
  return message + " · " + n + " / " + total + "（" + pct + "%）";
}

function saveFile(name, bytes) {
  const url = URL.createObjectURL(new Blob([bytes]));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export default {
  id: "a5",
  title: "A5",
  place: "action",
  match(profile) {
    const tree = profile.tree || [];
    return !!(findChar(tree, SVC, INDICATE) && findChar(tree, SVC, WRITE));
  },
  async mount(el, api) {
    const tree = api.tree || [];
    const indicateUuid = findChar(tree, SVC, INDICATE);
    const writeUuid = findChar(tree, SVC, WRITE);
    const notifyUuid = findChar(tree, SVC, NOTIFY);
    const fileUuid = findChar(tree, SVC, FILE);
    let alive = true;
    let logged = false;
    let mode = "";
    let seq = 2;
    let sid = 1;
    let accepting = false;
    const indicateSub = { on: false, stop: function () {} };
    const notifySub = { on: false, stop: function () {} };
    const fileSub = { on: false, stop: function () {} };
    let op = null;
    let waiter = null;
    let badCrc = false;
    const inbox = [];
    const indicateFeed = new FrameFeed();
    const notifyFeed = new FrameFeed();
    const fileBuf = new ByteBuf();
    let byteWait = null;

    const root = document.createElement("div");
    root.className = "a5";
    const row = document.createElement("div");
    row.className = "a5-row";
    const loginBtn = document.createElement("button");
    loginBtn.type = "button";
    const pullBtn = document.createElement("button");
    pullBtn.type = "button";
    pullBtn.className = "primary";
    pullBtn.textContent = "拉取日志";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "取消";
    const spo2OnBtn = document.createElement("button");
    spo2OnBtn.type = "button";
    spo2OnBtn.textContent = "血氧开";
    const spo2OffBtn = document.createElement("button");
    spo2OffBtn.type = "button";
    spo2OffBtn.textContent = "血氧关";
    row.append(loginBtn, pullBtn, cancelBtn, spo2OnBtn, spo2OffBtn);
    const status = document.createElement("p");
    status.className = "a5-status";
    const bar = document.createElement("progress");
    bar.hidden = true;
    bar.max = 1;
    bar.value = 0;
    const progress = document.createElement("p");
    progress.className = "a5-progress";
    const hint = document.createElement("p");
    hint.className = "a5-hint";
    hint.textContent = "登录完成后手环会请求配对，请在浏览器提示里允许。";
    root.append(row, status, bar, progress, hint);
    el.appendChild(root);

    function toast(text, isErr) {
      if (api && typeof api.toast === "function") api.toast(text, !!isErr);
    }

    function paint() {
      loginBtn.disabled = !alive || logged || mode !== "";
      loginBtn.textContent = logged ? "登录成功" : "登录";
      loginBtn.classList.toggle("primary", !logged);
      loginBtn.classList.toggle("a5-ok", logged);
      pullBtn.disabled = !alive || !logged || !fileUuid || mode !== "";
      cancelBtn.disabled = !alive || mode !== "pull";
      const spo2Busy = !alive || !logged || mode !== "";
      spo2OnBtn.disabled = spo2Busy;
      spo2OffBtn.disabled = spo2Busy;
    }

    function setStatus(text) {
      status.textContent = text;
    }

    function setProgress(message, offset, total) {
      progress.textContent = progressLine(message, offset, total);
      if (total > 0) {
        bar.hidden = false;
        bar.max = total;
        bar.value = Math.min(Math.max(offset, 0), total);
      } else {
        bar.hidden = true;
        bar.max = 1;
        bar.value = 0;
      }
    }

    function nextSeq() {
      const n = seq;
      seq = n >= 32767 ? 2 : n + 1;
      return n;
    }

    function failWait(err) {
      if (!waiter) return;
      const current = waiter;
      waiter = null;
      current.reject(err);
    }

    function deliver(pkt) {
      if (waiter && waiter.pred(pkt)) {
        const current = waiter;
        waiter = null;
        current.resolve(pkt);
        return;
      }
      inbox.push(pkt);
    }

    function onControl(feed, bytes) {
      const list = takeControl(feed, bytes);
      for (let i = 0; i < list.length; i += 1) {
        const pkt = list[i];
        if (pkt === "crc") {
          badCrc = true;
          setStatus("短包已拼完，CRC 校验失败");
          continue;
        }
        if (pkt) deliver(pkt);
      }
    }

    function onFile(bytes) {
      if (!accepting || !bytes || !bytes.length) return;
      fileBuf.append(bytes);
      if (byteWait && fileBuf.length >= byteWait.need) {
        const current = byteWait;
        byteWait = null;
        current.resolve();
      }
    }

    function waitFor(pred, ms, signal, timeoutText) {
      const found = inbox.findIndex(pred);
      if (found >= 0) return Promise.resolve(inbox.splice(found, 1)[0]);
      return new Promise((resolve, reject) => {
        if (signal && signal.aborted) {
          reject(new Error(alive ? "已取消" : "连接已断开"));
          return;
        }
        const timer = setTimeout(() => {
          if (waiter && waiter.resolve === resolve) waiter = null;
          reject(new Error(timeoutText));
        }, ms);
        const finish = (fn, value) => {
          clearTimeout(timer);
          if (signal) signal.removeEventListener("abort", onAbort);
          fn(value);
        };
        const onAbort = () => {
          if (waiter && waiter.resolve === resolve) waiter = null;
          finish(reject, new Error(alive ? "已取消" : "连接已断开"));
        };
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
        waiter = {
          pred: pred,
          resolve: (pkt) => finish(resolve, pkt),
          reject: (err) => finish(reject, err)
        };
      });
    }

    function waitLength(need, signal) {
      if (fileBuf.length >= need) return Promise.resolve();
      return new Promise((resolve, reject) => {
        if (signal && signal.aborted) {
          reject(new Error(alive ? "已取消" : "连接已断开"));
          return;
        }
        const timer = setTimeout(() => {
          if (byteWait && byteWait.resolve === resolve) byteWait = null;
          reject(new Error("文件数据超时"));
        }, DATA_WAIT);
        const finish = (fn, value) => {
          clearTimeout(timer);
          if (signal) signal.removeEventListener("abort", onAbort);
          fn(value);
        };
        const onAbort = () => {
          if (byteWait && byteWait.resolve === resolve) byteWait = null;
          finish(reject, new Error(alive ? "已取消" : "连接已断开"));
        };
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
        byteWait = {
          need: need,
          resolve: () => finish(resolve),
          reject: (err) => finish(reject, err)
        };
      });
    }

    async function send(frameSeq, body) {
      const chunks = airChunks(frameSeq, body);
      for (let i = 0; i < chunks.length; i += 1) {
        if (!alive) throw new Error("连接已断开");
        if (op && op.signal.aborted) throw new Error("已取消");
        const copy = new Uint8Array(chunks[i].length);
        copy.set(chunks[i]);
        await api.write(writeUuid, copy);
      }
    }

    async function listen(uuid, onValue, current) {
      if (current.on) return;
      let stopSub;
      try {
        stopSub = await api.subscribe(uuid, onValue);
      } catch (err) {
        throw new Error((uuid16(uuid) || "特征") + " 订阅失败");
      }
      if (!alive) {
        stopSub();
        return;
      }
      current.on = true;
      current.stop = stopSub;
    }

    async function runLogin() {
      if (!alive || logged || mode) return;
      mode = "login";
      seq = 2;
      badCrc = false;
      inbox.splice(0, inbox.length);
      indicateFeed.reset();
      notifyFeed.reset();
      failWait(new Error("已取消"));
      op = new AbortController();
      const signal = op.signal;
      paint();
      setStatus("正在等待登录包");
      try {
        if (!notifyUuid) throw new Error("没有 A503，设备发不出设备信息");
        await listen(notifyUuid, (bytes) => onControl(notifyFeed, bytes), notifySub);
        if (!alive) return;
        if (indicateSub.on) {
          if (typeof api.rearm === "function") await api.rearm(indicateUuid);
        } else {
          await listen(indicateUuid, (bytes) => onControl(indicateFeed, bytes), indicateSub);
        }
        if (!alive) return;
        const entry = await waitFor(isLogin, LOGIN_WAIT, signal, "没有收齐登录包。它超过 20 字节，会拆成两帧短包");
        const bond = bondText(entry.payload[18]);
        setStatus("正在对时并等待设备信息，" + bond);
        if (typeof api.arm === "function") {
          try { await api.arm(notifyUuid); }
          catch (err) { throw new Error("A503 订阅失败"); }
        }
        if (!alive) return;
        await send(1, loginBody());
        if (!alive) return;
        await waitFor(isInfo, LOGIN_WAIT, signal, "没有收到设备信息 0x50");
        await send(nextSeq(), INFO_ACK);
        if (!alive) return;
        logged = true;
        setStatus("已登录，" + bond);
        setProgress(fileUuid ? "" : "没有文件通道 0xA508，无法拉取日志", 0, 0);
        toast("登录成功，" + bond, false);
      } catch (err) {
        if (!alive) return;
        let text = (err && err.message) || "登录失败";
        if (text === "没有收到设备信息 0x50" && badCrc) text = "设备信息校验失败";
        if (text !== "已取消") {
          setStatus(text);
          toast("A5 登录失败：" + text, true);
        }
      } finally {
        if (mode === "login") mode = "";
        paint();
      }
    }

    async function runPull() {
      if (!alive || !logged || !fileUuid || mode) return;
      mode = "pull";
      accepting = false;
      inbox.splice(0, inbox.length);
      indicateFeed.reset();
      notifyFeed.reset();
      fileBuf.rewind(0);
      op = new AbortController();
      const signal = op.signal;
      paint();
      const shown = "log_file.log";
      try {
        await listen(fileUuid, onFile, fileSub);
        if (!alive) return;
        const fileSid = sid;
        sid = (sid + 1) >>> 0;
        setProgress("正在请求 " + shown, 0, 0);
        await send(0, fileRequest(fileSid, 1, LOG_NAME));
        const accept = await waitFor((pkt) => cmdOf(pkt) === 0x41, CMD_WAIT, signal, "等待设备应答超时");
        const code = accept.payload.length > 3 ? accept.payload[3] : 255;
        if (code !== 0) throw new Error(shown + " 请求失败：" + statusText(code));
        const start = await waitFor((pkt) => cmdOf(pkt) === 0x22, DATA_WAIT, signal, "等待设备应答超时");
        const info = parseStart(start.payload.subarray(3));
        const name = info.name || shown;
        fileBuf.rewind(0);
        accepting = true;
        setProgress("正在接收 " + name, 0, info.total);
        await send(start.seq, startAck());
        let offset = 0;
        let miss = 0;
        let retried = false;
        while (offset < info.total) {
          const block = await waitFor((pkt) => cmdOf(pkt) === 0x23, DATA_WAIT, signal, "等待设备应答超时");
          const part = parseBlock(block.payload.subarray(3));
          if (part.offset < offset) {
            await send(block.seq, blockAck(part.offset + part.size));
            continue;
          }
          if (part.offset !== offset) throw new Error(name + " 的块偏移不连续");
          await waitLength(part.offset + part.size, signal);
          const chunk = fileBuf.slice(part.offset, part.offset + part.size);
          if (crc32(chunk) !== part.crc) {
            miss += 1;
            retried = true;
            if (miss > RETRY_MAX) throw new Error(name + " 的块 CRC 连续失败");
            fileBuf.rewind(part.offset);
            setProgress(name + " 块 CRC 不符，正在重传（" + miss + "/" + RETRY_MAX + "）", part.offset, info.total);
            await send(block.seq, blockAck(part.offset));
            continue;
          }
          miss = 0;
          offset = part.offset + part.size;
          setProgress("正在接收 " + name, offset, info.total);
          await send(block.seq, blockAck(offset));
        }
        const done = await waitFor((pkt) => cmdOf(pkt) === 0x25, DATA_WAIT, signal, "等待设备应答超时");
        const got = fileBuf.snapshot(info.total);
        accepting = false;
        const whole = u32le(done.payload.subarray(3), 8);
        if (crc32(got) !== whole) {
          throw new Error(retried
            ? name + " 重传后整文件 CRC 对不上，未回完成。请断开重连后再拉，设备上的文件仍保留"
            : name + " 整文件 CRC 不一致，未回完成。请断开重连后再拉，设备上的文件仍保留");
        }
        await send(done.seq, done.payload.slice());
        saveFile(name, got);
        progress.textContent = "已保存 " + name + "，" + got.length + " 字节";
        if (got.length > 0) {
          bar.hidden = false;
          bar.max = got.length;
          bar.value = got.length;
        }
        toast("已保存 " + name + "，" + got.length + " 字节", false);
      } catch (err) {
        accepting = false;
        if (!alive) return;
        const text = (err && err.message) || "拉取失败";
        if (text === "已取消") setProgress("已取消", 0, 0);
        else {
          setProgress(text, 0, 0);
          toast("拉文件失败：" + text, true);
        }
      } finally {
        accepting = false;
        if (mode === "pull") mode = "";
        paint();
      }
    }

    async function runSpo2(on) {
      if (!alive || !logged || mode) return;
      mode = "spo2";
      op = new AbortController();
      paint();
      const text = on ? "已发送开始点测" : "已发送停止点测";
      try {
        await send(0, spo2Body(on ? 0x0A : 0x15));
        if (!alive) return;
        setStatus(text);
        toast(text, false);
      } catch (err) {
        if (!alive) return;
        const fail = (err && err.message) || (on ? "开始点测失败" : "停止点测失败");
        setStatus(fail);
        toast((on ? "血氧开失败：" : "血氧关失败：") + fail, true);
      } finally {
        if (mode === "spo2") mode = "";
        paint();
      }
    }

    loginBtn.addEventListener("click", () => { runLogin(); });
    spo2OnBtn.addEventListener("click", () => { runSpo2(true); });
    spo2OffBtn.addEventListener("click", () => { runSpo2(false); });
    pullBtn.addEventListener("click", () => { runPull(); });
    cancelBtn.addEventListener("click", () => {
      if (mode === "pull" && op) op.abort();
    });
    setStatus("未登录");
    if (!fileUuid) setProgress("没有文件通道 0xA508，无法拉取日志", 0, 0);
    paint();

    return function () {
      alive = false;
      accepting = false;
      if (op) op.abort();
      failWait(new Error("连接已断开"));
      if (byteWait) {
        const current = byteWait;
        byteWait = null;
        current.reject(new Error("连接已断开"));
      }
      indicateSub.stop();
      notifySub.stop();
      fileSub.stop();
    };
  }
};
